#!/usr/bin/env bash
# shellcheck shell=bash
# Only unknown verbs reach cmd_describe. The parity tests still compare the
# readers and stamp below with src/describe.ts.

# shellcheck source=lib/policy.sh
source "$(dirname "${BASH_SOURCE[0]}")/policy.sh"

DESC_FILE=".bercail/description.md"
DESC_EVIDENCE=".bercail/validate.json"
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
# GitHub never picks on its own.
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

# Option errors take precedence over the checkout and the unknown verb.
cmd_describe() {
  local dir="." out=""
  shift
  while (($#)); do
    case "$1" in
      --json) ;;
      --reviewed-by)
        [[ -n "${2:-}" && "$2" != *$'\n'* ]] || usage "bercail describe: --reviewed-by takes the reviewer's name"
        shift ;;
      --checkpoints)
        [[ -n "${2:-}" ]] || usage "bercail describe: --checkpoints takes the base ref, as in --checkpoints origin/main"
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
  [[ -z "$out" ]] || usage "bercail describe: --out goes with title, body or commit"
  _desc_root "$dir" >/dev/null || return 1
  usage "bercail describe: usage: bercail describe template|stamp|check [--json] [dir] | title|body|commit [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]"
}
