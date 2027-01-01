// lib/scratch.sh: each agent run's own TMPDIR, removed when the run ends, and
// never anything bercail did not make. A temp HOME; the runs are real bash.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { mountedNames } from "../src/scratch.ts";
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

it("a judge's scratch probe creates its folders and records its sweep inside the run", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(`BERCAIL_ROLE=judge scratch run -- bash -ec '
    [[ "$("$ROOT/bin/bercail" scratch dir "$$")" == "$TMPDIR/$$" ]]
    mkdir "$TMPDIR/tool-tmp"
    TMPDIR="$TMPDIR/tool-tmp" "$ROOT/bin/bercail" scratch sweep
    [[ -f "$TMPDIR/state/bercail/tmp-sweep.json" ]]
    BERCAIL_TMP_ROOT="$TMPDIR/tool-tmp" "$ROOT/bin/bercail" scratch sweep'`);
  await check('[[ ! -e "$XDG_RUNTIME_DIR/bercail-tmp-sweep.gate" ]] || fail "the probe took the desk sweep lock"');
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]] || fail "the probe replaced the desk sweep record"');
  await check('[[ -z "$(ls -A "$ROOT_DIR")" ]] || fail "probe left folders in the shared root"');
});

it("scratch run removes its folder and lease with Bash job control on", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct('echo "set -m" >"$BATS_TEST_TMPDIR/monitor"');
  await run(
    `BASH_ENV="$BATS_TEST_TMPDIR/monitor" scratch run -- bash -c 'echo "$TMPDIR" >"$0/seen"; exit 17' "$BATS_TEST_TMPDIR"`,
  );
  await direct('seen="$(cat "$BATS_TEST_TMPDIR/seen")"');
  await check('[[ "$status" == 17 && "$seen" == "$ROOT_DIR/"* ]] || fail "run: $status $seen $output"');
  await check('[[ ! -e "$seen" && ! -e "$ROOT_DIR/.${seen##*/}" ]] || fail "left: $(ls -A "$ROOT_DIR")"');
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

it("a run does not release a different lease put in place of its own", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await run(String.raw`scratch run -- bash -ec '
    lease="$BERCAIL_SCRATCH_ROOT/.$PPID"
    mv "$lease" "$lease.saved"
    echo new >"$lease"
    echo work >"$TMPDIR/keep"
    echo "$PPID" >"$0/pid"
    exit 23' "$BATS_TEST_TMPDIR"`);
  await direct('pid=$(cat "$BATS_TEST_TMPDIR/pid")');
  await check('[[ $status == 23 && -e "$ROOT_DIR/.$pid.saved" ]] || fail "run: $status $output"');
  await check('[[ -f "$ROOT_DIR/$pid/keep" && $(cat "$ROOT_DIR/.$pid") == new ]] || fail "took the replacement"');
});

it("scratch dir and a foreground command with a shared lease start without Node", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`source "$ROOT/tests/tool_path.sh"
    tool_path "$BATS_TEST_TMPDIR/bare" bash dirname mkdir find flock setsid`);
  await run('PATH="$BATS_TEST_TMPDIR/bare" scratch dir "$$"');
  await check('[[ $status == 0 && "$output" == "$ROOT_DIR/$$" && -f "$ROOT_DIR/.$$" ]]');
  await run(String.raw`PATH="$BATS_TEST_TMPDIR/bare" scratch run -- bash -c '
    [[ $TMPDIR == "$BERCAIL_SCRATCH_ROOT/$PPID" ]] || exit 2
    exec 9<"$BERCAIL_SCRATCH_ROOT/.$PPID"
    flock -n -x 9 && exit 3
    read -r line && echo "$line" >"$TMPDIR/seen"
    echo "$PPID" >"$0/pid"
    exit 19' "$BATS_TEST_TMPDIR" <<<input`);
  await direct('pid=$(cat "$BATS_TEST_TMPDIR/pid")');
  await check('[[ $status == 19 && $(cat "$ROOT_DIR/$pid/seen") == input ]] || fail "run: $status $output"');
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
    PATH="$BATS_TEST_TMPDIR/no-flock" _scratch_each_ended 0`);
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

for (const [what, change] of Object.entries({
  "the root stops being private": 'chmod g+w "$BERCAIL_SCRATCH_ROOT"',
  "the lease is replaced": 'mv "$lease" "$lease.old"; : >"$lease"',
  "the folder is replaced": 'mv "$1" "$1.old"; mkdir "$1"',
})) {
  it(`a sweep keeps the folder if ${what} while making directories writable`, async (ctx) => {
    const { check, direct, run } = await fixture(ctx);
    await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    export lease="$ROOT_DIR/.$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/find" <<'SH'
#!/bin/bash
set -e
if [[ "$1" == "$BERCAIL_SCRATCH_ROOT/"* && "$2" == -xdev ]]; then
  ${change}
  : >"$1/keep"
  : >"$BATS_TEST_TMPDIR/changed"
fi
exec /usr/bin/find "$@"
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/find"`);
    await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep');
    await check('[[ -e "$BATS_TEST_TMPDIR/changed" ]] || fail "find never changed the fixture"');
    await check(
      '[[ "$status" == 0 && -f "$ROOT_DIR/$DEAD/keep" && -f "$lease" && -z "$output" ]] || fail "sweep: $status $output"',
    );
  });
}

it("a sweep rechecks the private root before removing the lease of a folder it just removed", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    export folder="$ROOT_DIR/$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/rm" <<'SH'
#!/bin/bash
set -e
/usr/bin/rm "$@"
if [[ "\${!#}" == "$folder" ]]; then chmod o+w "$BERCAIL_SCRATCH_ROOT"; fi
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/rm"`);
  await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep');
  await check(
    '[[ "$status" == 0 && ! -e "$folder" && -f "$ROOT_DIR/.$DEAD" && -z "$output" ]] || fail "sweep: $status $output"',
  );
});

