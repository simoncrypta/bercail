// The queue for heavy work (src/heavy.ts, bercail heavy) with real processes:
// tests/run.sh waits its turn and sizes itself to its share, everything heavy
// here enters it, and doctor lists who holds a slot and who waits.
// tests/heavy_statechart.test.ts has the order of every step.
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { ROOT } from "./shell.ts";
import { DOCTOR, shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  need(ctx, "flock", "setpriv", "jq", "timeout");
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash" # fail
run() { ${BATS_RUN}; }

setup() {
  # A copy of the runner in a tree of its own, with a bats and a vp that log
  # their arguments. bats notes its run's pid and whether slot 1 is locked. It
  # holds the folder busy, so two at once leave overlap behind, and ends once
  # release exists.
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/tests" "$tree/lib" "$tree/node_modules/.bin"
  cp "$ROOT/tests/run.sh" "$tree/tests/"
  cp "$ROOT/lib/slots.sh" "$tree/lib/"
  ln -s "$ROOT/tests/slots.ts" "$tree/tests/slots.ts"
  mkdir "$tree/bin"
  printf '#!/bin/sh\nexec "$ROOT/bin/bercail" "$@"\n' >"$tree/bin/bercail"
  chmod +x "$tree/bin/bercail"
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
  # Without --all, nproc in a job says the job's share.
  printf '#!/bin/sh\n[ "$1" = --all ] && echo "${"${CORES:-16}"}" || echo 1\n' >"$BATS_TEST_TMPDIR/bin/nproc"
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
    grep -q 'waiting for a heavy-work slot' "$MEET/$1.out" && return 0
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
while [[ "$1" != -- ]]; do
  if [[ "$1" == --unit ]]; then export UNIT="$2.scope"; fi
  shift
done
shift
if [[ "$UNIT" == bercail-watch-* ]]; then
  echo "$UNIT" >"$MEET/watcher"
  [[ -z "$NO_WATCHER" ]] || exit 1
fi
exec -- "$@"
STANDIN
  cat >"$BATS_TEST_TMPDIR/bin/systemctl" <<'STANDIN'
#!/usr/bin/env bash
[[ "$1 $2" == '--user stop' && $# == 3 ]] || exit 1
if [[ -f "$MEET/$3" ]]; then kill -KILL "$(cat "$MEET/$3")"; fi
touch "$MEET/stopped.$3"
STANDIN
  chmod +x "$BATS_TEST_TMPDIR/bin/"{systemd-run,systemctl}
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats, which also
  // calls a teardown the case defines, passed or failed. shell.ts then kills
  // the process group, so a run the case left waiting goes too.
  return (body: string) =>
    direct(`slot_case() {${body}\n}\n(trap '! declare -F teardown >/dev/null || teardown' EXIT; slot_case)`);
}

it("records the checkout's entry estimate without reading config again", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  cp "$ROOT/bin/bercail" "$tree/bin/"
  cp "$ROOT/lib/common.sh" "$tree/lib/"
  ln -s "$ROOT/src" "$tree/src"
  ln -s "$ROOT/node_modules/effect" "$tree/node_modules/effect"
  touch "$MEET/release" "$tree/tests/light.bats"
  printf 'tests/light.bats\t2.5\n' >"$tree/tests/weights.tsv"
  printf 'echo "tests/light.bats\t35" >"%s/tests/weights.tsv"\n' "$tree" >>"$tree/node_modules/.bin/bats"
  cat >"$MEET/gate.cjs" <<'EOF'
const fs = require('node:fs');
const read = fs.readFile;
if (process.send) fs.readFile = (path, ...args) => {
  if (String(path).endsWith('/config.toml')) fs.writeFileSync(process.env.MEET + '/reread', '');
  return read(path, ...args);
};
require('node:module').syncBuiltinESMExports();
EOF
  RUN=light NODE_OPTIONS="--require=$MEET/gate.cjs" run timeout 10 bash "$tree/tests/run.sh" tests/light.bats
  [[ $status == 0 && ! -e "$MEET/reread" ]] || fail "status $status or recorder read config: $output"
  grep -qx $'tests/light.bats\t35' "$tree/tests/weights.tsv" || fail "job did not change the estimate"
  jq -se 'length == 1 and .[0].class == "short" and .[0].estimate_ms == 2500 and .[0].classified == "entry"' \
    "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "$(cat "$XDG_STATE_HOME/bercail/heavy.jsonl")"`);
});

it("without flock only the outer call records an unqueued job", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  tool_path "$MEET/path" bash env node dirname readlink true
  PATH="$MEET/path" "$tree/bin/bercail" heavy -- "$tree/bin/bercail" heavy -- true
  jq -se 'length == 1 and .[0].route == "unqueued" and .[0].slots == null and .[0].wait_ms == 0' \
    "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "no unqueued job"`);
});

it("records the job when the recorder takes over a second to start", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  cat >"$MEET/slow.cjs" <<'EOF'
if (process.send) {
  require('node:fs').writeFileSync(process.env.MEET + '/delayed', '');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1250);
}
EOF
  NODE_OPTIONS="--require=$MEET/slow.cjs" timeout 10 "$tree/bin/bercail" heavy -- true
  [[ -e "$MEET/delayed" ]] || fail "recorder startup was not delayed"
  jq -se 'length == 1 and .[0].outcome == 0' "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "no timing after slow startup"`);
});

