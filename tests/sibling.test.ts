// bercail sibling (src/commands/sibling.ts): a bstack lead's builder or judge,
// started through hc with the lead's labels, as the argv roles.json gives its
// role. A Proc stand-in records each hc call's argv as the array a child would
// get, answers `get` with the caller's labels or the sibling's next state, and
// `run` with what hc prints. No shell, so it runs on Windows too.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Fiber, Layer, Stream } from "effect";
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import fallback from "../bstack/pi/extensions/fallback.ts";
import { bercail } from "../src/cli.ts";
import { Proc } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";

const STARTED = '{"address":"t658","state":"live"}';
const ROLES = `${process.env.HOME}/.local/share/bercail/pi/roles.json`;
const BUILDER = ["env", "BERCAIL_ROLE=builder", "bercail", "scratch", "run", "--", "pi", "--model", "m"];

let calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
let self = "{}";
let tree: string;
// What hc get says of the sibling, one state a call, text as it is; the last one stays.
let states: Array<object | string> = [];
const working = { state: "live", turn: 0, status: { app: "pi", state: "working" } };
beforeEach(() => {
  calls = [];
  tree = "a".repeat(40);
  self = "{}";
  states = [working];
  vi.stubEnv("HC_BIN", "hc-stand-in");
  vi.stubEnv("HC_TERMINAL_ID", "t657");
  // The Pi running these tests sets its own model in its shell.
  vi.stubEnv("PI_MODEL", "");
  vi.stubEnv("BERCAIL_GPT_AUTHOR", undefined);
  // Nor may the trust store of that Pi answer for this checkout.
  vi.stubEnv("PI_CODING_AGENT_DIR", undefined);
  mkdirSync(`${process.env.HOME}/.local/share/bercail/pi`, { recursive: true });
  writeFileSync(ROLES, JSON.stringify({ "bstack-builder": BUILDER, "bstack-judge": ["pi"] }));
});
afterEach(() => {
  rmSync(`${process.env.HOME}/.config/bercail/config.toml`, { force: true });
  rmSync(`${process.env.HOME}/.local/share/bercail/pi/models`, { force: true });
  vi.unstubAllEnvs();
});

const caller = (labels: Record<string, string>) => {
  self = JSON.stringify({ address: "t657", labels });
};

