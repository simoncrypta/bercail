import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const now = Date.parse("2026-11-28T12:00:00Z");
const hour = 3600;
const opus = { provider: "pi-claude-cli", id: "claude-opus-5-5" };
const cliFable = { provider: "pi-claude-cli", id: "claude-fable-5-2" };
const cliLines = "claude=pi-claude-cli/claude-opus-5-5#high\nfable=pi-claude-cli/claude-fable-5-2\n";
const bridgeLines = "claude=claude-bridge/claude-opus-5-5#high\nfable=claude-bridge/claude-fable-5-2\n";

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
  for (const name of ["fallback.ts", "provider-error.ts"])
    copyFileSync(join(root, "bstack/pi/extensions", name), join(dir, "profile/extensions", name));
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "bin/hc"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${dir}/hc.log'\n`, { mode: 0o755 });
  claudeAuth({ loggedIn: true, authMethod: "claude.ai" });
  vi.stubEnv("PATH", `${dir}/bin:${process.env.PATH}`);
  fallback = (await import(join(dir, "profile/extensions/fallback.ts"))).default;
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(globalThis, Symbol.for("bercail.fallback.pin"));
  rmSync(dir, { recursive: true, force: true });
});

// A stand-in claude: it logs its argv and answers `claude auth status --json` with AUTH.
const claudeAuth = (auth: object) =>
  writeFileSync(
    join(dir, "bin/claude"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >>'${dir}/claude.log'\nprintf '%s\\n' '${JSON.stringify(auth)}'\n`,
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
function host(model: { provider: string; id: string }, loaded: string[]) {
  const branch: any[] = [{ type: "message", id: "user-1", message: { role: "user" } }];
  const handlers = new Map<string, Function>();
  const setModel = vi.fn(async (_model: unknown) => true);
  const api: any = {
    on: (name: string, handler: Function) => handlers.set(name, handler),
    getThinkingLevel: () => "high",
    setThinkingLevel: () => {},
    setModel,
    appendEntry: (customType: string, data: unknown) =>
      branch.push({ type: "custom", customType, data, id: `entry-${branch.length}` }),
    exec: async (name: string, args: string[]) => {
      const out = spawnSync(name, args, { encoding: "utf8" });
      return { code: out.status, stdout: out.stdout, stderr: out.stderr };
    },
  };
  const ctx: any = {
    model,
    abort: vi.fn(),
    mode: "json",
    ui: { notify: vi.fn(), setStatus: vi.fn() },
    sessionManager: { getBranch: () => branch, getSessionId: () => "session-1b44" },
    modelRegistry: {
      find: (provider: string, id: string) => (loaded.includes(provider) ? { provider, id } : undefined),
    },
  };
  fallback(api);
  const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx);
  return {
    emit,
    ctx,
    setModel,
    entries: (customType: string) => branch.filter((entry) => entry.customType === customType),
    // One turn that ends with MESSAGE, through to the settle hook, with the clock run past any pause.
    async turn(message: any, headers?: Record<string, string>) {
      await emit("session_start");
      await emit("turn_start");
      if (headers) await emit("after_provider_response", { status: 429, headers });
      await emit("turn_end", { message, messageEntryId: "attempt-1" });
      const settled = emit("agent_before_settle", {
        outcome: message.stopReason === "error" ? "error" : "completed",
        entries: [],
        context: { contextEntries: [] },
      });
      await vi.advanceTimersByTimeAsync(24 * hour * 1000);
      return settled;
    },
  };
}

it("a pi-claude-cli limit pauses until the reset its diagnostic names", async () => {
  const desk = host(opus, ["pi-claude-cli"]);

  // Text that names no limit: only the diagnostic says this is one.
  const settled = await desk.turn(limit(opusLimit, "request failed"));

  expect(desk.entries("bercail-fallback-pause").map((entry) => [entry.data.model, entry.data.until])).toEqual([
    ["pi-claude-cli/claude-opus-5-5", now + hour * 1000],
  ]);
  expect(settled.continue).toBe(true);
});

it("a pi-claude-cli Opus-only window moves a desk on Opus to Fable", async () => {
  writeFileSync(join(dir, "profile/models"), cliLines);
  const desk = host(opus, ["pi-claude-cli"]);

  const settled = await desk.turn(limit(opusLimit));

  expect(desk.setModel.mock.calls).toEqual([[cliFable]]);
  expect(desk.entries("bercail-fallback-pause")).toEqual([]);
  expect(settled.continue).toBe(true);
});

it("a pi-claude-cli desk beside bridge desks takes Fable on its own provider", async () => {
  writeFileSync(join(dir, "profile/models"), bridgeLines);
  const desk = host(opus, ["claude-bridge", "pi-claude-cli"]);

  await desk.turn(limit(opusLimit));

  expect(desk.setModel.mock.calls).toEqual([[cliFable]]);
});

it("a role with no model of its own takes no Fable when the models file has no claude line", async () => {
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

it("GPT-only blocks a judge switched to the author's model or a Claude provider, even after redeploy", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  writeFileSync(join(dir, "profile/models"), "gpt_only=true\ngpt=openai/gpt-6.3-astra\njudge=openai/gpt-6.2-sol\n");
  const judge = host({ provider: "openai", id: "gpt-6.2-sol" }, ["openai", "pi-claude-cli"]);
  await judge.emit("session_start");
  await judge.emit("turn_start");
  expect(judge.ctx.abort).not.toHaveBeenCalled();
  writeFileSync(join(dir, "profile/models"), cliLines);
  for (const model of [opus, { provider: "openai", id: "gpt-6.3-astra" }]) {
    judge.ctx.model = model;
    await judge.emit("model_select", { model });
    await judge.emit("turn_start");
    expect(await judge.emit("session_before_compact")).toEqual({ cancel: true });
  }
  expect(judge.ctx.abort).toHaveBeenCalledTimes(2);
});

it("GPT-only keeps the original Sol pin when /reload rebuilds extensions after a mixed deploy", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  const sol = { provider: "openai", id: "gpt-6.2-sol" };
  writeFileSync(join(dir, "profile/models"), "gpt_only=true\ngpt=openai/gpt-6.3-astra\njudge=openai/gpt-6.2-sol\n");
  await host(sol, ["openai"]).emit("session_start");
  writeFileSync(join(dir, "profile/models"), cliLines);
  const reloaded = host(sol, ["openai", "pi-claude-cli"]);
  await reloaded.emit("session_start", { reason: "reload" });
  await reloaded.turn({
    role: "assistant",
    stopReason: "error",
    provider: sol.provider,
    model: sol.id,
    errorMessage: "429 rate_limit_error",
  });
  expect(reloaded.setModel).not.toHaveBeenCalled();
  reloaded.ctx.model = cliFable;
  expect(await reloaded.emit("input")).toEqual({ action: "handled" });
  expect(await reloaded.emit("session_before_compact")).toEqual({ cancel: true });
});

it("GPT-only honors the parsed review seat without inferring it from argv", async () => {
  vi.stubEnv("BERCAIL_GPT_SEAT", "judge");
  writeFileSync(join(dir, "profile/models"), "gpt_only=true\ngpt=openai/gpt-6.3-astra\njudge=openai/gpt-6.2-sol\n");
  const reviewer = host({ provider: "openai", id: "gpt-6.2-sol" }, ["openai"]);
  await reviewer.emit("turn_start");
  expect(reviewer.ctx.abort).not.toHaveBeenCalled();
  reviewer.ctx.model = { provider: "openai", id: "gpt-6.3-astra" };
  await reviewer.emit("turn_start");
  expect(reviewer.ctx.abort).toHaveBeenCalledOnce();
});

it("GPT-only ignores a review path in a desk name or message when enforcing the work pin", async () => {
  const review = join(dir, "profile/extensions/review.ts");
  writeFileSync(join(dir, "profile/models"), "gpt_only=true\ngpt=openai/gpt-6.3-astra\njudge=openai/gpt-6.2-sol\n");
  const argv = process.argv;
  try {
    process.argv = ["pi", "--name", review, "--", "-e", review];
    const desk = host({ provider: "openai", id: "gpt-6.3-astra" }, ["openai"]);
    await desk.emit("turn_start");
    expect(desk.ctx.abort).not.toHaveBeenCalled();
    desk.ctx.model = { provider: "openai", id: "gpt-6.2-sol" };
    await desk.emit("turn_start");
    expect(desk.ctx.abort).toHaveBeenCalledOnce();
  } finally {
    process.argv = argv;
  }
});

it.each(["429 rate_limit_error", "402 out of credits"])(
  "GPT-only judge never borrows Fable on %s",
  async (errorMessage) => {
    vi.stubEnv("BERCAIL_ROLE", "judge");
    const sol = { provider: "openai", id: "gpt-6.2-sol" };
    writeFileSync(join(dir, "claude.log"), "");
    writeFileSync(
      join(dir, "profile/models"),
      `gpt_only=true\ngpt=openai/gpt-6.3-astra\njudge=openai/gpt-6.2-sol\n${bridgeLines}`,
    );
    const judge = host(sol, ["openai", "claude-bridge", "pi-claude-cli"]);

    const result = await judge.turn({
      role: "assistant",
      stopReason: "error",
      provider: sol.provider,
      model: sol.id,
      errorMessage,
    });

    expect(judge.setModel).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, "claude.log"), "utf8")).toBe("");
    expect(result.continue).toBe(errorMessage.startsWith("429"));
    expect(judge.entries("bercail-fallback-pause")).toHaveLength(result.continue ? 1 : 0);
  },
);

it("a judge whose Pi loaded only pi-claude-cli takes its Fable, not the bridge's", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  writeFileSync(join(dir, "profile/models"), bridgeLines);
  const judge = host({ provider: "openai", id: "gpt-5.5" }, ["openai", "pi-claude-cli"]);

  await judge.turn({
    role: "assistant",
    stopReason: "error",
    provider: "openai",
    model: "gpt-5.5",
    errorMessage: "429 rate_limit_error",
  });

  expect(judge.setModel.mock.calls).toEqual([[cliFable]]);
});

it("a judge does not move to pi-claude-cli's Fable without a Claude login", async () => {
  vi.stubEnv("BERCAIL_ROLE", "judge");
  claudeAuth({ loggedIn: false });
  writeFileSync(join(dir, "profile/models"), cliLines);
  const judge = host({ provider: "openai", id: "gpt-5.5" }, ["openai", "pi-claude-cli"]);

  await judge.turn({
    role: "assistant",
    stopReason: "error",
    provider: "openai",
    model: "gpt-5.5",
    errorMessage: "429 rate_limit_error",
  });

  expect(judge.setModel).not.toHaveBeenCalled();
  expect(judge.entries("bercail-fallback-pause")[0].data.skipped).toContain(
    "pi-claude-cli/claude-fable-5-2: no Claude subscription login (claude auth login)",
  );
  expect(readFileSync(join(dir, "claude.log"), "utf8")).toBe("auth status --json\n");
});

it("a pi-claude-cli limit without a Claude login stops with the fix instead of pausing", async () => {
  claudeAuth({ loggedIn: true, authMethod: "api_key_helper" });
  writeFileSync(join(dir, "profile/models"), bridgeLines);
  const desk = host(opus, ["claude-bridge", "pi-claude-cli"]);

  // A plan window limits Fable too, but the missing login stops it, not the wait.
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

  // The headers' plan window limits Fable too; the diagnostic's Opus-only window would have moved the desk.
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
