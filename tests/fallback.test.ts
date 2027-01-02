import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import deskExtension, { modelWatch, startTicks } from "../config/pi/extensions/bercail-desk.ts";
import { configured, roleIs } from "./bstack_fixture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const now = Date.parse("2026-11-28T12:00:00Z");
const hour = 3600;
const opus = { provider: "pi-claude-cli", id: "claude-opus-5-5" };
const cliFable = { provider: "pi-claude-cli", id: "claude-fable-5-2" };
const cliLines = "claude=pi-claude-cli/claude-opus-5-5#high\nfable=pi-claude-cli/claude-fable-5-2\n";
const bridgeLines = "claude=claude-bridge/claude-opus-5-5#high\nfable=claude-bridge/claude-fable-5-2\n";

const piCompaction = SettingsManager.prototype.getCompactionSettings;

let dir: string;
let fallback: (pi: any) => void;
// The extension reads its profile's models file from the folder above its own, so each test
// imports a copy in its own temp profile, as the live proof does.
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fallback-"));
  for (const key of Object.keys(process.env))
    if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_)/.test(key) || key === "BASH_ENV") vi.stubEnv(key, undefined);
  for (const key of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
    "TMPDIR",
  ])
    vi.stubEnv(key, dir);
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "profile/extensions"), { recursive: true });
  for (const name of ["fallback.ts", "model-pin.ts", "provider-error.ts"])
    copyFileSync(join(root, "bstack/pi/extensions", name), join(dir, "profile/extensions", name));
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "bin/hc"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${dir}/hc.log'\n`, { mode: 0o755 });
  compactAt("");
  claudeAuth({ loggedIn: true, authMethod: "claude.ai" });
  vi.stubEnv("PATH", `${dir}/bin:${process.env.PATH}`);
  fallback = (await import(join(dir, "profile/extensions/fallback.ts"))).default;
  vi.stubEnv("BERCAIL_GPT_AUTHOR", undefined);
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(globalThis, Symbol.for("bercail.fallback.compaction"));
  SettingsManager.prototype.getCompactionSettings = piCompaction;
  rmSync(dir, { recursive: true, force: true });
});

// A stand-in claude: it logs its argv and answers `claude auth status --json` with AUTH.
const claudeAuth = (auth: object) =>
  writeFileSync(
    join(dir, "bin/claude"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >>'${dir}/claude.log'\nprintf '%s\\n' '${JSON.stringify(auth)}'\n`,
    { mode: 0o755 },
  );

// A stand-in bercail, whose `config get bstack compact_at` prints VALUE, or fails as an unset key does.
const compactAt = (value: string) =>
  writeFileSync(
    join(dir, "bin/bercail"),
    `#!/bin/sh\n[ "$*" = "config get bstack compact_at" ] && [ -n '${value}' ] && echo '${value}'\n`,
    { mode: 0o755 },
  );

// pi-claude-cli's failed turn on a limit, as real Pi 1.6.1 hands it to turn_end.
const limit = (details: object, errorMessage = "You've hit your Opus limit · resets 5pm (America/Toronto)") => ({
  role: "assistant",
  stopReason: "error",
  provider: "pi-claude-cli",
  model: "claude-opus-5-5",
  errorMessage,
  diagnostics: [
    {
      type: "pi-claude-cli.rate-limit",
      timestamp: now,
      details: { isUsingOverage: false, overageStatus: "rejected", ...details },
    },
  ],
});
const opusLimit = { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: now / 1000 + hour };

// A host event fixture, not a model or provider: a desk on MODEL in a Pi that loaded the LOADED
// providers. `claude` and `hc` still run as the PATH stand-ins.
function host(model: { provider: string; id: string }, loaded: string[], level = "high", cwd?: string) {
  const branch: any[] = [{ type: "message", id: "user-1", message: { role: "user" } }];
  const handlers = new Map<string, Function>();
  const setModel = vi.fn(async (_model: unknown) => true);
  const api: any = {
    events: new EventEmitter(),
    getSessionName: () => "desk",
    setSessionName: vi.fn(),
    on: (name: string, handler: Function) => handlers.set(name, handler),
    getThinkingLevel: () => level,
    setThinkingLevel: (next: string) => {
      if (next === level) return;
      level = next;
      void emit("thinking_level_select", { level });
    },
    setModel,
    registerProvider: vi.fn(),
    appendEntry: (customType: string, data: unknown) =>
      ctx.sessionManager.getBranch().push({ type: "custom", customType, data, id: `entry-${branch.length}` }),
    exec: async (name: string, args: string[]) => {
      const out = spawnSync(name, args, { cwd, encoding: "utf8" });
      return { code: out.status, stdout: out.stdout, stderr: out.stderr };
    },
  };
  const ctx: any = {
    model,
    isIdle: () => true,
    abort: vi.fn(),
    mode: "json",
    ui: { notify: vi.fn(), setStatus: vi.fn() },
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
      getSessionId: () => "session-1b44",
      getSessionFile: () => join(dir, "session.jsonl"),
    },
    modelRegistry: {
      find: (provider: string, id: string) => (loaded.includes(provider) ? { provider, id } : undefined),
    },
    getContextUsage: () => undefined,
  };
  deskExtension(api);
  const deskHandlers = new Map(handlers);
  fallback(api);
  // The wrapper loads the desk last. Pi awaits each handler, but not the thinking event itself.
  const emit = (name: string, event: unknown = {}) => {
    const result = handlers.get(name)?.(event, ctx);
    if (name === "model_select" || name === "thinking_level_select")
      return Promise.resolve(result).then(() => deskHandlers.get(name)?.(event, ctx));
    return result;
  };
  return {
    emit,
    ctx,
    think: api.setThinkingLevel,
    idle: modelWatch(api, ctx),
    setSessionName: api.setSessionName,
    setModel,
    codexStream: () => {
      const provider = api.registerProvider.mock.calls.find(([name]: [string]) => name === "openai-codex")?.[1];
      return provider?.streamSimple as (model: any, context: any, options: any) => { result(): Promise<any> };
    },
    entries: (customType: string): any[] =>
      ctx.sessionManager.getBranch().filter((entry: any) => entry.customType === customType),
    // One turn that ends with MESSAGE, through to the settle hook, with the clock run past any pause.
    async turn(message: any, headers?: Record<string, string>, providerEvent?: { api: string; data: unknown }) {
      await emit("session_start");
      return this.settle(message, headers, providerEvent);
    },
    // The same turn in the running session; RUN is how far the clock may go to finish a pause.
    async settle(
      message: any,
      headers?: Record<string, string>,
      providerEvent?: { api: string; data: unknown },
      run = 24 * hour * 1000,
    ) {
      await emit("turn_start");
      if (typeof message === "function") message = await message();
      if (providerEvent) await emit("provider_stream_event", providerEvent);
      if (headers) await emit("after_provider_response", { status: 429, headers });
      await emit("turn_end", { message, messageEntryId: "attempt-1" });
      const settled = emit("agent_before_settle", {
        outcome: message.stopReason === "error" ? "error" : "completed",
        entries: [],
        context: { contextEntries: [] },
      });
      await vi.advanceTimersByTimeAsync(run);
      return settled;
    },
  };
}

it.each([
  ["the plan the pause waits on, before its saved reset", "pi-claude-cli/claude-fable-5-2"],
  ["another plan", "openai/gpt-6.3-astra"],
])("a hand switch in a pause continues the request on %s", async (_what, to) => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const desk = host(opus, ["pi-claude-cli", "openai"]);
  const commands = join(dir, "bercail/desk-commands");
  mkdirSync(commands, { recursive: true });
  let switchedAt = Infinity;
  desk.setModel.mockImplementation(async () => {
    switchedAt = Date.now();
    return true;
  });
  setTimeout(
    () => writeFileSync(join(commands, "t9.json"), JSON.stringify({ id: "try", pid: process.pid, model: to })),
    500,
  );
  const result = await desk.turn(limit({ ...opusLimit, rateLimitType: "seven_day" }));
  expect(switchedAt).toBeLessThan(now + 5000);
  expect(desk.setModel.mock.calls).toEqual([[as(to)]]);
  expect(JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8"))).toMatchObject({
    status: "switched",
    model: `${to}:high`,
  });
  expect(desk.entries("bercail-desk-model")).toHaveLength(1);
  expect(result).toMatchObject({ continue: true, entries: [{ details: { to } }] });
});

it("Esc during model selection stops the run and the switch receipt says so", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const desk = host(opus, ["pi-claude-cli", "openai"]);
  const commands = join(dir, "bercail/desk-commands");
  mkdirSync(commands, { recursive: true });
  writeFileSync(join(commands, "t9.json"), JSON.stringify({ id: "switch", pid: process.pid, model: "openai/astra" }));
  let dialog: { handleInput(key: string): void };
  desk.ctx.mode = "tui";
  desk.ctx.ui.custom = (build: Function) => {
    dialog = build(null, null, { matches: () => true }, () => {});
  };
  desk.setModel.mockImplementation(async (model) => {
    desk.emit("model_select", { model });
    dialog.handleInput("Esc");
    return true;
  });
  const result = await desk.turn(limit(opusLimit));
  expect(result.continue).toBe(false);
  expect(desk.ctx.abort).toHaveBeenCalledOnce();
  expect(desk.setSessionName).toHaveBeenLastCalledWith("desk");
  expect(JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8"))).toMatchObject({
    status: "switched",
    stopped: "by the person",
  });
});

