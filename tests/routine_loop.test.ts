// The scheduler through bin/bercail, with the real runner and locks. Only
// the clock, query and hc stand in for the ones a live loop would use.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const posixOnly = it.skipIf(process.platform === "win32");
const cli = join(ROOT, "bin/bercail");
const read = (path: string) => readFileSync(path, "utf8");
const now = 1800000000;
const monday = Date.parse("2026-11-23T07:30:00Z") / 1000;
const wait = (check: () => void) => vi.waitFor(check, { timeout: 10000 });
const lines = (path: string) => (existsSync(path) ? read(path).split("\n").length - 1 : 0);

function loop(ctx: TestContext) {
  const shell = isolate();
  const { dir, env, need, needNode, run, stub } = shell;
  need(ctx, "flock", "jq", "sha256sum");
  needNode();
  const date = execFileSync("bash", ["-c", "command -v date"], { env, encoding: "utf8" }).trim();
  const meet = join(dir, "meet");
  const q = join(dir, "q");
  const clock = join(dir, "clock");
  const log = join(dir, "hc.log");
  const terms = join(dir, "terms.json");
  const core = join(dir, "core");
  const config = join(env.XDG_CONFIG_HOME!, "bercail/config.toml");
  const state = join(env.XDG_STATE_HOME!, "bercail/routines");
  Object.assign(env, {
    PATH: `${dir}/bin:/usr/bin:/bin`,
    MEET: meet,
    Q: q,
    CLOCK: clock,
    BERCAIL_ROUTINE_BOOT_WAIT: "0",
    HC_BIN: join(dir, "bin/hc"),
    HC_LOG: log,
  });
  for (const path of [meet, q, join(config, ".."), join(state, "../shep/inbox")]) mkdirSync(path, { recursive: true });
  writeFileSync(config, "");
  stub("op", 'echo "op: no 1Password in tests" >&2\nexit 1');
  for (const name of ["gh", "bd"]) stub(name, "exit 1");
  // date +%s reads $CLOCK once before switching to $CLOCK.then, if present.
  stub(
    "date",
    `if [ "$1" = "+%s" ] && [ -f "$CLOCK" ]; then cat "$CLOCK"; [ ! -f "$CLOCK.then" ] || mv "$CLOCK.then" "$CLOCK"; else exec ${date} "$@"; fi`,
  );
  const script = (path: string, body: string) => writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  // A held query announces its start and waits for release.
  script(
    join(q, "query"),
    `name="$1"
echo ran >>"$MEET/ran.$name"
if [[ -e "$Q/$name.hold" ]]; then
  touch "$MEET/started.$name"
  for _ in $(seq 100); do [[ -e "$MEET/release.$name" ]] && break; sleep 0.1; done
fi
[[ ! -e "$Q/$name.out" ]] || cat "$Q/$name.out"`,
  );
  // hc logs argv. A kill removes the terminal; server and machine report
  // the local and backend core versions independently.
  writeJson(terms, []);
  script(
    env.HC_BIN!,
    `printf '%s\\n' "$*" >>"${log}"
case "$1" in
  ls) jq -c '{terminals: .}' "${terms}" ;;
  run) ;;
  server) [[ -f "${core}" ]] && printf '{"version":"%s"}\\n' "$(cat "${core}")" ;;
  machine) [[ -f "${core}.box" ]] && printf '{"machines":[{"name":"box","state":"connected","version":"%s"}]}\\n' "$(cat "${core}.box")" ;;
  kill) jq -c --arg a "$2" 'map(select(.address != $a))' "${terms}" >"${terms}.new" && mv "${terms}.new" "${terms}" ;;
  *) exit 2 ;;
esac`,
  );
  const live = (address: string) => writeJson(terms, [{ address, name: "bercail-routines", state: "live" }]);
  const calls = () => (existsSync(log) ? read(log) : "");
  const declare = (name: string, schedule = 'every = "1h"') =>
    writeFileSync(config, `[routine.${name}]\ncommand = ["${q}/query", "${name}"]\n${schedule}\n\n`, { flag: "a" });
  const output = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { env, cwd: ROOT, encoding: "utf8" }).replace(/\n+$/, "");
  const stdout = (...args: string[]) => output(cli, ...args);
  const merged = (...args: string[]) => run(args, { cwd: ROOT });
  // Even before taking its lock, a detached run holds loop.log. Its query
  // has its own group and pipes, but runs from this case's private HOME.
  ctx.onTestFinished(async ({ task }) => {
    const file = join(state, "loop.log");
    if (task.result?.state !== "fail" || !existsSync(file)) return;
    const idle = () => expect(merged("fuser", file, shell.home).status).toBe(1);
    // TERM lets the runner stop and reap the query group before we escalate.
    merged("fuser", "-kw", "-TERM", file);
    try {
      await vi.waitFor(idle, { timeout: 5000 });
    } catch {
      merged("fuser", "-kw", "-KILL", file);
      merged("fuser", "-k", "-KILL", shell.home);
      await vi.waitFor(idle, { timeout: 3000 });
    }
  });
  return { ...shell, state, meet, q, clock, config, core, terms, log, live, calls, declare, output, stdout, merged };
}