it("a stalled timing write cannot hold the caller after the job exits", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  cat >"$MEET/gate.cjs" <<'EOF'
const fs = require('node:fs');
const open = fs.promises.open;
fs.promises.open = (path, ...args) => {
  if (!path.endsWith('/heavy.jsonl')) return open(path, ...args);
  const gate = process.env.MEET + '/gate';
  const pending = open(gate, 'r');
  fs.writeFileSync(gate + '.tmp', String(process.pid));
  fs.renameSync(gate + '.tmp', gate + '.pid');
  return pending;
};
require('node:module').syncBuiltinESMExports();
EOF
  mkfifo "$MEET/gate"
  NODE_OPTIONS="--require=$MEET/gate.cjs" run timeout -s KILL 10 "$tree/bin/bercail" heavy -- bash -c 'exit 7'
  [[ -s "$MEET/gate.pid" && $status == 7 && -z "$output" ]] || fail "status $status: $output"
  mv "$MEET/gate.pid" "$MEET/first"
  NODE_OPTIONS="--require=$MEET/gate.cjs" "$tree/bin/bercail" heavy -- true & runner=$!
  await "$MEET/gate.pid"
  child=$(cat "$MEET/gate.pid")
  flock -n "$XDG_STATE_HOME/bercail/test-slots/slot.1" true || fail "slot still held"
  kill -KILL "$runner"
  wait "$runner" || [[ $? == 137 ]]
  for _ in $(seq 100); do
    [[ $(ps -o stat= -p "$child") == Z* ]] && return 0
    kill -0 "$child" 2>/dev/null || return 0
    sleep 0.1
  done
  fail "recorder survived the runner"`);
});

it("without flock simultaneous finishers leave a full log in place", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  tool_path "$MEET/path" bash env node dirname readlink true
  log="$XDG_STATE_HOME/bercail/heavy.jsonl"
  mkdir -p "$(dirname "$log")"
  (umask 077; truncate -s 1048576 "$log")
  PATH="$MEET/path" "$tree/bin/bercail" heavy -- true & first=$!
  PATH="$MEET/path" "$tree/bin/bercail" heavy -- true
  wait "$first"
  [[ ! -e "$log.1" && $(stat -c %s "$log") == 1048576 ]] || fail "rotated without a lock"`);
});

it("records just the outer job, not its words, paths or a nested heavy call", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  log="$XDG_STATE_HOME/bercail/heavy.jsonl"
  run "$tree/bin/bercail" heavy --name tests/lint.sh -- "$tree/bin/bercail" heavy -- bash -c 'exit 7' s3cret
  [[ $status == 7 && -z "$output" ]] || fail "status $status: $output"
  [[ -f "$log" && $(stat -c %a "$log") == 600 ]] || fail "no private timing log"
  jq -se 'length == 1 and (.[0] | .time != null and .slots == 1 and .class == "ordinary" and
    .estimate_ms == null and .wait_ms >= 0 and .run_ms > 0 and .outcome == 7 and
    .route == "fifo" and .blockers == [])' "$log" || fail "$(cat "$log")"
  ! grep -E 's3cret|/|bash|bercail' "$log" || fail "job details in the timing log"`);
});

it("rotates a full timing log and never waits on a pipe in its place", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  log="$XDG_STATE_HOME/bercail/heavy.jsonl"
  mkdir -p "$(dirname "$log")"
  mkfifo "$log"
  run timeout 10 "$tree/bin/bercail" heavy -- bash -c 'exit 6'
  [[ $status == 6 && -z "$output" ]] || fail "status $status: $output"
  rm "$log"
  (umask 077; truncate -s 1048576 "$log")
  "$tree/bin/bercail" heavy -- true
  [[ -f "$log.1" && $(stat -c %s "$log") -lt 1024 ]] || fail "no rotation"
  jq -se 'length == 1 and .[0].outcome == 0' "$log"`);
});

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
  jq -se 'length == 2 and any(.[]; .blockers == ["slots"] and .wait_ms >= 1000 and .run_ms > 0)' \
    "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "no wait behind a holder"
  [[ ! -e "$MEET/overlap" ]] || fail "the two runs overlapped"
  [[ -e "$MEET/started.b" ]] || fail "b never ran: $(cat "$MEET/b.out")"
  grep -qF "tests/run.sh: waiting for a heavy-work slot; all 1 ([tests] slots) are taken by:" "$MEET/b.out" || fail "$(cat "$MEET/b.out")"
  grep -qE "^  tests/run.sh in $tree, pid $pid_a, since [0-9:]{8}$" "$MEET/b.out" || fail "holder not named: $(cat "$MEET/b.out")"`);
});

it("waiting runs get the slot in the order they came, and one behind another names it", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  start a
  pid_a=$!
  await "$MEET/started.a"
  start b
  pid_b=$!
  await_waiter b
  start c
  pid_c=$!
  await_waiter c
  touch "$MEET/release"
  wait "$pid_a" || fail "a: $(cat "$MEET/a.out")"
  wait "$pid_b" || fail "b: $(cat "$MEET/b.out")"
  wait "$pid_c" || fail "c: $(cat "$MEET/c.out")"
  jq -se 'length == 3 and any(.[]; .blockers | index("waiter"))' \
    "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "no wait behind a ticket"
  [[ "$(cat "$MEET/order")" == $'a\nb\nc' ]] || fail "runs in order: $(cat "$MEET/order")"
  grep -qE "pid $pid_b, waiting since [0-9:]{8}" "$MEET/c.out" || fail "waiter not named: $(cat "$MEET/c.out")"`);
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
if [[ " $* " == *" -s "* ]]; then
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
  [[ "$status" -eq 75 && "$output" == *"gave up after 0s waiting for a heavy-work slot"*"could not check $earlier"*"exited 71"* ]] || fail "status $status: $output"`);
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
  RUN=nested run "$tree/bin/bercail" heavy --name outer -- bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$output" != *"waiting for a heavy-work slot"* ]] || fail "the nested run waited: $output"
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
[ "$1" != heavy ] || exec "$ROOT/bin/bercail" "$@"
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

it("a run goes in a systemd user scope of its own, out of the Herdr holder's cgroup, with its share of the cores", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  slots 2
  systemd_run
  RUN=scoped run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ -e "$MEET/started.scoped" ]] || fail "the run did not run: $output"
  words="--user --scope --quiet --collect --expand-environment=no --property CPUQuota=${cpus().length * 50}% --property TimeoutStopSec=1s"
  grep -qx -- "$words -- true" "$MEET/systemd-run" || fail "no probe: $(cat "$MEET/systemd-run")"
  watcher=$(cat "$MEET/watcher")
  grep -qE -- "^$words --property BindsTo=$watcher --property After=$watcher --unit bercail-heavy-[0-9]+-[0-9a-f-]+ --description tests/run.sh in $tree -- bash $tree/tests/run.sh\$" \
    "$MEET/systemd-run" || fail "not scoped: $(cat "$MEET/systemd-run")"`);
});