it.skipIf(process.platform !== "linux").each(["lead", "builder", "judge"])(
  "%s takes explicit idle and paused switches, a provider with a saved limit included",
  async (role) => {
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    if (role !== "lead") {
      vi.stubEnv("BERCAIL_SIBLING", "1");
      vi.stubEnv("BERCAIL_ROLE", role);
    }
    const desk = host({ provider: "openai", id: role === "judge" ? "gpt-6.2-sol" : "gpt-6.3-astra" }, [
      "openai",
      "fake",
    ]);
    const commands = join(dir, "bercail/desk-commands");
    mkdirSync(commands, { recursive: true });
    const owner = {
      pid: process.pid,
      session: desk.ctx.sessionManager.getSessionId(),
      start_ticks: startTicks(readFileSync("/proc/self/stat", "utf8")),
      role: process.env.BERCAIL_ROLE,
    };
    const ask = (id: string, model: string) =>
      writeFileSync(join(commands, "t9.json"), JSON.stringify({ ...owner, id, model }));
    const reply = () => JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8"));
    ask("idle", "openai/manual");
    await desk.idle();
    expect(reply()).toMatchObject({ id: "idle", status: "switched", model: "openai/manual:high" });
    desk.ctx.model = { provider: "openai", id: "manual" };
    ask("paused", "openai/another");
    let resumed = Infinity;
    desk.ctx.ui.setStatus.mockImplementation((_: string, status: string) => {
      if (!status) resumed = Date.now();
    });
    const result = await desk.turn(
      {
        role: "assistant",
        stopReason: "error",
        provider: "openai",
        model: "manual",
        errorMessage: "429 rate_limit_error",
      },
      { "retry-after": "10" },
    );
    expect(reply()).toMatchObject({ id: "paused", status: "switched", model: "openai/another:high" });
    expect(resumed).toBeLessThan(now + 10_000);
    expect(result).toMatchObject({ continue: true, entries: [{ details: { to: "openai/another" } }] });
    expect(desk.setModel).toHaveBeenCalledTimes(2);
  },
);

it("a refused switch leaves the original quota deadline intact", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const desk = host(opus, ["pi-claude-cli"]);
  const commands = join(dir, "bercail/desk-commands");
  mkdirSync(commands, { recursive: true });
  writeFileSync(join(commands, "t9.json"), JSON.stringify({ id: "unknown", pid: process.pid, model: "missing/model" }));
  let resumed = Infinity;
  desk.ctx.ui.setStatus.mockImplementation((_: string, status: string) => {
    if (!status) resumed = Date.now();
  });
  const result = await desk.turn(limit({ ...opusLimit, resetsAt: now / 1000 + 10 }));
  expect(JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8")).status).toBe("refused");
  expect(resumed).toBe(now + 10_000);
  expect(result.continue).toBe(true);
  expect(desk.setModel).not.toHaveBeenCalled();
});

it("a pi-claude-cli limit pauses until the reset its diagnostic names", async () => {
  const desk = host(opus, ["pi-claude-cli"]);

  // Text that names no limit: only the diagnostic says this is one.
  const settled = await desk.turn(limit(opusLimit, "request failed"));

  expect(desk.entries("bercail-fallback-pause").map((entry) => [entry.data.model, entry.data.until])).toEqual([
    ["pi-claude-cli/claude-opus-5-5", now + hour * 1000],
  ]);
  expect(settled.continue).toBe(true);
});

it("a desk on Opus moves down its chain on an Opus limit, never to Fable", async () => {
  chainProfile(kimi, cliLines);
  const desk = host(opus, ["pi-claude-cli", "openai", "opencode-go"]);

  const settled = await desk.turn(limit(opusLimit));

  expect(desk.setModel.mock.calls).toEqual([[as("openai/gpt-6.3-astra")]]);
  expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  expect(settled.continue).toBe(true);
});

it.each(["shep", "discuss"])("%s can navigate but not summarize a branch on a free model", async (role) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const desk = host(opus, ["pi-claude-cli"]);
  const tree = (userWantsSummary: boolean) => desk.emit("session_before_tree", { preparation: { userWantsSummary } });
  expect(await tree(true)).toBeUndefined();
  desk.ctx.model = { provider: "fake", id: "model-free" };
  expect(await tree(true)).toEqual({ cancel: true });
  expect(await tree(false)).toBeUndefined();
});

it("a desk on pi-claude-cli's Opus does not take the bridge's Opus as a step", async () => {
  writeFileSync(join(dir, "profile/models"), `${bridgeLines}opencode=${kimi}\n`);
  const desk = host(opus, ["claude-bridge", "pi-claude-cli", "opencode-go"]);

  await desk.turn(limit(opusLimit));

  expect(desk.setModel).not.toHaveBeenCalled();
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { until: now + hour * 1000 } }]);
});

it("a role with no model of its own takes no stand-in when the models file has no claude line", async () => {
  writeFileSync(join(dir, "profile/models"), "fable=pi-claude-cli/claude-fable-5-2\n");
  const desk = host(undefined as any, ["pi-claude-cli"]);

  await desk.turn(limit(opusLimit));

  expect(desk.setModel).not.toHaveBeenCalled();
});

it("a judge on Fable does not dodge a plan window on the other Claude provider", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  writeFileSync(join(dir, "profile/models"), bridgeLines);
  const judge = host(cliFable, ["claude-bridge", "pi-claude-cli"]);

  await judge.turn({
    ...limit({ status: "rejected", rateLimitType: "five_hour", resetsAt: now / 1000 + hour }),
    model: "claude-fable-5-2",
  });

  expect(judge.setModel).not.toHaveBeenCalled();
  expect(judge.entries("bercail-fallback-pause").map((entry) => entry.data.until)).toEqual([now + hour * 1000]);
});

it("a resumed or manually selected model can take input, compact, navigate and work", async () => {
  const desk = host(opus, ["openai", "pi-claude-cli"]);
  await desk.emit("session_start", { reason: "resume" });
  await desk.emit("turn_start");
  desk.ctx.model = { provider: "openai", id: "manual" };
  await desk.emit("model_select", { model: desk.ctx.model });
  for (const hook of ["input", "session_before_compact", "session_before_tree", "turn_start"])
    expect(await desk.emit(hook)).toBeUndefined();
  expect(desk.ctx.abort).not.toHaveBeenCalled();
  expect(desk.ctx.ui.notify).not.toHaveBeenCalled();
  expect(desk.setModel).not.toHaveBeenCalled();
});

const astra = "openai/gpt-6.3-astra";
const bridgeOpus = "claude-bridge/claude-opus-5-5";
const kimi = "opencode-go/kimi-k3.1-pro";
const sonnet = "claude-bridge/claude-sonnet-5-6";
const glm = "opencode-go/glm-5.4";
const as = (name: string) => ({ provider: name.split("/")[0], id: name.slice(name.indexOf("/") + 1) });
// A profile as deploy writes it: the Claude lines, the GPT and OpenCode Go picks, then the judge's steps.
const chainProfile = (opencode = kimi, lines = bridgeLines) =>
  writeFileSync(
    join(dir, "profile/models"),
    `${lines}gpt=${astra}#high\nopencode=${opencode}\nsonnet=${sonnet}\nglm=${glm}\n`,
  );
const failed = (name: string, errorMessage = "429 rate_limit_error") => ({
  role: "assistant",
  stopReason: "error",
  provider: as(name).provider,
  model: as(name).id,
  errorMessage,
});
const gptLimit = (
  model: { provider: string; id: string },
  errorMessage = "You have hit your ChatGPT usage limit. Try again in ~60 min.",
) => failed(`${model.provider}/${model.id}`, errorMessage);
// The bridge's headers for a Claude plan window that lifts at RESET.
const claudeWindow = (reset: number) => ({
  "anthropic-ratelimit-unified-status": "rejected",
  "anthropic-ratelimit-unified-representative-claim": "five_hour",
  "anthropic-ratelimit-unified-reset": String(reset / 1000),
});

it.each([
  ["lead", astra, bridgeOpus],
  ["builder", astra, bridgeOpus],
  ["autopilot", astra, bridgeOpus],
  ["web-reader", astra, kimi],
  ["judge", "openai/gpt-6.2-sol", sonnet],
])(
  "a %s on %s takes %s on a plan limit, and goes back at the first user message after reset",
  async (role, own, to) => {
    if (role !== "lead") vi.stubEnv("BERCAIL_ROLE", role);
    if (role === "judge") vi.stubEnv("BERCAIL_SOL_JUDGE", own);
    chainProfile();
    const desk = host(as(own), ["openai", "claude-bridge", "opencode-go"]);
    desk.setModel.mockImplementation(async (next) => {
      desk.ctx.model = next;
      await desk.emit("model_select", { model: next });
      return true;
    });
    const result = await desk.turn(gptLimit(as(own)));
    expect(result).toMatchObject({
      continue: true,
      entries: [{ customType: "bercail-fallback", details: { from: own, to } }],
    });
    expect(desk.entries("bercail-fallback-pause")).toEqual([]);
    expect(desk.ctx.model).toEqual(as(to));
    expect(process.env.BERCAIL_GPT_AUTHOR).toBe(role === "lead" ? "gpt-6.3-astra" : undefined);
    expect(await desk.emit("input")).toBeUndefined();
    const user = () => desk.emit("message_start", { message: { role: "user" } });
    vi.setSystemTime(now + 59 * 60_000);
    await user();
    expect(desk.setModel).toHaveBeenCalledOnce();
    vi.setSystemTime(now + hour * 1000);
    await user();
    expect(desk.ctx.model).toEqual(as(own));
    expect(desk.entries("bercail-fallback-restore")).toMatchObject([{ data: { from: to, to: own, thinking: "high" } }]);
  },
);

const withoutKimi = [
  ["shep", bridgeOpus, bridgeOpus],
  ["discuss", bridgeOpus, bridgeOpus],
  ["shep-bg", astra, astra],
  ["lead", astra, bridgeOpus],
];

it.each(withoutKimi)("%s on %s waits for %s to reset instead of taking Kimi", async (role, home, last) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const { desk } = await sizedDesk(home);
  if (home !== last) await desk.settle(gptLimit(as(home)), undefined, undefined, 0);
  const until = now + 600_000;
  const result =
    last === astra
      ? await desk.settle(gptLimit(as(last)), { "retry-after": "600" })
      : await desk.settle(failed(last), claudeWindow(until));
  expect(desk.setModel.mock.calls).toEqual(home === last ? [] : [[expect.objectContaining(as(last))]]);
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { model: last, until } }]);
  expect(result).toMatchObject({ continue: true, entries: [{ details: { from: last, to: last } }] });
});

it.each(withoutKimi)(
  "%s returns to %s on /reload of an old Kimi fallback before any request",
  async (role, home, last) => {
    vi.stubEnv("BERCAIL_ROLE", role);
    const { desk, branch } = await sizedDesk(home);
    const future = now + hour * 1000;
    branch.push({
      type: "custom",
      customType: "bercail-fallback-desk",
      data: { home, on: kimi, level: "high", limited: { [as(home).provider]: future, [as(last).provider]: future } },
    });
    const { on } = await comeBack(desk, kimi, "reload");
    expect(on()).toBe(home);
  },
);

