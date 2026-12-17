#!/usr/bin/env bash
# shellcheck shell=bash
# A change's description: .bercail/description.md in the worktree, written at
# /validate and used as written for the commit message and the PR body. Its
# frontmatter names the staged tree it describes, so any later edit makes it
# stale, and title, body and commit refuse a stale or failing description.
#
#   bercail describe template [--json] [dir]
#   bercail describe stamp [dir]
#   bercail describe check [--json] [dir]
#   bercail describe title|body|commit [--reviewed-by NAME] [--out FILE] [dir]
#
# body and commit end with the provenance the policy asks for (provenance =
# line, trailer or none): that an agent wrote it, on which model, and who
# reviewed it, from facts only. The check also weighs the change for its
# reviewer: its size against the policy's diff_budget, and its stakes from the
# policy's high_stakes paths. A change the person must review first gets no
# commit message without --reviewed-by in a repo that commits straight to main.

# shellcheck source=lib/policy.sh
source "$(dirname "${BASH_SOURCE[0]}")/policy.sh"
# shellcheck source=lib/scratch.sh
source "$(dirname "${BASH_SOURCE[0]}")/scratch.sh"

DESC_FILE=".bercail/description.md"
DESC_EVIDENCE=".bercail/validate.json"
# A PR body fits on one screen.
DESC_MAX_LINES=40
# Lockfiles, by name: nobody reviews them line by line.
DESC_LOCKFILES='package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb deno.lock Cargo.lock Gemfile.lock composer.lock poetry.lock Pipfile.lock uv.lock go.sum flake.lock mix.lock pubspec.lock Podfile.lock packages.lock.json'

_desc_err() {
  printf 'bercail describe: %s\n' "$*" >&2
}

_desc_root() {
  git -C "${1:-.}" rev-parse --show-toplevel 2>/dev/null \
    || { _desc_err "${1:-.} is not a git checkout"; return 1; }
}

# The PR template among the repo paths on stdin, as {template, choices}:
# GitHub's pull_request_template.md in .github/, the root, then docs/, in any
# case. choices are the files of a PULL_REQUEST_TEMPLATE/ dir there, which
# GitHub never picks on its own. review-pr runs this on a ref's paths.
desc_template_pick() {
  jq -Rnc '
    def rank: if test("^\\.github/"; "i") then 0 elif test("^docs/"; "i") then 2 else 1 end;
    [inputs] as $p
    | { template: ([$p[] | select(test("^((\\.github|docs)/)?pull_request_template\\.md$"; "i"))] | sort_by(rank) | .[0]),
        choices: ([$p[] | select(test("^((\\.github|docs)/)?pull_request_template/[^/]+\\.md$"; "i"))] | sort_by(rank, .)) }'
}

# The checkout's template as {template, choices}. The policy's
# pr_template wins: a path in the repo, or "none". Organization defaults are
# not read.
desc_template() {
  local root="$1" pinned
  pinned="$(policy_json "$root" 2>/dev/null | jq -r '.policy.pr_template // ""')"
  if [[ "$pinned" == none ]]; then
    jq -nc '{template: null, choices: []}'
  elif [[ -n "$pinned" ]]; then
    [[ -f "$root/$pinned" ]] || { _desc_err "the policy's pr_template $pinned is not a file in $root"; return 1; }
    jq -nc --arg t "$pinned" '{template: $t, choices: []}'
  else
    git -C "$root" ls-files -co --exclude-standard | desc_template_pick
  fi
}

# commit when the policy integrates straight to main, else pr.
_desc_style() {
  if [[ "$(policy_json "$1" 2>/dev/null | jq -r '.policy.integrate')" == direct ]]; then
    printf commit
  else
    printf pr
  fi
}

# Frontmatter value KEY of FILE, or empty.
_desc_meta() {
  awk -v k="$2" '
    NR == 1 && $0 != "---" { exit }
    NR > 1 && $0 == "---" { exit }
    NR > 1 {
      i = index($0, ":")
      if (i && substr($0, 1, i - 1) == k) {
        v = substr($0, i + 1); sub(/^[ \t]+/, "", v); sub(/[ \t]+$/, "", v); print v; exit
      }
    }' "$1"
}

# The frontmatter title as YAML reads it: a "double-quoted" one unescaped, a
# 'single-quoted' one with '' read as ', a plain one as written. Agents quote
# a title that has a colon, and git would keep the quotes in the subject.
_desc_title() {
  local v inner q="'"
  v="$(_desc_meta "$1" title)"
  case "$v" in
    \"*\") jq -ser 'if length == 1 and (.[0] | type) == "string" then .[0] else error end' <<<"$v" 2>/dev/null || printf '%s\n' "$v" ;;
    \'*\') inner="${v:1:${#v}-2}"; printf '%s\n' "${inner//"$q$q"/"$q"}" ;;
    *) printf '%s\n' "$v" ;;
  esac
}