it("a job never starts if its watcher cannot enter its scope", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  systemd_run
  NO_WATCHER=1 run "$tree/bin/bercail" heavy -- touch "$MEET/ran"
  [[ $status == 75 && $output == *"could not start the watcher"* && ! -e "$MEET/ran" ]] || fail "status $status: $output"`);
});

it("a scoped job runs the named executable even when its name looks like a shell option", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  systemd_run
  printf '#!/bin/sh\necho "ran $*"\n' >"$BATS_TEST_TMPDIR/bin/-a"
  chmod +x "$BATS_TEST_TMPDIR/bin/-a"
  run "$tree/bin/bercail" heavy -- -a arg /bin/true
  [[ $status == 0 && $output == 'ran arg /bin/true' ]] || fail "status $status: $output"`);
});

it.for([
  ["pass", "exit 0", 0],
  ["fail", "exit 7", 7],
  ["timeout", "exec timeout 0.1 sleep 60", 124],
  ["kill command", "kill -KILL $$", 137],
  ["kill runner", 'wait "$!"', 137],
] as const)("stops the job's scope after %s", async ([how, end, expected], ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  systemd_run
  "$tree/bin/bercail" heavy -- bash -c '
    sleep 60 </dev/null >/dev/null 2>&1 &
    echo $! >"$MEET/$UNIT"
    echo "$UNIT" >"$MEET/ready"
    mv "$MEET/ready" "$MEET/unit"
    ${end}
  ' &
  runner=$!
  await "$MEET/unit"
  unit=$(cat "$MEET/unit")
  child=$(cat "$MEET/$unit")
  if [[ '${how}' == 'kill runner' ]]; then kill -9 "$runner"; fi
  wait "$runner" && status=0 || status=$?
  [[ $status == ${expected} ]] || fail "status $status, expected ${expected}"
  if [[ '${how}' == 'kill runner' ]]; then await "$MEET/stopped.$unit"; fi
  [[ -f "$MEET/stopped.$unit" ]] || fail "$unit still running when heavy returned"
  running() { kill -0 "$child" 2>/dev/null && [[ $(ps -o stat= -p "$child") != Z* ]]; }
  for _ in $(seq 100); do running || break; sleep 0.05; done
  ! running || fail "left a process in $unit"`);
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
  [[ "$(cat "$MEET/systemd-run")" == "--user --scope "*" -- true" && "$(wc -l <"$MEET/systemd-run")" == 1 ]] || fail "$(cat "$MEET/systemd-run")"`);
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

it("an admitted run sizes bats from BERCAIL_USER_CONFIG without jq and rejects invalid slots", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  printf '#!/bin/sh\necho "jq unavailable" >&2\nexit 127\n' >"$BATS_TEST_TMPDIR/bin/jq"
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  export BERCAIL_TEST_SLOT=none BERCAIL_USER_CONFIG="$MEET/override.toml"
  printf '[tests]\nslots = 4\n' >"$BERCAIL_USER_CONFIG"
  RUN=override run bash "$tree/tests/run.sh"
  [[ $status == 0 ]] || fail "status $status: $output"
  grep -qx -- "--jobs 8 --filter-tags !live tests" "$MEET/bats.override" || fail "$(cat "$MEET/bats.override")"
  printf '[tests]\nslots = 0\n' >"$BERCAIL_USER_CONFIG"
  RUN=invalid bash "$tree/tests/run.sh" 2>"$MEET/err" && status=0 || status=$?
  [[ $status == 1 ]] || fail "status $status: $(cat "$MEET/err")"
  cmp "$MEET/err" - <<<'bercail: [tests] slots must be a whole number above 0, not 0 (~/.config/bercail/config.toml)' || fail "$(cat "$MEET/err")"`);
});

it("the runner consumes exactly one leading BOM when sizing its workers", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/release"
  local file="$HOME/.config/bercail/config.toml"
  printf '\357\273\277[tests]\nslots = 4\n' >"$file"
  RUN=one bash "$tree/tests/run.sh"
  grep -qx -- "--jobs 8 --filter-tags !live tests" "$MEET/bats.one" || fail "$(cat "$MEET/bats.one")"
  printf '\357\273\277\357\273\277[tests]\nslots = 4\n' >"$file"
  RUN=two bash "$tree/tests/run.sh"
  jq -se 'map(.slots) == [4, 2]' "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "unexpected queue capacity"
  grep -qx -- "--jobs 16 --filter-tags !live tests" "$MEET/bats.two" || fail "$(cat "$MEET/bats.two")"`);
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

it("a kill -9 of the pid a slot's line names frees the slot and ends its command, whatever its file still says", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  start a
  pid_a=$!
  await "$MEET/started.a"
  grep -q "tests/run.sh in $tree, pid $pid_a," "$XDG_STATE_HOME/bercail/test-slots/slot.1" || fail "no line for run a"
  kill -9 "$pid_a"
  await_free
  grep -q "pid $pid_a," "$XDG_STATE_HOME/bercail/test-slots/slot.1" || fail "the killed run's line is gone"
  # The run itself, bats's parent.
  for _ in $(seq 100); do kill -0 "$(cat "$MEET/pid.a")" 2>/dev/null || break; sleep 0.1; done
  ! kill -0 "$(cat "$MEET/pid.a")" 2>/dev/null || fail "the run went on without its slot"
  touch "$MEET/release"
  wait "$pid_a" || true
  rmdir "$MEET/busy" 2>/dev/null || true
  BERCAIL_TEST_SLOT_WAIT=1 RUN=b run bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$output" != *"waiting for a heavy-work slot"* ]] || fail "b waited for a dead run: $output"`);
});

