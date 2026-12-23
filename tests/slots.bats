#!/usr/bin/env bats
# Machine-wide test slots (lib/slots.sh): tests/run.sh waits for one, sizes
# itself to its share, and doctor lists who holds and who waits.

load test_helper

setup() {
  isolate
  need flock jq
  # A copy of the runner in a tree of its own, with a bats and a vp that log
  # their arguments. bats notes its run's pid and whether slot 1 is locked. It
  # holds the folder busy, so two at once leave overlap behind, and ends once
  # release exists.
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/tests" "$tree/lib" "$tree/node_modules/.bin"
  cp "$ROOT/tests/run.sh" "$tree/tests/"
  cp "$ROOT/lib/slots.sh" "$ROOT/lib/toml.sh" "$tree/lib/"
  export MEET="$BATS_TEST_TMPDIR/meet"
  mkdir -p "$MEET"
  cat >"$tree/node_modules/.bin/bats" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$MEET/bats.$RUN"
echo "$RUN" >>"$MEET/order"
echo "$PPID" >"$MEET/pid.$RUN"
flock -n -s -E 75 "$XDG_STATE_HOME/bercail/test-slots/slot.1" true; echo "$?" >"$MEET/locked.$RUN"
mkdir "$MEET/busy" 2>/dev/null || touch "$MEET/overlap"
touch "$MEET/started.$RUN"
for _ in $(seq 300); do [[ -e "$MEET/release" ]] && break; sleep 0.1; done
rmdir "$MEET/busy" 2>/dev/null || true
EOF
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >>"$MEET/vp.$RUN"\n' >"$tree/node_modules/.bin/vp"
  # GNU parallel present, so the count goes to bats as --jobs, and CORES cores.
  printf '#!/bin/sh\nexit 0\n' >"$BATS_TEST_TMPDIR/bin/parallel"
  printf '#!/bin/sh\necho "${CORES:-16}"\n' >"$BATS_TEST_TMPDIR/bin/nproc"
  chmod +x "$tree/node_modules/.bin/"{bats,vp} "$BATS_TEST_TMPDIR/bin/"{parallel,nproc}
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  unset BATS_JOBS BERCAIL_TEST_SLOT BERCAIL_TEST_SLOT_WAIT
  slots 1
}

slots() {
  mkdir -p "$HOME/.config/bercail"
  printf '[tests]\nslots = %s\n' "$1" >"$HOME/.config/bercail/config.toml"
}

# Starts tests/run.sh as run NAME in the background, its output in NAME.out;
# $! is its pid.
start() {
  RUN="$1" bash "$tree/tests/run.sh" >"$MEET/$1.out" 2>&1 3>&- &
}

# Waits up to 10 s for a file.
await() {
  local _
  for _ in $(seq 100); do
    [[ -e "$1" ]] && return 0
    sleep 0.1
  done
  fail "no $1"
}

await_waiter() {
  local _
  for _ in $(seq 100); do
    grep -q 'waiting for a test slot' "$MEET/$1.out" && return 0
    sleep 0.1
  done
  fail "$1 is not waiting: $(cat "$MEET/$1.out")"
}

# Waits up to 10 s for slot 1 to be free.
await_free() {
  local _ rc
  for _ in $(seq 100); do
    rc=0
    flock -n -E 75 "$XDG_STATE_HOME/bercail/test-slots/slot.1" true || rc=$?
    ((rc != 75)) && return 0
    sleep 0.1
  done
  fail "slot 1 is still held"
}

# A systemd-run that logs its words and runs what follows --, or fails as one
# with no user manager when NO_MANAGER is set.
systemd_run() {
  cat >"$BATS_TEST_TMPDIR/bin/systemd-run" <<'STANDIN'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$MEET/systemd-run"
[[ -z "${NO_MANAGER:-}" ]] || { echo "Failed to connect to user scope bus" >&2; exit 1; }
while [[ "$1" != -- ]]; do shift; done
shift
exec "$@"
STANDIN
  chmod +x "$BATS_TEST_TMPDIR/bin/systemd-run"
}

