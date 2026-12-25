// lib/scratch.sh: each agent run's own TMPDIR, removed when the run ends, and
// never anything bercail did not make. A temp HOME; the runs are real bash.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { DOCTOR, shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

// A sweep reads every process in /proc: one test's holder would keep or stop
// what another test's sweep does, so this file's tests run one at a time.
// Vitest runs a file's cases one at a time, as BATS_NO_PARALLELIZE_WITHIN_FILE does.

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  // doctor() puts this bin before /usr/bin:/bin and counts on no Pi there, but a
  // host may have pi and claude. As deps.test.ts does, shadow those the host has.
  for (const tool of ["curl", "mise", "gh", "wget", "op", "pi", "claude"]) {
    if (["/usr/bin", "/bin"].some((path) => existsSync(join(path, tool))))
      writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"$BATS_TEST_TMPDIR/blocked"\nexit 127\n`, {
        mode: 0o755,
      });
  }
  // Beside the case's folder, where skip leaves its reason.
  const skipped = join(dir, "../skipped");
  const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;
  const script = `{
    setup() {
      ROOT_DIR="$BERCAIL_SCRATCH_ROOT"
    }
    setup

    fail() {
      printf 'FAIL: %s\\n' "$*" >&2
      return 1
    }

    # Bats' skip: the case ends, and reports skipped with this reason.
    skip() {
      printf '%s' "\${1:-}" >${quote(skipped)}
      exit 0
    }

    scratch() { "$ROOT/bin/bercail" scratch "$@"; }

    # Processes a test started to hold something, and a file another uid owns:
    # both go even when the test fails.
    teardown() {
      local pid
      if [[ -f "$BATS_TEST_TMPDIR/holders" ]]; then
        while read -r pid; do kill "$pid" 2>/dev/null || true; done <"$BATS_TEST_TMPDIR/holders"
      fi
      [[ ! -e "$BATS_TEST_TMPDIR/foreign" ]] || in_userns rm -rf "$(cat "$BATS_TEST_TMPDIR/foreign")"
    }

    # CMD as root of a user namespace that maps this uid to 0 and a range of
    # subordinate ids from 1, with a mount namespace of its own.
    in_userns() {
      unshare --user --map-root-user --map-users=auto --map-groups=auto --mount "$@"
    }

    # Skips a test this machine cannot set up: no user namespaces, or no
    # subordinate ids. Such a test only asks the sweep to keep something.
    need_userns() {
      in_userns true 2>/dev/null || skip "no user namespace with subordinate ids here"
    }

    # A pid that has ended: the sleep is the process, gone once waited for.
    dead_pid() {
      sleep 0 &
      DEAD=$!
      wait "$DEAD"
    }

    # Folders as bercail makes them: each with its lease beside it.
    made() (
      local dir
      umask 0077
      for dir in "$@"; do
        mkdir -p "$dir"
        : >"\${dir%/*}/.\${dir##*/}"
      done
    )

    # Waits until PID has ended, a zombie included; fails after 10s.
    until_gone() {
      local _
      for _ in $(seq 1 100); do
        [[ "$(ps -o stat= -p "$1" 2>/dev/null)" == Z* || -z "$(ps -o pid= -p "$1" 2>/dev/null)" ]] && return 0
        sleep 0.1
      done
      fail "pid $1 is still running"
    }

    # bercail doctor on the test HOME. Only system tools on PATH, so no hc or Pi
    # is reached; doctor exits 1 there, for the parts a temp HOME lacks.
    doctor() {
      PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin" ${DOCTOR} 2>&1 || true
    }

    # --- the temp dir: BERCAIL_TMP_ROOT, isolate's stand-in for /tmp ---

    # Entries in the temp dir, each with everything in it last changed DAYS ago.
    aged() {
      local days="$1" path
      shift
      for path in "$@"; do
        find "$path" -depth -exec touch -h -d "$days days ago" {} +
      done
    }

    # A unix socket at $1: node binds it and exits. Bound from its folder: a
    # socket path is at most 107 bytes.
    socket_at() {
      (cd "$(dirname "$1")" && node -e 'require("node:net").createServer().listen(process.argv[1], () => process.exit(0))' "./$(basename "$1")")
    }
  }`;
  const shell = await source(script);
  const diagnostics = () => readFileSync(join(dir, "diagnostics"), "utf8");
  // Set once the case's shell has ended: a bare line failed under errexit, or skip ran.
  let ended = false;
  // Bats' teardown, whatever the case's end, in the case's shell. Once that has
  // ended, as Bats' exit trap would, in a new one with the same definitions.
  // need() removes the folder when it skips, before anything is started.
  onTestFinished(async () => {
    if (!existsSync(dir)) return;
    if (!ended) {
      await shell.direct("teardown");
      return;
    }
    const fd = openSync(join(dir, "diagnostics"), "a");
    try {
      const { status } = spawnSync("bash", ["-c", `set -e\n${script}\nteardown`], {
        cwd: ROOT,
        env,
        stdio: ["ignore", fd, fd],
      });
      if (status !== 0) throw new Error(`teardown exited ${status}\n${diagnostics()}`);
    } finally {
      closeSync(fd);
    }
  });
  async function guard<T>(call: () => Promise<T>) {
    try {
      return await call();
    } catch (error) {
      ended = true;
      if (existsSync(skipped)) ctx.skip(readFileSync(skipped, "utf8"));
      throw new Error(`${String(error)}\n${diagnostics()}`);
    }
  }
  // A bare line, in the case shell under its errexit, as Bats ran it.
  const direct = (body: string, ...args: string[]) => guard(() => shell.direct(body, ...args));
  async function check(body: string) {
    expect(await guard(() => shell.predicate(body)), diagnostics()).toBe(true);
  }
  // Bats' run: its status and output, in the case's shell.
  async function run(body: string) {
    const { status, output } = await guard(() => shell.run(body));
    await direct("status=$1 output=$2", String(status), output);
  }
  // Every run's end and sweep runs Node. need: skips here, or fails under CI, without
  // it. Then a wrapper that runs it, in place of the stub and on every case's PATH.
  need(ctx, "node");
  for (const on of [bin, join(dir, "../bin")])
    writeFileSync(join(on, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`, {
      mode: 0o755,
    });
  return { direct, check, run, localOut: shell.localOut };
}

// A Unix socket path is at most 107 bytes. A launcher nests its own temp
// folders in TMPDIR, and Chromium puts org.chromium.Chromium.XXXXXX/SingletonSocket
// (45) there: the TMPDIR an agent gets must leave room for both.
it("an agent's TMPDIR leaves 60 bytes of a socket path, on disk, however long HOME is", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmpdir
    HOME="$BATS_TEST_TMPDIR/$(printf 'h%.0s' {1..80})"
    export HOME XDG_CACHE_HOME="$HOME/.cache"
    unset BERCAIL_SCRATCH_ROOT
    source "$ROOT/lib/scratch.sh"
    # pid_max is at most 2^22, 7 digits.
    tmpdir="$(scratch_root)/4194304"`);
  await check(
    '((${#tmpdir} <= 107 - 60)) || fail "TMPDIR is ${#tmpdir} bytes, leaving $((107 - ${#tmpdir})): $tmpdir"',
  );
  await check(
    '[[ "$tmpdir" != /tmp/* && "$tmpdir" != /run/* && "$tmpdir" != /dev/shm/* ]] || fail "TMPDIR is in RAM: $tmpdir"',
  );
});

it("a copy made in scratch run goes under the scratch root, not the temp dir, and is gone when the command exits", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare rc=0 seen copy
    scratch run -- bash -c '
      printf "%s" "$TMPDIR" >"$0/seen"
      copy="$(mktemp -d)" && printf "%s" "$copy" >"$0/copy"
      cp -r "$1/lib" "$copy/" && chmod -R a-w "$copy/lib"
      exit 3' "$BATS_TEST_TMPDIR" "$ROOT" || rc=$?`);
  await check(String.raw`[[ "$rc" -eq 3 ]] || fail "the command's status is the run's: got $rc"`);
  await direct('seen="$(cat "$BATS_TEST_TMPDIR/seen")" copy="$(cat "$BATS_TEST_TMPDIR/copy")"');
  await check('[[ "$seen" =~ ^"$ROOT_DIR"/[0-9]+$ ]] || fail "TMPDIR is <root>/<pid>: $seen"');
  await check(String.raw`[[ "$copy" == "$seen"/* ]] || fail "mktemp -d made the copy outside the run's folder: $copy"`);
  await check('[[ -z "$(ls -A "$TMPDIR")" ]] || fail "the run wrote to the temp dir it was given: $(ls -A "$TMPDIR")"');
  await check('[[ ! -e "$seen" ]] || fail "the folder outlived its run: $(ls -lR "$seen")"');
  await check('[[ ! -e "${seen%/*}/.${seen##*/}" ]] || fail "its lease outlived the run"');
});