it("a process that only carries a job's environment waits for a slot of its own", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  start a
  pid_a=$!
  await "$MEET/started.a"
  export BERCAIL_TEST_SLOT="$XDG_STATE_HOME/bercail/test-slots/slot.1"
  BERCAIL_PROC_DIR=/proc BERCAIL_TEST_SLOT_WAIT=0 RUN=b run bash "$tree/tests/run.sh"
  [[ "$status" -eq 75 && "$output" == *"taken by:"*"pid $pid_a,"* ]] || fail "status $status: $output"
  BERCAIL_TEST_SLOT_WAIT=0 run "$tree/bin/bercail" heavy -- touch "$MEET/ran"
  touch "$MEET/release"
  wait "$pid_a"
  [[ "$status" -eq 75 && ! -e "$MEET/ran" && ! -e "$MEET/started.b" ]] || fail "status $status: $output"`);
});

it("a job keeps its input, words and status, gets a TERM sent to its runner, and a missing program never waits", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  heavy() { "$tree/bin/bercail" heavy "$@"; }
  output="$(heavy -- bash -c 'cat; printf "%s|" "$@"; exit 7' _ 'a  b' '$HOME' --help <<<in)" && status=0 || status=$?
  [[ "$status" -eq 7 && "$output" == $'in\na  b|$HOME|--help|' ]] || fail "status $status: $output"
  run heavy -- bash -c 'env | grep -E "^BERCAIL_(ROOT|PACKAGED)="'
  [[ "$status" -eq 1 && -z "$output" ]] || fail "bercail's own variables reached the job: $output"
  "$tree/bin/bercail" heavy -- bash -c 'trap "exit 9" TERM; touch "$MEET/up"; while :; do sleep 0.1; done' &
  pid=$!
  await "$MEET/up"
  kill "$pid"
  wait "$pid" && status=0 || status=$?
  [[ "$status" -eq 9 ]] || fail "TERM: $status"
  start a
  pid_a=$!
  await "$MEET/started.a"
  # Its name in the queue leaves out the words that may hold a token.
  BERCAIL_TEST_SLOT_WAIT=0 run heavy -- echo first s3cret
  [[ "$status" -eq 75 && "$output" == "echo first: waiting for"* && "$output" != *s3cret* ]] || fail "status $status: $output"
  run heavy -- no-such-program
  touch "$MEET/release"
  wait "$pid_a"
  [[ "$status" -eq 127 && "$output" == "bercail heavy: no-such-program: command not found" ]] || fail "status $status: $output"`);
});