it("a failed folder removal keeps its lease for the next sweep, but a missing folder needs no lease", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid
    export folder="$ROOT_DIR/$DEAD" lease="$ROOT_DIR/.$DEAD"
    made "$folder"
    dead_pid; : >"$ROOT_DIR/.$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/rm" <<'SH'
#!/bin/bash
if [[ "\${!#}" == "$folder" ]]; then echo busy >&2; exit 1; fi
exec /usr/bin/rm "$@"
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/rm"`);
  await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep');
  await check(
    '[[ "$status" == 0 && -d "$folder" && -f "$lease" && "$output" == *busy* && "$output" != *"removed $folder"* ]] || fail "sweep: $status $output"',
  );
  await check('[[ ! -e "$ROOT_DIR/.$DEAD" && "$output" == *"removed $ROOT_DIR/$DEAD"* ]]');
});

it("a sweep names the missing rm when only a lease remains", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid
    mkdir -m 700 "$ROOT_DIR"
    : >"$ROOT_DIR/.$DEAD"
    source "$ROOT/tests/tool_path.sh"
    tool_path "$BATS_TEST_TMPDIR/no-rm" bash node dirname find flock ps setsid grep mkdir mktemp jq mv`);
  await run('PATH="$BATS_TEST_TMPDIR/no-rm" BERCAIL_TMP_ROOT="$BATS_TEST_TMPDIR/absent" scratch sweep');
  await check(
    '[[ "$status" == 0 && -f "$ROOT_DIR/.$DEAD" && "$output" == *"could not run rm"*"$ROOT_DIR/.$DEAD"* ]] || fail "sweep: $status $output"',
  );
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
  // The first look has finished when the sweep tries to lock this lease.
  await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    export folder="$ROOT_DIR/$DEAD" lease="$ROOT_DIR/.$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/flock" <<'SH'
#!/bin/bash
fd="\${!#}"
if [[ /dev/fd/$fd -ef $lease && ! -s $BATS_TEST_TMPDIR/holders ]]; then
  TMPDIR="$folder" sleep 300 {fd}<&- >/dev/null 2>&1 &
  echo "$!" >"$BATS_TEST_TMPDIR/holders"
  for _ in {1..200}; do [[ $(cat "/proc/$!/comm") != sleep ]] || break; sleep 0.05; done
fi
exec /usr/bin/flock "$@"
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/flock"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check('[[ -s "$BATS_TEST_TMPDIR/holders" ]] || fail "no holder started: the first look never ran"');
  await check('[[ -d "$ROOT_DIR/$DEAD" ]] || fail "the sweep removed a folder on its first look"');
});

it("a dry sweep does not offer a lease replaced during the locked holder check", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    export lease="$ROOT_DIR/.$DEAD"
    cat >"$BATS_TEST_TMPDIR/bin/ps" <<'SH'
#!/bin/bash
if ! flock -n -s "$lease" true; then
  mv "$lease" "$lease.old"
  : >"$lease"
fi
exec /usr/bin/ps "$@"
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/ps"`);
  await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep --dry-run');
  await check('[[ -e "$lease.old" && $status == 0 ]] || fail "no locked check: $status $output"');
  await check('[[ $output != *"would remove $ROOT_DIR/$DEAD"* ]] || fail "listed the replacement: $output"');
});

it("with job control both lease checks stay in the sweep's process group", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    cd "$BATS_TEST_TMPDIR"
    echo 'set -m' >monitor
    cat >bin/ps <<'SH'
#!/bin/bash
read -r _ _ _ caller group _ <"/proc/$PPID/stat"
read -r _ _ _ _ wrapper_group _ <"/proc/$caller/stat"
[[ $group == "$wrapper_group" ]] && echo same >>groups
exec /usr/bin/ps "$@"
SH
    chmod +x bin/ps
    PATH="$PWD/bin:$PATH" BASH_ENV="$PWD/monitor" scratch sweep >/dev/null`);
  await check('[[ $(wc -l <groups) == 2 && ! -e "$ROOT_DIR/$DEAD" ]] || fail "lease checks left the sweep group"');
});

for (const [disposition, status, errors, traps, remaining] of [
  ["default", null, 0, 0, 2],
  ["ignored", 0, 2, 0, 0],
  ["caught", 0, 2, 2, 0],
  ["exiting", 37, 1, 1, 2],
] as const) {
  it(`a closed pipe during a lease sweep respects ${disposition} SIGPIPE`, async (ctx) => {
    const { check, direct } = await fixture(ctx);
    // Wait for the reader to exit first. A shell's $? cannot distinguish
    // termination by signal from a normal exit with status 141.
    await direct(`dead_pid; first=$DEAD
      dead_pid; made "$ROOT_DIR/$first" "$ROOT_DIR/$DEAD"
      cat >"$BATS_TEST_TMPDIR/pipe" <<'SH'
exec 4>>"$BATS_TEST_TMPDIR/trap.log"
trap 'echo caught >&4; echo caught >&2${disposition === "exiting" ? "; exit 37" : ""}' PIPE
SH
      node <<'JS'
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const cmd = \`exec > >(:); wait "$!"
  ${disposition === "ignored" ? "trap '' PIPE" : ""}
  ${traps ? 'export BASH_ENV="$BATS_TEST_TMPDIR/pipe"' : ""}
  exec "$ROOT/bin/bercail" scratch sweep\`;
const result = spawnSync('bash', ['-c', cmd], { encoding: 'utf8' });
assert.equal(result.signal, ${status === null ? "'SIGPIPE'" : "null"});
assert.equal(result.status, ${status});
const lines = result.stderr.trim().split('\\n').filter(Boolean);
assert.equal(lines.filter(line => line === 'caught').length, ${traps});
assert.equal(lines.filter(line => line.includes('Broken pipe')).length, ${errors});
assert.equal(lines.length, ${traps + errors}, result.stderr);
JS`);
    if (traps) {
      await check(`[[ $(grep -cx caught "$BATS_TEST_TMPDIR/trap.log") == ${traps} ]] || fail "trap lost its fd"`);
    }
    await check(`[[ $(ls -A "$ROOT_DIR" | wc -l) == ${remaining} ]] || fail "remaining: $(ls -A "$ROOT_DIR")"`);
  });
}