function schedule(ctx: TestContext, when?: string) {
  const fixture = loop(ctx);
  const { state, meet, q, clock, declare, merged, output } = fixture;
  declare("a", when);
  const at = (epoch: number, then?: number) => {
    writeFileSync(clock, String(epoch));
    if (then !== undefined) writeFileSync(`${clock}.then`, String(then));
  };
  at(now);
  const tick = (...vars: string[]) => output("env", ...vars, cli, "routine", "tick");
  const ran = () => lines(join(meet, "ran.a"));
  const a = join(state, "a");
  const runs = join(a, "runs.jsonl");
  const saved = () => json(join(a, "state.json"));
  const due = (epoch: number) => {
    mkdirSync(a, { recursive: true });
    writeJson(join(a, "state.json"), { next_due: epoch });
  };
  const lock = (file: string) => merged("flock", "-n", join(state, file), "true").status;
  const unlocked = (file = "a/lock") => wait(() => expect(lock(file), file).toBe(0));
  // A run appends its line before it releases the lock.
  const awaitRun = async (n: number, name = "a") => {
    await wait(() => expect(lines(join(state, name, "runs.jsonl"))).toBeGreaterThanOrEqual(n));
    await unlocked(`${name}/lock`);
  };
  const release = (name = "a") => writeFileSync(join(meet, `release.${name}`), "");
  const hold = (name = "a") => {
    writeFileSync(join(q, `${name}.hold`), "");
    ctx.onTestFinished(() => release(name));
  };
  const started = (name = "a") => wait(() => expect(existsSync(join(meet, `started.${name}`))).toBe(true));
  // The tick's private entry, in the foreground so we can replay a stale decision.
  const entry = 'source "$ROOT/lib/common.sh"; exec_compiled routine run -- "$ROOT/lib/routine" "$@"';
  const slot = (epoch: number) => ["-c", entry, "_", "a", String(epoch)];
  const slotRun = (epoch: number) => output("bash", ...slot(epoch));
  const queries = { ran, hold, started, release };
  return { ...fixture, ...queries, a, at, tick, runs, saved, due, lock, unlocked, awaitRun, slot, slotRun };
}

posixOnly("a busy tick or a failed heartbeat starts nothing and leaves the first due unwritten", (ctx) => {
  const { state, ran, merged } = schedule(ctx);
  mkdirSync(join(state, "tick.json"), { recursive: true });
  const busy = merged("flock", "-n", join(state, ".tick.lock"), cli, "routine", "tick");
  expect(busy.status, busy.output).toBe(0);
  expect(busy.output.replace(/\n+$/, "")).toBe("a tick is running already");
  const failed = merged(cli, "routine", "tick");
  expect(failed.status, failed.output).toBe(1);
  expect(failed.output).toMatch(/cannot write [\s\S]*tick\.json, so no routine starts/);
  expect(existsSync(join(state, "a"))).toBe(false);
  expect(ran()).toBe(0);
});

posixOnly("a due routine runs once: a second tick at the same time starts nothing", async (ctx) => {
  const { tick, ran, saved, awaitRun } = schedule(ctx);
  expect(tick()).toContain("a: started");
  await awaitRun(1);
  expect(tick()).not.toContain("started");
  expect(ran()).toBe(1);
  expect(saved().next_due).toBe(now + 3600);
});