it("scratch run keeps the incoming TMPDIR and warns when its lease cannot be locked", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/flock"
    chmod +x "$BATS_TEST_TMPDIR/bin/flock"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch run -- bash -c 'printf "%s" "$TMPDIR" >"$0/seen"' "$BATS_TEST_TMPDIR" 2>"$BATS_TEST_TMPDIR/err"`);
  await check('[[ "$(cat "$BATS_TEST_TMPDIR/seen")" == "$TMPDIR" ]] || fail "it published an unlocked scratch TMPDIR"');
  await check(
    String.raw`grep -qF "no safely locked scratch folder" "$BATS_TEST_TMPDIR/err" || fail "no warning: $(cat "$BATS_TEST_TMPDIR/err")"`,
  );
});

it("a sweep without flock keeps a child that still holds the lease", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`scratch run -- bash -c '
      printf "%s" "$TMPDIR" >"$0/seen"
      : >"$TMPDIR/payload"
      env -u TMPDIR sleep 300 >/dev/null 2>&1 &
      printf "%s" "$!" >"$0/holders"' "$BATS_TEST_TMPDIR"
    seen="$(cat "$BATS_TEST_TMPDIR/seen")"
    source "$ROOT/lib/common.sh"
    source "$ROOT/lib/scratch.sh"
    source "$ROOT/tests/tool_path.sh"
    tool_path "$BATS_TEST_TMPDIR/no-flock" dirname find node ps rm
    if flock -n -x "$ROOT_DIR/.$(basename "$seen")" -c :; then fail "the child does not hold its lease"; fi
    [[ -f "$seen/payload" ]] || fail "the child has no payload to protect"
    PATH="$BATS_TEST_TMPDIR/no-flock" _scratch_each_ended _scratch_drop`);
  await check(String.raw`kill -0 "$(cat "$BATS_TEST_TMPDIR/holders")" \
    && [[ -f "$seen/payload" && -f "$ROOT_DIR/.$(basename "$seen")" ]] \
    || fail "the unlocked sweep took the locked child's folder or lease, or the child ended"`);
  await direct(String.raw`kill "$(cat "$BATS_TEST_TMPDIR/holders")"
    until_gone "$(cat "$BATS_TEST_TMPDIR/holders")"
    scratch sweep >/dev/null`);
  await check('[[ ! -e "$seen" ]] || fail "the folder stayed after the child ended"');
});

it("a signal ends scratch run only after the command, then removes the folder", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare rc=0 seen
    scratch run -- bash -c '
      printf "%s" "$TMPDIR" >"$0/seen"
      kill -TERM "$PPID"
      sleep 0.2
      [[ -d "$TMPDIR" ]] && touch "$0/still-there"' "$BATS_TEST_TMPDIR" || rc=$?`);
  await check('[[ "$rc" -eq 143 ]] || fail "TERM ends the run as TERM: got $rc"');
  await check('[[ -e "$BATS_TEST_TMPDIR/still-there" ]] || fail "the folder went before the command ended"');
  await direct('seen="$(cat "$BATS_TEST_TMPDIR/seen")"');
  await check('[[ "$seen" == "$ROOT_DIR"/* && ! -e "$seen" ]] || fail "the folder outlived a signalled run: $seen"');
});

it("a second signal to the run's group during its end does not keep the folder", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  // This node takes back the signals' default action, as Node does, then is there
  // when the group gets its second one.
  await direct(String.raw`declare rc=0
    cat >"$BATS_TEST_TMPDIR/bin/node" <<NODE
#!/bin/bash
exec env --default-signal=HUP,INT,TERM bash -c 'echo "\$1" >"$BATS_TEST_TMPDIR/group"; [[ ! -d "$ROOT_DIR/\$1" ]] || kill -TERM -- "-\$1"; exec "${process.execPath}" "\$${"{@:2}"}"' _ "\$${"{!#}"}" "\$@"
NODE
    chmod +x "$BATS_TEST_TMPDIR/bin/node"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" setsid -w "$ROOT/bin/bercail" scratch run -- bash -c 'kill -HUP "$PPID"' || rc=$?`);
  await check('[[ "$rc" -eq 129 ]] || fail "the first signal gives the status: got $rc"');
  await check('[[ -s "$BATS_TEST_TMPDIR/group" ]] || fail "no second signal was sent"');
  await check('[[ -z "$(ls -A "$ROOT_DIR")" ]] || fail "the second signal kept: $(ls -A "$ROOT_DIR")"');
});

it("sweep removes the folders whose run has ended, and nothing else", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare outside="$BATS_TEST_TMPDIR/outside" gone link unleased
    dead_pid; gone=$DEAD
    dead_pid; link=$DEAD
    dead_pid; unleased=$DEAD
    made "$ROOT_DIR/$gone/copy" "$ROOT_DIR/$$"
    : >"$ROOT_DIR/.$gone"
    mkdir -p "$ROOT_DIR/notes" "$ROOT_DIR/$unleased" "$outside/keep" "$TMPDIR/5wm832-judge.$gone"
    chmod a-w "$ROOT_DIR/$gone/copy"
    ln -s "$outside" "$ROOT_DIR/$link"
    : >"$ROOT_DIR/.$link"
    scratch sweep >"$BATS_TEST_TMPDIR/out"`);
  await check(
    String.raw`[[ ! -e "$ROOT_DIR/$gone" && ! -e "$ROOT_DIR/.$gone" ]] || fail "a dead run's folder or its lease stayed"`,
  );
  await check(
    'grep -qxF "→ removed $ROOT_DIR/$gone" "$BATS_TEST_TMPDIR/out" || fail "sweep says what it removed: $(cat "$BATS_TEST_TMPDIR/out")"',
  );
  await check(String.raw`[[ -d "$ROOT_DIR/$$" ]] || fail "a live run's folder went"`);
  await check('[[ -d "$ROOT_DIR/notes" ]] || fail "a folder not named for a pid went"');
  await check('[[ -d "$ROOT_DIR/$unleased" ]] || fail "a folder with no lease went: bercail did not make it"');
  await check('[[ -d "$outside/keep" && -L "$ROOT_DIR/$link" ]] || fail "a link, or what it points at, went"');
  await check('[[ -d "$TMPDIR/5wm832-judge.$gone" ]] || fail "a folder outside the scratch root went"');
});

it("a folder stays while its command lives on after the wrapper was killed alone, a newline in its path too", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare wrapper child
    export BERCAIL_SCRATCH_ROOT="$BATS_TEST_TMPDIR/c"$'\n'"d/scratch"
    ROOT_DIR="$BERCAIL_SCRATCH_ROOT"
    "$ROOT/bin/bercail" scratch run -- bash -c 'printf "%s" "$$" >"$0/child"; exec sleep 30' "$BATS_TEST_TMPDIR" &
    wrapper=$!
    for _ in $(seq 1 100); do [[ -s "$BATS_TEST_TMPDIR/child" ]] && break; sleep 0.1; done`);
  await check('child="$(cat "$BATS_TEST_TMPDIR/child")" || fail "the command never started"');
  await direct(String.raw`kill -KILL "$wrapper"
    wait "$wrapper" 2>/dev/null || true
    scratch sweep >/dev/null`);
  await check(
    '[[ -d "$ROOT_DIR/$wrapper" ]] || { kill "$child"; fail "a sweep took the folder of a command still running"; }',
  );
  await direct(String.raw`kill "$child"
    until_gone "$child"
    scratch sweep >/dev/null`);
  await check('[[ ! -e "$ROOT_DIR/$wrapper" ]] || fail "the folder stayed once its command ended"');
});

