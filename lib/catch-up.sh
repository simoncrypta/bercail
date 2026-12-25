#!/usr/bin/env bash
# shellcheck source=lib/describe.sh
source "$(dirname "${BASH_SOURCE[0]}")/describe.sh"

# Ignore hunk positions and blob ids, not paths, modes, whitespace or binary changes.
_catch_up_lines() {
  git diff --no-color --no-ext-diff --no-textconv --no-renames --ignore-submodules=none --submodule=short \
    --binary -U0 --inter-hunk-context=0 "$1" "$2" -- |
    sed -e '/^index /d' -e '/^@@ /d' | git hash-object --stdin
}

# Only bercail's own tests have reader rows. Retrace on the new base before comparing lines.
_catch_up_readers() {
  local url github="${BERCAIL_UPSTREAM#https://github.com/}" paths
  local -a tests
  [[ -d tests/readers && -f tests/trace.sh ]] || return 0
  url="$(git remote get-url origin 2>/dev/null)" || return 0
  case "${url%.git}" in
    "$BERCAIL_UPSTREAM" | "git@github.com:$github" | "ssh://git@github.com/$github") ;;
    *) return 0 ;;
  esac
  paths="$(git diff --cached --name-only --diff-filter=ACMR -- ':(glob)tests/*.test.ts' ':(glob)tests/*.bats')"
  [[ -n "$paths" ]] || return 0
  mapfile -t tests <<<"$paths"
  bash tests/trace.sh "${tests[@]}" && git add -- 'tests/readers/*.reads' \
    || die 'catch-up: the patch is on the new tip, but retracing failed; check tests/readers/ before /validate'
}

# RULE ARGS...: ask the compiled bercail. A Ctrl-C ends catch-up here: exit 130 alone
# would let it go on to the next rule, and then to the checkout.
_catch_up_rule() {
  local rc=0
  run_compiled catch-up "$1" -- "${@:2}" || rc=$?
  ((rc != 130)) || { kill -INT "$BASHPID"; exit 130; }
  return "$rc"
}