it("a write error reports each failed line without cutting a lease sweep short", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid; first=$DEAD
    dead_pid; made "$ROOT_DIR/$first" "$ROOT_DIR/$DEAD"`);
  await run("scratch sweep 1</dev/null");
  await check('[[ $status == 0 && -z $(ls -A "$ROOT_DIR") ]] || fail "sweep: $status $output"');
  await check('[[ $(grep -c "write error: Bad file descriptor" <<<"$output") == 2 ]] || fail "$output"');
});

it("an unreadable lease stays and the sweep names it", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid; made "$ROOT_DIR/$DEAD"
    chmod 000 "$ROOT_DIR/.$DEAD"
    [[ ! -r "$ROOT_DIR/.$DEAD" ]] || skip "can read files with no permissions"`);
  await run("scratch sweep --dry-run");
  await check('[[ $status == 0 && -d "$ROOT_DIR/$DEAD" && -f "$ROOT_DIR/.$DEAD" ]]');
  await check('[[ $output == *"$ROOT_DIR/.$DEAD"* && $output != *"would remove $ROOT_DIR/$DEAD"* ]] || fail "$output"');
});

it("a run reports a failed exclusive lock recheck and keeps the command status", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`cat >"$BATS_TEST_TMPDIR/bin/flock" <<'SH'
#!/bin/bash
if [[ $* == '-n -x '* ]]; then
  if [[ -e $BATS_TEST_TMPDIR/locked ]]; then echo 'recheck failed' >&2; exit 69; fi
  : >"$BATS_TEST_TMPDIR/locked"
fi
exec /usr/bin/flock "$@"
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/flock"`);
  await run(`PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch run -- bash -c 'echo "$TMPDIR"; exit 23'`);
  await check(`dir="\${output%%$'\\n'*}"
    [[ $status == 23 && $output == *$'\\nrecheck failed' && -d "$dir" && -f "$ROOT_DIR/.\${dir##*/}" ]] || fail "run: $status $output"`);
});

it("a failed exclusive flock keeps the lease quietly", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`dead_pid; made "$ROOT_DIR/$DEAD"
    printf '#!/bin/bash\\necho "lock failed" >&2\\nexit 69\\n' >"$BATS_TEST_TMPDIR/bin/flock"
    chmod +x "$BATS_TEST_TMPDIR/bin/flock"`);
  await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep --dry-run');
  await check('[[ $status == 0 && -d "$ROOT_DIR/$DEAD" && -f "$ROOT_DIR/.$DEAD" ]]');
  await check('[[ $output == "would remove 0 entries from $BERCAIL_TMP_ROOT older than 2 days" ]] || fail "$output"');
});

it("a sweep cancelled during its final holder check cannot start a removal afterward", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`dead_pid
    made "$ROOT_DIR/$DEAD"
    cd "$BATS_TEST_TMPDIR"
    mkfifo ready resume
    exec 7<>ready 8<>resume 9<"$ROOT_DIR/.$DEAD"
    cat >bin/ps <<'SH'
#!/bin/bash
if [[ -e first ]]; then
  echo waiting >ready
  read -r -t 30 _ <resume || exit 2
else
  : >first
fi
exit 1
SH
    chmod +x bin/ps
    PATH="$PWD/bin:$PATH" "$ROOT/bin/bercail" scratch sweep >out 2>err &
    wrapper=$!
    read -r -t 30 _ <&7 || fail "holder check did not start"
    if flock -n -s 9; then fail "holder check didn't have the exclusive lock"; fi
    kill -TERM "$wrapper"
    rc=0; wait "$wrapper" || rc=$?
    echo resume >&8
    flock -w 30 -s 9 || fail "holder check kept the lease lock"`);
  await check(
    '[[ $rc == 143 && -d "$ROOT_DIR/$DEAD" && -f "$ROOT_DIR/.$DEAD" ]] || fail "after TERM: $rc, left: $(ls -A "$ROOT_DIR")"',
  );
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
    PATH="$BATS_TEST_TMPDIR/no-ps" _scratch_each_ended 0 2>"$BATS_TEST_TMPDIR/err" || rc=$?`);
  await check('[[ "$rc" -eq 1 && -d "$ROOT_DIR/$DEAD" ]] || fail "status $rc, left: $(ls -A "$ROOT_DIR")"');
  await check('grep -q "ps did not run" "$BATS_TEST_TMPDIR/err" || fail "why: $(cat "$BATS_TEST_TMPDIR/err")"');
});

it("without the compiled bercail a run keeps its command's status and its folder, and a sweep says why, removes nothing and exits 1", async (ctx) => {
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
  await check('[[ -d "$seen" && -d "$BERCAIL_TMP_ROOT/old" ]] || fail "it removed what it could not check: $output"');
  await check(`jq -e '.removed == 0' "$XDG_STATE_HOME/bercail/tmp-sweep.json" >/dev/null`);
  await direct("scratch sweep >/dev/null");
  await check(
    '[[ ! -e "$seen" && ! -e "$BERCAIL_TMP_ROOT/old" ]] || fail "a sweep with the compiled bercail left one of them"',
  );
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

it("doctor names an ended run's folder only once no child holds its lease, TMPDIR or not", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare seen child kept freed
    scratch run -- bash -c '
      printf "%s" "$TMPDIR" >"$0/seen"
      env -u TMPDIR sleep 300 >/dev/null 2>&1 &
      printf "%s\n" "$!" >"$0/holders"' "$BATS_TEST_TMPDIR"
    seen="$(cat "$BATS_TEST_TMPDIR/seen")" child="$(cat "$BATS_TEST_TMPDIR/holders")"
    [[ -d "$seen" && "$seen" == "$ROOT_DIR"/* ]] || fail "the run left no folder in the test's root: $seen"
    kept="$(doctor)"
    kill -0 "$child" || fail "the holder ended before doctor looked"
    kill "$child"
    until_gone "$child"
    freed="$(doctor)"`);
  await check('[[ "$kept" == *"  ok  no leftover scratch in $ROOT_DIR"* ]] || fail "a held lease: $kept"');
  await check('[[ "$freed" == *"  leftover  $seen ("* ]] || fail "a free lease: $freed"');
  await check('[[ -d "$seen" && -f "$ROOT_DIR/.${seen##*/}" ]] || fail "doctor removed something"');
});

it("scratch dir and sweep both refuse a root when the permission check fails silently", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`dead_pid
    made "$ROOT_DIR/$DEAD"
    chmod 0777 "$ROOT_DIR"
    printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/find"
    chmod +x "$BATS_TEST_TMPDIR/bin/find"
    export PATH="$BATS_TEST_TMPDIR/bin:$PATH"`);
  await run('scratch dir "$$"');
  await direct('dir_status="$status"');
  await run("scratch sweep");
  await check('[[ "$status" == 0 && -d "$ROOT_DIR/$DEAD" && -f "$ROOT_DIR/.$DEAD" ]] || fail "sweep: $status $output"');
  await check('[[ "$dir_status" == 1 && ! -e "$ROOT_DIR/$$" ]] || fail "dir: $dir_status"');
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
    TMPDIR="$tmp/./cwd/../dot-tmp-of" sleep 300 &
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