it("a folder a detached command still holds outlives its run, and a sweep takes it once that ends", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare seen child
    scratch run -- bash -c 'printf "%s" "$TMPDIR" >"$0/seen"; sleep 30 >/dev/null 2>&1 & printf "%s" "$!" >"$0/child"' "$BATS_TEST_TMPDIR"
    seen="$(cat "$BATS_TEST_TMPDIR/seen")" child="$(cat "$BATS_TEST_TMPDIR/child")"`);
  await check('[[ -d "$seen" ]] || { kill "$child"; fail "the run took a folder a live command holds"; }');
  await direct(String.raw`kill "$child"
    until_gone "$child"
    scratch sweep >/dev/null`);
  await check('[[ ! -e "$seen" ]] || fail "the folder stayed once nothing held it"');
});

it("scratch ended names the runs that ended and no process holds, one a line, and only looks", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`dead_pid; declare gone=$DEAD
    dead_pid; declare held=$DEAD
    dead_pid; declare link=$DEAD
    made "$ROOT_DIR/$gone" "$ROOT_DIR/$held" "$ROOT_DIR/$$"
    ln -s ".$gone" "$ROOT_DIR/.$link"
    TMPDIR="$ROOT_DIR/$held" sleep 300 >/dev/null 2>&1 &
    echo "$!" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(cat "/proc/$!/comm")" != sleep ]] || break; sleep 0.05; done`);
  await run('node "$ROOT/src/main.ts" scratch ended "$ROOT_DIR" 1');
  await check('[[ "$status" -eq 0 && "$output" == "$gone" ]] || fail "all leases: $status $output, not $gone"');
  await run('node "$ROOT/src/main.ts" scratch ended "$ROOT_DIR" 1 "$held"');
  await check('[[ "$status" -eq 0 && -z "$output" ]] || fail "a held one: $status $output"');
  await run('node "$ROOT/src/main.ts" scratch ended "$ROOT_DIR" "$$" "$$"');
  await check('[[ "$status" -eq 0 && "$output" == "$$" ]] || fail "the caller\'s own: $status $output"');
  await check('[[ -d "$ROOT_DIR/$gone" && -f "$ROOT_DIR/.$gone" ]] || fail "the check removed something"');
});

it("a sweep started with an ended run's TMPDIR removes that folder: it is no holder itself", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`dead_pid
    made "$ROOT_DIR/$DEAD"
    TMPDIR="$ROOT_DIR/$DEAD" scratch sweep >/dev/null`);
  await check('[[ ! -e "$ROOT_DIR/$DEAD" ]] || fail "the sweep counted itself as a holder"');
});

it("a sweep looks again under the lease lock: a process that took the folder since the first look keeps it", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  // This node lets the first look, which names no pid, finish before a holder starts.
  await direct(String.raw`dead_pid
    made "$ROOT_DIR/$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/node" <<NODE
#!/bin/bash
[[ "\${!#}" != "$DEAD" ]] || exec "${process.execPath}" "\$@"
"${process.execPath}" "\$@"
TMPDIR="$ROOT_DIR/$DEAD" sleep 300 >/dev/null 2>&1 &
echo "\$!" >"$BATS_TEST_TMPDIR/holders"
until [[ "\$(cat "/proc/\$!/comm")" == sleep ]]; do sleep 0.05; done
NODE
    chmod +x "$BATS_TEST_TMPDIR/bin/node"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check('[[ -s "$BATS_TEST_TMPDIR/holders" ]] || fail "no holder started: the first look never ran"');
  await check('[[ -d "$ROOT_DIR/$DEAD" ]] || fail "the sweep removed a folder on its first look"');
});

it("a sweep that cannot run ps keeps every folder, says so, and exits 1", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`dead_pid
    declare rc=0
    made "$ROOT_DIR/$DEAD"
    source "$ROOT/lib/common.sh"
    source "$ROOT/lib/scratch.sh"
    source "$ROOT/tests/tool_path.sh"
    tool_path "$BATS_TEST_TMPDIR/no-ps" dirname find flock node rm
    PATH="$BATS_TEST_TMPDIR/no-ps" _scratch_each_ended _scratch_drop 2>"$BATS_TEST_TMPDIR/err" || rc=$?`);
  await check('[[ "$rc" -eq 1 && -d "$ROOT_DIR/$DEAD" ]] || fail "status $rc, left: $(ls -A "$ROOT_DIR")"');
  await check('grep -q "ps did not run" "$BATS_TEST_TMPDIR/err" || fail "why: $(cat "$BATS_TEST_TMPDIR/err")"');
});

it("without the compiled bercail a run keeps its command's status and its folder, and a sweep says why, sweeps the temp dir and exits 1", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`declare bare="$BATS_TEST_TMPDIR/bare" root="$ROOT_DIR"
    mkdir "$bare" "$BERCAIL_TMP_ROOT/old"
    cp -r "$ROOT/bin" "$ROOT/lib" "$bare/"
    rm -rf "$bare/lib/libexec"
    aged 3 "$BERCAIL_TMP_ROOT/old"`);
  await run(
    `"$bare/bin/bercail" scratch run -- bash -c 'printf "%s" "$TMPDIR" >"$0/seen"; exit 3' "$BATS_TEST_TMPDIR"`,
  );
  await direct('seen="$(cat "$BATS_TEST_TMPDIR/seen")"');
  await check('[[ "$status" -eq 3 && "$seen" == "$root"/* ]] || fail "the run: $status $seen"');
  await check('[[ -d "$seen" && -f "$root/.${seen##*/}" ]] || fail "an unchecked folder or its lease went"');
  await run('"$bare/bin/bercail" scratch sweep');
  await check(
    '[[ "$status" -eq 1 && "$output" == *"needs the compiled bercail"* ]] || fail "it hid why: $status $output"',
  );
  await check('[[ -d "$seen" && ! -e "$BERCAIL_TMP_ROOT/old" ]] || fail "it swept the wrong one: $output"');
  await direct("scratch sweep >/dev/null");
  await check('[[ ! -e "$seen" ]] || fail "a sweep with the compiled bercail left the folder"');
});

it("a run and a sweep keep every folder under a root whose path is not UTF-8", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`dead_pid
    export BERCAIL_SCRATCH_ROOT="$BATS_TEST_TMPDIR/"$'\xff'
    made "$BERCAIL_SCRATCH_ROOT/$DEAD"
    chmod 700 "$BERCAIL_SCRATCH_ROOT"`);
  await run("scratch run -- true");
  await check('[[ "$status" -eq 0 && "$output" == *"not UTF-8"* ]] || fail "the run: $status $output"');
  await run("scratch sweep");
  await check('[[ "$status" -eq 1 && "$output" == *"not UTF-8"* ]] || fail "the sweep: $status $output"');
  await check('[[ -d "$BERCAIL_SCRATCH_ROOT/$DEAD" ]] || fail "it removed a folder it could not name"');
});

for (const [kind, bytes] of Object.entries({ empty: 0, short: 5, hidden: 0 })) {
  it(`run exit and sweep keep a detached holder's folder on a persistent ${kind} proc read`, async (ctx) => {
    const { check, direct } = await fixture(ctx);
    await direct(String.raw`need_userns
      cd "$BATS_TEST_TMPDIR"
      hold() {
        local path fd
        echo "$TMPDIR" >seen
        echo work >"$TMPDIR/payload"
        if [[ "$2" == hidden ]]; then
          sleep 300 >/dev/null 2>&1 &
        else
          # Exercise the environment fallback: this child closes its inherited
          # lease descriptor before exec, as a non-cooperating holder can.
          bash -c '
            for path in /proc/$$/fd/*; do
              fd="$(basename "$path")"
              [[ "$(readlink "$path")" != "$1" ]] || exec {fd}<&-
            done
            exec sleep 300
          ' _ "$BERCAIL_SCRATCH_ROOT/.$(basename "$TMPDIR")" >/dev/null 2>&1 &
        fi
        pid=$!
        echo "$pid" >holders
        for _ in $(seq 1 100); do [[ "$(cat /proc/$pid/comm)" != sleep ]] || break; sleep 0.05; done
        envfile="/proc/$pid/environ"
        grep -zFxq "TMPDIR=$TMPDIR" "$envfile"
        # All reads, even retries, end before the holder's TMPDIR can be seen.
        head -c "$1" "$envfile" >prefix
        mount --bind prefix "$envfile"
        if [[ "$2" == hidden ]]; then
          # The same exec can also hide stat's environment bounds and stack.
          awk '{$26 = 1; $28 = 0; $50 = 0; $51 = 0; print}' "/proc/$pid/stat" >stat
          mount --bind stat "/proc/$pid/stat"
        fi
      }
      export -f hold scratch fail`);
    await check(String.raw`in_userns bash -ec '
      scratch run -- bash -ec "hold $1 $2"
      seen=$(cat seen)
      lease="$BERCAIL_SCRATCH_ROOT/.$(basename "$seen")"
      if [[ "$2" == hidden ]]; then
        if flock -n -x "$lease" -c :; then fail "the hidden-proc holder has no lease lock"; fi
      else
        flock -n -x "$lease" -c : || fail "the fallback holder still has its lease lock"
      fi
      for step in release sweep; do
        [[ "$step" != sweep ]] || scratch sweep
        kill -0 "$(cat holders)"
        [[ -f "$lease" && "$(cat "$seen/payload")" == work ]] || fail "$step took the live folder or its lease"
      done' _ ${bytes} ${kind}`);
    await direct(String.raw`pid=$(cat holders)
      seen=$(cat seen)
      kill "$pid"
      until_gone "$pid"
      scratch sweep >/dev/null`);
    await check('[[ ! -e "$seen" && ! -e "$ROOT_DIR/.$(basename "$seen")" ]] || fail "the folder or lease stayed"');
  });
}

