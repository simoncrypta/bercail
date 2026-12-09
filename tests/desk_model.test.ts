// bercail desk model (src/commands/desk.ts): Shep, for the person, switches a
// live desk's model through the desk's Pi extension, never through chat. In
// process with a private HOME, stand-in hc and pi first on PATH, and the test
// clock: the desk's answer is written by a fiber that moves the clock past each
// 0.2 s poll. tests/desk_model.bats keeps the live proof on the installed Pi.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Fiber, Layer } from "effect";
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { platformLayer } from "../src/platform/layer.ts";

// The stand-ins are sh scripts.
const posixOnly = it.effect.skipIf(process.platform === "win32");

let dir: string;
const records = () => join(dir, "state/bercail/desk-sessions");
const commands = () => join(dir, "state/bercail/desk-commands");
const request = () => join(commands(), "t9.json");
const log = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");

// A terminal hc get prints by name.
const terminal = (name: string, address: string, role: string) =>
  writeFileSync(
    join(dir, "terms", `${name}.json`),
    JSON.stringify({ address, state: "live", labels: { "bercail.role": role, "bercail.space": "sp1" } }),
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

// The command in this process, its words after -- as bin/bercail passes them,
// and the lines this run printed.
const model = (...words: Array<string>) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* Effect.exit(
      Command.runWith(bercail, { version: manifest.version })(["desk", "model", "--", ...words]),
    );
    return {
      ok: Exit.isSuccess(exit),
      stdout: (yield* TestConsole.logLines).slice(out),
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
  );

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
    expect(result).toEqual({ ok: true, stdout: ["t9 switched to fake/fable:medium (was fake/opus:high)"], stderr: [] });
    expect(log("pi.log"), "listed with the lead's extensions").toBe(
      "--offline --list-models -e npm:bridge -e /x/guard.ts\n",
    );
  }),
);

posixOnly("a busy desk keeps the request for its next idle moment, and nothing is typed into it", () =>
  Effect.gen(function* () {
    const result = yield* model("t9", "fake/fable");
    expect(result).toEqual({
      ok: true,
      stdout: ["t9 is busy: it switches to fake/fable when its current run ends"],
      stderr: [],
    });
    const body = readFileSync(request(), "utf8");
    const { id } = JSON.parse(body);
    expect(id).toMatch(new RegExp(`^\\d+-${process.pid}-\\d+$`));
    expect(body, "jq's layout").toBe(`${JSON.stringify({ id, pid: process.pid, model: "fake/fable" }, null, 2)}\n`);
    expect(log("hc.log")).toBe("get t9 --json\n");
  }),
);

posixOnly("the request is private: its file 600 in a folder only its owner opens", () =>
  Effect.gen(function* () {
    expect((yield* model("t9", "fake/fable")).ok).toBe(true);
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
    expect((yield* model("t9", "fake/fable")).ok).toBe(true);
    expect(log("pi.env")).toBe("ANTHROPIC_MODEL\n");
  }),
);

posixOnly("a model Pi does not list, a bare id, or other words are refused before any request", () =>
  Effect.gen(function* () {
    expect(yield* model("t9", "fake/nope:high")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: Pi has no model fake/nope. pi --list-models lists the ones you can use."],
    });
    expect(yield* model("t9", "fable")).toEqual({
      ok: false,
      stdout: [],
      stderr: [
        "error: bercail desk model takes PROVIDER/MODEL[:thinking], as pi --list-models names it (claude-bridge/claude-opus-5-5:high), not fable",
      ],
    });
    expect((yield* model("t9")).stderr).toEqual(["error: usage: bercail desk model DESK PROVIDER/MODEL[:thinking]"]);
    expect((yield* model("t9", "fake/fable", "x")).stderr).toEqual([
      "error: usage: bercail desk model DESK PROVIDER/MODEL[:thinking]",
    ]);
    expect(existsSync(request()), "no request").toBe(false);
  }),
);

posixOnly(
  "a model with a Unicode space, an answer path that is a folder, or a wait that is no whole number asks nothing",
  () =>
    Effect.gen(function* () {
      expect((yield* model("t9", "fake/fa\u2003ble")).stderr[0]).toMatch(/^error: bercail desk model takes /);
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
      ok: false,
      stdout: [],
      stderr: [
        "error: pi --list-models failed, so fake/fable cannot be checked. Run pi --offline --list-models -e npm:bridge -e /x/guard.ts to see why.",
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
      ok: false,
      stdout: [],
      stderr: ["error: t9 refused fake/fable: no login for fake/fable"],
    });
  }),
);

posixOnly("an answer to another request is not this one's: the desk is still busy", () =>
  Effect.gen(function* () {
    const result = yield* withAnswer(() => ({ id: "1-2-3", status: "refused", reason: "old" }), "t9", "fake/fable");
    expect(result).toEqual({
      ok: true,
      stdout: ["t9 is busy: it switches to fake/fable when its current run ends"],
      stderr: [],
    });
  }),
);

posixOnly("only a running Pi desk takes a model", () =>
  Effect.gen(function* () {
    terminal("t8", "t8", "bstack-builder");
    expect((yield* model("t8", "fake/fable")).stderr).toEqual([
      "error: t8 is not a live desk; only a desk (label bercail.role=agent) switches model",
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