posixOnly("an every routine runs again that long after its last start, by the wall clock", async (ctx) => {
  const { at, tick, ran, runs, awaitRun, merged } = schedule(ctx);
  tick();
  await awaitRun(1);
  at(now + 3599);
  tick();
  expect(ran()).toBe(1);
  at(now + 3600);
  tick();
  await awaitRun(2);
  expect(ran()).toBe(2);
  const due = merged("jq", "-r", ".due", runs);
  expect(due.status, due.output).toBe(0);
  expect(due.output.replace(/\n+$/, "").split("\n").at(-1)).toBe("2027-01-15T09:00:00Z");
});

posixOnly(
  "an overdue routine runs once after a clock jump, however many slots it missed, for its first missed slot",
  async (ctx) => {
    const { at, tick, ran, saved, awaitRun } = schedule(ctx);
    tick();
    await awaitRun(1);
    at(now + 5 * 3600 + 120);
    tick();
    await awaitRun(2);
    tick();
    expect(ran()).toBe(2);
    expect(saved().next_due).toBe(now + 6 * 3600 + 120);
    expect(saved().slot).toBe(now + 3600);
  },
);

posixOnly("an at routine waits for its next slot, and after days away runs once", async (ctx) => {
  const { at, tick, ran, saved, awaitRun } = schedule(ctx, 'at = "07:30"');
  at(monday - 600);
  tick();
  expect(ran()).toBe(0);
  expect(saved().next_due).toBe(monday);
  at(monday + 3 * 86400 + 5400);
  tick();
  await awaitRun(1);
  tick();
  expect(ran()).toBe(1);
  expect(saved().next_due).toBe(Date.parse("2026-11-27T07:30:00Z") / 1000);
});

posixOnly("a routine still running is skipped quietly: no second run and no run line", async (ctx) => {
  const { hold, tick, started, at, release, awaitRun, ran, runs } = schedule(ctx);
  hold();
  tick();
  await started();
  at(now + 7200);
  expect(tick()).not.toContain("started");
  release();
  await awaitRun(1);
  expect(ran()).toBe(1);
  expect(lines(runs)).toBe(1);
});

posixOnly("with 2 routines running, a third due one waits for a free slot without a run line", async (ctx) => {
  const { declare, hold, tick, started, state, release, awaitRun } = schedule(ctx);
  declare("b");
  declare("c");
  hold();
  hold("b");
  const first = tick();
  await started();
  await started("b");
  expect(first).toContain("a: started");
  expect(first).toContain("b: started");
  expect(first).not.toContain("c: started");
  expect(tick()).not.toContain("c: started");
  expect(lines(join(state, "c/runs.jsonl"))).toBe(0);
  release();
  await awaitRun(1);
  expect(tick()).toContain("c: started");
  await awaitRun(1, "c");
  release("b");
  await awaitRun(1, "b");
});

posixOnly("a paused routine is not run, and its waiting event goes to Shep's inbox once there is one", async (ctx) => {
  const { a, state, tick, ran, runs, saved, stdout, awaitRun } = schedule(ctx);
  const inbox = join(state, "../shep/inbox");
  const sent = join(inbox, "routine_a_20261123T073000Z.json");
  rmSync(inbox, { recursive: true });
  mkdirSync(a, { recursive: true });
  const event = {
    source: "bercail",
    schema: "bercail.routine/v1",
    kind: "routine",
    sink: "shep",
    event_id: "routine:a:20261123T073000Z",
    routine: "a",
    outcome: "paused",
  };
  writeJson(join(a, "state.json"), { next_due: 1700000000, failures: 3, paused: true, sent: {}, outbox: [event] });
  tick();
  expect(ran()).toBe(0);
  expect(lines(runs)).toBe(0);
  expect(saved().outbox).toHaveLength(1);
  mkdirSync(inbox);
  tick();
  expect(statSync(sent, { throwIfNoEntry: false })?.isFile()).toBe(true);
  expect(saved().outbox).toHaveLength(0);
  stdout("routine", "resume", "a");
  tick();
  await awaitRun(1);
  expect(ran()).toBe(1);
});

const noState = `NODE_OPTIONS=--import="${ROOT}/tests/routine_no_state.mjs"`;