@test "killing the pid a slot's line names frees the slot, whatever its file still says" {
  start a
  pid_a=$!
  await "$MEET/started.a"
  grep -q "tests/run.sh in $tree, pid $(cat "$MEET/pid.a")," "$XDG_STATE_HOME/bercail/test-slots/slot.1" || fail "no line for run a"
  kill -9 "$(cat "$MEET/pid.a")"
  await_free
  grep -q "pid $(cat "$MEET/pid.a")," "$XDG_STATE_HOME/bercail/test-slots/slot.1" || fail "the killed run's line is gone"
  touch "$MEET/release"
  wait "$pid_a" || true
  rmdir "$MEET/busy" 2>/dev/null || true
  BERCAIL_TEST_SLOT_WAIT=1 RUN=b run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$output" != *"waiting for a test slot"* ]] || fail "b waited for a dead run: $output"
}

@test "a run gives up after its bounded wait and says so" {
  start a
  pid_a=$!
  await "$MEET/started.a"
  BERCAIL_TEST_SLOT_WAIT=1 RUN=b run bash "$tree/tests/run.sh"
  touch "$MEET/release"
  wait "$pid_a"
  [[ "$status" -eq 1 ]] || fail "status $status: $output"
  [[ ! -e "$MEET/started.b" ]] || fail "b ran without a slot"
  [[ "$output" == *"tests/run.sh: gave up after 1s waiting for a test slot"*"raise [tests] slots"* ]] || fail "$output"
  ! compgen -G "$XDG_STATE_HOME/bercail/test-slots/wait.*" >/dev/null || fail "b left its wait file"
  BERCAIL_TEST_SLOT_WAIT=08 RUN=c run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "a wait of 08 seconds: $output"
  BERCAIL_TEST_SLOT_WAIT=0.5 run bash "$tree/tests/run.sh"
  [[ "$status" -eq 1 && "$output" == *"BERCAIL_TEST_SLOT_WAIT must be whole seconds, not 0.5"* ]] || fail "$output"
}

@test "a slot file flock cannot open fails the run at once, not as a wait" {
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  ln -s "$BATS_TEST_TMPDIR/nowhere/slot" "$XDG_STATE_HOME/bercail/test-slots/slot.1"
  BERCAIL_TEST_SLOT_WAIT=30 run bash "$tree/tests/run.sh"
  [[ "$status" -eq 1 ]] || fail "status $status: $output"
  [[ "$output" == *"tests/run.sh: could not take test slot $XDG_STATE_HOME/bercail/test-slots/slot.1"* ]] || fail "$output"
  [[ "$output" != *"waiting for a test slot"* && ! -e "$MEET/started." ]] || fail "$output"
}

@test "doctor lists who holds a slot and who waits for one" {
  doctor() {
    bash -c 'source "$1/lib/common.sh"; source "$1/lib/slots.sh"; doctor_test_slots' _ "$ROOT"
  }
  run doctor
  [[ -z "$output" ]] || fail "slots shown before any test run here: $output"
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  run doctor
  [[ "$output" == *"[tests] slots = 1):"*"  ok  all free"* ]] || fail "$output"
  start a
  pid_a=$!
  await "$MEET/started.a"
  start b
  pid_b=$!
  await_waiter b
  run doctor
  touch "$MEET/release"
  wait "$pid_a" "$pid_b"
  grep -qE "^  held  tests/run.sh in $tree, pid $(cat "$MEET/pid.a"), since [0-9:]{8}$" <<<"$output" || fail "$output"
  grep -qE "^  waiting  tests/run.sh in $tree, pid $pid_b, waiting since [0-9:]{8}$" <<<"$output" || fail "$output"
  printf '[tests]\nslots = none\n' >"$HOME/.config/bercail/config.toml"
  run doctor
  [[ "$output" == *"invalid  [tests] slots = none (a whole number above 0)"* ]] || fail "$output"
}