# What follows the frontmatter, without the leading blank lines.
_desc_body() {
  awk '
    NR == 1 && $0 == "---" { fm = 1; next }
    fm && $0 == "---" { fm = 0; next }
    fm { next }
    !started && /^[ \t]*$/ { next }
    { started = 1; print }' "$1"
}

# Who wrote it, from the desk's record for this worktree: "Pi, claude-opus-5-5"
# (the model the desk started on, without its provider and thinking level), or
# empty when no desk recorded this folder.
_desc_agent() {
  local root="$1" dir record
  dir="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/desk-sessions"
  [[ -d "$dir" ]] || return 0
  # shellcheck disable=SC2012 # bercail names these files <address>.json
  record="$(ls -t "$dir"/*.json 2>/dev/null \
    | while IFS= read -r f; do jq -e --arg c "$root" '.cwd == $c' "$f" >/dev/null 2>&1 && { printf '%s' "$f"; break; }; done)"
  [[ -n "$record" ]] || return 0
  jq -r '
    (.harness // "" | if . == "pi" then "Pi" else . end) as $h
    | (.args // []) as $a | ($a | index("--model")) as $i
    | (if $i == null then "" else $a[$i + 1] | sub("^.*/"; "") | sub(":.*$"; "") end) as $m
    | [$h, $m] | map(select(. != "")) | join(", ")' "$record" 2>/dev/null
}

# The provenance lines for POLICY's form: line, trailer or none.
_desc_provenance() {
  local form="$1" agent="$2" reviewer="$3" by
  by="bercail${agent:+ ($agent)}"
  case "$form" in
    none) ;;
    trailer) printf 'Assisted-by: %s\n' "$by"; [[ -z "$reviewer" ]] || printf 'Reviewed-by: %s\n' "$reviewer" ;;
    *) printf 'Written with %s; %s\n' "$by" "$([[ -n "$reviewer" ]] && printf 'reviewed by %s' "$reviewer" || printf 'not yet reviewed')" ;;
  esac
}

_desc_provenance_form() {
  policy_json "$1" 2>/dev/null | jq -r '.policy.provenance // "line" | if . == "" then "line" else . end'
}

# The staged files as "added<TAB>removed<TAB>path" lines, against BASE (a
# commit, default HEAD); a binary has - for both. A rename is its new path.
_desc_numstat() {
  local rec added removed path
  git -C "$1" diff --cached --numstat -z ${2:+"$2"} | while IFS= read -r -d '' rec; do
    IFS=$'\t' read -r added removed path <<<"$rec"
    [[ -n "$path" ]] || { IFS= read -r -d '' path; IFS= read -r -d '' path; }
    printf '%s\t%s\t%s\n' "$added" "$removed" "$path"
  done
}

# The trunk's refs at ROOT that exist: origin's as last fetched, then the local one.
_desc_trunk_refs() {
  local root="$1" trunk ref
  trunk="$(git_backend_trunk "$root")"
  for ref in "refs/remotes/origin/$trunk" "refs/heads/$trunk"; do
    git -C "$root" rev-parse --verify --quiet "$ref^{commit}" >/dev/null && printf '%s\n' "$ref"
  done
  return 0
}

# The commits a merge under way at ROOT brings in (MERGE_HEAD), one a line.
_desc_merge_heads() {
  local file
  file="$(git -C "$1" rev-parse --path-format=absolute --git-path MERGE_HEAD)" || return 0
  [[ ! -f "$file" ]] || grep . "$file" || true
}

# The trunk side of a merge of the trunk, as "<commit> <name>": the one commit
# a merge under way brings in, whatever BASE says, or once that merge is
# committed, HEAD's second parent when it is BASE. Only when it is on the trunk
# the change goes to, origin's once fetched: a local trunk ahead of it holds
# commits nobody reviewed. Measured from it, the change is what the branch
# lands on the trunk, not the trunk's own commits that the merge brings along.
# The name is the trunk's, or "<short commit> on <trunk>" when it moved on.
_desc_trunk_side() {
  local root="$1" base="${2:-}" heads side ref name
  heads="$(_desc_merge_heads "$root")"
  if [[ -n "$heads" ]]; then
    [[ "$heads" != *$'\n'* ]] || return 0
    side="$heads"
  elif [[ -n "$base" ]]; then
    side="$(git -C "$root" rev-parse --verify --quiet 'HEAD^2')" && [[ "$side" == "$base" ]] || return 0
  else
    return 0
  fi
  ref="$(_desc_trunk_refs "$root" | head -n 1)"
  [[ -n "$ref" ]] && git -C "$root" merge-base --is-ancestor "$side" "$ref" 2>/dev/null || return 0
  name="${ref#refs/*/}"
  [[ "$(git -C "$root" rev-parse "$ref^{commit}")" == "$side" ]] || name="${side:0:12} on $name"
  printf '%s %s\n' "$side" "$name"
}