it("a reload off Kimi tries Opus when Pi cannot select Astra", async () => {
  chainProfile();
  const desk = host(as(kimi), ["opencode-go", "openai", "claude-bridge"]);
  desk.ctx.sessionManager.getEntries().push({
    type: "custom",
    customType: "bercail-fallback-desk",
    data: { home: astra, on: kimi, level: "high", limited: {} },
  });
  desk.setModel.mockResolvedValueOnce(false).mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  await desk.emit("session_start", { reason: "reload" });
  await desk.emit("resources_discover", { reason: "reload" });
  await desk.emit("before_agent_start");
  expect(desk.setModel.mock.calls).toEqual([[as(astra)], [as(bridgeOpus)]]);
  expect(desk.ctx.abort).not.toHaveBeenCalled();
});

it.each(withoutKimi)("%s keeps a manual /model pick of Kimi across /reload", async (role, home) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const { desk } = await sizedDesk(home);
  await desk.emit("model_select", { model: as(kimi) });
  const { on, user } = await comeBack(desk, kimi, "reload");
  await user();
  expect(on()).toBe(kimi);
});

it.each(["model", "login"])(
  "a removed stand-in cannot take a prompt or summary without the home %s",
  async (missing) => {
    vi.stubEnv("BERCAIL_ROLE", "shep");
    chainProfile();
    if (missing === "login") claudeAuth({ loggedIn: false });
    const shep = host(as(kimi), missing === "model" ? ["opencode-go"] : ["opencode-go", "claude-bridge"]);
    shep.ctx.sessionManager.getEntries().push({
      type: "custom",
      customType: "bercail-fallback-desk",
      data: { home: bridgeOpus, on: kimi, level: "high", limited: {} },
    });
    await shep.emit("session_start", { reason: "reload" });
    await shep.emit("resources_discover", { reason: "reload" });
    await shep.emit("before_agent_start");
    expect(shep.setModel).not.toHaveBeenCalled();
    expect(shep.ctx.abort).toHaveBeenCalled();
    expect(await shep.emit("session_before_compact")).toEqual({ cancel: true });
    expect(await shep.emit("session_before_tree", { preparation: { userWantsSummary: true } })).toEqual({
      cancel: true,
    });
  },
);

// A desk on OWN with Pi's real windows. ANSWERED adds an answer that counted TOKENS in context.
async function sizedDesk(own = astra) {
  chainProfile();
  const desk = host(as(own), ["openai", "claude-bridge", "opencode-go"]);
  const sized = (name: string) => ({ ...as(name), contextWindow: name === astra ? 272_000 : 1_000_000 });
  desk.ctx.modelRegistry.find = (provider: string, id: string) => sized(`${provider}/${id}`);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  await desk.emit("session_start");
  const branch = desk.ctx.sessionManager.getBranch();
  return {
    desk,
    branch,
    on: () => `${desk.ctx.model.provider}/${desk.ctx.model.id}`,
    user: () => desk.emit("message_start", { message: { role: "user" } }),
    answered: (tokens: number) =>
      branch.push({
        type: "message",
        id: `answer-${branch.length}`,
        message: { role: "assistant", stopReason: "stop", usage: { totalTokens: tokens } },
      }),
  };
}

it("a session too large for its own model stays on the stand-in, says so once, and goes home after a compaction", async () => {
  const { desk, branch, on, user, answered } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  answered(430_000);
  // Pi's rough count, once the fallback's context edit made it drop the answer's own.
  desk.ctx.getContextUsage = () => ({ tokens: 150_000 });
  vi.setSystemTime(now + hour * 1000);
  desk.ctx.ui.notify.mockClear();
  await user();
  desk.ctx.ui.setStatus.mockClear();
  await user();
  expect(on()).toBe(bridgeOpus);
  expect(desk.ctx.ui.notify.mock.calls).toEqual([
    [
      `Limit lifted, but this session holds about 430K tokens and ${astra} has room for 232K: staying on ${bridgeOpus}. It goes back at the first message after a compaction (/compact) makes it fit.`,
      "info",
    ],
  ]);
  expect(desk.ctx.ui.setStatus).toHaveBeenLastCalledWith(
    "bercail-fallback",
    `stand-in: ${bridgeOpus}, session too large for ${astra}`,
  );
  branch.push({ type: "compaction", id: "compaction-1" });
  desk.ctx.getContextUsage = () => ({ tokens: null });
  await user();
  expect(on()).toBe(astra);
});

it.each([
  [232_000, astra],
  [232_001, bridgeOpus],
])("a session of %i tokens after the reset runs on %s", async (tokens, to) => {
  const { desk, on, user } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  desk.ctx.getContextUsage = () => ({ tokens });
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(on()).toBe(to);
});

it("a limited stand-in waits for its reset when the session no longer fits at home", async () => {
  const { desk, on, answered } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  answered(430_000);
  vi.setSystemTime(now + hour * 1000);
  const until = now + 2 * hour * 1000;
  const result = await desk.settle(failed(bridgeOpus), claudeWindow(until));
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { model: bridgeOpus, until } }]);
  expect(result.entries.at(-1).details.skipped).toContain(
    `${astra}: this session holds about 430K tokens and ${astra} has room for 232K`,
  );
  expect(on()).toBe(bridgeOpus);
});

// Pi on DESK's session again, on model ON: a restart or restore starts the desk's own, /reload keeps the active one.
async function comeBack(desk: ReturnType<typeof host>, on: string, reason: "startup" | "reload" = "startup") {
  // A reload finds the level the stand-in clamped the desk's to.
  const back = host(as(on), ["openai", "claude-bridge", "opencode-go"], reason === "reload" ? "low" : "high");
  back.ctx.sessionManager = desk.ctx.sessionManager;
  back.ctx.modelRegistry = desk.ctx.modelRegistry;
  back.setModel.mockImplementation(async (next: any) => {
    back.ctx.model = next;
    await back.emit("model_select", { model: next });
    return true;
  });
  vi.stubEnv("BERCAIL_GPT_AUTHOR", undefined);
  await back.emit("session_start", { reason });
  await back.emit("resources_discover", { reason });
  return {
    back,
    on: () => `${back.ctx.model.provider}/${back.ctx.model.id}`,
    user: () => back.emit("message_start", { message: { role: "user" } }),
  };
}
const said = (name: string, tokens: number) => ({
  type: "message",
  id: `said-${tokens}`,
  message: { ...as(name), model: as(name).id, role: "assistant", stopReason: "stop", usage: { totalTokens: tokens } },
});

it.each([
  ["/model", kimi, "low"],
  ["/thinking", astra, "xhigh"],
])("a limit saves home even without --model, then %s on the stand-in updates it", async (pick, home, level) => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const record = join(dir, "bercail/desk-sessions/t9.json");
  mkdirSync(join(dir, "bercail/desk-sessions"), { recursive: true });
  writeFileSync(record, JSON.stringify({ pid: process.pid, address: "t9", args: ["-e", "x"] }));
  const args = () => JSON.parse(readFileSync(record, "utf8")).args;
  const { desk, on, user } = await sizedDesk();
  desk.setModel.mockImplementation(async (model) => {
    desk.ctx.model = model;
    desk.think("low"); // setModel resets thinking before model_select, even for a stand-in.
    await desk.emit("model_select", { source: "set", model });
    return true;
  });
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  expect(on()).toBe(bridgeOpus);
  expect(args()).toEqual(["--model", `${astra}:high`, "-e", "x"]);

  if (pick === "/model") await desk.setModel(as(kimi));
  else await desk.think("xhigh");
  expect(args()[1]).toBe(`${home}:${level}`);
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(on()).toBe(home);
  expect(args()[1]).toBe(`${home}:${level}`);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an automatic stand-in and return do not repeat the user's save warning",
  async () => {
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    const records = join(dir, "bercail/desk-sessions");
    mkdirSync(records, { recursive: true });
    const record = join(records, "t9.json");
    const args = ["--model", `${kimi}:high`];
    writeFileSync(record, JSON.stringify({ pid: process.pid, address: "t9", args }));
    const { desk, branch, on, user } = await sizedDesk(kimi);
    desk.ctx.hasUI = true;
    desk.setModel.mockImplementation(async (model) => {
      desk.ctx.model = model;
      branch.push({ type: "model_change", modelId: desk.ctx.model.id });
      await desk.emit("model_select", { source: "set", model });
      return true;
    });
    chmodSync(records, 0o500);
    try {
      await desk.setModel(as(astra));
      await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
      expect(on()).toBe(bridgeOpus);
      vi.setSystemTime(now + hour * 1000);
      await user();
      expect(on()).toBe(astra);
      expect(JSON.parse(readFileSync(record, "utf8")).args).toEqual(args);
      const notices = desk.ctx.ui.notify.mock.calls.filter(([text]: string[]) => text?.includes("desk record"));
      expect(notices).toEqual([[expect.stringContaining(astra), "warning"]]);
    } finally {
      chmodSync(records, 0o700);
    }
  },
);

it("desk model picking the active stand-in keeps it as home after reset without model_select", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const record = join(dir, "bercail/desk-sessions/t9.json");
  mkdirSync(join(dir, "bercail/desk-sessions"), { recursive: true });
  writeFileSync(record, JSON.stringify({ pid: process.pid, address: "t9", args: ["--model", `${astra}:high`] }));
  const { desk, on, user } = await sizedDesk();
  desk.setModel.mockImplementation(async (model) => {
    const from = on();
    desk.ctx.model = model;
    if (on() !== from) await desk.emit("model_select", { source: "set", model });
    return true;
  });
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  expect(process.env.BERCAIL_GPT_AUTHOR).toBe("gpt-6.3-astra");
  const pick = `${bridgeOpus}:high`;
  const answer = handSwitch(pick);
  await desk.idle();
  expect(answer()).toMatchObject({ status: "switched", from: pick, model: pick });
  expect.soft(process.env.BERCAIL_GPT_AUTHOR).toBeUndefined();
  expect.soft(desk.ctx.ui.setStatus).toHaveBeenLastCalledWith("bercail-fallback", undefined);
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect.soft(on()).toBe(bridgeOpus);
  expect.soft(JSON.parse(readFileSync(record, "utf8")).args).toEqual(["--model", pick]);
  expect(desk.entries("bercail-fallback-desk").at(-1).data).toMatchObject({ home: bridgeOpus, level: "high" });
});