# Both reflogs show how the index came to sit on HEAD. A commit, a fast-forward
# merge and catch-up's own fast-forward each leave it holding the new HEAD's
# work. Any other move may not, so print where the last one ended: the index can
# lack trunk work up to there, unless a later catch-up checked it against every
# older checkout. A desk that moved in another way since its last commit or
# catch-up fails, except off the slice's own land commit when trunk moved first:
# that puts the index back as it was, so look past the pair. Only the last such
# commit must match the index; the desk may have fixed earlier ones.
_catch_up_fresh() {
  local head="$1" staged="$2" sha parent at=0 committed=false
  local -a log visits
  mapfile -t log <<<"$3"
  mapfile -t visits <<<"$4"
  while [[ "${log[at]-}" == "$head reset: moving to "* && "${log[at+1]#* }" == 'commit: '* ]]; do
    ((at)) || [[ "$(git rev-parse "${log[1]%% *}^{tree}")" == "$staged" ]] || return 1
    at=$((at + 2))
  done
  [[ "${log[*]:0:at}" == "${visits[*]:0:at}" && "${log[at]-}" == "$head "* ]] || return 1
  while [[ "${log[at]}" == "${visits[at]-}" ]]; do
    sha="${log[at]%% *}"
    case "${log[at]#* }" in
      'catch-up: fast-forward to '*) return 0 ;;
      'merge '*': Fast-forward') ;;
      # Off the desk's own commit, to its parent: no trunk work leaves the index.
      'reset: moving to '*)
        [[ "${log[at+1]#* }" == 'commit: '* && "$(git rev-parse "${log[at+1]%% *}^")" == "$sha" ]] || break
        ;;
      'commit: '*)
        parent="$(git show -s --format=%P "$sha")"
        [[ "$parent" != *' '* && "${log[at+1]-}" == "$parent "* && "${visits[at+1]-}" == "$parent "* ]] || break
        committed=true
        ;;
      *) break ;;
    esac
    at=$((at + 1))
  done
  sha="${log[at]%% *}"
  # A worktree starts out holding the commit it was created on.
  if ((at == ${#log[@]} - 1)) && ! printf '%s\n' "${visits[@]:at}" | grep -v "^$sha " >/dev/null; then return 0; fi
  [[ "$committed" == true ]] && printf '%s\n' "$sha"
}

cmd_catch_up() {
  [[ $# == 1 && -n "$1" && "$1" != -* ]] || usage 'usage: bercail catch-up <worktree>'
  local branch trunk ref head tip gd state staged merged before after changed=unchanged path parent rc=0
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_DIFF_OPTS
  export GIT_NO_REPLACE_OBJECTS=1
  CDPATH="" cd -P -- "$1" && [[ -e .git ]] || die "catch-up: name the root of a desk worktree: $1"
  branch="$(git symbolic-ref -q HEAD)" || die 'catch-up: switch to a desk branch first'
  trunk="$(git_backend_trunk .)"
  [[ "$branch" == refs/heads/* && "$branch" != "refs/heads/$trunk" ]] || die "catch-up: use a desk branch, not $trunk"
  ref="$(_desc_trunk_refs .)"
  ref="${ref%%$'\n'*}"
  [[ -n "$ref" ]] || die "catch-up: fetch $trunk first"
  head="$(git rev-parse HEAD)"
  tip="$(git rev-parse "$ref")"
  [[ "$head" != "$tip" ]] || die "catch-up: already on $trunk's tip; check the index for a staged revert"
  git merge-base --is-ancestor "$head" "$tip" || die "catch-up: cannot fast-forward to $trunk; inspect the desk's commits"
  gd="$(git rev-parse --absolute-git-dir)"
  for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-apply rebase-merge sequencer; do
    [[ ! -e "$gd/$state" ]] || die "catch-up: finish the Git operation ($state) first"
  done
  local untracked
  untracked="$(git ls-files --others --exclude-standard)"
  git diff --quiet --ignore-submodules=none && [[ -z "$untracked" ]] \
    || die 'catch-up: unstaged or untracked work; stage only the desk change first'
  staged="$(git write-tree)" || die 'catch-up: resolve the index first'
  [[ "$staged" != "$(git rev-parse 'HEAD^{tree}')" ]] || die 'catch-up: stage the desk change first'
  if [[ -f "$DESC_FILE" ]]; then
    [[ "$(_desc_meta "$DESC_FILE" base)" == "$head" && "$(_desc_meta "$DESC_FILE" tree)" == "$staged" ]] \
      || die 'catch-up: the description does not match HEAD and the index; inspect the staged patch before /validate'
  fi
  git config --get-regexp '^merge\.(default|renormalize|.*\.driver)$' >/dev/null || rc=$?
  ((rc == 1)) || die 'catch-up: cannot verify a plain Git merge; check merge drivers and renormalization'
  # A no-op merge overwrites ORIG_HEAD and a switch can carry the index
  # from any earlier checkout. Replaying from each recorded base must not
  # restore trunk work missing from the index.
  local history visits old base missed fresh=false undone=false conflict=
  local -a bases=()
  history="$(LC_ALL=C git reflog show --format='%H %gs' "$branch")"
  visits="$(LC_ALL=C git reflog show --format='%H %gs' HEAD)"
  [[ "${history##*$'\n'}" == *' branch: Created from '* && -n "$visits" ]] \
    || die 'catch-up: cannot verify the desk base; inspect the branch and HEAD reflogs and staged patch'
  if missed="$(_catch_up_fresh "$head" "$staged" "$history" "$visits")"; then fresh=true; fi
  visits="$(printf '%s\n' "$history" "$visits" | cut -d ' ' -f1 | sort -u)"
  while read -r old; do
    [[ "$old" != "$head" ]] || continue
    base="$(git merge-base "$old" "$head")" || die 'catch-up: cannot verify an earlier checkout; inspect the HEAD reflog'
    [[ "$base" != "$head" ]] || continue
    bases+=("$base")
    rc=0
    merged="$(git --attr-source="$head" merge-tree --write-tree --merge-base="$base" "$head" "$staged")" || rc=$?
    ((rc == 0)) && [[ "${merged%%$'\n'*}" == "$staged" ]] && continue
    if ((rc <= 1)) && [[ "$fresh" == true ]]; then
      conflict="$base"
      # A clean replay that differs puts back trunk work the slice drops.
      ((rc)) || undone=true
      continue
    fi
    die "catch-up: the index may revert trunk work; inspect the patch against ${base:0:12}"
  done <<<"$visits"
  # Even a clean replay can bracket a skipped value if the file returned
  # to its starting contents. Check the whole range once, across all bases.
  if [[ -n "$conflict" ]]; then
    base="$(git merge-base --octopus "$head" "${bases[@]}")" \
      && { { [[ "$undone" == false ]] && _catch_up_rule continuation "$head" "$base" "$staged" "$branch"; } \
        || { [[ -f "$DESC_FILE" ]] && _catch_up_rule described "$head" "$base" "$staged" "$branch" "$missed"; }; } \
      || die "catch-up: the index may revert trunk work; inspect the patch against ${conflict:0:12}"
  fi

  # Replay from the actual desk HEAD, never from the tip the index is missing.
  merged="$(git --attr-source="$tip" merge-tree --write-tree --merge-base="$head" "$tip" "$staged")" \
    || die "catch-up: conflict or failed replay; the desk is unchanged. Inspect the patch:
$merged"
  merged="${merged%%$'\n'*}"
  [[ "$merged" != "$(git rev-parse "$tip^{tree}")" ]] || die "catch-up: $trunk already has this change"
  # Removing a tracked override can activate a local filter midway through
  # checkout. Keep the rules fixed and check both the worktree and index.
  local source attr value meta
  for source in "" --cached; do
    git diff --no-renames --name-only -z "$staged" "$merged" -- |
      git check-attr ${source:+"$source"} -z --stdin filter working-tree-encoding |
      while IFS= read -r -d '' path && IFS= read -r -d '' attr && IFS= read -r -d '' value; do
        [[ "${path##*/}" != .gitattributes ]] || die "catch-up: handle the change to $path separately"
        [[ "$value" == unspecified || "$value" == unset ]] || die "catch-up: $path uses $attr; handle its checkout separately"
      done
  done
  # read-tree leaves submodules behind and can overwrite ignored files even
  # inside a directory it replaces or in a parent slot.
  git diff --raw --no-renames --ignore-submodules=none -z "$staged" "$merged" -- |
  while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
    [[ "$meta" != :160000\ * && "$meta" != *' 160000 '* ]] || die "catch-up: update the submodule at $path separately"
    [[ "$meta" == *' A' ]] || continue
    parent="$path"
    while [[ "$parent" == */* ]]; do
      parent="${parent%/*}"
      [[ ! -L "$parent" && ( ! -e "$parent" || -d "$parent" ) ]] || path="$parent"
    done
    [[ -e "$path" || -L "$path" ]] || continue
    untracked="$(git --literal-pathspecs ls-files --others --directory -- "$path")"
    [[ -z "$untracked" ]] || die "catch-up: move untracked files at $path out of the way first"
  done
  before="$(_catch_up_lines "$head" "$staged")"
  [[ "$(git symbolic-ref -q HEAD)" == "$branch" && "$(git write-tree)" == "$staged" && "$(git rev-parse "$ref")" == "$tip" ]] \
    || die 'catch-up: the branch, index or trunk changed; inspect and retry'
  # Two-tree checkout protects local files. Install trunk's work *before* advancing HEAD.
  git read-tree -m -u "$staged" "$merged" || die 'catch-up: checkout failed; inspect git status for partially updated paths before retrying'
  [[ "$(git write-tree)" == "$merged" ]] || die "catch-up: index changed during checkout; inspect git status (original tree: $staged)"
  if ! git update-ref -m "catch-up: fast-forward to $ref" "$branch" "$tip" "$head"; then
    [[ "$(git rev-parse HEAD)" == "$head" ]] && git read-tree -m -u "$merged" "$staged" \
      || die "catch-up: check git status; original staged tree: $staged"
    die 'catch-up: could not fast-forward the branch; restored the original patch'
  fi
  _catch_up_readers
  staged="$(git write-tree)"
  after="$(_catch_up_lines "$tip" "$staged")"
  [[ "$before" == "$after" ]] || changed=changed
  printf 'catch-up: %s on %s (%s); added and removed lines: %s\n' "${branch#refs/heads/}" "${ref#refs/*/}" "${tip:0:12}" "$changed"
}
