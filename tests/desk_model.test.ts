// bercail desk model (src/commands/desk.ts): Shep, for the person, switches a
// live desk's model through the desk's Pi extension, never through chat. In
// process with a private HOME, stand-in hc and pi first on PATH, and the test
// clock: the desk's answer is written by a fiber that moves the clock past each
// 0.2 s poll. tests/desk_model.bats keeps the live proof on the installed Pi.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer, Runtime } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { platformLayer } from "../src/platform/layer.ts";
import type { Platform } from "../src/platform/Platform.ts";
import { runCli } from "../src/usage.ts";

// The stand-ins are sh scripts.
const posixOnly = it.effect.skipIf(process.platform === "win32");

let dir: string;
const records = () => join(dir, "state/bercail/desk-sessions");
const commands = () => join(dir, "state/bercail/desk-commands");
const request = () => join(commands(), "t9.json");
const log = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");

// A terminal hc get prints by name.
const terminal = (name: string, address: string, role: string, extra = {}) =>
  writeFileSync(
    join(dir, "terms", `${name}.json`),
    JSON.stringify({ address, state: "live", labels: { "bercail.role": role, "bercail.space": "sp1" }, ...extra }),
  );

// The desk agent's record: t9 runs Pi as PID.
const record = (pid: number) =>
  writeFileSync(
    join(records(), "t9.json"),
    JSON.stringify({ address: "t9", session: "s1", cwd: "/w", harness: "pi", space: "sp1", pid }),
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-model-"));
  const bin = join(dir, "bin");
  for (const path of [bin, join(dir, "terms"), records(), join(dir, "home/.local/share/bercail/pi")]) {
    mkdirSync(path, { recursive: true });
  }
  writeFileSync(
    join(dir, "home/.local/share/bercail/pi/lead.json"),
    JSON.stringify(["pi", "--model", "fake/opus:high", "-e", "npm:bridge", "-e", "/x/guard.ts"]),
  );
  // hc: `get NAME` prints terms/NAME.json (exit 3 when there is none); every call is logged.
  writeFileSync(
    join(bin, "hc"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >>"${dir}/hc.log"\n[ "$1" = get ] || exit 0\n` +
      `[ -f "${dir}/terms/$2.json" ] || exit 3\ncat "${dir}/terms/$2.json"\n`,
    { mode: 0o755 },
  );
  // pi: lists fake/opus and fake/fable; logs its argv, and which of four Anthropic names it was given.
  writeFileSync(
    join(bin, "pi"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >>"${dir}/pi.log"\nfor v in ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_MODEL; do ` +
      `eval "[ -n \\"\\\${$v+x}\\" ]" && echo "$v" >>"${dir}/pi.env"; done\n` +
      `case " $* " in *" --list-models "*) ;; *) exit 2 ;; esac\n` +
      "printf 'provider  model  context  max-out  thinking  images\\n'\n" +
      "printf 'fake      opus   1M       128K     yes       yes\\n'\n" +
      "printf 'fake      fable  1M       128K     yes       yes\\n'\n",
    { mode: 0o755 },
  );
  vi.stubEnv("HOME", join(dir, "home"));
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`);
  vi.stubEnv("HC_BIN", join(bin, "hc"));
  vi.stubEnv("BERCAIL_DESK_MODEL_WAIT", "0");
  // This test's own process stands in for the desk's Pi: it is running.
  terminal("t9", "t9", "agent");
  record(process.pid);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// The command in this process and the lines this run printed.
const model = (...words: Array<string>) => modelOn({ os: "linux", target: "linux-x64" }, ...words);
const modelOn = (platform: Platform["Service"], ...words: Array<string>) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* runCli(["desk", "model", ...words]).pipe(
      Effect.match({ onSuccess: () => 0, onFailure: Runtime.getErrorExitCode }),
    );
    return {
      exit,
      stdout: (yield* TestConsole.logLines).slice(out),
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(
    Effect.provide(
      platformLayer(platform).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
  );

const expectUnconfirmed = (
  result: Effect.Success<ReturnType<typeof model>>,
  desk: string,
  requestId = expect.any(String),
) => {
  expect(result).toEqual({ exit: 1, stdout: [], stderr: [expect.any(String)] });
  expect(JSON.parse(String(result.stderr[0]))).toEqual({
    reason: "unknown_outcome",
    message: expect.stringContaining("switch unconfirmed"),
    retryable: false,
    next: [
      {
        command: `hc get ${desk} --json`,
        argv: ["hc", "get", desk, "--json"],
        when: expect.stringContaining('labels["bercail.model"]'),
      },
    ],
    data: { desk, model: "fake/fable", requestId },
  });
};

// The desk extension's part: it takes the request, answers it with ANSWER's
// fields, and the clock moves past one poll at a time while the command waits.
const answering = (answer: (id: string) => Record<string, string>) =>
  Effect.gen(function* () {
    for (;;) {
      if (existsSync(request())) {
        const { id } = JSON.parse(readFileSync(request(), "utf8"));
        writeFileSync(join(commands(), "t9.done.json"), JSON.stringify(answer(id)));
        rmSync(request());
      }
      yield* TestClock.adjust("200 millis");
      yield* TestClock.withLive(Effect.sleep("5 millis"));
    }
  }).pipe(Effect.forkChild);

const withAnswer = (answer: (id: string) => Record<string, string>, ...words: Array<string>) =>
  Effect.gen(function* () {
    vi.stubEnv("BERCAIL_DESK_MODEL_WAIT", "5");
    const desk = yield* answering(answer);
    const result = yield* model(...words);
    yield* Fiber.interrupt(desk);
    return result;
  });

posixOnly("a desk by name gets a request for its own Pi, and says what it switched to", () =>
  Effect.gen(function* () {
    terminal("my-desk", "t9", "agent");
    const result = yield* withAnswer(
      (id) => ({ id, status: "switched", model: "fake/fable:medium", from: "fake/opus:high" }),
      "my-desk",
      "fake/fable:medium",
    );
    expect(result).toEqual({ exit: 0, stdout: ["t9 switched to fake/fable:medium (was fake/opus:high)"], stderr: [] });
    expect(log("pi.log"), "listed with the lead's extensions").toBe(
      "--offline --list-models --no-extensions -e npm:bridge -e /x/guard.ts\n",
    );
  }),
);

posixOnly("desk model reports a save warning on stderr but the switch succeeds", () =>
  Effect.gen(function* () {
    const warning = "Could not save the model to the desk record.";
    const result = yield* withAnswer(
      (id) => ({ id, status: "switched", model: "fake/fable", from: "fake/opus", warning }),
      "t9",
      "fake/fable",
    );
    expect(result).toEqual({
      exit: 0,
      stdout: ["t9 switched to fake/fable (was fake/opus)"],
      stderr: [`warning: ${warning}`],
    });
  }),
);

// A background Shep has no space or desk session. Its Pi publishes runtime/PID.json.
const background = (os: "linux" | "macos" = "linux", pid = process.pid) => {
  terminal("t9", "t9", "agent", { pid, labels: { "bercail.role": "agent", "bercail.shep": "bg" } });
  const folder = join(dir, "state/bercail/runtime");
  mkdirSync(folder);
  let start_ticks: string | undefined;
  if (os === "linux") {
    const stat = readFileSync("/proc/self/stat", "utf8");
    start_ticks = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
  }
  const runtime = { desk: "t9", pid, session: "worker", start_ticks };
  const publish = (patch = {}) => writeFileSync(join(folder, `${pid}.json`), JSON.stringify({ ...runtime, ...patch }));
  return { publish, start_ticks };
};

it.effect.skipIf(process.platform !== "linux")("a background Shep that exited gets no switch request", () =>
  Effect.gen(function* () {
    background("linux", 2_147_483_647).publish();
    const result = yield* model("t9", "fake/fable");
    expect(result.stderr).toEqual(["error: cannot verify t9 as a running background Shep; nothing asked"]);
    expect(existsSync(request())).toBe(false);
  }),
);

posixOnly("on macOS a background Shep switch binds to the session without start ticks", () =>
  Effect.gen(function* () {
    background("macos").publish();
    const result = yield* modelOn({ os: "macos", target: "darwin-arm64" }, "t9", "fake/fable");
    expect(existsSync(request()), result.stderr.join("\n")).toBe(true);
    expectUnconfirmed(result, "t9");
    expect(JSON.parse(readFileSync(request(), "utf8"))).toEqual({
      id: expect.any(String),
      pid: process.pid,
      model: "fake/fable",
      session: "worker",
    });
  }),
);

it.effect.skipIf(process.platform !== "linux")("a background Shep switches model without a desk session", () =>
  Effect.gen(function* () {
    rmSync(join(records(), "t9.json"));
    background().publish();
    const result = yield* withAnswer(
      (id) => ({ id, status: "switched", model: "fake/fable", from: "fake/opus" }),
      "t9",
      "fake/fable",
    );
    expect(result).toEqual({ exit: 0, stdout: ["t9 switched to fake/fable (was fake/opus)"], stderr: [] });
  }),
);

it.effect.skipIf(process.platform !== "linux")("a background Shep switch binds only to its live Pi runtime", () =>
  Effect.gen(function* () {
    const { publish, start_ticks } = background();
    const ask = () => model("t9", "fake/fable");
    // Even with a leftover desk session the command must refuse an unverifiable worker.
    for (const patch of [
      { desk: "t8" },
      { pid: process.pid + 1 },
      { start_ticks: "0" },
      { start_ticks: "" },
      { start_ticks: undefined },
      { session: "" },
    ]) {
      publish(patch);
      expect((yield* ask()).exit).toBe(1);
      expect(existsSync(request())).toBe(false);
    }
    expect(log("pi.log")).toBe("");
    publish();
    expectUnconfirmed(yield* ask(), "t9");
    expect(JSON.parse(readFileSync(request(), "utf8"))).toEqual({
      id: expect.any(String),
      pid: process.pid,
      model: "fake/fable",
      session: "worker",
      start_ticks,
    });
  }),
);

posixOnly("a switch that raced Esc reports the model change and the stopped run", () =>
  Effect.gen(function* () {
    const result = yield* withAnswer(
      (id) => ({ id, status: "switched", model: "fake/fable", from: "fake/opus", stopped: "by the person" }),
      "t9",
      "fake/fable",
    );
    expect(result.stdout).toEqual(["t9 switched to fake/fable (was fake/opus); run stopped by the person"]);
  }),
);

posixOnly("a busy desk keeps the unconfirmed request, and nothing is typed into it", () =>
  Effect.gen(function* () {
    terminal("my-desk", "t9", "agent");
    const result = yield* model("my-desk", "fake/fable");
    const body = readFileSync(request(), "utf8");
    const { id } = JSON.parse(body);
    expectUnconfirmed(result, "t9", id);
    expect(id).toMatch(new RegExp(`^\\d+-${process.pid}-\\d+$`));
    expect(body, "jq's layout").toBe(`${JSON.stringify({ id, pid: process.pid, model: "fake/fable" }, null, 2)}\n`);
    expect(log("hc.log")).toBe("get my-desk --json\n");
  }),
);

posixOnly("the request is private: its file 600 in a folder only its owner opens", () =>
  Effect.gen(function* () {
    expectUnconfirmed(yield* model("t9", "fake/fable"), "t9");
    expect(statSync(request()).mode & 0o777).toBe(0o600);
    expect(statSync(commands()).mode & 0o777).toBe(0o700);
  }),
);

posixOnly("pi lists models without the Anthropic key, URL or token", () =>
  Effect.gen(function* () {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-secret");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://proxy.invalid");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "tok-secret");
    vi.stubEnv("ANTHROPIC_MODEL", "kept");
    expectUnconfirmed(yield* model("t9", "fake/fable"), "t9");
    expect(log("pi.env")).toBe("ANTHROPIC_MODEL\n");
  }),
);

const usage = (why: string) => ({
  exit: 2,
  stdout: [],
  stderr: [`bercail desk model: ${why}; run bercail desk model --help`],
});

posixOnly("desk model rejects an unknown option before looking up a desk", () =>
  Effect.gen(function* () {
    expect(yield* model("--bogus", "fake/fable")).toEqual(usage("unknown option --bogus"));
    expect(log("hc.log")).toBe("");
    expect(log("pi.log")).toBe("");
    expect(existsSync(request())).toBe(false);
  }),
);

posixOnly("a model Pi does not list, a bare id, or other words are refused before any request", () =>
  Effect.gen(function* () {
    expect(yield* model("t9", "fake/nope:high")).toEqual({
      exit: 1,
      stdout: [],
      stderr: ["error: Pi has no model fake/nope. pi --list-models lists the ones you can use."],
    });
    expect(yield* model("t9", "fable")).toEqual(
      usage('Invalid value for argument <model>: "fable". Expected: PROVIDER/MODEL[:thinking]'),
    );
    expect(yield* model("t9")).toEqual(usage("missing <model>"));
    expect(yield* model("t9", "fake/fable", "x")).toEqual(usage('unexpected argument "x"'));
    expect(existsSync(request()), "no request").toBe(false);
  }),
);

posixOnly(
  "a model with a Unicode space, an answer path that is a folder, or a wait that is no whole number asks nothing",
  () =>
    Effect.gen(function* () {
      expect(yield* model("t9", "fake/fa\u2003ble")).toEqual(
        usage('Invalid value for argument <model>: "fake/fa\u2003ble". Expected: PROVIDER/MODEL[:thinking]'),
      );
      expect(log("hc.log"), "no desk looked up").toBe("");
      mkdirSync(join(commands(), "t9.done.json"), { recursive: true });
      expect((yield* model("t9", "fake/fable")).stderr).toEqual([
        `error: cannot remove ${commands()}/t9.done.json; nothing asked`,
      ]);
      expect(existsSync(join(commands(), "t9.done.json")), "the folder stays").toBe(true);
      expect(existsSync(request()), "no request").toBe(false);
      rmSync(join(commands(), "t9.done.json"), { recursive: true });
      vi.stubEnv("BERCAIL_DESK_MODEL_WAIT", "Infinity");
      expect((yield* model("t9", "fake/fable")).stderr).toEqual([
        "error: BERCAIL_DESK_MODEL_WAIT is whole seconds, not Infinity",
      ]);
    }),
);

posixOnly("a pi that cannot list models fails the command and names the listing to run", () =>
  Effect.gen(function* () {
    writeFileSync(join(dir, "bin/pi"), "#!/bin/sh\necho 'no such provider' >&2\nexit 1\n");
    expect(yield* model("t9", "fake/fable")).toEqual({
      exit: 1,
      stdout: [],
      stderr: [
        "error: pi --list-models failed, so fake/fable cannot be checked. Run pi --offline --list-models --no-extensions -e npm:bridge -e /x/guard.ts to see why.",
      ],
    });
  }),
);

posixOnly("the desk's own refusal fails the command with its reason", () =>
  Effect.gen(function* () {
    const result = yield* withAnswer(
      (id) => ({ id, status: "refused", reason: "no login for fake/fable" }),
      "t9",
      "fake/fable",
    );
    expect(result).toEqual({
      exit: 1,
      stdout: [],
      stderr: ["error: t9 refused fake/fable: no login for fake/fable"],
    });
  }),
);

posixOnly("an answer to another request leaves this switch unconfirmed", () =>
  Effect.gen(function* () {
    const result = yield* withAnswer(() => ({ id: "1-2-3", status: "refused", reason: "old" }), "t9", "fake/fable");
    expectUnconfirmed(result, "t9");
  }),
);

it.effect.skipIf(process.platform !== "linux")(
  "only a verified builder or judge of the live desk gets a session-bound switch",
  () =>
    Effect.gen(function* () {
      // Keep a child named pi blocked on our stdin pipe. Ubuntu's multicall
      // sleep exits when renamed, and a script would name its interpreter in /proc.
      copyFileSync("/bin/bash", join(dir, "pi"));
      const pi = spawn(join(dir, "pi"), ["-c", "read -r _"]);
      try {
        const pid = pi.pid!;
        const start_ticks = readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")[21];
        const owner = { pid, start_ticks, session: "s8", role: "builder" };
        const folder = join(dir, "state/bercail/desk-siblings");
        mkdirSync(folder);
        const publish = (data: object) =>
          writeFileSync(join(folder, "t8.json"), JSON.stringify({ address: "t8", ...data }));
        const child = (role: string, patch = {}) =>
          terminal("t8", "t8", role, { parent: "t9", pid: process.pid, ...patch });
        const ask = () => model("t8", "fake/fable");
        publish(owner);
        child("bstack-builder", { parent: "other" });
        expect((yield* ask()).exit).toBe(1);
        child("bstack-builder", { pid: process.pid + 10000 });
        expect((yield* ask()).exit).toBe(1);
        child("bstack-builder", { labels: { "bercail.role": "bstack-builder", "bercail.space": "other" } });
        expect((yield* ask()).exit).toBe(1);
        child("bstack-autopilot");
        expect((yield* ask()).exit).toBe(1);
        child("bstack-judge");
        expect((yield* ask()).exit).toBe(1);
        child("bstack-builder");
        const node = spawn(process.execPath, ["-e", "process.title='pi';setTimeout(()=>{},60000)"]);
        try {
          publish({
            ...owner,
            pid: node.pid,
            start_ticks: readFileSync(`/proc/${node.pid}/stat`, "utf8").split(" ")[21],
          });
          expect((yield* ask()).stderr[0]).toContain("native Pi");
        } finally {
          node.kill();
        }
        publish({ ...owner, start_ticks: "0" });
        expect((yield* ask()).exit).toBe(1);
        const path = join(commands(), "t8.json");
        expect(existsSync(path)).toBe(false);
        for (const [role, name] of [
          ["builder", "bstack-builder-gpt"],
          ["judge", "bstack-judge-fable"],
          ["judge", "bstack-judge-sol"],
          ["judge", "bstack-judge-claude"],
        ] as const) {
          child(name);
          publish({ ...owner, role });
          expectUnconfirmed(yield* ask(), "t8");
          expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ ...owner, role, model: "fake/fable" });
        }
        expect(log("hc.log")).not.toMatch(/send|interrupt|keys/);
      } finally {
        pi.kill();
      }
    }),
);

posixOnly("a builder with no parent and a desk with no live Pi take no model request", () =>
  Effect.gen(function* () {
    terminal("t8", "t8", "bstack-builder");
    expect((yield* model("t8", "fake/fable")).stderr).toEqual([
      "error: cannot verify t8 as a running Pi builder of its desk; nothing asked",
    ]);
    expect((yield* model("t7", "fake/fable")).stderr).toEqual(["error: no live terminal t7 (hc ls lists them)"]);
    // A pid that has exited.
    record(spawnSync("true").pid ?? 0);
    expect((yield* model("t9", "fake/fable")).stderr).toEqual([
      `error: t9 has no running Pi desk agent (${records()}/t9.json); start it with bercail-desk-agent`,
    ]);
    expect(existsSync(request()), "no request without a desk agent").toBe(false);
  }),
);
