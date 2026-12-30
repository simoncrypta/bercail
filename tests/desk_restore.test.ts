// bercail desk restore (src/commands/desk.ts) and its plan (restorePlan,
// src/desk/resume.ts): which desks a reboot took come back, the line typed into
// each, and why each other one stays a shell; --dry-run lists the same. In
// process with a private HOME and stand-ins first on PATH: hc lists and gets
// terms/NAME.json and logs what it is sent, journalctl names the shutdown, ps
// lists ps-args. compiled.bats checks that bin/bercail forwards to it.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import * as PlatformError from "effect/PlatformError";
import { TestClock, TestConsole } from "effect/testing";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { applyClaim, applyDesk, sessionIDs } from "../config/pi/extensions/bercail-desk.ts";
import deps from "../lib/deps.json" with { type: "json" };
import { jqLine, jqRead, restorePlan } from "../src/desk/resume.ts";
import { Proc } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

// The stand-ins are bash scripts, and a claim names a process by its /proc start time.
const linuxOnly = it.effect.skipIf(process.platform !== "linux");

const ROOT = join(import.meta.dirname, "..");
const MIN = deps.find((dep) => dep.name === "pi")?.min ?? "";
const SHUTDOWN = 1_000_000;
const FRESH = SHUTDOWN - 60;

let dir: string;
let now: number;
const bin = () => join(dir, "bin");
const terms = () => join(dir, "terms");
const records = () => join(dir, "state/bercail/desk-sessions");
const claims = () => join(dir, "run/bercail/open-sessions");
const deskPi = () => join(dir, "desk-pi/pi");

