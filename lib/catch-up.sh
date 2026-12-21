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

cmd_catch_up() {
  [[ $# == 1 && -n "$1" && "$1" != -* ]] || usage 'usage: bercail catch-up <worktree>'
  local branch trunk ref head tip gd state staged merged before after changed=unchanged path parent rc=0
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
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
  local history visits old base
  history="$(LC_ALL=C git reflog show --format='%H %gs' "$branch")"
  visits="$(git reflog show --format=%H HEAD)"
  [[ "${history##*$'\n'}" == *' branch: Created from '* && -n "$visits" ]] \
    || die 'catch-up: cannot verify the desk base; inspect the branch and HEAD reflogs and staged patch'
  visits="$(printf '%s\n' "$history" "$visits" | cut -d ' ' -f1 | sort -u)"
  while read -r old; do
    [[ "$old" != "$head" ]] || continue
    base="$(git merge-base "$old" "$head")" || die 'catch-up: cannot verify an earlier checkout; inspect the HEAD reflog'
    [[ "$base" != "$head" ]] || continue
    merged="$(git --attr-source="$head" merge-tree --write-tree --merge-base="$base" "$head" "$staged")" \
      && [[ "${merged%%$'\n'*}" == "$staged" ]] \
      || die "catch-up: the index may revert trunk work; inspect the patch against ${base:0:12}"
  done <<<"$visits"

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
