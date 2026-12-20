#!/usr/bin/env bash
# shellcheck shell=bash
# Records the tracked paths each unit test file opens in tests/readers/<name>.reads,
# for tests/plan.sh --affected. inotifywait watches the
# checkout while one test file runs at a time, so every open is that file's:
# what it sources, runs, imports and reads, through any child process. Needs
# inotify-tools (Linux).
#   bash tests/trace.sh            every tests/*.bats and tests/*.test.ts file
#   bash tests/trace.sh FILE...    only those; list just previously recorded
#                                  paths and the test file itself, so a change
#                                  to a new source file still runs everything
# Each sidecar (e.g. a.bats.reads) lists the paths on one line, space-separated,
# or `*` when the test opened most of the tree (it copies it, then reads the
# copy). A failing test keeps its sidecar; a deleted test loses it. Nothing
# is written when the checkout changed during the recording.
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
shopt -s nullglob
readers=(tests/readers/*.bats.reads tests/readers/*.test.ts.reads)
(($# == 0 || ${#readers[@]})) ||
  { printf 'tests/trace.sh: no sidecars in tests/readers/ yet; record every file first: bash tests/trace.sh\n' >&2; exit 2; }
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

if (($#)); then files=("$@"); else files=(tests/*.bats tests/*.test.ts); fi
mapfile -t files < <(printf '%s\n' "${files[@]}" | LC_ALL=C sort -u)
tmp="$(mktemp -d)" watcher=""
trap '[[ -z "$watcher" ]] || kill "$watcher" 2>/dev/null; rm -rf "$tmp"' EXIT
# The recordings themselves are neither dependencies nor part of the tree
# size used to recognize tests that copy most of the checkout.
git ls-files -- ':(exclude)tests/readers/*.reads' | LC_ALL=C sort >"$tmp/tracked"
# The paths a retrace may list: those of the last full recording.
if (($#)); then
  awk '$0 != "*"' "${readers[@]}" | tr ' ' '\n' | LC_ALL=C sort -u >"$tmp/known"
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
    printf '*\n'
  else
    { LC_ALL=C comm -12 "$tmp/paths" "$tmp/known"; printf '%s\n' "$file"; } | LC_ALL=C sort -u | paste -sd' '
  fi >"$tmp/${file##*/}.reads"
  printf '%s\t%s paths\n' "$file" "$n"
done
[[ "$(state)" == "$before" ]] ||
  { printf 'tests/trace.sh: the checkout changed during the recording; not written\n' >&2; exit 1; }
# Only successful traces replace a sidecar. Drop those whose test is gone.
rows=("$tmp"/*.reads)
if ((${#rows[@]})); then
  mkdir -p tests/readers
  mv -f "${rows[@]}" tests/readers/
fi
for sidecar in "${readers[@]}"; do
  name="${sidecar##*/}"
  [[ -f "tests/${name%.reads}" ]] || rm -f "$sidecar"
done
printf 'tests/trace.sh: wrote %s sidecars to tests/readers/ in %s s\n' "${#rows[@]}" "$SECONDS"
((!${#failed[@]})) || { printf 'tests/trace.sh: trace again once they pass: bash tests/trace.sh %s\n' "${failed[*]}" >&2; exit 1; }