const hc = Layer.succeed(
  Proc,
  Proc.of({
    lines: () => Stream.empty,
    run: (command, args, options) =>
      Effect.sync(() => {
        // The check for Entire's extension asks git what HEAD has.
        if (command === "git") {
          if (args.includes("write-tree")) return { exitCode: 0, stdout: tree, stderr: "" };
          const ran = spawnSync("git", args, { cwd: options?.cwd, encoding: "utf8" });
          return { exitCode: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
        }
        calls.push({ command, args });
        if (args[0] === "run" && args.includes("crash")) return { exitCode: 1, stderr: "hc lost", stdout: "" };
        const sibling = () => {
          const next = states.length > 1 ? states.shift() : states[0];
          return typeof next === "string" ? next : JSON.stringify(next);
        };
        const stdout = args[0] !== "get" ? STARTED : args[1] === "t657" ? self : sibling();
        return { exitCode: 0, stdout, stderr: "" };
      }),
  }),
);

// The command in this process, reading this test's environment.
const sibling = (...words: Array<string>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(Command.runWith(bercail, { version: manifest.version })(["sibling", ...words]));
    return { ok: Exit.isSuccess(exit), stdout: yield* TestConsole.logLines, stderr: yield* TestConsole.errorLines };
  }).pipe(
    Effect.provide(
      hc.pipe(
        Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        // Merged, not only provided: the command reads HC_TERMINAL_ID through Config too.
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
  );

it.effect("runs the role's argv with the caller's space and issue labels, and the brief as Pi's first message", () =>
  Effect.gen(function* () {
    caller({
      "bercail.role": "agent",
      "bercail.space": "s1",
      "bercail.issue": "app-1",
      "bercail.issue_title": "Repair login",
    });
    const result = yield* sibling("bstack-builder", "--name", "app-1-build", "--cwd", "/w", "Fix the form.\nRun it.");
    expect(result).toEqual({ ok: true, stdout: [STARTED], stderr: [] });
    expect(calls).toEqual([
      { command: "hc-stand-in", args: ["get", "t657", "--json"] },
      {
        command: "hc-stand-in",
        args: [
          "run",
          "--bg",
          "--json",
          "--name",
          "app-1-build",
          "--cwd",
          expect.stringMatching(/[/\\]w$/),
          "--label",
          "bercail.role=bstack-builder",
          "--label",
          "bercail.space=s1",
          "--label",
          "bercail.issue=app-1",
          "--label",
          "bercail.issue_title=Repair login",
          "--",
          ...BUILDER,
          "You are bstack-builder. Your rules are in your system prompt. Work only the task below.\n\n" +
            "Fix the form.\nRun it.\n\nReport with hc send t657 when done or stuck.",
        ],
      },
      { command: "hc-stand-in", args: ["get", "t658", "--json"] },
    ]);
  }),
);

// The real check, in a repo Pi trusts and then does not.
it.effect.skipIf(process.platform === "win32")(
  "in a repo with Entire on, the role loads its extension after bercail's, only while Pi trusts the folder",
  () =>
    Effect.gen(function* () {
      const home = realpathSync(mkdtempSync(join(tmpdir(), "sibling-entire-")));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const repo = join(home, "repo");
      const file = join(repo, ".pi/extensions/entire/index.ts");
      for (const dir of [
        dirname(file),
        join(repo, ".entire"),
        join(home, "agent"),
        join(home, ".local/share/bercail/pi"),
      ])
        mkdirSync(dir, { recursive: true });
      writeFileSync(join(home, ".local/share/bercail/pi/roles.json"), JSON.stringify({ "bstack-builder": BUILDER }));
      writeFileSync(file, "");
      writeFileSync(join(repo, ".entire/settings.json"), "{}");
      const author = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      for (const args of [
        ["init", "-q"],
        ["add", "."],
        [...author, "commit", "-qm", "entire"],
      ])
        expect(spawnSync("git", args, { cwd: repo }).status).toBe(0);
      vi.stubEnv("HOME", home);
      vi.stubEnv("XDG_DATA_HOME", join(home, ".local/share"));
      vi.stubEnv("PI_CODING_AGENT_DIR", join(home, "agent"));
      const launched = (trusted: boolean) =>
        Effect.gen(function* () {
          calls = [];
          writeFileSync(join(home, "agent/trust.json"), JSON.stringify({ [repo]: trusted }));
          expect((yield* sibling("bstack-builder", "--name", "b", "--cwd", repo, "Build it.")).stderr).toEqual([]);
          const args = calls.find((call) => call.args[0] === "run")?.args ?? [];
          return args.slice(args.indexOf("--") + 1, -1);
        });
      expect(yield* launched(true)).toEqual([...BUILDER, "-e", file]);
      expect(yield* launched(false)).toEqual(BUILDER);
    }),
);

it.effect("GPT-only blocks mixed and incomplete roles before hc, then accepts a published Astra builder", () =>
  Effect.gen(function* () {
    const config = `${process.env.HOME}/.config/bercail`;
    const models = `${process.env.HOME}/.local/share/bercail/pi/models`;
    mkdirSync(config, { recursive: true });
    writeFileSync(`${config}/config.toml`, "[bstack]\ngpt_only = true\n");
    const launch = () => sibling("bstack-builder", "--name", "b", "Build it.");
    writeFileSync(models, "claude=claude-bridge/claude-opus-5\n");
    expect((yield* launch()).ok).toBe(false);
    const astra = "openai/gpt-6.3-astra:high";
    writeFileSync(ROLES, JSON.stringify({ "bstack-builder": [...BUILDER.slice(0, -1), astra] }));
    writeFileSync(models, "gpt_only=true\n");
    expect((yield* launch()).ok).toBe(false);
    expect(calls).toEqual([]);
    writeFileSync(models, "gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai-codex/gpt-6.4-sol#high\n");
    expect((yield* launch()).ok).toBe(false);
    writeFileSync(models, "gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.4-sol#high\n");
    expect((yield* launch()).ok).toBe(true);
    expect(calls[1]?.args).toContain(astra);
  }),
);

it.effect("a sibling requires its own pin and strips only a final #word from each model", () =>
  Effect.gen(function* () {
    const config = `${process.env.HOME}/.config/bercail`;
    mkdirSync(config, { recursive: true });
    writeFileSync(`${config}/config.toml`, "[bstack]\ngpt_only = true\n");
    const launch = () => sibling("bstack-builder", "--name", "b", "Build it.");
    const astra = "openai/gpt-6.3-astra";
    const pair = `gpt_only=true\ngpt=${astra}#high\njudge=openai/gpt-6.2-sol`;
    const models = join(dirname(ROLES), "models");
    writeFileSync(models, pair);
    expect((yield* launch()).ok).toBe(false);
    writeFileSync(ROLES, JSON.stringify({ "bstack-builder": [...BUILDER.slice(0, -1), astra] }));
    writeFileSync(models, `${pair}#high #comment\n`);
    expect((yield* launch()).ok).toBe(false);
    expect(calls).toEqual([]);
    writeFileSync(models, `\uFEFF${pair} \n`);
    expect((yield* launch()).ok).toBe(true);
  }),
);

// A role's argv as bercail update writes it, on MODEL.
const on = (role: string, model: string) => ["env", `BERCAIL_ROLE=${role}`, "pi", "--model", model];
const ASTRA = on("judge", "openai/gpt-6.3-astra:high");
const SOL = on("judge", "openai/gpt-6.2-sol:high");
const OPUS = on("judge", "claude-bridge/claude-opus-5-5:high");
// The argv hc was asked to run, between -- and the brief.
const ran = () => calls[1]?.args.slice(calls[1].args.indexOf("--") + 1, -1);

// Drive the deployed role's actual stop handler with the environment hc received.
async function block(args: readonly string[]) {
  for (const word of args) {
    const match = /^(BERCAIL_\w+)=(.*)$/.exec(word);
    if (match) vi.stubEnv(match[1]!, match[2]);
  }
  const handlers = new Map<string, Function>();
  const message = { role: "user", content: [{ type: "text", text: args.at(-1) }] };
  const ctx = {
    sessionManager: { getBranch: () => [{ type: "message", id: "first", message }], getSessionId: () => "session" },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  fallback({
    on: (name: string, handler: Function) => handlers.set(name, handler),
    events: { on: vi.fn() },
    registerProvider: vi.fn(),
    appendEntry: vi.fn(),
    exec: async () => ({ code: 1 }),
  } as any);
  const sol = { role: "assistant", provider: "openai", model: "gpt-6.2-sol" };
  const failure = { ...sol, stopReason: "error", errorMessage: "safety_block" };
  await handlers.get("turn_end")!({ message: failure, messageEntryId: "attempt" }, ctx);
  await handlers.get("agent_before_settle")!({ outcome: "error" }, ctx);
  expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("--after-block"), "error");
  vi.stubEnv("BERCAIL_ROLE", "lead");
}

it.effect("one blocked review starts one independent GLM sibling for that tree and brief, even across restarts", () =>
  Effect.gen(function* () {
    const state = mkdtempSync(join(tmpdir(), "review-"));
    onTestFinished(() => rmSync(state, { recursive: true, force: true }));
    vi.stubEnv("XDG_STATE_HOME", state);
    vi.stubEnv("PI_MODEL", "gpt-6.3-astra");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge-sol": SOL }));
    const replacement = "opencode-go/glm-5.3";
    const models = join(dirname(ROLES), "models");
    const review = (name: string, brief = "Review it.", candidate = tree) => {
      const flags = name === "first" ? [] : ["--after-block"];
      return sibling("bstack-judge-sol", "--candidate", candidate, "--name", name, ...flags, brief);
    };
    const starts = () => calls.filter(({ args }) => args[0] === "run").map(({ args }) => args);
    expect(yield* review("first")).toMatchObject({ ok: true, stderr: [] });
    expect((yield* review("no-block")).ok).toBe(false);
    yield* Effect.promise(() => block(starts()[0]!));
    writeFileSync(models, "glm=opencode-go/glm-5.4\n");
    expect((yield* review("missing")).ok).toBe(false);
    writeFileSync(models, `blocked_review=${replacement}-free\n`);
    expect((yield* review("free")).ok).toBe(false);
    writeFileSync(models, `glm=opencode-go/glm-5.4\nblocked_review=${replacement}\n`);
    expect((yield* review("new-brief", "Different")).ok).toBe(false);
    expect((yield* review("stale", undefined, "b".repeat(40))).ok).toBe(false);
    caller({ "bercail.worked.t8": "glm-5.4" });
    expect((yield* review("changed-authors")).ok).toBe(false);
    caller({});
    expect((yield* review("second")).ok).toBe(true);
    expect((yield* review("again")).stderr.join()).toContain("one GLM try for this change was spent");
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).toContain(`${replacement}:high`);
    expect(starts()[1]!.at(-1)).toEqual(starts()[0]!.at(-1));
    for (const args of starts()) expect(args).toContain(`BERCAIL_CANDIDATE=${tree}`);

    tree = "b".repeat(40);
    expect((yield* review("first")).ok).toBe(true);
    yield* Effect.promise(() => block(starts()[2]!));
    expect((yield* review("crash")).stderr.join()).toContain("hc lost");
    expect((yield* review("restart")).stderr.join()).toContain("Simon decides");
    expect((yield* review("first")).ok).toBe(false);
    expect(starts()).toHaveLength(4);

    tree = "c".repeat(40);
    caller({ "bercail.worked.t8": "glm-5.2-flash" });
    expect((yield* review("first")).ok).toBe(true);
    yield* Effect.promise(() => block(starts()[4]!));
    expect((yield* review("author")).stderr.join()).toContain("no independent paid reviewer");
    expect(starts()).toHaveLength(5);
  }),
);

it.effect("a GPT lead gets only the Sol judge even when the trial asks for Fable", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    vi.stubEnv("PI_MODEL", "gpt-6.3-astra");
    const fable = on("judge", "claude-bridge/claude-fable-5-2");
    writeFileSync(
      ROLES,
      JSON.stringify({ "bstack-judge": ASTRA, "bstack-judge-fable": fable, "bstack-judge-sol": SOL }),
    );
    for (const role of ["bstack-judge", "bstack-judge-fable", "bstack-judge-sol"]) {
      calls = [];
      expect((yield* sibling(role, "--name", "j", "Review it.")).ok).toBe(true);
      expect(ran()).toEqual([
        "env",
        "BERCAIL_ROLE=judge",
        "BERCAIL_AUTHOR_MODELS=gpt-6.3-astra",
        "BERCAIL_SOL_JUDGE=openai/gpt-6.2-sol",
        ...SOL.slice(2),
      ]);
      expect(calls[1]?.args).toContain("bercail.role=bstack-judge-sol");
    }
  }),
);