// hc: ls lists terms/*.json, or answers what the file ls holds; get prints
// one (3 when there is none), and both fail while hc-down is there; send
// types, and fails while send-fails is there; events end after a second, by
// when a desk agent's Pi has gone. Every call is logged.
const HC = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$HC_LOG"
[[ ! -f "$TERMS/../hc-down" ]] || exit 1
shopt -s nullglob
case "$1" in
  ls) [[ ! -f "$TERMS/../ls" ]] || exec cat "$TERMS/../ls"
    files=("$TERMS"/*.json); jq -cn '{terminals: [inputs | {address, state}]}' "${"$"}{files[@]}" ;;
  get) [[ -f "$TERMS/$2.json" ]] || exit 3
    # A get after the first finds the terminal as after-NAME.json has it, once.
    [[ ! -f "$TERMS/../after-$2.json" || ! -f "$TERMS/../got-$2" ]] || mv "$TERMS/../after-$2.json" "$TERMS/$2.json"
    : >"$TERMS/../got-$2"; cat "$TERMS/$2.json" ;;
  send) [[ ! -f "$TERMS/../send-fails" ]] || { echo "hc: no such pane" >&2; exit 1; } ;;
  events) sleep 1; exit 1 ;;
  *) exit 1 ;;
esac
`;

// A pi that answers --version with VERSION.
const fakePi = (path: string, version: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n[ "$1" != --version ] || echo ${version}\n`, { mode: 0o755 });
};

const bare = {
  state: "live",
  reason: null,
  reported: false,
  pid: 7,
  argv: ["/usr/bin/bash"],
  foreground: { name: "bash", pid: 7, argv: ["/usr/bin/bash"] },
  labels: { "bercail.role": "agent", "bercail.space": "sp1" },
};
const running = {
  ...bare,
  reported: true,
  pid: 9,
  argv: ["bercail-desk-agent"],
  foreground: { name: "pi", pid: 9, argv: ["pi"] },
};
const busy = { ...bare, foreground: { name: "vim", pid: 11 } };
const inner = { ...bare, reported: true };
const parked = { ...bare, reason: "stopped_by_restart", foreground: null, pid: null };
const starting = { ...bare, foreground: null };
const finished = { ...bare, state: "finished", reason: "exited" };
const plain = { ...bare, labels: {} };
const sibling = { ...bare, labels: { "bercail.role": "bstack-builder", "bercail.space": "sp1" } };
const working = {
  ...running,
  labels: { "bercail.role": "bstack-judge", "bercail.space": "sp1" },
  foreground: { name: "pi", pid: 12 },
  records: { "0199-judge": { app: "pi", state: "working" } },
};
const held = { ...running, labels: {}, records: { ses_a: { app: "pi", state: "idle" } } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-restore-"));
  for (const path of [bin(), terms(), records(), join(dir, "home/.local/share/bercail/pi")]) {
    mkdirSync(path, { recursive: true });
  }
  symlinkSync(join(ROOT, "lib"), join(dir, "lib"));
  mkdirSync(join(dir, "run"), { mode: 0o700 });
  writeFileSync(join(dir, "home/.local/share/bercail/pi/lead.json"), '["pi"]\n');
  // The desk agent starts no Pi without the guard bercail update puts here.
  mkdirSync(join(dir, "home/.local/share/bercail/pi/extensions"));
  writeFileSync(join(dir, "home/.local/share/bercail/pi/extensions/guard.ts"), "");
  writeFileSync(join(bin(), "hc"), HC, { mode: 0o755 });
  now = Math.floor(Date.now() / 1000);
  writeFileSync(
    join(bin(), "journalctl"),
    `#!/usr/bin/env bash\nprintf '%s.612821 omarchy systemd[1]: Unmounted.\\n' ${now}\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin(), "ps"),
    `#!/usr/bin/env bash\n[[ "$*" == "-eo args=" ]] || exit 2\ncat "${dir}/ps-args" 2>/dev/null || true\n`,
    { mode: 0o755 },
  );
  fakePi(deskPi(), "99.0.0");
  vi.stubEnv("HOME", join(dir, "home"));
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "run"));
  vi.stubEnv("PATH", `${bin()}:${dirname(process.execPath)}:/usr/bin:/bin`);
  vi.stubEnv("HC_BIN", join(bin(), "hc"));
  vi.stubEnv("HC_LOG", join(dir, "hc.log"));
  vi.stubEnv("TERMS", terms());
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// Node's FileSystem with /proc/stat gone, as if this system had none.
const statGone = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const gone = (method: string) =>
      Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "test", method }));
    return {
      ...fs,
      readFile: (path: string) => (path === "/proc/stat" ? gone("readFile") : fs.readFile(path)),
      readFileString: (path: string, encoding?: string) =>
        path === "/proc/stat" ? gone("readFileString") : fs.readFileString(path, encoding),
    };
  }),
).pipe(Layer.provide(NodeServices.layer));

// The children bercail runs now, through Proc: the clock below waits for them.
let children = 0;
const counted = Layer.effect(
  Proc,
  Effect.gen(function* () {
    const proc = yield* Proc;
    return {
      ...proc,
      run: (...args: Parameters<typeof proc.run>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => children++),
          () => proc.run(...args),
          () => Effect.sync(() => children--),
        ),
    };
  }),
);

const layers = (stat: boolean) =>
  counted.pipe(
    Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
    Layer.provideMerge(stat ? NodeServices.layer : Layer.merge(NodeServices.layer, statGone)),
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
    ),
  );

// The command in this process and the lines this run printed.
const run = (words: Array<string>, stat = true) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* Effect.exit(runCli(["desk", "restore", ...words]));
    return {
      ok: Exit.isSuccess(exit),
      stdout: (yield* TestConsole.logLines).slice(out),
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(Effect.provide(layers(stat)));
const restore = (...words: Array<string>) => run(words);
const dry = () => restore("--dry-run");
const listed = (...stdout: Array<string>) => ({ ok: true, stdout, stderr: [] });
const leftAlone = (why: string) => ({ ok: false, stdout: [], stderr: [`warning: ${why}: desks left alone`] });

// The clock: the next pending sleep wakes at once, but never while a child
// runs. A child's time limit is a sleep too, and a child slowed by a loaded
// machine is not one that hangs.
const ticking = Effect.gen(function* () {
  for (;;) {
    const { timestamp, sleeps } = yield* TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe()));
    const next = sleeps[0]?.[0];
    if (next !== undefined && children === 0) {
      yield* TestClock.adjust(next - timestamp);
    }
    yield* TestClock.withLive(Effect.sleep("5 millis"));
  }
}).pipe(Effect.forkChild);

// A live restore, on the clock above, and the lines it printed.
const live = () =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const clock = yield* ticking;
    const exit = yield* Effect.exit(runCli(["desk", "restore"]));
    yield* Fiber.interrupt(clock);
    return {
      ok: Exit.isSuccess(exit),
      stdout: (yield* TestConsole.logLines).slice(out),
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(Effect.provide(layers(true)));

const terminal = (address: string, t: unknown) =>
  writeFileSync(join(terms(), `${address}.json`), JSON.stringify({ ...(t as object), address }));

// A record AGE seconds older than the shutdown, for SESSION, on PI (the desk's own by default).
const putRecord = (address: string, session: string, age: number, pi = deskPi(), extra: object = {}) => {
  const file = join(records(), `${address}.json`);
  writeFileSync(
    file,
    JSON.stringify({ address, session, harness: "pi", pi, cwd: dir, issue: "x-1", space: "sp1", args: [], ...extra }),
  );
  utimesSync(file, now - age, now - age);
};

// What the state, the run dir and the records hold, to show a dry run changed nothing.
const snapshot = () => {
  const walk = (path: string): Array<string> =>
    readdirSync(path, { withFileTypes: true }).flatMap((e) => {
      const p = join(path, e.name);
      return e.isDirectory() ? [p, ...walk(p)] : [`${p} ${statSync(p).mtimeMs} ${readFileSync(p, "utf8")}`];
    });
  return [...walk(join(dir, "state")), ...walk(join(dir, "run"))];
};
// The same, but for the lock file a live restore opens.
const kept = () => snapshot().filter((line) => !line.includes("/bercail-desk-restore.lock"));
const sends = () =>
  existsSync(join(dir, "hc.log"))
    ? readFileSync(join(dir, "hc.log"), "utf8")
        .split("\n")
        .filter((line) => !/^(ls|get) /.test(line) && line !== "")
    : [];

// --- the plan, from facts alone ---

const record = (session: string | null, harness = "pi", space = "sp1") => ({
  session,
  harness,
  space,
  cwd: "/w",
  issue: "x-1",
  args: [] as Array<unknown>,
});
const fact = (
  address: string,
  r: unknown,
  mtime: number,
  t: unknown,
  cwd_exists = true,
  in_ps = false,
  open_sessions: Array<string> = [],
) => ({ address, record: r, mtime, terminal: t, cwd_exists, in_ps, open_sessions });
const verdict = (...facts: Array<ReturnType<typeof fact>>) =>
  Effect.runSync(restorePlan(facts, SHUTDOWN))
    .map((row) => `${row.address} ${row.action} ${row.why}`)
    .join("\n");
const one = (...args: Parameters<typeof fact> extends [string, ...infer R] ? R : never) => verdict(fact("t1", ...args));

it("only a record written in the ten minutes before the shutdown comes back", () => {
  expect(one(record("ses_a"), FRESH, bare), "written just before the shutdown").toBe("t1 resume ");
  expect(one(record("ses_a"), SHUTDOWN - 600, bare), "exactly at the window's edge").toBe("t1 resume ");
  expect(one(record("ses_a"), SHUTDOWN - 601, bare), "stale by a second").toBe("t1 skip closed before the shutdown");
  expect(one(record("ses_a"), SHUTDOWN - 86_400, bare), "stale by a day").toBe("t1 skip closed before the shutdown");
  expect(one(record("ses_a"), SHUTDOWN + 5000, bare), "this boot, after a core restart").toBe("t1 resume ");
});

it("nothing is typed unless the desk sits at a bare shell", () => {
  expect(one(record("ses_a"), FRESH, running), "an agent is up").toBe("t1 skip already running");
  expect(one(record("ses_a"), FRESH, busy), "the shell is running something").toBe("t1 skip already running");
  expect(one(record("ses_a"), FRESH, inner), "something reports status").toBe("t1 skip already running");
  expect(one(record("ses_a"), FRESH, parked), "parked by a core stop").toBe("t1 wait hc is recovering it");
  expect(one(record("ses_a"), FRESH, starting), "shell not up yet").toBe("t1 wait hc is recovering it");
  expect(one(record("ses_a"), FRESH, null), "terminal removed").toBe("t1 gone terminal ended");
  expect(one(record("ses_a"), FRESH, finished), "a quit desk stays quit").toBe("t1 gone terminal ended");
  expect(one(record("ses_a"), FRESH, plain), "unlabelled terminal").toBe("t1 skip not a desk");
});

it("a shell is bare only when hc shows it runs no command: Herdr's resume launcher, a script or no argv are running", () => {
  const at = (argv: unknown) => ({ ...bare, foreground: { ...bare.foreground, argv } });
  for (const argv of [
    ["/usr/bin/bash", "-ic", 'exec "$1" __resume "$2" --first', "/usr/bin/bash", "/h", "/f"],
    ["bash", "-c", "x"],
    ["-bash", "-lic", "x"],
    ["bash", "/s/script.sh"],
    [],
    null,
  ]) {
    expect(one(record("ses_a"), FRESH, at(argv)), JSON.stringify(argv)).toBe("t1 skip already running");
  }
  for (const argv of [["-bash"], ["/usr/bin/zsh", "-l"], ["bash", "-i"]]) {
    expect(one(record("ses_a"), FRESH, at(argv)), JSON.stringify(argv)).toBe("t1 resume ");
  }
});

it("a desk without a session, folder or free session stays a shell", () => {
  expect(one(null, 0, bare), "no record").toBe("t1 skip no record: see the desk-restore skill");
  expect(one(record(""), FRESH, bare), "never reached a turn").toBe("t1 skip no session yet");
  expect(one(record("ses_a", "pi", "sp2"), FRESH, bare), "wrong space").toBe("t1 skip record is for another space");
  expect(one(record("ses_a", "other"), SHUTDOWN - 86_400, bare), "a pre-Pi record is stale").toBe(
    "t1 skip closed before the shutdown",
  );
  expect(one(record("ses_a"), FRESH, bare, false), "worktree removed").toBe("t1 skip folder is gone: /w");
  expect(one(record("ses_a"), FRESH, bare, true, true), "a process has it").toBe("t1 skip session is open elsewhere");
  expect(
    verdict(fact("t1", record("ses_a"), FRESH, bare), fact("t2", record("ses_a"), FRESH, running)),
    "another desk runs it",
  ).toBe("t1 skip session is open elsewhere\nt2 skip already running");
  expect(
    verdict(fact("t1", record("ses_a"), FRESH, bare), fact("t2", record("ses_a"), FRESH, bare)),
    "two records, one session: one desk",
  ).toBe("t1 resume \nt2 skip session is open elsewhere");
  expect(
    verdict(fact("t1", record("ses_a"), FRESH, bare), fact("t9", null, 0, held)),
    "ordinary terminal records hold the session",
  ).toBe("t1 skip session is open elsewhere");
  expect(one(record("ses_a"), FRESH, bare, true, false, ["ses_a"]), "a live claim holds the session").toBe(
    "t1 skip session is open elsewhere",
  );
});

it("hc siblings are left alone and do not block their desk", () => {
  expect(
    verdict(
      fact("t1", record("0199-pi"), FRESH, bare),
      fact("t2", null, 0, sibling),
      fact("t3", null, 0, { ...sibling, reason: "stopped_by_restart", foreground: null }),
      fact("t4", null, 0, working),
    ),
  ).toBe("t1 resume ");
});

it("a desk whose flags hold an API key is left alone", () => {
  for (const args of [["--api-key", "sk-canary"], ["--api-key=sk-canary"]]) {
    expect(one({ ...record("0199-k"), args }, FRESH, bare), JSON.stringify(args)).toBe(
      "t1 skip its flags hold an API key; start it by hand",
    );
  }
});

// What lib/desk.sh's desk_restore_plan gave on each table below at 187dab55,
// the last bash that had it, given the table as one JSON text: its rows, or
// null where its jq stopped. restorePlan reads the same text as the gather
// reads hc, with jqRead. Identity fields are text here: the gather refuses a
// record whose session or space is not (the dry-run cases below). Where bash's
// jq stopped on a value (labels that are text, a flag or a first word that is
// a number), the port fails too, for every desk.
const BASH_PLANS = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/desk-restore-plan.json"), "utf8")) as Record<
  string,
  unknown
>;

it("the plan is bash's desk_restore_plan's, on a table of facts", () => {
  const r = (session: unknown, extra: object = {}) => ({ ...record(session as string), ...extra });
  const pi = (ok: boolean, note = "") => ({ use: "/p/pi", note, ok });
  const tables: Array<[string, Array<object>]> = [
    [
      "every branch in order",
      [
        fact("a0", r("s0"), FRESH, null),
        fact("a1", r("s1"), FRESH, finished),
        fact("a2", r("s2"), FRESH, plain),
        fact("a3", r("s3"), FRESH, parked),
        fact("a4", r("s4"), FRESH, starting),
        fact("a5", r("s5"), FRESH, busy),
        fact("a6", r("s6"), FRESH, inner),
        fact("a7", null, 0, bare),
        fact("a8", r("s8", { space: "sp2" }), FRESH, bare),
        fact("a9", r(""), FRESH, bare),
        fact("b0", r(null), FRESH, bare),
        fact("b1", r("s11", { args: ["--model", "m", "--api-key=k"] }), FRESH, bare),
        fact("b2", r("s12"), SHUTDOWN - 601, bare),
        fact("b3", r("s13"), FRESH, bare, false),
        { ...fact("b4", r("s14"), FRESH, bare), pi: pi(false, "its pi /p/pi is gone, and …") },
        fact("b5", r("s15"), FRESH, bare, true, true),
        { ...fact("b6", r("s16"), FRESH, bare), pi: pi(true, "its record names no pi; starting /p/pi instead") },
        fact("b7", r("s17"), SHUTDOWN - 600, bare),
      ],
    ],
    [
      "open and taken",
      [
        fact("t1", r("one"), FRESH, bare),
        fact("t2", r("one"), FRESH, bare),
        fact("t3", r("busy-one"), FRESH, running),
        fact("t4", r("busy-one"), FRESH, bare),
        fact("t5", null, 0, { ...held, records: { "ordinary-one": {} } }),
        fact("t6", r("ordinary-one"), FRESH, bare),
        fact("t7", r("claimed"), FRESH, bare, true, false, ["claimed", "x"]),
        fact("t8", r("stale-keys"), FRESH, bare),
        fact("t9", null, 0, { ...parked, records: { "stale-keys": {} } }),
        fact("u0", null, 0, { ...bare, labels: {}, records: { "stale-keys": {} } }),
        fact("u1", r("", { space: "sp1" }), FRESH, running),
        fact("u2", r("skipped-for-pi"), FRESH, bare, false),
        fact("u3", r("skipped-for-pi"), FRESH, bare),
      ],
    ],
    [
      "odd input",
      [
        fact("o1", r("o1"), FRESH, { ...running, records: ["a", "b"] }),
        fact("o2", r("o2"), FRESH, { ...running, records: false }),
        fact("o3", r("o3"), FRESH, { ...bare, labels: null }),
        fact("o4", r("o4", { args: { a: "--api-key" } }), FRESH, bare),
        fact("o5", r("o5", { args: null }), FRESH, bare),
        fact("o6", r("o6", { args: "--api-key" }), FRESH, bare),
        fact("o7", r("o7", { cwd: null }), FRESH, bare, false),
        fact("o8", { space: "sp1" }, FRESH, bare),
        fact("o9", r("o9", { space: null }), FRESH, { ...bare, labels: { "bercail.role": "agent" } }),
        fact("p0", r("p0"), FRESH, { ...bare, labels: { "bercail.role": "agent", "bercail.space": 1 } }),
        { address: "p1", record: r("p1"), mtime: FRESH, terminal: bare, cwd_exists: true, in_ps: false },
        fact("p2", r("p2"), FRESH, { ...bare, foreground: { ...bare.foreground, pid: 8 } }),
        fact("p3", r("p3"), FRESH, { ...bare, state: "live", reason: false }),
      ],
    ],
    ["nothing", []],
    ["labels that are text", [fact("e1", r("e1"), FRESH, { ...bare, labels: "agent" })]],
    ["a flag that is a number", [fact("e2", r("e2", { args: [5, "--api-key"] }), FRESH, bare)]],
    ["records that are text", [fact("e3", null, 0, { ...running, records: "x" })]],
    [
      "a desk beside a terminal whose first word is a number",
      [
        fact("e4", r("e4"), FRESH, bare),
        fact("e5", null, 0, { ...bare, labels: {}, foreground: { ...bare.foreground, argv: [7] } }),
      ],
    ],
    [
      "a desk beside a terminal whose foreground is text",
      [fact("e6", r("e6"), FRESH, bare), fact("e7", r("e7"), FRESH, { ...bare, foreground: "bash" })],
    ],
  ];
  expect(tables.map(([what]) => what)).toEqual(Object.keys(BASH_PLANS));
  for (const [what, facts] of tables) {
    const got = Effect.runSyncExit(restorePlan(jqRead(JSON.stringify(facts))?.value as never, SHUTDOWN));
    if (BASH_PLANS[what] === null) {
      expect(Exit.isFailure(got), `${what}: bash's jq stopped`).toBe(true);
    } else {
      expect(Exit.isSuccess(got) ? got.value : got, what).toEqual(BASH_PLANS[what]);
    }
  }
});

// --- the dry run ---

const arrangeFive = () => {
  terminal("t1", bare);
  putRecord("t1", "ses_fresh", 60);
  terminal("t2", bare);
  putRecord("t2", "ses_stale", 7200);
  terminal("t3", running);
  putRecord("t3", "ses_up", 30);
  terminal("t4", bare);
  putRecord("t5", "ses_removed", 60);
};

linuxOnly("--dry-run lists the right desks and changes nothing", () =>
  Effect.gen(function* () {
    arrangeFive();
    const before = snapshot();
    expect(yield* dry()).toEqual(
      listed(
        `t1     would resume  x-1  ses_fresh  ${dir}`,
        "t2     skip: closed before the shutdown  (x-1)",
        "t3     skip: already running  (x-1)",
        "t4     skip: no record: see the desk-restore skill",
        "1 would come back",
      ),
    );
    expect(snapshot(), "the dry run changed the state").toEqual(before);
    expect(sends(), "the dry run asked hc more than ls and get").toEqual([]);
  }),
);

linuxOnly("a desk is listed as id: title, resumed or skipped", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_titled", 60, deskPi(), { issue_title: "Fix login" });
    expect(yield* dry()).toEqual(
      listed(`t1     would resume  x-1: Fix login  ses_titled  ${dir}`, "1 would come back"),
    );
    terminal("t1", { ...bare, foreground: { name: "pi", pid: 99 } });
    expect(yield* dry()).toEqual(listed("t1     skip: already running  (x-1: Fix login)", "0 would come back"));
    // An address longer than the column is not cut; a waiting desk names its job too.
    terminal("t1", parked);
    terminal("longer-address", bare);
    putRecord("longer-address", "ses_long", 60, deskPi(), { issue: "", cwd: dir });
    expect(yield* dry()).toEqual(
      listed(
        "longer-address would resume  ses_long  " + dir,
        "t1     waiting: hc is recovering it  (x-1: Fix login)",
        "1 would come back",
      ),
    );
  }),
);

linuxOnly("hc down, or failing on one desk, lists nothing and leaves the records alone", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    putRecord("t5", "ses_gone", 60);
    const before = snapshot();
    writeFileSync(join(dir, "hc-down"), "");
    expect(yield* dry()).toEqual(leftAlone("hc did not answer"));
    rmSync(join(dir, "hc-down"));
    // ls answers, and one get fails: not "gone".
    writeFileSync(
      join(bin(), "hc"),
      HC.replace(
        'get) [[ -f "$TERMS/$2.json" ]] || exit 3',
        'get) [[ "$2" != t5 ]] || exit 2; [[ -f "$TERMS/$2.json" ]] || exit 3',
      ),
    );
    expect(yield* dry()).toEqual(leftAlone("hc did not answer"));
    // An answer that is not one JSON object, or a live address that is not text.
    for (const answer of ["{", "[]", '{"terminals":[{"address":5,"state":"live"}]}', '{"terminals":"t1"}']) {
      writeFileSync(join(bin(), "hc"), `#!/bin/sh\necho '${answer}'\n`);
      expect(yield* dry(), answer).toEqual(leftAlone("hc did not answer"));
    }
    writeFileSync(join(bin(), "hc"), `#!/bin/sh\n[ "$1" = ls ] && echo '{"terminals":[]}' || echo '{"state":"live"'\n`);
    expect(yield* dry(), "a get that is cut off").toEqual(leftAlone("hc did not answer"));
    expect(snapshot()).toEqual(before);
  }),
);

linuxOnly("a session in an ordinary terminal's records is not resumed", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_held", 60);
    terminal("t9", { ...held, records: { ses_held: { app: "pi", state: "idle" } } });
    expect(yield* dry()).toEqual(listed("t1     skip: session is open elsewhere  (x-1)", "0 would come back"));
  }),
);

linuxOnly("a process that names the session keeps its desk from being resumed", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_ps", 60);
    writeFileSync(join(dir, "ps-args"), "bash\npi --session-id ses_ps\n");
    expect(yield* dry()).toEqual(listed("t1     skip: session is open elsewhere  (x-1)", "0 would come back"));
    // ps that cannot say is never "no process has it".
    writeFileSync(join(bin(), "ps"), "#!/bin/sh\nexit 1\n");
    expect(yield* dry()).toEqual(leftAlone("ps did not answer"));
  }),
);

// A process of its own and its start ticks, as /proc/PID/stat gives them.
const sleeper = () => {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8");
  return { child, pid: child.pid ?? 0, ticks: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "" };
};
const claim = (name: string, text: string) => {
  mkdirSync(claims(), { recursive: true });
  writeFileSync(join(claims(), name), text);
};

linuxOnly("a live claim blocks restore; a dead pid does not", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_claim", 60);
    const { child, pid, ticks } = sleeper();
    claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions: ["ses_claim"] }));
    try {
      expect(yield* dry()).toEqual(listed("t1     skip: session is open elsewhere  (x-1)", "0 would come back"));
    } finally {
      child.kill();
    }
    yield* Effect.promise(() => new Promise((done) => child.once("exit", done)));
    expect((yield* dry()).stdout).toEqual([`t1     would resume  x-1  ses_claim  ${dir}`, "1 would come back"]);
  }),
);

linuxOnly("a claim whose start time does not match is ignored", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_stale_claim", 60);
    const { child, pid } = sleeper();
    claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: "1", sessions: ["ses_stale_claim"] }));
    try {
      expect((yield* dry()).stdout).toEqual([`t1     would resume  x-1  ses_stale_claim  ${dir}`, "1 would come back"]);
    } finally {
      child.kill();
    }
  }),
);

linuxOnly("no journal falls back to this boot's start, then to now, which leave old desks alone", () =>
  Effect.gen(function* () {
    // This boot's start, as the kernel says it; never a folder from the environment.
    const btime = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
    const proc = join(dir, "proc");
    mkdirSync(proc);
    writeFileSync(join(proc, "stat"), `cpu  1 2 3\nbtime ${btime - 10}\nprocesses 9\n`);
    vi.stubEnv("BERCAIL_PROC_DIR", proc);
    terminal("t1", bare);
    terminal("t2", bare);
    const edge = (age: number) => {
      putRecord("t1", "ses_in", 0);
      putRecord("t2", "ses_out", 0);
      utimesSync(join(records(), "t1.json"), age - 600, age - 600);
      utimesSync(join(records(), "t2.json"), age - 601, age - 601);
    };
    const lines = ["t1     would resume  x-1  ses_in  " + dir, "t2     skip: closed before the shutdown  (x-1)"];
    // No journalctl on PATH: the stand-ins' tools alone.
    const tools = join(dir, "tools");
    mkdirSync(tools);
    for (const tool of ["bash", "cat", "jq"]) {
      symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), join(tools, tool));
    }
    vi.stubEnv("PATH", `${bin()}:${tools}`);
    for (const journal of ["", "#!/bin/sh\nexit 1\n", "#!/bin/sh\necho '-- No entries --'\n"]) {
      rmSync(join(bin(), "journalctl"), { force: true });
      if (journal !== "") {
        writeFileSync(join(bin(), "journalctl"), journal, { mode: 0o755 });
      }
      edge(btime);
      expect(yield* dry(), `journal ${JSON.stringify(journal)}`).toEqual(listed(...lines, "1 would come back"));
    }
    yield* TestClock.setTime(now * 1000);
    edge(now);
    expect(yield* run(["--dry-run"], false), "no /proc/stat either").toEqual(listed(...lines, "1 would come back"));
  }),
);

// --- the pi a desk would start on ---

linuxOnly("a desk whose recorded pi is gone, a folder, or too old would resume on bercail's pi, and says so", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "99.0.0");
    fakePi(join(dir, "old-pi"), "0.75.5");
    mkdirSync(join(dir, "replaced/pi"), { recursive: true });
    const cases = [
      ["t1", join(dir, "gone/pi"), "is gone"],
      ["t2", join(dir, "replaced/pi"), "is gone"],
      ["t3", join(dir, "old-pi"), `is Pi 0.75.5, older than the ${MIN} bercail needs`],
    ];
    for (const [address, pi] of cases) {
      terminal(address ?? "", bare);
      putRecord(address ?? "", `0199-${address}`, 60, pi);
    }
    expect(yield* dry()).toEqual(
      listed(
        ...cases.flatMap(([address, pi, why]) => [
          `${address}     its pi ${pi} ${why}; starting ${bin()}/pi instead`,
          `${address}     would resume  x-1  0199-${address}  ${dir}`,
        ]),
        "3 would come back",
      ),
    );
  }),
);

linuxOnly(
  "a desk whose recorded pi and bercail's are too old stays a shell, and its session goes to another desk",
  () =>
    Effect.gen(function* () {
      fakePi(join(bin(), "pi"), "0.75.5");
      fakePi(join(dir, "old-pi"), "0.75.5");
      terminal("t1", bare);
      putRecord("t1", "0199-shared", 60, join(dir, "old-pi"));
      terminal("t2", bare);
      putRecord("t2", "0199-shared", 60);
      terminal("t3", bare);
      putRecord("t3", "0199-legacy", 60, "");
      const old = `is Pi 0.75.5, older than the ${MIN} bercail needs`;
      const fix = `put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`;
      expect(yield* dry()).toEqual(
        listed(
          `t1     skip: its pi ${dir}/old-pi ${old}, and bercail's pi ${bin()}/pi ${old}; ${fix}  (x-1)`,
          `t2     would resume  x-1  0199-shared  ${dir}`,
          `t3     skip: its record names no pi, and bercail's pi ${bin()}/pi ${old}; ${fix}  (x-1)`,
          "1 would come back",
        ),
      );
    }),
);

linuxOnly("a pi that answers by folder is asked in each desk's folder", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "0.75.5");
    writeFileSync(join(dir, "shim"), "#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n", {
      mode: 0o755,
    });
    for (const folder of ["old", "new"]) {
      mkdirSync(join(dir, folder));
    }
    writeFileSync(join(dir, "old/.old-pi"), "");
    terminal("t1", bare);
    putRecord("t1", "0199-old", 60, join(dir, "shim"), { cwd: join(dir, "old") });
    terminal("t2", bare);
    putRecord("t2", "0199-new", 60, join(dir, "shim"), { cwd: join(dir, "new") });
    const got = yield* dry();
    expect(got.stdout[0]).toMatch(new RegExp(`^t1     skip: its pi ${dir}/shim is Pi 0\\.75\\.5`));
    expect(got.stdout.slice(1)).toEqual([`t2     would resume  x-1  0199-new  ${dir}/new`, "1 would come back"]);
  }),
);

// --- what the dry run cannot read stops it ---

linuxOnly(
  "a record jq would not read, or whose session, space, address, folder or pi is not text, stops the dry run",
  () =>
    Effect.gen(function* () {
      terminal("t1", bare);
      putRecord("t1", "ses_a", 60);
      terminal("t2", bare);
      const file = join(records(), "t2.json");
      const good = JSON.stringify({ address: "t2", session: "s2", space: "sp1", cwd: dir, issue: "x-2", args: [] });
      for (const text of [
        `${good}\v`,
        `${good}${good}`,
        good.replace('"args":[]', '"args":[1e400]'),
        good.replace("}", ',"pid":1e400}'),
        "[]",
        "5",
        '"t2"',
        good.replace('"s2"', "12"),
        good.replace('"sp1"', "1"),
        good.replace('"t2"', "2"),
        good.replace(`"${dir}"`, "7"),
        good.replace("{", '{"pi":9,'),
      ]) {
        writeFileSync(file, text);
        expect(yield* dry(), JSON.stringify(text)).toEqual(leftAlone(`cannot read ${file}`));
      }
      // A flag that is no text stops the plan, as it stopped bash's jq.
      writeFileSync(file, good.replace('"args":[]', '"args":[5,"--api-key"]'));
      expect(yield* dry()).toEqual(leftAlone("hc's answer or a desk record cannot be read"));
      // One that holds nothing is no record, as it was to bash.
      writeFileSync(file, " \n");
      expect(yield* dry()).toEqual(
        listed(
          `t1     would resume  x-1  ses_a  ${dir}`,
          "t2     skip: no record: see the desk-restore skill",
          "1 would come back",
        ),
      );
      // Nor is a record that cannot be opened.
      writeFileSync(file, good);
      chmodSync(file, 0o000);
      if (process.getuid?.() !== 0) {
        expect(yield* dry(), "unreadable").toEqual(leftAlone(`cannot read ${file}`));
      }
      chmodSync(file, 0o600);
    }),
);

linuxOnly(
  "a record whose folder or pi a shell would read as another name, or whose session holds a line break, stops the dry run",
  () =>
    Effect.gen(function* () {
      terminal("t1", bare);
      terminal("t2", bare);
      putRecord("t2", "ses_b", 60);
      const file = join(records(), "t1.json");
      for (const folder of ["w\n", "v"]) {
        mkdirSync(join(dir, folder));
      }
      for (const [what, session, extra] of [
        ["only the folder with the line break is there", "ses_a", { cwd: join(dir, "w\n") }],
        ["only the folder without it is there", "ses_a", { cwd: join(dir, "v\n") }],
        ["a NUL in the folder", "ses_a", { cwd: `${dir}\u0000` }],
        ["a pi with a line break at its end", "ses_a", { pi: `${deskPi()}\n` }],
        ["a session over two lines", "ses_a\nses_b", {}],
        ["a session with a NUL", "ses_a\u0000", {}],
      ] as const) {
        putRecord("t1", session, 60, deskPi(), extra);
        expect(yield* dry(), what).toEqual(leftAlone(`cannot read ${file}`));
      }
      // A record named over two lines: $( ) read it as another desk's.
      rmSync(file);
      writeFileSync(join(records(), "t1\n.json"), "{}");
      expect(yield* dry(), "a record's name").toEqual(leftAlone(`cannot read ${records()}`));
    }),
);

linuxOnly(
  "an hc list that is not a list of terminals each with a state, or a live one at no address of hc's, stops the dry run",
  () =>
    Effect.gen(function* () {
      terminal("t1", bare);
      putRecord("t1", "ses_a", 60);
      terminal("t2", held);
      expect(yield* dry(), "the whole list").toEqual(
        listed("t1     skip: session is open elsewhere  (x-1)", "0 would come back"),
      );
      const t1 = '{"address":"t1","state":"live"}';
      for (const answer of [
        "{}",
        '{"terminals":null}',
        '{"terminals":false}',
        "false",
        `{"terminals":[${t1},{"address":"t2"}]}`,
        `{"terminals":[${t1},{"address":"t2","state":null}]}`,
        `{"terminals":[${t1},{"address":"t2","state":5}]}`,
        `{"terminals":[${t1},5]}`,
        `{"terminals":[${t1},{"address":"","state":"live"}]}`,
        `{"terminals":[${t1},{"address":"t2\\nt3","state":"live"}]}`,
        `{"terminals":[${t1},{"address":"../t2","state":"live"}]}`,
      ]) {
        writeFileSync(join(dir, "ls"), answer);
        expect(yield* dry(), answer).toEqual(leftAlone("hc did not answer"));
      }
      // A terminal that is not live needs no address.
      writeFileSync(join(dir, "ls"), `{"terminals":[${t1},{"address":"t2","state":"live"},{"state":"finished"}]}`);
      expect(yield* dry()).toEqual(listed("t1     skip: session is open elsewhere  (x-1)", "0 would come back"));
    }),
);

linuxOnly("a live claim on a session over two lines stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "s-safe", 60);
    terminal("t2", bare);
    putRecord("t2", "ses_b", 60);
    const { child, pid, ticks } = sleeper();
    const file = join(claims(), `${pid}.json`);
    try {
      for (const session of ["s-safe\ns-other", "s-other\u0000"]) {
        claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions: ["ses_c", session] }));
        expect(yield* dry(), JSON.stringify(session)).toEqual(leftAlone(`cannot read ${file}`));
      }
    } finally {
      child.kill();
    }
    yield* Effect.promise(() => new Promise((done) => child.once("exit", done)));
    expect((yield* dry()).stdout, "a dead claim names no session").toEqual([
      `t1     would resume  x-1  s-safe  ${dir}`,
      `t2     would resume  x-1  ses_b  ${dir}`,
      "2 would come back",
    ]);
  }),
);

linuxOnly("a terminal whose first word jq cannot read stops the dry run for every desk", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", { ...bare, foreground: { ...bare.foreground, argv: [7] } });
    expect(yield* dry()).toEqual(leftAlone("hc's answer or a desk record cannot be read"));
  }),
);

// Linux's limit for one argument, its NUL included: bash's gather passed jq the
// record's text, hc's terminal and the claims each as one.
const ARG_MAX = 128 * 1024;

linuxOnly("a longer --version note does not move the dry run's limit for a pi pick", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", running);
    const path = process.env.PATH;
    const bashBytes = (use: string, own: string) => {
      const note = `its pi ${use} is gone, and bercail's pi ${own} fails on --version; put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`;
      return Buffer.byteLength(jqLine({ use, note, ok: false }));
    };
    const plan = listed(
      `t1     would resume  x-1  ses_a  ${dir}`,
      "t2     skip: already running  (x-1)",
      "1 would come back",
    );
    const stopped = leftAlone(`${records()}/t2.json is too long to check`);
    const prefix = 'π" exited with code 42 on --version ';
    for (const size of [ARG_MAX, ARG_MAX - 1]) {
      // The missing name appears twice; vary the PATH folder by one byte for odd padding.
      const padding = size - bashBytes(prefix, join(dir, "p/pi"));
      const own = join(dir, padding % 2 ? "pp/pi" : "p/pi");
      const missing = prefix + "x".repeat(Math.floor(padding / 2));
      expect(bashBytes(missing, own)).toBe(size);
      putRecord("t2", "ses_b", 60, missing);
      mkdirSync(dirname(own));
      vi.stubEnv("PATH", `${dirname(own)}:${path}`);
      for (const status of [1, 42]) {
        writeFileSync(own, `#!/bin/sh\nexit ${status}\n`, { mode: 0o755 });
        expect(yield* dry(), `${size} bytes, exit ${status}`).toEqual(size === ARG_MAX ? stopped : plan);
      }
    }
  }),
);

linuxOnly("a record bercail-desk-agent wrote past what bash could pass jq stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    terminal("t2", bare);
    putRecord("t2", "ses_b", 60);
    // The writer as it is, beside a bercail that only says when the watcher has swept.
    const agent = join(dir, "agent");
    mkdirSync(agent);
    symlinkSync(join(ROOT, "bin/bercail-desk-agent"), join(agent, "bercail-desk-agent"));
    const swept = join(dir, "swept");
    writeFileSync(join(agent, "bercail"), `#!/bin/sh\n[ "$1 $2" != "scratch sweep" ] || : >${swept}\nexit 1\n`, {
      mode: 0o755,
    });
    const flag = "p".repeat(131_000);
    const wrote = spawnSync(
      join(agent, "bercail-desk-agent"),
      [deskPi(), "--session-id", "0199-big", "--system-prompt", flag],
      { cwd: dir, env: { ...process.env, HC_TERMINAL_ID: "t1" }, encoding: "utf8" },
    );
    expect(wrote.status, wrote.stderr).toBe(0);
    for (let i = 0; i < 200 && !existsSync(swept); i++) {
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)));
    }
    expect(existsSync(swept), "the writer's watcher is done").toBe(true);
    const file = join(records(), "t1.json");
    const text = readFileSync(file, "utf8");
    expect(JSON.parse(text).args, "the writer kept the flag").toEqual(["--system-prompt", flag]);
    expect(Buffer.byteLength(JSON.stringify(JSON.parse(text).args)), "its flags fit in one argument").toBeLessThan(
      ARG_MAX,
    );
    expect(Buffer.byteLength(text.trimEnd()), "its record does not").toBeGreaterThanOrEqual(ARG_MAX);
    expect(yield* dry()).toEqual(leftAlone(`${file} is too long to check`));
  }),
);

linuxOnly("a record, hc terminal or claims past what bash could pass jq as one argument stop the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", bare);
    const file = join(records(), "t2.json");
    // The text as written, spaces in it too; $(<FILE) dropped only the line breaks at its end.
    const sized = (bytes: number) => {
      const one = JSON.stringify({
        address: "t2",
        session: "ses_b",
        space: "sp1",
        cwd: dir,
        pi: deskPi(),
        issue: "x-2",
        args: [],
      });
      writeFileSync(file, `{${" ".repeat(bytes - Buffer.byteLength(one))}${one.slice(1)}\n\n`);
    };
    sized(ARG_MAX - 1);
    expect(yield* dry(), "one byte under").toEqual(
      listed(`t1     would resume  x-1  ses_a  ${dir}`, `t2     would resume  x-2  ses_b  ${dir}`, "2 would come back"),
    );
    sized(ARG_MAX);
    expect(yield* dry(), "at the limit").toEqual(leftAlone(`${file} is too long to check`));
    rmSync(file);
    // jq -c's line of what bash kept of hc's answer.
    terminal("t2", { ...bare, labels: { ...bare.labels, note: "n".repeat(ARG_MAX) } });
    expect(yield* dry(), "hc's terminal").toEqual(leftAlone("hc's answer for t2 is too long to check"));
    terminal("t2", { ...bare, other: "n".repeat(ARG_MAX) });
    expect((yield* dry()).ok, "a field bash did not keep").toBe(true);
    rmSync(join(terms(), "t2.json"));
    // jq -s's list of the live claims' sessions, one to a line.
    const { child, pid, ticks } = sleeper();
    try {
      const sessions = ["a".repeat(ARG_MAX / 2), "b".repeat(ARG_MAX / 2)];
      claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions }));
      expect(yield* dry(), "the claims").toEqual(leftAlone("the live claims are too long to check"));
      claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions: [sessions[0], sessions[0]] }));
      expect((yield* dry()).ok, "one session claimed twice").toBe(true);
    } finally {
      child.kill();
    }
  }),
);

linuxOnly("a name in desk-sessions that is not UTF-8, or a folder that cannot be listed, stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    const odd = Buffer.concat([Buffer.from(`${records()}/t`), Buffer.of(0xff), Buffer.from(".json")]);
    writeFileSync(odd, "{}");
    expect(yield* dry()).toEqual(leftAlone(`cannot read ${records()}`));
    rmSync(odd);
    chmodSync(records(), 0o300);
    if (process.getuid?.() !== 0) {
      expect(yield* dry(), "unlistable").toEqual(leftAlone(`cannot read ${records()}`));
    }
    chmodSync(records(), 0o700);
  }),
);

linuxOnly("a claim jq would not read, or one that names its process other than by digits, stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    const file = join(claims(), "42.json");
    for (const text of [
      '{"pid":42,"start_ticks":"1","sessions":["s"]}\v',
      '{"pid":42}{"pid":42}',
      '{"pid":1e400,"start_ticks":"1"}',
      "[]",
      '{"pid":4.2e1,"start_ticks":"1","sessions":["ses_a"]}',
      '{"pid":"42","start_ticks":"1","sessions":["ses_a"]}',
      '{"pid":42,"start_ticks":1,"sessions":["ses_a"]}',
    ]) {
      claim("42.json", text);
      expect(yield* dry(), text).toEqual(leftAlone(`cannot read ${file}`));
    }
    // A claim that names no process is none, as it was to bash.
    for (const text of ["", '{"sessions":["ses_a"]}', '{"pid":null,"start_ticks":"1","sessions":["ses_a"]}']) {
      claim("42.json", text);
      expect((yield* dry()).stdout, text).toEqual([`t1     would resume  x-1  ses_a  ${dir}`, "1 would come back"]);
    }
  }),
);

// The real desk agent, beside a bercail that only says when its watcher has
// swept: it writes t1's record for ARGS, as it would in that terminal.
const agentWrites = (args: Array<string>) =>
  Effect.gen(function* () {
    const agent = join(dir, "agent");
    mkdirSync(agent, { recursive: true });
    symlinkSync(join(ROOT, "bin/bercail-desk-agent"), join(agent, "bercail-desk-agent"));
    const swept = join(dir, "swept");
    writeFileSync(join(agent, "bercail"), `#!/bin/sh\n[ "$1 $2" != "scratch sweep" ] || : >${swept}\nexit 1\n`, {
      mode: 0o755,
    });
    const wrote = spawnSync(join(agent, "bercail-desk-agent"), [deskPi(), ...args], {
      cwd: dir,
      env: { ...process.env, HC_TERMINAL_ID: "t1" },
      encoding: "utf8",
    });
    expect(wrote.status, wrote.stderr).toBe(0);
    for (let i = 0; i < 200 && !existsSync(swept); i++) {
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)));
    }
    expect(existsSync(swept), "the writer's watcher is done").toBe(true);
  });

linuxOnly(
  "a transcript whose id holds a lone surrogate, claimed by Pi's extension and recorded by the desk agent, stops the dry run",
  () =>
    Effect.gen(function* () {
      terminal("t1", bare);
      terminal("t2", bare);
      putRecord("t2", "ses_b", 60);
      // A header Pi opens as it is: its id ends in an escaped low surrogate.
      const transcript = join(dir, "odd.jsonl");
      writeFileSync(
        transcript,
        `${String.raw`{"type":"session","version":3,"id":"0199-odd\udc00","timestamp":"2026-12-10T00:00:00.000Z","cwd":"/w"}`}\n`,
      );
      const pi = SessionManager.open(transcript, join(dir, "pi-sessions"));
      expect(pi.getSessionId(), "Pi's session id").toBe("0199-odd\udc00");
      const { child, pid, ticks } = sleeper();
      const file = join(claims(), `${pid}.json`);
      try {
        expect(
          applyClaim(file, { pid, start_ticks: ticks, sessions: sessionIDs(pi.getSessionFile(), pi.getSessionId()) }),
        ).toBe(true);
        yield* agentWrites(["--session", transcript]);
        const written = JSON.parse(readFileSync(join(records(), "t1.json"), "utf8"));
        expect(written.session, "jq -r wrote U+FFFD").toBe("0199-odd\ufffd");
        expect(written.session_file).toBe(transcript);
        expect(yield* dry()).toEqual(leftAlone(`cannot read ${file}`));
      } finally {
        child.kill();
      }
    }),
);

// Pi's --session takes a partial id; the same text after --session-id is an
// exact one, and opens a new, empty session. Only the extension knows which opened.
linuxOnly("a desk started on a --session id prefix would not resume until Pi's extension names its session", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    const id = "0199a7c4-5e2f-7b31-9d40-6a1e2f3b4c5d";
    const sessions = join(dir, "pi-sessions");
    const transcript = join(sessions, `2026-12-13T00-00-00-000Z_${id}.jsonl`);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      transcript,
      `{"type":"session","version":3,"id":"${id}","timestamp":"2026-12-13T00:00:00.000Z","cwd":"${dir}"}\n`,
    );
    yield* agentWrites(["--session", id.slice(0, 8)]);
    expect(yield* dry()).toEqual(listed("t1     skip: no session yet", "0 would come back"));
    const record = join(records(), "t1.json");
    const pi = SessionManager.open(transcript, sessions);
    const opened = { session: pi.getSessionId(), session_file: pi.getSessionFile() };
    expect(applyDesk(record, { address: "t1", pid: JSON.parse(readFileSync(record, "utf8")).pid, ...opened })).toBe(
      true,
    );
    expect(yield* dry()).toEqual(listed(`t1     would resume  ${id}  ${dir}`, "1 would come back"));
  }),
);

linuxOnly("a lone surrogate in a record, a live claim or hc's answer stops the dry run; a paired one does not", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", bare);
    const file = join(records(), "t2.json");
    const good = (session: string, extra = "") =>
      `{"address":"t2","session":"${session}","space":"sp1","cwd":"${dir}","pi":"${deskPi()}","issue":"x-2","args":[]${extra}}`;
    const lowEscaped = String.raw`s2\udc00`;
    for (const [what, text] of [
      ["a session with a low surrogate, escaped", good(lowEscaped)],
      ["a session with a high one, escaped", good(String.raw`s2\ud800`)],
      ["a space with one", good("s2").replace('"sp1"', String.raw`"sp1\udc00"`)],
      ["a folder with one", good("s2").replace(`"${dir}"`, String.raw`"${dir}\udc00"`)],
      ["a pi with one", good("s2").replace(`"${deskPi()}"`, String.raw`"${deskPi()}\udc00"`)],
      ["an address with one", good("s2").replace('"t2"', String.raw`"t2\udc00"`)],
    ]) {
      writeFileSync(file, text ?? "");
      utimesSync(file, now - 60, now - 60);
      expect(yield* dry(), what).toEqual(leftAlone(`cannot read ${file}`));
    }
    // One written raw, as UTF-8 cannot hold it: the bytes ED B0 80, which jq reads as one U+FFFD.
    const [head, tail] = good("s2@").split("@");
    writeFileSync(file, Buffer.concat([Buffer.from(head ?? ""), Buffer.of(0xed, 0xb0, 0x80), Buffer.from(tail ?? "")]));
    utimesSync(file, now - 60, now - 60);
    expect(yield* dry(), "raw surrogate bytes").toEqual(leftAlone(`cannot read ${file}`));
    // A paired surrogate is one character: the desk comes back. (In its issue: a
    // session id holds none, as Pi takes one, so there it would be skipped.)
    writeFileSync(file, good("s2").replace('"x-2"', String.raw`"x-2\ud83d\ude00"`));
    utimesSync(file, now - 60, now - 60);
    expect(yield* dry(), "a paired surrogate").toEqual(
      listed(
        `t1     would resume  x-1  ses_a  ${dir}`,
        `t2     would resume  x-2\ud83d\ude00  s2  ${dir}`,
        "2 would come back",
      ),
    );
    rmSync(file);
    // hc's answer: the space label or a session it holds.
    for (const [what, text] of [
      ["a space label", JSON.stringify({ ...bare, address: "t2" }).replace('"sp1"', String.raw`"sp1\udc00"`)],
      [
        "a session hc holds",
        JSON.stringify({ ...held, address: "t2", records: { ["ses_a@"]: {} } }).replace("@", String.raw`\udc00`),
      ],
    ]) {
      writeFileSync(join(terms(), "t2.json"), text ?? "");
      expect(yield* dry(), what).toEqual(leftAlone("hc did not answer"));
    }
    rmSync(join(terms(), "t2.json"));
    // A live claim, written as the extension writes it, on a session with a lone surrogate.
    const { child, pid, ticks } = sleeper();
    const claimed = join(claims(), `${pid}.json`);
    try {
      claim(`${pid}.json`, `{"pid":${pid},"start_ticks":"${ticks}","sessions":["${String.raw`ses_c\udc00`}"]}\n`);
      expect(yield* dry(), "a claimed session").toEqual(leftAlone(`cannot read ${claimed}`));
    } finally {
      child.kill();
    }
  }),
);

linuxOnly(
  "an hc answer with no text state, or naming another terminal, stops the dry run; so does a live claim with no list of sessions",
  () =>
    Effect.gen(function* () {
      terminal("t1", bare);
      putRecord("t1", "ses_held", 60);
      terminal("t4", bare);
      putRecord("t4", "ses_d", 60);
      const t2 = { ...held, records: { ses_held: { app: "pi", state: "idle" } } };
      writeFileSync(
        join(dir, "ls"),
        JSON.stringify({
          terminals: ["t1", "t2", "t4"].map((address) => ({ address, state: "live" })),
        }),
      );
      terminal("t2", t2);
      expect(yield* dry(), "t2 holds t1's session").toEqual(
        listed(
          "t1     skip: session is open elsewhere  (x-1)",
          `t4     would resume  x-1  ses_d  ${dir}`,
          "1 would come back",
        ),
      );
      const { state: _, ...stateless } = t2;
      for (const [what, answer] of [
        ["no state", stateless],
        ["a state that is not text", { ...t2, state: 5 }],
        ["another terminal's address", { ...t2, address: "t3" }],
      ] as const) {
        writeFileSync(join(terms(), "t2.json"), JSON.stringify({ address: "t2", ...answer }));
        expect(yield* dry(), what).toEqual(leftAlone("hc did not answer"));
      }
      rmSync(join(dir, "ls"));
      rmSync(join(terms(), "t2.json"));
      // A live claim on t1's session, then the same claim with its sessions missing or not a list.
      const { child, pid, ticks } = sleeper();
      const file = join(claims(), `${pid}.json`);
      try {
        claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions: ["ses_held"] }));
        expect((yield* dry()).stdout[0], "the claim holds it").toBe("t1     skip: session is open elsewhere  (x-1)");
        for (const sessions of [undefined, null, "ses_held", { a: "ses_held" }]) {
          claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions }));
          expect(yield* dry(), JSON.stringify(sessions)).toEqual(leftAlone(`cannot read ${file}`));
        }
        claim(`${pid}.json`, JSON.stringify({ pid, start_ticks: ticks, sessions: [] }));
        expect((yield* dry()).stdout, "an ephemeral Pi claims none").toEqual([
          `t1     would resume  x-1  ses_held  ${dir}`,
          `t4     would resume  x-1  ses_d  ${dir}`,
          "2 would come back",
        ]);
      } finally {
        child.kill();
      }
    }),
);

linuxOnly("a record for another terminal, or with no space, stops the dry run; one for another space is skipped", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    terminal("t4", bare);
    putRecord("t4", "ses_d", 60);
    const file = join(records(), "t1.json");
    const nameless = { ...bare, labels: { "bercail.role": "agent" } };
    for (const [what, t, extra] of [
      ["a record naming t9", bare, { address: "t9" }],
      ["a record naming no terminal", bare, { address: undefined }],
      ["no space on either side", nameless, { space: undefined }],
      ["an empty space on both", { ...bare, labels: { ...bare.labels, "bercail.space": "" } }, { space: "" }],
      ["no space in the record", bare, { space: undefined }],
    ] as const) {
      terminal("t1", t);
      putRecord("t1", "ses_a", 60, deskPi(), extra);
      expect(yield* dry(), what).toEqual(leftAlone(`cannot read ${file}`));
    }
    terminal("t1", nameless);
    putRecord("t1", "ses_a", 60);
    expect(yield* dry(), "a terminal with no space").toEqual(
      listed(
        "t1     skip: record is for another space  (x-1)",
        `t4     would resume  x-1  ses_d  ${dir}`,
        "1 would come back",
      ),
    );
  }),
);

// hc's answer for t2 as written: TERMINAL with records {pad, n: NUMBER},
// padded so jq -c's line of what bash kept is BYTES long.
const keptAt = (t: object, number: string, bytes: number) => {
  const text = (pad: number) =>
    JSON.stringify({ ...t, address: "t2", records: { pad: "n".repeat(pad), n: 0 } }).replace(
      '"n":0}',
      `"n":${number}}`,
    );
  const kept = (pad: number) =>
    Buffer.byteLength(
      spawnSync("jq", ["-c", "{state, reason, reported, pid, foreground, labels, records}"], {
        input: text(pad),
        encoding: "utf8",
      }).stdout.replace(/\n$/, ""),
    );
  const pad = bytes - kept(0);
  expect(kept(pad), "jq -c's line").toBe(bytes);
  return text(pad);
};

linuxOnly("an hc answer whose kept fields jq writes at the limit stops the dry run, whatever its numbers", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    putRecord("t2", "ses_b", 60);
    // jq writes 1.0 as written, where JSON.stringify writes 1; and 1e2 as 1E+2, longer than both.
    for (const number of ["1.0", "1e2"]) {
      writeFileSync(join(terms(), "t2.json"), keptAt(bare, number, ARG_MAX - 1));
      expect(yield* dry(), `${number}, a byte under`).toEqual(
        listed(
          `t1     would resume  x-1  ses_a  ${dir}`,
          `t2     would resume  x-1  ses_b  ${dir}`,
          "2 would come back",
        ),
      );
      writeFileSync(join(terms(), "t2.json"), keptAt(bare, number, ARG_MAX));
      expect(yield* dry(), `${number}, at the limit`).toEqual(leftAlone("hc's answer for t2 is too long to check"));
    }
  }),
);

linuxOnly("a terminal whose pids are not plain digits where jq compares them stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    const text = (pid: string, fgPid: string, argv = "[7]") =>
      JSON.stringify({ ...bare, address: "t2", pid: 0, foreground: { ...bare.foreground, pid: 0, argv: [] } })
        .replace('"pid":0', `"pid":${pid}`)
        .replace('"pid":0', `"pid":${fgPid}`)
        .replace('"argv":[]', `"argv":${argv}`);
    for (const [pid, fgPid, argv] of [
      ['"7"', '"7"', "[7]"],
      ['"7"', '"7"', '["bash"]'],
      ["7", "7.0", "[7]"],
      ["7.0", "7", '["bash"]'],
      ["null", "null", "[7]"],
      ["7", '"7"', "[7]"],
    ]) {
      writeFileSync(join(terms(), "t2.json"), text(pid ?? "", fgPid ?? "", argv));
      expect(yield* dry(), `${pid} ${fgPid} ${argv}`).toEqual(leftAlone("hc did not answer"));
    }
    // A terminal hc has not given a shell yet names no pid, and waits.
    terminal("t2", { ...parked, labels: {} });
    expect(yield* dry()).toEqual(listed(`t1     would resume  x-1  ses_a  ${dir}`, "1 would come back"));
  }),
);

linuxOnly("an hc that does not answer in time, or a claims folder that cannot be listed, stops the dry run", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", bare);
    writeFileSync(
      join(bin(), "hc"),
      HC.replace("get) [[ -f", 'get) [[ "$2" != t2 ]] || { : >"$TERMS/../hung"; exec sleep 60; }; [[ -f'),
    );
    const fiber = yield* Effect.forkChild(dry());
    for (let i = 0; i < 200 && !existsSync(join(dir, "hung")); i++) {
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)));
    }
    yield* TestClock.adjust("11 seconds");
    expect(yield* Fiber.join(fiber), "hc get hangs").toEqual(leftAlone("hc did not answer"));
    writeFileSync(join(bin(), "hc"), HC, { mode: 0o755 });
    mkdirSync(claims(), { recursive: true });
    chmodSync(claims(), 0o300);
    if (process.getuid?.() !== 0) {
      expect(yield* dry(), "unlistable").toEqual(leftAlone(`cannot read ${claims()}`));
    }
    chmodSync(claims(), 0o700);
  }),
);

linuxOnly("the restore takes nothing or --dry-run, and a poll of whole seconds, before hc is asked", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    for (const words of [
      ["--dry-run", "--dry-run"],
      ["--no-dry-run"],
      ["--dry-run=false"],
      ["--dry-run", "false"],
      ["--yes"],
      ["t1"],
      ["--dry-run", "t1"],
    ]) {
      expect(yield* restore(...words), JSON.stringify(words)).toEqual({
        ok: false,
        stdout: [],
        stderr: [expect.stringMatching(/^bercail desk restore: .+; run bercail desk restore --help$/)],
      });
    }
    for (const poll of ["1.5", "08", "-1", "1000000", "9".repeat(310)]) {
      vi.stubEnv("DESK_RESTORE_POLL", poll);
      expect(yield* live(), poll).toEqual({
        ok: false,
        stdout: [],
        stderr: [`error: DESK_RESTORE_POLL is whole seconds from 0 to 999999, not ${poll}`],
      });
    }
    expect(existsSync(join(dir, "hc.log")), "hc was asked").toBe(false);
  }),
);

// --- the live restore ---

// The line a restore types into ADDRESS for SESSION, on the lead ["pi"].
const line = (session: string, pi = deskPi(), cwd = dir) =>
  `cd ${cwd} && TERM=xterm-256color COLORTERM=truecolor exec bercail-desk-agent ${pi} --session-id ${session}`;
const typed = (address: string, session: string, pi = deskPi(), cwd = dir) =>
  `send ${address} ${line(session, pi, cwd)}`;
const resumed = (address: string, session: string, cwd = dir) =>
  `${address}${" ".repeat(Math.max(1, 7 - address.length))}resumed  x-1  ${session}  ${cwd}`;

linuxOnly("restore types into the fresh desk only and drops the records of terminals that ended", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    arrangeFive();
    expect(yield* live()).toEqual(
      listed(
        resumed("t1", "ses_fresh"),
        "t2     skip: closed before the shutdown  (x-1)",
        "t3     skip: already running  (x-1)",
        "t4     skip: no record: see the desk-restore skill",
        "1 came back",
      ),
    );
    expect(sends()).toEqual([typed("t1", "ses_fresh")]);
    expect(existsSync(join(records(), "t5.json")), "the ended terminal's record").toBe(false);
    expect(existsSync(join(records(), "t2.json")), "a stale record of a live terminal").toBe(true);
  }),
);

linuxOnly(
  "a resume line loads today's lead for a plain record, and keeps a guarded or reviewer's own, on today's bridge",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("DESK_RESTORE_POLL", "0");
      writeFileSync(
        join(dir, "home/.local/share/bercail/pi/lead.json"),
        JSON.stringify([
          "pi",
          "--model",
          "lead/model:high",
          "-e",
          "npm:pi-claude-bridge@0.13.0",
          "-e",
          "/profile/guard.ts",
          "--append-system-prompt",
          "/profile/instructions.md",
        ]),
      );
      const desks: Array<[string, Array<string>, string]> = [
        [
          "t1",
          [],
          "--model lead/model:high -e npm:pi-claude-bridge@0.13.0 -e /profile/guard.ts --append-system-prompt /profile/instructions.md",
        ],
        [
          "t2",
          ["--model", "saved/model:low", "--tools", "read,grep"],
          "-e npm:pi-claude-bridge@0.13.0 -e /profile/guard.ts --append-system-prompt /profile/instructions.md --model saved/model:low --tools read\\,grep",
        ],
        [
          "t3",
          ["--model=saved/model:low"],
          "-e npm:pi-claude-bridge@0.13.0 -e /profile/guard.ts --append-system-prompt /profile/instructions.md --model=saved/model:low",
        ],
        [
          "t4",
          ["-e", "/saved/guard.ts", "--tools", "read,grep,find,ls"],
          "-e /saved/guard.ts --tools read\\,grep\\,find\\,ls",
        ],
        ["t5", ["-e", "/saved/review.ts"], "-e /saved/review.ts"],
        [
          "t6",
          [
            "--model",
            "saved/m:high",
            "-e",
            "npm:pi-claude-bridge@0.12.0",
            "-e",
            "/saved/guard.ts",
            "--name",
            "npm:pi-claude-bridge@0.12.0",
          ],
          "--model saved/m:high -e npm:pi-claude-bridge@0.13.0 -e /saved/guard.ts --name npm:pi-claude-bridge@0.12.0",
        ],
      ];
      for (const [address, args] of desks) {
        terminal(address, bare);
        putRecord(address, `0199-${address}`, 60, deskPi(), { args });
      }
      expect(yield* live()).toEqual(
        listed(...desks.map(([address]) => resumed(address, `0199-${address}`)), "6 came back"),
      );
      expect(sends()).toEqual(desks.map(([address, , flags]) => `${typed(address, `0199-${address}`)} ${flags}`));
    }),
);

linuxOnly("with no deployed lead nothing is typed, a guarded desk's line neither, and the restore names the fix", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const lead = join(dir, "home/.local/share/bercail/pi/lead.json");
    rmSync(lead);
    terminal("t1", bare);
    putRecord("t1", "0199-guarded", 60, deskPi(), { args: ["-e", "/saved/guard.ts"] });
    terminal("t2", bare);
    putRecord("t2", "0199-old", 60);
    const before = kept();
    expect(yield* live()).toEqual({ ok: false, stdout: [], stderr: [`error: ${lead} is missing; run bercail update`] });
    expect(sends()).toEqual([]);
    expect(kept()).toEqual(before);
  }),
);

linuxOnly("restore starts the pi the desk ran, else bercail's, and says why", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    fakePi(join(bin(), "pi"), "99.0.0");
    fakePi(join(dir, "old-pi"), "0.75.5");
    fakePi(join(dir, "desk-bin/pi"), "99.0.0");
    mkdirSync(join(dir, "replaced/pi"), { recursive: true });
    const cases = [
      ["t1", join(dir, "gone/pi"), "is gone"],
      ["t2", join(dir, "replaced/pi"), "is gone"],
      ["t3", join(dir, "old-pi"), `is Pi 0.75.5, older than the ${MIN} bercail needs`],
    ];
    for (const [address, pi] of cases) {
      terminal(address ?? "", bare);
      putRecord(address ?? "", `0199-${address}`, 60, pi);
    }
    terminal("t4", bare);
    putRecord("t4", "0199-ran", 60, join(dir, "desk-bin/pi"));
    expect(yield* live()).toEqual(
      listed(
        ...cases.flatMap(([address, pi, why]) => [
          `${address}     its pi ${pi} ${why}; starting ${bin()}/pi instead`,
          resumed(address ?? "", `0199-${address}`),
        ]),
        resumed("t4", "0199-ran"),
        "4 came back",
      ),
    );
    expect(sends()).toEqual([
      ...cases.map(([address]) => typed(address ?? "", `0199-${address}`, `${bin()}/pi`)),
      typed("t4", "0199-ran", join(dir, "desk-bin/pi")),
    ]);
  }),
);

linuxOnly("a desk whose pi and bercail's are too old stays a shell, and its session goes to another desk", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    fakePi(join(bin(), "pi"), "0.75.5");
    fakePi(join(dir, "old-pi"), "0.75.5");
    terminal("t1", bare);
    putRecord("t1", "0199-shared", 60, join(dir, "old-pi"));
    terminal("t2", bare);
    putRecord("t2", "0199-shared", 60);
    terminal("t3", bare);
    putRecord("t3", "0199-legacy", 60, "");
    const old = `is Pi 0.75.5, older than the ${MIN} bercail needs`;
    const fix = `put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`;
    expect(yield* live()).toEqual(
      listed(
        `t1     skip: its pi ${dir}/old-pi ${old}, and bercail's pi ${bin()}/pi ${old}; ${fix}  (x-1)`,
        resumed("t2", "0199-shared"),
        `t3     skip: its record names no pi, and bercail's pi ${bin()}/pi ${old}; ${fix}  (x-1)`,
        "1 came back",
      ),
    );
    expect(sends()).toEqual([typed("t2", "0199-shared")]);
  }),
);

linuxOnly(
  "a record that names no pi resumes on bercail's pi, made absolute, and a pi is asked in each desk's folder",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("DESK_RESTORE_POLL", "0");
      fakePi(join(dir, "relbin/pi"), "99.0.0");
      vi.stubEnv("PATH", `relbin:${process.env.PATH}`);
      writeFileSync(join(dir, "shim"), "#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n", {
        mode: 0o755,
      });
      for (const folder of ["old", "new"]) {
        mkdirSync(join(dir, folder));
      }
      writeFileSync(join(dir, "old/.old-pi"), "");
      terminal("t1", bare);
      putRecord("t1", "0199-legacy", 60, "");
      terminal("t2", bare);
      putRecord("t2", "0199-old", 60, join(dir, "shim"), { cwd: join(dir, "old") });
      terminal("t3", bare);
      putRecord("t3", "0199-new", 60, join(dir, "shim"), { cwd: join(dir, "new") });
      // The resume line runs from the desk's folder; bercail's relative PATH entry is its own folder's.
      const cwd = process.cwd();
      process.chdir(dir);
      const got = yield* live().pipe(Effect.ensuring(Effect.sync(() => process.chdir(cwd))));
      expect(got.stdout[0]).toBe(`t1     its record names no pi; starting ${dir}/relbin/pi instead`);
      expect(got.stdout[1]).toBe(resumed("t1", "0199-legacy"));
      // The shim says 0.75.5 in t2's folder only: t2 starts on bercail's pi, t3 on its own.
      expect(got.stdout.slice(2)).toEqual([
        `t2     its pi ${dir}/shim is Pi 0.75.5, older than the ${MIN} bercail needs; starting ${dir}/relbin/pi instead`,
        resumed("t2", "0199-old", join(dir, "old")),
        resumed("t3", "0199-new", join(dir, "new")),
        "3 came back",
      ]);
      expect(sends()).toEqual([
        typed("t1", "0199-legacy", `${dir}/relbin/pi`),
        typed("t2", "0199-old", `${dir}/relbin/pi`, join(dir, "old")),
        typed("t3", "0199-new", join(dir, "shim"), join(dir, "new")),
      ]);
    }),
);

linuxOnly(
  "a fresh Pi desk comes back while a pre-Pi record stays stale, and a recovering sibling is not waited for",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("DESK_RESTORE_POLL", "0");
      terminal("t1", bare);
      putRecord("t1", "0199-pi", 60);
      terminal("t2", bare);
      putRecord("t2", "ses_old", 86_400, deskPi(), { harness: "other" });
      terminal("t3", { ...sibling, reason: "stopped_by_restart", foreground: null });
      expect(yield* live()).toEqual(
        listed(resumed("t1", "0199-pi"), "t2     skip: closed before the shutdown  (x-1)", "1 came back"),
      );
      expect(sends()).toEqual([typed("t1", "0199-pi")]);
    }),
);

linuxOnly("hc down types nothing and leaves the records alone", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    putRecord("t5", "ses_gone", 60);
    writeFileSync(join(dir, "hc-down"), "");
    const before = kept();
    expect(yield* live()).toEqual(leftAlone("hc did not answer"));
    expect(sends()).toEqual([]);
    expect(kept()).toEqual(before);
  }),
);

linuxOnly("a terminal busy or gone by send time is not typed into, and its record stays", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_flip", 60);
    writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...busy, address: "t1" }));
    expect(yield* live()).toEqual(listed("t1     skip: already running  (x-1)", "0 came back"));
    expect(sends()).toEqual([]);
    // Gone between the look and the line: hc has no such terminal any more.
    rmSync(join(dir, "got-t1"));
    terminal("t1", bare);
    writeFileSync(
      join(bin(), "hc"),
      HC.replace('[[ ! -f "$TERMS/../after-', '[[ ! -f "$TERMS/../got-$2" ]] || exit 3\n    [[ ! -f "$TERMS/../after-'),
    );
    expect(yield* live()).toEqual(listed("t1     skip: terminal ended  (x-1)", "0 came back"));
    expect(sends()).toEqual([]);
    expect(existsSync(join(records(), "t1.json"))).toBe(true);
  }),
);

linuxOnly("hc that stops answering before the line leaves the desk alone and fails", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    writeFileSync(
      join(bin(), "hc"),
      HC.replace('[[ ! -f "$TERMS/../after-', '[[ ! -f "$TERMS/../got-$2" ]] || exit 1\n    [[ ! -f "$TERMS/../after-'),
    );
    expect(yield* live()).toEqual(leftAlone("hc did not answer"));
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("a send that fails stops the restore there", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_send", 60);
    terminal("t2", bare);
    putRecord("t2", "ses_next", 60);
    writeFileSync(join(dir, "send-fails"), "");
    expect(yield* live()).toEqual({
      ok: false,
      stdout: ["t1     could not type into it"],
      stderr: ["hc: no such pane"],
    });
    expect(sends()).toEqual([typed("t1", "ses_send")]);
  }),
);

linuxOnly("restore waits out hc's recovery and types into each desk once", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", parked);
    putRecord("t1", "ses_slow", 60);
    writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...bare, address: "t1" }));
    terminal("t2", bare);
    putRecord("t2", "ses_quick", 60);
    expect(yield* live()).toEqual(
      listed(
        "t1     waiting: hc is recovering it  (x-1)",
        resumed("t2", "ses_quick"),
        resumed("t1", "ses_slow"),
        "2 came back",
      ),
    );
    // t2 is still a bare shell to hc on the second pass: it is not typed into again.
    expect(sends()).toEqual([typed("t2", "ses_quick"), typed("t1", "ses_slow")]);
  }),
);

linuxOnly("a desk hc is still recovering after two minutes fails the restore, and nothing is typed", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "5");
    terminal("t1", parked);
    putRecord("t1", "ses_wait", 60);
    // Each pass, then a 5 s poll: passes at 0, 5, ... 120 s.
    expect(yield* live()).toEqual({
      ok: false,
      stdout: Array.from({ length: 25 }, () => "t1     waiting: hc is recovering it  (x-1)"),
      stderr: ["warning: hc is still recovering desks"],
    });
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("a restore refuses while a bash flock holds the restore's lock, and runs once it is free", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_once", 60);
    const holder = spawn(
      "bash",
      [
        "-c",
        'exec 9>"$1" && flock -n 9 && echo held && exec sleep 30',
        "_",
        join(dir, "run/bercail-desk-restore.lock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    yield* Effect.promise(() => new Promise((resolve) => holder.stdout.once("data", resolve)));
    const result = yield* live();
    holder.kill();
    yield* Effect.promise(() => new Promise((done) => holder.once("exit", done)));
    expect(result).toEqual({ ok: false, stdout: [], stderr: ["warning: another desk restore is running"] });
    expect(existsSync(join(dir, "hc.log")), "hc was asked").toBe(false);
    expect(yield* live()).toEqual(listed(resumed("t1", "ses_once"), "1 came back"));
  }),
);

// bercail-sust: every resume line is built before any is typed. A desk whose
// line cannot be is skipped with why, and its session stays held: no other
// desk is resumed onto a session whose transcript now holds another.
linuxOnly(
  "a desk whose transcript now holds another session is skipped, in the dry run and the restore, and keeps its session",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("DESK_RESTORE_POLL", "0");
      const transcript = join(dir, "s1.jsonl");
      writeFileSync(transcript, '{"type":"session","id":"other-job"}\n');
      terminal("t1", bare);
      putRecord("t1", "ses_a", 60, deskPi(), { session_file: transcript });
      terminal("t2", bare);
      putRecord("t2", "ses_b", 60);
      terminal("t3", bare);
      putRecord("t3", "ses_a", 60);
      const skip = `t1     skip: recorded transcript is not session ses_a: ${transcript}  (x-1)`;
      const held = "t3     skip: session is open elsewhere  (x-1)";
      expect(yield* dry()).toEqual(listed(skip, `t2     would resume  x-1  ses_b  ${dir}`, held, "1 would come back"));
      expect(yield* live()).toEqual(listed(skip, resumed("t2", "ses_b"), held, "1 came back"));
      expect(sends()).toEqual([typed("t2", "ses_b")]);
    }),
);

linuxOnly("a desk whose line would pass an API key, or is too long to type, is skipped; the others come back", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    // A deployed lead that holds a key reaches only a plain record's line; a guarded one keeps its own flags.
    writeFileSync(join(dir, "home/.local/share/bercail/pi/lead.json"), '["pi","--api-key=sk-canary"]\n');
    terminal("t1", bare);
    putRecord("t1", "ses_key", 60);
    terminal("t2", bare);
    putRecord("t2", "ses_guarded", 60, deskPi(), { args: ["-e", "/g/guard.ts"] });
    // Each space %q writes as two bytes: the record fits in one argument, its line does not.
    terminal("t3", bare);
    putRecord("t3", "ses_long", 60, deskPi(), { args: ["-e", "/g/guard.ts", " ".repeat(70_000)] });
    const lines = [
      "t1     skip: its flags hold an API key, which a resume would pass on; start it by hand  (x-1)",
      "t3     skip: its resume line is too long to type; start it by hand  (x-1)",
    ];
    expect(yield* dry()).toEqual(
      listed(lines[0] ?? "", `t2     would resume  x-1  ses_guarded  ${dir}`, lines[1] ?? "", "1 would come back"),
    );
    expect(yield* live()).toEqual(listed(lines[0] ?? "", resumed("t2", "ses_guarded"), lines[1] ?? "", "1 came back"));
    expect(sends()).toEqual([`${typed("t2", "ses_guarded")} -e /g/guard.ts`]);
    expect(JSON.stringify(readFileSync(join(dir, "hc.log"), "utf8"))).not.toContain("sk-canary");
  }),
);

linuxOnly("what stops the dry run stops the restore before its first line, beside a desk that could come back", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", bare);
    const file = join(records(), "t2.json");
    const cases: Array<[string, () => void, ReturnType<typeof leftAlone>]> = [
      ["a session that is a number", () => putRecord("t2", 12 as never, 60), leftAlone(`cannot read ${file}`)],
      [
        "a record for another space's desk named over two lines",
        () => putRecord("t2", "ses_b\nses_c", 60),
        leftAlone(`cannot read ${file}`),
      ],
      [
        "a terminal whose first word jq cannot read",
        () => terminal("t2", { ...bare, foreground: { ...bare.foreground, argv: [7] } }),
        leftAlone("hc's answer or a desk record cannot be read"),
      ],
      [
        "ps that cannot say",
        () => writeFileSync(join(bin(), "ps"), "#!/bin/sh\nexit 1\n"),
        leftAlone("ps did not answer"),
      ],
    ];
    for (const [what, arrange, stop] of cases) {
      terminal("t2", bare);
      rmSync(file, { force: true });
      arrange();
      expect(yield* dry(), what).toEqual(stop);
      expect(yield* live(), what).toEqual(stop);
      expect(sends(), what).toEqual([]);
    }
  }),
);

// --- what the live pass checks again just before it types ---

// hc, with HOOK run at a get of ADDRESS after its first: something that changes
// while the restore looks again.
const hcHook = (address: string, hook: string) =>
  writeFileSync(
    join(bin(), "hc"),
    HC.replace(
      '[[ ! -f "$TERMS/../after-',
      `[[ "$2" != ${address} || ! -f "$TERMS/../got-$2" ]] || { ${hook}; }\n    [[ ! -f "$TERMS/../after-`,
    ),
  );

linuxOnly("a desk whose transcript cannot be looked at is skipped, not resumed by its id on an empty one", () =>
  Effect.gen(function* () {
    const loop = join(dir, "loop");
    symlinkSync(loop, loop);
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60, deskPi(), { session_file: `${loop}/s1.jsonl` });
    const why = `cannot tell whether its transcript is there: ${loop}/s1.jsonl`;
    expect(yield* live()).toEqual(listed(`t1     skip: ${why}  (x-1)`, "0 came back"));
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("a transcript that comes to hold another session while the restore looks again is not typed", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const transcript = join(dir, "s1.jsonl");
    writeFileSync(transcript, '{"type":"session","id":"ses_a"}\n');
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60, deskPi(), { session_file: transcript });
    terminal("t2", bare);
    putRecord("t2", "ses_b", 60);
    hcHook("t1", `printf '%s\\n' '{"type":"session","id":"ses_other"}' >"${transcript}"`);
    expect(yield* live()).toEqual(
      listed(
        `t1     skip: recorded transcript is not session ses_a: ${transcript}  (x-1)`,
        resumed("t2", "ses_b"),
        "1 came back",
      ),
    );
    expect(sends()).toEqual([typed("t2", "ses_b")]);
  }),
);

// The tools the stand-ins run, and no flock.
const noFlock = () => {
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const tool of ["bash", "cat", "jq", "mv", "sleep"]) {
    symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), join(tools, tool));
  }
  vi.stubEnv("PATH", `${bin()}:${tools}`);
};

linuxOnly("with no flock to hold the lock a restore types nothing and names the fix; the dry run still lists", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_once", 60);
    const holder = spawn(
      "bash",
      [
        "-c",
        'exec 9>"$1" && flock -n 9 && echo held && exec sleep 30',
        "_",
        join(dir, "run/bercail-desk-restore.lock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    yield* Effect.promise(() => new Promise((resolve) => holder.stdout.once("data", resolve)));
    noFlock();
    const result = yield* live();
    const listing = yield* dry();
    holder.kill();
    yield* Effect.promise(() => new Promise((done) => holder.once("exit", done)));
    expect(result).toEqual({
      ok: false,
      stdout: [],
      stderr: [
        "error: bercail desk restore needs flock, so a restore and a restart never type into one desk at once (util-linux on Linux, brew install flock on macOS)",
      ],
    });
    expect(sends()).toEqual([]);
    expect(listing).toEqual(listed(`t1     would resume  x-1  ses_once  ${dir}`, "1 would come back"));
  }),
);

linuxOnly("a record whose address hc answers as another terminal's stops the restore: nothing is typed twice", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    // hc lists t1 alone, and answers t1 when asked for name1 by its name.
    writeFileSync(join(dir, "ls"), JSON.stringify({ terminals: [{ address: "t1", state: "live" }] }));
    terminal("t1", bare);
    writeFileSync(join(terms(), "name1.json"), JSON.stringify({ ...bare, address: "t1" }));
    putRecord("t1", "ses_t", 60);
    putRecord("name1", "ses_n", 60);
    const before = kept();
    expect(yield* dry()).toEqual(leftAlone("hc did not answer"));
    expect(yield* live()).toEqual(leftAlone("hc did not answer"));
    expect(sends()).toEqual([]);
    expect(kept()).toEqual(before);
  }),
);

linuxOnly("a second look too long to have passed whole as one argument types nothing", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    // The fields the plan reads are those of a bare shell; the whole answer is not.
    writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...bare, address: "t1", extra: "x".repeat(140_000) }));
    expect(yield* live()).toEqual(leftAlone("hc's answer for t1 is too long to check"));
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("a lead whose words are not all text stops the restore before any desk is typed into", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const lead = join(dir, "home/.local/share/bercail/pi/lead.json");
    writeFileSync(lead, '["pi",7]\n');
    terminal("t1", bare);
    putRecord("t1", "ses_guarded", 60, deskPi(), { args: ["-e", "/g/guard.ts"] });
    terminal("t2", bare);
    putRecord("t2", "ses_plain", 60);
    const stop = { ok: false, stdout: [], stderr: [`error: ${lead} or a desk record's flags cannot be read`] };
    expect(yield* dry()).toEqual(stop);
    expect(yield* live()).toEqual(stop);
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("a desk whose record holds an API key keeps its session from another desk, as one whose lead adds it", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_k", 60, deskPi(), { args: ["--api-key=sk-canary"] });
    terminal("t2", bare);
    putRecord("t2", "ses_k", 60);
    const lines = [
      "t1     skip: its flags hold an API key; start it by hand  (x-1)",
      "t2     skip: session is open elsewhere  (x-1)",
    ];
    expect(yield* dry()).toEqual(listed(...lines, "0 would come back"));
    expect(yield* live()).toEqual(listed(...lines, "0 came back"));
    expect(sends()).toEqual([]);
  }),
);

linuxOnly("nothing is typed past the two minutes a restore waits for hc, however long its poll", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "125");
    terminal("t1", parked);
    putRecord("t1", "ses_late", 60);
    writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...bare, address: "t1" }));
    expect(yield* live()).toEqual({
      ok: false,
      stdout: ["t1     waiting: hc is recovering it  (x-1)"],
      stderr: ["warning: hc is still recovering desks"],
    });
    expect(sends()).toEqual([]);
  }),
);

// --- bercail-vpo1.43 round 3: nothing is typed on identity or facts not established ---

linuxOnly("an answer that names no address proves no terminal: the restore stops, and nothing is typed twice", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    // hc lists t1 alone, and answers t1's terminal when asked for name1 by its name, naming no address.
    writeFileSync(join(dir, "ls"), JSON.stringify({ terminals: [{ address: "t1", state: "live" }] }));
    terminal("t1", bare);
    writeFileSync(join(terms(), "name1.json"), JSON.stringify(bare));
    putRecord("t1", "ses_t", 60);
    putRecord("name1", "ses_n", 60);
    const before = kept();
    expect(yield* dry()).toEqual(leftAlone("hc did not answer"));
    expect(yield* live()).toEqual(leftAlone("hc did not answer"));
    expect(sends()).toEqual([]);
    expect(kept()).toEqual(before);
    // One desk whose second look names no address: no line goes to the name asked.
    rmSync(join(dir, "ls"));
    rmSync(join(terms(), "name1.json"));
    rmSync(join(records(), "name1.json"));
    writeFileSync(join(dir, "after-t1.json"), JSON.stringify(bare));
    expect(yield* live()).toEqual(leftAlone("hc did not answer"));
    expect(sends()).toEqual([]);
  }),
);

// hc, which runs DIR/hook-NAME at each get of NAME after its first.
const hcHooks = () =>
  writeFileSync(
    join(bin(), "hc"),
    HC.replace(
      '[[ ! -f "$TERMS/../after-',
      '[[ ! -f "$TERMS/../got-$2" || ! -f "$TERMS/../hook-$2" ]] || bash "$TERMS/../hook-$2"\n    [[ ! -f "$TERMS/../after-',
    ),
  );

linuxOnly("a record replaced or gone while the restore looks again is not typed; a heartbeat is no change", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    for (const address of ["t1", "t2", "t3"]) {
      terminal(address, bare);
      putRecord(address, `ses_${address}`, 60, deskPi(), { pid: 100, start_ticks: "5" });
    }
    const file = (address: string) => join(records(), `${address}.json`);
    // t1's record comes to name another session, t2's goes, and t3's old Pi's
    // pid and ticks and its mtime move, as the record of a Pi that ran on does.
    const next = (address: string, change: object) =>
      JSON.stringify({ ...JSON.parse(readFileSync(file(address), "utf8")), ...change });
    writeFileSync(join(dir, "next-t1.json"), next("t1", { session: "ses_replacement" }));
    writeFileSync(join(dir, "next-t3.json"), next("t3", { pid: 200, start_ticks: "9", issue_title: "Renamed" }));
    writeFileSync(join(dir, "hook-t1"), `cp "${dir}/next-t1.json" "${file("t1")}"\n`);
    writeFileSync(join(dir, "hook-t2"), `rm "${file("t2")}"\n`);
    writeFileSync(join(dir, "hook-t3"), `cp "${dir}/next-t3.json" "${file("t3")}"\n`);
    const changed = (address: string) => `${address}     skip: its record changed since bercail first looked  (x-1)`;
    expect(yield* live()).toEqual(listed(changed("t1"), changed("t2"), resumed("t3", "ses_t3"), "1 came back"));
    expect(sends()).toEqual([typed("t3", "ses_t3")]);
  }),
);

linuxOnly("a Pi that claims the session while the restore looks again keeps it: nothing is typed", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    terminal("t1", bare);
    putRecord("t1", "ses_late", 60, deskPi());
    terminal("t2", bare);
    putRecord("t2", "ses_free", 60, deskPi());
    const { child, pid, ticks } = sleeper();
    // The extension's claim, published only once t1's second look is under way.
    writeFileSync(join(dir, "late.json"), JSON.stringify({ pid, start_ticks: ticks, sessions: ["ses_late"] }));
    writeFileSync(join(dir, "hook-t1"), `mkdir -p "${claims()}" && cp "${dir}/late.json" "${claims()}/${pid}.json"\n`);
    try {
      expect(yield* live()).toEqual(
        listed("t1     skip: session is open elsewhere  (x-1)", resumed("t2", "ses_free"), "1 came back"),
      );
      expect(sends()).toEqual([typed("t2", "ses_free")]);
    } finally {
      child.kill();
    }
  }),
);

linuxOnly("a session hc shows hosted at an earlier desk's second look is not typed into a later desk", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const arrange = (session: string) => {
      rmSync(join(dir, "got-t1"), { force: true });
      terminal("t1", bare);
      putRecord("t1", "ses_first", 60);
      terminal("t2", bare);
      putRecord("t2", session, 60);
      // At t1's second look hc shows it running a Pi that has ses_held open.
      const hosting = { ...running, address: "t1", records: { ses_held: { app: "pi", state: "idle" } } };
      writeFileSync(join(dir, "after-t1.json"), JSON.stringify(hosting));
      rmSync(join(dir, "hc.log"), { force: true });
    };
    arrange("ses_held");
    expect(yield* live()).toEqual(
      listed("t1     skip: already running  (x-1)", "t2     skip: session is open elsewhere  (x-1)", "0 came back"),
    );
    expect(sends()).toEqual([]);
    arrange("ses_free");
    expect(yield* live(), "a free session").toEqual(
      listed("t1     skip: already running  (x-1)", resumed("t2", "ses_free"), "1 came back"),
    );
    expect(sends()).toEqual([typed("t2", "ses_free")]);
  }),
);

linuxOnly("a process that names the session by the second look keeps it: nothing is typed", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    terminal("t1", bare);
    putRecord("t1", "ses_free", 60);
    writeFileSync(join(dir, "hook-t1"), `printf 'pi --session-id ses_free\\n' >"${dir}/ps-args"\n`);
    expect(yield* live()).toEqual(listed("t1     skip: session is open elsewhere  (x-1)", "0 came back"));
    expect(sends()).toEqual([]);
    for (const path of ["got-t1", "hook-t1", "ps-args", "hc.log"]) {
      rmSync(join(dir, path));
    }
    expect(yield* live(), "no such process").toEqual(listed(resumed("t1", "ses_free"), "1 came back"));
    expect(sends()).toEqual([typed("t1", "ses_free")]);
  }),
);

linuxOnly("live claims too long to check by the second look stop the restore before its line", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    terminal("t1", bare);
    putRecord("t1", "ses_free", 60);
    const { child, pid, ticks } = sleeper();
    // Each a session name of its own; none is t1's.
    const sessions = Array.from({ length: 3500 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    writeFileSync(join(dir, "many.json"), JSON.stringify({ pid, start_ticks: ticks, sessions }));
    writeFileSync(join(dir, "hook-t1"), `mkdir -p "${claims()}" && cp "${dir}/many.json" "${claims()}/${pid}.json"\n`);
    try {
      expect(yield* live()).toEqual(leftAlone("the live claims are too long to check"));
      expect(sends()).toEqual([]);
    } finally {
      child.kill();
    }
  }),
);

// --- bercail-vpo1.43 round 5: what a restore typed, and what a desk now has, hold to the send ---

linuxOnly("a session typed on one poll is not typed into another desk on a later poll", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    // t1 recovers on the first pass and is bare on the second; t2 is bare on both.
    const arrange = (slow: string) => {
      for (const path of ["got-t1", "hc.log"]) {
        rmSync(join(dir, path), { force: true });
      }
      terminal("t1", parked);
      putRecord("t1", slow, 60);
      writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...bare, address: "t1" }));
      terminal("t2", bare);
      putRecord("t2", "ses_quick", 60);
    };
    arrange("ses_quick");
    expect(yield* live()).toEqual(
      listed(
        "t1     waiting: hc is recovering it  (x-1)",
        resumed("t2", "ses_quick"),
        "t1     skip: session is open elsewhere  (x-1)",
        "1 came back",
      ),
    );
    expect(sends()).toEqual([typed("t2", "ses_quick")]);
    arrange("ses_slow");
    expect(yield* live(), "distinct sessions").toEqual(
      listed(
        "t1     waiting: hc is recovering it  (x-1)",
        resumed("t2", "ses_quick"),
        resumed("t1", "ses_slow"),
        "2 came back",
      ),
    );
    expect(sends()).toEqual([typed("t2", "ses_quick"), typed("t1", "ses_slow")]);
  }),
);

linuxOnly("the record a desk found running holds at its second look keeps its session from a later desk", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    const arrange = (session: string) => {
      for (const path of ["got-t1", "hc.log"]) {
        rmSync(join(dir, path), { force: true });
      }
      terminal("t1", bare);
      putRecord("t1", "ses_first", 60);
      terminal("t2", bare);
      putRecord("t2", session, 60);
      // At t1's second look hc shows it running a Pi, with no records of its own,
      // and t1's record now names ses_held.
      writeFileSync(join(dir, "after-t1.json"), JSON.stringify({ ...running, address: "t1" }));
      const next = { ...JSON.parse(readFileSync(join(records(), "t1.json"), "utf8")), session: "ses_held" };
      writeFileSync(join(dir, "next-t1.json"), JSON.stringify(next));
      writeFileSync(join(dir, "hook-t1"), `cp "${dir}/next-t1.json" "${records()}/t1.json"\n`);
    };
    arrange("ses_held");
    expect(yield* live()).toEqual(
      listed("t1     skip: already running  (x-1)", "t2     skip: session is open elsewhere  (x-1)", "0 came back"),
    );
    expect(sends()).toEqual([]);
    arrange("ses_free");
    expect(yield* live(), "an unrelated session").toEqual(
      listed("t1     skip: already running  (x-1)", resumed("t2", "ses_free"), "1 came back"),
    );
    expect(sends()).toEqual([typed("t2", "ses_free")]);
  }),
);

linuxOnly("a flag that selects another session makes no resume line, from the record or the lead", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    // t1 runs Pi on ses_b; t2's own session is ses_a, but a flag after it would make Pi open ses_b.
    terminal("t1", running);
    putRecord("t1", "ses_b", 60);
    terminal("t2", bare);
    const lead = join(dir, "home/.local/share/bercail/pi/lead.json");
    const selectors = ["--session-id", "--session", "--fork", "--continue", "-c", "--resume", "-r", "--no-session"];
    for (const flag of [...selectors, "--session-id=ses_b", "--session=ses_b", "--fork=ses_b", "--session-dir"]) {
      const words =
        flag.includes("=") || ["--continue", "-c", "--resume", "-r", "--no-session"].includes(flag)
          ? [flag]
          : [flag, "ses_b"];
      for (const where of ["record", "lead"]) {
        rmSync(join(dir, "hc.log"), { force: true });
        writeFileSync(lead, JSON.stringify(["pi", ...(where === "lead" ? words : [])]));
        putRecord("t2", "ses_a", 60, deskPi(), { args: where === "record" ? words : [] });
        const out = yield* live();
        expect(out.stdout[1], `${where} ${flag}`).toMatch(/^t2 +skip: its flags select another session than its own/);
        expect(sends(), `${where} ${flag}`).toEqual([]);
      }
    }
    // Control: other flags are kept, and the desk is typed on its own session.
    rmSync(join(dir, "hc.log"), { force: true });
    writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/opus:high"]));
    putRecord("t2", "ses_a", 60);
    expect((yield* live()).stdout.at(-1)).toBe("1 came back");
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toContain("--session-id ses_a --model fake/opus:high");
  }),
);

linuxOnly("a transcript path is checked as Pi opens it: a .. after a link names Pi's file, not the kernel's", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    // The kernel reads link/../t.jsonl as real/t.jsonl; Pi resolves the .. first and opens t.jsonl here.
    mkdirSync(join(dir, "real/sub"), { recursive: true });
    symlinkSync(join(dir, "real/sub"), join(dir, "link"));
    writeFileSync(join(dir, "real/t.jsonl"), '{"type":"session","id":"ses_archive"}\n');
    writeFileSync(join(dir, "t.jsonl"), '{"type":"session","id":"ses_local"}\n');
    putRecord("t1", "ses_archive", 60, deskPi(), { session_file: `${dir}/link/../t.jsonl` });
    const out = yield* live();
    expect(out.stdout[0]).toMatch(/^t1 +skip: recorded transcript is not session ses_archive: /);
    expect(sends()).toEqual([]);
    // Control: the same session by a path Pi opens as written is typed, by that path.
    putRecord("t1", "ses_archive", 60, deskPi(), { session_file: join(dir, "real/t.jsonl") });
    expect((yield* live()).stdout.at(-1)).toBe("1 came back");
    expect(sends()[0]).toContain(`--session ${join(dir, "real/t.jsonl")}`);
    // A .. that Pi resolves to the right transcript is typed by the path Pi opens.
    rmSync(join(dir, "hc.log"), { force: true });
    rmSync(join(dir, "typed-t1"), { force: true });
    terminal("t1", bare);
    putRecord("t1", "ses_local", 60, deskPi(), { session_file: `${dir}/link/../t.jsonl` });
    expect((yield* live()).stdout.at(-1)).toBe("1 came back");
    expect(sends()[0]).toContain(`--session ${join(dir, "t.jsonl")}`);
  }),
);

linuxOnly("a transcript Pi still opens is never traded for a new session; one Pi rejects is not typed", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const again = () => {
      rmSync(join(dir, "hc.log"), { force: true });
      terminal("t1", bare);
    };
    // The link before the .. is gone: Pi drops the component and opens report.jsonl, so does the restore.
    again();
    writeFileSync(join(dir, "report.jsonl"), '{"type":"session","id":"ses_r"}\n');
    putRecord("t1", "ses_r", 60, deskPi(), { session_file: `${dir}/alias/../report.jsonl` });
    expect((yield* live()).stdout.at(-1), "a gone link").toBe("1 came back");
    expect(sends()[0], "a gone link").toContain(`--session ${dir}/report.jsonl`);
    // A transcript whose name ends in a line break: never the session id, which would open a new session.
    again();
    writeFileSync(`${dir}/lf.jsonl\n`, '{"type":"session","id":"ses_lf"}\n');
    putRecord("t1", "ses_lf", 60, deskPi(), { session_file: `${dir}/lf.jsonl\n` });
    expect((yield* live()).stdout[0], "a line break").toMatch(/^t1 +skip: its transcript's path holds a line break/);
    expect(sends(), "a line break").toEqual([]);
    // A byte order mark Pi rejects as no session.
    again();
    writeFileSync(join(dir, "bom.jsonl"), '\uFEFF{"type":"session","id":"ses_bom"}\n');
    putRecord("t1", "ses_bom", 60, deskPi(), { session_file: join(dir, "bom.jsonl") });
    expect((yield* live()).stdout[0], "a BOM").toMatch(/^t1 +skip: recorded transcript is not session ses_bom: /);
    expect(sends(), "a BOM").toEqual([]);
    // Control: the same header without it is typed.
    again();
    writeFileSync(join(dir, "bom.jsonl"), '{"type":"session","id":"ses_bom"}\n');
    expect((yield* live()).stdout.at(-1), "no BOM").toBe("1 came back");
  }),
);

linuxOnly("a record that names a transcript as its session, with no file to reopen, is not typed as a session id", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const SKIP = /^t1 +skip: its record names a transcript bercail cannot find, not a session id/;
    for (const session of ["notebook.jsonl", `${dir}/alias/../report.jsonl`, "a/b", "-x", "s 1"]) {
      rmSync(join(dir, "hc.log"), { force: true });
      terminal("t1", bare);
      putRecord("t1", session, 60);
      expect((yield* dry()).stdout[0], session).toMatch(SKIP);
      expect((yield* live()).stdout[0], session).toMatch(SKIP);
      expect(sends(), session).toEqual([]);
    }
    // Control: an id Pi takes is typed as one.
    rmSync(join(dir, "hc.log"), { force: true });
    terminal("t1", bare);
    putRecord("t1", "archive-copy", 60);
    expect((yield* live()).stdout.at(-1)).toBe("1 came back");
    expect(sends()[0]).toContain("--session-id archive-copy");
  }),
);

linuxOnly("a line in bash's quoting is typed into another shell only when every word is plain", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const shell = (name: string) => ({
      ...bare,
      argv: [`/usr/bin/${name}`],
      foreground: { name, pid: 7, argv: [`/usr/bin/${name}`] },
    });
    const run = (term: object, prompt: string) =>
      Effect.gen(function* () {
        rmSync(join(dir, "hc.log"), { force: true });
        terminal("t1", term);
        putRecord("t1", "ses_q", 60, deskPi(), { args: ["--append-system-prompt", prompt] });
        return { dry: yield* dry(), live: yield* live(), sends: sends() };
      });
    const skip = (name: string) =>
      `t1     skip: its shell (${name}) is not bash, and its resume line is not all plain ASCII words; start it by hand  (x-1)`;
    // fish reads $'..' as no word and %self as its pid; zsh reads =cmd as a path and \ quoting its own way.
    for (const [name, prompt] of [
      ["fish", "Be brief.\nUse English."],
      ["fish", "%self"],
      ["zsh", "=ls"],
      ["zsh", "two words"],
      ["dash", "Be brief.\nUse English."],
    ] as const) {
      const out = yield* run(shell(name), prompt);
      expect(out.dry.stdout[0], `${name} ${prompt}`).toBe(skip(name));
      expect(out.live.stdout[0], `${name} ${prompt}`).toBe(skip(name));
      expect(out.sends, `${name} ${prompt}`).toEqual([]);
    }
    // A foreground named bash whose argv is fish's is not taken for bash.
    const posing = { ...bare, argv: ["/usr/bin/fish"], foreground: { name: "bash", pid: 7, argv: ["/usr/bin/fish"] } };
    expect((yield* run(posing, "%self")).sends, "bash by name only").toEqual([]);
    // Controls: plain words into fish and zsh; anything into bash, as written.
    expect((yield* run(shell("fish"), "Be-brief.")).sends).toHaveLength(1);
    expect((yield* run(shell("zsh"), "Be-brief.")).sends).toHaveLength(1);
    const bash = yield* run(bare, "Be brief.\nUse English.");
    expect(bash.sends).toHaveLength(1);
    expect(bash.sends[0]).toContain("--append-system-prompt $'Be brief.\\nUse English.'");
    expect((yield* run(bare, "%self")).sends[0]).toContain("--append-system-prompt %self");
  }),
);

linuxOnly("a record older than the window by its second look stays a shell; a heartbeat inside it does not", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    const file = join(records(), "t1.json");
    for (const [age, typed] of [
      [601, false],
      [600, true],
      [0, true],
    ] as const) {
      rmSync(join(dir, "hc.log"), { force: true });
      rmSync(join(dir, "got-t1"), { force: true });
      terminal("t1", bare);
      putRecord("t1", "ses_age", 60);
      // At its second look the record's time moves to AGE seconds before the shutdown.
      writeFileSync(join(dir, "hook-t1"), `touch -m -d @${now - age} "${file}"\n`);
      const out = yield* live();
      expect(out.stdout.at(-1), `${age}`).toBe(typed ? "1 came back" : "0 came back");
      expect(sends(), `${age}`).toHaveLength(typed ? 1 : 0);
    }
  }),
);

linuxOnly("a checkout or Pi gone by the second look is not typed into; a Pi moved since changes the line", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    hcHooks();
    const checkout = join(dir, "checkout");
    const arrange = (hook: string) => {
      for (const path of ["got-t1", "hc.log"]) {
        rmSync(join(dir, path), { force: true });
      }
      for (const path of [checkout, join(dir, "moved")]) {
        rmSync(path, { recursive: true, force: true });
      }
      mkdirSync(checkout);
      fakePi(deskPi(), "99.0.0");
      terminal("t1", bare);
      putRecord("t1", "ses_a", 60, deskPi(), { cwd: checkout });
      writeFileSync(join(dir, "hook-t1"), hook);
    };
    const moved = (path: string) => `mv "${path}" "${dir}/moved"\n`;
    const old = `is Pi 0.75.5, older than the ${MIN} bercail needs`;
    const fix = `put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`;
    // bercail's own pi is too old: with the desk's gone, there is none to start.
    fakePi(join(bin(), "pi"), "0.75.5");
    arrange(moved(checkout));
    expect(yield* live(), "checkout moved").toEqual(
      listed(`t1     skip: folder is gone: ${checkout}  (x-1)`, "0 came back"),
    );
    expect(sends()).toEqual([]);
    arrange(moved(deskPi()));
    expect(yield* live(), "pi moved, an unfit fallback").toEqual(
      listed(
        `t1     skip: its pi ${deskPi()} is gone, and bercail's pi ${bin()}/pi ${old}; ${fix}  (x-1)`,
        "0 came back",
      ),
    );
    expect(sends()).toEqual([]);
    arrange("");
    expect(yield* live(), "nothing moved").toEqual(listed(resumed("t1", "ses_a", checkout), "1 came back"));
    expect(sends()).toEqual([typed("t1", "ses_a", deskPi(), checkout)]);
    // A fit fallback would start another Pi than the line was built with.
    fakePi(join(bin(), "pi"), "99.0.0");
    arrange(moved(deskPi()));
    expect(yield* live(), "pi moved, a fit fallback").toEqual(
      listed(`t1     skip: its resume line changed since bercail first looked  (x-1)`, "0 came back"),
    );
    expect(sends()).toEqual([]);
  }),
);

// Why a desk whose resume line would hold a NUL stays a shell: no argument carries one.
const NUL = "a word of its resume line holds a NUL, which no argument can carry; start it by hand";

linuxOnly(
  "a word that holds a NUL makes no resume line: the desk is skipped, its session held, the word never split",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("DESK_RESTORE_POLL", "0");
      writeFileSync(
        join(dir, "home/.local/share/bercail/pi/lead.json"),
        JSON.stringify(["pi", "--name", "lead\0word"]),
      );
      const guard = ["-e", "/g/guard.ts"];
      // A transcript at the path the NUL would be dropped from.
      writeFileSync(join(dir, "s.jsonl"), '{"type":"session","id":"ses_3"}\n');
      const desks: Array<[string, string, object]> = [
        ["t1", "ses_1", {}],
        ["t2", "ses_2", { args: [...guard, "--name", "first\0second"] }],
        ["t3", "ses_3", { args: guard, session_file: join(dir, "s\0.jsonl") }],
        ["t4", "ses_4", { args: guard }],
        ["t5", "ses_2", { args: guard }],
      ];
      for (const [address, session, extra] of desks) {
        terminal(address, bare);
        putRecord(address, session, 60, deskPi(), extra);
      }
      const lines = (t4: string) => [
        `t1     skip: ${NUL}  (x-1)`,
        `t2     skip: ${NUL}  (x-1)`,
        `t3     skip: ${NUL}  (x-1)`,
        t4,
        "t5     skip: session is open elsewhere  (x-1)",
      ];
      expect(yield* dry()).toEqual(listed(...lines(`t4     would resume  x-1  ses_4  ${dir}`), "1 would come back"));
      expect(yield* live()).toEqual(listed(...lines(resumed("t4", "ses_4")), "1 came back"));
      expect(sends()).toEqual([`${typed("t4", "ses_4")} -e /g/guard.ts`]);
    }),
);

linuxOnly("a fresh record for another harness is not resumed on Pi and keeps its session; one with none still is", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    terminal("t1", bare);
    putRecord("t1", "ses_h", 60, deskPi(), { harness: "other" });
    terminal("t2", bare);
    putRecord("t2", "ses_h", 60);
    // A record from before records named their harness.
    terminal("t3", bare);
    putRecord("t3", "ses_old", 60, deskPi(), { harness: undefined });
    const lines = (t3: string) => [
      "t1     skip: its record is for another harness: other  (x-1)",
      "t2     skip: session is open elsewhere  (x-1)",
      t3,
    ];
    expect(yield* dry()).toEqual(listed(...lines(`t3     would resume  x-1  ses_old  ${dir}`), "1 would come back"));
    expect(yield* live()).toEqual(listed(...lines(resumed("t3", "ses_old")), "1 came back"));
    expect(sends()).toEqual([typed("t3", "ses_old")]);
  }),
);

// The port quotes a resume line as bash's %q did in a UTF-8 locale, whatever
// bercail's own: é stays é. A C-locale bash wrote it as $'\303\251', longer.
linuxOnly("a resume line is bounded by its UTF-8 bytes: one byte under 128 KiB is typed, 128 KiB is not", () =>
  Effect.gen(function* () {
    vi.stubEnv("DESK_RESTORE_POLL", "0");
    const head = Buffer.byteLength(`${line("ses_a")} --name `);
    const word = `${"é".repeat(20_000)}${"a".repeat(ARG_MAX - 1 - head - 40_000)}`;
    writeFileSync(join(dir, "home/.local/share/bercail/pi/lead.json"), JSON.stringify(["pi", "--name", word]));
    // One byte more in t2's session makes its line one byte longer.
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    terminal("t2", bare);
    putRecord("t2", "ses_ab", 60);
    expect(Buffer.byteLength(`${line("ses_a")} --name ${word}`)).toBe(ARG_MAX - 1);
    expect(yield* live()).toEqual(
      listed(
        resumed("t1", "ses_a"),
        "t2     skip: its resume line is too long to type; start it by hand  (x-1)",
        "1 came back",
      ),
    );
    expect(sends()).toEqual([`${typed("t1", "ses_a")} --name ${word}`]);
  }),
);