it("a run that swaps the root for a link does not make its end remove what the link points at", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`declare outside="$BATS_TEST_TMPDIR/outside"
    mkdir -p "$outside"
    scratch run -- bash -c '
      root="\${TMPDIR%/*}" name="\${TMPDIR##*/}"
      mkdir "$0/$name" && : >"$0/$name/keep" && : >"$0/.$name"
      mv "$root" "$root.real" && ln -s "$0" "$root"' "$outside"`);
  await check(
    String.raw`[[ -e "$outside/$(ls "$outside")/keep" ]] || fail "the run's end removed a folder behind the link"`,
  );
  await check(
    String.raw`compgen -G "$outside/.[0-9]*" >/dev/null || fail "the run's end removed a lease behind the link"`,
  );
});

it("scratch dir can add a run to a private root under umask 0002", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`umask 0002
    made "$ROOT_DIR/$$"`);
  await check('[[ "$(umask)" == 0002 ]] || fail "the fixture changed the test shell umask"');
  await check('scratch dir "$PPID" >/dev/null && [[ -d "$ROOT_DIR/$PPID" ]] || fail "it refused the private root"');
  await check('[[ "$(stat -c %a "$ROOT_DIR")" == 700 ]] || fail "the scratch root is not private"');
});

it("scratch dir reuses a folder already there, and keeps what is in it", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`mkdir -m 0700 "$ROOT_DIR" "$ROOT_DIR/$$"
    : >"$ROOT_DIR/$$/work"`);
  await check('[[ "$(scratch dir "$$")" == "$ROOT_DIR/$$" ]] || fail "it prints the folder"');
  await check('[[ -e "$ROOT_DIR/$$/work" ]] || fail "it emptied a folder that may be in use"');
});

it("a sweep never reaches outside the root: not a hard link's file, not a path cut at a newline", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare root="$BATS_TEST_TMPDIR/c"$'\n'"d/scratch" outside="$BATS_TEST_TMPDIR/outside"
    dead_pid
    made "$root/$DEAD"
    mkdir -p "$root/$DEAD/ro" "$BATS_TEST_TMPDIR/c" "$outside"
    : >"$outside/file"
    chmod 0444 "$outside/file"
    ln "$outside/file" "$root/$DEAD/ro/file"
    chmod a-w "$root/$DEAD/ro"
    BERCAIL_SCRATCH_ROOT="$root" scratch sweep >/dev/null`);
  await check(String.raw`[[ ! -e "$root/$DEAD" ]] || fail "the dead run's folder stayed"`);
  await check('[[ -d "$BATS_TEST_TMPDIR/c" ]] || fail "a path cut at the newline was removed"');
  await check(
    '[[ "$(stat -c %a "$outside/file")" == 444 ]] || fail "the hard-linked file outside changed mode: $(stat -c %a "$outside/file")"',
  );
});

it("doctor names each leftover scratch folder with its size, and no live one", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare size
    out="$(doctor)"`);
  await check('[[ "$out" == *"  ok  no leftover scratch in $ROOT_DIR"* ]] || fail "none left: $out"');
  await direct(String.raw`dead_pid
    made "$ROOT_DIR/$DEAD" "$ROOT_DIR/$$"
    head -c 2097152 /dev/urandom >"$ROOT_DIR/$DEAD/copy"
    read -r size _ < <(du -sh "$ROOT_DIR/$DEAD")
    out="$(doctor)"`);
  await check(
    '[[ "$out" == *"  leftover  $ROOT_DIR/$DEAD ($size; bercail scratch sweep removes it)"* ]] || fail "names it with its size: $out"',
  );
  await check('[[ "$out" != *"$ROOT_DIR/$$"* && "$out" != *"ok  no leftover"* ]] || fail "only the leftover: $out"');
});

it("a scratch root others can write to is not used, swept, or called ok", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`dead_pid
    made "$ROOT_DIR/$DEAD"
    chmod 0777 "$ROOT_DIR"
    scratch run -- true 2>"$BATS_TEST_TMPDIR/err"`);
  await check(
    'grep -q "no scratch folder under $ROOT_DIR" "$BATS_TEST_TMPDIR/err" || fail "it says why: $(cat "$BATS_TEST_TMPDIR/err")"',
  );
  await direct("scratch sweep >/dev/null");
  await check('[[ -d "$ROOT_DIR/$DEAD" ]] || fail "a sweep ran in a root others can write to"');
  await check('[[ "$(doctor)" == *"  invalid  $ROOT_DIR is a link or not yours alone"* ]] || fail "doctor: $(doctor)"');
});

it("a scratch root that is a link is not used, swept, or called ok", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`declare elsewhere="$BATS_TEST_TMPDIR/elsewhere" seen
    dead_pid
    made "$elsewhere/$DEAD"
    mkdir -p "\${ROOT_DIR%/*}"
    ln -s "$elsewhere" "$ROOT_DIR"
    scratch run -- bash -c 'printf "%s" "$TMPDIR" >"$0/seen"' "$BATS_TEST_TMPDIR" 2>"$BATS_TEST_TMPDIR/err"
    seen="$(cat "$BATS_TEST_TMPDIR/seen")"`);
  await check('[[ "$seen" == "$TMPDIR" ]] || fail "the command runs on the TMPDIR it was given: $seen"');
  await check(
    'grep -q "no scratch folder under $ROOT_DIR" "$BATS_TEST_TMPDIR/err" || fail "it says why: $(cat "$BATS_TEST_TMPDIR/err")"',
  );
  await direct("scratch sweep >/dev/null");
  await check('[[ -d "$elsewhere/$DEAD" ]] || fail "a sweep went through the link"');
  await check('[[ "$(doctor)" == *"  invalid  $ROOT_DIR is a link or not yours alone"* ]] || fail "doctor: $(doctor)"');
});