it("lint, trace and the replay benchmark run again as a job", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  printf '#!/bin/sh\nprintf "%%s\n" "$*" >>"$MEET/bercail"\n' >"$tree/bin/bercail"
  mkdir -p "$tree/benchmarks/replay" "$tree/.agents/skills/verify-bercail"
  cp "$ROOT/tests/"{lint,trace}.sh "$tree/tests/"
  cp "$ROOT/benchmarks/replay/run.sh" "$tree/benchmarks/replay/"
  for tool in shellcheck inotifywait; do ln -s "$(type -P true)" "$BATS_TEST_TMPDIR/bin/$tool"; done
  local script
  for script in tests/lint.sh tests/trace.sh benchmarks/replay/run.sh; do
    : >"$MEET/bercail"
    run bash "$tree/$script"
    [[ "$status" -eq 0 && "$(cat "$MEET/bercail")" == "heavy --name $script -- bash $tree/$script" ]] ||
      fail "$script: status $status: $output $(cat "$MEET/bercail")"
  done`);
});

it("a vp test run by hand becomes a job, and a bats one says how to be one", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  unset TESTS_QUEUED
  mkdir "$MEET/hand"
  printf 'export default { test: { include: ["*.test.ts"], globals: true, globalSetup: ["%s/tests/queue.ts"] } };\n' \
    "$ROOT" >"$MEET/hand/vitest.config.mjs"
  echo 'test("slot", () => { require("node:fs").writeFileSync(process.env.MEET + "/slot", process.env.BERCAIL_TEST_SLOT); });' \
    >"$MEET/hand/slot.test.ts"
  hand() { (cd "$ROOT" && node_modules/.bin/vp test --root "$MEET/hand" --config "$MEET/hand/vitest.config.mjs"); }
  run hand
  [[ "$status" -eq 0 && "$(cat "$MEET/slot")" == "$XDG_STATE_HOME/bercail/test-slots/slot.1" ]] || fail "status $status: $output"
  echo 'test("fails", () => { throw new Error("no"); });' >"$MEET/hand/slot.test.ts"
  run hand
  [[ "$status" -eq 1 ]] || fail "a failed run passed: $output"

  printf '@%s "one" { :; }\n' test >"$MEET/hand/one.bats"
  local bats=("$ROOT/node_modules/.bin/bats" --setup-suite-file "$ROOT/tests/setup_suite.bash" "$MEET/hand/one.bats")
  run "${"${bats[@]}"}"
  [[ "$status" -eq 1 && "$output" == *"not in the queue for heavy work; run bash tests/run.sh"* ]] || fail "status $status: $output"
  run "$tree/bin/bercail" heavy -- "${"${bats[@]}"}"
  [[ "$status" -eq 0 && "$output" == *"ok 1 one"* ]] || fail "status $status: $output"`);
});

