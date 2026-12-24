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

# How the checks below read history: textual, a path per file, no context lines.
CATCH_UP_DIFF=(--no-color --no-ext-diff --no-textconv --no-renames --no-prefix --full-index
  --ignore-submodules=none --submodule=short -U0 --inter-hunk-context=0)

# The commits this desk made itself, from its two reflogs.
_catch_up_own() {
  { git reflog show --format='%H %gs' "$1" && git reflog show --format='%H %gs' HEAD; } |
    sed -nE 's/^([0-9a-f]+) commit: .*/\1/p'
}

# A description stamped on this HEAD and index means /validate described the
# whole patch, so the desk may rework its own landed lines. A stale index can be
# stamped too: refuse a patch that undoes a trunk commit, and name the line.
# A line or file trunk added is the desk's to drop once the index has held it:
# any but those up to $missed, unless the desk has committed the file since. A
# line of only punctuation, cut by a commit the index has held, proves no revert
# unless its hunk also drops a line trunk added.
_catch_up_described() {
  local head="$1" base="$2" staged="$3" branch="$4" missed="$5"
  local -x LC_ALL=C
  {
    _catch_up_own "$branch" | sed 's/^/own /' || return 1
    [[ -z "$missed" ]] || git rev-list "$base..$missed" | sed 's/^/missed /' || return 1
    # Newest first; each commit starts with its id.
    git rev-list --topo-order "$base..$head" | git diff-tree --stdin -m -r -p "${CATCH_UP_DIFF[@]}" || return 1
    printf 'staged\n'
    git diff "${CATCH_UP_DIFF[@]}" "$head" "$staged" -- || return 1
  } | awk '
    # Name the first reason in each file.
    function refuse(why) {
      if (refused[file]++) return
      name = substr(file, 12, (length(file) - 12) / 2)
      printf "catch-up: %s: %s\n", name, substr(why, 1, 120) | "cat >&2"
      bad = 1
    }
    /^own / { own[$2] = 1; next }
    /^missed / { missed[$2] = 1; next }
    /^staged$/ { staged = 1; next }
    /^[0-9a-f]+( \(from |$)/ { trunk = !($1 in own); held = !($1 in missed); next }
    /^diff --git / {
      file = $0; hunk = 0
      if (!staged && !trunk) written[file] = 1
      next
    }
    /^@@ / { hunk = 1; dropsTrunk = 0; next }
    { unseen = trunk && !held && !(file in written) }
    # A stale path holds one of its earlier blobs, or none.
    /^index / {
      split($2, ids, /\.\./)
      if (!staged && (unseen || ids[1] !~ /^0+$/)) former[file,ids[1]] = 1
      else if (staged && (file,ids[2]) in former) refuse("goes back to an earlier version")
    }
    /^new file mode / && !staged && trunk { created[file] = 1 }
    /^old mode / {
      if (!staged) mode[file] = 1
      else if (file in mode) refuse("changes a mode that changed since an earlier checkout")
    }
    !hunk || !/^[-+]/ { next }
    { text = substr($0, 2); bare = text !~ /[^[:punct:][:space:]]/ }
    !staged && trunk && /^-/ {
      if (bare && !unseen) bareCut[file,text] = 1
      else cut[file,text] = cutAnywhere[text] = 1
    }
    !staged && trunk && /^\+/ { landed[file,text] = 1 }
    !staged && unseen && /^\+/ { added[file,text] = 1 }
    staged && /^-/ && (file,text) in added { refuse("drops a line trunk added: " text) }
    staged && /^-/ && (file,text) in landed { dropsTrunk = 1 }
    # Trunk may have moved the line here from another path.
    staged && /^\+/ && ((file,text) in cut || (file in created && text in cutAnywhere) ||
      (dropsTrunk && (file,text) in bareCut)) {
      refuse("brings back a line trunk cut: " text)
    }
    END { exit bad }
  '
}

# A commit can leave other paths staged (--only). Only consider continuations
# on paths that commit itself changed. Compare everything from HEAD so the
# line numbers match: first the skipped trees, then parent, base and index.
_catch_up_continuation() {
  local head="$1" base="$2" staged="$3" branch="$4" path rev tree
  local -x LC_ALL=C
  local -a paths=() options=("${CATCH_UP_DIFF[@]}")
  git diff --no-renames --ignore-submodules=none --name-only -z "$head" "$staged" -- | {
    while IFS= read -r -d '' path; do paths+=("$path"); done
    # Trunk can move a line to a new path and cut it from the old one, kept or
    # not, and no rename score follows that. Collect every line the commits that
    # came in from trunk cut, in any path. The desk's own commits ("commit:" in
    # its reflogs) may cut lines it moves into the new path itself.
    printf 'cuts\n'
    git rev-list "$base..$head" |
      awk 'NR == FNR { own[$1]; next } !($1 in own)' <(_catch_up_own "$branch") - |
      git diff-tree --stdin --no-commit-id -m -r -p "${options[@]}" || return 1
    printf 'snapshots\n'
    tree="$(git rev-parse "$head^{tree}")" || return 1
    # Deleted names too, to catch a whole deleted file restored under a new one.
    git log -m --no-renames --diff-filter=D --name-only -z --format= "$base..$head" | {
      while IFS= read -r -d '' path; do paths+=("$path"); done
      git rev-list --boundary --no-commit-header --format="$tree %T" "$base..$head" |
        git --literal-pathspecs diff-tree --stdin -r -p "${options[@]}" -- "${paths[@]}"
    } || return 1
    for rev in "$head^" "$base" "$staged"; do
      printf 'revision\n'
      git --literal-pathspecs diff "${options[@]}" "$head" "$rev" -- "${paths[@]}" || return 1
    done
  } | awk '
    # Only the final scalar may change. A second edit on the same line
    # could hide the restoration of an older value.
    function key(row) {
      if (row !~ /(^|[ \t])[[:alnum:]]+([.][0-9]+)?$/) exit 1
      sub(/[[:alnum:]]+([.][0-9]+)?$/, "", row)
      return ":" row
    }
    /^cuts$/ { cuts = 1; next }
    /^snapshots$/ { cuts = 0; next }
    cuts {
      if (/^diff --git /) hunk = 0
      else if (/^@@ /) hunk = 1
      else if (hunk && /^-/) cut[substr($0, 2)] = 1
      next
    }
    /^revision$/ { rev++; next }
    /^diff --git / {
      file = $0; hunk = regular = absent = dropped = 0
      if (rev == 3) pending[file] = 1
      next
    }
    /^Binary files / { binary[file] = 1 }
    /^deleted file mode / { absent = 1 }
    /^new file mode / { dropped = 1 }
    /^index / {
      regular = $3 ~ /^100(644|755)$/
      split($2, ids, /\.\./)
      if (dropped) formerBlob[ids[2]] = 1
      if (rev == 3 && formerBlob[ids[2]]) exit 1
    }
    /^@@ / {
      hunk = 1
      del = split($2, a, ",") == 1 ? 1 : a[2]
      add = split($3, b, ",") == 1 ? 1 : b[2]
      row = line = -a[1]
      # A missing path can be a move split across commits. Only an append
      # preserves the whole HEAD file without relying on its former name.
      if (absent) appendAt[file] = del
      rewrite = add && add == del
      if (rev == 1) {
        if (!add) grew[file] = 1
        else if (!del) shrank[file] = 1
        else if (rewrite) replaced[file,$2] = 1
      }
      if (rev == 3) {
        if (!regular || binary[file]) exit 1
        if (file in appendAt && (del || line != appendAt[file])) exit 1
        if (add && del) {
          if (!rewrite || !replaced[file,$2]) exit 1
        } else if (add ? !grew[file] : !shrank[file]) exit 1
        delete pending[file]
      }
      next
    }
    hunk && /^-/ {
      if (absent) present[file,substr($0, 2)] = 1
      if (rev < 3) landed[file,line] = 1
      if (rev == 1 && rewrite) keys[file,line] = key(substr($0, 2))
      if (rev == 3 && !rewrite && landed[file,line]) exit 1
      line++
    }
    hunk && /^\+/ {
      text = substr($0, 2)
      if (rev < 3) removed[file,text] = 1
      else if (removed[file,text] || (file in appendAt && cut[text] && !present[file,text])) exit 1
      if ((rev == 1 || rev == 3) && rewrite && keys[file,row++] != key(substr($0, 2))) exit 1
    }
    END { for (f in pending) exit 1 }
  '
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
      && { { [[ "$undone" == false ]] && _catch_up_continuation "$head" "$base" "$staged" "$branch"; } \
        || { [[ -f "$DESC_FILE" ]] && _catch_up_described "$head" "$base" "$staged" "$branch" "$missed"; }; } \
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