it.effect("a GPT lead on Kimi still requires a verified Sol judge, even through a trial alias", () =>
  Effect.gen(function* () {
    vi.stubEnv("PI_MODEL", "kimi-k3.1-pro");
    vi.stubEnv("BERCAIL_GPT_AUTHOR", "gpt-6.3-astra");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge-fable": OPUS, "bstack-judge-sol": SOL }));
    for (const role of ["bstack-judge-sol", "bstack-judge-fable"]) {
      calls = [];
      expect((yield* sibling(role, "--name", "j", "Review it.")).ok).toBe(true);
      expect(ran()).toContain("BERCAIL_SOL_JUDGE=openai/gpt-6.2-sol");
      expect(ran()).toContain("BERCAIL_AUTHOR_MODELS=kimi-k3.1-pro,gpt-6.3-astra");
    }
    vi.stubEnv("BERCAIL_GPT_AUTHOR", "gpt-6.2-sol");
    expect((yield* sibling("bstack-judge-sol", "--name", "j", "Review it.")).ok).toBe(false);
  }),
);

it.effect("a GPT lead can use a published GPT-only Sol judge without the mixed alias", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    vi.stubEnv("PI_MODEL", "openai/gpt-6.3-astra:high");
    const config = `${process.env.HOME}/.config/bercail`;
    mkdirSync(config, { recursive: true });
    writeFileSync(`${config}/config.toml`, "[bstack]\ngpt_only = true\n");
    writeFileSync(
      `${process.env.HOME}/.local/share/bercail/pi/models`,
      "gpt_only=true\ngpt=openai-codex/gpt-6.3-astra\njudge=openai-codex/gpt-6.2-sol\n",
    );
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": on("judge", "openai-codex/gpt-6.2-sol:medium") }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(true);
    expect(ran()).toContain("BERCAIL_SOL_JUDGE=openai-codex/gpt-6.2-sol");
  }),
);

