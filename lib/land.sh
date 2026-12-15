#!/usr/bin/env bash
# shellcheck shell=bash
# Landing a desk's change, for Shep only: check the description, commit the
# staged tree with its text, and start a background wait for the branch's CI
# (none in an Entire repo, where the trail's gates are its CI).
# The wait ends with one event in Shep's inbox: ready, failed, moved or timeout. land
# never pushes: Shep pushes the branch, and on a ready event lands it the way
# the repo's policy says, with plain git, gh or entire under its guard.
#
#   bercail land <worktree> [--reviewed-by NAME] [--ci-branch NAME]
#   bercail land --wait SHA [--full BRANCH | --branch BRANCH] [--ci-branch NAME] <worktree>
#                                          what the background terminal runs
#
# bercail's own repo selects its tests on a branch push, so there land waits for
# its full CI run on a land-only ref of the exact commit instead (_land_full).
# Any other repo that commits straight to its trunk waits on such a ref too,
# bercail-land/<branch>/<sha>: a desk branch on origin could take a rebase only
# by force. A PR repo pushes the desk's branch, which its PR needs.
# --ci-branch names the branch of origin the commit is pushed to for CI, when it
# is not the desk's or its land ref (a restacked commit published under a new
# name): the wait follows that commit there, and the desk's branch keeps its name.
#
# In a repo that commits straight to its trunk with a trusted push = "main" and
# a required_ci gate (docs/plans/one-pick-landing.md), one land card does all of
# it instead: Shep asks it, and the person's pick on the panel starts a
# model-free worker that commits, pushes, waits for CI, pushes the trunk, closes
# the job, cleans up the desk and syncs the main checkout.
#
#   bercail land ask <worktree>            put the card up
#   bercail land run Qn@rev                the worker; only the person's pick starts it

# shellcheck source=lib/describe.sh
source "$(dirname "${BASH_SOURCE[0]}")/describe.sh"

LAND_USAGE="usage: bercail land <worktree> [--reviewed-by NAME] [--ci-branch NAME] | bercail land ask <worktree>"

_land_err() {
  printf 'bercail land: %s\n' "$*" >&2
}

