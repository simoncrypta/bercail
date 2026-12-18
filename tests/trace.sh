#!/usr/bin/env bash
# shellcheck shell=bash
# Records which tracked files each unit test file opens, into tests/readers.tsv,
# the table tests/plan.sh --affected selects by. inotifywait watches the
# checkout while one test file runs at a time, so every open is that file's:
# what it sources, runs, imports and reads, through any child process. Needs
# inotify-tools (Linux).
#   bash tests/trace.sh            every tests/*.bats and tests/*.test.ts file
#   bash tests/trace.sh FILE...    only those; their rows are replaced, and
#                                  list only paths the table has and the test
#                                  file itself: a source file new since the
#                                  last full recording stays in no row, so a
#                                  change to it runs everything
# A row is the test file, a tab, then the paths it opened, space-separated, or
# `*` when it opened most of the tree (it copies it, then reads the copy). A
# file that fails keeps its old row; rows of test files that are gone are
# dropped. Nothing is written when the checkout changed during the recording.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# As tests/run.sh: no GIT_* or BASH_ENV from the shell reaches the tests.
unset "${!GIT_@}" BASH_ENV
command -v inotifywait >/dev/null 2>&1 ||
  { printf 'tests/trace.sh: inotifywait is missing; install inotify-tools\n' >&2; exit 1; }
for file; do
  [[ "$file" =~ ^tests/[^/]+\.(bats|test\.ts)$ && -f "$file" ]] ||
    { printf 'tests/trace.sh: %s is not a test file in tests/\n' "$file" >&2; exit 2; }
done
(($# == 0)) || [[ -f tests/readers.tsv ]] ||
  { printf 'tests/trace.sh: no tests/readers.tsv yet; record every file first: bash tests/trace.sh\n' >&2; exit 2; }
# shellcheck source=lib/slots.sh
source lib/slots.sh
if ! slot_held; then
  slot_run tests/trace.sh bash "$PWD/tests/trace.sh" "$@"
  exit
fi

# The checkout as it is: HEAD, every tracked change and every untracked file.
state() {
  {
    git rev-parse HEAD
    git diff HEAD --binary
    git ls-files -o --exclude-standard -z | xargs -0r sha256sum
  } | sha256sum
}

shopt -s nullglob
if (($#)); then files=("$@"); else files=(tests/*.bats tests/*.test.ts); fi
mapfile -t files < <(printf '%s\n' "${files[@]}" | LC_ALL=C sort -u)
tmp="$(mktemp -d)" watcher=""
trap '[[ -z "$watcher" ]] || kill "$watcher" 2>/dev/null; rm -rf "$tmp"' EXIT
git ls-files | LC_ALL=C sort >"$tmp/tracked"
# The paths a retrace may list: those of the last full recording.
if (($#)); then
  cut -f2 tests/readers.tsv | tr ' ' '\n' | { grep -vx '\*' || true; } | LC_ALL=C sort -u >"$tmp/known"
else
  cp "$tmp/tracked" "$tmp/known"
fi
total="$(wc -l <"$tmp/tracked")"
# git status rereads a file whose index entry is as new as the index ("racily
# clean"): settle the index first, or the first test that runs git status in
# the checkout reads the whole tree.
sleep 1
git status >/dev/null
before="$(state)"

# Runs test file $1 under inotifywait, the tracked paths it opened in
# $tmp/paths. Fails when the test failed, or the trace did: a test file always
# opens itself.
trace_one() {
  local file="$1" rc=0 tries=0
  # Emptied here, not by the watcher's redirection: that runs in the child,
  # and the wait below could read the last watcher's line first.
  : >"$tmp/opens"
  : >"$tmp/watch"
  inotifywait -m -r -e open --format '%w%f' --exclude "^$PWD/(\.git|node_modules|\.bercail)(/|$)" \
    -o "$tmp/opens" "$PWD" 2>"$tmp/watch" &
  watcher=$!
  until grep -q 'Watches established' "$tmp/watch"; do
    if ! kill -0 "$watcher" 2>/dev/null || ((++tries > 600)); then
      cat "$tmp/watch" >"$tmp/out"
      kill "$watcher" 2>/dev/null
      watcher=""
      return 1
    fi
    sleep 0.1
  done
  if [[ "$file" == *.test.ts ]]; then
    # Vitest's module cache would hide the files it read last time.
    rm -rf node_modules/.vitest-cache
    node_modules/.bin/vp test --run "$file" >"$tmp/out" 2>&1 || rc=$?
  else
    bash tests/run.sh "$file" >"$tmp/out" 2>&1 || rc=$?
  fi
  # The last opens, written before the watcher stops.
  sleep 1
  # One that stopped during the test missed what came after.
  kill "$watcher" 2>/dev/null || rc=1
  wait "$watcher" 2>/dev/null || true
  watcher=""
  sed "s|^$PWD/||" "$tmp/opens" | LC_ALL=C sort -u | LC_ALL=C comm -12 - "$tmp/tracked" >"$tmp/paths"
  ((!rc)) && grep -qxF "$file" "$tmp/paths"
}

failed=()
: >"$tmp/rows"
for file in "${files[@]}"; do
  if ! trace_one "$file"; then
    printf 'tests/trace.sh: %s failed, or its trace did:\n' "$file" >&2
    tail -20 "$tmp/out" >&2
    failed+=("$file")
    continue
  fi
  # A case that skipped read nothing: say so, for the person to judge.
  ! grep -qE '# skip|↓|[1-9][0-9]* skipped' "$tmp/out" || printf 'tests/trace.sh: %s skipped cases\n' "$file" >&2
  n="$(wc -l <"$tmp/paths")"
  if ((n * 2 > total)); then
    printf '%s\t*\n' "$file"
  else
    printf '%s\t%s\n' "$file" "$({ LC_ALL=C comm -12 "$tmp/paths" "$tmp/known"; printf '%s\n' "$file"; } | LC_ALL=C sort -u | paste -sd' ')"
  fi >>"$tmp/rows"
  printf '%s\t%s paths\n' "$file" "$n"
done
[[ "$(state)" == "$before" ]] ||
  { printf 'tests/trace.sh: the checkout changed during the recording; not written\n' >&2; exit 1; }
# The new rows, then the old ones for test files still here and not traced now.
touch tests/readers.tsv
{
  cat "$tmp/rows"
  awk -F'\t' 'FILENAME == ARGV[1] { new[$1] = 1; next } !($1 in new)' "$tmp/rows" tests/readers.tsv |
    while IFS=$'\t' read -r file paths; do
      [[ ! -f "$file" ]] || printf '%s\t%s\n' "$file" "$paths"
    done
} | LC_ALL=C sort >"$tmp/table"
mv -f "$tmp/table" tests/readers.tsv
printf 'tests/trace.sh: wrote %s rows to tests/readers.tsv in %s s\n' "$(wc -l <tests/readers.tsv)" "$SECONDS"
((!${#failed[@]})) || { printf 'tests/trace.sh: trace again once they pass: bash tests/trace.sh %s\n' "${failed[*]}" >&2; exit 1; }