it("a restarted desk too large for its own model goes on a stand-in with room, and home after a compaction", async () => {
  // As an extension from before the saved entry leaves a session: only the answers say where it ran.
  const { desk, branch } = await sizedDesk();
  branch.push(said(bridgeOpus, 571_000));
  const { back, on, user } = await comeBack(desk, astra);
  expect(on()).toBe(bridgeOpus);
  expect(process.env.BERCAIL_GPT_AUTHOR).toBe("gpt-6.3-astra");
  expect(back.ctx.ui.notify.mock.calls).toEqual([
    [
      `This session holds about 571K tokens and ${astra} has room for 232K: going on with ${bridgeOpus}. It goes back at the first message after a compaction (/compact) makes it fit.`,
      "info",
    ],
  ]);
  await user();
  expect(on()).toBe(bridgeOpus);
  expect(back.ctx.ui.notify).toHaveBeenCalledOnce();
  const reloaded = await comeBack(back, bridgeOpus, "reload");
  await reloaded.user();
  expect(reloaded.on()).toBe(bridgeOpus);
  branch.push({ type: "compaction", id: "compaction-1" });
  await reloaded.user();
  expect(reloaded.on()).toBe(astra);
});

it("a restarted desk stays on its stand-in while its own model's limit holds, then goes home", async () => {
  const { desk, branch } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  branch.push(said(bridgeOpus, 100_000));
  const { on, user } = await comeBack(desk, astra);
  await user();
  expect(on()).toBe(bridgeOpus);
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(on()).toBe(astra);
  expect(await comeBack(desk, astra).then((again) => again.on())).toBe(astra);
});

it("a restarted desk whose own model gave the last answer is not moved for its size", async () => {
  const { desk, branch } = await sizedDesk();
  branch.push(said(astra, 240_000));
  const { back, on } = await comeBack(desk, astra);
  expect(on()).toBe(astra);
  expect(back.ctx.ui.notify).not.toHaveBeenCalled();
});

it.each(["startup", "reload"] as const)(
  "a large session on an old Kimi fallback takes a limited step with room on %s",
  async (reason) => {
    const { desk, branch } = await sizedDesk();
    branch.push({
      type: "custom",
      customType: "bercail-fallback-desk",
      data: { home: astra, on: kimi, level: "high", limited: { "claude-bridge": now + hour * 1000 } },
    });
    branch.push(said(kimi, 430_000));
    const { back, on } = await comeBack(desk, reason === "reload" ? kimi : astra, reason);
    expect(on()).toBe(bridgeOpus);
    expect(back.setModel).toHaveBeenCalledOnce();
  },
);

it("a restarted desk with no model that has room says so", async () => {
  const { desk, branch } = await sizedDesk();
  claudeAuth({ loggedIn: false });
  desk.ctx.modelRegistry.find = (provider: string, id: string) => ({ provider, id, contextWindow: 272_000 });
  branch.push(said(bridgeOpus, 430_000));
  const { back, on } = await comeBack(desk, astra);
  expect(on()).toBe(astra);
  expect(back.ctx.ui.notify.mock.calls).toEqual([[expect.stringContaining("no model of its chain"), "error"]]);
  expect(back.ctx.ui.setStatus).toHaveBeenLastCalledWith(
    "bercail-fallback",
    `session too large for ${astra}, no stand-in`,
  );
  await back.emit("model_select", { model: as(kimi) });
  expect(back.ctx.ui.setStatus).toHaveBeenLastCalledWith("bercail-fallback", undefined);
});

it("a reload on a stand-in keeps the desk's own model, its limit, its thinking level and the GPT author", async () => {
  const { desk } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  const { back, on, user } = await comeBack(desk, bridgeOpus, "reload");
  expect(process.env.BERCAIL_GPT_AUTHOR).toBe("gpt-6.3-astra");
  expect(back.ctx.ui.setStatus).toHaveBeenLastCalledWith("bercail-fallback", `stand-in: ${bridgeOpus}`);
  await user();
  expect(on()).toBe(bridgeOpus);
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(on()).toBe(astra);
  expect(back.entries("bercail-fallback-restore")).toMatchObject([{ data: { to: astra, thinking: "high" } }]);
});

it.each([
  ["another model", [kimi]],
  ["another model, then the stand-in again", [kimi, bridgeOpus]],
])("on a stand-in, picking %s makes it the desk's own after a reload", async (_what, picks) => {
  const { desk } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  for (const pick of picks) await desk.emit("model_select", { model: as(pick) });
  const { on, user } = await comeBack(desk, picks.at(-1)!, "reload");
  expect(process.env.BERCAIL_GPT_AUTHOR).toBeUndefined();
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(on()).toBe(picks.at(-1));
});

it("a thinking level the person picked on a stand-in goes home with the desk after a reload", async () => {
  const { desk } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  await desk.emit("thinking_level_select", { level: "xhigh" });
  const { back, user } = await comeBack(desk, bridgeOpus, "reload");
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(back.entries("bercail-fallback-restore")).toMatchObject([{ data: { to: astra, thinking: "xhigh" } }]);
});

it("a desk restarted on its old stand-in as its own model keeps it across a reload", async () => {
  // bercail desk model named the stand-in, so the record starts Pi on it now.
  const { desk } = await sizedDesk();
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  vi.setSystemTime(now + hour * 1000);
  const { back } = await comeBack(desk, bridgeOpus);
  const { on, user } = await comeBack(back, bridgeOpus, "reload");
  await user();
  expect(on()).toBe(bridgeOpus);
});

it("a hand switch to a model too small for the session is refused, idle or paused, but not a new thinking level", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const { desk, answered } = await sizedDesk(bridgeOpus);
  answered(430_000);
  const commands = join(dir, "bercail/desk-commands");
  mkdirSync(commands, { recursive: true });
  const ask = () =>
    writeFileSync(join(commands, "t9.json"), JSON.stringify({ id: "r", pid: process.pid, model: astra }));
  const reply = () => {
    const file = join(commands, "t9.done.json");
    const said = JSON.parse(readFileSync(file, "utf8"));
    rmSync(file);
    return said;
  };
  const reason = `this session holds about 430K tokens and ${astra} has room for 232K`;
  ask();
  await desk.idle();
  expect(reply()).toMatchObject({ status: "refused", reason: `${reason}; run /compact there first` });
  ask();
  // A bare 429 pauses on the same model.
  await desk.settle(failed(bridgeOpus, "429 Too Many Requests"), { "retry-after": "9" });
  expect(reply()).toMatchObject({ status: "refused", reason });
  expect(desk.setModel).not.toHaveBeenCalled();
  const full = await sizedDesk(astra);
  full.answered(240_000);
  ask();
  await full.desk.idle();
  expect(reply()).toMatchObject({ status: "switched" });
});

it.each([
  ["weekly, resets in 2d 23h", (2 * 24 + 23) * hour],
  ["5-hour, resets in 4h 4m", 4 * hour + 4 * 60],
  ["weekly, resets in 4d", 4 * 24 * hour],
  ["weekly, resets in 4h later", 5 * 60],
  ["weekly, resets in 0m", 5 * 60],
  ["weekly, resets in -2h", 5 * 60],
  ["weekly, resets in 9999d", 5 * 60],
])("OpenCode Go (%s): the desk saves the reset and returns at %i seconds, not before", async (window, seconds) => {
  const { desk, on, user } = await sizedDesk(glm);
  const error = `429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (${window})."}`;
  await desk.settle(failed(glm, error), undefined, undefined, 0);
  const saved = desk.entries("bercail-fallback-desk").at(-1).data.limited["opencode-go"];
  const reset = now + seconds * 1000;
  vi.setSystemTime(reset - 1);
  await user();
  const before = on();
  vi.setSystemTime(reset);
  await user();
  expect({ saved, before, at: on() }).toEqual({ saved: reset, before: astra, at: glm });
});

it("the deployed Flash builder continues on Astra then Opus at successive plan limits", async (ctx) => {
  const { profile, deploy } = configured(ctx, "opencode-go openai claude-bridge");
  const flash = "opencode-go/deepseek-v4.1-flash";
  deploy({ FAKE_NEW_MODELS: flash });
  roleIs(profile, "bstack-builder-deepseek", `${flash}:high`);
  vi.stubEnv("BERCAIL_ROLE", "builder");
  fallback = (await import(join(profile, "extensions/fallback.ts"))).default;
  const builder = host(as(flash), ["opencode-go", "openai", "claude-bridge"]);
  builder.setModel.mockImplementation(async (next) => {
    builder.ctx.model = next;
    return true;
  });
  await builder.emit("session_start");
  await builder.settle(failed(flash, "429 OpenCode Go usage limit reached"), undefined, undefined, 0);
  await builder.settle(gptLimit(as(astra)), undefined, undefined, 0);
  expect(builder.setModel.mock.calls).toEqual([[as(astra)], [as(bridgeOpus)]]);
});

it("a lead whose own model is on OpenCode returns to it at the first reset", async () => {
  chainProfile();
  const own = "opencode-go/deepseek-v4.1-flash";
  const desk = host(as(own), ["openai", "claude-bridge", "opencode-go"]);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  await desk.emit("session_start");
  await desk.settle(failed(own, "429 OpenCode Go usage limit reached"), { "retry-after": "600" }, undefined, 0);
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 0);
  const result = await desk.settle(failed(bridgeOpus), claudeWindow(now + 2 * hour * 1000));

  expect(desk.setModel.mock.calls).toEqual([[as(astra)], [as(bridgeOpus)], [as(own)]]);
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { model: bridgeOpus, until: now + 600_000 } }]);
  expect(result).toMatchObject({ continue: true, entries: [{ details: { from: bridgeOpus, to: own } }] });
});

// What the openai provider sends for the ChatGPT plan limit: a stream error with HTTP 200 and no reset.
const sharing =
  "The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.";

it("the ChatGPT plan limit as Pi reports it, with no reset, moves the lead down for a 5-minute guess", async () => {
  chainProfile();
  const desk = host(as(astra), ["openai", "claude-bridge", "opencode-go"]);
  const result = await desk.turn(gptLimit(as(astra), sharing));
  expect(desk.setModel.mock.calls).toEqual([[as(bridgeOpus)]]);
  expect(result.entries.at(-1).content).toBe(
    `Rate limit: ${astra} is limited until 12:05; the lead switched ${astra} → ${bridgeOpus}. Continuing the same request.`,
  );
});