// A run that does not see it is in a job starts itself again as one, without end
// (bercail-gi0v3). So that a broken one ends here, its third job is refused, and
// timeout kills the run's whole process group after 60 s.
const byHand = {
  "tests/run.sh": String.raw`bash "$tree/tests/run.sh"`,
  "vp test": String.raw`"$ROOT/node_modules/.bin/vp" test --root "$MEET/hand" --config "$MEET/hand/vitest.config.mjs"`,
};
it.for([
  ["tests/run.sh", "no ps", "/proc"],
  ["tests/run.sh", "neither ps nor /proc", "/nowhere"],
  ["vp test", "no ps", "/proc"],
  ["vp test", "neither ps nor /proc", "/nowhere"],
] as const)("%s runs once, in one job, with %s", async ([entry, , proc], ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  unset TESTS_QUEUED
  cat >"$tree/bin/bercail" <<'EOF'
#!/usr/bin/env bash
echo job >>"$MEET/jobs"
(($(wc -l <"$MEET/jobs") <= 2)) || { echo "a job started itself again" >&2; exit 99; }
exec "$ROOT/bin/bercail" "$@"
EOF
  mkdir "$MEET/hand"
  cp "$ROOT/tests/queue.ts" "$tree/tests/"
  printf 'export default { test: { include: ["*.test.ts"], globals: true, globalSetup: ["%s/tests/queue.ts"] } };\n' \
    "$tree" >"$MEET/hand/vitest.config.mjs"
  echo 'test("runs", () => { require("node:fs").appendFileSync(process.env.MEET + "/bats.a", "ran\n"); });' \
    >"$MEET/hand/one.test.ts"
  touch "$MEET/release"
  tool_path "$MEET/path" bash env node timeout flock jq dirname readlink awk cat wc mktemp rm chmod touch find sort \
    xargs grep cut diff cmp mkdir rmdir seq sleep head tail tr
  cp "$BATS_TEST_TMPDIR/bin/"{nproc,parallel} "$MEET/path/"
  RUN=a BERCAIL_PROC_DIR=${proc} PATH="$MEET/path" run timeout -s KILL 60 ${byHand[entry]}
  [[ "$status" -eq 0 && "$(cat "$MEET/jobs")" == job ]] || fail "status $status: $output"
  [[ "$(wc -l <"$MEET/bats.a")" -eq 1 ]] || fail "its tests ran more than once: $output"`);
});

it("a run gives up after its bounded wait and says so", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  start a
  pid_a=$!
  await "$MEET/started.a"
  BERCAIL_TEST_SLOT_WAIT=1 RUN=b run bash "$tree/tests/run.sh"
  [[ "$status" -eq 75 ]] || fail "status $status: $output"
  [[ ! -e "$MEET/started.b" ]] || fail "b ran without a slot"
  [[ "$output" == *"bercail heavy: gave up after 1s waiting for a heavy-work slot"*"raise [tests] slots"* ]] || fail "$output"
  ! compgen -G "$XDG_STATE_HOME/bercail/test-slots/wait.*" >/dev/null || fail "b left its wait file"
  BERCAIL_TEST_SLOT_WAIT=08 start c
  pid_c=$!
  await_waiter c
  touch "$MEET/release"
  wait "$pid_a"
  wait "$pid_c" || fail "a wait of 08 seconds: $(cat "$MEET/c.out")"
  [[ "$(cat "$MEET/locked.c")" == 75 ]] || fail "c ran without a slot"
  jq -se 'length == 3 and any(.[]; .outcome == "timeout" and .run_ms == 0 and .wait_ms >= 1000)' \
    "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "no wait timeout"
  BERCAIL_TEST_SLOT_WAIT=0.5 run bash "$tree/tests/run.sh"
  [[ "$status" -eq 75 && "$output" == *"BERCAIL_TEST_SLOT_WAIT must be whole seconds, not 0.5"* ]] || fail "$output"`);
});

it("a slot file flock cannot open fails the run at once, not as a wait", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  ln -s "$BATS_TEST_TMPDIR/nowhere/slot" "$XDG_STATE_HOME/bercail/test-slots/slot.1"
  BERCAIL_TEST_SLOT_WAIT=30 run bash "$tree/tests/run.sh"
  [[ "$status" -eq 75 ]] || fail "status $status: $output"
  [[ "$output" == *"could not take a slot (could not open $XDG_STATE_HOME/bercail/test-slots/slot.1"* ]] || fail "$output"
  [[ "$output" != *"waiting for a heavy-work slot"* && ! -e "$MEET/started." ]] || fail "$output"`);
});

const doctorSetup = String.raw`
  for tool in pi claude op; do
    printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/$tool"
    chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
  done
  doctor() {
    ${DOCTOR} 2>&1 | sed -n '/^Heavy work/,/^$/p'
  }`;

const lane = String.raw`
  cp "$ROOT/bin/bercail" "$tree/bin/"
  cp "$ROOT/lib/common.sh" "$tree/lib/"
  ln -s "$ROOT/src" "$tree/src"
  ln -s "$ROOT/node_modules/effect" "$tree/node_modules/effect"
  dir="$XDG_STATE_HOME/bercail/test-slots"
  mkdir -p "$dir"
  printf 'touch "$MEET/started.$RUN"\nwhile [[ ! -e "$MEET/release" ]]; do sleep 0.1; done\n' >"$tree/tests/lint.sh"
  short=("$tree/bin/bercail" heavy --name tests/run.sh -- bash "$tree/tests/lint.sh")`;

it("learns a direct vp filter across jobs without recording its words or paths", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  ${lane}
  cd "$tree"
  mkdir -p node_modules/vitest
  echo 'process.exit(0)' >node_modules/vitest/vitest.mjs
  check() { "$tree/bin/bercail" heavy -- "${process.execPath}" "$tree/node_modules/vitest/vitest.mjs" run -t private-filter; }
  log="$XDG_STATE_HOME/bercail/heavy.jsonl"
  check
  jq -c '.run_ms = 1234' "$log" >"$MEET/sample"
  cat "$MEET/sample" >"$log"
  check
  jq -se 'length == 2 and .[0].class == "ordinary" and (.[0].fingerprint | type == "string") and
    .[0].fingerprint == .[1].fingerprint and .[1].class == "short" and .[1].estimate_ms == 1234' "$log" || fail "no learned estimate"
  ! grep -E 'private-filter|vitest|/' "$log" || fail "job details in the timing log"`);
});

