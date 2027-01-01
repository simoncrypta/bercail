#!/usr/bin/env bash
# shellcheck shell=bash
# Prints what a unit run runs, one item a line: each tests/*.bats file, and
# `vitest` for the TypeScript tests (vp test). tests/run.sh runs them; CI asks
# first, to skip the setup of a shard with nothing to run.
#   --affected BASE  only what the change since BASE needs (affected, below):
#                    .bats and .test.ts files, or everything
#   --local          with --affected, leave a full plan to GitHub: run the
#                    lightest affected files here, and name the rest
#   --shard I/N      only the files of shard I of N, the .bats files and, in
#                    place of vitest, the tests/*.test.ts files: longest first
#                    by tests/weights.tsv, each to the shard with the least of
#                    its kind so far
#   --smoke          with --affected, the smoke files (file_tags=smoke) too
# The same tree gives every shard the same split, so each file runs in exactly
# one of them. A file missing from weights.tsv counts as the mean; a stale
# table only unbalances the shards.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# CI deals a full plan to its shards. Here, with no way to tell what the change
# affects, keep only the suite checks and changed tests.
all_items() {
  if ((!local_only)); then
    printf '%s\n' tests/*.bats vitest
    return
  fi
  local file selection='suite checks and changed tests'
  (($#)) || selection='only tests/suite.bats (could not list changes)'
  printf 'tests/plan.sh: run the full suite on GitHub (verify-bercail/github.sh). Locally: %s.\n' "$selection" >&2
  printf '%s\n' tests/suite.bats "$@" | LC_ALL=C sort -u |
    while IFS= read -r file; do
      if [[ "$file" =~ ^tests/[^/]+\.(bats|test\.ts)$ && -f "$file" ]]; then printf '%s\n' "$file"; fi
    done
}

# Hash and publish the same snapshot of the recordings on disk. A retrace
# between those steps must not put new rows under the old key. Keep the
# chosen table open on fd 3: another planner can replace it before traced.
readers() {
  local file row rows=() snapshot key cached tmp LC_ALL=C
  for file in tests/*.bats tests/*.test.ts; do
    row="tests/readers/${file##*/}.reads"
    [[ ! -f "$row" ]] || rows+=("$row")
  done
  ((${#rows[@]})) || return 1
  snapshot="$(awk '{ file = FILENAME; sub(/readers\//, "", file); sub(/\.reads$/, "", file); print file "\t" $0 }' "${rows[@]}")" || return 1
  key="$(git hash-object --stdin <<<"$snapshot")" || return 1
  if [[ -f tests/readers.tsv ]] && exec 3<tests/readers.tsv && read -r cached <&3 && [[ "$cached" == "# $key" ]]; then
    return
  fi
  tmp="$(mktemp tests/readers.tsv.XXXXXX)" || return 1
  if printf '# %s\n' "$key" >"$tmp" && LC_ALL=C sort <<<"$snapshot" >>"$tmp" &&
    exec 3<"$tmp" && mv -f "$tmp" tests/readers.tsv; then
    return
  fi
  rm -f "$tmp"
  return 1
}

# A partial trace cannot add new source paths. Count only explicit reads:
# a whole-tree copier (*) does not keep a missing path off the full plan.
check_recordings() {
  local missing
  readers || return 1
  missing="$(git ls-files -- ':!tests/readers/*.reads' ':!docs/*.md' ':!AGENTS.md' ':!LICENSE' |
    awk 'FILENAME != "-" { for (i = 2; i <= NF; i++) known[$i] = 1; next }
         !($0 in known) { missing++ }
         END { print missing + 0 }' /dev/fd/3 -)" || return 1
  if ((missing > 200)); then
    printf '::warning::%d tracked non-doc paths have no recorded reader. Record the full suite again: bash tests/trace.sh\n' "$missing"
  fi
}

# What the change since BASE (committed, staged, unstaged or new; both sides
# of a rename) needs, by tests/readers.tsv: the test files that opened each
# changed path when tests/trace.sh recorded them (traced, below), and
# tests/suite.bats always. Everything, when the base or the table is missing.
# CI runs this on a branch and a land candidate; the nightly run runs it all.
affected() {
  local base="$1" since diff new changes path file picked
  if ! since="$(git merge-base "$base" HEAD 2>/dev/null)"; then
    printf 'tests/plan.sh: no merge base with %s; fetch the base to select affected tests\n' "$base" >&2
    all_items
    return
  fi
  # A git that fails would read as no change: everything, not the smoke file.
  if ! diff="$(git diff --no-renames --name-only "$since" --)" || ! new="$(git ls-files -o --exclude-standard)"; then
    printf 'tests/plan.sh: git could not list the change since %s\n' "$base" >&2
    all_items
    return
  fi
  # Offline launch checks can inspect Pi arguments without opening an extension.
  # Treat them like changed tests so the local weight limit cannot drop them.
  changes="$diff"$'\n'"$new"
  while IFS= read -r path; do
    case "$path" in
      bstack/pi/extensions/*|config/pi/extensions/*|lib/bstack.sh|lib/bstack-profile.json|lib/config.sh|\
      src/bstack.ts|src/bstackProfile.ts|src/commands/bstack.ts|src/entireExtension.ts|src/desk/resume.ts|\
      bin/bercail|bin/bercail-desk-agent)
        for file in tests/bstack.bats tests/bstack_*.test.ts tests/{desk_agent,pi_entire,fallback,model_pin,review_pi,review_pr_desk}.test.ts; do
          [[ ! -f "$file" ]] || changes+=$'\n'"$file"
        done
        break ;;
    esac
  done <<<"$changes"
  [[ -f tests/weights.tsv ]] && readers ||
    { printf 'tests/plan.sh: no tests/readers table (bash tests/trace.sh) or tests/weights.tsv\n' >&2; all_items "$changes"; return; }
  picked="$(printf '%s\n' "$changes" | { grep . || true; } | sort -u | traced)"
  if [[ "$picked" == "*" ]]; then all_items "$changes"; else printf '%s\n' "$picked"; fi
}

# The test files the changed paths on stdin need, sorted, or `*` for
# everything, with why on stderr. A retrace runs tests/plan.test.ts and the
# test whose recording changed. A path's readers are the rows that list it,
# and the rows marked `*`, which copy the whole tree and read the copy.
# Everything for a path no row lists, and what a trace cannot follow: the npm
# packages (node_modules is not watched) and CI's own files. For TypeScript
# helpers beside the tests, also follow relative imports in tests/, even
# from nested fixtures: one retrace can list the helper before the others.
# For any helper directly in tests/ with no row, follow the files that name it,
# through other such helpers; everything when that finds no test, or a file in
# no row. Not one in a folder of tests/: tests list those
# without naming their files. A doc, AGENTS.md
# and LICENSE count only their listed readers: the copiers' use of them is
# not a test of them. A test file runs itself, a removed one only the tests
# that opened it, and one with no row (added since the recording) runs every
# time. A selection heavier than a quarter of
# tests/weights.tsv (a file it lacks weighs the mean) is everything too: CI's
# check job runs a selection alone, and a quarter is what each of its four
# shards takes.
# With --local, a full plan is GitHub's, and the same quarter is what runs
# here: the tests every plan runs, then the change's other readers, lightest
# first, and stderr names those left out. There, any path no row lists has the
# readers of the files that name it, or, when none does, of those in its folder.
traced() {
  awk -F'\t' -v local_only="$local_only" -v tests="$(compgen -G 'tests/*.bats' | paste -sd' ' || true) $(compgen -G 'tests/*.test.ts' | paste -sd' ' || true)" '
    FILENAME == "tests/weights.tsv" { if ($0 !~ /^#/ && NF == 2) { weight[$1] = $2; total += $2; weighed++ } next }
    FILENAME == "/dev/fd/3" {
      if ($0 ~ /^# /) next
      row[$1] = 1
      if ($2 == "*") copier[$1] = 1
      else { n = split($2, p, " "); for (i = 1; i <= n; i++) readers[p[i]] = readers[p[i]] " " $1 }
      next
    }
    { changed[$0] = 1 }
    function everything(why) {
      if (!full) print "tests/plan.sh: " (local_only ? "full CI plan: " : "running everything: ") why >"/dev/stderr"
      full = 1
      if (!local_only) { print "*"; exit }
    }
    function is_doc(path) { return path ~ /^docs\/.*\.md$/ || path == "AGENTS.md" || path == "LICENSE" }
    function cost(file) { return (file in weight) ? weight[file] : weighed ? total / weighed : 0 }
    # Adds the test files that read path to reads, and counts them in found.
    function find_readers(path,   name, dir, cmd, line, named, n, i, r) {
      if (path in seen) return
      seen[path] = 1
      if (path in exists) { reads[path] = 1; found++; return }
      if (path in readers || is_doc(path)) {
        n = split(readers[path], r, " "); for (i = 1; i <= n; i++) { reads[r[i]] = 1; found++ }
        if (path !~ /^tests\/[^\/]+\.ts$/ || path ~ /\.test\.ts$/) return
        n = 0
      }
      if (path !~ /^tests\/[^\/]+$/) everything(path " is in no row of tests/readers.tsv")
      dir = name = path; sub(/[^\/]*$/, "", dir); sub(/.*\//, "", name)
      gsub(/\047/, "\047\\\047\047", name)
      # Search by basename even for imports like ../../tests/helper.ts.
      # Ignore TS line comments: setup.ts mentions shell.ts, which would
      # otherwise make every Vitest file a reader of shell.ts.
      if (path in readers)
        cmd = "git grep --no-color --no-line-number --no-column --untracked -IwF -e \047" name "\047 -- tests/ \047:!tests/readers\047"
      else cmd = "git grep --no-color --untracked -lwF -e \047" name "\047 -- . \047:!tests/readers\047"
      # Bats loads x.bash as x: load x, load "x" or load "$DIR/x".
      if (sub(/\.bash$/, "", name))
        cmd = cmd "; git grep --no-color --untracked -lwE \047load[[:space:]]+(.*/|[^[:alnum:][:space:]_/])?" name "\047"
      while ((cmd | getline line) > 0) {
        if (path in readers) {
          if (line ~ /^[^:]+\.ts:[[:space:]]*\/\//) continue
          sub(/:.*/, "", line)
        }
        if (line != path && !is_doc(line)) named[++n] = line
      }
      close(cmd)
      for (i = 1; i <= n; i++) find_readers(named[i])
      if (n || dir == "" || path in readers) return
      everything(path " is in no row of tests/readers.tsv, and no file names it")
      for (line in readers) if (index(line, dir) == 1) find_readers(line)
    }
    END {
      n = split(tests, t, " ")
      for (i = 1; i <= n; i++) { exists[t[i]] = 1; if (!(t[i] in row)) pick[t[i]] = 1 }
      pick["tests/suite.bats"] = 1
      for (path in changed) {
        if (path ~ /^(package(-lock)?\.json$|\.github\/)/) everything(path " changed, which a trace cannot follow")
        if (path ~ /^tests\/[^\/]+\.(bats|test\.ts)$/) {
          if (path in exists) pick[path] = 1; else if (path in readers) find_readers(path)
          continue
        }
        if (path ~ /^tests\/readers\/[^\/]+\.(bats|test\.ts)\.reads$/) {
          pick["tests/plan.test.ts"] = 1
          file = path; sub(/readers\//, "", file); sub(/\.reads$/, "", file)
          pick[file] = 1
          continue
        }
        if (is_doc(path)) { find_readers(path); continue }
        # Another path may have walked these files: count this one alone.
        split("", seen); found = 0
        find_readers(path)
        if (!found) everything(path " is in no row of tests/readers.tsv, and no test names it")
        for (c in copier) reads[c] = 1
      }
      for (f in pick) if (f in exists) { picked++; sum += cost(f) } else delete pick[f]
      for (f in reads) if (f in pick || !(f in exists)) delete reads[f]; else { rest++; left += cost(f) }
      if ((sum + left) * 4 > total)
        everything(sprintf("the selection weighs %.0f%% of tests/weights.tsv, over a quarter", 100 * (sum + left) / total))
      for (affected = picked + rest; rest; rest--) {
        next_file = ""
        for (f in reads) if (next_file == "" || cost(f) < cost(next_file) || (cost(f) == cost(next_file) && f < next_file)) next_file = f
        delete reads[next_file]
        if (full && (left_out != "" || (sum += cost(next_file)) * 4 > total)) left_out = left_out " " next_file
        else { pick[next_file] = 1; picked++ }
      }
      if (full) print "tests/plan.sh: run the full suite on GitHub (verify-bercail/github.sh). Locally: " picked " of the " affected " affected test files." >"/dev/stderr"
      if (left_out != "") print "tests/plan.sh: affected, but too heavy to run here:" left_out >"/dev/stderr"
      for (f in pick) print f | "LC_ALL=C sort"
    }' tests/weights.tsv /dev/fd/3 -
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

# The nightly check asks for the full plan once, then each shard asks for its part.
if [[ $# == 0 && "${GITHUB_EVENT_NAME:-}" == schedule ]]; then
  check_recordings >&2 || printf '::warning::Could not check tests/readers/. Check the recordings and Git index.\n' >&2
fi

base="" part="" smoke=0 local_only=0
while (($#)); do
  case "$1" in
    --affected) base="${2:?--affected needs a base, such as origin/master}"; shift 2 ;;
    --shard) part="${2:?--shard needs I/N}"; shift 2 ;;
    --smoke) smoke=1; shift ;;
    --local) local_only=1; shift ;;
    *) printf 'tests/plan.sh: unknown option %s\n' "$1" >&2; exit 2 ;;
  esac
done
if [[ -n "$part" ]]; then
  [[ "$part" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && ((BASH_REMATCH[1] <= BASH_REMATCH[2])) ||
    { printf 'tests/plan.sh: --shard takes I/N with 1 <= I <= N, not %s\n' "$part" >&2; exit 2; }
  i="${BASH_REMATCH[1]}" n="${BASH_REMATCH[2]}"
fi
[[ -n "$base" || "$smoke" -eq 0 ]] || { printf 'tests/plan.sh: --smoke goes with --affected\n' >&2; exit 2; }
[[ -n "$base" || "$local_only" -eq 0 ]] || { printf 'tests/plan.sh: --local goes with --affected\n' >&2; exit 2; }
if [[ -n "$base" ]]; then affected "$base"; else all_items; fi |
  if ((smoke)); then
    # Everything has them already.
    { cat; grep -l '^# bats file_tags=smoke$' tests/*.bats || true; } | LC_ALL=C sort -u
  else
    cat
  fi |
  if [[ -n "$part" ]]; then vitest_files | shard "$i" "$n"; else cat; fi
