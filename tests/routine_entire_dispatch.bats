#!/usr/bin/env bats
# The entire-dispatch routine (src/routineEntireDispatch.ts): a cloud dispatch
# of Shep's repos on Entire, written to a file a day, run as bercail routine run
# runs it. Stand-ins for hc and entire; real git and the real runner. Each
# @test is its own HOME.

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: '$2' not in: $1"; }

setup() {
  load test_helper
  isolate
  need git jq flock node
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" TZ=UTC HC_BIN="$BATS_TEST_TMPDIR/bin/hc"
  export ENTIRE_LOG="$BATS_TEST_TMPDIR/entire.argv" ENTIRE_VIEWS="$BATS_TEST_TMPDIR/views"
  unset HC_TERMINAL_ID ENTIRE_FAIL ENTIRE_HELPER
  INBOX="$XDG_STATE_HOME/bercail/shep/inbox" DIR="$XDG_STATE_HOME/bercail/routines/entire-dispatch"
  mkdir -p "$INBOX" "$XDG_CONFIG_HOME/bercail"
  printf '[routine.entire-dispatch]\nrun = "entire-dispatch"\nat = "08:00"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  printf '#!/bin/sh\necho "{\\"terminals\\": []}"\n' >"$HC_BIN"
  # entire logs each call. repo view /<slug> prints $ENTIRE_VIEWS/<slug>.json,
  # or fails as for a repo it does not show; dispatch prints markdown naming
  # its argv, or fails with $ENTIRE_FAIL. While the file $ENTIRE_HELPER names is
  # there, each call leaves a process that holds its stdout and stderr.
  cat >"$BATS_TEST_TMPDIR/bin/entire" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$ENTIRE_LOG"
if [[ -n "${ENTIRE_HELPER:-}" ]]; then
  while [[ -e "$ENTIRE_HELPER" ]]; do sleep 0.1; done 3>&- &
  echo "$!" >"$ENTIRE_HELPER.pid"
fi
case "$1" in
  repo) [[ "$2 $4" == "view --json" && -f "$ENTIRE_VIEWS$3.json" ]] || { echo "No repo matching ${3#/}" >&2; exit 1; }
    cat "$ENTIRE_VIEWS$3.json" ;;
  dispatch) [[ -z "${ENTIRE_FAIL:-}" ]] || { echo "$ENTIRE_FAIL" >&2; exit 1; }
    printf '# Dispatch\n\n%s\n' "$*" ;;
  *) exit 2 ;;
esac
SH
  chmod +x "$HC_BIN" "$BATS_TEST_TMPDIR/bin/entire"

  # a: a GitHub repo Entire captures. b: a repo hosted on Entire. plain: a
  # GitHub repo with no Entire. off: one where Entire is turned off.
  checkout a https://github.com/o/a.git '{}'
  checkout b entire://aws-us-east-2.entire.io/et/lab/b
  checkout plain git@github.com:o/plain.git
  checkout off https://github.com/o/off '{"enabled": false}'
  place gh/o/a us
  place et/lab/b us
}

# checkout NAME ORIGIN [SETTINGS]: a checkout Shep knows, with Entire's
# settings.json when given.
checkout() {
  git_init "$HOME/Work/$1"
  git -C "$HOME/Work/$1" remote add origin "$2"
  if [[ -n "${3:-}" ]]; then
    mkdir -p "$HOME/Work/$1/.entire"
    printf '%s\n' "$3" >"$HOME/Work/$1/.entire/settings.json"
  fi
  printf '%s\n' "$HOME/Work/$1" >>"$XDG_STATE_HOME/bercail/shep/repos"
}

# place SLUG JURISDICTION...: what entire repo view says of SLUG.
place() {
  local slug="$1"
  shift
  mkdir -p "$(dirname "$ENTIRE_VIEWS/$slug")"
  jq -n --arg r "/$slug" '{repo: $r, placements: [$ARGS.positional[] | {jurisdiction: ., status: "ready"}]}' \
    --args "$@" >"$ENTIRE_VIEWS/$slug.json"
}

# old NAME: the checkout's only commit was made two days ago.
old() {
  GIT_COMMITTER_DATE="$(($(date +%s) - 172800)) +0000" git -C "$HOME/Work/$1" commit -q --amend --no-edit --reset-author
}

routine() { "$ROOT/bin/bercail" routine "$@"; }