posixOnly(
  "a run that could not write its state is not retried every tick, only after 15 minutes, for the same slot",
  async (ctx) => {
    const { due, output, ran, unlocked, at, tick, runs, saved, awaitRun } = schedule(ctx);
    due(now - 1000);
    tick(noState);
    await wait(() => expect(ran()).toBeGreaterThanOrEqual(1));
    await unlocked();
    at(now + 60);
    expect(tick()).not.toContain("started");
    at(now + 899);
    expect(tick()).not.toContain("started");
    expect(ran()).toBe(1);
    expect(lines(runs)).toBe(1);
    expect(saved().next_due).toBe(now - 1000);
    at(now + 900);
    expect(tick()).toContain("a: started");
    await awaitRun(2);
    expect(saved()).toMatchObject({ next_due: now + 900 + 3600, slot: now - 1000 });
    expect(output("jq", "-rs", "map(.due) | unique | length", runs)).toBe("1");
  },
);

posixOnly(
  "two runs a tick started for one slot: when the first cannot write its state, the second waits and keeps its stamp",
  async (ctx) => {
    const { a, at, due, merged, output, slot, slotRun, ran, tick, awaitRun, saved } = schedule(ctx);
    at(now + 1);
    due(now);
    const first = merged("env", noState, "bash", ...slot(now));
    expect(first.status, first.output).toBe(1);
    const tried = () => output("jq", "-c", ".", join(a, "tried.json"));
    const stamp = JSON.stringify({ due: now, at: now + 1 });
    expect(tried()).toBe(stamp);
    // The second started a second earlier but took the lock after the first.
    at(now, now + 1);
    expect(slotRun(now)).toMatch(/^a: skipped \(tried\): /);
    expect(ran()).toBe(1);
    expect(tried()).toBe(stamp);
    at(now + 1 + 900);
    expect(tick()).toContain("a: started");
    await awaitRun(3);
    expect(ran()).toBe(2);
    expect(saved().slot).toBe(now);
  },
);

posixOnly("an every routine that never ran has its first due written before its run starts", async (ctx) => {
  const { hold, tick, started, saved, release, awaitRun } = schedule(ctx);
  hold();
  tick();
  await started();
  expect(saved().next_due).toBe(now);
  release();
  await awaitRun(1);
  expect(saved()).toMatchObject({ slot: now, next_due: now + 3600 });
});

posixOnly("a run by hand meets the slot that was due, so a stale scheduled run for it is skipped as done", (ctx) => {
  const { due, stdout, saved, slotRun, ran } = schedule(ctx);
  due(now - 100);
  stdout("routine", "run", "a");
  expect(saved()).toMatchObject({ slot: now - 100, next_due: now + 3600 });
  expect(slotRun(now - 100)).toMatch(/^a: skipped \(done\): /);
  expect(ran()).toBe(1);
});

posixOnly(
  "a clock that went back behind the last slot met strands nothing: next_due comes after that slot",
  async (ctx) => {
    const { due, at, tick, awaitRun, saved, stdout, ran } = schedule(ctx);
    due(now);
    tick();
    await awaitRun(1);
    expect(saved()).toMatchObject({ slot: now, next_due: now + 3600 });
    at(now - 7200);
    stdout("routine", "run", "a");
    expect(saved()).toMatchObject({ slot: now, next_due: now + 3600 });
    at(now + 3600);
    tick();
    await awaitRun(3);
    expect(ran()).toBe(3);
    expect(saved().slot).toBe(now + 3600);
  },
);

posixOnly(
  "a slot the run's own clock says is ahead is skipped as early and stays due, for a run in its window",
  async (ctx) => {
    const { due, at, tick, awaitRun, runs, ran, saved, stdout, q, output } = schedule(ctx, 'at = "07:30"');
    due(monday);
    at(monday, monday - 7200);
    tick();
    await awaitRun(1);
    expect(output("jq", "-r", ".reason", runs)).toBe("early");
    expect(ran()).toBe(0);
    expect(saved().next_due).toBe(monday);
    for (const verb of ["pause", "run", "resume"]) stdout("routine", verb, "a");
    at(monday);
    writeFileSync(join(q, "a.out"), '{"key":"k","title":"found at 07:30"}\n');
    expect(tick()).toContain("a: started");
    await awaitRun(3);
    expect(ran()).toBe(1);
    const journal = read(runs).replace(/\n$/, "").split("\n");
    expect(journal.at(-1)?.trim()).toBeTruthy();
    expect(journal.map((line) => JSON.parse(line)).at(-1).outcome).toBe("emitted");
  },
);

