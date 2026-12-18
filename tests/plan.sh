#!/usr/bin/env bash
# shellcheck shell=bash
# Prints what a unit run runs, one item a line: each tests/*.bats file, and
# `vitest` for the TypeScript tests (vp test). tests/run.sh runs them; CI asks
# first, to skip the setup of a shard with nothing to run.
#   --affected BASE  only what the change since BASE needs (affected, below):
#                    .bats and .test.ts files, or everything
#   --shard I/N      only the files of shard I of N, the .bats files and, in
#                    place of vitest, the tests/*.test.ts files: longest first
#                    by tests/weights.tsv, each to the shard with the least of
#                    its kind so far
#   --vitest         only vitest, or the .test.ts files --affected names
#   --smoke          with --affected, the smoke files (file_tags=smoke) too
# The same tree gives every shard the same split, so each file runs in exactly
# one of them. A file missing from weights.tsv counts as the mean; a stale
# table only unbalances the shards.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Every item of the unit suite.
all_items() {
  printf '%s\n' tests/*.bats vitest
}

# What the change since BASE (committed, staged, unstaged or new; both sides
# of a rename) needs, by tests/readers.tsv: the test files that opened each
# changed path when tests/trace.sh recorded them (traced, below), and
# tests/suite.bats always. Everything, when the base or the table is missing.
# CI runs this on a branch and a land candidate; the nightly run runs it all.
affected() {
  local base="$1" since diff new picked
  if ! since="$(git merge-base "$base" HEAD 2>/dev/null)"; then
    printf 'tests/plan.sh: no merge base with %s; running everything\n' "$base" >&2
    all_items
    return
  fi
  # A git that fails would read as no change: everything, not the smoke file.
  if ! diff="$(git diff --no-renames --name-only "$since" --)" || ! new="$(git ls-files -o --exclude-standard)"; then
    printf 'tests/plan.sh: git could not list the change since %s; running everything\n' "$base" >&2
    all_items
    return
  fi
  [[ -f tests/readers.tsv && -f tests/weights.tsv ]] ||
    { printf 'tests/plan.sh: no tests/readers.tsv (bash tests/trace.sh) or tests/weights.tsv; running everything\n' >&2; all_items; return; }
  picked="$(printf '%s\n%s\n' "$diff" "$new" | { grep . || true; } | sort -u |
    traced "$(retraced "$since")")"
  if [[ "$picked" == "*" ]]; then all_items; else printf '%s\n' "$picked"; fi
}

# The test files whose row in tests/readers.tsv is new or changed since
# commit $1, space-separated: a retrace moves only their own selection.
retraced() {
  LC_ALL=C comm -13 <(git show "$1:tests/readers.tsv" 2>/dev/null | LC_ALL=C sort) <(LC_ALL=C sort tests/readers.tsv) |
    cut -f1 | paste -sd' ' || true
}

# The test files the changed paths on stdin need, sorted, or `*` for
# everything, with why on stderr. A change to tests/readers.tsv runs
# tests/plan.bats and the test files whose rows changed ($1, from retraced):
# no test reads the real table. A path's readers are the rows that list it,
# and the rows marked `*`, which copy the whole tree and read the copy. Everything for a path no
# row lists, a removed test file, and what a trace cannot follow: the npm
# packages (node_modules is not watched) and CI's own files. A doc, AGENTS.md
# and LICENSE count only their listed readers: the copiers' use of them is
# not a test of them. A test file runs itself, and one with no row (added
# since the recording) runs every time. A selection heavier than a quarter of
# tests/weights.tsv (a file it lacks weighs the mean) is everything too: CI's
# check job runs a selection alone, and a quarter is what each of its four
# shards takes.
traced() {
  awk -F'\t' -v retraced="$1" -v tests="$(compgen -G 'tests/*.bats' | paste -sd' ' || true) $(compgen -G 'tests/*.test.ts' | paste -sd' ' || true)" '
    FILENAME == "tests/weights.tsv" { if ($0 !~ /^#/ && NF == 2) { weight[$1] = $2; total += $2; weighed++ } next }
    FILENAME == "tests/readers.tsv" {
      row[$1] = 1
      if ($2 == "*") copier[$1] = 1
      else { n = split($2, p, " "); for (i = 1; i <= n; i++) readers[p[i]] = readers[p[i]] " " $1 }
      next
    }
    { changed[$0] = 1 }
    function everything(why) { print "tests/plan.sh: running everything: " why >"/dev/stderr"; print "*"; exit }
    END {
      n = split(tests, t, " ")
      for (i = 1; i <= n; i++) { exists[t[i]] = 1; if (!(t[i] in row)) pick[t[i]] = 1 }
      pick["tests/suite.bats"] = 1
      for (path in changed) {
        if (path ~ /^(package(-lock)?\.json$|\.github\/)/) everything(path " changed, which a trace cannot follow")
        if (path ~ /^tests\/[^\/]+\.(bats|test\.ts)$/) {
          if (!(path in exists)) everything(path " is gone")
          pick[path] = 1
          continue
        }
        if (path == "tests/readers.tsv") {
          pick["tests/plan.bats"] = 1
          k = split(retraced, r, " "); for (i = 1; i <= k; i++) pick[r[i]] = 1
          continue
        }
        doc = path ~ /^docs\/.*\.md$/ || path == "AGENTS.md" || path == "LICENSE"
        if (!(path in readers) && !doc) everything(path " is in no row of tests/readers.tsv")
        k = split(readers[path], r, " "); for (i = 1; i <= k; i++) pick[r[i]] = 1
        if (!doc) for (c in copier) pick[c] = 1
      }
      for (f in pick) if (!(f in exists)) delete pick[f]
      for (f in pick) sum += (f in weight) ? weight[f] : weighed ? total / weighed : 0
      if (sum * 4 > total)
        everything(sprintf("the selection weighs %.0f%% of tests/weights.tsv, over a quarter", 100 * sum / total))
      for (f in pick) print f | "LC_ALL=C sort"
    }' tests/weights.tsv tests/readers.tsv -
}

# The items on stdin, with vitest as the files vp test runs (vite.config.ts's
# include), for shard.
vitest_files() {
  local item specs
  shopt -s nullglob
  specs=(tests/*.test.ts)
  while IFS= read -r item; do
    if [[ "$item" == vitest ]]; then
      ((${#specs[@]} == 0)) || printf '%s\n' "${specs[@]}"
    else
      printf '%s\n' "$item"
    fi
  done
}

# Shard I of N of the items on stdin, longest first: bats starts the files in
# that order, so a long test does not start last. tests/run.sh runs the .bats
# files, then the .test.ts files, so each kind is dealt on its own.
shard() {
  local i="$1" n="$2"
  awk -v OFS='\t' 'BEGIN {
      while ((getline line <"tests/weights.tsv") > 0)
        if (line !~ /^#/ && split(line, f, "\t") == 2) { w[f[1]] = f[2]; sum += f[2]; known++ }
    }
    { print $0 in w ? w[$0] : (known ? sum / known : 1), $0 }' |
    sort -t$'\t' -k1,1gr -k2,2 |
    awk -F'\t' -v i="$i" -v n="$n" '{
      kind = $2 ~ /\.test\.ts$/
      best = 1
      for (s = 2; s <= n; s++) if (load[kind, s] < load[kind, best]) best = s
      load[kind, best] += $1
      if (best == i) print $2
    }'
}

base="" part="" only="" smoke=0
while (($#)); do
  case "$1" in
    --affected) base="${2:?--affected needs a base, such as origin/master}"; shift 2 ;;
    --shard) part="${2:?--shard needs I/N}"; shift 2 ;;
    --vitest) only=vitest; shift ;;
    --smoke) smoke=1; shift ;;
    *) printf 'tests/plan.sh: unknown option %s\n' "$1" >&2; exit 2 ;;
  esac
done
if [[ -n "$part" ]]; then
  [[ "$part" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && ((BASH_REMATCH[1] <= BASH_REMATCH[2])) ||
    { printf 'tests/plan.sh: --shard takes I/N with 1 <= I <= N, not %s\n' "$part" >&2; exit 2; }
  [[ -z "$only" ]] || { printf 'tests/plan.sh: --shard deals files and --vitest lists vitest; give one\n' >&2; exit 2; }
  only=shard i="${BASH_REMATCH[1]}" n="${BASH_REMATCH[2]}"
fi
[[ -n "$base" || "$smoke" -eq 0 ]] || { printf 'tests/plan.sh: --smoke goes with --affected\n' >&2; exit 2; }
if [[ -n "$base" ]]; then affected "$base"; else all_items; fi |
  if ((smoke)); then
    # Everything has them already.
    { cat; grep -l '^# bats file_tags=smoke$' tests/*.bats || true; } | LC_ALL=C sort -u
  else
    cat
  fi |
  case "$only" in
    shard) vitest_files | shard "$i" "$n" ;;
    vitest) grep -E '^(vitest|tests/[^/]+\.test\.ts)$' || true ;;
    *) cat ;;
  esac