// Astra's limit names no reset, Opus's does.
// SAID keeps the blocked message Pi reports for each pause.
async function pausedDesk() {
  chainProfile();
  const desk = host(as(astra), ["openai", "claude-bridge", "opencode-go"]);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  const said: string[] = [];
  desk.ctx.mode = "tui";
  desk.ctx.ui.custom = (build: Function, options: any) => {
    said.push(options.blocked.message);
    dialog = build(null, null, { matches: () => true }, () => {});
  };
  let dialog: { handleInput(key: string): void } | undefined;
  await desk.emit("session_start");
  // Astra refuses, and the desk waits it out for MINUTES.
  const refuse = (minutes: number) => desk.settle(gptLimit(as(astra), sharing), undefined, undefined, minutes * 60_000);
  // Opus does, for 280 minutes.
  const refuseOpus = (minutes: number, claim = "five_hour") =>
    desk.settle(
      failed(bridgeOpus),
      { ...claudeWindow(Date.now() + 280 * 60_000), "anthropic-ratelimit-unified-representative-claim": claim },
      undefined,
      minutes * 60_000,
    );
  const allLimited = async (minutes: number, claim?: string) => {
    await refuse(0);
    return refuseOpus(minutes, claim);
  };
  const waits = () =>
    desk.entries("bercail-fallback-pause").map((entry) => new Date(entry.data.until).toISOString().slice(11, 16));
  return { desk, said, refuse, refuseOpus, allLimited, waits, esc: () => dialog?.handleInput("Esc") };
}
const since = (message: string) => message.match(/^limit: paused until \d\d:\d\d, since (\S+)$/)?.[1];

it("a limit with no reset backs off to half an hour, but never past a known reset, and names one pause", async () => {
  const { desk, said, refuse, allLimited, waits } = await pausedDesk();
  await allLimited(5);
  for (const minutes of [10, 20, 30, 30]) await refuse(minutes);
  // 12:00 + 5, 10, 20, 30, 30 minutes, where it was every 5.
  expect(waits()).toEqual(["12:05", "12:15", "12:35", "13:05", "13:35"]);
  for (let i = 0; i < 6; i++) await refuse(30);
  expect(waits().at(-1)).toBe("16:35");
  await refuse(5);
  // Opus's window lifts at 16:40, before the next guess.
  expect(waits().at(-1)).toBe("16:40");
  expect(desk.ctx.model).toEqual(as(bridgeOpus));
  expect(new Set(said.map(since))).toEqual(new Set([new Date(now).toISOString()]));
});

it("an answer, the run's end or another limit starts a new pause; an answer starts the guess over too", async () => {
  const { desk, said, refuse, refuseOpus, allLimited, waits, esc } = await pausedDesk();
  await allLimited(5);
  await refuse(10);
  await desk.settle(
    { role: "assistant", stopReason: "stop", ...as(astra), model: as(astra).id },
    undefined,
    undefined,
    0,
  );
  await refuse(5);
  expect(waits()).toEqual(["12:05", "12:15", "12:20"]);
  const answered = said.map(since);
  expect(answered[1]).toBe(answered[0]);
  expect(answered[2]).toBe("2026-11-28T12:15:00.000Z");
  setTimeout(esc, 60_000);
  await refuse(2);
  await desk.emit("agent_settled");
  await refuse(5);
  expect(new Set(said.map(since)).size).toBe(3);
  // Opus's five-hour limit, from before the answer, once more: the same reason.
  vi.setSystemTime(now + 281 * 60_000);
  await refuse(0);
  await refuseOpus(10);
  expect(new Set(said.map(since)).size).toBe(3);
  // Its weekly limit is another.
  vi.setSystemTime(now + 562 * 60_000);
  await allLimited(20, "seven_day");
  expect(new Set(said.map(since)).size).toBe(4);
});

// `bercail desk model t9 MODEL`, which a paused desk takes within a second.
const handSwitch = (model: string) => {
  const commands = join(dir, "bercail/desk-commands");
  mkdirSync(commands, { recursive: true });
  writeFileSync(join(commands, "t9.json"), JSON.stringify({ id: model, pid: process.pid, model }));
  return () => JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8"));
};

it.each([
  ["the same window goes back to the same pause", "five_hour", 1],
  ["a one-model window starts a new pause", "seven_day_opus", 2],
])(
  "a model tried by hand that is refused for %s, on its new reset",
  { timeout: 20_000 },
  async (_what, claim, pauses) => {
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    const { desk, said, allLimited, waits } = await pausedDesk();
    const answer = handSwitch(bridgeOpus);
    expect(await allLimited(1)).toMatchObject({ continue: true, entries: [{ details: { to: bridgeOpus } }] });
    expect(answer()).toMatchObject({ status: "switched", model: `${bridgeOpus}:high` });
    // The saved reset was 16:40; the provider now says 12:03, before Astra's guess of 12:05.
    const headers = { ...claudeWindow(now + 180_000), "anthropic-ratelimit-unified-representative-claim": claim };
    const result = await desk.settle(failed(bridgeOpus), headers, undefined, 180_000);
    expect(waits()).toEqual(["12:05", "12:03"]);
    expect(result).toMatchObject({ continue: true, entries: [{ details: { to: bridgeOpus } }] });
    expect(new Set(said.map(since)).size).toBe(pauses);
  },
);

// Astra is limited for an hour. The person switches to Opus within a second.
async function triedOpus() {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const desk = host(as(astra), ["openai", "claude-bridge"]);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    await desk.emit("model_select", { model: next });
    return true;
  });
  handSwitch(bridgeOpus);
  await desk.emit("session_start");
  await desk.settle(gptLimit(as(astra)), undefined, undefined, 60_000);
  return desk;
}
const answerFrom = (name: string) => ({ role: "assistant", stopReason: "stop", ...as(name), model: as(name).id });

it.each([
  ["still limited", failed(bridgeOpus), claudeWindow(now + 24 * hour * 1000)],
  ["out of credits", failed(bridgeOpus, "402 payment required"), undefined],
])("a desk that tried a model %s still resumes at its first model's reset", async (_what, refusal, headers) => {
  const desk = await triedOpus();
  const result = await desk.settle(refusal, headers);
  expect(desk.entries("bercail-fallback-pause").map((entry) => entry.data.until)).toEqual([
    now + hour * 1000,
    now + hour * 1000,
  ]);
  expect(result).toMatchObject({ continue: true, entries: [{ details: { from: bridgeOpus, to: astra } }] });
});

it.each([
  ["out of credits", "402 out of credits", sonnet],
  ["a bare 429", "429 rate_limit_error", "openai/gpt-6.2-sol"],
])(
  "a paused Sol judge that tried Sol by hand and got %s waits again instead of stopping",
  { timeout: 20_000 },
  async (_what, error, to) => {
    const sol = "openai/gpt-6.2-sol";
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    vi.stubEnv("BERCAIL_ROLE", "judge");
    vi.stubEnv("BERCAIL_SOL_JUDGE", sol);
    chainProfile();
    const judge = host(as(sol), ["openai", "claude-bridge", "opencode-go"]);
    judge.setModel.mockImplementation(async (next) => {
      judge.ctx.model = next;
      await judge.emit("model_select", { model: next });
      return true;
    });
    await judge.emit("session_start");
    // Sol is limited for an hour, Sonnet for two and GLM for seven, so the judge pauses and takes the switch.
    await judge.settle(gptLimit(as(sol)), undefined, undefined, 0);
    await judge.settle(failed(sonnet), claudeWindow(now + 2 * hour * 1000), undefined, 0);
    handSwitch(sol);
    await judge.settle(failed(glm, "429 OpenCode Go usage limit reached"), { "retry-after": "25200" }, undefined, 5000);
    const result = await judge.settle(failed(sol, error));
    expect(judge.entries("bercail-fallback-pause")).toHaveLength(2);
    expect(result).toMatchObject({ continue: true, entries: [{ details: { to } }] });
  },
);

it("once the tried model answers, its next bare 429 waits on it, not on the old pause's model", async () => {
  const desk = await triedOpus();
  await desk.settle(answerFrom(bridgeOpus), undefined, undefined, 2 * hour * 1000);
  desk.setModel.mockClear();
  const result = await desk.settle(failed(bridgeOpus, "429 Too Many Requests"), { "retry-after": "9" });
  expect(result).toMatchObject({ continue: true, entries: [{ details: { to: bridgeOpus } }] });
  expect(desk.setModel).not.toHaveBeenCalled();
});

it.each([
  ["it", bridgeOpus],
  ["the other Claude provider", "pi-claude-cli/claude-opus-5-5"],
])("a model that answered before its saved reset leaves %s unlimited after a restart", async (_what, home) => {
  const { desk } = await sizedDesk(bridgeOpus);
  await desk.settle(failed(bridgeOpus), claudeWindow(now + hour * 1000), undefined, 0);
  await desk.emit("model_select", { model: as(bridgeOpus) });
  expect(await comeBack(desk, home).then((back) => back.on())).toBe(astra);
  await desk.settle(answerFrom(bridgeOpus), undefined, undefined, 0);
  expect(await comeBack(desk, home).then((back) => back.on())).toBe(home);
});

it.each([
  ["a limited model without a Claude login", "no Claude subscription login (claude auth login)"],
  ["a limited model that did the work a judge reviews", "not independent of the work"],
  ["a dead provider", "dead (usage_limit: credits or subscription unavailable)"],
])("a paused switch to %s is refused and leaves the pause", async (_what, reason) => {
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  if (reason.startsWith("not independent")) {
    vi.stubEnv("BERCAIL_ROLE", "judge");
    vi.stubEnv("BERCAIL_AUTHOR_MODELS", "claude-opus-5-5");
  } else if (reason.startsWith("no Claude")) claudeAuth({ loggedIn: false });
  const { desk } = await sizedDesk(kimi);
  if (reason.startsWith("dead")) await desk.settle(failed(bridgeOpus, "402 payment required"));
  else await desk.settle(failed(bridgeOpus), claudeWindow(now + hour * 1000), undefined, 0);
  desk.setModel.mockClear();
  const answer = handSwitch(bridgeOpus);
  await desk.settle(failed(kimi, "429 Too Many Requests"), { "retry-after": "9" });
  expect(answer()).toMatchObject({ status: "refused", reason });
  expect(desk.setModel).not.toHaveBeenCalled();
});