posixOnly(
  "a query that ran but could not write its run line waits 15 minutes too, after an early skip",
  async (ctx) => {
    const { a, due, at, slotRun, q, tick, ran, unlocked, runs, saved, awaitRun } = schedule(ctx);
    due(now);
    at(now - 7200);
    slotRun(now);
    at(now);
    writeFileSync(join(q, "a.out"), '{"key":"k","title":"K"}\n');
    // A file in place of the outputs directory stops the run before its line.
    const outputs = join(a, "outputs");
    writeFileSync(outputs, "");
    tick();
    await wait(() => expect(ran()).toBeGreaterThanOrEqual(1));
    await unlocked();
    expect(lines(runs)).toBe(1);
    expect(saved().next_due).toBe(now);
    at(now + 60);
    expect(tick()).not.toContain("started");
    rmSync(outputs);
    at(now + 900);
    expect(tick()).toContain("a: started");
    await awaitRun(2);
    expect(ran()).toBe(2);
  },
);

posixOnly("a run goes by the clock once it holds its locks: back to before its slot, it is early", (ctx) => {
  const { a, due, at, slotRun, ran, saved } = schedule(ctx, 'at = "07:30"');
  due(monday);
  at(monday, monday - 7200);
  expect(slotRun(monday)).toMatch(/^a: skipped \(early\): /);
  expect(ran()).toBe(0);
  expect(saved().next_due).toBe(monday);
  expect(existsSync(join(a, "tried.json"))).toBe(false);
});

posixOnly("a run goes by the clock once it holds its locks: three hours on, it is due an hour after that", (ctx) => {
  const { a, due, at, slotRun, saved, tick, ran } = schedule(ctx);
  due(now);
  at(now, now + 3 * 3600);
  slotRun(now);
  expect(saved().next_due).toBe(now + 4 * 3600);
  expect(json(join(a, "tried.json")).at).toBe(now + 3 * 3600);
  expect(tick()).not.toContain("started");
  expect(ran()).toBe(1);
});

posixOnly("a try stamped after now, from before the clock went back, does not hold a run back", async (ctx) => {
  const { a, due, at, tick, awaitRun } = schedule(ctx);
  due(1799500000);
  writeJson(join(a, "tried.json"), { due: 1799500000, at: now });
  at(1799700000);
  expect(tick()).toContain("a: started");
  await awaitRun(1);
});

posixOnly("the first tick after a boot waits 5 minutes", async (ctx) => {
  const { ran, runs, tick, awaitRun } = schedule(ctx);
  expect(tick("BERCAIL_ROUTINE_BOOT_WAIT=999999999")).toContain("booted");
  expect(ran()).toBe(0);
  expect(existsSync(runs)).toBe(false);
  expect(tick()).toContain("a: started");
  await awaitRun(1);
});

posixOnly("an invalid routine is left out of the tick, and the others still run", async (ctx) => {
  const { config, merged, awaitRun } = schedule(ctx);
  writeFileSync(config, '[routine.bad]\ncommand = ["true"]\n\n' + read(config));
  const result = merged(cli, "routine", "tick");
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain("a: started");
  expect(result.output).not.toContain("bad: started");
  await awaitRun(1);
});