@test "the entire-dispatch routine writes the day's dispatch to a file and sends one event, never with --local" {
  local out event file
  file="$DIR/$(date +%F).md"
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ "$out" == "entire-dispatch: emitted, 1 found (1 new, 0 changed); run "* ]] || fail "the run: $out"
  assert_eq "dispatch --repos gh/o/a,et/lab/b --jurisdiction us --since 1d --voice neutral" \
    "$(grep '^dispatch' "$ENTIRE_LOG")" "a cloud dispatch of the Entire repos, over the last day"
  grep -q -- --local "$ENTIRE_LOG" && fail "it passed --local: $(cat "$ENTIRE_LOG")"
  assert_eq $'# Dispatch\n\ndispatch --repos gh/o/a,et/lab/b --jurisdiction us --since 1d --voice neutral' \
    "$(cat "$file")" "the markdown is the day's file"
  assert_eq 1 "$(find "$INBOX" -type f | wc -l)" "one event"
  # Shep reads the file's path through the show the event names.
  event="$(find "$INBOX" -type f)"
  out="$(routine show "$(jq -r .routine "$event")" --run "$(jq -r .run "$event")")" || fail "show: $out"
  assert_contains "$out" "new      entire-dispatch:$(date +%F)  Entire dispatch for $(date +%F), 2 repos: $file" "show names the file"
  assert_contains "$out" "gh/o/a, et/lab/b" "and the repos"
  # A second run that day dispatches again, and sends no event for the same repos.
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ "$out" == "entire-dispatch: skipped (quiet)"* ]] || fail "the same day again is quiet: $out"
  assert_eq 2 "$(grep -c '^dispatch' "$ENTIRE_LOG")" "it dispatched again"
  assert_eq 1 "$(find "$INBOX" -type f | wc -l)" "still one event"
}

@test "the entire-dispatch routine is quiet, and dispatches nothing, when no Entire checkout has a commit in the last day" {
  local out
  old a
  old b
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ "$out" == "entire-dispatch: skipped (quiet), 0 found"* ]] || fail "no commits is quiet: $out"
  grep -q '^dispatch' "$ENTIRE_LOG" && fail "it dispatched: $(cat "$ENTIRE_LOG")"
  [[ -z "$(find "$DIR" -name '*.md')" ]] || fail "a quiet run wrote a dispatch"
  assert_eq 0 "$(find "$INBOX" -type f | wc -l)" "no event"
  # A recent commit behind a backdated tip counts.
  git -C "$HOME/Work/b" commit -q --allow-empty -m recent
  GIT_COMMITTER_DATE="$(($(date +%s) - 172800)) +0000" git -C "$HOME/Work/b" commit -q --allow-empty -m backdated
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ "$out" == "entire-dispatch: emitted"* ]] || fail "the recent commit counts: $out"
}

@test "the entire-dispatch routine counts two clones of a repo as one, and a commit in either" {
  local out
  old a
  old b
  checkout a2 https://github.com/o/a '{}'
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ "$out" == "entire-dispatch: emitted"* ]] || fail "the second clone's commit counts: $out"
  assert_eq "dispatch --repos gh/o/a,et/lab/b --jurisdiction us --since 1d --voice neutral" \
    "$(grep '^dispatch' "$ENTIRE_LOG")" "each repo once"
  assert_eq 1 "$(grep -c '^repo view /gh/o/a' "$ENTIRE_LOG")" "looked up once"
}

@test "the entire-dispatch routine takes at most 5 repos in one jurisdiction, and writes down the ones it left out" {
  local out n
  checkout e https://github.com/o/e '{}'
  for n in 1 2 3 4 5; do checkout "c$n" "https://github.com/o/c$n" '{}' && place "gh/o/c$n" us; done
  checkout ghost https://github.com/o/ghost '{}'
  checkout a2 https://github.com/o/a '{}'
  place gh/o/e eu
  out="$(routine run entire-dispatch)" || fail "run: $out"
  assert_eq "dispatch --repos gh/o/a,et/lab/b,gh/o/c1,gh/o/c2,gh/o/c3 --jurisdiction us --since 1d --voice neutral" \
    "$(grep '^dispatch' "$ENTIRE_LOG")" "the first 5 of the jurisdiction with the most"
  local left="gh/o/c4 (past 5), gh/o/c5 (past 5), gh/o/e (in eu, not us), gh/o/ghost (Entire did not show it)"
  assert_eq "$left" "$(cat "$DIR/left-out")" "what it left out, in Shep's order"
  # All of them fit again: the file goes.
  rm -rf "$HOME/Work/a2" "$HOME/Work/e" "$HOME/Work/c4" "$HOME/Work/c5" "$HOME/Work/ghost"
  out="$(routine run entire-dispatch)" || fail "run: $out"
  [[ ! -e "$DIR/left-out" ]] || fail "nothing left out: $(cat "$DIR/left-out")"
}

@test "the entire-dispatch routine's dry run dispatches nothing and writes no file" {
  local out
  checkout e https://github.com/o/e '{}'
  place gh/o/e eu
  out="$(routine run entire-dispatch --dry-run)" || fail "dry run: $out"
  [[ "$out" == "entire-dispatch: emitted, 1 found (1 new, 0 changed); dry run, nothing written"* ]] || fail "a dry run: $out"
  [[ "$out" == *"Entire dispatch for $(date +%F), 2 repos"* ]] || fail "it shows the finding a run would send: $out"
  grep -q '^dispatch' "$ENTIRE_LOG" && fail "a dry run dispatched: $(cat "$ENTIRE_LOG")"
  [[ ! -e "$DIR/$(date +%F).md" && ! -e "$DIR/left-out" ]] || fail "a dry run wrote: $(ls "$DIR")"
}