it("a sweep removes your own temp dir entries nothing changed in 2 days, read-only folders too, and records it", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" record="$XDG_STATE_HOME/bercail/tmp-sweep.json"
    mkdir -p "$tmp/desk-secret-x/bin/op" "$tmp/.pnpm-store/v3" "$tmp/bats-run-old/test" "$tmp/fresh" "$tmp/stirred/deep"
    : >"$tmp/desk-secret-x/bin/op/op" && : >"$tmp/prstate-final.json" && : >"$tmp/stirred/deep/old"
    head -c 2048 /dev/urandom >"$tmp/.pnpm-store/v3/blob"
    chmod a-w "$tmp/desk-secret-x/bin/op" "$tmp/desk-secret-x/bin"
    aged 3 "$tmp/desk-secret-x" "$tmp/.pnpm-store" "$tmp/bats-run-old" "$tmp/prstate-final.json" "$tmp/stirred"
    aged 1 "$tmp/stirred/deep"
    out="$(scratch sweep)"
    for gone in desk-secret-x .pnpm-store bats-run-old prstate-final.json; do
      [[ ! -e "$tmp/$gone" ]] || fail "$gone is past the cut-off and stayed: $out"
      [[ "$out" == *"removed $tmp/$gone"* ]] || fail "the sweep does not name $gone: $out"
    done`);
  await check(
    '[[ -d "$tmp/fresh" && -f "$tmp/stirred/deep/old" ]] || fail "an entry changed within 2 days went: $(ls -A "$tmp")"',
  );
  await check(String.raw`jq -e --arg root "$tmp" '.root == $root and .days == 2 and .removed == 4 and (.at | fromdate) > 0' "$record" >/dev/null \
      || fail "the record: $(cat "$record")"`);
});

it("a sweep keeps sockets, session folders, and what a live process holds, however old", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`declare tmp="$BERCAIL_TMP_ROOT" kept pid _ held=()
    declare -a names=(dbus-abc systemd-private-x .X11-unix .X0-lock tmux-1000 ssh-agent1 hsperfdata_me
      serve open cwd tmp-of dot-tmp-of linked)
    mkdir -p "$tmp/dbus-abc" "$tmp/systemd-private-x" "$tmp/.X11-unix" "$tmp/tmux-1000" "$tmp/ssh-agent1" \\
      "$tmp/hsperfdata_me" "$tmp/serve" "$tmp/open" "$tmp/cwd" "$tmp/tmp-of" "$tmp/dot-tmp-of" "$tmp/linked"
    : >"$tmp/.X0-lock" && : >"$tmp/open/log" && : >"$tmp/loose" && : >"$tmp/linked/data"
    # Open through a hard link outside: only its device and inode tie it to the entry.
    ln "$tmp/linked/data" "$BATS_TEST_TMPDIR/data-link"
    socket_at "$tmp/serve/sock"
    socket_at "$tmp/bare.sock"
    (cd "$tmp/cwd" && exec sleep 300) &
    held+=($!)
    sleep 300 3<"$tmp/open/log" &
    held+=($!)
    TMPDIR="$tmp/tmp-of" sleep 300 &
    held+=($!)
    TMPDIR="$tmp/./dot-tmp-of" sleep 300 &
    held+=($!)
    sleep 300 3<"$BATS_TEST_TMPDIR/data-link" &
    held+=($!)
    printf '%s\\n' "\${held[@]}" >"$BATS_TEST_TMPDIR/holders"
    for kept in "\${names[@]}" bare.sock loose; do aged 3 "$tmp/$kept"; done
    # Each holds once it is sleep: its folder, open file and environment are set by then.
    for pid in "\${held[@]}"; do
      for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done
      [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == sleep ]] || fail "holder $pid never started"
    done
    scratch sweep >"$BATS_TEST_TMPDIR/out"
    for kept in "\${names[@]}"; do
      [[ -e "$tmp/$kept" ]] || fail "$kept went: $(cat "$BATS_TEST_TMPDIR/out")"
    done`);
  await check('[[ -S "$tmp/bare.sock" ]] || fail "a socket went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
});

it("a sweep leaves an entry that is not yours", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT"
    : >"$tmp/theirs"
    aged 3 "$tmp/theirs"
    # Another uid's view: every entry here belongs to someone else.
    printf '#!/bin/sh\n[ "$1" = -u ] && { echo 4242; exit 0; }\nexec /usr/bin/id "$@"\n' >"$BATS_TEST_TMPDIR/bin/id"
    chmod +x "$BATS_TEST_TMPDIR/bin/id"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check(String.raw`[[ -e "$tmp/theirs" ]] || fail "another user's entry went"`);
  await direct("scratch sweep >/dev/null");
  await check('[[ ! -e "$tmp/theirs" ]] || fail "as its owner, the sweep keeps it too"');
});

it("--days moves the cut-off, and --dry-run lists what would go and removes and records nothing", async (ctx) => {
  const { check, direct, localOut, run } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT"
    mkdir -p "$tmp/three" "$tmp/one"
    head -c 4096 /dev/urandom >"$tmp/three/f"
    aged 3 "$tmp/three"
    aged 1 "$tmp/one"
    out="$(scratch sweep --dry-run)"`);
  await check(
    '[[ "$out" =~ "would remove $tmp/three ("[0-9.]+K")" && "$out" != *"$tmp/one"* ]] || fail "the default is 2 days: $out"',
  );
  await check('[[ "$out" == *"would remove 1 entries from $tmp older than 2 days"* ]] || fail "no total: $out"');
  await check(
    '[[ -d "$tmp/three" && ! -e "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]] || fail "a dry run removed or recorded"',
  );
  await direct("scratch sweep --days 4 >/dev/null");
  await check('[[ -d "$tmp/three" ]] || fail "3 days old went with --days 4"');
  await direct("scratch sweep --days 1 >/dev/null");
  await check('[[ ! -e "$tmp/three" && ! -e "$tmp/one" ]] || fail "--days 1 kept: $(ls -A "$tmp")"');
  await run("scratch sweep --days 0");
  await check(
    '[[ "$status" -eq 2 && "$output" == *"--days takes a whole number of days, 1 to 3650"* ]] || fail "--days 0: $output"',
  );
  await direct(': >"$tmp/fresh"');
  await run("scratch sweep --days 1152921504606846976");
  await check('[[ "$status" -ne 0 && -e "$tmp/fresh" ]] || fail "a huge --days ran: $output"');
});

it("doctor shows the temp dir's use against its size, and the last sweep", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct('out="$(doctor)"');
  await check(
    '[[ "$out" =~ "  "(ok|high)"  "[0-9.]+[KMGT]?" used of "[0-9.]+[KMGT]?" ("[0-9]+"%)" ]] || fail "use: $out"',
  );
  await check('[[ "$out" == *"  none  no sweep yet"* ]] || fail "no sweep yet: $out"');
  await direct(String.raw`: >"$BERCAIL_TMP_ROOT/old"
    aged 3 "$BERCAIL_TMP_ROOT/old"
    scratch sweep >/dev/null
    out="$(doctor)"`);
  await check(
    '[[ "$out" =~ "  ok  last sweep "[0-9T:-]+Z": removed 1 entries older than 2 days" ]] || fail "last sweep: $out"',
  );
});

