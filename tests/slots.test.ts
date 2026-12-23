// Machine-wide test slots (lib/slots.sh): tests/run.sh waits for one, sizes
// itself to its share, and doctor lists who holds and who waits.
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

# A systemd-run that logs its words and runs what follows --, or fails as one
# with no user manager when NO_MANAGER is set.
systemd_run() {
  cat >"$BATS_TEST_TMPDIR/bin/systemd-run" <<'STANDIN'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$MEET/systemd-run"
[[ -z "${"${NO_MANAGER:-}"}" ]] || { echo "Failed to connect to user scope bus" >&2; exit 1; }
while [[ "$1" != -- ]]; do shift; done
shift
exec "$@"
STANDIN
  chmod +x "$BATS_TEST_TMPDIR/bin/systemd-run"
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

it("verify-bercail holds a slot during tests and releases it before the CLI drive", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  local skill="$tree/.agents/skills/verify-bercail" evidence="$BATS_TEST_TMPDIR/evidence"
  touch "$MEET/release"
  mkdir -p "$skill" "$tree/bin"
  cp "$ROOT/.agents/skills/verify-bercail/run.sh" "$skill/"
  printf 'echo tests/one.bats\n' >"$tree/tests/plan.sh"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/mise"
  # The drive changes XDG_STATE_HOME. Probe the suite's original slot and
  # leave the routine record the drive would otherwise wait ten seconds for.
  cat >"$tree/bin/bercail" <<'EOF'
#!/bin/sh
flock -n -E 75 "$SLOT" true; echo $? >>"$MEET/drive-locked"
d="$XDG_STATE_HOME/bercail/routines/verify-tick"
mkdir -p "$d" && echo '{}' >"$d/runs.jsonl"
EOF
  chmod +x "$tree/bin/bercail" "$BATS_TEST_TMPDIR/bin/mise"
  SLOT="$XDG_STATE_HOME/bercail/test-slots/slot.1" RUN=verify run bash "$skill/run.sh" "$evidence"
  grep -q $'^tests\t0\t' "$evidence/summary.tsv" || fail "suite failed: $(cat "$evidence/tests.out")"
  [[ "$(cat "$MEET/locked.verify")" == 75 ]] || fail "the suite ran without a slot"
  [[ -s "$MEET/drive-locked" ]] || fail "the drive never called bercail: $output"
  [[ "$(sort -u "$MEET/drive-locked")" == 0 ]] || fail "the drive held the slot: $(sort "$MEET/drive-locked" | uniq -c)"`);
});

it("a run goes in a systemd user scope of its own, out of the Herdr holder's cgroup", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  systemd_run
  RUN=scoped run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ -e "$MEET/started.scoped" ]] || fail "the run did not run: $output"
  grep -qx -- "--user --scope --quiet --collect --expand-environment=no -- true" "$MEET/systemd-run" || fail "no probe: $(cat "$MEET/systemd-run")"
  grep -qE -- "^--user --scope --quiet --collect --expand-environment=no --unit bercail-test-[0-9]+ --description tests/run.sh in $tree -- bash $tree/tests/run.sh\$" \
    "$MEET/systemd-run" || fail "not scoped: $(cat "$MEET/systemd-run")"`);
});