// hook BODY, which may replace calls of node's fs, then hooked CMD runs with it.
const HOOK = String.raw`hook() {
      printf 'const fs = require("node:fs");\n%s\nrequire("node:module").syncBuiltinESMExports();\n' "$1" >"$BATS_TEST_TMPDIR/hook.cjs"
    }
    hooked() { NODE_OPTIONS="--require=$BATS_TEST_TMPDIR/hook.cjs" "$@"; }`;

it("a sweep leaves an entry that is not yours, and one with another file system inside", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`${HOOK}
    declare tmp="$BERCAIL_TMP_ROOT"
    mkdir -p "$tmp/subvolume/in"
    : >"$tmp/theirs" && : >"$tmp/mine"
    aged 3 "$tmp"/*
    hook 'const { lstatSync } = fs;
      fs.lstatSync = (path, options) => {
        const info = lstatSync(path, options);
        if (String(path).endsWith("/theirs")) info.uid = 4242n;
        if (String(path).endsWith("/subvolume/in")) info.dev += 1n;
        return info;
      };'
    hooked scratch sweep >/dev/null`);
  await check(`[[ "$(ls -A "$tmp" | xargs)" == "subvolume theirs" ]] || fail "left: $(ls -A "$tmp")"`);
  await direct("scratch sweep >/dev/null");
  await check('[[ -z "$(ls -A "$tmp")" ]] || fail "yours, on one file system, the sweep keeps: $(ls -A "$tmp")"');
});

it("a sweep keeps an entry when a look inside it fails, and still takes the others", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`${HOOK}
    declare tmp="$BERCAIL_TMP_ROOT"
    mkdir -p "$tmp/stat/deep" "$tmp/list/deep"
    : >"$tmp/stat/deep/bad" && : >"$tmp/loose"
    aged 3 "$tmp"/*
    hook 'for (const [call, bad] of [["lstatSync", "/stat/deep/bad"], ["readdirSync", "/list/deep"]]) {
        const real = fs[call];
        fs[call] = (path, ...rest) => {
          if (String(path).endsWith(bad)) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
          return real(path, ...rest);
        };
      }'`);
  await run("hooked scratch sweep");
  await check(
    '[[ -f "$tmp/stat/deep/bad" && -d "$tmp/list/deep" ]] || fail "an entry not looked at whole went: $output"',
  );
  await check('[[ "$status" -eq 0 && ! -e "$tmp/loose" ]] || fail "status $status, the other entry stayed: $output"');
  await direct("scratch sweep >/dev/null");
  await check('[[ -z "$(ls -A "$tmp")" ]] || fail "with every look whole, the sweep takes them: $(ls -A "$tmp")"');
});

it("the sweep holds the lock but a stuck look cannot keep it after the sweep exits", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`cat >"$BATS_TEST_TMPDIR/bin/node" <<'NODE'
#!/bin/sh
case " $* " in *" scratch old "*) ;; *) exit 0 ;; esac
lock="$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock"
flock -n "$lock" true && exit 1
for fd in /proc/$$/fd/*; do [ ! "$fd" -ef "$lock" ] || exit 2; done
: >"$BATS_TEST_TMPDIR/only-sweep"
NODE
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check('[[ -e "$BATS_TEST_TMPDIR/only-sweep" ]] || fail "the sweep did not hold its lock alone"');
});

it("an active removal holds the lock after the sweep exits, until the removal ends", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    : >"$BERCAIL_TMP_ROOT/old"
    aged 3 "$BERCAIL_TMP_ROOT/old"
    mkfifo release
    exec 9<>release
    cat >bin/rm <<'RM'
#!/bin/bash
: >ready
read -r -t 30 _ <release || exit 1
: >done
RM
    chmod +x bin/rm
    lock="$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock"
    PATH="$PWD/bin:$PATH" "$ROOT/bin/bercail" scratch sweep >out 2>&1 &
    sweep=$!
    for _ in {1..300}; do [[ -e ready ]] && break; sleep .05; done
    [[ -e ready ]] || fail "no removal: $(cat out)"
    kill -TERM "$sweep"
    rc=0; wait "$sweep" || rc=$?
    busy=0; flock -n "$lock" true || busy=$?
    echo >&9
    for _ in {1..300}; do [[ -e done ]] && flock -n "$lock" true && break; sleep .05; done`);
  await check('[[ "$rc" == 143 && "$busy" == 1 ]] || fail "sweep: $rc, flock during removal: $busy"');
  await check('[[ -e done ]] && flock -n "$lock" true || fail "lock stayed after removal"');
});