it("a sweep keeps a held folder with many files, and a program mapped through a hard link outside", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" ldso pid cwd_pid _
    ldso="$( { compgen -G '/lib64/ld-linux-*.so.*'; compgen -G '/lib/ld-linux-*.so.*'; } | head -n 1)"
    [[ -n "$ldso" ]] || skip "no dynamic loader to run a program through"
    mkdir -p "$tmp/many" "$tmp/mapped"
    # Enough names that find is still writing when grep finds the held one first.
    (cd "$tmp/many" && seq 1 20000 | xargs touch)
    # bash, which runs as prog-link; a multi-call sleep refuses another name.
    cp "$(command -v bash)" "$tmp/mapped/prog" && ln "$tmp/mapped/prog" "$BATS_TEST_TMPDIR/prog-link"
    mkfifo "$BATS_TEST_TMPDIR/hold.fifo"
    : >"$tmp/loose"
    aged 3 "$tmp/many" "$tmp/mapped" "$tmp/loose"
    (cd "$tmp/many" && exec sleep 300) &
    cwd_pid=$!
    printf '%s\n' "$cwd_pid" >"$BATS_TEST_TMPDIR/holders"
    # Run by the loader, the program is only mapped: no fd, and the loader is the exe.
    # A builtin read on the FIFO waits, so no child outlives the holder's kill.
    "$ldso" "$BATS_TEST_TMPDIR/prog-link" -c 'read -r -t 300 _ <>"$1"' _ "$BATS_TEST_TMPDIR/hold.fifo" &
    pid=$!
    printf '%s\n' "$pid" >>"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do grep -q prog-link "/proc/$pid/maps" 2>/dev/null && break; sleep 0.05; done`);
  await check('grep -q prog-link "/proc/$pid/maps" || fail "the program was never mapped"');
  await direct(String.raw`# Running it read it; old again, only the mapping can keep it.
    aged 3 "$tmp/mapped"
    for _ in $(seq 1 100); do [[ "$(readlink "/proc/$cwd_pid/cwd")" != "$tmp/many" ]] || break; sleep 0.05; done`);
  await check('[[ "$(readlink "/proc/$cwd_pid/cwd")" == "$tmp/many" ]] || fail "the folder was never held"');
  await check('scratch sweep >"$BATS_TEST_TMPDIR/out" || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"');
  await check('[[ -d "$tmp/many" ]] || fail "a held folder with many files went"');
  await check('[[ -f "$tmp/mapped/prog" ]] || fail "a program mapped through a hard link went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
  // Unlink the 20,000 files here. On a busy disk that alone can exhaust the finish hook's 10 s.
  await direct('rm -rf "$tmp/many"');
});

it("a sweep keeps an entry with a newline in its name, open or not, and one with a file read within the cut-off", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" pid
    mkdir -p "$tmp/"$'task\noutput' "$tmp/"$'idle\nname' "$tmp/read"
    : >"$tmp/"$'task\noutput/live' && : >"$tmp/"$'idle\nname/x' && : >"$tmp/read/notes" && : >"$tmp/loose"
    aged 3 "$tmp/"$'task\noutput' "$tmp/"$'idle\nname' "$tmp/read" "$tmp/loose"
    touch -a "$tmp/read/notes"
    sleep 300 3<"$tmp/"$'task\noutput/live' &
    pid=$!
    printf '%s\n' "$pid" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done`);
  await check('scratch sweep >"$BATS_TEST_TMPDIR/out" || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"');
  await check(
    String.raw`[[ -f "$tmp/"$'task\noutput/live' && -f "$tmp/"$'idle\nname/x' ]] || fail "a name with a newline went"`,
  );
  await check('[[ -f "$tmp/read/notes" ]] || fail "a file read today went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
});

it("a sweep keeps a folder with another user's file inside, one with a bind mount inside, a space in its name too, and one a mount shows elsewhere", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`need_userns
    declare tmp="$BERCAIL_TMP_ROOT" outside="$BATS_TEST_TMPDIR/outside" elsewhere="$BATS_TEST_TMPDIR/elsewhere" entry
    mkdir -p "$tmp/mine" "$outside" "$tmp/entry space/mnt" "$tmp/plain/mnt" "$tmp/aliased" "$elsewhere"
    : >"$tmp/mine/theirs" && : >"$outside/keep" && : >"$tmp/aliased/keep" && : >"$tmp/loose"
    aged 3 "$tmp/mine" "$tmp/entry space" "$tmp/plain" "$outside" "$tmp/aliased" "$tmp/loose"
    printf '%s' "$tmp/mine/theirs" >"$BATS_TEST_TMPDIR/foreign"
    in_userns chown -h 1:1 "$tmp/mine/theirs"`);
  await check(
    String.raw`[[ "$(stat -c %u "$tmp/mine/theirs")" != "$(id -u)" ]] || fail "the fixture is still this user's"`,
  );
  await check(String.raw`# The mounts live in the namespace's mount table; the sweep runs there.
    in_userns bash -c 'mount --bind "$1" "$2/entry space/mnt" && mount --bind "$1" "$2/plain/mnt" \
      && mount --bind "$2/aliased" "$4" && "$3" scratch sweep' \
      _ "$outside" "$tmp" "$ROOT/bin/bercail" "$elsewhere" >"$BATS_TEST_TMPDIR/out" 2>&1 \
      || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"`);
  await check('[[ -f "$tmp/aliased/keep" ]] || fail "a folder a mount shows elsewhere went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
  await check('[[ -f "$outside/keep" ]] || fail "the sweep went through a bind mount: $(cat "$BATS_TEST_TMPDIR/out")"');
  await direct(String.raw`for entry in "entry space" plain; do
      [[ -d "$tmp/$entry/mnt" ]] || fail "$entry, which held a mount, went"
    done`);
  await check(String.raw`[[ -e "$tmp/mine/theirs" ]] || fail "another user's file went"`);
});

it("a sweep keeps a folder a process has as a relative TMPDIR, or through a mount only its namespace has, by a link too", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`need_userns
    declare tmp="$BERCAIL_TMP_ROOT" rel ns linked nl _ lf="$BATS_TEST_TMPDIR/private3"$'\\n'
    mkdir -p "$tmp/rel-held" "$tmp/ns-held" "$tmp/link-held" "$tmp/nl-held" "$BATS_TEST_TMPDIR/private" \\
      "$BATS_TEST_TMPDIR/private2" "$lf" "\${lf%$'\\n'}"
    : >"$tmp/ns-held/payload" && : >"$tmp/link-held/payload" && : >"$tmp/nl-held/payload" && : >"$tmp/loose"
    # Here the link names an empty folder; in the holder's namespace, the mount on it.
    ln -s "$BATS_TEST_TMPDIR/private2" "$BATS_TEST_TMPDIR/abs-link"
    # A target that ends in a newline, beside a folder spelled without it.
    ln -s "$lf" "$BATS_TEST_TMPDIR/lf-link"
    aged 3 "$tmp/rel-held" "$tmp/ns-held" "$tmp/link-held" "$tmp/nl-held" "$tmp/loose"
    (cd "\${tmp%/*}" && TMPDIR="\${tmp##*/}/rel-held" exec sleep 300) &
    rel=$!
    # exec: the pid is the holder itself, so teardown's kill ends it.
    (exec unshare --user --map-root-user --mount bash -c 'mount --bind "$1" "$2" && TMPDIR="$2" exec sleep 300' \\
      _ "$tmp/ns-held" "$BATS_TEST_TMPDIR/private") &
    ns=$!
    (exec unshare --user --map-root-user --mount bash -c 'mount --bind "$1" "$2" && TMPDIR="$3" exec sleep 300' \\
      _ "$tmp/link-held" "$BATS_TEST_TMPDIR/private2" "$BATS_TEST_TMPDIR/abs-link") &
    linked=$!
    (exec unshare --user --map-root-user --mount bash -c 'mount --bind "$1" "$2" && TMPDIR="$3" exec sleep 300' \\
      _ "$tmp/nl-held" "$lf" "$BATS_TEST_TMPDIR/lf-link") &
    nl=$!
    printf '%s\\n' "$rel" "$ns" "$linked" "$nl" >"$BATS_TEST_TMPDIR/holders"
    for pid in "$rel" "$ns" "$linked" "$nl"; do
      for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done
      [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == sleep ]] || fail "holder $pid never started"
    done`);
  await check('scratch sweep >"$BATS_TEST_TMPDIR/out" || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"');
  await check(String.raw`[[ -d "$tmp/rel-held" ]] || fail "a relative TMPDIR's folder went"`);
  await check(String.raw`[[ -f "$tmp/ns-held/payload" ]] || fail "a folder another namespace's TMPDIR mounts went"`);
  await check(
    String.raw`[[ -f "$tmp/link-held/payload" ]] || fail "a folder another namespace's TMPDIR reaches by a link went"`,
  );
  await check(
    '[[ -f "$tmp/nl-held/payload" ]] || fail "a folder reached by a link whose target ends in a newline went"',
  );
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
});

