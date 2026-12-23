// Machine-wide test slots (lib/slots.sh): tests/run.sh waits for one, sizes
// itself to its share, and doctor lists who holds and who waits. The rest of
// these cases are in slots.bats.
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  need(ctx, "flock", "jq");
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash" # fail

# Bats run merges streams and clears e, E and T in the substitution.
run() { output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?; }

setup() {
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
  printf '#!/bin/sh\necho "${"${CORES:-16}"}"\n' >"$BATS_TEST_TMPDIR/bin/nproc"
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
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats, which also
  // calls a teardown the case defines, passed or failed. shell.ts then kills
  // the process group, so a run the case left waiting goes too.
  return (body: string) =>
    direct(`slot_case() {${body}\n}\n(trap '! declare -F teardown >/dev/null || teardown' EXIT; slot_case)`);
}

it("with one slot, a second run waits for the first, then runs, and says for whom", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  start a
  pid_a=$!
  await "$MEET/started.a"
  start b
  pid_b=$!
  await_waiter b
  [[ ! -e "$MEET/started.b" ]] || fail "b started while a held the only slot"
  touch "$MEET/release"
  wait "$pid_a" || fail "a: $(cat "$MEET/a.out")"
  wait "$pid_b" || fail "b: $(cat "$MEET/b.out")"
  [[ ! -e "$MEET/overlap" ]] || fail "the two runs overlapped"
  [[ -e "$MEET/started.b" ]] || fail "b never ran: $(cat "$MEET/b.out")"
  grep -qF "tests/run.sh: waiting for a test slot; all 1 ([tests] slots) are taken by:" "$MEET/b.out" || fail "$(cat "$MEET/b.out")"
  grep -qE "^  tests/run.sh in $tree, pid $(cat "$MEET/pid.a"), since [0-9:]{8}$" "$MEET/b.out" || fail "holder not named: $(cat "$MEET/b.out")"`);
});

it("waiting runs get the slot in arrival order even when the later run polls first", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  # Hold b at its first poll until c has either started or reported whom it waits for.
  export BERCAIL_TEST_SLOT_WAIT=20
  REAL_SLEEP="$(command -v sleep)"
  export REAL_SLEEP
  cat >"$BATS_TEST_TMPDIR/bin/sleep" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == 1 ]]; then
  touch "$MEET/poll.$RUN"
  if [[ "$RUN" == b ]]; then
    for _ in $(seq 150); do
      [[ -e "$MEET/started.c" || -e "$MEET/poll.c" || -e "$MEET/abort" ]] && exit 0
      "$REAL_SLEEP" 0.1
    done
    echo 'c neither ran nor waited' >&2
    exit 1
  fi
fi
exec "$REAL_SLEEP" "$@"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/sleep"
  teardown() {
    touch "$MEET/release" "$MEET/abort"
    wait "${"${pid_a:-}"}" "${"${pid_b:-}"}" "${"${pid_c:-}"}" 2>/dev/null || true
  }
  start a
  pid_a=$!
  await "$MEET/started.a"
  start b
  pid_b=$!
  await "$MEET/poll.b"
  touch "$MEET/release"
  wait "$pid_a" || fail "a: $(cat "$MEET/a.out")"
  # Bash 5.3 can reverse every glob from a shell startup file.
  echo 'GLOBSORT=-name' >"$MEET/reverse"
  BASH_ENV="$MEET/reverse" start c
  pid_c=$!
  wait "$pid_b" || fail "b: $(cat "$MEET/b.out")"
  wait "$pid_c" || fail "c: $(cat "$MEET/c.out")"
  [[ "$(cat "$MEET/order")" == $'a\nb\nc' ]] || fail "runs in order: $(cat "$MEET/order")"
  grep -qE "pid $pid_b, waiting since [0-9:]{8}" "$MEET/c.out" || fail "waiter not named: $(cat "$MEET/c.out")"
  ! grep -qF 'all 1 ([tests] slots) are taken' "$MEET/c.out" || fail "slot was free: $(cat "$MEET/c.out")"`);
});

it("a failed probe neither removes an earlier waiter's file nor lets a later run pass", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  earlier="$XDG_STATE_HOME/bercail/test-slots/wait.000000000000.$$"
  echo "tests/run.sh, pid $$, waiting since 01:02:03" >"$earlier"
  REAL_FLOCK="$(command -v flock)"
  export REAL_FLOCK
  cat >"$BATS_TEST_TMPDIR/bin/flock" <<'EOF'
#!/usr/bin/env bash
if [[ -z "${"${BERCAIL_TEST_SLOT:-}"}" && " $* " == *" -s "* ]]; then
  exit 71
fi
exec "$REAL_FLOCK" "$@"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/flock"
  {
    flock -n 9
    BERCAIL_TEST_SLOT_WAIT=0 RUN=c run bash "$tree/tests/run.sh"
  } 9<"$earlier"
  [[ -e "$earlier" ]] || fail "the failed probe removed the earlier waiter's file"
  [[ ! -e "$MEET/started.c" ]] || fail "c passed the earlier waiter"
  [[ "$status" -eq 1 && "$output" == *"gave up after 0s waiting for a test slot"*"flock exit 71"* ]] || fail "status $status: $output"`);
});

it("a shell that rejects unmatched globs can join an empty queue", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  run bash -c 'shopt -s failglob; source "$1/lib/slots.sh"; slot_run first echo ran' _ "$tree"
  [[ "$status" -eq 0 && "$output" == ran ]] || fail "status $status: $output"`);
});

it("disabling shell globbing cannot hide an earlier waiter", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  {
    echo 'earlier waiter' >&8
    flock -n 8
    BERCAIL_TEST_SLOT_WAIT=0 run bash -fc 'source "$1/lib/slots.sh"; slot_run later echo ran' _ "$tree"
  } 8>"$XDG_STATE_HOME/bercail/test-slots/wait.000000000001.$$"
  [[ "$status" -eq 1 && "$output" == *"earlier waiter"* ]] || fail "status $status: $output"`);
});

it("an unlocked file left by a killed waiter does not block the queue after pid reuse", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  left="$XDG_STATE_HOME/bercail/test-slots/wait.000000000000.$$"
  echo 'tests/run.sh, killed' >"$left"
  BERCAIL_TEST_SLOT_WAIT=3 RUN=b run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ -e "$MEET/started.b" ]] || fail "b never ran: $output"
  [[ ! -e "$left" ]] || fail "the dead waiter's file is still there"`);
});

it("a run inside one that holds the only slot does not wait for it", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  export BERCAIL_TEST_SLOT_WAIT=2
  RUN=nested run bash -c 'source "$1/lib/slots.sh"; slot_run outer bash "$1/tests/run.sh"' _ "$tree"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$output" != *"waiting for a test slot"* ]] || fail "the nested run waited: $output"
  [[ -e "$MEET/started.nested" ]] || fail "the nested run did not run: $output"
  [[ "$(cat "$MEET/locked.nested")" == 75 ]] || fail "the outer run did not hold the slot"`);
});