it("with no user manager, a run goes on in its slot without a scope, and keeps its status", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  systemd_run
  printf '#!/bin/sh\nexit 3\n' >"$tree/node_modules/.bin/vp"
  NO_MANAGER=1 RUN=plain run bash "$tree/tests/run.sh"
  [[ "$status" -eq 3 ]] || fail "status $status: $output"
  [[ -e "$MEET/started.plain" ]] || fail "the run did not run: $output"
  [[ "$(cat "$MEET/systemd-run")" == "--user --scope --quiet --collect --expand-environment=no -- true" ]] || fail "$(cat "$MEET/systemd-run")"`);
});

it("a run sizes bats and Vitest to its share of the cores, and BATS_JOBS still wins", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  slots 2
  RUN=two bash "$tree/tests/run.sh"
  grep -qx -- "--jobs 16 --filter-tags !live tests" "$MEET/bats.two" || fail "$(cat "$MEET/bats.two")"
  grep -qx -- "test --maxWorkers 8" "$MEET/vp.two" || fail "$(cat "$MEET/vp.two")"
  slots 4
  RUN=four bash "$tree/tests/run.sh"
  grep -qx -- "--jobs 8 --filter-tags !live tests" "$MEET/bats.four" || fail "$(cat "$MEET/bats.four")"
  grep -qx -- "test --maxWorkers 4" "$MEET/vp.four" || fail "$(cat "$MEET/vp.four")"
  CORES=1 RUN=one bash "$tree/tests/run.sh"
  grep -qx -- "--jobs 2 --filter-tags !live tests" "$MEET/bats.one" || fail "$(cat "$MEET/bats.one")"
  BATS_JOBS=3 RUN=set bash "$tree/tests/run.sh"
  grep -qx -- "--jobs 3 --filter-tags !live tests" "$MEET/bats.set" || fail "$(cat "$MEET/bats.set")"`);
});

it("without GNU parallel, the files at once times their 4 jobs each is the run's count", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  slots 2
  touch "$tree/tests/one.bats" "$tree/tests/two.bats"
  # Every command on PATH but GNU parallel, and an xargs that logs its arguments.
  local dir path="$BATS_TEST_TMPDIR/path"
  mkdir -p "$path"
  while IFS= read -r -d: dir; do
    [[ -d "$dir" ]] && ln -s "$dir"/* "$path/" 2>/dev/null || true
  done <<<"$PATH:"
  rm -f "$path/parallel" "$path/xargs"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >>"$MEET/xargs.$RUN"\nexec %s "$@"\n' "$(command -v xargs)" >"$path/xargs"
  chmod +x "$path/xargs"
  RUN=files PATH="$path" bash "$tree/tests/run.sh"
  grep -q -- "^-0 -n 1 -P 4 bash" "$MEET/xargs.files" || fail "$(cat "$MEET/xargs.files")"
  grep -q -- "^--jobs 4 --no-parallelize-across-files" "$MEET/bats.files" || fail "$(cat "$MEET/bats.files")"
  BATS_JOBS=2 RUN=small PATH="$path" bash "$tree/tests/run.sh"
  grep -q -- "^-0 -n 1 -P 1 bash" "$MEET/xargs.small" || fail "$(cat "$MEET/xargs.small")"
  grep -q -- "^--jobs 2 --no-parallelize-across-files" "$MEET/bats.small" || fail "$(cat "$MEET/bats.small")"`);
});

it("killing the pid a slot's line names frees the slot, whatever its file still says", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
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
  [[ "$output" != *"waiting for a test slot"* ]] || fail "b waited for a dead run: $output"`);
});

it("a run gives up after its bounded wait and says so", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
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
  [[ "$status" -eq 1 && "$output" == *"BERCAIL_TEST_SLOT_WAIT must be whole seconds, not 0.5"* ]] || fail "$output"`);
});

it("a slot file flock cannot open fails the run at once, not as a wait", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  ln -s "$BATS_TEST_TMPDIR/nowhere/slot" "$XDG_STATE_HOME/bercail/test-slots/slot.1"
  BERCAIL_TEST_SLOT_WAIT=30 run bash "$tree/tests/run.sh"
  [[ "$status" -eq 1 ]] || fail "status $status: $output"
  [[ "$output" == *"tests/run.sh: could not take test slot $XDG_STATE_HOME/bercail/test-slots/slot.1"* ]] || fail "$output"
  [[ "$output" != *"waiting for a test slot"* && ! -e "$MEET/started." ]] || fail "$output"`);
});

it("doctor lists who holds a slot and who waits for one", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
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
  [[ "$output" == *"invalid  [tests] slots = none (a whole number above 0)"* ]] || fail "$output"`);
});