it("a child left by rm keeps a second sweep out after the first sweep ends", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    : >"$BERCAIL_TMP_ROOT/old"
    aged 3 "$BERCAIL_TMP_ROOT/old"
    mkfifo release
    exec 9<>release
    cat >bin/rm <<'RM'
#!/bin/bash
(read -r -t 30 _ <release && : >done) </dev/null >/dev/null 2>&1 &
RM
    chmod +x bin/rm
    PATH="$PWD/bin:$PATH" scratch sweep >out
    scratch sweep >>out
    busy=0; flock -n "$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock" true || busy=$?
    echo >&9
    for _ in {1..300}; do [[ -e done ]] && break; sleep .05; done`);
  await check(`[[ -e done && "$busy" == 1 && -e "$BERCAIL_TMP_ROOT/old" ]] || fail "flock $busy: $(cat out)"`);
});

it("a sweep keeps entries shown elsewhere at the start or when it reaches them", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`${HOOK}
    mkdir "$BERCAIL_TMP_ROOT"/{a,b,c,loose}
    aged 3 "$BERCAIL_TMP_ROOT"/*
    hook 'const { readFileSync } = fs;
      const home = "30 2 0:40 / " + process.env.BERCAIL_TMP_ROOT + " rw - tmpfs tmpfs rw\\n";
      let binds = "31 2 0:40 /a /view1 rw - tmpfs tmpfs rw\\n32 2 0:40 /b /view2 rw - tmpfs tmpfs rw\\n";
      fs.readFileSync = (path, ...rest) => {
        if (path !== "/proc/self/mountinfo") return readFileSync(path, ...rest);
        const table = home + binds;
        binds = "33 2 0:40 /c /view3 rw - tmpfs tmpfs rw\\n";
        return table;
      };'`);
  await run("hooked scratch sweep --dry-run");
  await check('[[ "$status" == 0 && "$output" == *"/loose ("*"would remove 1 entries"* ]] || fail "$output"');
});

it("a sweep looks at an entry only once it is done with the one before: a change during a removal counts", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  // The first rm of an entry takes long: meanwhile, someone writes to the other one.
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT"
    mkdir "$tmp/a" "$tmp/b"
    aged 3 "$tmp"/*
    cat >"$BATS_TEST_TMPDIR/bin/rm" <<'RM'
#!/bin/sh
for entry; do :; done
case "$entry" in
  "$BERCAIL_TMP_ROOT/a") other=b ;;
  "$BERCAIL_TMP_ROOT/b") other=a ;;
esac
[ -z "$other" ] || { sleep 1; : >"$BERCAIL_TMP_ROOT/$other/new-work"; }
exec /usr/bin/rm "$@"
RM
    chmod +x "$BATS_TEST_TMPDIR/bin/rm"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep >/dev/null`);
  await check(`[[ "$(cd "$tmp" && echo */*)" == [ab]/new-work ]] || fail "left: $(find "$tmp")"`);
});

it("the compiled sweep removes a byte name without stdin and publishes a private record", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    name="$BERCAIL_TMP_ROOT/"$'caf\xe9'
    record="$XDG_STATE_HOME/bercail/tmp-sweep.json"
    : >"$name"
    aged 3 "$name"
    printf '→ removed %s\n→ removed 1 entries from %s older than 2 days\n' "$name" "$BERCAIL_TMP_ROOT" >expected
    rc=0; node "$ROOT/src/main.ts" scratch old "$BERCAIL_TMP_ROOT" 2 --parent "$BASHPID" </dev/null >out || rc=$?`);
  await check('[[ "$rc" == 0 && ! -e "$name" ]] && cmp expected out || fail "status $rc, output: $(od -c out)"');
  await check(`[[ "$(stat -c %a "$record")" == 600 ]] && jq -e '.removed == 1' "$record" >/dev/null`);
});

it("publishing the sweep record keeps the lock through wrapper exit", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(`${HOOK}
    cd "$BATS_TEST_TMPDIR"
    hook 'const { rename } = fs;
      fs.rename = (from, to, cb) => {
        if (String(to).endsWith("/tmp-sweep.json")) {
          fs.writeFileSync("ready", "");
          const until = Date.now() + 30000;
          while (!fs.existsSync("release") && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
        rename(from, to, cb);
      };'
    record="$XDG_STATE_HOME/bercail/tmp-sweep.json"
    lock="$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock"
    NODE_OPTIONS="--require=$PWD/hook.cjs" "$ROOT/bin/bercail" scratch sweep >out 2>&1 &
    sweep=$!
    for _ in {1..300}; do [[ -e ready || -e "$record" ]] && break; sleep .05; done
    [[ -e ready ]] || fail "no pending record: $(cat out)"
    kill -TERM "$sweep"
    wait "$sweep" || [[ $? == 143 ]]
    busy=0; flock -n "$lock" true || busy=$?
    : >release
    for _ in {1..300}; do [[ -s "$record" ]] && flock -n "$lock" true && break; sleep .05; done`);
  await check('[[ "$busy" == 1 ]] && flock -n "$lock" true || fail "flock while publishing: $busy"');
  await check(`jq -e '.removed == 0' "$record" >/dev/null || fail "record not published"`);
});

it("a sweep rechecks the temp root after waiting for the removal lock", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    mkdir outside
    : >outside/old
    : >"$BERCAIL_TMP_ROOT/old"
    aged 3 "$BERCAIL_TMP_ROOT/old"
    cat >bin/flock <<'FLOCK'
#!/bin/bash
if [[ "$*" == '-n -s 3' && ! -e original ]]; then
  if [[ -e first ]]; then mv "$BERCAIL_TMP_ROOT" original && ln -s "$PWD/outside" "$BERCAIL_TMP_ROOT"; else : >first; fi
fi
exec /usr/bin/flock "$@"
FLOCK
    chmod +x bin/flock
    PATH="$PWD/bin:$PATH" scratch sweep >out 2>&1`);
  await check('[[ -f original/old && -f outside/old ]] || fail "redirected: $(cat out)"');
});