it.effect("a GPT lead refuses missing, misrouted and self-reviewing Sol instead of taking Claude", () =>
  Effect.gen(function* () {
    for (const [lead, sol, reason] of [
      ["gpt-6.3-astra", undefined, "OpenAI Sol"],
      ["gpt-6.3-astra", OPUS, "OpenAI Sol"],
      ["gpt-6.3-astra", on("judge", "other/gpt-6.2-sol"), "OpenAI Sol"],
      ["openai-codex/gpt-6.2-sol:low", SOL, "worked on this change"],
    ] as const) {
      calls = [];
      vi.stubEnv("PI_MODEL", lead);
      writeFileSync(
        ROLES,
        JSON.stringify({ "bstack-judge": OPUS, "bstack-judge-sol": sol, "bstack-judge-claude": OPUS }),
      );
      const result = yield* sibling("bstack-judge", "--name", "j", "Review it.");
      expect(result.ok).toBe(false);
      expect(result.stderr.at(-1)).toContain(reason);
      expect(ran()).toBeUndefined();
    }
  }),
);

it.effect("a judge knows which lead model must not stand in for it on a limit", () =>
  Effect.gen(function* () {
    vi.stubEnv("PI_MODEL", "opencode-go/kimi-k3.1-pro:high");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": ASTRA }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(true);
    expect(ran()).toContain("BERCAIL_AUTHOR_MODELS=kimi-k3.1-pro");
  }),
);