posixOnly(
  "one loop per machine: a second loop refuses while the first runs, and shep status says when it ticked",
  async (ctx) => {
    const { hold, start, stdout, state, started, unlocked, merged, lock, release, awaitRun } = schedule(ctx);
    const status = () =>
      stdout("shep", "status")
        .match(/^routine loop: .*$/gm)
        ?.join("\n");
    expect(status()).toMatch(/^routine loop: not running \(never ticked\); /);
    hold();
    const child = start(["bash", "-c", 'cd "$ROOT"; exec bin/bercail routine loop >"$MEET/loop.out" 2>&1']);
    await wait(() => expect(statSync(join(state, "tick.json")).isFile()).toBe(true));
    await started();
    await unlocked(".tick.lock");
    const second = merged(cli, "routine", "loop");
    expect(second.status, second.output).toBe(1);
    expect(second.output).toContain("already running");
    expect(status()).toBe("routine loop: running, last tick 2027-01-15 08:00");
    // A terminal restart stops the loop's group, not a run it started.
    process.kill(-child.pid!, "SIGTERM");
    await once(child, "exit");
    await unlocked(".loop.lock");
    expect(lock("a/lock")).toBe(1);
    release();
    await awaitRun(1);
    await wait(() => expect(read(join(state, "loop.log"))).toMatch(/^a: skipped \(quiet\)/m));
    expect(status()).toMatch(/^routine loop: not running \(last tick .*\); /);
  },
);

posixOnly(
  "the loop asks Herdr to bring it back as it was started, from HOME, signed with its terminal's token, which its runs never get",
  async (ctx) => {
    const { need, q, config, env, meet, start, merged } = loop(ctx);
    need(ctx, "script", "base64");
    writeFileSync(
      join(q, "token"),
      `#!/bin/sh
case "$(env)" in *tok-7577*) echo got ;; *) echo none ;; esac >>"$MEET/token"
echo "\${token-unset}" >>"$MEET/token"
`,
      { mode: 0o755 },
    );
    writeFileSync(config, `[routine.a]\ncommand = ["${q}/token"]\nevery = "1h"\n`);
    Object.assign(env, { SHELL: "/bin/bash", OSC7577_TOKEN: "tok-7577" });
    const tty = join(meet, "tty");
    const command = 'exec "$ROOT/bin/bercail" routine loop';
    const launch = `cd "$ROOT"; echo $$ >"$MEET/pid"; ${command}`;
    const child = start(["env", "token=planted", "script", "-qfc", launch, tty]);
    // script owns the pty; forward termination to its session before reaping it.
    ctx.onTestFinished(async () => {
      if (child.kill()) await once(child, "exit");
    });
    const token = join(meet, "token");
    await wait(() => expect(lines(token)).toBe(2));
    expect(read(token)).toBe("none\nplanted\n");
    // oxlint-disable-next-line no-control-regex -- OSC 7577 is framed by ESC ] and BEL.
    const reports = [...read(tty).matchAll(/\x1b\]7577;([^\x07\x1b]*)\x07/g)];
    expect(reports).toHaveLength(1);
    const body = reports[0][1];
    const fields = /^pid=(\d+):time=(\d+):argv=([A-Za-z0-9+/=,]+):cwd=([A-Za-z0-9+/=]+):mac=([a-f0-9]+)$/.exec(body)!;
    expect(fields, body).not.toBeNull();
    const [, pid, time, argv, cwd, mac] = fields;
    const signed = `${body.split(":mac=")[0]}:tok-7577`;
    expect(mac).toBe(createHash("sha256").update(signed).digest("hex"));
    expect(pid).toBe(read(join(meet, "pid")).trim());
    const seconds = Math.floor(Date.now() / 1000);
    expect(Number(time)).toBeGreaterThanOrEqual(seconds - 60);
    expect(Number(time)).toBeLessThanOrEqual(seconds);
    const decode = (value: string) => execFileSync("base64", ["-d"], { env, input: value, encoding: "utf8" });
    expect(decode(cwd)).toBe(env.HOME);
    expect(argv.split(",").map(decode)).toEqual(["bash", "-lc", expect.stringMatching(/; exec bercail routine loop$/)]);
    const second = merged("script", "-qec", command, "/dev/null");
    expect(second.status, second.output).toBe(1);
    expect(second.output).toContain("already running");
    expect(second.output).not.toContain("]7577;");
  },
);

posixOnly("the board gets one line, only when a routine failed or is paused", (ctx) => {
  const { declare, state, stdout } = loop(ctx);
  for (const name of ["a", "b", "c"]) declare(name);
  const board = () => stdout("shep", "board-routines");
  expect(board()).toBe("");
  for (const name of ["a", "b"]) mkdirSync(join(state, name), { recursive: true });
  writeJson(join(state, "b/state.json"), { failures: 1, paused: false });
  const failure = "b failed 1 time in a row (bercail routine show b)";
  expect(board()).toBe(`Routines: ${failure}`);
  writeJson(join(state, "a/state.json"), { failures: 3, paused: true });
  writeJson(join(state, "b/state.json"), { failures: 1, paused: false });
  expect(board()).toBe(
    `Routines: a is paused after 3 failures in a row (bercail routine resume a once it is fixed); ${failure}`,
  );
});