it("rm failure on a raw byte name reaches the caller without a record", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    : >"$BERCAIL_TMP_ROOT/"$'caf\xe9'
    aged 3 "$BERCAIL_TMP_ROOT"/*
    printf '#!/bin/sh\nexit 23\n' >bin/rm
    chmod +x bin/rm`);
  await run('PATH="$PWD/bin:$PATH" scratch sweep');
  await check('[[ "$status" == 23 && ! -e "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]] || fail "$status: $output"');
});

it("an executable scanner that fails to start still replaces the stale record with zero", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`record="$XDG_STATE_HOME/bercail/tmp-sweep.json"
    mkdir -p "$XDG_STATE_HOME/bercail"
    echo '{"removed":7}' >"$record"
    printf '#!/bin/sh\necho startup >&2; exit 42\n' >"$BATS_TEST_TMPDIR/bin/node"`);
  await run('PATH="$BATS_TEST_TMPDIR/bin:$PATH" scratch sweep');
  await check(
    `[[ "$status" == 0 && "$output" == startup ]] && jq -e '.removed == 0' "$record" >/dev/null || fail "$status: $output"`,
  );
});

it("a sweep stops when the temp root becomes a link during the mount check", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`${HOOK}
    mkdir "$BERCAIL_TMP_ROOT/old" "$BATS_TEST_TMPDIR/outside"
    : >"$BATS_TEST_TMPDIR/outside/old"
    aged 3 "$BERCAIL_TMP_ROOT/old" "$BATS_TEST_TMPDIR/outside/old"
    hook 'const { readFileSync } = fs;
      const root = process.env.BERCAIL_TMP_ROOT;
      let reads = 0;
      fs.readFileSync = (path, ...rest) => {
        if (path === "/proc/self/mountinfo" && ++reads === 2) {
          fs.renameSync(root, root + ".original");
          fs.symlinkSync(process.env.BATS_TEST_TMPDIR + "/outside", root);
        }
        return readFileSync(path, ...rest);
      };'`);
  await run("hooked scratch sweep");
  await check(
    '[[ "$status" == 0 && -L "$BERCAIL_TMP_ROOT" && -f "$BATS_TEST_TMPDIR/outside/old" ]] || fail "$status: $output"',
  );
});

it("a sweep that cannot read the mount table removes nothing, and says so", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`${HOOK}
    : >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"
    hook 'const { readFileSync } = fs;
      fs.readFileSync = (path, ...rest) => {
        if (path === "/proc/self/mountinfo") throw new Error("EIO: i/o error, read");
        return readFileSync(path, ...rest);
      };'`);
  await run("hooked scratch sweep");
  await check('[[ "$status" -eq 0 && -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "status $status: $output"');
  await check('[[ "$output" == *"so the rest stay: EIO: "* ]] || fail "it does not say why: $output"');
});

it("a sweep tells names that are not UTF-8 apart: it takes the old one and keeps the held one", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT"
    : >"$tmp/"$'\xfe' && : >"$tmp/"$'\xff'
    aged 3 "$tmp"/*
    sleep 300 3<"$tmp/"$'\xff' &
    echo "$!" >"$BATS_TEST_TMPDIR/holders"
    for _ in $(seq 1 100); do [[ "$(cat "/proc/$!/comm")" != sleep ]] || break; sleep 0.05; done
    scratch sweep >/dev/null`);
  await check(String.raw`[[ ! -e "$tmp/"$'\xfe' && -e "$tmp/"$'\xff' ]] || fail "left: $(ls -A "$tmp" | od -c)"`);
  await direct(String.raw`export BERCAIL_TMP_ROOT="$tmp/"$'\xfd'
    mkdir "$BERCAIL_TMP_ROOT" && : >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"`);
  await run("scratch sweep");
  await check(
    '[[ -e "$BERCAIL_TMP_ROOT/loose" && "$output" == *"not UTF-8"* ]] || fail "the temp dir\'s own: $output"',
  );
});

// Bash 5.0 to 5.2 reads past the NUL after such a name, in a UTF-8 locale.
it("a sweep takes names that end in the middle of a UTF-8 character, and ends", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`: >"$BERCAIL_TMP_ROOT/caf"$'\xe9' && : >"$BERCAIL_TMP_ROOT/x"$'\xc3' && : >"$BERCAIL_TMP_ROOT/plain"
    aged 3 "$BERCAIL_TMP_ROOT"/*`);
  await run('LC_ALL=C.UTF-8 timeout 20 "$ROOT/bin/bercail" scratch sweep');
  await check(`[[ "$status" -eq 0 && -z "$(ls -A "$BERCAIL_TMP_ROOT")" ]] || fail "status $status: $output"`);
});

it("a missing temp root skips the scanner silently and still records zero on a live sweep", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`export BERCAIL_TMP_ROOT="$BATS_TEST_TMPDIR/missing" PATH="$BATS_TEST_TMPDIR/bin:$PATH"
    cat >"$BATS_TEST_TMPDIR/bin/node" <<'NODE'
#!/bin/sh
case " $* " in *" scratch old "*) echo 'scanner started' >&2; exit 1 ;; esac
NODE
    chmod +x "$BATS_TEST_TMPDIR/bin/node"`);
  await run("scratch sweep --dry-run");
  await check(
    '[[ "$status" == 0 && "$output" == "would remove 0 entries from $BERCAIL_TMP_ROOT older than 2 days" ]] || fail "$status: $output"',
  );
  await run("scratch sweep");
  await check('[[ "$status" == 0 && -z "$output" ]] || fail "$status: $output"');
  await check(`jq -e '.removed == 0' "$XDG_STATE_HOME/bercail/tmp-sweep.json" >/dev/null`);
});

it("the compiled dry run lists byte-exact names and sizes without a reader on stdin", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" name=$'caf\xe9'
    head -c 4096 /dev/urandom >"$tmp/$name"
    aged 3 "$tmp/$name"
    node "$ROOT/src/main.ts" scratch old "$tmp" 2 --dry-run </dev/null >"$BATS_TEST_TMPDIR/list"`);
  await check(
    String.raw`[[ "$(cat "$BATS_TEST_TMPDIR/list")" =~ "would remove $tmp/$name ("[0-9.]+K")"$'\n'"would remove 1 entries from $tmp older than 2 days" ]]`,
  );
  await check('[[ -f "$tmp/$name" && ! -e "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]]');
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
    declare tmp="$BERCAIL_TMP_ROOT" rel ns linked nl loop _ lf="$BATS_TEST_TMPDIR/private3"$'\\n'
    mkdir -p "$tmp/rel-held" "$tmp/ns-held" "$tmp/link-held" "$tmp/nl-held" "$BATS_TEST_TMPDIR/private" \\
      "$BATS_TEST_TMPDIR/private2" "$lf" "\${lf%$'\\n'}"
    : >"$tmp/ns-held/payload" && : >"$tmp/link-held/payload" && : >"$tmp/nl-held/payload" && : >"$tmp/loose"
    # Here the link names an empty folder; in the holder's namespace, the mount on it. Its TMPDIR is relative.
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
    (exec unshare --user --map-root-user --mount bash -c 'mount --bind "$1" "$2" && cd "\${3%/*}" && TMPDIR="\${3##*/}" exec sleep 300' \\
      _ "$tmp/link-held" "$BATS_TEST_TMPDIR/private2" "$BATS_TEST_TMPDIR/abs-link") &
    linked=$!
    (exec unshare --user --map-root-user --mount bash -c 'mount --bind "$1" "$2" && TMPDIR="$3" exec sleep 300' \\
      _ "$tmp/nl-held" "$lf" "$BATS_TEST_TMPDIR/lf-link") &
    nl=$!
    # A link to itself is no folder to anyone, so it must not stop the sweep.
    ln -s loop "$BATS_TEST_TMPDIR/loop"
    TMPDIR="$BATS_TEST_TMPDIR/loop" sleep 300 &
    loop=$!
    printf '%s\\n' "$rel" "$ns" "$linked" "$nl" "$loop" >"$BATS_TEST_TMPDIR/holders"
    for pid in "$rel" "$ns" "$linked" "$nl" "$loop"; do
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
    # tests/run.sh's bundle is not in there, so the sweep runs src.
    unset TESTS_BUNDLE
    mkdir -p "$jail/usr" "$jail/etc" "$jail/proc" "$jail/dev" "$jail$ROOT" "$jail$HOME" "$jail$TMPDIR" \
      "$jail$XDG_RUNTIME_DIR" "$jail/system-tmp/aliased" "$jail/elsewhere" "$jail/node"
    : >"$jail/node/node"
    for dir in bin lib lib64 sbin; do [[ ! -L "/$dir" ]] || ln -s "$(readlink "/$dir")" "$jail/$dir"; done
    : >"$jail/system-tmp/aliased/keep" && : >"$jail/system-tmp/loose"
    aged 3 "$jail/system-tmp/aliased" "$jail/system-tmp/loose"`);
  await check(String.raw`in_userns bash -c 'j="$1" && mount --bind "$j" "$j" && mount --rbind /usr "$j/usr" && mount --rbind /etc "$j/etc" \
      && mount --rbind /proc "$j/proc" && mount --rbind /dev "$j/dev" && mount --bind "$ROOT" "$j$ROOT" \
      && mount --bind "$HOME" "$j$HOME" && mount --bind "$TMPDIR" "$j$TMPDIR" \
      && mount --bind "$XDG_RUNTIME_DIR" "$j$XDG_RUNTIME_DIR" && mount --bind "$j/system-tmp/aliased" "$j/elsewhere" \
      && mount --bind "$2" "$j/node/node" \
      && PATH="/node:$PATH" BERCAIL_TMP_ROOT=/system-tmp exec chroot "$j" "$ROOT/bin/bercail" scratch sweep' _ "$jail" "$(node -p process.execPath)" \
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