# The staged change at ROOT as its reviewer meets it, as JSON: the files, the
# lines added and removed without lockfiles, binaries and files .gitattributes
# marks linguist-generated (left_out counts those), the high-stakes paths it
# touches, and whether the person reviews it before it lands (review:
# required). The policy file itself is always high-stakes once it differs
# from HEAD (or BASE), staged or not: this reads the worktree's copy, so a desk
# that edits high_stakes on its branch must not lower its own change's stakes.
# With BASE, the change runs from that commit to the index instead of from
# HEAD, so it keeps its size and stakes once it is committed. A merge of the
# trunk runs from the trunk's side (against names it), as its PR would.
desc_change() {
  local root="$1" base="${2:-}" numstat generated="" high="" glob policy side against=""
  local -a specs=()
  policy="$(policy_json "$root" 2>/dev/null | jq -c .policy)" || policy=""
  [[ -n "$policy" ]] || policy="$POLICY_DEFAULTS"
  side="$(_desc_trunk_side "$root" "$base")"
  [[ -z "$side" ]] || { base="${side%% *}"; against="${side#* }"; }
  numstat="$(_desc_numstat "$root" "$base")"
  if [[ -n "$numstat" ]]; then
    generated="$(cut -f3- <<<"$numstat" | tr '\n' '\0' | git -C "$root" check-attr -z --stdin linguist-generated \
      | tr '\0' '\n' | paste - - - | awk -F'\t' '$3 == "set" || $3 == "true" { print $1 }')"
    while IFS= read -r glob; do
      specs+=(":(glob)$glob")
    done < <(jq -r '.high_stakes // [] | .[]' <<<"$policy")
    ((${#specs[@]} == 0)) || high="$(git -C "$root" diff --cached --no-renames --name-only ${base:+"$base"} -- "${specs[@]}")"
  fi
  # Against the trunk's side, the trunk's own policy edit is not the change's.
  # A file git does not track counts too, ignored or not: the policy is read from disk.
  if [[ -n "$against" ]]; then
    if ! git -C "$root" diff --quiet "$base" -- "$POLICY_FILE" || ! git -C "$root" diff --cached --quiet "$base" -- "$POLICY_FILE" \
      || { [[ -e "$root/$POLICY_FILE" || -L "$root/$POLICY_FILE" ]] && [[ -z "$(git -C "$root" ls-files -- "$POLICY_FILE")" ]]; }; then
      high+=$'\n'"$POLICY_FILE"
    fi
  elif [[ -n "$(git -C "$root" status --porcelain --untracked-files=all -- "$POLICY_FILE")" ]] \
    || { [[ -n "$base" ]] && ! git -C "$root" diff --quiet "$base" -- "$POLICY_FILE"; }; then
    high+=$'\n'"$POLICY_FILE"
  fi
  high="$(sort -u <<<"$high" | jq -Rnc '[inputs | select(. != "")]')"
  jq -Rnc --argjson policy "$policy" --argjson high "$high" --arg gen "$generated" --arg locks "$DESC_LOCKFILES" --arg against "$against" '
    ($gen | split("\n")) as $g | ($locks | split(" ")) as $l
    | [inputs | select(. != "") | split("\t") | {a: .[0], d: .[1], p: (.[2:] | join("\t"))}
        | .out = (.a == "-" or (.p | IN($g[])) or (.p | split("/") | last | IN($l[])))
        | .n = (if .a == "-" then 0 else (.a | tonumber) + (.d | tonumber) end)] as $f
    | ([$f[] | select(.out | not) | .n] | add // 0) as $lines
    | (if ($high | length) > 0 then "high" else "low" end) as $stakes
    | {files: ($f | length), lines: $lines,
       left_out: {files: ([$f[] | select(.out)] | length), lines: ([$f[] | select(.out) | .n] | add // 0)},
       stakes: $stakes, high_stakes: $high, against: (if $against == "" then null else $against end),
       review: (if $policy.review == "always" or ($policy.review == "by-stakes" and $stakes == "high") then "required" else "optional" end),
       diff_budget: $policy.diff_budget, over_budget: ($lines > $policy.diff_budget)}' <<<"$numstat"
}

# One line on CHANGE (desc_change's JSON) for a report: its size and stakes.
desc_change_line() {
  jq -r '(.files - .left_out.files) as $n
    | "\(.lines) line\(if .lines == 1 then "" else "s" end) in \($n) file\(if $n == 1 then "" else "s" end)"
    + (if .left_out.files > 0 then " (\(.left_out.files) more left out: lockfiles, generated or binary)" else "" end)
    + ", stakes \(.stakes)"
    + (if .stakes == "high" then ": " + (.high_stakes | if length > 3 then (.[0:3] | join(", ")) + ", …" else join(", ") end) else "" end)
    + (if .against then ", measured against \(.against), the trunk side of this merge" else "" end)
    + (if .review == "required" then "; the person reviews it before it is committed or merged" else "" end)' <<<"$1"
}

# The staged tree: after the commit it equals HEAD^{tree}, so one id names the
# change before and after it is committed.
_desc_tree() {
  local index copy tree rc=0
  index="$(git -C "$1" rev-parse --path-format=absolute --git-path index)" || return 1
  # write-tree locks the index to save its cache, and title runs beside body
  # (body | gh pr edit --title "$(title)"): a copy keeps one off the other's lock.
  copy="$(mktemp -d)" || return 1
  # No index is the empty tree, as git has it; one that cannot be copied is an error.
  [[ ! -e "$index" ]] || cp "$index" "$copy/index" 2>/dev/null || rc=1
  ((rc != 0)) || tree="$(GIT_INDEX_FILE="$copy/index" git -C "$1" write-tree 2>/dev/null)" || rc=1
  rm -rf "$copy"
  ((rc == 0)) || { _desc_err "cannot write the index's tree in $1 (a merge in progress?)"; return 1; }
  printf '%s\n' "$tree"
}

# The repo's beads ids as a JSON array; [] without beads. They mean nothing to a
# reader outside this machine, so the check fails on one.
_desc_beads_ids() {
  local root="$1"
  [[ -e "$root/.beads" ]] && command -v bd >/dev/null 2>&1 || { printf '[]'; return 0; }
  (cd "$root" && timeout 10 bd list --all --json --limit 0 2>/dev/null) | jq -c '[.[]?.id | strings]' 2>/dev/null || printf '[]'
}

_desc_conventional() {
  local root="$1" f
  for f in "$root"/commitlint.config.* "$root"/.commitlintrc*; do
    [[ -e "$f" ]] && return 0
  done
  # One JSON value, as package.json is: a stream of several is none.
  [[ -f "$root/package.json" ]] && jq -se 'length == 1 and (.[0] | has("commitlint"))' "$root/package.json" >/dev/null 2>&1
}

# 0 when validate.json records checks for TREE.
# One JSON value: jq would read a stream of several one at a time, and the
# last one's verdict would stand for the file.
_desc_evidence_ok() {
  jq -se --arg tree "$2" '
    length == 1 and (.[0] | type == "object" and .tree == $tree and (.checks | type == "array" and length > 0)
    and all(.checks[]; type == "object" and (.kind | type == "string" and length > 0)
      and (.command | type == "string" and length > 0) and (.exit_code | type == "number")
      and (.evidence | type == "string")))' "$1" >/dev/null 2>&1
}

# The files the checks' evidence names, as "path<TAB>command" lines, so a
# claimed log that was never written fails. Evidence names a file when it
# starts with one: absolute, ~/, ./, ../ or .bercail/, up to a space, colon,
# semicolon or parenthesis, with one {a,b} group. Prose names none.
_desc_evidence_files() {
  jq -r '.checks[] | .command as $c | .evidence
    | ([match("^(/|~/|\\.\\.?/|\\.bercail/)[^\\s:;()]+").string][0] // empty)
    | sub("[.,]+$"; "")
    | ([capture("^(?<a>[^{]*)\\{(?<alts>[^{}]*)\\}(?<z>[^{}]*)$")][0]) as $b
    | (if $b then $b.alts | split(",")[] | $b.a + . + $b.z else . end)
    | select(test("[{}*?]") | not)
    | [., $c] | @tsv' "$1"
}

# Only name scratch cleanup if the whole run folder is gone, not just the log.
_desc_scratch_evidence_hint() {
  local root rest pid
  root="$(scratch_root)/"
  [[ "$1" == "$root"* ]] || return 1
  rest="${1#"$root"}"
  pid="${rest%%/*}"
  [[ "$pid" =~ ^[0-9]+$ && "$rest" == */* && ! -e "$root$pid" ]] || return 1
  printf '%s' 'its per-process scratch folder is gone. Bercail clears it when the agent exits, including on desk restart. Rerun /validate with logs under .bercail/verify/'
}

# Problems with the body as {fails, warns}: the template's headings and order,
# empty sections, empty label lines, template comments, beads ids, length.
_desc_body_problems() {
  local body="$1" title="$2" tpl="$3" ids="$4"
  # The body, template and beads ids as files, not arguments: one over Linux's
  # 128 KiB argument limit stopped jq, and with it the check.
  jq -nc --rawfile body <(printf '%s' "$body") --arg title "$title" --rawfile tpl <(printf '%s' "$tpl") \
    --slurpfile idsfile <(printf '%s' "$ids") --argjson max "$DESC_MAX_LINES" '
    def trim: sub("^\\s+"; "") | sub("\\s+$"; "");
    def heading: test("^#{1,6}\\s+\\S");
    def level: capture("^(?<h>#+)").h | length;
    def htext: sub("^#{1,6}\\s+"; "") | trim;
    def labelline: test("^[A-Za-z][^:#<]{0,40}:\\s*$");
    $idsfile[0] as $ids
    | ($body | split("\n")) as $b
    | [$b | to_entries[] | select(.value | heading) | {i: .key, l: (.value | level), t: (.value | htext)}] as $h
    | [$h[] | .t | ascii_downcase] as $bh
    | [$tpl | split("\n")[] | select(heading) | htext] as $th
    | [$tpl | split("\n")[] | select(labelline) | trim] as $tl
    | [$th[] | ascii_downcase as $k | $bh | index($k)] as $pos
    | ([$title, $body] | map([scan("[A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9]")]) | add | unique) as $tokens
    | {
        fails: [
          (if ($body | trim) == "" then "the body is empty" else empty end),
          ($th[] | select((ascii_downcase | IN($bh[])) | not) | "the template section \"\(.)\" is missing"),
          (if ($pos | map(select(. != null))) != ($pos | map(select(. != null)) | sort) then "the sections are not in the template order" else empty end),
          ($h | to_entries[] | .key as $k | .value as $cur
            | ([$h[$k + 1:][] | select(.l <= $cur.l) | .i] | .[0] // ($b | length)) as $end
            | select([$b[$cur.i + 1:$end][] | select(trim != "")] | length == 0)
            | "the section \"\($cur.t)\" is empty: fill it or write None: <why>"),
          ($tl[] as $l | select(any($b[]; trim == $l)) | "the line \"\($l)\" is empty: fill it or remove it"),
          (if $body | test("<!--") then "a template comment (<!-- -->) is left in" else empty end),
          ($tokens[] | select(IN($ids[])) | "\(.) is a beads id: state the ask in words; beads ids stay in reports"),
          (if any($b[]; test("^(Written with bercail|Assisted-by:|Reviewed-by:)")) then "a provenance line is written by hand: bercail adds it when it prints the description" else empty end)
        ],
        warns: [
          ($tl[] as $l | select(any($b[]; ascii_downcase | startswith($l | ascii_downcase)) | not) | "the template line \"\($l)\" was dropped"),
          (if ($b | length) > $max then "the body is \($b | length) lines, longer than a screen (\($max))" else empty end)
        ]
      }'
}

# A warning when the trunk has commits neither HEAD nor a merge under way is
# on: origin's as last fetched, else the local one. Validated on a moved base,
# the change is rebased at merge, which makes its description stale. No fetch,
# so check stays offline.
_desc_base_moved() {
  local root="$1" ref n
  local -a heads=()
  mapfile -t heads < <(_desc_merge_heads "$root")
  while IFS= read -r ref; do
    n="$(git -C "$root" rev-list --count "HEAD..$ref" ${heads[@]+"${heads[@]/#/^}"} 2>/dev/null)" || continue
    [[ "$n" -gt 0 ]] || continue
    printf 'the base moved: %s has %s commit(s) this change is not on; bring the branch onto it (rebase, restack or merge), then rerun /validate' "${ref#refs/*/}" "$n"
    return 0
  done < <(_desc_trunk_refs "$root")
}

# Everything check knows, as JSON. Exit status is not the verdict; .fails is.
desc_state() {
  local root="$1" file evidence title style tree current tpl_json template meta_tpl tpl_text="" body ids line change base path cmd full why length
  local -a fails=() warns=()
  # A second argument skips the beads-id rule: Shep's review queue reads no
  # full beads list. bercail describe never passes one.
  local skip_ids="${2:-}"
  file="$root/$DESC_FILE"
  evidence="$root/$DESC_EVIDENCE"
  current="$(_desc_tree "$root")" || return 1
  if [[ ! -f "$file" ]]; then
    change="$(desc_change "$root")"
    jq -nc --arg file "$file" --arg cur "$current" --argjson change "$change" \
      '{file: $file, tree: null, current_tree: $cur, stale: true, change: $change, fails: ["no \($file): run /validate"], warns: []}'
    return 0
  fi
  title="$(_desc_title "$file")"
  tree="$(_desc_meta "$file" tree)"
  meta_tpl="$(_desc_meta "$file" template)"
  # Measured from the commit the stamp saw: after the change is committed,
  # the index holds nothing new, and the stakes that gate a merge must hold.
  # Only an ancestor of HEAD: the desk writes this file, and a made-up commit
  # whose tree is the index would measure the change as nothing. A merge of
  # the trunk under way picks its own base.
  base="$(_desc_meta "$file" base)"
  [[ -z "$base" ]] || git -C "$root" merge-base --is-ancestor "$base" HEAD 2>/dev/null || base=""
  change="$(desc_change "$root" "$base")"
  style="$(_desc_style "$root")"
  tpl_json="$(desc_template "$root")" || return 1
  body="$(_desc_body "$file")"

  [[ -n "$title" ]] || fails+=("no title: put title: <intent, 72 characters or fewer> in the frontmatter")
  # Characters in any locale: a C locale's ${#title} counted é's two bytes.
  length="$(jq -rn --arg t "$title" '$t | length')"
  [[ "$length" -le 72 ]] || fails+=("the title is $length characters; 72 at most (it is the commit subject)")
  [[ "$title" != *[$'\r\n']* ]] || fails+=("the title holds a line break; the commit subject and the forge's title are one line")
  [[ ! "$title" =~ ^[\"\'].*[\"\']$ ]] || fails+=("the title is in quotes, and the commit subject would keep them: write title: <subject> without them")
  if [[ -z "$tree" ]]; then
    fails+=("not stamped: run bercail describe stamp")
  elif [[ "$tree" != "$current" ]]; then
    fails+=("stale: it describes tree ${tree:0:12}, the staged tree is ${current:0:12}; rerun /validate")
  fi
  if [[ ! -f "$evidence" ]]; then
    fails+=("no $evidence: /validate records its checks there")
  elif ! _desc_evidence_ok "$evidence" "${tree:-$current}"; then
    fails+=("$evidence does not record checks for tree ${tree:0:12}: {tree, checks: [{kind, command, exit_code, evidence}]}")
  else
    # A red-first proof or a failure the base has too is marked expect: fail.
    while IFS= read -r line; do
      warns+=("$line")
    done < <(jq -r '.checks[] | select(.exit_code != 0 and .expect != "fail")
      | "the check `\(.command)` exited \(.exit_code): say so in the validation, or mark it \"expect\": \"fail\" when it is meant to fail"' "$evidence")
    while IFS=$'\t' read -r path cmd; do
      case "$path" in
        /*) full="$path" ;;
        \~/*) full="$HOME/${path#\~/}" ;;
        *) full="$root/$path" ;;
      esac
      [[ ! -e "$full" ]] || continue
      why="$(_desc_scratch_evidence_hint "$full")" || why="rerun the check and point its evidence at the output"
      fails+=("the evidence file $path of \`$cmd\` does not exist: $why")
    done < <(_desc_evidence_files "$evidence")
  fi
  if jq -e .over_budget <<<"$change" >/dev/null; then
    warns+=("$(jq -r '"the change is \(.lines) lines added and removed, over the diff budget of \(.diff_budget) (lockfiles and generated files left out): split it, or say in the description why it is one change"' <<<"$change")")
  fi
  line="$(_desc_base_moved "$root")"
  [[ -z "$line" ]] || warns+=("$line")
  if git -C "$root" ls-files -- .bercail | grep -vxF '.bercail/policy.toml' >/dev/null; then
    fails+=(".bercail/ runtime files are staged: git rm --cached them; only .bercail/policy.toml is versioned")
  fi
  if [[ -n "$(git -C "$root" status --porcelain --untracked-files=all -- . ':!.bercail' | grep -v '^[MADRC] ' || true)" ]]; then
    warns+=("changes outside the index are not in the described tree: git add them, or keep them out of the change")
  fi
  if [[ "$style" == commit ]]; then
    template=""
  else
    template="$(jq -r '.template // ""' <<<"$tpl_json")"
    if [[ -n "$meta_tpl" && "$meta_tpl" != "$template" ]]; then
      if jq -e --arg t "$meta_tpl" '.choices | index($t)' <<<"$tpl_json" >/dev/null; then
        template="$meta_tpl"
      else
        fails+=("the template $meta_tpl is not this repo's: $(jq -r '[.template // empty, .choices[]] | if length == 0 then "it has none" else join(", ") end' <<<"$tpl_json")")
      fi
    elif [[ -z "$template" ]] && jq -e '.choices | length > 0' <<<"$tpl_json" >/dev/null; then
      fails+=("pick a template: template: <one of $(jq -r '.choices | join(", ")' <<<"$tpl_json")> in the frontmatter")
    fi
    [[ -z "$template" || ! -f "$root/$template" ]] || tpl_text="$(<"$root/$template")"
  fi
  # The type in ASCII letters in any locale: a UTF-8 locale's [a-z] took é.
  local conventional='^[abcdefghijklmnopqrstuvwxyz]+(\([^)]+\))?!?: .+'
  if _desc_conventional "$root" && [[ -n "$title" ]] && ! [[ "$title" =~ $conventional ]]; then
    fails+=("this repo uses Conventional Commits (commitlint): the title must read type(scope): subject")
  fi
  if [[ -n "$skip_ids" ]]; then ids='[]'; else ids="$(_desc_beads_ids "$root")"; fi
  jq -nc --arg file "$file" --arg title "$title" --arg style "$style" --arg template "$template" \
    --arg tree "$tree" --arg cur "$current" --argjson change "$change" \
    --argjson body "$(_desc_body_problems "$body" "$title" "$tpl_text" "$ids")" \
    --argjson fails "$(jq -nc '$ARGS.positional' --args -- "${fails[@]+"${fails[@]}"}")" \
    --argjson warns "$(jq -nc '$ARGS.positional' --args -- "${warns[@]+"${warns[@]}"}")" '
    {file: $file, title: $title, style: $style, template: (if $template == "" then null else $template end),
     tree: (if $tree == "" then null else $tree end), current_tree: $cur,
     stale: ($tree != $cur), change: $change, fails: ($fails + $body.fails), warns: ($warns + $body.warns)}'
}

# Keep the runtime dir out of git status, tuicr and git add -A, in a repo that
# does not ignore it already. info/exclude is local; the repo is not edited.
_desc_ignore() {
  local root="$1" exclude
  git -C "$root" check-ignore -q "$DESC_FILE" && return 0
  exclude="$(git -C "$root" rev-parse --path-format=absolute --git-path info/exclude)"
  mkdir -p "$(dirname "$exclude")"
  printf '.bercail/*\n!.bercail/policy.toml\n' >>"$exclude"
}

# Record the staged tree, the commit under it, the template and the agent in
# the frontmatter. It needs validate.json for that same tree, so a new stamp
# needs new evidence.
_desc_stamp() {
  local root="$1" file tree title style template tpl_json meta_tpl tmp agent change base
  file="$root/$DESC_FILE"
  [[ -f "$file" ]] || { _desc_err "no $file: write the description first (the describe skill)"; return 1; }
  title="$(_desc_meta "$file" title)"
  [[ -n "$title" ]] || { _desc_err "$file has no title: in its frontmatter"; return 1; }
  _desc_ignore "$root"
  tree="$(_desc_tree "$root")" || return 1
  _desc_evidence_ok "$root/$DESC_EVIDENCE" "$tree" \
    || { _desc_err "$root/$DESC_EVIDENCE must record the checks for the staged tree $tree: {tree, checks: [{kind, command, exit_code, evidence}]}"; return 1; }
  style="$(_desc_style "$root")"
  meta_tpl="$(_desc_meta "$file" template)"
  tpl_json="$(desc_template "$root")" || return 1
  template="$(jq -r '.template // ""' <<<"$tpl_json")"
  [[ -z "$meta_tpl" ]] || template="$meta_tpl"
  [[ "$style" == pr ]] || template=""
  agent="$(_desc_agent "$root")"
  change="$(desc_change "$root")"
  base="$(_desc_trunk_side "$root")"
  base="${base%% *}"
  [[ -n "$base" ]] || base="$(git -C "$root" rev-parse --verify --quiet HEAD || true)"
  tmp="$(mktemp "$file.XXXXXX")"
  {
    printf -- '---\ntitle: %s\ntree: %s\n' "$title" "$tree"
    [[ -z "$base" ]] || printf 'base: %s\n' "$base"
    [[ -z "$template" ]] || printf 'template: %s\n' "$template"
    [[ -z "$agent" ]] || printf 'agent: %s\n' "$agent"
    jq -r '"stakes: \(.stakes)", "review: \(.review)"' <<<"$change"
    printf -- '---\n'
    _desc_body "$file"
  } >"$tmp" && mv "$tmp" "$file"
  printf 'stamped %s: %s style, tree %s%s\n' "$DESC_FILE" "$style" "${tree:0:12}" "${template:+, template $template}"
  printf 'the change: %s\n' "$(desc_change_line "$change")"
}

# Print the problems; 0 when none fail.
_desc_report() {
  jq -r '(.fails[] | "fail: \(.)"), (.warns[] | "warn: \(.)")' <<<"$1" >&2
  jq -e '.fails | length == 0' <<<"$1" >/dev/null
}

_desc_check() {
  local json="$1" root="$2" state
  state="$(desc_state "$root")" || return 1
  if [[ "$json" -eq 1 ]]; then
    printf '%s\n' "$state"
    jq -e '.fails | length == 0' <<<"$state" >/dev/null
    return
  fi
  if _desc_report "$state"; then
    printf 'ok %s: %s style, tree %s\n' "$DESC_FILE" "$(jq -r .style <<<"$state")" "$(jq -r '.tree[0:12]' <<<"$state")"
    printf 'the change: %s\n' "$(desc_change_line "$(jq -c .change <<<"$state")")"
  else
    return 1
  fi
}

# The Entire-Checkpoint trailers of SINCE..HEAD, oldest first, once each. A
# squash or a reworded amend drops them, and with them the commit's link to the
# agent sessions that wrote it.
_desc_checkpoints() {
  local root="$1" since="$2"
  git -C "$root" rev-parse --verify --quiet "$since^{commit}" >/dev/null \
    || { _desc_err "--checkpoints $since names no commit; pass the base the branch's commits sit on"; return 1; }
  git -C "$root" log --reverse --format='%(trailers:key=Entire-Checkpoint,valueonly)' "$since..HEAD" \
    | awk 'NF && !seen[$0]++ { print "Entire-Checkpoint: " $0 }'
}

# title, body or commit: the text, only when the check passes. body and commit
# end with the provenance; REVIEWER only when a person reviewed this change.
# With SINCE, they carry the checkpoint trailers of SINCE..HEAD too.
_desc_print() {
  local what="$1" root="$2" reviewer="$3" since="${4:-}" state file body provenance form checkpoints=""
  state="$(desc_state "$root")" || return 1
  _desc_report "$state" || { _desc_err "not printing a description that fails the check"; return 1; }
  if [[ "$what" == commit && -z "$reviewer" ]] && jq -e '.style == "commit" and .change.review == "required"' <<<"$state" >/dev/null; then
    _desc_err "$(desc_change_line "$(jq -c .change <<<"$state")"), and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by \"<their name>\""
    return 1
  fi
  file="$root/$DESC_FILE"
  body="$(_desc_body "$file")"
  [[ -z "$since" ]] || checkpoints="$(_desc_checkpoints "$root" "$since")" || return 1
  form="$(_desc_provenance_form "$root")"
  provenance="$(_desc_provenance "$form" "$(_desc_meta "$file" agent)" "$reviewer")"
  # Trailers share the provenance's block when it is one; git reads only the last paragraph.
  if [[ -n "$checkpoints" ]]; then
    if [[ "$form" == trailer && -n "$provenance" ]]; then provenance+=$'\n'"$checkpoints"
    else provenance+="${provenance:+$'\n\n'}$checkpoints"; fi
  fi
  [[ -z "$provenance" ]] || body+=$'\n\n'"$provenance"
  case "$what" in
    title) jq -r .title <<<"$state" ;;
    body) printf '%s\n' "$body" ;;
    commit) printf '%s\n\n%s\n' "$(jq -r .title <<<"$state")" "$body" ;;
  esac
}

# bin/bercail runs every subcommand compiled (src/commands/describe.ts); it
# comes here only to say the usage for another word. The parity tests run this
# against the port while land, review-pr and shep-context still use the
# functions above.
cmd_describe() {
  local sub="${1:-check}" json=0 dir="." root reviewer="" since="" out=""
  shift || true
  while (($#)); do
    case "$1" in
      --json) json=1 ;;
      --reviewed-by)
        reviewer="${2:-}"
        [[ -n "$reviewer" && "$reviewer" != *$'\n'* ]] || usage "bercail describe: --reviewed-by takes the reviewer's name"
        shift ;;
      --checkpoints)
        since="${2:-}"
        [[ -n "$since" ]] || usage "bercail describe: --checkpoints takes the base ref, as in --checkpoints origin/main"
        shift ;;
      --out)
        out="${2:-}"
        [[ -n "$out" ]] || usage "bercail describe: --out takes the file to write the text to"
        shift ;;
      -*) usage "bercail describe: unknown option: $1" ;;
      *) dir="$1" ;;
    esac
    shift
  done
  # A refusal of any kind removes the file, so no older text ships.
  if [[ -n "$out" ]]; then
    [[ "$sub" == title || "$sub" == body || "$sub" == commit ]] || usage "bercail describe: --out goes with title, body or commit"
    rm -f -- "$out"
  fi
  root="$(_desc_root "$dir")" || return 1
  # No index refresh either, so describe commit | git commit -F - finds the index free.
  export GIT_OPTIONAL_LOCKS=0
  case "$sub" in
    template)
      if [[ "$json" -eq 1 ]]; then
        desc_template "$root"
      else
        desc_template "$root" | jq -r 'if .template != null then .template
          elif (.choices | length) > 0 then "pick one: " + (.choices | join(", "))
          else "none" end'
      fi
      ;;
    stamp) _desc_stamp "$root" ;;
    check) _desc_check "$json" "$root" ;;
    title|body|commit)
      [[ -n "$out" ]] || { _desc_print "$sub" "$root" "$reviewer" "$since"; return; }
      # The text as a file, for a forge's --body-file or git commit -F, in any shell.
      _desc_print "$sub" "$root" "$reviewer" "$since" >"$out" || { rm -f -- "$out"; return 1; }
      ;;
    *) usage "bercail describe: usage: bercail describe template|stamp|check [--json] [dir] | title|body|commit [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]" ;;
  esac
}