it("a sweep keeps the folder a chrooted process's relative TMPDIR climbs to from its root", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`need_userns
    declare tmp="$BERCAIL_TMP_ROOT" jail="$BATS_TEST_TMPDIR/jail" pid dir _
    mkdir -p "$tmp/jail-held" "$jail/held" "$jail/usr"
    : >"$tmp/jail-held/payload" && : >"$tmp/loose"
    # Without the chroot, ../held from the jail's root would be $BATS_TEST_TMPDIR/held.
    for dir in bin lib lib64 sbin; do [[ ! -L "/$dir" ]] || ln -s "$(readlink "/$dir")" "$jail/$dir"; done
    aged 3 "$tmp/jail-held" "$tmp/loose"
    (exec unshare --user --map-root-user --mount bash -c 'mount --rbind /usr "$1/usr" && mount --bind "$2" "$1/held" \
      && cd "$1" && TMPDIR=../held exec chroot "$1" /usr/bin/sleep 300' _ "$jail" "$tmp/jail-held") &
    pid=$!
    printf '%s\n' "$pid" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done
    [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == sleep ]] || skip "chroot did not start here: $(cat "/proc/$pid/comm" 2>/dev/null)"`);
  await check('scratch sweep >"$BATS_TEST_TMPDIR/out" || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"');
  await check('[[ -f "$tmp/jail-held/payload" ]] || fail "the folder the chrooted TMPDIR names went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "the sweep did not run: an old entry nothing holds stayed"');
});

it("while a mount shows the whole temp dir elsewhere, a sweep removes nothing", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`need_userns
    declare tmp="$BERCAIL_TMP_ROOT"
    mkdir -p "$BATS_TEST_TMPDIR/whole"
    : >"$tmp/loose"
    aged 3 "$tmp/loose"`);
  await check(String.raw`in_userns bash -c 'mount --bind "$1" "$2" && "$3" scratch sweep' _ "$tmp" "$BATS_TEST_TMPDIR/whole" "$ROOT/bin/bercail" \
      >"$BATS_TEST_TMPDIR/out" 2>&1 || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"`);
  await check('[[ -e "$tmp/loose" ]] || fail "an entry the other mount shows went"');
  await direct("scratch sweep >/dev/null");
  await check('[[ ! -e "$tmp/loose" ]] || fail "without the mount, the sweep takes it"');
});

it("a sweep keeps a folder a mount shows elsewhere when the temp dir is on a subvolume mounted at /", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`need_userns
    declare jail="$BATS_TEST_TMPDIR/jail" dir
    # The jail, bound onto itself, is / in the chroot with its own folder as the
    # mount's root: as a btrfs subvolume /@ mounted at / reads in mountinfo.
    mkdir -p "$jail/usr" "$jail/etc" "$jail/proc" "$jail/dev" "$jail$ROOT" "$jail$HOME" "$jail$TMPDIR" \
      "$jail$XDG_RUNTIME_DIR" "$jail/system-tmp/aliased" "$jail/elsewhere"
    for dir in bin lib lib64 sbin; do [[ ! -L "/$dir" ]] || ln -s "$(readlink "/$dir")" "$jail/$dir"; done
    : >"$jail/system-tmp/aliased/keep" && : >"$jail/system-tmp/loose"
    aged 3 "$jail/system-tmp/aliased" "$jail/system-tmp/loose"`);
  await check(String.raw`in_userns bash -c 'j="$1" && mount --bind "$j" "$j" && mount --rbind /usr "$j/usr" && mount --rbind /etc "$j/etc" \
      && mount --rbind /proc "$j/proc" && mount --rbind /dev "$j/dev" && mount --bind "$ROOT" "$j$ROOT" \
      && mount --bind "$HOME" "$j$HOME" && mount --bind "$TMPDIR" "$j$TMPDIR" \
      && mount --bind "$XDG_RUNTIME_DIR" "$j$XDG_RUNTIME_DIR" && mount --bind "$j/system-tmp/aliased" "$j/elsewhere" \
      && BERCAIL_TMP_ROOT=/system-tmp exec chroot "$j" "$ROOT/bin/bercail" scratch sweep' _ "$jail" \
      >"$BATS_TEST_TMPDIR/out" 2>&1 || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"`);
  await check('[[ -f "$jail/system-tmp/aliased/keep" ]] || fail "a folder a mount shows elsewhere went"');
  await check('[[ ! -e "$jail/system-tmp/loose" ]] || fail "the sweep did not run: an old file nothing holds stayed"');
});

it("a sweep keeps a folder a mount shows elsewhere when the temp dir is below a tmpfs's mount point", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`need_userns
    declare fs="$BATS_TEST_TMPDIR/fs"
    mkdir -p "$fs" "$BATS_TEST_TMPDIR/elsewhere"`);
  await check(String.raw`# The tmpfs and what is on it go with the namespace: the checks run in there.
    in_userns bash -c 'mount -t tmpfs tmpfs "$1" && mkdir -p "$1/system-tmp/aliased" && : >"$1/system-tmp/aliased/keep" \
      && : >"$1/system-tmp/loose" && find "$1/system-tmp" -mindepth 1 -exec touch -d "3 days ago" {} + \
      && mount --bind "$1/system-tmp/aliased" "$2" && BERCAIL_TMP_ROOT="$1/system-tmp" "$3" scratch sweep \
      && { [[ -f "$1/system-tmp/aliased/keep" ]] || { echo "a folder a mount shows elsewhere went" >&2; exit 1; }; } \
      && { [[ ! -e "$1/system-tmp/loose" ]] || { echo "the sweep did not run: an old file nothing holds stayed" >&2; exit 1; }; }' \
      _ "$fs" "$BATS_TEST_TMPDIR/elsewhere" "$ROOT/bin/bercail" >"$BATS_TEST_TMPDIR/out" 2>&1 \
      || fail "$(cat "$BATS_TEST_TMPDIR/out")"`);
});