// These layouts need no btrfs here. The first is Omarchy's: the subvolume @ at / and
// the top level at /run/omarchy-boot/top.
const btrfs = "- btrfs /dev/mapper/root rw";
const AT = `35 2 0:32 /@ / rw shared:1 ${btrfs},subvol=/@`;
const TOP = `285 31 0:32 / /run/omarchy-boot/top rw shared:3 ${btrfs},subvol=/`;
const BOUND = `286 31 0:32 /@ /mnt/root rw ${btrfs},subvol=/@`;
it.each<[string, string, string[], string[]]>([
  ["a btrfs top level beside the subvolume at /", "/var/tmp", [AT, TOP], []],
  ["a bind of the subvolume", "/var/tmp", [AT, TOP, BOUND], ["/"]],
  // The same on another file system is a plain folder bound at /.
  ["the folder above", "/var/tmp", [AT, TOP].map((line) => line.replace("- btrfs", "- ext4")), ["/"]],
  [
    "a second mount of the top level at /",
    "/var/tmp",
    [`35 2 0:32 / / rw ${btrfs},subvol=/`, `285 31 0:32 / /mnt/top rw ${btrfs},subvol=/`],
    ["/"],
  ],
  // A folder in @ bound as the temp dir is not the subvolume: the top level shows it.
  [
    "the top level, for a folder bound from @",
    "/tmp",
    [`40 2 0:32 /@/srv/projects /tmp rw ${btrfs},subvol=/@`, `285 2 0:32 / /data rw ${btrfs},subvol=/`],
    ["/"],
  ],
  // The last of two mounts stacked on the temp dir is the one it sits in.
  [
    "a bind of what is in the top one of two mounts on the temp dir",
    "/tmp",
    [
      "30 2 0:40 / /tmp rw - tmpfs a rw",
      "31 30 0:41 /sub /tmp rw - tmpfs b rw",
      "32 2 0:41 /sub/x /srv rw - tmpfs b rw",
    ],
    ["x"],
  ],
  [
    "a mount on or in an entry, and a bind of what is in one, octal escapes read",
    "/tmp",
    [
      "30 2 0:40 / /tmp rw - tmpfs tmpfs rw",
      "31 30 0:50 / /tmp/a\\040b/mnt rw - tmpfs tmpfs rw",
      "32 2 0:40 /c\\134d/e /srv rw - tmpfs tmpfs rw",
      "33 2 0:50 /f /tmpfs rw - tmpfs tmpfs rw",
      // à as the bytes of its UTF-8: the second is Latin-1's no-break space.
      "34 30 0:51 / /tmp/\u00C3\u00A0/x rw - tmpfs tmpfs rw",
    ],
    ["a b", "c\\d", "\u00C3\u00A0"],
  ],
])("the names a mount touches in the temp dir: %s", (_, root, lines, names) => {
  expect([...mountedNames(`${lines.join("\n")}\n`, root)]).toEqual(names);
});

it.each([
  ["no mount that holds the temp dir", "30 2 0:40 / /srv rw - tmpfs tmpfs rw", "no mount"],
  ["a line of another form", `${AT}\n31 30 0:50`, "another form"],
])("a mount table with %s is an error, not a table with no mounts", (_, table, why) => {
  expect(() => mountedNames(table, "/tmp")).toThrow(why);
});