@test "the entire-dispatch routine fails when the dispatch or git fails, or no known repo is on Entire" {
  local out
  if out="$(ENTIRE_FAIL="not logged in" routine run entire-dispatch)"; then fail "a failed dispatch passed: $out"; fi
  [[ "$out" == *"failed: exit 1: error: entire dispatch failed (status 1): not logged in"* ]] || fail "it names the dispatch: $out"
  [[ ! -e "$DIR/$(date +%F).md" ]] || fail "a failed dispatch wrote its file"
  # A checkout git cannot read is not a quiet one.
  printf 'deadbeef\n' >"$HOME/Work/a/.git/refs/heads/broken"
  if out="$(routine run entire-dispatch)"; then fail "a git error passed: $out"; fi
  [[ "$out" == *"error: git log failed in $HOME/Work/a"* ]] || fail "it names the checkout: $out"
  rm "$HOME/Work/a/.git/refs/heads/broken"
  # Entire shows none of them: the run says what Entire said.
  rm -rf "$ENTIRE_VIEWS"
  if out="$(routine run entire-dispatch)"; then fail "no repo shown passed: $out"; fi
  [[ "$out" == *"error: Entire did not show any of Shep's repos on it: "*"; it said: No repo matching et/lab/b"* ]] || fail "it says why: $out"
  # Three failures in a row paused it.
  routine resume entire-dispatch >/dev/null
  printf '%s\n' "$HOME/Work/plain" "$HOME/Work/off" >"$XDG_STATE_HOME/bercail/shep/repos"
  if out="$(routine run entire-dispatch)"; then fail "no Entire repo passed: $out"; fi
  [[ "$out" == *"error: none of Shep's repos is on Entire"* ]] || fail "it says why: $out"
}

@test "the entire-dispatch routine under another name keeps its files there" {
  local out
  printf '[routine.daily]\nrun = "entire-dispatch"\nat = "08:00"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  checkout ghost https://github.com/o/ghost '{}'
  out="$(routine run daily)" || fail "run: $out"
  [[ "$out" == "daily: emitted, 1 found"* ]] || fail "the run: $out"
  assert_contains "$(cat "${DIR%/*}/daily/$(date +%F).md")" "# Dispatch" "the day's file"
  assert_eq "gh/o/ghost (Entire did not show it)" "$(cat "${DIR%/*}/daily/left-out")" "what it left out"
  [[ ! -e "$DIR" ]] || fail "it wrote under the built-in's name: $(ls "$DIR")"
}

@test "the entire-dispatch routine takes the jurisdiction it meets first when two hold as many repos" {
  local first other
  # Both ways round, so no order of their names passes for the order they are met in.
  for first in eu us; do
    [[ "$first" == eu ]] && other=us || other=eu
    place gh/o/a "$first"
    place et/lab/b "$other"
    routine run entire-dispatch >/dev/null || fail "the run failed"
    assert_eq "dispatch --repos gh/o/a --jurisdiction $first --since 1d --voice neutral" \
      "$(grep '^dispatch' "$ENTIRE_LOG" | tail -n 1)" "the first repo's"
    assert_eq "et/lab/b (in $other, not $first)" "$(cat "$DIR/left-out")" "the other is left out"
  done
}

@test "the entire-dispatch routine does not wait for a process entire leaves running" {
  local out
  export ENTIRE_HELPER="$BATS_TEST_TMPDIR/helper"
  touch "$ENTIRE_HELPER"
  out="$(BERCAIL_ROUTINE_TIMEOUT=30 routine run entire-dispatch 3>&-)" || { rm "$ENTIRE_HELPER"; fail "run: $out"; }
  kill -0 "$(cat "$ENTIRE_HELPER.pid")" || fail "it ended the process entire left"
  rm "$ENTIRE_HELPER"
  [[ "$out" == "entire-dispatch: emitted, 1 found"* ]] || fail "the run: $out"
}

@test "the entire-dispatch routine fails, and dispatches nothing, when Entire describes a repo in a shape it does not know" {
  local out view
  for view in 'not json' '[]' '{"placements": ["us"]}'; do
    printf '%s\n' "$view" >"$ENTIRE_VIEWS/gh/o/a.json"
    if out="$(routine run entire-dispatch)"; then fail "$view passed: $out"; fi
    assert_contains "$out" "error: entire repo view /gh/o/a --json printed something other than JSON" "$view"
  done
  if grep '^dispatch' "$ENTIRE_LOG"; then fail "it dispatched"; fi
}