it.each([
  ["a bare 429", "429 Too Many Requests"],
  ["an RPM limit", "429 Rate limit reached on requests per min (RPM)"],
])("%s on OpenCode Go waits on Kimi", async (_what, error) => {
  chainProfile();
  const desk = host(as(kimi), ["openai", "claude-bridge", "opencode-go"]);
  await desk.turn(failed(kimi, error), { "retry-after": "9" });
  expect(desk.setModel).not.toHaveBeenCalled();
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { model: kimi, until: now + 9_000 } }]);
});

it("the web reader fails at once, naming each reset, when both its models are limited", async () => {
  vi.stubEnv("BERCAIL_ROLE", "web-reader");
  chainProfile();
  const reader = host(as(astra), ["openai", "opencode-go"]);
  await reader.emit("session_start");
  await reader.settle(gptLimit(as(astra)), undefined, undefined, 0);
  reader.ctx.model = as(kimi);
  const limited = failed(kimi, "429 OpenCode Go usage limit reached");
  const result = await reader.settle(limited, { "retry-after": "7200" }, undefined, 0);
  expect(result).toMatchObject({ continue: false, entries: [{ customType: "bercail-fallback-error" }] });
  expect(result.entries[0].data.text).toBe(
    `Rate limit: ${kimi} cannot go on: ${kimi}: limited until 14:00; ${astra}: limited until 13:00. Ask again after a reset.`,
  );
  expect(reader.entries("bercail-fallback-pause")).toEqual([]);
});

it("review-pr's reviewer waits on its own model", async () => {
  vi.stubEnv("BERCAIL_GPT_SEAT", "judge");
  chainProfile();
  const reviewer = host(as(astra), ["openai", "claude-bridge", "opencode-go"]);
  await reviewer.turn(gptLimit(as(astra), sharing), { "retry-after": "9" });
  expect(reviewer.setModel).not.toHaveBeenCalled();
  expect(reviewer.entries("bercail-fallback-pause")).toMatchObject([{ data: { model: astra, until: now + 9_000 } }]);
});

it("a judge does not climb back to a step that did the work", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_AUTHOR_MODELS", "claude-sonnet-5-5");
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai", "claude-bridge", "opencode-go"]);
  judge.setModel.mockImplementation(async (next) => {
    judge.ctx.model = next;
    return true;
  });
  await judge.turn(gptLimit(sol));
  expect(judge.ctx.model).toEqual(as(glm));
  vi.setSystemTime(now + 30 * 60_000);
  await judge.emit("message_start", { message: { role: "user" } });
  expect(judge.setModel.mock.calls).toEqual([[as(glm)]]);
  expect(judge.entries("bercail-fallback-restore")).toEqual([]);
});

it("when two limited steps lift together, the lead resumes on the higher", async () => {
  chainProfile();
  const desk = host(as(astra), ["openai", "claude-bridge", "opencode-go"]);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  await desk.emit("session_start");
  await desk.settle(
    gptLimit(as(astra), "You have hit your ChatGPT usage limit. Try again in ~10 min."),
    undefined,
    undefined,
    0,
  );
  const result = await desk.settle(failed(bridgeOpus), claudeWindow(now + 600_000));
  expect(desk.setModel.mock.calls).toEqual([[as(bridgeOpus)], [as(astra)]]);
  expect(result).toMatchObject({ continue: true, entries: [{ details: { from: bridgeOpus, to: astra } }] });
});

it("a lead does not climb back to Opus without a Claude login", async () => {
  const { desk, on, user } = await sizedDesk(bridgeOpus);
  await desk.settle(failed(bridgeOpus), claudeWindow(now + 600_000), undefined, 0);
  expect(on()).toBe(astra);
  claudeAuth({ loggedIn: false });
  vi.setSystemTime(now + hour * 1000);
  await user();
  expect(desk.setModel).toHaveBeenCalledOnce();
  expect(desk.entries("bercail-fallback-restore")).toEqual([]);
});

it.each(["lead", "autopilot", "shep", "discuss", "shep-bg"])("%s takes its own deployed list", async (role) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const key = role === "shep-bg" ? "background" : role;
  writeFileSync(
    join(dir, "profile/models"),
    `${bridgeLines}list_${key}=${astra}:high ${glm}:high ${bridgeOpus}:high\n`,
  );
  const desk = host(as(astra), ["openai", "claude-bridge", "opencode-go"]);
  await desk.turn(gptLimit(as(astra)));
  expect(desk.setModel.mock.calls).toEqual([[as(glm)]]);
});

it.each(["builder", "judge", "web-reader"])("a configured %s takes only its ordered list", async (role) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const first = "openai/gpt-6-luna";
  const next = "opencode-go/gpt-6-luna";
  vi.stubEnv("BERCAIL_MODEL_LIST", `${first}:low opencode/big-pickle ${next}:low`);
  chainProfile();
  const desk = host(as(first), ["openai", "opencode", "claude-bridge", "opencode-go"]);
  await desk.emit("session_start");
  await desk.settle(gptLimit(as(first)), undefined, undefined, 0);
  expect(desk.setModel.mock.calls).toEqual([[as(next)]]);
  desk.ctx.model = as(next);
  const result = await desk.settle(failed(next, "429 usage limit reached"), { "retry-after": "9" });
  const reader = role === "web-reader";
  expect(result.continue).toBe(!reader);
  expect(desk.entries("bercail-fallback-pause")).toMatchObject(reader ? [] : [{ data: { until: now + 9_000 } }]);
  expect(desk.setModel).toHaveBeenCalledTimes(1);
});

it("the web reader's stand-in is the profile's opencode pin", async () => {
  vi.stubEnv("BERCAIL_ROLE", "web-reader");
  writeFileSync(join(dir, "profile/models"), `gpt=${astra}\nopencode=${glm}\n`);
  const desk = host(as(astra), ["openai", "opencode-go"]);
  await desk.turn(gptLimit(as(astra)));
  expect(desk.setModel.mock.calls).toEqual([[as(glm)]]);
});

it.each(["missing model", "no login", "free pin", "free alias", "free name"])(
  "the end of a chain waits for the reset, never Pi's default: %s",
  async (why) => {
    writeFileSync(
      join(dir, "profile/models"),
      `gpt=${astra}\nclaude=${why === "free pin" ? "claude-bridge/a-Free-tier" : bridgeOpus}\n`,
    );
    const desk = host(as(astra), why === "missing model" ? ["openai"] : ["openai", "claude-bridge"]);
    if (why === "no login") desk.setModel.mockResolvedValue(false);
    if (why === "free alias" || why === "free name")
      desk.ctx.modelRegistry.find = () => ({
        provider: "claude-bridge",
        id: why === "free alias" ? "something-free" : as(bridgeOpus).id,
        name: why === "free name" ? "Free Opus" : "Opus",
      });
    const result = await desk.turn(gptLimit(as(astra)), { "retry-after": "42" });
    expect(desk.setModel).toHaveBeenCalledTimes(why === "no login" ? 1 : 0);
    expect(desk.entries("bercail-fallback-pause")).toMatchObject([
      { data: { until: now + 42_000, skipped: [expect.any(String), expect.any(String)] } },
    ]);
    expect(result).toMatchObject({ continue: true, entries: [{ details: { to: astra } }] });
  },
);

it.each([
  ["kimi-k3.1-pro", kimi, sonnet],
  ["claude-sonnet-5-6", kimi, glm],
  ["claude-sonnet-5-6", glm, "nothing"],
])("a judge for a %s lead, with %s doing the work, takes %s", async (lead, opencode, to) => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_AUTHOR_MODELS", `${lead},${as(opencode).id}`);
  chainProfile();
  const judge = host(as(astra), ["openai", "opencode-go", "claude-bridge"]);
  await judge.turn(gptLimit(as(astra)));
  if (to !== "nothing") expect(judge.setModel.mock.calls).toEqual([[as(to)]]);
  else {
    expect(judge.setModel).not.toHaveBeenCalled();
    expect(judge.entries("bercail-fallback-pause")[0].data.skipped).toEqual(
      expect.arrayContaining([`${sonnet}: not independent of the work`, `${glm}: not independent of the work`]),
    );
  }
});

it("a limited Sol judge skips the Sonnet a builder fell back to, and takes GLM", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_AUTHOR_MODELS", "claude-opus-5-5,gpt-6.3-astra,claude-sonnet-5-5");
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai", "claude-bridge", "opencode-go"]);
  const result = await judge.turn(gptLimit(sol));
  expect(judge.setModel.mock.calls).toEqual([[as(glm)]]);
  expect(result.entries.at(-1).details.skipped).toContain(`${sonnet}: not independent of the work`);
});

it("a judge skips the newest Sonnet when a builder worked on an older one", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_AUTHOR_MODELS", "claude-sonnet-4-6");
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai", "claude-bridge", "opencode-go"]);
  await judge.turn(gptLimit(sol));
  expect(judge.setModel.mock.calls).toEqual([[as(glm)]]);
});

// An hc whose terminals are JSON files: get prints one, label sets one key.
const hcTerminals = (terminals: Record<string, object>) => {
  for (const [address, terminal] of Object.entries(terminals))
    writeFileSync(join(dir, `${address}.json`), JSON.stringify(terminal));
  writeFileSync(
    join(dir, "bin/hc"),
    `#!${process.execPath}
const fs = require("node:fs");
const [verb, address, pair] = process.argv.slice(2);
const file = ${JSON.stringify(dir)} + "/" + address + ".json";
const terminal = JSON.parse(fs.readFileSync(file, "utf8"));
if (verb === "label") {
  const [key, value] = pair.split("=");
  terminal.labels = { ...terminal.labels, [key]: value };
  fs.writeFileSync(file, JSON.stringify(terminal));
} else console.log(JSON.stringify(terminal));
`,
    { mode: 0o755 },
  );
  return (address: string) => JSON.parse(readFileSync(join(dir, `${address}.json`), "utf8")).labels;
};
const answer = (name: string, stopReason = "toolUse") => ({
  message: { role: "assistant", stopReason, provider: as(name).provider, model: as(name).id },
});

