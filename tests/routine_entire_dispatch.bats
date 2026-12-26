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
