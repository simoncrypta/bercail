// bercail desk restore --dry-run (src/commands/desk.ts) and the plan it lists
// (restorePlan, src/desk/resume.ts): which desks a reboot took would come back,
// and why each other one stays a shell. In process with a private HOME and
// stand-ins first on PATH: hc lists and gets terms/NAME.json, journalctl names
// the shutdown, ps lists ps-args. The live restore is bash's until it is
// ported; tests/desk_restore.bats holds its cases.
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
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { applyClaim, sessionIDs } from "../config/pi/extensions/bercail-desk.ts";
import deps from "../lib/deps.json" with { type: "json" };
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { jqRead, restorePlan } from "../src/desk/resume.ts";
import { platformLayer } from "../src/platform/layer.ts";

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
// one (3 when there is none), and both fail while hc-down is there; events
// end after a second, by when a desk agent's Pi has gone. Every call is logged.
const HC = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$HC_LOG"
[[ ! -f "$TERMS/../hc-down" ]] || exit 1
shopt -s nullglob
case "$1" in
  ls) [[ ! -f "$TERMS/../ls" ]] || exec cat "$TERMS/../ls"
    files=("$TERMS"/*.json); jq -cn '{terminals: [inputs | {address, state}]}' "${"$"}{files[@]}" ;;
  get) [[ -f "$TERMS/$2.json" ]] || exit 3; cat "$TERMS/$2.json" ;;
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
  mkdirSync(join(dir, "run"), { mode: 0o700 });
  writeFileSync(join(dir, "home/.local/share/bercail/pi/lead.json"), '["pi"]\n');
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

const layers = (stat: boolean) =>
  platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(stat ? NodeServices.layer : Layer.merge(NodeServices.layer, statGone)),
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
    ),
  );

// The command in this process, its words after -- as bin/bercail passes them,
// and the lines this run printed.
const run = (words: Array<string>, stat = true) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* Effect.exit(
      Command.runWith(bercail, { version: manifest.version })(["desk", "restore", "--", ...words]),
    );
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

// Parity: the live restore still runs lib/desk.sh's desk_restore_plan; the
// port's restorePlan gives what it gives on this table, until the live
// restore is ported. Each fact array goes to both as one JSON text, read by
// jqRead as the gather reads hc. Identity fields are text here: the gather
// refuses a record whose session or space is not (the dry-run cases below).
// Where bash's jq stops on a value (labels that are text, a flag or a first
// word that is a number), the port fails too, for every desk.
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
  for (const [what, facts] of tables) {
    const text = JSON.stringify(facts);
    const sh = spawnSync(
      "bash",
      ["-c", 'source "$0/lib/common.sh" && source "$0/lib/desk.sh" && desk_restore_plan "$1"', ROOT, `${SHUTDOWN}`],
      { input: text, encoding: "utf8" },
    );
    const got = Effect.runSyncExit(restorePlan(jqRead(text)?.value as never, SHUTDOWN));
    if (sh.status !== 0) {
      expect(Exit.isFailure(got), `${what}: bash's jq stopped`).toBe(true);
    } else {
      expect(Exit.isSuccess(got) ? got.value : got, what).toEqual(JSON.parse(sh.stdout));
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
    // A paired surrogate is one character: the desk comes back.
    writeFileSync(file, good(String.raw`s2\ud83d\ude00`));
    utimesSync(file, now - 60, now - 60);
    expect(yield* dry(), "a paired surrogate").toEqual(
      listed(
        `t1     would resume  x-1  ses_a  ${dir}`,
        `t2     would resume  x-2  s2\ud83d\ude00  ${dir}`,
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

linuxOnly("the compiled restore only lists: any other words are its usage", () =>
  Effect.gen(function* () {
    terminal("t1", bare);
    putRecord("t1", "ses_a", 60);
    const usage = {
      ok: false,
      stdout: [],
      stderr: ["error: usage: bercail desk restore --dry-run (bin/bercail runs a live restore in bash)"],
    };
    for (const words of [[], ["--dry-run", "--dry-run"], ["--yes"], ["t1"]]) {
      expect(yield* restore(...words), JSON.stringify(words)).toEqual(usage);
    }
    expect(existsSync(join(dir, "hc.log")), "hc was asked").toBe(false);
  }),
);