it("learns the installed statechart check even with a fresh output folder", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  slots 2
  cd "$tree"
  export PATH="$tree/bin:$PATH" TLA_TS="$tree/cli.js"
  unset TLA2TOOLS JAVA STATECHART_QUEUED
  scripts="$HOME/.agents/skills/statechart/scripts"
  mkdir -p "$scripts"
  cp "$ROOT/skills/statechart/scripts/statechart-bstack" "$scripts/"
  printf '#!/bin/sh\nexit 0\n' >"$scripts/statechart"
  chmod +x "$scripts/statechart"
  touch M.tla cli.js
  log="$XDG_STATE_HOME/bercail/heavy.jsonl"
  "$scripts/statechart-bstack" M.tla --out one
  jq -c '.run_ms = 456' "$log" >"$MEET/sample"
  cat "$MEET/sample" >"$log"
  "$scripts/statechart-bstack" M.tla --out two
  jq -se 'length == 2 and .[0].class == "ordinary" and .[1].route == "reserve" and .[1].estimate_ms == 456' \
    "$log" || fail "installed check did not use its first run: $(cat "$log")"`);
});

it("three ordinary holders leave a fourth share for lint, not another long job", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  ${lane}
  slots 4
  systemd_run
  for job in a b c; do start "$job"; await "$MEET/started.$job"; done
  start long
  long=$!
  await_waiter long
  RUN=fast ${'"${short[@]}"'} & fast=$!
  await "$MEET/started.fast"
  [[ ! -e "$MEET/started.long" ]] || fail "reserve consumed"
  grep -q "pid $fast," "$dir/slot.4" && ! flock -n "$dir/fast.4" true || fail "wrong priority holder"
  [[ $(grep -c 'CPUQuota=${cpus().length * 25}% .*--unit bercail-heavy-' "$MEET/systemd-run") == 4 ]] || fail "wrong shares"
  touch "$MEET/release"
  wait "$long" "$fast"
  await "$MEET/started.long"
  jq -se 'any(.[]; .route == "reserve" and .class == "short")' "$XDG_STATE_HOME/bercail/heavy.jsonl"`);
});