# Whether ROOT is bercail's own repo landing straight to its trunk on gh, whose
# CI selects tests on a branch push and runs them all on bercail-land/**: then
# land waits for ci.yml's full run there. Read from the main checkout's policy
# and origin's push URL, never the desk's files. 0 yes, 1 no; 2, with why on
# stdout, when it cannot tell, which is never a no.
_land_full() {
  local root="$1" backend="$2" main github="${BERCAIL_UPSTREAM#https://github.com/}" url policy out rc=0
  local -a urls=() ours=()
  # Exit 2 is no origin at all; any other failure is a config git could not read.
  out="$(git -C "$root" remote get-url --push --all origin 2>&1)" || rc=$?
  ((rc != 2)) || return 1
  ((rc == 0)) || { printf "git could not read origin's push URL in %s (%s)" "$root" "${out//$'\n'/ }"; return 2; }
  mapfile -t urls <<<"$out"
  for url in "${urls[@]}"; do
    url="${url%/}" url="${url%.git}"
    [[ "$url" != "https://github.com/$github" && "$url" != "git@github.com:$github" && "$url" != "ssh://git@github.com/$github" ]] \
      || ours+=("$url")
  done
  ((${#ours[@]})) || return 1
  ((${#urls[@]} == 1)) \
    || { printf "origin pushes to %s URLs, one of them %s's: land waits on one pushed ref, so give origin one push URL" "${#urls[@]}" "$github"; return 2; }
  main="$(git_backend_main "$root")" && policy="$(policy_json "$main" 2>/dev/null)" \
    || { printf "the policy of %s's main checkout cannot be read" "$github"; return 2; }
  [[ "$backend" == gh && "$(jq -r .policy.integrate <<<"$policy")" == direct ]] || return 1
}

# Whether NAME is a branch name as written: check-ref-format --branch also
# expands @{-1}, which a push destination cannot.
_land_branch_ok() {
  local out
  out="$(git check-ref-format --branch "$1" 2>/dev/null)" && [[ "$1" != -* && "$out" == "$1" ]]
}

# Why the wait cannot read CI on branch CI, or nothing: an Entire repo's trail
# gates decide, a push to TRUNK would be the land itself, and a full wait
# (FULL 1) reads only land-only refs.
_land_ci_bad() {
  local ci="$1" full="$2" trunk="$3" backend="$4"
  if [[ "$backend" == entire ]]; then
    printf -- "--ci-branch is for a CI wait, and an Entire repo's trail gates decide"
  elif [[ "$ci" == "$trunk" ]]; then
    printf -- '--ci-branch %s is the trunk: pushing the commit there lands it before its CI' "$ci"
  elif ((full)) && [[ "$ci" != bercail-land/* ]]; then
    printf -- '--ci-branch %s is not under bercail-land/, where the full CI runs' "$ci"
  fi
}

# How the workflow file on stdin filters the branches its push trigger runs on:
# any, none, or branches then one pattern a line. Anything else, or a shape of
# on: not read here (multi-line, anchored, escaped, block-scalar YAML), is maybe,
# which land takes as a run. Paths filters are not read: they can only stop a
# run the branches let through.
_land_push_filter() {
  LC_ALL=C awk '
    function unq(s) {
      sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s)
      if (s ~ /^".*"$/ || s ~ /^\047.*\047$/) s = substr(s, 2, length(s) - 2)
      if (s ~ /["\047\\]/) bad = 1
      return s
    }
    function add(k, v,   n, a, i) {
      seen[k] = 1
      if (flow) {
        n = split(substr(v, 2, length(v) - 2), a, ",")
        for (i = 1; i <= n; i++) if (unq(a[i]) != "") list[k] = list[k] unq(a[i]) "\n"
      } else if (v != "") list[k] = list[k] v "\n"
      if (bad) odd = 1
    }
    # A line of on:, its events or push in a shape not read here.
    function check() {
      if (bad || $0 ~ /(^[ \t]*(-[ \t]+)?|[:,[{][ \t]*)[&*!]|^[ \t]*<<|[-:][ \t]*[|>][-+0-9]*$|[\t\r]/ || (!item && k == "") \
        || (flow && raw !~ /\]$/) || (raw ~ /^\{/ && raw !~ /\}$/) || (item && v ~ /: /)) odd = 1
    }
    # A control character, or a YAML line break beyond LF (NEL, LS, PS), splits lines unseen here.
    { sub(/\r$/, ""); if ($0 ~ /[\001-\010\013-\037\177]|\302\205|\342\200[\250\251]/) odd = 1; sub(/(^|[ \t])#.*$/, "") }
    /^[ \t]*$/ || /^(---|\.\.\.)/ { next }
    # An indented root, and the escapes inside a quote, are not read here either.
    !seen1++ && $0 ~ /^[ \t]/ { odd = 1 }
    /\047\047|\\"/ { odd = 1 }
    {
      line = $0; sub(/^ +/, "", line); ind = length($0) - length(line); bad = 0
      item = 0; if (line ~ /^-( |$)/) { item = 1; line = substr(line, 3) }
      k = ""; v = line
      if (!item && (i = index(line, ":")) && (i == length(line) || substr(line, i + 1, 1) == " ")) {
        k = unq(substr(line, 1, i - 1)); v = substr(line, i + 1)
      }
      # A flow list is told from a quoted scalar before its quotes go.
      raw = v; sub(/^[ \t]+/, "", raw); sub(/[ \t]+$/, "", raw)
      flow = raw ~ /^\[/
      v = flow ? raw : unq(raw)
    }
    # Anywhere in the file: a quote or flow list left open, a top-level line that is no key,
    # or a second on: could be a multi-line scalar that shows an on: that is not one.
    ((k != "" || item) && ((raw ~ /^"/ && raw !~ /."$/) || (raw ~ /^\047/ && raw !~ /.\047$/) || (flow && raw !~ /\]$/))) \
      || (ind == 0 && !item && k == "") || (ind == 0 && k == "on" && on) { odd = 1 }
    ind == 0 && !(inon && item) { inon = 0 }
    ind == 0 && k == "on" { on = inon = 1; c1 = -1 }
    !inon { next }
    ind == 0 && !item {
      check()
      if (raw ~ /^\{/) odd = 1
      else if (v == "") next
      else { add("on", v); push = ("\n" list["on"]) ~ /\npush\n/; if (list["on"] !~ /^([a-z_]+\n)+$/) odd = 1 }
      inon = 0; next
    }
    c1 < 0 { c1 = ind }
    ind <= c1 {
      check(); inpush = 0; cur = ""; c2 = -1
      # An event name GitHub could know; any other token is not read here.
      if ((item ? v : k) !~ /^[a-z_]+$/) odd = 1
      if (item) { if (v == "push") push = 1; next }
      if (k != "push") next
      push = inpush = 1
      if (v != "" && v != "null" && v != "~" && v != "{}") odd = 1
      next
    }
    !inpush { next }
    { check() }
    c2 < 0 && !item { c2 = ind }
    !item && ind == c2 { cur = k; add(cur, v); next }
    item && cur != "" && ind >= c2 { add(cur, v) }
    END {
      if (odd || !on) print "maybe"
      else if (!push) print "none"
      else if (seen["branches-ignore"]) print "maybe"
      else if (seen["branches"]) {
        if (list["branches"] ~ /(^|\n)[^!\n]/) printf "branches\n%s", list["branches"]
        else print "maybe"
      }
      else if (seen["tags"] || seen["tags-ignore"]) print "none"
      else print "any"
    }'
}

# Why no workflow in TREE runs on a push to REF, where land's wait reads push
# runs, with the filter to widen, or nothing. It refuses only what it can
# prove: each workflow has no push trigger for branches, or each pattern of its
# push branches that is not a ! exclusion starts, before any glob character,
# with text that a push to REF cannot (a <sha> in REF, a commit not made yet,
# is unknown text). A workflow it cannot read counts as one that runs, and a
# repo with no workflow is not this check's to refuse.
_land_no_push_ci() {
  local root="$1" tree="$2" ref="$3" trunk="$4" known="${3%%<sha>*}" path pat lit n list said=""
  local -a f
  while IFS= read -r -d '' path; do
    [[ "$path" == *.yml || "$path" == *.yaml ]] || continue
    mapfile -t f < <(git -C "$root" cat-file blob "$tree:$path" 2>/dev/null | _land_push_filter)
    case "${f[0]:-maybe}" in
      none) said+="; ${path##*/} has no push trigger for branches"; continue ;;
      branches) ;;
      *) return 0 ;;
    esac
    for pat in "${f[@]:1}"; do
      [[ "$pat" != '!'* ]] || continue
      # Its literal start; a ? or + makes the character before it optional or repeated.
      lit="${pat%%[*?+[\\]*}"
      [[ "$lit" == "$pat" || "${pat:${#lit}:1}" == [*[\\] ]] || lit="${lit%?}"
      n=$((${#lit} < ${#known} ? ${#lit} : ${#known}))
      [[ "${lit:0:n}" != "${known:0:n}" ]] || return 0
    done
    printf -v list '%s, ' "${f[@]:1}"
    said+="; ${path##*/} runs on pushes to ${list%, }"
  done < <(git -C "$root" ls-tree -z --name-only "$tree" .github/workflows/ 2>/dev/null)
  [[ -n "$said" ]] || return 0
  pat="'bercail-land/**'"
  [[ "$ref" == *'<sha>'* ]] || pat="'$ref'"
  printf "no workflow in .github/workflows runs on a push to %s, where land's wait reads CI%s. Add %s to a push branches filter, in this change or on %s first, or land with a --ci-branch one of them takes other than %s" \
    "$ref" "$said" "$pat" "$trunk" "$trunk"
}

# Why a stacked desk cannot land yet, or nothing. A desk cut from another desk's
# branch holds that parent's commit until the parent lands, and its land would put
# it on the trunk too. Dispatch's stackedOn pins the parent task and its head in
# the job's task record; a handoff-spawn --base cut with no such record has its
# handoff line, which names the local parent and the cut. A line from before it did
# has only the base as given: what a bare name was then, today's refs cannot say, so
# any base but the trunk or a literal tag, remote ref or commit is checked, at the
# branch's creation entry in its reflog from before that line.
# The parent is landed once that commit merges into the trunk cleanly without
# changing its tree (patch ids would miss a merge's own resolution and whitespace),
# or the parent task closed as "Landed on <trunk> as <commit>" (the land worker's
# reason) with that commit on the trunk. Anything it cannot prove is refused.
_land_stacked() {
  local root="$1" trunk="$2" branch="$3" main issue job line parent="" task="" head="" base at ref objs scratch tree="" landed old="" rc=0
  local -a f=()
  line="$(jq -c --arg p "$root" 'select(.path == $p)' "$(notify_handoffs_file)" 2>/dev/null | tail -n 1)"
  issue="$(jq -r '.issue // ""' <<<"${line:-null}" 2>/dev/null)"
  [[ -n "$issue" && "$issue" != trail:* ]] || return 0
  main="$(git_backend_main "$root")"
  job="$(SHEP_BD_WAIT=10 _shep_bd_issue "$main" "$issue")" || rc=$?
  ((rc < 2)) || { printf "bd could not read %s to check what it is stacked on (its error is above); rerun once bd answers" "$issue"; return 0; }
  if ((rc == 0)); then
    mapfile -t f < <(jq -r '[.metadata.bercail_task.stack.parents[]? | select(.task)][0] // {} | .task // "", .head // ""' <<<"$job")
    task="${f[0]#task:}" parent="$task" head="${f[1]:-}"
  fi
  if [[ -z "$task" ]]; then
    # A dispatch record without a stack is dispatch's answer (a Not stacked cut).
    ((rc == 1)) || ! jq -e '.metadata.bercail_task' <<<"$job" >/dev/null 2>&1 || return 0
    base="$(jq -r '.base // ""' <<<"$line")"
    [[ -n "$base" ]] || return 0
    if jq -e 'has("cut")' <<<"$line" >/dev/null; then
      parent="$(jq -r '.parent // ""' <<<"$line")" head="$(jq -r .cut <<<"$line")"
      [[ -n "$parent" && "$parent" != "$trunk" ]] || return 0
    else
      parent="${base#refs/heads/}" old=", and its handoff line is too old to say whether $base was a branch"
      [[ "$base" != refs/heads/* ]] || old=" (an old handoff line)"
      [[ "$parent" != "$trunk" && "$base" != refs/tags/* && "$base" != refs/remotes/* && ! "$base" =~ ^[0-9a-f]{40}$ ]] || return 0
      # The cut is the branch's creation entry, written before its handoff line: one in a
      # later second or the same (a branch made again since), or none (expired, or a line
      # with no time), says nothing of the handoff's cut.
      at="$(jq -r '.at // "" | fromdateiso8601? // ""' <<<"$line")"
      head="$(git -C "$root" reflog show --date=unix --format='%H %gd %gs' "refs/heads/$branch" -- 2>/dev/null | tail -n 1)"
      if [[ "$head" =~ ^([0-9a-f]+)\ [^\ ]*@\{([0-9]+)\}\ branch:\ Created\ from\  ]] && ((BASH_REMATCH[2] < at)); then
        head="${BASH_REMATCH[1]}"
      else
        printf "%s was cut from %s, as its handoff records, and neither a task record, the handoff line nor a creation entry of %s from before that line says at what commit, so %s cannot be shown landed" "$issue" "$parent" "$branch" "$parent"
        return 0
      fi
    fi
  fi
  ref="$(_desc_trunk_refs "$root" | head -n 1)"
  [[ -n "$ref" ]] || { printf "%s is stacked on %s, and there is no %s here to show it landed" "$issue" "$parent" "$trunk"; return 0; }
  if [[ -n "$head" ]] && scratch="$(mktemp -d)"; then
    objs="$(jq -rn --arg p "$(git -C "$root" rev-parse --path-format=absolute --git-path objects)" '$p | tojson')"
    tree="$(GIT_OBJECT_DIRECTORY="$scratch" GIT_ALTERNATE_OBJECT_DIRECTORIES="$objs" \
      git -C "$root" merge-tree --write-tree "$ref" "$head" 2>/dev/null)" || tree=""
    rm -rf "$scratch"
    [[ -z "$tree" || "$tree" != "$(git -C "$root" rev-parse "$ref^{tree}")" ]] || return 0
  fi
  if [[ -n "$task" ]]; then
    rc=0
    job="$(SHEP_BD_WAIT=10 _shep_bd_issue "$main" "$task")" || rc=$?
    ((rc < 2)) || { printf "bd could not read %s, the task %s is stacked on (its error is above); rerun once bd answers" "$task" "$issue"; return 0; }
    landed="$(jq -r 'select(.status == "closed") | .close_reason // ""' <<<"$job" 2>/dev/null)"
    if [[ "$landed" =~ ^Landed\ on\ ([^ ]+)\ as\ ([0-9a-f]{7,40})([^0-9a-f]|$) && "${BASH_REMATCH[1]}" == "$trunk" ]] \
      && git -C "$root" merge-base --is-ancestor "${BASH_REMATCH[2]}" "$ref" 2>/dev/null; then
      return 0
    fi
  fi
  [[ -z "$old" ]] || { printf "%s was cut from %s at %s, which does not merge into %s without changing it%s, so it is refused as a parent that cannot be shown landed: land %s first if it is a branch with work to land; if not, the change needs a desk on a branch cut from %s" \
    "$issue" "$parent" "${head:0:12}" "$trunk" "$old" "$parent" "$trunk"; return 0; }
  printf "%s is stacked on %s, which cannot be shown landed: its head as cut, %s, does not merge into %s without changing it%s. Land %s first; then the desk moves HEAD to %s's tip with only its own change staged, and runs /validate again" \
    "$issue" "$parent" "${head:0:12}" "$trunk" "${task:+, and $task is not closed as landed there}" "$parent" "$trunk"
}

# bin/bercail runs land <worktree> and land --wait compiled (src/land.ts,
# src/landWait.ts); land_run, land_wait and the helpers only they call stay as
# the reference tests/land.test.ts and tests/land_parity.test.ts hold the port
# to, while land ask and run are bash's.
# Commit the described tree, unless HEAD already is it (a land rerun after its
# commit), then start the wait on that commit. Where the policy integrates
# straight to the trunk, not once it moved past HEAD: the trunk takes no merge,
# so that commit could not land as it is. A PR's merge is the forge's to check.
land_run() {
  local dir="$1" reviewer="$2" ci="${3:-}" root branch trunk msg sha described name backend moved why full=0 rc=0 ref what style
  local gd saved="" pre
  local hc="${HC_BIN:-hc}"
  local -a wait=()
  root="$(_desc_root "$dir")" || return 1
  branch="$(git -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null)" \
    || { _land_err "$root is on no branch: land a desk's branch, so its CI runs before the trunk"; return 1; }
  trunk="$(git_backend_trunk "$root")"
  [[ "$branch" != "$trunk" ]] \
    || { _land_err "$root is on $trunk itself: land a desk's branch, so its CI runs before $trunk"; return 1; }
  msg="$(_desc_print commit "$root" "$reviewer")" || return 1
  described="$(_desc_meta "$root/$DESC_FILE" tree)"
  # A reviewer is the person's LGTM of this tree, on record: a planning pick approves a plan, not a diff.
  if [[ -n "$reviewer" ]]; then
    why="$(shep_question review-approval "$root" "$described")" || return 1
    jq -e .approved <<<"$why" >/dev/null \
      || { _land_err "refusing --reviewed-by $reviewer: $(jq -r .reason <<<"$why"); ask them for their LGTM on a review card of this tree; nothing was committed"; return 1; }
  fi
  # Read again after the print, whose check only warns of it, so a move seen
  # there or since is refused here.
  style="$(_desc_style "$root")"
  if [[ "$style" == commit ]]; then
    why="$(_land_stacked "$root" "$trunk" "$branch")"
    [[ -z "$why" ]] || { _land_err "refusing to commit: $why; no commit was made"; return 1; }
    moved="$(_desc_base_moved "$root")"
    [[ -z "$moved" ]] || { _land_err "refusing to commit: $moved; send that to the desk; no commit was made"; return 1; }
  fi
  # Before the commit: an interrupted backend probe (130) commits nothing.
  backend="$(git_backend "$root")" || return $?
  why="$(_land_full "$root" "$backend")" || rc=$?
  ((rc != 2)) || { _land_err "$why; nothing was committed"; return 1; }
  # The desk's branch goes with the wait, so it never reads HEAD again.
  wait=(--branch "$branch")
  ((rc != 0)) || { full=1 wait=(--full "$branch"); }
  if [[ -n "$ci" ]]; then
    why="$(_land_ci_bad "$ci" "$full" "$trunk" "$backend")"
    [[ -z "$why" ]] || { _land_err "$why; nothing was committed"; return 1; }
    wait+=(--ci-branch "$ci")
  fi
  # Straight to the trunk the wait reads push runs only: a ref no workflow takes could only time out.
  if [[ "$style" == commit && "$backend" != entire ]] && ((!full)); then
    why="$(_land_no_push_ci "$root" "$described" "${ci:-bercail-land/$branch/<sha>}" "$trunk")"
    [[ -z "$why" ]] || { _land_err "$why; nothing was committed"; return 1; }
  fi
  # Straight to the trunk, which takes no merge commit (a linear-history rule refuses one
  # at the push): a desk's merge of the trunk's tip lands as one commit on that tip.
  gd="$(git -C "$root" rev-parse --absolute-git-dir)"
  if [[ "$style" == commit ]]; then
    saved="$(_land_linear "$root" "$gd" "$trunk")" || return 1
  elif [[ -n "$reviewer" && -n "$(_desc_merge_heads "$root")" ]]; then
    # A PR branch's merge commit under a reviewer's name may be undone below: keep the merge to put back.
    saved="$(_land_keep "$root" "$gd")" || return 1
  fi
  # On a PR branch, a merge under way is committed even when its tree is HEAD's: its trunk parent is the point.
  if [[ -z "$(_desc_merge_heads "$root")" ]] && git -C "$root" diff --cached --quiet; then
    [[ "$(git -C "$root" rev-parse 'HEAD^{tree}')" == "$described" ]] \
      || { _land_err "nothing is staged in $root: the desk stages its change and runs /validate"; return 1; }
    printf 'HEAD is already the described tree; no new commit\n'
  else
    pre="$(git -C "$root" rev-parse HEAD)"
    git -C "$root" commit -q -F - <<<"$msg" || {
      [[ -z "$saved" ]] || _land_unflatten "$root" "$gd" "$saved"
      _land_err "git commit failed in $root; its error is above, and nothing was committed"
      return 1
    }
    # Straight to the trunk, or under a reviewer's name, what git wrote is read back: a hook that
    # changed the tree changed what was described and reviewed. (A PR's commit is otherwise the forge's to show.)
    sha="$(git -C "$root" rev-parse HEAD)"
    if [[ "$style" == commit && "$(git -C "$root" rev-parse "$sha^{tree}" "$sha^@" | tr '\n' ' ')" != "$described $pre " ]] \
      || [[ -n "$reviewer" && "$(git -C "$root" rev-parse "$sha^{tree}")" != "$described" ]]; then
      if [[ -n "$saved" ]]; then _land_unflatten "$root" "$gd" "$saved"; else git -C "$root" reset -q --soft "$pre"; fi
      _land_err "the commit ${sha:0:12} was not the described tree ${described:0:12} on ${pre:0:12} (a hook changed it), so land undid it: what the hook made is staged in $root for the desk to review, and it runs /validate again; no CI wait was started"
      return 1
    fi
  fi
  [[ -z "$saved" ]] || rm -rf "$saved"
  [[ -z "$saved" || "$style" != commit ]] || printf "the desk's merge of %s lands as one commit on its tip, not a merge commit\n" "$trunk"
  sha="$(git -C "$root" rev-parse HEAD)"
  # An Entire repo's CI is its trail's gates, which gh run list never sees: no wait to start.
  if [[ "$backend" == entire ]]; then
    printf 'committed %s on %s: %s\n' "${sha:0:12}" "$branch" "$(head -n 1 <<<"$msg")"
    printf "no CI wait: in an Entire repo the trail's gates decide (entire trail show <n>, from the repo's main checkout)\n"
    printf 'next: git -C %q push origin %q, then link it to its trail\n' "$root" "$branch"
    return 0
  fi
  # Straight to the trunk: CI on a land ref of this commit, so the desk's branch stays off origin.
  if [[ "$style" == commit && -z "$ci" ]] && ((!full)); then
    ci="bercail-land/$branch/$sha"
    wait+=(--ci-branch "$ci")
  fi
  name="land-${sha:0:12}"
  # hc run starts the wait from the Herdr server, so only this env prefix reaches it.
  "$hc" run --bg --name "$name" --cwd "$root" --outlive-parent --no-notify --rm \
    --label bercail.land=wait --label "bercail.land_head=$sha" -- \
    env BERCAIL_ROLE=shep "XDG_STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}" \
    "${BERCAIL_SELF:-bercail}" land --wait "$sha" "${wait[@]}" "$root" </dev/null >/dev/null \
    || { _land_err "committed ${sha:0:12} on $branch, but hc could not start the CI wait (its error is above); rerun the same bercail land command"; return 1; }
  printf 'committed %s on %s: %s\n' "${sha:0:12}" "$branch" "$(head -n 1 <<<"$msg")"
  printf 'waiting for CI on it in hc terminal %s; the result comes to Shep as a land event\n' "$name"
  ref="$ci" what=its
  ((!full)) || ref="${ci:-bercail-land/$branch/$sha}" what="the full"
  # The guard's refspec characters, listed: a range like a-z follows the locale.
  local plain="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/-"
  if [[ -n "$ref" && -z "${ref//["$plain"]/}" ]]; then
    # In single quotes: PowerShell reads {commit} as a script block, bash and the guard read the same word.
    printf "next: git -C %q push origin '%s^{commit}:refs/heads/%s', so %s CI runs on that exact commit\n" \
      "$root" "$sha" "$ref" "$what"
  elif [[ -n "$ref" ]]; then
    # PowerShell takes a curly quote as a quote too: past that alphabet, only bash's quoting holds.
    printf 'next: git -C %q push origin %s^{commit}:refs/heads/%q, so %s CI runs on that exact commit (quoted for bash)\n' \
      "$root" "$sha" "$ref" "$what"
  else
    printf 'next: git -C %q push origin %q, so its CI runs\n' "$root" "$branch"
  fi
}

# Whether TEXT holds one JSON value: gh's answer is one document, and a stream
# of several is no answer, as the compiled wait reads it.
_land_one() {
  [[ "$(jq -s length <<<"$1" 2>/dev/null)" == 1 ]]
}

# timeout 60 gh ARGS </dev/null, read to its end as $(...) reads it, with its
# stderr when the first word is both, else without: its status. $(...) would
# drop a NUL unseen, and no JSON holds one raw, so on a zero exit an answer with
# one prints nothing, which no reader takes for one document; a failure prints
# what gh said without it, for its note. An answer bercail could not keep whole
# (no temporary file, or one it could not write) is LAND_GH_UNREAD, never gh's
# own failure: a caller that falls back on gh failing must not fall back on a
# prefix of an answer, or on none.
LAND_GH_UNREAD=250
_land_gh() {
  local both="$1" out rc wrote
  shift
  out="$(mktemp 2>/dev/null)" || { printf "bercail could not keep gh's answer"; return "$LAND_GH_UNREAD"; }
  # The writer ignores SIGXFSZ: past a file-size limit its write fails (EFBIG) and it
  # exits non-zero, rather than dying of a signal that dumps core.
  if [[ "$both" == both ]]; then
    timeout 60 gh "$@" </dev/null 2>&1 | { trap '' XFSZ; cat >"$out"; }
    rc="${PIPESTATUS[0]}" wrote="${PIPESTATUS[1]}"
  else
    timeout 60 gh "$@" </dev/null 2>/dev/null | { trap '' XFSZ; cat >"$out"; }
    rc="${PIPESTATUS[0]}" wrote="${PIPESTATUS[1]}"
  fi
  if ((wrote != 0)); then
    rm -f "$out"
    printf "bercail could not keep gh's answer"
    return "$LAND_GH_UNREAD"
  fi
  ((rc != 0)) || tr -d '\0' <"$out" | cmp -s - "$out" || : >"$out"
  # Read back whole, or not at all: a read that failed may have given a prefix.
  local text
  if ! text="$(tr -d '\0' <"$out")"; then
    rm -f "$out"
    printf "bercail could not keep gh's answer"
    return "$LAND_GH_UNREAD"
  fi
  rm -f "$out"
  printf '%s' "$text"
  return "$rc"
}

# The push runs of BRANCH at SHA as {status, runs, note}, and with PR set its
# pull_request runs too (a PR repo's CI may run on its PR only), the latest run
# of each workflow and event only, so a run that a newer run of the same commit
# cancelled does not count: ready once they all finished and at least one passed
# (skipped and neutral alone are not a pass), failed once any finished otherwise
# or none passed, else pending. With the GitHub repo REPO (host/owner/name), read
# there, and ready only once the latest run of the workflow file ci.yml on
# exactly SHA and BRANCH passed too. The runs are _land_latest's when it has
# them all, else GitHub's filtered run search's; none when its answer could not
# be read whole. Each gh call has 60 seconds, as _land_latest's: a gh that never
# answers could hold the wait past its limit.
_land_ci() {
  local root="$1" sha="$2" branch="$3" repo="${4:-}" pr="${5:-}" raw ci on all='[]' latest
  local -a pin=() events=(push)
  [[ -z "$repo" ]] || pin=(--repo "$repo")
  [[ -z "$pr" ]] || events=(push pull_request)
  latest="$(cd "$root" && _land_latest "$sha" "$branch" "$repo")" \
    || { printf '%s\n' '{"status":"pending","runs":[],"note":"gh api'\''s answer could not be read whole"}'; return 0; }
  [[ -z "$latest" ]] || all="$(jq -c 'map(select(.event | IN($ARGS.positional[])))' --args "${events[@]}" <<<"$latest")"
  # One list per event, as gh run list takes one --event: a list of every event
  # could be cut short by others' runs before a failed one.
  for on in "${events[@]}"; do
    [[ -z "$latest" ]] || break
    raw="$(cd "$root" && _land_gh both run list "${pin[@]}" --commit "$sha" --branch "$branch" --event "$on" \
      --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50)" \
      || { jq -nc --arg e "${raw//$'\n'/ }" '{status: "pending", runs: [], note: "gh run list failed: \($e)"}'; return 0; }
    all="$(_land_one "$raw" && jq -ec --argjson all "$all" --arg on "$on" 'select(type == "array") | $all + map(.event = $on)' <<<"$raw" 2>/dev/null)" \
      || { printf '%s\n' '{"status":"pending","runs":[],"note":"gh run list printed no list of runs"}'; return 0; }
  done
  ci="$(jq -ec --arg pr "$pr" '
    def ok: . == "success" or . == "skipped" or . == "neutral";
    group_by([.workflowDatabaseId, .event]) | map(max_by([.databaseId, .attempt]))
    | map({name, conclusion, url}) as $runs
    | if length == 0 then {status: "pending", runs: [], note: "no CI run for it yet: is the branch pushed to origin\(if $pr == "" then "" else ", with its PR open" end)?"}
      elif any(.[]; .status == "completed" and (.conclusion | ok | not)) then {status: "failed", runs: $runs}
      elif all(.[]; .status == "completed") and any(.[]; .conclusion == "success") then {status: "ready", runs: $runs}
      elif all(.[]; .status == "completed") then {status: "failed", runs: $runs}
      else {status: "pending", runs: $runs, note: "CI still running"} end' <<<"$all" 2>/dev/null)" \
    || ci='{"status":"pending","runs":[],"note":"gh run list printed no list of runs"}'
  [[ -n "$repo" && "$(jq -r .status <<<"$ci")" == ready ]] || { printf '%s\n' "$ci"; return 0; }
  # By the workflow's file, not its name: another workflow called CI is not it.
  if [[ -n "$latest" ]]; then
    raw="$(cd "$root" && _land_gh both workflow list "${pin[@]}" --json id,path --limit 1000)" \
      || { jq -c --arg e "${raw//$'\n'/ }" '.status = "pending" | .note = "gh workflow list failed: \($e)"' <<<"$ci"; return 0; }
    raw="$(_land_one "$raw" && jq -c --argjson runs "$latest" '[.[] | select(.path == ".github/workflows/ci.yml") | .id] as $ci
      | [$runs[] | select(.event == "push" and (.workflowDatabaseId | IN($ci[])))]' <<<"$raw" 2>/dev/null)" || raw=""
  else
    raw="$(cd "$root" && _land_gh both run list "${pin[@]}" --workflow ci.yml --commit "$sha" --branch "$branch" --event push \
      --json databaseId,attempt,headSha,headBranch,status,conclusion --limit 50)" \
      || { jq -c --arg e "${raw//$'\n'/ }" '.status = "pending" | .note = "gh run list --workflow ci.yml failed: \($e)"' <<<"$ci"; return 0; }
  fi
  _land_one "$raw" && jq -ec --argjson ci "$ci" --arg sha "$sha" --arg branch "$branch" '
    select(type == "array")
    | (map(select(.headSha == $sha and .headBranch == $branch)) | sort_by(.databaseId, .attempt) | last) as $run
    | if $run == null then $ci + {status: "pending", note: "no ci.yml run for it yet: is it pushed to origin?"}
      elif $run.status != "completed" then $ci + {status: "pending", note: "ci.yml still running"}
      elif $run.conclusion == "success" then $ci
      else $ci + {status: "failed"} end' <<<"$raw" 2>/dev/null \
    || jq -c '.status = "pending" | .note = "gh run list --workflow ci.yml printed no list of runs"' <<<"$ci"
}

# What Shep reads, from facts only: no desk-authored text. CI read on REF, land's
# own bercail-land/BRANCH/SHA, makes a ready event say to delete that ref too, and
# carry it as land.delete, from which Shep's inbox writes the guard's delete command
# whole: the text is cut at 300 characters.
_land_event() {
  local root="$1" sha="$2" branch="$3" ci="$4" minutes="$5" ref="$6" repo main info trunk moved
  main="$(git_backend_main "$root" 2>/dev/null || printf '%s' "$root")"
  repo="$(basename "$main")"
  info="$(notify_desk_info "$root" "")"
  trunk="$(git_backend_trunk "$root")"
  moved="$(git -C "$root" rev-parse --verify --quiet "refs/heads/$branch" || true)"
  jq -nc --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg sha "$sha" --arg branch "$branch" \
    --arg repo "$repo" --arg root "$root" --argjson ci "$ci" --argjson desk "$info" --arg min "$minutes" \
    --arg trunk "$trunk" --arg moved "$moved" --arg ref "$ref" --arg main "$main" '
    ($sha[0:12]) as $short
    | ([$ci.runs[] | select(.conclusion != "success") | "\(.name) \(.conclusion // "unfinished")"] | join(", ")) as $bad
    | (if $ci.status == "ready" and $moved != $sha then "moved" else $ci.status end) as $status
    | {source: "bercail", schema: "bercail.land/v1", kind: "land", sink: "shep", at: $at,
       event_id: "land:\($sha):\($at)",
       land: ({status: $status, head: $sha, branch: $branch, runs: $ci.runs}
         + (if $status == "ready" and $ref == "bercail-land/\($branch)/\($sha)"
            then {delete: {dir: $main, ref: "refs/heads/\($ref)", old: $sha}} else {} end)),
       space: {repo: $repo, checkout_path: $root}, desk: {issue: $desk.issue, issue_title: $desk.issue_title},
       text: (
         if $status == "ready" then "\($branch) at \($short) in \($repo) is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin \($sha):\($trunk))"
           + (if $ref == "bercail-land/\($branch)/\($sha)" then ", then delete its CI ref." else "." end)
         elif $status == "moved" then "CI passed on \($branch) at \($short) in \($repo), but the branch has moved on to \($moved[0:12]). Do not land it: the new commits need review and their own bercail land."
         elif $status == "failed" then "CI did not pass on \($branch) at \($short) in \($repo) (\($bad)). Do not land it: the desk fixes it."
         else "No CI result for \($branch) at \($short) in \($repo) after \($min) minutes (\($ci.note // "CI still running")). Do not land it yet." end)}'
}

# Write the event whole into Shep's inbox (tmp, then mv), as the follower does.
_land_enqueue() {
  local event="$1" inbox name tmp
  inbox="$(shep_inbox_dir)"
  [[ -n "$inbox" ]] || { _land_err "no Shep inbox in $(shep_state_dir): start Shep once; the event was: $event"; return 1; }
  name="$(jq -r '.event_id' <<<"$event" | tr -c 'A-Za-z0-9._-' '_').json"
  tmp="$(umask 077 && mktemp "$inbox/.event.XXXXXX")" || return 1
  printf '%s\n' "$event" >"$tmp" && mv -f "$tmp" "$inbox/$name"
}

# Poll SHA's CI until it is ready or failed, or the time is up (timeout); then
# one event. A ready commit the branch has moved past is moved, never ready.
# With --full BRANCH, where _land_full says so and only there: ci.yml's run on
# SHA's land ref, bercail-land/BRANCH/SHA, read from bercail's GitHub repo.
# Otherwise the push runs on --branch BRANCH, the desk's branch land committed
# on (HEAD, for a wait started by hand), and its pull_request runs too where the
# policy does not integrate straight to the trunk. With --ci-branch NAME, SHA's CI on
# origin's NAME instead; BRANCH stays the desk's, for the event and the moved check.
land_wait() {
  local sha="$1" dir="$2" full="${3:-}" named="${4:-}" desk="${5:-}" root branch ci start now event backend why rc=0 ref repo="" pr=""
  local poll="${BERCAIL_LAND_POLL:-30}" limit="${BERCAIL_LAND_TIMEOUT:-7200}"
  root="$(_desc_root "$dir")" || return 1
  backend="$(git_backend "$root")" || return $?
  why="$(_land_full "$root" "$backend")" || rc=$?
  ((rc != 2)) || { _land_err "$why; no wait started"; return 1; }
  if ((rc == 0)); then
    [[ -n "$full" ]] \
      || { _land_err "$root lands on its full CI run: wait with --full <branch>, as bercail land $root starts it"; return 1; }
    branch="$full" ref="bercail-land/$full/$sha" repo="${BERCAIL_UPSTREAM#https://}"
  else
    [[ -z "$full" ]] || { _land_err "--full is for bercail's own repo landing straight to its trunk on gh, and $root is not that"; return 1; }
    branch="${desk:-$(git -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null)}" \
      || { _land_err "$root is on no branch: the wait reads the CI of the branch land committed on"; return 1; }
    ref="$branch"
    [[ "$(_desc_style "$root")" != pr ]] || pr=1
  fi
  if [[ -n "$named" ]]; then
    why="$(_land_ci_bad "$named" "$((rc == 0))" "$(git_backend_trunk "$root")" "$backend")"
    [[ -z "$why" ]] || { _land_err "$why; no wait started"; return 1; }
    ref="$named"
  fi
  start="$(date +%s)"
  while :; do
    ci="$(_land_ci "$root" "$sha" "$ref" "$repo" "$pr")"
    [[ "$(jq -r .status <<<"$ci")" == pending ]] || break
    now="$(date +%s)"
    ((now - start < limit)) || break
    sleep "$poll"
  done
  ci="$(jq -c 'if .status == "pending" then .status = "timeout" else . end' <<<"$ci")"
  event="$(_land_event "$root" "$sha" "$branch" "$ci" "$(((limit + 59) / 60))" "$ref")" \
    || { _land_err "could not write the land event for ${sha:0:12}; CI said: $ci"; return 1; }
  printf 'CI on %s: %s\n' "${sha:0:12}" "$(jq -r .land.status <<<"$event")"
  _land_enqueue "$event"
}

# The runs of SHA on BRANCH among the latest 100 of the GitHub repo REPO
# ([host/]owner/name, or the current directory's), as gh run list prints them
# with headSha, headBranch and event: all of them, or nothing. GitHub's filtered
# run search can miss a finished run for hours while this list shows it. Each
# run has one GitHub Actions check suite, shared by its attempts, and GitHub
# lists a commit's suites by the commit, so the list has them all when their
# suites are exactly SHA's on BRANCH. Short of all of them, a red run that fell
# off the list could leave a green one to decide; and a run whose status or
# conclusion is not its suite's, read after the list, may be an attempt a rerun
# replaced. Either way, nothing, and the caller reads the filtered search. A gh
# that answered with anything but one JSON document, or an answer bercail could
# not keep whole, returns 2: that poll has no verdict, since the filtered search
# could then pass a run this answer shows red.
_land_latest() {
  local sha="$1" branch="$2" repo="${3:-}" slug="{owner}/{repo}" runs suites
  local -a host=()
  [[ -z "$repo" ]] || slug="$repo"
  [[ "$repo" != */*/* ]] || host=(--hostname "${repo%%/*}") slug="${repo#*/}"
  local rc=0
  runs="$(_land_gh out api "${host[@]}" "repos/$slug/actions/runs?per_page=100")" || rc=$?
  ((rc != LAND_GH_UNREAD)) || return 2
  ((rc == 0)) || return 0
  _land_one "$runs" || return 2
  suites="$(_land_gh out api "${host[@]}" "repos/$slug/commits/$sha/check-suites?per_page=100")" || rc=$?
  ((rc != LAND_GH_UNREAD)) || return 2
  ((rc == 0)) || return 0
  _land_one "$suites" || return 2
  # Each answer is its own document: jq skips a BOM only at the start of its input.
  suites="${suites#$'\xef\xbb\xbf'}"
  # jq's runtime error (5) is an answer of another shape: no runs, and the filtered
  # search decides. Any other failure (no memory, a signal) is no verdict.
  local joined jrc=0
  joined="$(jq -sc --arg sha "$sha" --arg branch "$branch" '
    select(.[1].total_count == (.[1].check_suites | length))
    | ([.[1].check_suites[] | select(.app.slug == "github-actions" and .head_branch == $branch)]
      | map({key: (.id | tostring), value: .}) | from_entries) as $suite
    | [.[0].workflow_runs[] | select(.head_sha == $sha and .head_branch == $branch)]
    | select(length > 0 and (map(.check_suite_id | tostring) | sort) == ($suite | keys)
      and all(.[]; [.status, .conclusion] == ($suite[.check_suite_id | tostring] | [.status, .conclusion])))
    | map({databaseId: .id, attempt: .run_attempt, workflowDatabaseId: .workflow_id, name, url: .html_url,
        headSha: .head_sha, headBranch: .head_branch, event, status, conclusion})' \
    2>/dev/null <<<"$runs"$'\n'"$suites")" || jrc=$?
  ((jrc == 0 || jrc == 5)) || return 2
  [[ -z "$joined" ]] || printf '%s\n' "$joined"
}

# Why ROOT's repo cannot land from one card, or nothing: integration direct with
# a trusted push = "main", on the gh backend, with a required_ci gate.
_land_profile() {
  local root="$1" policy backend
  policy="$(policy_json "$root")" || { printf 'its policy cannot be read'; return 0; }
  backend="$(git_backend "$root")"
  jq -r --arg backend "$backend" '
    if $backend != "gh" then "its git backend is \($backend), not gh"
    elif .trusted != true then "its policy is not trusted"
    elif .policy.integrate != "direct" then "it integrates by \(.policy.integrate), not straight to the trunk"
    elif .policy.push != "main" then "its policy says push = \(.policy.push), not main"
    elif (.policy.required_ci // []) == [] then "its policy names no required_ci workflow"
    else empty end' <<<"$policy"
}

# Keep ROOT's HEAD, merge and rerere files and description in a new folder, for
# _land_unflatten to put back. Prints the folder.
_land_keep() {
  local root="$1" gd="$2" saved name
  saved="$(mktemp -d)" && git -C "$root" rev-parse HEAD >"$saved/HEAD" && cp "$root/$DESC_FILE" "$saved/description.md" \
    || { rm -rf "$saved"; _land_err "could not keep $root's merge state to put back, so it was left as it is"; return 1; }
  for name in MERGE_HEAD MERGE_MSG MERGE_MODE MERGE_RR AUTO_MERGE ORIG_HEAD; do
    [[ ! -f "$gd/$name" ]] || cp "$gd/$name" "$saved/$name" \
      || { rm -rf "$saved"; _land_err "could not keep $root's $name to put back, so its merge was left as it is"; return 1; }
  done
  printf '%s\n' "$saved"
}

# Keep ROOT's merge (_land_keep), end it, and put HEAD on TIP with the tree staged as it was.
# Prints the folder, for _land_unflatten.
_land_flatten() {
  local root="$1" gd="$2" tip="$3" saved
  saved="$(_land_keep "$root" "$gd")" || return 1
  git -C "$root" merge --quit && git -C "$root" reset -q --soft "$tip" \
    || { _land_unflatten "$root" "$gd" "$saved"; _land_err "could not put HEAD on ${tip:0:12} with the merged tree staged in $root; its merge is as it was"; return 1; }
  printf '%s\n' "$saved"
}

# Where the trunk takes no merge commit: a merge of the trunk's tip, under way or committed
# as HEAD, is flattened onto the tip (_land_flatten), so land commits its exact tree as one
# commit whose only parent is the tip. Any other merge is refused, as is a description not
# measured from the tip: the flat commit carries the whole change since the tip, and that
# is what must have been described and reviewed. Prints _land_flatten's folder, or nothing
# with no merge.
_land_linear() {
  local root="$1" gd="$2" trunk="$3" ref tip="" heads base fix
  ref="$(_desc_trunk_refs "$root" | head -n 1)"
  [[ -z "$ref" ]] || tip="$(git -C "$root" rev-parse "$ref^{commit}")"
  heads="$(_desc_merge_heads "$root")"
  if [[ -n "$heads" ]]; then
    [[ -n "$tip" && "$heads" == "$tip" ]] \
      || { _land_err "$root is merging something other than $trunk's tip${tip:+ (${tip:0:12})}, and $trunk takes no merge commit: the desk merges only $trunk's tip, or ends the merge, and runs /validate again; nothing was committed"; return 1; }
    [[ ! -e "$gd/MERGE_AUTOSTASH" ]] \
      || { _land_err "$root's merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again; nothing was committed"; return 1; }
  elif [[ -z "$tip" || -z "$(git -C "$root" rev-list --merges "$tip..HEAD")" ]]; then
    return 0
  else
    [[ "$(git -C "$root" rev-parse HEAD^@ | tail -n +2)" == "$tip" ]] \
      || { _land_err "$root's branch holds a merge commit other than HEAD's merge of $trunk's tip (${tip:0:12}), and $trunk takes no merge commit: the desk brings its change onto $trunk's tip as one staged change and runs /validate again; nothing was committed"; return 1; }
  fi
  base="$(_desc_meta "$root/$DESC_FILE" base)"
  if [[ "$base" != "$tip" ]]; then
    fix="the desk runs /validate again"
    [[ -n "$heads" ]] || fix="the desk puts its change on $trunk's tip as one staged change (git reset --soft ${tip:0:12}) and runs /validate again"
    _land_err "the description in $root was measured from ${base:0:12}, not $trunk's tip (${tip:0:12}), where its merge lands as one commit: $fix; nothing was committed"
    return 1
  fi
  [[ "$(_desc_meta "$root/$DESC_FILE" tree)" != "$(git -C "$root" rev-parse "$tip^{tree}")" ]] \
    || { _land_err "the merged tree in $root is $trunk's own tip: $trunk already has this change, so there is nothing to land; nothing was committed"; return 1; }
  _land_flatten "$root" "$gd" "$tip"
}

# Put back a desk's merge as _land_flatten found it: HEAD, the merge's own files, ORIG_HEAD
# (which the reset rewrites) and the description, from SAVED.
_land_unflatten() {
  local root="$1" gd="$2" saved="$3" name ok=0
  # HEAD stays where a commit that failed left it: git refuses a reset in the middle of a merge.
  [[ "$(git -C "$root" rev-parse HEAD)" == "$(cat "$saved/HEAD")" ]] || git -C "$root" reset -q --soft "$(cat "$saved/HEAD")" || ok=1
  for name in MERGE_HEAD MERGE_MSG MERGE_MODE MERGE_RR AUTO_MERGE ORIG_HEAD; do
    if [[ -f "$saved/$name" ]]; then cp "$saved/$name" "$gd/$name" || ok=1; else rm -f "$gd/$name"; fi
  done
  cp "$saved/description.md" "$root/$DESC_FILE" || ok=1
  # The only copy stays when any of it could not be put back.
  ((ok == 0)) || { _land_err "could not put all of $root's merge back; its saved state is in $saved"; return 1; }
  rm -rf "$saved"
}

# One land card for a desk's described change, through the ledger's land-create,
# which pins every fact. It refuses, with the fix, what one pick cannot land.
land_ask() {
  local dir="$1" root gd common branch trunk why issue remote head title card token flat="" saved=""
  root="$(_desc_root "$dir")" || return 1
  gd="$(git -C "$root" rev-parse --absolute-git-dir)"
  common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)"
  [[ "$gd" != "$common" ]] \
    || { _land_err "$root is the repo's main checkout: land a desk's own worktree"; return 1; }
  branch="$(git -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null)" \
    || { _land_err "$root is on no branch: land a desk's branch"; return 1; }
  trunk="$(git_backend_trunk "$root")"
  [[ "$branch" != "$trunk" ]] || { _land_err "$root is on $trunk itself: land a desk's branch"; return 1; }
  # The repo's policy, as its main checkout has it: a desk's edit to the file on its branch
  # does not change what lands it.
  why="$(_land_profile "$(git_backend_main "$root")")"
  [[ -z "$why" ]] || { _land_err "one land card cannot land this repo: $why; land it as before, with bercail land $root"; return 1; }
  issue="$(notify_desk_info "$root" "" | jq -r '.issue // empty')"
  [[ -n "$issue" && "$issue" != trail:* ]] \
    || { _land_err "$root has no beads issue in its handoff record: a land card closes the job it lands"; return 1; }
  remote="$(git -C "$root" ls-remote origin "refs/heads/$trunk" | awk -v ref="refs/heads/$trunk" '$2 == ref { print $1 }')" \
    || { _land_err "could not read $trunk on origin; nothing was asked"; return 1; }
  desc_state "$root" | jq -e '.fails | length == 0' >/dev/null \
    || { _land_err "the description of $root does not check out (bercail describe check $root): the desk runs /validate"; return 1; }
  # A desk that merged the trunk into its branch: the trunk takes one commit, never a merge,
  # so the merge's exact tree lands as one commit on the trunk's tip. HEAD moves there with
  # the staged tree as it is, and the description's stamp records that tip as its base. A
  # card the ledger then refuses puts the merge back as it was.
  if git -C "$root" rev-parse --quiet --verify MERGE_HEAD >/dev/null; then
    [[ "$(grep -c . "$gd/MERGE_HEAD")" == 1 && -n "$remote" && "$(git -C "$root" rev-parse MERGE_HEAD)" == "$remote" ]] \
      || { _land_err "$root is merging something other than $trunk on origin (${remote:0:12}): the desk merges only $trunk's tip, or ends the merge, and runs /validate again"; return 1; }
    [[ -z "$(git -C "$root" diff --name-only --diff-filter=U)" ]] \
      || { _land_err "$root still has merge conflicts: the desk resolves and stages them, and runs /validate again"; return 1; }
    [[ ! -e "$gd/MERGE_AUTOSTASH" ]] \
      || { _land_err "$root's merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again"; return 1; }
    saved="$(_land_flatten "$root" "$gd" "$remote")" || return 1
    _desc_stamp "$root" >/dev/null \
      || { _land_unflatten "$root" "$gd" "$saved"; _land_err "could not stamp the description on $trunk's tip in $root; its merge is as it was, and nothing was asked"; return 1; }
    flat=" The desk's merge of $trunk lands as one commit with its exact tree."
  fi
  head="$(git -C "$root" rev-parse HEAD)"
  [[ -n "$remote" && "$head" == "$remote" ]] \
    || { _land_err "HEAD in $root is ${head:0:12}, not $trunk on origin (${remote:0:12}): the desk brings its staged change onto $trunk's tip and runs /validate again, so the tree the person reviews is the tree that lands"; return 1; }
  title="$(_desc_title "$root/$DESC_FILE")"
  card="$(jq -nc --arg id "land-ask-$issue-$(date +%s%N)-$$" --arg prompt "Land: $title" --arg wt "$root" --arg issue "$issue" \
    '{requestId: $id, prompt: $prompt, origin: {event: "land-ask:\($issue)", session: "shep", entry: null}, worktree: $wt, issue: $issue}' \
    | shep_question land-create)" || {
    why="no land card was put up (the ledger's reason is above)"
    [[ -z "$saved" ]] || { _land_unflatten "$root" "$gd" "$saved"; why+="; the desk's merge is as it was"; }
    _land_err "$why"
    return 1
  }
  [[ -z "$saved" ]] || rm -rf "$saved"
  token="$(jq -r '"\(.id)@\(.revision)"' <<<"$card")"
  jq -r --arg token "$token" --arg flat "$flat" '
    "\($token) is up on the Decisions panel: \(.options | join(" or ")).\($flat) "
    + (if .land.review.required then "It needs the person'"'"'s LGTM: it touches \(.land.review.highStakes | join(", "))." else "No LGTM needed." end)
    + " Its pick runs the rest, and the result comes to you as one land event."' <<<"$card"
}

# The land worker's state, set once it claimed its card.
LAND_TOKEN="" LAND_LOG="" LAND_COMMIT="" LAND_DONE=0 LAND_CHILD="" LAND_WT="" LAND_TRUSTED="" LAND_LANDED=0
LAND_WARNINGS=()

# Run ARGV under a time limit of $1 seconds, in its own process group, stdin
# closed, its output in the log. Exits as the command did; 124 or above 128 is
# killed or out of time.
_land_exec() {
  local limit="$1" rc=0
  shift
  timeout -k 10 "$limit" "$@" </dev/null >>"$LAND_LOG" 2>&1 &
  LAND_CHILD=$!
  wait "$LAND_CHILD" || rc=$?
  LAND_CHILD=""
  return "$rc"
}

# The ledger's step the chain starts now, and what it says.
_land_step() {
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "${2:-}" >>"$LAND_LOG"
  shep_question land-step "$LAND_TOKEN" "$@" | jq -e .accepted >/dev/null \
    || _land_stop unknown "the ledger refused its $1 step"
}

# The chain's one result, then its one land event; the worker ends. Past the trunk
# push the change landed: a later stop is a warning on landed, and the job stays open.
_land_stop() {
  local outcome="$1" why="${2:-}" input
  if [[ "$outcome" != landed && "$LAND_LANDED" -eq 1 ]]; then
    LAND_WARNINGS+=("the chain stopped after the trunk push ($why), so cleanup, sync or close may not have run, and the job stays open")
    outcome=landed why=""
  fi
  input="$(jq -nc --arg token "$LAND_TOKEN" --arg outcome "$outcome" --arg commit "$LAND_COMMIT" --arg why "$why" \
    --arg log "$LAND_LOG" --arg trusted "$LAND_TRUSTED" --args '{token: $token, outcome: $outcome,
      commit: (if $commit == "" then null else $commit end), warnings: $ARGS.positional, log: $log}
      + (if $why == "" then {} else {why: $why} end) + (if $trusted == "" then {} else {trusted: $trusted} end)' \
    "${LAND_WARNINGS[@]}")"
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$outcome" "$why" >>"$LAND_LOG"
  LAND_DONE=1
  shep_question land-result <<<"$input" >/dev/null || _land_err "could not record $outcome for $LAND_TOKEN; Shep's sweep records it as unknown"
  shep_question land-tell "$LAND_TOKEN" >/dev/null || _land_err "could not tell Shep of $LAND_TOKEN; Shep's sweep tells it"
  printf '%s: %s%s\n' "$LAND_TOKEN" "$outcome" "${why:+ ($why)}"
  exit 0
}

# A worker that ends any other way after its claim: its step may have half run.
_land_died() {
  [[ "$LAND_DONE" -eq 1 || -z "$LAND_TOKEN" ]] && return 0
  [[ -z "$LAND_CHILD" ]] || kill -KILL -- "-$LAND_CHILD" 2>/dev/null || true
  _land_stop unknown "its worker stopped before it recorded a result"
}

# Every pinned fact read again (land-check), and the git backend still gh, as
# land ask required. With the chain's commit, HEAD must be that commit; with
# --landed, the trunk on the remote too. Prints why not.
_land_fresh() {
  local out backend
  backend="$(git_backend "$LAND_WT" 2>/dev/null)" || backend="unknown"
  [[ "$backend" == gh ]] || { printf 'the git backend is now %s, not gh' "$backend"; return 1; }
  out="$(shep_question land-check "$LAND_TOKEN" "$@")" || { printf 'the check could not run'; return 1; }
  jq -e '.status == "fresh"' <<<"$out" >/dev/null && return 0
  jq -r '.reasons | join(", ")' <<<"$out"
  return 1
}

# The guard's own decision on COMMAND as Shep, and the facts it pins: a veto. It
# must say EXPECTED, and pin exactly the facts WANT (JSON). Prints why not.
_land_decide() {
  local bin="$1" command="$2" expected="$3" want="$4" cwd="$5" out
  out="$(jq -nc --arg c "$command" --arg d "$cwd" '{command: $c, cwd: $d}' | "$bin" guard decide 2>>"$LAND_LOG")" \
    || { printf 'the guard could not decide on it'; return 1; }
  jq -e --arg want "$expected" '.action == $want' <<<"$out" >/dev/null \
    || { jq -r --arg want "$expected" '"the guard says \(.action), not \($want)\(if .reason then ": " + .reason else "" end)"' <<<"$out"; return 1; }
  jq -e --argjson want "$want" '.facts == $want' <<<"$out" >/dev/null \
    || { jq -rc '"the guard pins it to other facts: \(.facts // .why)"' <<<"$out"; return 1; }
}

# The facts the guard pins a push of SHA to REF from DIR to: the card's URL and no other.
_land_push_facts() {
  jq -nc --arg dir "$1" --arg gd "$(realpath "$(git -C "$1" rev-parse --absolute-git-dir)")" --arg url "$2" --arg spec "$3:$4" \
    '{kind: "push", dir: $dir, gitDir: $gd, url: $url, refspecs: [$spec]}'
}

# The facts the guard pins a delete of REF at SHA from DIR to: the card's URL and no other.
_land_delete_facts() {
  jq -nc --arg dir "$1" --arg gd "$(realpath "$(git -C "$1" rev-parse --absolute-git-dir)")" --arg url "$2" \
    --arg ref "$3" --arg old "$4" \
    '{kind: "push", dir: $dir, gitDir: $gd, url: $url, refspecs: [], deletes: [{ref: $ref, old: $old}]}'
}

# A branch's commit on the remote at URL, or nothing.
_land_remote() {
  local dir="$1" url="$2" ref="$3"
  timeout 60 git -C "$dir" ls-remote --end-of-options "$url" "$ref" </dev/null | awk -v ref="$ref" '$2 == ref { print $1 }'
}

# The required workflows' push runs of the chain's commit on its CI branch, as
# {state, passed, total, why}: green when each one's latest run is completed
# with success; failed once any is completed otherwise; else pending. A list as
# long as its limit may be cut short, so it is never green. The runs are
# _land_latest's when it has them all, else GitHub's filtered run search's;
# pending when either answer could not be read whole.
_land_gate() {
  local github="$1" sha="$2" branch="$3" ids="$4" limit="${BERCAIL_LAND_RUN_LIMIT:-100}" raw
  raw="$(_land_latest "$sha" "$branch" "$github")" \
    || { jq -nc '{state: "pending", passed: 0, total: 0, why: "gh api'\''s answer could not be read whole"}'; return 0; }
  if [[ -n "$raw" ]]; then
    # All of them, so never cut short.
    raw="$(jq -c 'map(select(.event == "push"))' <<<"$raw")" limit=101
  else
    raw="$(_land_gh both run list --repo "$github" --commit "$sha" --branch "$branch" --event push \
      --json databaseId,workflowDatabaseId,headBranch,headSha,attempt,status,conclusion --limit "$limit")" \
      || { jq -nc --arg e "${raw//$'\n'/ }" '{state: "pending", passed: 0, total: 0, why: "gh run list failed: \($e)"}'; return 0; }
  fi
  _land_one "$raw" && jq -ec --arg sha "$sha" --arg branch "$branch" --argjson ids "$ids" --argjson limit "$limit" '
    select(type == "array") | . as $all
    | [$ids[] as $w | {path: $w.path, run: ([$all[] | select(.workflowDatabaseId == $w.id and .headSha == $sha and .headBranch == $branch)]
        | sort_by(.databaseId, .attempt) | last)}] as $req
    | ([$req[] | select(.run.status == "completed" and .run.conclusion == "success")] | length) as $passed
    | [$req[] | select(.run.status == "completed" and .run.conclusion != "success")] as $bad
    | {passed: $passed, total: ($ids | length)}
    + if ($bad | length) > 0 then {state: "failed", why: ([$bad[] | "\(.path) \(.run.conclusion)"] | join(", "))}
      elif ($all | length) >= $limit then {state: "pending", why: "the run list may be cut short at \($limit) runs"}
      elif $passed == ($ids | length) then {state: "green"}
      else {state: "pending", why: ([$req[] | select(.run == null) | "\(.path) has no run"] + [$req[] | select(.run != null and .run.status != "completed") | "\(.path) is \(.run.status)"] | join(", "))} end' \
    <<<"$raw" 2>/dev/null \
    || jq -nc '{state: "pending", passed: 0, total: 0, why: "gh run list printed no list of runs"}'
}

# The worker on the person's Ship it: claim it, then each effect in order, each
# with its own facts checked again just before it runs. A stop is final: nothing
# is retried or replayed, and the result comes to Shep as one land event.
land_chain() {
  local token="$1" claim q wt branch head tree base trunk issue url github ci_ref ids reviewer bin desk
  local main msg sha why ci state said="" poll limit start lock fd remote var rc dir trust landed
  local -a f
  [[ "$token" =~ ^Q[1-9][0-9]*@[1-9][0-9]*$ ]] || { _land_err "land run takes a card's Qn@rev token"; return 1; }
  # No inherited git addressing or config: the facts are read, and the effects run, on the pinned repo.
  for var in GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_NAMESPACE GIT_ALTERNATE_OBJECT_DIRECTORIES $(compgen -e | grep '^GIT_CONFIG' || true); do
    unset "$var"
  done
  export GIT_TERMINAL_PROMPT=0
  claim="$(shep_question land-claim "$token")" || return 1
  if ! jq -e .accepted <<<"$claim" >/dev/null; then
    printf 'not run: %s\n' "$(jq -r .reason <<<"$claim")"
    return 0
  fi
  LAND_TOKEN="$token"
  dir="$(dirname "$(shep_state_dir)")/land"
  (umask 077 && mkdir -p "$dir" && : >>"$dir/${token/@/-}.log")
  LAND_LOG="$dir/${token/@/-}.log"
  trap _land_died EXIT
  trap 'exit 1' TERM INT HUP
  q="$(shep_question get "$token")" || _land_stop unknown "its card could not be read"
  mapfile -t f < <(jq -r '.target.worktree, .target.branch, .target.head, .target.stagedTree, .target.base,
    .target.baseRef, .target.issue, .land.url, .land.github, .land.ciRef, (.land.reviewer // ""), .land.bercail,
    .target.desk, (.land.policyTrust // "")' <<<"$q")
  wt="${f[0]}" branch="${f[1]}" head="${f[2]}" tree="${f[3]}" base="${f[4]}" trunk="${f[5]}" issue="${f[6]}"
  url="${f[7]}" github="${f[8]}" ci_ref="${f[9]}" reviewer="${f[10]}" bin="${f[11]}" desk="${f[12]}" trust="${f[13]}"
  ids="$(jq -c .land.requiredCi <<<"$q")"
  LAND_WT="$wt"
  cd / || _land_stop unknown "could not leave the worktree's folder"

  _land_step check
  why="$(_land_fresh)" || _land_stop changed "$why"
  # The pushes run from the main checkout, which shares the worktree's objects: the guard
  # decides them on the repo's policy there, not on a desk's edit to it.
  main="$(realpath "$(git -C "$wt" worktree list --porcelain | sed -n '1s/^worktree //p')")"

  _land_step commit "tree ${tree:0:12} on ${head:0:12}"
  msg="$dir/${token/@/-}.message"
  "$bin" describe commit ${reviewer:+--reviewed-by "$reviewer"} "$wt" >"$msg" 2>>"$LAND_LOG" \
    || _land_stop changed "its description no longer prints a commit text"
  [[ "$(sha256sum <"$msg" | cut -d' ' -f1)" == "$(jq -r .land.description.message <<<"$q")" ]] \
    || _land_stop changed "its commit text changed"
  why="$(_land_fresh)" || _land_stop changed "$why"
  [[ "$(git -C "$wt" write-tree)" == "$tree" ]] || _land_stop changed "the index is not the pinned tree"
  _land_exec 600 git -C "$wt" commit -q --cleanup=verbatim -F "$msg" || {
    rc=$?
    [[ "$(git -C "$wt" rev-parse HEAD)" != "$head" ]] && _land_stop unknown "git commit exited $rc after HEAD moved"
    ((rc == 124 || rc > 128)) && _land_stop unknown "git commit was killed or ran out of time"
    _land_stop refused "git commit exited $rc, and nothing was committed (a hook may have refused it; see the log)"
  }
  sha="$(git -C "$wt" rev-parse HEAD)"
  LAND_COMMIT="$sha"
  # What git wrote, read back: a hook that changed it changed what the person picked.
  [[ "$(git -C "$wt" --no-replace-objects cat-file commit "$sha" | sed -n '/^$/q; /^\(tree\|parent\) /p')" \
    == "tree $tree"$'\n'"parent $head" ]] \
    && cmp -s "$msg" <(git -C "$wt" --no-replace-objects cat-file commit "$sha" | sed '1,/^$/d') \
    || _land_stop unknown "the commit ${sha:0:12} is not the pinned tree, parent and text: a hook changed it, so nothing was pushed"

  _land_step push "${sha:0:12} to ${ci_ref#refs/heads/}"
  why="$(_land_fresh "$sha")" || _land_stop changed "$why"
  remote="$(_land_remote "$wt" "$url" "$ci_ref")" || _land_stop push-failed "could not read $url"
  [[ -z "$remote" ]] || _land_stop changed "its CI branch ${ci_ref#refs/heads/} is already on the remote"
  why="$(_land_decide "$bin" "git -C $main push origin $sha:$ci_ref" allow "$(_land_push_facts "$main" "$url" "$sha" "$ci_ref")" "$main")" \
    || _land_stop refused "the branch push: $why"
  _land_exec 300 git -C "$main" push --no-follow-tags --recurse-submodules=no "$url" "$sha^{commit}:$ci_ref" || {
    rc=$?
    ((rc == 124 || rc > 128)) && _land_stop unknown "the branch push was killed or ran out of time"
    _land_stop push-failed "the push to ${ci_ref#refs/heads/} exited $rc"
  }

  _land_step ci "waiting for CI (0 of $(jq length <<<"$ids") runs passed)"
  poll="${BERCAIL_LAND_POLL:-30}" limit="${BERCAIL_LAND_TIMEOUT:-7200}" start="$(date +%s)"
  while :; do
    ci="$(_land_gate "$github" "$sha" "${ci_ref#refs/heads/}" "$ids")"
    state="$(jq -r .state <<<"$ci")"
    [[ "$state" != failed ]] || _land_stop ci-failed "$(jq -r .why <<<"$ci")"
    [[ "$state" != green ]] || break
    # The ledger keeps a step's detail each time it changes, not each poll.
    if [[ "$(jq -r '"waiting for CI (\(.passed) of \(.total) runs passed)"' <<<"$ci")" != "$said" ]]; then
      said="$(jq -r '"waiting for CI (\(.passed) of \(.total) runs passed)"' <<<"$ci")"
      _land_step ci "$said"
    fi
    (($(date +%s) - start < limit)) || _land_stop ci-timeout "$(jq -r .why <<<"$ci")"
    sleep "$poll"
  done

  _land_step trunk "${sha:0:12} to $trunk"
  # One landing at a time per repo; a person's push meanwhile still fails the push as behind.
  lock="$dir/$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir | sha256sum | cut -c1-16).lock"
  exec {fd}>>"$lock"
  flock -w 600 "$fd" || _land_stop unknown "another landing in this repo held its lock for ten minutes"
  remote="$(_land_remote "$wt" "$url" "refs/heads/$trunk")" || _land_stop push-failed "could not read $url"
  [[ "$remote" == "$base" ]] || _land_stop behind "$trunk is now ${remote:0:12} on the remote, not ${base:0:12}"
  ci="$(_land_gate "$github" "$sha" "${ci_ref#refs/heads/}" "$ids")"
  [[ "$(jq -r .state <<<"$ci")" == green ]] \
    || _land_stop ci-failed "CI was no longer green on a second read: $(jq -r '.why // .state' <<<"$ci")"
  why="$(_land_fresh "$sha")" || _land_stop changed "$why"
  why="$(_land_decide "$bin" "git -C $main push origin $sha:refs/heads/$trunk" allow \
    "$(_land_push_facts "$main" "$url" "$sha" "refs/heads/$trunk")" "$main")" \
    || _land_stop refused "the trunk push: $why"
  _land_exec 300 git -C "$main" push --no-follow-tags --recurse-submodules=no "$url" "$sha^{commit}:refs/heads/$trunk" || {
    rc=$?
    ((rc == 124 || rc > 128)) && _land_stop unknown "the trunk push was killed or ran out of time"
    remote="$(_land_remote "$wt" "$url" "refs/heads/$trunk")" || true
    [[ "$remote" == "$base" ]] || _land_stop behind "$trunk moved to ${remote:0:12} during the push"
    _land_stop push-failed "the push to $trunk exited $rc"
  }
  remote="$(_land_remote "$wt" "$url" "refs/heads/$trunk")" || true
  [[ "$remote" == "$sha" ]] || _land_stop unknown "the push to $trunk exited 0, but $trunk reads ${remote:0:12} on the remote"
  LAND_LANDED=1
  flock -u "$fd"
  # As git push origin would record it, now that the remote said so: cleanup reads it.
  git -C "$wt" update-ref "refs/remotes/origin/$trunk" "$sha" 2>>"$LAND_LOG" || true

  # The CI branch goes only while it holds the landed commit, which the trunk now has: the
  # guard pins that, and the lease makes the remote refuse it once the branch moved.
  _land_step cleanup "${ci_ref#refs/heads/}"
  if ! remote="$(_land_remote "$wt" "$url" "$ci_ref")"; then
    LAND_WARNINGS+=("its CI branch ${ci_ref#refs/heads/} stays: $url could not be read")
  elif [[ -z "$remote" ]]; then
    : # Already gone.
  elif ! why="$(_land_decide "$bin" "git -C $main push --force-with-lease=$ci_ref:$sha origin :$ci_ref" ask \
    "$(_land_delete_facts "$main" "$url" "$ci_ref" "$sha")" "$main")"; then
    LAND_WARNINGS+=("its CI branch ${ci_ref#refs/heads/} stays: $why")
  elif ! _land_exec 300 git -C "$main" push --no-follow-tags --recurse-submodules=no \
    "--force-with-lease=$ci_ref:$sha" "$url" ":$ci_ref"; then
    LAND_WARNINGS+=("its CI branch ${ci_ref#refs/heads/} stays: the delete failed (its log says why)")
  fi

  _land_step cleanup "$wt"
  if ! why="$(_land_fresh "$sha" --landed)"; then
    LAND_WARNINGS+=("the desk and its worktree stay: $why")
  elif ! why="$(_land_decide "$bin" "bercail cleanup $wt" ask "$(jq -nc --arg wt "$wt" --arg b "$branch" --arg sha "$sha" --arg job "$issue" \
    '{kind: "cleanup", worktree: $wt, branch: $b, head: $sha, job: $job}')" /)"; then
    LAND_WARNINGS+=("the desk and its worktree stay: $why")
  elif ! _land_exec 600 "$bin" cleanup "$wt"; then
    LAND_WARNINGS+=("bercail cleanup of $wt did not finish (its log says why), so the desk $desk or its worktree may stay")
  fi

  _land_step sync "$main"
  if [[ "$(git -C "$main" symbolic-ref --quiet HEAD 2>/dev/null)" != "refs/heads/$trunk" ]]; then
    LAND_WARNINGS+=("the main checkout $main is not on $trunk, so it was not fast-forwarded")
  elif [[ -n "$(git -C "$main" status --porcelain --untracked-files=no 2>&1)" ]]; then
    LAND_WARNINGS+=("the main checkout $main has changes, so it was not fast-forwarded")
  elif ! git -C "$main" merge-base --is-ancestor HEAD "$sha" 2>/dev/null; then
    LAND_WARNINGS+=("the main checkout $main has commits $trunk does not, so it was not fast-forwarded")
  elif ! _land_exec 120 git -C "$main" merge --ff-only -q "$sha"; then
    LAND_WARNINGS+=("git merge --ff-only in $main failed, so it was not fast-forwarded")
  fi
  # A change to the policy file the person approved: now that its commit is on the trunk,
  # trust exactly the file the card showed, as bercail policy trust would.
  if [[ -n "$trust" ]]; then
    landed="$(git -C "$main" cat-file blob "$sha:$POLICY_FILE" 2>/dev/null | sha256sum | cut -d' ' -f1)" || landed=""
    if [[ "$landed" != "$trust" ]]; then
      LAND_WARNINGS+=("$POLICY_FILE on $trunk at ${sha:0:12} has sha256 ${landed:0:12}, not the card's ${trust:0:12}, so it is not trusted")
    elif ! policy_trust_hash "$(git_backend_main "$main")" "$(git_backend_main "$main")/$POLICY_FILE" "$trust" 2>>"$LAND_LOG"; then
      LAND_WARNINGS+=("the trust of $POLICY_FILE, sha256 ${trust:0:12}, could not be written (the log says why), so it is not trusted")
    else
      LAND_TRUSTED="$trust"
      _land_step sync "trusted $POLICY_FILE, sha256 ${trust:0:12}"
    fi
  fi

  # The job closes only once the rest held; otherwise it stays open for Shep to finish.
  _land_step close "$issue"
  if ((${#LAND_WARNINGS[@]})); then
    LAND_WARNINGS+=("$issue stays open until that is done")
  elif [[ "$(cd "$main" && timeout 60 bd show "$issue" --json </dev/null 2>>"$LAND_LOG" | jq -r --arg id "$issue" '.[] | select(.id == $id) | .status')" == closed ]]; then
    LAND_WARNINGS+=("$issue was already closed")
  elif ! (cd "$main" && _land_exec 60 bd close "$issue" --reason "Landed on $trunk as $sha from land card $token"); then
    LAND_WARNINGS+=("bd close $issue failed, so the job is still open")
  fi
  _land_stop landed
}

cmd_land() {
  local dir="" reviewer="" sha="" full="" ci="" desk=""
  [[ "${BERCAIL_ROLE:-}" == shep ]] || {
    _land_err "landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it"
    return 1
  }
  case "${1:-}" in
    ask)
      [[ $# -eq 2 && "$2" != -* ]] || { _land_err "usage: bercail land ask <worktree>"; return 1; }
      land_ask "$2"
      return ;;
    run)
      [[ $# -eq 2 ]] || { _land_err "usage: bercail land run Qn@rev (only the person's pick starts it)"; return 1; }
      land_chain "$2"
      return ;;
  esac
  while (($#)); do
    case "$1" in
      --reviewed-by)
        reviewer="${2:-}"
        [[ -n "$reviewer" && "$reviewer" != *$'\n'* ]] || { _land_err "--reviewed-by takes the reviewer's name"; return 1; }
        shift ;;
      --wait)
        sha="${2:-}"
        [[ "$sha" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || { _land_err "--wait takes the full commit id"; return 1; }
        shift ;;
      --full)
        full="${2:-}"
        _land_branch_ok "$full" \
          || { _land_err "--full takes the branch land committed on"; return 1; }
        shift ;;
      --branch)
        desk="${2:-}"
        _land_branch_ok "$desk" || { _land_err "--branch takes the branch land committed on"; return 1; }
        shift ;;
      --ci-branch)
        ci="${2:-}"
        _land_branch_ok "$ci" \
          || { _land_err "--ci-branch takes the name of the branch of origin the commit is pushed to for CI"; return 1; }
        shift ;;
      -*) _land_err "unknown option: $1; $LAND_USAGE"; return 1 ;;
      *) [[ -z "$dir" ]] || { _land_err "$LAND_USAGE"; return 1; }; dir="$1" ;;
    esac
    shift
  done
  [[ -n "$dir" ]] || { _land_err "$LAND_USAGE"; return 1; }
  [[ -z "$full$desk" || -n "$sha" ]] || { _land_err "--full and --branch go with --wait SHA"; return 1; }
  [[ -z "$full" || -z "$desk" ]] || { _land_err "--full names the branch already; drop --branch"; return 1; }
  if [[ -n "$sha" ]]; then
    land_wait "$sha" "$dir" "$full" "$ci" "$desk"
  else
    land_run "$dir" "$reviewer" "$ci"
  fi
}