posixOnly("the compiled public entry rejects private verbs, scheduled slots and extra words", (ctx) => {
  const { live, merged, calls, state } = loop(ctx);
  live("t9");
  const entry = 'source "$ROOT/lib/common.sh"; exec_compiled routine -- "$ROOT/lib/routine" "$@"';
  const privateVerbs = ["enabled deps", "restart", "board", "query issues a"];
  for (const args of ["", ...privateVerbs, "run", "run a 123", "tick --version", "loop extra", "start extra"]) {
    const result = merged("bash", "-c", entry, "_", ...args.split(" ").filter(Boolean));
    expect(result.status, `${args}: ${result.output}`).toBe(2);
    expect(result.output).toMatch(/^error: usage: bercail routine list /);
  }
  expect(calls()).toBe("");
  expect(existsSync(join(state, "tick.json"))).toBe(false);
});

posixOnly(
  "the loop starts as the hidden terminal bercail-routines once, on the backend when there is one, kept where that core resumes it",
  (ctx) => {
    const { core, config, stdout, calls, terms, live, log } = loop(ctx);
    const start = () => stdout("routine", "start");
    const started = (flags: string) =>
      expect(calls()).toMatch(
        new RegExp(`^run --bg --no-parent --no-notify --rm ${flags}--name bercail-routines `, "m"),
      );
    writeFileSync(core, "0.1.23\n");
    start();
    expect(calls().match(/^run /gm)).toHaveLength(1);
    expect(calls()).toMatch(
      /^run --bg --no-parent --no-notify --rm --keep --name bercail-routines --label bercail.role=routines bash -lc .*exec bercail routine loop$/m,
    );
    live("t9");
    writeFileSync(log, "");
    start();
    expect(calls()).not.toMatch(/^run /m);
    // An older core would bring a bare shell back under the loop's name: not kept.
    writeJson(terms, []);
    writeFileSync(core, "0.1.22\n");
    start();
    started("");
    // A client: the backend's loop is the one. Its core decides.
    writeFileSync(config, '[herdr]\nbackend = "box"\n');
    writeFileSync(core, "0.1.23\n");
    writeFileSync(`${core}.box`, "0.1.22\n");
    start();
    started("--on box ");
    writeFileSync(`${core}.box`, "0.1.23\n");
    start();
    started("--keep --on box ");
    live("box/t9");
    writeFileSync(log, "");
    start();
    expect(calls()).not.toMatch(/^run /m);
  },
);

const restart = 'source "$1/common.sh"; source "$1/routine.sh"; routine_restart_loop';

posixOnly("an update restarts a live loop, and starts none where there was none", (ctx) => {
  const { merged, live, calls } = loop(ctx);
  const update = () => merged("bash", "-c", restart, "_", join(ROOT, "lib"));
  const first = update();
  expect(first.status, first.output).toBe(0);
  expect(calls()).not.toMatch(/^(run|kill) /m);
  live("t9");
  const second = update();
  expect(second.status, second.output).toBe(0);
  expect(calls().match(/^(?:kill|run) [^ \n]+/gm)).toEqual(["kill t9", "run --bg"]);
  expect(second.output.replace(/\n+$/, "")).toBe("restarted the routine loop (hc terminal bercail-routines)");
});

posixOnly("an update goes on when it has no compiled bercail to restart the loop with, and says so", (ctx) => {
  const { dir, merged, live, calls } = loop(ctx);
  const lib = join(dir, "tree/lib");
  mkdirSync(lib, { recursive: true });
  for (const file of ["common.sh", "routine.sh"]) copyFileSync(join(ROOT, "lib", file), join(lib, file));
  live("t9");
  const result = merged("bash", "-euc", `${restart}; echo went on`, "_", lib);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toMatch(/needs the compiled bercail[\s\S]*went on/);
  expect(calls()).not.toMatch(/^kill /m);
});