it("an overrun allows one pass per live head, not per vacancy or failed slot lock", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  ${lane}
  slots 3
  touch "$MEET/release"
  head="$dir/wait.000000000001.$$"
  exec 7>"$head" 8>"$dir/slot.3"
  flock 7; flock 8
  printf 'long\nv1 ordinary\n' >&7
  touch -d @1234567890 "$head"
  printf 'overrun\nv1 fast 0\n' >&8
  export REAL_FLOCK=$(command -v flock) BERCAIL_TEST_SLOT_WAIT=0
  cat >"$BATS_TEST_TMPDIR/bin/flock" <<'EOF'
#!/bin/bash
if [[ $RUN == folder && $1 == -x ]] && compgen -G "$XDG_STATE_HOME/bercail/test-slots/wait.*.$PPID" >/dev/null; then
  exec 9<"$XDG_STATE_HOME/bercail/test-slots"; "$REAL_FLOCK" -n 9
fi
if [[ "$*" == '-n 3' && $(readlink /proc/self/fd/3) == */slot.1 ]]; then touch "$MEET/lost"; exit 1; fi
exec "$REAL_FLOCK" "$@"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/flock"
  RUN=folder run ${'"${short[@]}"'}
  [[ $status == 75 && $output == *folder* && $output != *'raise [tests]'* ]] || fail "$output"
  jq -e '.blockers == ["folder"]' "$XDG_STATE_HOME/bercail/heavy.jsonl" || fail "wrong blocker"
  RUN=stale run ${'"${short[@]}"'}
  [[ $status == 75 && ! -e "$MEET/lost" ]] || fail "legacy holder inherited stale priority"
  exec 6>"$dir/fast.3"; flock 6
  RUN=lost run ${'"${short[@]}"'}
  [[ $status == 75 && -e "$MEET/lost" && $(stat -c %a "$head") != 400 ]] || fail "spent on lock loss: $output"
  rm "$BATS_TEST_TMPDIR/bin/flock"
  exec 5>"$dir/fast.1"; flock 5
  RUN=conflict run ${'"${short[@]}"'}
  [[ $status == 75 && $(stat -c %a "$head") != 400 ]] || fail "spent without priority lock"
  exec 5>&-
  RUN=pass ${'"${short[@]}"'}
  [[ $(stat -c %a "$head") == 400 ]] || fail "did not charge head"
  [[ $(stat -c %Y "$head") == 1234567890 ]] || fail "reset the queue age used by deskRoom"
  exec 9>"$dir/slot.1" 5>"$dir/fast.1"; flock 9; flock 5
  printf 'another overrun\nv1 fast 0\n' >&9
  RUN=again run ${'"${short[@]}"'}
  [[ $status == 75 && ! -e "$MEET/started.again" ]] || fail "passed twice"
  exec 7>&-
  next="$dir/wait.000000000002.$$"
  exec 7>"$next"; flock 7; printf 'new\nv1 ordinary\n' >&7
  touch -d @1234567890 "$next"
  # Die as soon as the charge reaches disk, before publication.
  cat >"$MEET/crash.cjs" <<'EOF'
const fs = require('node:fs'), seal = fs.fchmodSync;
fs.fchmodSync = (...args) => { seal(...args); process.kill(process.pid, 'SIGKILL'); };
require('node:module').syncBuiltinESMExports();
EOF
  RUN=next NODE_OPTIONS="--require=$MEET/crash.cjs" run ${'"${short[@]}"'}
  [[ $status == 137 && ! -e "$head" && $(stat -c %a:%Y "$next") == 400:1234567890 ]] || fail "wrong charge or age: $output"
  RUN=retry run ${'"${short[@]}"'}
  [[ $status == 75 && ! -e "$MEET/started.retry" ]] || fail "crash renewed the pass"`);
});

it("a legacy Bash waiter blocks the current runner even with a free second slot", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  ${doctorSetup}
  slots 2
  dir="$XDG_STATE_HOME/bercail/test-slots"
  mkdir -p "$dir"
  (
    exec 9>"$dir/slot.1"
    flock -n 9
    echo "old holder, pid $BASHPID, since 01:02:03" >&9
    touch "$MEET/held"
    await "$MEET/withdraw"
    await "$MEET/release"
  ) &
  holder=$!
  await "$MEET/held"
  (
    ticket="$dir/wait.000000000001.$BASHPID"
    exec 9>"$ticket"
    flock -n 9
    echo "old waiter, pid $BASHPID, waiting since 01:02:04" >&9
    touch "$MEET/queued"
    await "$MEET/withdraw"
    rm "$ticket"
  ) &
  waiter=$!
  await "$MEET/queued"

  ${lane}
  (cd "$tree" && RUN=current exec ${'"${short[@]}"'}) >"$MEET/current.out" 2>&1 &
  runner=$!
  await_waiter current
  first="old waiter, pid $waiter, waiting since 01:02:04"
  grep -Fxq "  $first" "$MEET/current.out" || fail "$(cat "$MEET/current.out")"
  flock -n "$dir/slot.2" true || fail "the runner passed the legacy waiter"
  [[ ! -e "$MEET/started.current" ]] || fail "the runner started out of turn"

  # Keep a descriptor to probe the same ticket even after admission unlinks it.
  mine="$dir/wait.000000000002.$runner"
  exec 8<"$mine"
  locked() {
    local rc=0
    flock -n -s -E 75 "$@" || rc=$?
    [[ $rc == 75 ]] || fail "expected lock on $*; flock exited $rc"
  }
  locked 8
  grep -qx 'v1 short' "$mine" || fail "not a short waiter"
  IFS= read -r ahead <"$mine"
  [[ "$ahead" =~ ^"tests/run.sh in $tree, pid $runner, waiting since "[0-9:]{8}$ ]] || fail "$ahead"
  old="old holder, pid $holder, since 01:02:03"
  run doctor
  [[ "$output" == *"  held  $old"*"  waiting  $first"*"  waiting  $ahead"* ]] || fail "$output"

  RUN=dead ${'"${short[@]}"'} >"$MEET/dead.out" 2>&1 & dead=$!
  await_waiter dead
  kill -9 "$dead"; wait "$dead" || [[ $? == 137 ]]
  later="$dir/wait.000000000004.$$"
  exec 7>"$later"; flock 7; echo legacy >&7
  touch "$MEET/withdraw"
  wait "$waiter"
  await "$MEET/started.current"
  [[ ! -e "$mine" ]] || fail "still in line after admission"
  locked 8
  locked "$dir/slot.1" true
  locked "$dir/slot.2" true
  read -r line <"$dir/slot.2"
  [[ "$line" =~ ,\ pid\ ([0-9]+),\ since\ [0-9:]+$ && ${"${BASH_REMATCH[1]}"} == "$runner" ]] || fail "$line"
  exec 7>&-
  run doctor
  [[ $output == *"  held  $line"* && $output != *'v1 '* ]] || fail "$output"
  BERCAIL_TEST_SLOT_WAIT=0 run "$tree/bin/bercail" heavy -- true
  ! compgen -G "$dir/wait.*" >/dev/null || fail "dead or timed-out waiter left behind"
  [[ $status == 75 && "$output" == *"all 2 "*"  $old"*"  $line"* ]] || fail "status $status: $output"

  touch "$MEET/release"
  wait "$holder"
  wait "$runner" || fail "$(cat "$MEET/current.out")"
  flock -n 8 || fail "runner left its ticket locked"
  flock -n "$dir/slot.2" true || fail "runner left its slot locked"`);
});

it("doctor lists who holds a slot and who waits for one", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  ${doctorSetup}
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
  grep -qE "^  held  tests/run.sh in $tree, pid $pid_a, since [0-9:]{8}$" <<<"$output" || fail "$output"
  grep -qE "^  waiting  tests/run.sh in $tree, pid $pid_b, waiting since [0-9:]{8}$" <<<"$output" || fail "$output"
  printf '[tests]\nslots = none\n' >"$HOME/.config/bercail/config.toml"
  run doctor
  [[ "$output" == *"invalid  [tests] slots = none (a whole number above 0)"* ]] || fail "$output"`);
});