// The stand-in hc is a script with a shebang, which Windows does not run.
it.skipIf(process.platform === "win32")(
  "a builder records on its lead each model that answered, not one that only failed",
  async () => {
    vi.stubEnv("BERCAIL_ROLE", "builder");
    vi.stubEnv("BERCAIL_SIBLING", "1");
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    const labels = hcTerminals({ t1: { labels: { "bercail.space": "s1" } }, t9: { parent: "t1", labels: {} } });
    const builder = host(as(astra), ["openai", "claude-bridge"]);
    await builder.emit("session_start");
    await builder.emit("message_end", answer(astra, "error"));
    await builder.emit("message_end", answer(sonnet));
    await builder.emit("message_end", answer(kimi));
    expect(labels("t1")).toEqual({ "bercail.space": "s1", "bercail.worked.t9": "claude-sonnet-5-6,kimi-k3.1-pro" });
    expect(labels("t9")).toEqual({});
  },
);

it.skipIf(process.platform === "win32")(
  "a lead that switched keeps its earlier models on record, across /new and a resumed session",
  async () => {
    vi.stubEnv("HC_TERMINAL_ID", "t1");
    const labels = hcTerminals({ t1: { labels: { "bercail.worked.t1": "gpt-6.3-astra" } } });
    const lead = host(as(bridgeOpus), ["claude-bridge"]);
    lead.ctx.sessionManager.getEntries().push({ type: "message", id: "a1", ...answer(kimi) });
    await lead.emit("session_start");
    expect(labels("t1")).toEqual({ "bercail.worked.t1": "gpt-6.3-astra,kimi-k3.1-pro" });
    await lead.emit("message_end", answer(bridgeOpus));
    expect(labels("t1")).toEqual({ "bercail.worked.t1": "gpt-6.3-astra,kimi-k3.1-pro,claude-opus-5-5" });
  },
);

it.skipIf(process.platform === "win32")(
  "a model hc could not record is warned about, and recorded at the next answer",
  async () => {
    vi.stubEnv("HC_TERMINAL_ID", "t1");
    const lead = host(as(bridgeOpus), ["claude-bridge"]);
    writeFileSync(join(dir, "bin/hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await lead.emit("message_end", answer(bridgeOpus));
    expect(lead.ctx.ui.notify.mock.calls.at(-1)).toEqual([expect.stringContaining("claude-opus-5-5"), "warning"]);
    const labels = hcTerminals({ t1: { labels: {} } });
    await lead.emit("message_end", answer(bridgeOpus));
    expect(labels("t1")).toEqual({ "bercail.worked.t1": "claude-opus-5-5" });
  },
);

it.skipIf(process.platform === "win32")("a judge records nothing: it wrote none of the change", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_SIBLING", "1");
  vi.stubEnv("HC_TERMINAL_ID", "t9");
  const labels = hcTerminals({ t1: { labels: {} }, t9: { parent: "t1", labels: {} } });
  const judge = host(as(astra), ["openai"]);
  await judge.emit("session_start");
  await judge.emit("message_end", answer(astra));
  expect([labels("t1"), labels("t9")]).toEqual([{}, {}]);
});

it("a judge without a Claude login skips Sonnet for GLM", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  claudeAuth({ loggedIn: false });
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai", "claude-bridge", "opencode-go"]);
  const result = await judge.turn(gptLimit(sol));
  expect(judge.setModel.mock.calls).toEqual([[as(glm)]]);
  expect(result.entries.at(-1).details.skipped).toContain(
    `${sonnet}: no Claude subscription login (claude auth login)`,
  );
});

it("a Sol judge with neither Sonnet nor GLM in Pi waits for Sol", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_SOL_JUDGE", "openai/gpt-6.2-sol");
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai"]);
  const result = await judge.turn(gptLimit(sol), { "retry-after": "7" });
  expect(judge.setModel).not.toHaveBeenCalled();
  expect(judge.entries("bercail-fallback-pause")[0].data.skipped).toEqual(
    expect.arrayContaining([`${sonnet}: unavailable`, `${glm}: unavailable`]),
  );
  expect(result).toMatchObject({ continue: true, entries: [{ details: { to: "openai/gpt-6.2-sol" } }] });
});

it.each([
  ["rate_limit_exceeded", "RPM", false],
  ["insufficient_quota", "billing", false],
  ["usage_not_included", "no subscription", false],
  ["usage_limit_reached", "plan limit", true],
])("the real Codex SSE adapter admits only a positive %s plan limit", async (code, message, admitted) => {
  chainProfile();
  const model = {
    provider: "openai-codex",
    id: "gpt-6.3-astra",
    api: "openai-codex-responses",
    name: "offline Codex",
    baseUrl: "http://offline.test",
    reasoning: true,
    input: ["text"],
    contextWindow: 200000,
    maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const desk = host(model, ["openai-codex", "claude-bridge"]);
  desk.setModel.mockImplementation(async (next) => {
    desk.ctx.model = next;
    return true;
  });
  const stream = desk.codexStream()(
    model,
    { messages: [] },
    {
      apiKey:
        "e30." +
        Buffer.from('{"https://api.openai.com/auth":{"chatgpt_account_id":"offline-test"}}').toString("base64url") +
        ".",
      transport: "sse",
      maxRetries: 0,
      fetch: async () =>
        new Response(
          JSON.stringify({ error: { code, message, ...(admitted ? { resets_at: now / 1000 + 123 } : {}) } }),
          {
            status: 429,
          },
        ),
    },
  );
  const result = await desk.turn(
    async () => {
      const failure = await stream.result();
      expect(failure.stopReason).toBe("error");
      expect(failure.errorMessage).toContain("ChatGPT usage limit");
      return failure;
    },
    { "retry-after": "8" },
  );
  expect(desk.setModel).toHaveBeenCalledTimes(admitted ? 1 : 0);
  if (admitted) {
    expect(result).toMatchObject({ continue: true, entries: [{ details: { to: bridgeOpus } }] });
    vi.setSystemTime(now + 123_000);
    await desk.emit("message_start", { message: { role: "user" } });
    expect(desk.entries("bercail-fallback-restore")).toMatchObject([
      { data: { from: bridgeOpus, to: "openai-codex/gpt-6.3-astra" } },
    ]);
  } else if (code !== "rate_limit_exceeded") {
    expect(result.continue).toBe(false);
    expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  } else {
    expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { until: now + 8_000 } }]);
  }
});

it.each([
  ["response.failed", { response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } }],
  ["error", { code: "usage_limit_reached", message: "plan limit" }],
])("a raw Codex %s stream event keeps its plan-limit code", async (type, data) => {
  chainProfile();
  const model = { provider: "openai-codex", id: "gpt-6.3-astra", api: "openai-codex-responses" };
  const desk = host(model, ["openai-codex", "claude-bridge"]);
  const result = await desk.turn({ ...gptLimit(model), api: model.api }, undefined, {
    api: model.api,
    data: { type, ...data },
  });
  expect(desk.setModel).toHaveBeenCalledWith(as(bridgeOpus));
  expect(result).toMatchObject({ continue: true, entries: [{ details: { to: bridgeOpus } }] });
});

it("a GPT RPM throttle waits rather than sharing the request with Claude", async () => {
  chainProfile();
  const model = { provider: "openai", id: "gpt-6.3-astra" };
  const desk = host(model, ["openai", "claude-bridge"]);
  await desk.turn(gptLimit(model, "429 Rate limit reached on requests per min (RPM)"), { "retry-after": "10" });
  expect(desk.setModel).not.toHaveBeenCalled();
  expect(desk.entries("bercail-fallback-pause")).toMatchObject([{ data: { until: now + 10_000 } }]);
});

it.each([
  "402 out of credits",
  "429 insufficient_quota: check your plan and billing details",
  "401 unauthorized",
  "safety_block 429",
])("a GPT judge stops without a stand-in on %s", async (error) => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  chainProfile();
  const model = { provider: "openai", id: "gpt-6.3-astra" };
  const judge = host(model, ["openai", "opencode-go", "claude-bridge"]);
  const result = await judge.turn(gptLimit(model, error));
  expect(result.continue).toBe(false);
  expect(judge.setModel).not.toHaveBeenCalled();
  expect(judge.entries("bercail-fallback-pause")).toEqual([]);
});

function reviewJudge() {
  const pin = "opencode-go/glm-5.3";
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_BLOCK_REVIEW_JUDGE", pin);
  vi.stubEnv("BERCAIL_REVIEW_TASK", createHash("sha256").update("review").digest("hex"));
  vi.stubEnv("BERCAIL_REVIEW_INPUT", join(dir, "review.input"));
  vi.stubEnv("BERCAIL_REVIEW_BASE", "unborn");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "diff.ignoreSubmodules", "all");
  git("config", "diff.relative", "true");
  vi.stubEnv("BERCAIL_CANDIDATE", git("write-tree"));
  const fresh = () => {
    const judge = host(as(pin), ["opencode-go", "claude-bridge"], "high", join(dir, "bin"));
    judge.ctx.sessionManager.getBranch().length = 0;
    return judge;
  };
  return { judge: fresh(), fresh, git, pin };
}

it("a changed comparison HEAD stops GLM even with the same staged tree", async () => {
  const { judge, git } = reviewJudge();
  expect(await judge.emit("input", { text: "review" })).toBeUndefined();
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "base");
  expect(git("write-tree")).toBe(process.env.BERCAIL_CANDIDATE);
  expect(await judge.emit("tool_call")).toMatchObject({ block: true, terminate: true });
});