it.effect("a non-GPT lead still needs an independent stand-in for its own model", () =>
  Effect.gen(function* () {
    vi.stubEnv("PI_MODEL", "claude-opus-5-5");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": OPUS, "bstack-judge-claude": OPUS }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(false);
    expect(ran()).toBeUndefined();
    calls = [];
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": OPUS, "bstack-judge-sol": SOL }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(true);
    expect(ran()).toEqual([...SOL.slice(0, 2), "BERCAIL_AUTHOR_MODELS=claude-opus-5-5", ...SOL.slice(2)]);
  }),
);

const SONNET = on("judge", "claude-bridge/claude-sonnet-5-5:high");

it.effect("a judge on the model a builder fell back to is swapped, and told every model that did the work", () =>
  Effect.gen(function* () {
    caller({ "bercail.worked.t657": "claude-opus-5-5", "bercail.worked.t700": "gpt-6.3-astra,claude-sonnet-5-5" });
    vi.stubEnv("PI_MODEL", "claude-opus-5-5");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": SONNET, "bstack-judge-sol": SOL }));
    const result = yield* sibling("bstack-judge", "--name", "j", "Review it.");
    expect(result.stderr).toEqual([
      "bercail sibling: bstack-judge runs on claude-sonnet-5-5, which worked on this change in this or another version; starting it on openai/gpt-6.2-sol:high",
    ]);
    expect(ran()).toEqual([
      ...SOL.slice(0, 2),
      "BERCAIL_AUTHOR_MODELS=claude-opus-5-5,gpt-6.3-astra,claude-sonnet-5-5",
      ...SOL.slice(2),
    ]);
  }),
);