it("a process that ends while a sweep reads its links, or a zombie, does not stop the sweep, which keeps what the others hold", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare tmp="$BERCAIL_TMP_ROOT" pid zparent victim _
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
    # Node, but the victim ends just after its fd links are listed.
    cat >"$BATS_TEST_TMPDIR/end.cjs" <<END
const fs = require("node:fs");
const { readdirSync } = fs;
fs.readdirSync = (path, ...rest) => {
  const names = readdirSync(path, ...rest);
  if (path === "/proc/$victim/fd" && names.length > 0) {
    process.kill($victim);
    const until = Date.now() + 5000;
    while (fs.existsSync("/proc/$victim") && Date.now() < until);
    if (!fs.existsSync("/proc/$victim")) fs.writeFileSync("$BATS_TEST_TMPDIR/ended", "");
  }
  return names;
};
require("node:module").syncBuiltinESMExports();
END`);
  await check(String.raw`NODE_OPTIONS="--require=$BATS_TEST_TMPDIR/end.cjs" scratch sweep >"$BATS_TEST_TMPDIR/out" 2>&1 \
      || fail "the sweep failed: $(cat "$BATS_TEST_TMPDIR/out")"`);
  await check(
    '[[ -e "$BATS_TEST_TMPDIR/ended" ]] || fail "the sweep never read the links of a process that then ended"',
  );
  await check('[[ -f "$tmp/held/f" ]] || fail "a folder a live process holds went"');
  await check(
    '[[ ! -e "$tmp/loose" ]] || fail "the sweep removed nothing: the ended process or the zombie stopped it"',
  );
});

// A FUSE mount whose server is gone answers every call with ENOTCONN. Only this
// test's mount namespace has one: a process with a dead file of its own would stop
// every sweep of this user's, a parallel test's or a desk's.
it("a sweep that cannot read what a live process holds removes nothing, and names the process and the path", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`need_userns
    [[ -w /dev/fuse ]] || skip "no /dev/fuse here"
    dead() {
      local fuse
      exec {fuse}<>/dev/fuse
      mount -i -t fuse -o "fd=$fuse,rootmode=$1,user_id=0,group_id=0" dead "$2" || exit 9
      exec {fuse}>&-
    }
    # Sweeps where KIND of PID's cannot be read.
    dead_read() {
      local kind="$1" proc="/proc/$2"
      cd "$BATS_TEST_TMPDIR"
      mkdir -p dead fds
      case "$kind" in
        fd) dead 40000 "$proc/fd" ;;
        fd/3) dead 40000 dead; ln -sf "$PWD/dead" fds/3; mount --bind fds "$proc/fd" ;;
        root*) dead 40000 dead; printf 'TMPDIR=%s\0' "$PWD/dead" >environ; mount --bind environ "$proc/environ" ;;
        *) dead 100000 "$proc/$kind" ;;
      esac
      "$ROOT/bin/bercail" scratch sweep
    }
    export -f dead dead_read
    : >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"`);
  for (const kind of ["fd/3", "fd", "maps", "environ", "root$BATS_TEST_TMPDIR/dead"]) {
    // The holder is in the namespace, as its root is the one its TMPDIR is under.
    await run(String.raw`in_userns bash -c 'sleep 300 >/dev/null 2>&1 & echo "$!" >"$BATS_TEST_TMPDIR/holders"
      until [[ "$(cat "/proc/$!/comm")" == sleep ]]; do sleep 0.05; done
      dead_read "$1" "$!"' _ "${kind}"`);
    await direct('pid="$(cat "$BATS_TEST_TMPDIR/holders")"; kill "$pid"');
    await check('[[ "$status" -eq 0 && -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "status $status: $output"');
    await check(
      `[[ "$output" == *"process $pid (sleep): ENOTCONN: "*"'/proc/$pid/${kind}'"* ]] || fail "${kind} is not named: $output"`,
    );
  }
  await direct("scratch sweep >/dev/null");
  await check('[[ ! -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "with every read whole, the sweep takes it"');
});

it("a sweep that sees no process hold anything removes nothing, and says so", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(`${HOOK}
    : >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"
    hook 'for (const call of ["statSync", "readdirSync", "readFileSync"]) {
        const real = fs[call];
        fs[call] = (path, ...rest) => {
          if (/^.proc.[0-9]+.[a-z]/.test(path)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
          return real(path, ...rest);
        };
      }'`);
  await run("hooked scratch sweep");
  await check('[[ "$status" -eq 0 && -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "status $status: $output"');
  await check('[[ "$output" == *"shows nothing a process of yours holds"* ]] || fail "it does not say why: $output"');
});

it("a sweep whose reader is gone ends on SIGPIPE, without a word", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`: >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"
    { scratch sweep --dry-run 2>"$BATS_TEST_TMPDIR/err" || echo "$?" >"$BATS_TEST_TMPDIR/rc"; } | :`);
  await check(
    '[[ "$(cat "$BATS_TEST_TMPDIR/rc")" == 141 && ! -s "$BATS_TEST_TMPDIR/err" ]] || fail "$(cat "$BATS_TEST_TMPDIR/rc" "$BATS_TEST_TMPDIR/err")"',
  );
});

// Runs where a dead mount cannot be made: no user namespace, or no /dev/fuse.
it("a sweep removes nothing when one read of what processes hold fails, and says so", async (ctx) => {
  const { check, direct, run } = await fixture(ctx);
  await direct(String.raw`: >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT/loose"
    cat >"$BATS_TEST_TMPDIR/eio.cjs" <<'EIO'
const fs = require("node:fs");
const { readFileSync } = fs;
fs.readFileSync = (path, ...rest) => {
  if (/^\/proc\/[0-9]+\/maps$/.test(path)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
  return readFileSync(path, ...rest);
};
require("node:module").syncBuiltinESMExports();
EIO`);
  await run('NODE_OPTIONS="--require=$BATS_TEST_TMPDIR/eio.cjs" scratch sweep');
  await check('[[ "$status" -eq 0 && -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "status $status: $output"');
  await check('[[ "$output" =~ "stay: process "[0-9]+" ("[^:]+"): EIO: " ]] || fail "it does not say why: $output"');
  await direct("scratch sweep >/dev/null");
  await check('[[ ! -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "with every read whole, the sweep takes it"');
});

it("a sweep keeps a file a process maps whose inode is 2^63 or more", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  // Node's bigint stat gives inode 2^63 + 5 as a negative number; maps has it unsigned.
  await direct(`${HOOK}
    : >"$BERCAIL_TMP_ROOT/mapped" && : >"$BERCAIL_TMP_ROOT/loose"
    aged 3 "$BERCAIL_TMP_ROOT"/*
    hook 'const { lstatSync, readFileSync } = fs;
      fs.lstatSync = (path, options) => {
        const info = lstatSync(path, options);
        return String(path).endsWith("/mapped") ? Object.assign(info, { ino: 5n - 2n ** 63n }) : info;
      };
      fs.readFileSync = (path, ...rest) =>
        readFileSync(path, ...rest) + (/^.proc.[0-9]+.maps$/.test(path) ? "0-1 r--p 0 0:1 9223372036854775813 /x" : "");'
    hooked scratch sweep >/dev/null`);
  await check('[[ -e "$BERCAIL_TMP_ROOT/mapped" ]] || fail "a mapped file went"');
  await check('[[ ! -e "$BERCAIL_TMP_ROOT/loose" ]] || fail "the sweep did not run"');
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
