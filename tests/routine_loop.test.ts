// The scheduler through bin/bercail, with the real runner and locks. Only
// the clock, query and hc stand in for the ones a live loop would use.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const posixOnly = it.skipIf(process.platform === "win32");
const cli = join(ROOT, "bin/bercail");
const read = (path: string) => readFileSync(path, "utf8");
const now = 1800000000;

function loop(ctx: TestContext) {
  const { dir, env, need, needNode, run, stub } = isolate();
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
  const stdout = (...args: string[]) =>
    execFileSync(cli, args, { env, cwd: ROOT, encoding: "utf8" }).replace(/\n+$/, "");
  const merged = (...args: string[]) => run(args, { cwd: ROOT });
  return { dir, state, meet, clock, config, core, terms, log, live, calls, declare, stdout, merged };
}

function schedule(ctx: TestContext, when?: string) {
  const { state, meet, clock, declare, stdout, merged } = loop(ctx);
  declare("a", when);
  const at = (epoch: number) => writeFileSync(clock, String(epoch));
  at(now);
  const tick = () => stdout("routine", "tick");
  const lines = (path: string) => (existsSync(path) ? read(path).split("\n").length - 1 : 0);
  const ran = () => lines(join(meet, "ran.a"));
  const runs = join(state, "a/runs.jsonl");
  const saved = () => json(join(state, "a/state.json"));
  // A run appends its line before it releases the lock.
  const awaitRun = async (n: number) => {
    await vi.waitFor(() => expect(lines(runs)).toBeGreaterThanOrEqual(n), { timeout: 10000 });
    const unlocked = () => merged("flock", "-n", join(state, "a/lock"), "true").status;
    await vi.waitFor(() => expect(unlocked()).toBe(0), { timeout: 10000 });
  };
  return { state, at, tick, ran, runs, saved, awaitRun, merged };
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
  const monday = Date.parse("2026-11-23T07:30:00Z") / 1000;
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