it.effect("a judge on a newer version of a builder's model is swapped, and Sol is not taken for Astra", () =>
  Effect.gen(function* () {
    caller({ "bercail.worked.t700": "claude-sonnet-4-6,gpt-6.3-astra" });
    vi.stubEnv("PI_MODEL", "claude-opus-5-5");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": SONNET, "bstack-judge-sol": SOL }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(true);
    expect(ran()).toContain("openai/gpt-6.2-sol:high");
  }),
);

it.effect("a judge on a model the lead switched away from is refused when every stand-in worked too", () =>
  Effect.gen(function* () {
    caller({ "bercail.worked.t657": "gpt-6.3-astra,gpt-6.2-sol,claude-opus-5-5" });
    vi.stubEnv("PI_MODEL", "claude-opus-5-5");
    writeFileSync(
      ROLES,
      JSON.stringify({ "bstack-judge": ASTRA, "bstack-judge-sol": SOL, "bstack-judge-claude": OPUS }),
    );
    const result = yield* sibling("bstack-judge", "--name", "j", "Review it.");
    expect(result.ok).toBe(false);
    expect(result.stderr.at(-1)).toContain("report review blocked");
    expect(ran()).toBeUndefined();
  }),
);

it.effect("with an empty PI_MODEL a judge goes by the lead's record, and without one is refused", () =>
  Effect.gen(function* () {
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": OPUS, "bstack-judge-sol": SOL }));
    caller({ "bercail.worked.t657": "claude-opus-5-5" });
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).ok).toBe(true);
    expect(ran()).toEqual([...SOL.slice(0, 2), "BERCAIL_AUTHOR_MODELS=claude-opus-5-5", ...SOL.slice(2)]);
    calls = [];
    // A builder's record says nothing of the lead's own model.
    caller({ "bercail.worked.t700": "gpt-6.3-astra" });
    const result = yield* sibling("bstack-judge", "--name", "j", "Review it.");
    expect(result.ok).toBe(false);
    expect(result.stderr.at(-1)).toContain("PI_MODEL is empty");
    expect(ran()).toBeUndefined();
  }),
);

it.effect("a judge on another model than the lead's, and a builder on the lead's, run as written", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    vi.stubEnv("PI_MODEL", "claude-opus-5-5");
    const builder = on("builder", "claude-bridge/claude-opus-5-5:high");
    writeFileSync(ROLES, JSON.stringify({ "bstack-judge": ASTRA, "bstack-judge-sol": SOL, "bstack-builder": builder }));
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).stderr).toEqual([]);
    expect(ran()).toEqual([...ASTRA.slice(0, 2), "BERCAIL_AUTHOR_MODELS=claude-opus-5-5", ...ASTRA.slice(2)]);
    calls = [];
    expect((yield* sibling("bstack-builder", "--name", "b", "Build it.")).stderr).toEqual([]);
    expect(ran()).toEqual(builder);
  }),
);

it.effect("a caller with no issue gives the sibling no issue labels", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1", "bercail.issue": "" });
    expect((yield* sibling("bstack-judge", "--name", "judge", "Review it.")).ok).toBe(true);
    expect(calls[1]?.args.filter((word) => word.startsWith("bercail."))).toEqual([
      "bercail.role=bstack-judge",
      "bercail.space=s1",
    ]);
  }),
);