it("a staged gitlink outside the judge's subdirectory stops the verdict even when Git hides it", async () => {
  const { judge, git } = reviewJudge();
  const lock = join(dir, ".git/index.lock");
  writeFileSync(lock, "busy");
  expect(await judge.emit("input", { text: "review" })).toBeUndefined();
  expect(await judge.emit("tool_call")).toBeUndefined();
  rmSync(lock);
  git("update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},module`);
  const before = git("count-objects");
  expect(await judge.emit("tool_call")).toMatchObject({ block: true, terminate: true });
  expect(git("count-objects")).toEqual(before);
});

it.each(["safety_block", "429 OpenCode Go usage limit reached", "402 out of credits", "opaque failure"])(
  "the fresh GLM judge stops on %s without pausing or switching",
  async (message) => {
    chainProfile();
    const { judge, fresh, pin } = reviewJudge();
    expect(await judge.emit("input", { text: "review" })).toBeUndefined();
    expect(await judge.turn(failed(pin, message))).toEqual({ continue: false });
    expect(await judge.emit("input", { text: "review" })).toEqual({ action: "handled" });
    const next = fresh();
    await next.emit("session_start", { reason: "new" });
    expect(await next.emit("input", { text: "review" })).toEqual({ action: "handled" });
    expect(judge.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("Simon decides"), "error");
    expect(judge.setModel).not.toHaveBeenCalled();
    expect(judge.entries("bercail-fallback-pause")).toEqual([]);
  },
);

it.each(["lead", "builder", "judge"])("a %s cannot claim a review for a different request", async (role) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  vi.stubEnv("BERCAIL_CANDIDATE", "tree");
  vi.stubEnv("BERCAIL_REVIEW_RECORD", join(dir, "stop"));
  vi.stubEnv("BERCAIL_REVIEW_BINDING", "binding");
  vi.stubEnv("BERCAIL_REVIEW_TASK", createHash("sha256").update("review").digest("hex"));
  const sol = "openai/gpt-6.2-sol";
  const desk = host(as(sol), ["openai"]);
  const branch = desk.ctx.sessionManager.getBranch();
  branch[0].message.content = "review";
  if (role === "judge") branch.push({ type: "message", id: "later", message: { role: "user", content: "other" } });
  expect(await desk.turn(failed(sol, "safety_block"))).toEqual({ continue: false });
  expect(() => readFileSync(join(dir, "stop"))).toThrow(/ENOENT/);
  expect(desk.setModel).not.toHaveBeenCalled();
});

it("a candidate's Sol limit takes Sonnet, whose safety stop gets no replacement", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_CANDIDATE", "tree");
  vi.stubEnv("BERCAIL_REVIEW_RECORD", join(dir, "stop"));
  vi.stubEnv("BERCAIL_REVIEW_BINDING", "binding");
  chainProfile();
  const sol = as("openai/gpt-6.2-sol");
  const judge = host(sol, ["openai", "claude-bridge", "opencode-go"]);
  await judge.turn(gptLimit(sol));
  expect(judge.setModel.mock.calls).toEqual([[as(sonnet)]]);
  expect(await judge.settle(failed(sonnet, "safety_block"))).toEqual({ continue: false });
  expect(judge.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No replacement review"), "error");
});

it("a GPT lead's Sol judge refuses the brief if Pi selected a different model", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  vi.stubEnv("BERCAIL_SOL_JUDGE", "openai/gpt-6.2-sol");
  const judge = host(opus, ["pi-claude-cli"]);
  expect(await judge.emit("input")).toEqual({ action: "handled" });
  expect(judge.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("openai/gpt-6.2-sol"), "error");
});

it.each(["429 rate_limit_error", "402 out of credits"])(
  "a GPT lead's Sol judge stops on %s rather than leave Sol without a plan limit",
  async (errorMessage) => {
    vi.stubEnv("BERCAIL_ROLE", "judge");
    vi.stubEnv("BERCAIL_SOL_JUDGE", "openai/gpt-6.2-sol");
    writeFileSync(join(dir, "profile/models"), bridgeLines);
    const sol = { provider: "openai", id: "gpt-6.2-sol" };
    const judge = host(sol, ["openai", "claude-bridge"]);
    expect(await judge.emit("input")).toBeUndefined();
    const result = await judge.turn({
      role: "assistant",
      stopReason: "error",
      provider: sol.provider,
      model: sol.id,
      errorMessage,
    });
    expect(judge.setModel).not.toHaveBeenCalled();
    expect(result.continue).toBe(false);
    expect(judge.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("usage_limit"), "error");
  },
);

it("the judge picks up newly deployed fallback steps on reload", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  const sol = { provider: "openai", id: "gpt-6.2-sol" };
  await host(sol, ["openai"]).emit("session_start");
  chainProfile();
  const reloaded = host(sol, ["openai", "claude-bridge"]);
  await reloaded.emit("session_start", { reason: "reload" });
  await reloaded.turn(gptLimit(sol));
  expect(reloaded.setModel).toHaveBeenCalledWith(as(sonnet));
});

it("a pi-claude-cli limit without a Claude login stops with the fix instead of pausing", async () => {
  claudeAuth({ loggedIn: true, authMethod: "api_key_helper" });
  writeFileSync(join(dir, "profile/models"), bridgeLines);
  const desk = host(opus, ["claude-bridge", "pi-claude-cli"]);

  // A plan window limits every Claude model, but the missing login stops it, not the wait.
  const settled = await desk.turn(limit({ ...opusLimit, rateLimitType: "five_hour" }));

  expect(settled.continue).toBe(false);
  expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  expect(desk.setModel).not.toHaveBeenCalled();
  expect(settled.entries.at(-1).data.text).toMatch(/no Claude subscription login.*Run claude auth login/);
});

it("response headers win over the diagnostic", async () => {
  writeFileSync(join(dir, "profile/models"), cliLines);
  const desk = host(opus, ["pi-claude-cli"]);

  await desk.turn(limit(opusLimit), {
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-representative-claim": "five_hour",
    "anthropic-ratelimit-unified-reset": String(now / 1000 + 600),
  });

  // The headers' plan window and reset end the pause, not the diagnostic's Opus-only window.
  expect(desk.setModel).not.toHaveBeenCalled();
  expect(desk.entries("bercail-fallback-pause").map((entry) => entry.data.until)).toEqual([now + 600_000]);
});

it("a Claude billing stop with a rejected diagnostic still stops", async () => {
  writeFileSync(join(dir, "profile/models"), cliLines);
  const desk = host(opus, ["pi-claude-cli"]);

  const settled = await desk.turn(
    limit(
      opusLimit,
      "Claude billing: this request was charged to Claude usage credits instead of your plan limits (rate limit status rejected, seven_day_opus). pi stopped so further requests are not charged.",
    ),
  );

  expect(settled).toEqual({ continue: false });
  expect(desk.entries("bercail-provider-error").map((entry) => entry.data.reason)).toEqual(["unknown_provider_error"]);
  expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  expect(desk.setModel).not.toHaveBeenCalled();
});

it("an allowed_warning diagnostic on an unrelated failure is not a limit", async () => {
  writeFileSync(join(dir, "profile/models"), cliLines);
  const desk = host(opus, ["pi-claude-cli"]);

  const settled = await desk.turn({
    ...limit({ status: "allowed_warning", rateLimitType: "seven_day_opus", resetsAt: now / 1000 + hour }),
    errorMessage: "opaque failure",
  });

  expect(settled).toEqual({ continue: false });
  expect(desk.entries("bercail-provider-error").map((entry) => entry.data.reason)).toEqual(["unknown_provider_error"]);
  expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  expect(desk.setModel).not.toHaveBeenCalled();
});

// The context past which Pi compacts a session on a model with this WINDOW, given the person's own reserve.
const compactsPast = (window: number, reserveTokens?: number) => {
  const model = { provider: "claude-bridge", id: "claude-opus-5-5", contextWindow: window };
  return (
    window - SettingsManager.inMemory({ compaction: { reserveTokens } }).getCompactionSettings(model).reserveTokens
  );
};

it.each([
  { it: "on a 1M window, not near its end", window: 1_000_000, at: 220_000 },
  { it: "on GPT Astra", window: 272_000, at: 220_000 },
  { it: "at Pi's threshold on a window it does not fit in", window: 200_000, at: 183_616 },
  { it: "at the person's lower threshold", window: 1_000_000, reserve: 850_000, at: 150_000 },
  { it: "past a smaller reserve, the bridge's", window: 1_000_000, reserve: 40_000, at: 220_000 },
  { it: "at the size set", window: 1_000_000, set: "180000", at: 180_000 },
  { it: "at Pi's threshold with 0", window: 1_000_000, set: "0", at: 983_616 },
  { it: "as a builder", role: "builder", window: 1_000_000, at: 220_000 },
  { it: "as a judge, at Pi's threshold", role: "judge", window: 1_000_000, at: 983_616 },
  { it: "as Shep, at Pi's threshold", role: "shep", window: 1_000_000, at: 983_616 },
  { it: "as review-pr's reviewer, at Pi's threshold", seat: "judge", window: 1_000_000, at: 983_616 },
])("a session compacts $it", async ({ role, seat, window, reserve, set = "", at }) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  vi.stubEnv("BERCAIL_GPT_SEAT", seat);
  compactAt(set);
  await host(opus, []).emit("session_start");
  expect(compactsPast(window, reserve)).toBe(at);
});

it("a /reload takes the new compact_at, a higher one too", async () => {
  compactAt("150000");
  await host(opus, []).emit("session_start");
  compactAt("300000");
  await host(opus, []).emit("session_start", { reason: "reload" });
  expect(compactsPast(1_000_000)).toBe(300_000);
});

it("a compact_at that is no number is named, and the default holds", async () => {
  compactAt("220k");
  const desk = host(opus, []);
  await desk.emit("session_start");
  expect(desk.ctx.ui.notify.mock.calls).toEqual([
    ["[bstack] compact_at = 220k in config.toml is not a number of tokens; using 220000", "warning"],
  ]);
  expect(compactsPast(1_000_000)).toBe(220_000);
});

it("a compact_at that cannot be read is said, and the default holds", async () => {
  writeFileSync(join(dir, "bin/bercail"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const desk = host(opus, []);
  await desk.emit("session_start");
  expect(desk.ctx.ui.notify.mock.calls).toEqual([
    ["could not read [bstack] compact_at (bercail config get); using 220000", "warning"],
  ]);
  expect(compactsPast(1_000_000)).toBe(220_000);
});

it("a desk on a Pi without the method it wraps says it cannot compact earlier", async () => {
  Reflect.deleteProperty(SettingsManager.prototype, "getCompactionSettings");
  const desk = host(opus, []);
  await desk.emit("session_start");
  expect(desk.ctx.ui.notify.mock.calls).toEqual([
    ["[bstack] compact_at does not work on this Pi: it compacts when the window is nearly full", "warning"],
  ]);
});