// Mountinfo fixtures exercise these layouts on hosts without btrfs. The first is
// Omarchy's: the subvolume @ at / and the top level at /run/omarchy-boot/top.
it("a btrfs top level mounted beside the temp dir's subvolume does not show the temp dir elsewhere; any other view of it does", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare info="$BATS_TEST_TMPDIR/mountinfo" btrfs='- btrfs /dev/mapper/root rw'
    source "$ROOT/lib/scratch.sh"
    printf '%s\n' "35 2 0:32 /@ / rw shared:1 $btrfs,subvol=/@" \
      "285 31 0:32 / /run/omarchy-boot/top rw shared:3 $btrfs,subvol=/" >"$info"
    out="$(_scratch_tmp_aliased /var/tmp "$info")"`);
  await check('[[ -z "$out" ]] || fail "the top level read as an alias: $out"');
  await direct(String.raw`printf '%s\n' "286 31 0:32 /@ /mnt/root rw $btrfs,subvol=/@" >>"$info"`);
  await check(
    '[[ "$(_scratch_tmp_aliased /var/tmp "$info")" == / ]] || fail "a bind of the subvolume did not read as an alias"',
  );
  await direct(String.raw`# The same top level and @ on another file system are a plain folder bound at /.
    sed -i -e '$d' -e 's/- btrfs/- ext4/' "$info"`);
  await check(
    String.raw`[[ "$(_scratch_tmp_aliased /var/tmp "$info")" == / ]] || fail "a view of the folder above the temp dir's mount did not read as an alias"`,
  );
  await direct(String.raw`# With the top level itself at /, a second mount of it shows the temp dir.
    printf '%s\n' "35 2 0:32 / / rw $btrfs,subvol=/" "285 31 0:32 / /mnt/top rw $btrfs,subvol=/" >"$info"`);
  await check(
    '[[ "$(_scratch_tmp_aliased /var/tmp "$info")" == / ]] || fail "a second mount of the top level did not read as an alias"',
  );
  await direct(String.raw`# A folder in @ bound as the temp dir is not the subvolume: the top level shows it.
    printf '%s\n' "40 2 0:32 /@/srv/projects /tmp rw $btrfs,subvol=/@" "285 2 0:32 / /data rw $btrfs,subvol=/" >"$info"`);
  await check(
    '[[ "$(_scratch_tmp_aliased /tmp "$info")" == / ]] || fail "the top level did not read as an alias of a folder bound from @"',
  );
});

it("a process that ends while a sweep reads its links, or a zombie, does not stop the sweep, which keeps what the others hold", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" real pid zparent victim _
    real="$(command -v stat)"
    mkdir -p "$tmp/held" "$tmp/victim"
    : >"$tmp/held/f" && : >"$tmp/victim/f" && : >"$tmp/loose"
    aged 3 "$tmp/held" "$tmp/victim" "$tmp/loose"
    sleep 300 3<"$tmp/held/f" &
    pid=$!
    # A child that ends once its parent is sleep, which never waits for it. Ended
    # before the exec, bash would reap it.
    (bash -c 'for _ in $(seq 1 500); do [[ "$(cat "/proc/$PPID/comm")" != sleep ]] || exit 0; sleep 0.01; done' &
      exec sleep 300) &
    zparent=$!
    # Its own parent waits for it: killed, it is gone, not a zombie.
    (sleep 300 3<"$tmp/victim/f" & printf '%s' "$!" >"$BATS_TEST_TMPDIR/victim" && wait) &
    for _ in $(seq 1 100); do [[ ! -s "$BATS_TEST_TMPDIR/victim" ]] || break; sleep 0.05; done
    victim="$(cat "$BATS_TEST_TMPDIR/victim")"
    printf '%s\n' "$pid" "$zparent" "$victim" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(ps -o stat= --ppid "$zparent")" != Z* ]] || break; sleep 0.05; done`);
  await check('[[ "$(ps -o stat= --ppid "$zparent")" == Z* ]] || fail "no zombie under $zparent"');
  await direct(String.raw`for pid in "$pid" "$victim"; do
      for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done
      [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == sleep ]] || fail "holder $pid never started"
    done
    # stat as the sweep runs it, but the victim ends just before stat reads its fd links.
    cat >"$BATS_TEST_TMPDIR/bin/stat" <<STAT
#!/bin/bash
for arg; do
  [[ "\$arg" == /proc/$victim/fd/* ]] || continue
  kill $victim
  for _ in \$(seq 1 100); do [[ -e /proc/$victim ]] || break; sleep 0.05; done
  [[ -e /proc/$victim ]] || : >"$BATS_TEST_TMPDIR/ended"
  break
done
exec "$real" "\$@"
STAT
    chmod +x "$BATS_TEST_TMPDIR/bin/stat"`);
  await check(String.raw`PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >"$BATS_TEST_TMPDIR/out" 2>&1 \
      || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"`);
  await check(
    '[[ -e "$BATS_TEST_TMPDIR/ended" ]] || fail "the sweep never read the links of a process that then ended"',
  );
  await check('[[ -f "$tmp/held/f" ]] || fail "a folder a live process holds went"');
  await check(
    '[[ ! -e "$tmp/loose" ]] || fail "the sweep removed nothing: the ended process or the zombie stopped it"',
  );
});

it("a sweep removes nothing when a read of what processes hold fails, other than for one that ended", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" tool case
    : >"$tmp/loose"
    aged 3 "$tmp/loose"
    # Each dies or fails as FAIL_* say on a path FAIL_ARG matches, of a live process.
    for tool in stat cat grep ls; do
      cat >"$BATS_TEST_TMPDIR/bin/$tool" <<STAND
#!/bin/bash
for arg; do
  [[ "\$FAIL_TOOL" == $tool && "\$arg" =~ \$FAIL_ARG ]] || continue
  # Dies having named one path it may not read, which alone would be fine.
  [[ "\$FAIL_HOW" != killed ]] || { echo "$tool: '\$arg': Permission denied" >&2; kill -KILL \$\$; }
  echo "$tool: '\$arg': Input/output error" >&2
  exit 2
done
exec "$(command -v "$tool")" "\$@"
STAND
      chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
    done
    # The fd folders; the fd, cwd and exe links; the maps; the environments; a TMPDIR as its process sees it.
    for case in 'ls|^/proc/[0-9]+/fd$|eio' 'stat|^/proc/[0-9]+/exe$|killed' 'stat|^/proc/[0-9]+/exe$|eio' \
      'cat|^/proc/[0-9]+/maps$|eio' 'grep|^/proc/[0-9]+/environ$|eio' 'grep|^/proc/[0-9]+/environ$|killed' \
      'stat|^/proc/[0-9]+/root/|eio'; do
      IFS='|' read -r FAIL_TOOL FAIL_ARG FAIL_HOW <<<"$case"
      FAIL_TOOL="$FAIL_TOOL" FAIL_ARG="$FAIL_ARG" FAIL_HOW="$FAIL_HOW" PATH="$BATS_TEST_TMPDIR/bin:$PATH" \
        scratch sweep >"$BATS_TEST_TMPDIR/out" 2>&1 || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"
      [[ -e "$tmp/loose" ]] || fail "an old entry went while $case"
    done
    FAIL_TOOL=none PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check('[[ ! -e "$tmp/loose" ]] || fail "with every read whole, the sweep takes it"');
});

it("a sweep short of file descriptors removes nothing, not even what nothing holds", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" pid limit _
    mkdir -p "$tmp/held"
    : >"$tmp/loose"
    aged 3 "$tmp/held" "$tmp/loose"
    TMPDIR="$tmp/held" sleep 300 &
    pid=$!
    printf '%s\n' "$pid" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done`);
  await check('[[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == sleep ]] || fail "holder $pid never started"');
  await direct(String.raw`# Out of descriptors, a glob finds nothing and a $( ) prints nothing, both without failing.
    for limit in $(seq 4 32); do
      (ulimit -Sn "$limit" && scratch sweep) >/dev/null 2>&1 || true
      [[ -d "$tmp/held" && -e "$tmp/loose" ]] || fail "with $limit descriptors the sweep removed: $(ls -A "$tmp")"
    done
    scratch sweep >/dev/null`);
  await check('[[ -d "$tmp/held" ]] || fail "a folder a live process has as TMPDIR went"');
  await check('[[ ! -e "$tmp/loose" ]] || fail "with descriptors to spare, the sweep takes what nothing holds"');
});

it("a read through xargs fails when a batch of paths fails silently or with another error, beside batches that failed only on ended processes", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`source "$ROOT/lib/scratch.sh"
    # Exits 1 on each batch; names an ended path as why, but says nothing on a
    # batch with /silent, and adds an I/O error on one with /eio.
    cat >"$BATS_TEST_TMPDIR/bin/batch" <<'STAND'
#!/bin/bash
printf 'x\n' >>"$BATCHES"
for arg; do [[ "$arg" != /silent ]] || exit 1; done
echo "batch: '$1': No such file or directory" >&2
for arg; do [[ "$arg" != /eio ]] || echo "batch: '$arg': Input/output error" >&2; done
exit 1
STAND
    chmod +x "$BATS_TEST_TMPDIR/bin/batch"
    export BATCHES="$BATS_TEST_TMPDIR/batches"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH"`);
  await check(String.raw`seq -f '/proc/%.0f/fd/3' 1 20000 | tr '\n' '\0' | _scratch_tmp_read batch >/dev/null \
      || fail "batches that failed only on ended paths read as a failure"`);
  await check('[[ "$(wc -l <"$BATCHES")" -ge 2 ]] || fail "xargs ran one batch: $(wc -l <"$BATCHES")"');
  await direct(String.raw`: >"$BATCHES"
    { seq -f '/proc/%.0f/fd/3' 1 20000 | tr '\n' '\0'; printf '/silent\0'; } | _scratch_tmp_read batch >/dev/null \
      && fail "a batch that failed without saying why read as a success"
    printf '/proc/1/fd/3\0/eio\0' | _scratch_tmp_read batch >/dev/null \
      && fail "a batch with an I/O error beside an ended path read as a success"`);
  await check('[[ "$(wc -l <"$BATCHES")" -ge 3 ]] || fail "xargs ran one batch for 20001 paths: $(wc -l <"$BATCHES")"');
});

it("a sweep reads /proc whatever quoting style ls is given", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" style
    for style in shell-always c; do
      : >"$tmp/loose"
      aged 3 "$tmp/loose"
      QUOTING_STYLE="$style" scratch sweep >/dev/null
      [[ ! -e "$tmp/loose" ]] || fail "with QUOTING_STYLE=$style an old file nothing holds stayed"
    done`);
});