it.effect("outside an hc terminal it says so and starts nothing", () =>
  Effect.gen(function* () {
    vi.stubEnv("HC_TERMINAL_ID", "");
    caller({ "bercail.space": "s1" });
    expect(yield* sibling("bstack-builder", "--name", "b", "Fix it.")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["bercail sibling: not in an hc terminal (HC_TERMINAL_ID is empty); ask the person to open a desk"],
    });
    expect(calls).toEqual([]);
  }),
);

it.effect("a role roles.json does not have names the ones it has and starts nothing", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    expect(yield* sibling("bstack-judge-fable", "--name", "j", "Review it.")).toEqual({
      ok: false,
      stdout: [],
      stderr: [`bercail sibling: no bstack role bstack-judge-fable in ${ROLES} (it has: bstack-builder, bstack-judge)`],
    });
    expect(calls).toEqual([]);
  }),
);

it.effect("with no roles.json it asks for bercail update and starts nothing", () =>
  Effect.gen(function* () {
    rmSync(ROLES);
    caller({ "bercail.space": "s1" });
    expect(yield* sibling("bstack-builder", "--name", "b", "Fix it.")).toEqual({
      ok: false,
      stdout: [],
      stderr: [`bercail sibling: cannot read ${ROLES}; run bercail update`],
    });
    expect(calls).toEqual([]);
  }),
);

// The forked command's polls: each time it has asked hc of the sibling once
// more, half a second on the TestClock, POLLS times.
const waited = (polls: number) =>
  Effect.gen(function* () {
    for (let i = 1; i <= polls; i++) {
      yield* Effect.promise(() =>
        vi.waitFor(() => expect(calls.filter((call) => call.args[1] === "t658")).toHaveLength(i), { interval: 1 }),
      );
      yield* TestClock.adjust("500 millis");
    }
  });

it.effect("returns only once Pi is at work on the brief, which hc cannot know with no launch task", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    const idle = { state: "live", turn: 0, status: { app: "pi", state: "idle" } };
    states = [{ state: "live", turn: 0, status: null }, idle, working];
    const run = yield* Effect.forkChild(sibling("bstack-judge", "--name", "j", "Review it."));
    yield* waited(2);
    expect(yield* Fiber.join(run)).toEqual({ ok: true, stdout: [STARTED], stderr: [] });
    expect(calls.filter((call) => call.args[1] === "t658")).toHaveLength(3);
  }),
);

it.effect("a sibling that exits before it takes the brief fails with what to read", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    states = [{ state: "finished", turn: 0 }];
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).stderr).toEqual([
      "bercail sibling: j exited before it took the brief: hc read j",
    ]);
  }),
);

it.effect("a sibling blocked or in error before it takes the brief fails with what to read", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    for (const state of ["blocked", "error"]) {
      states = [{ state: "live", turn: 0, status: { app: "pi", state } }];
      expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).stderr.at(-1), state).toBe(
        `bercail sibling: j is ${state} before it took the brief: hc read j`,
      );
    }
  }),
);

it.effect("a sibling hc cannot describe once started fails saying it was started", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    states = ["not json"];
    expect((yield* sibling("bstack-judge", "--name", "j", "Review it.")).stderr).toEqual([
      "bercail sibling: j started, but hc cannot say whether it took the brief: hc read j",
    ]);
  }),
);

it.effect("a sibling still idle after a minute fails with what to do", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1" });
    states = [{ state: "live", turn: 0, status: { app: "pi", state: "idle" } }];
    const run = yield* Effect.forkChild(sibling("bstack-judge", "--name", "j", "Review it."));
    yield* waited(120);
    expect((yield* Fiber.join(run)).stderr).toEqual([
      "bercail sibling: j has not started on the brief after a minute: hc read j",
    ]);
  }),
);
