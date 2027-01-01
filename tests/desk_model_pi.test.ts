// `bercail desk model` on the desk's side: the bercail-desk extension in a fake
// Pi session. A request file switches the model; chat text never does.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { parseArgs } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { requestedModel } from "../bstack/pi/extensions/model-pin.ts";
import desk, { modelWatch, parseModel, withModel } from "../config/pi/extensions/bercail-desk.ts";

describe("parseModel and withModel", () => {
  test("provider/id[:thinking] is a model; a bare name, a space, or a non-string is not", () => {
    expect(parseModel("claude-bridge/claude-fable-5-2:high")).toEqual({
      provider: "claude-bridge",
      id: "claude-fable-5-2",
      thinking: "high",
    });
    expect(parseModel("openai/gpt-6.1-sol")?.thinking).toBe("");
    expect(parseModel("fable")).toBeNull();
    expect(parseModel("a/b c")).toBeNull();
    expect(parseModel(1)).toBeNull();
  });

  test("withModel swaps --model in place, adds one when missing", () => {
    expect(withModel(["--model", "a/b:high", "-e", "x"], "c/d:low")).toEqual(["--model", "c/d:low", "-e", "x"]);
    expect(withModel(["--model=a/b"], "c/d:low")).toEqual(["--model=c/d:low"]);
    expect(withModel(["-e", "x"], "c/d:low")).toEqual(["--model", "c/d:low", "-e", "x"]);
    expect(withModel(undefined, "c/d:low")).toEqual(["--model", "c/d:low"]);
  });

  test.each([
    ["--name", ["--model", "fake/opus:high"]],
    ["--name", []],
    ["-n", ["--model", "fake/opus:high"]],
    ["-n", []],
  ])("a model-shaped %s value stays the name with launch flags %j", (flag, launch) => {
    const name = "--model=fake/opus";
    const model = "fake/fable:low";
    const saved = withModel([...launch, flag, name], model) as string[];
    expect(parseArgs(saved)).toMatchObject({ name, model });
    expect(requestedModel(saved)).toBe("fake/fable");
  });

  test("a literal --model in the prompt does not hide the next pin", () => {
    const saved = withModel(["--system-prompt", "--model", "--model", "fake/opus"], "fake/fable:low") as string[];
    expect(parseArgs(saved)).toMatchObject({ systemPrompt: "--model", model: "fake/fable:low" });
    expect(requestedModel(saved)).toBe("fake/fable");
  });

  test("provider and thinking flags used as prompt text do not consume the following words", () => {
    const args = ["--system-prompt", "--provider", "a", "--append-system-prompt", "--thinking", "low"];
    expect(withModel(args, "c/d:high")).toEqual(["--model", "c/d:high", ...args]);
  });

  test("an explicit provider or thinking level cannot override the pick; words after -- stay put", () => {
    const tail = ["--", "--model", "a/b", "--thinking", "low"];
    const args = ["--provider", "a", "--thinking", "low", ...tail];
    const saved = withModel(args, "c/d:high");
    expect(saved).toEqual(["--model", "c/d:high", "--provider", "c", "--thinking", "high", ...tail]);
  });
});

type Model = { provider: string; id: string };
type Call = string[];

// A fake Pi session: models it knows, the calls the extension makes.
function session({ idle = true, login = true, delayed = false } = {}) {
  const models: Model[] = [
    { provider: "fake", id: "opus" },
    { provider: "fake", id: "fable" },
  ];
  const branch: { type: string; modelId: string }[] = [];
  const s = {
    idle,
    pick(model: Model, level: string) {
      s.model = model;
      s.thinking = level;
      branch.push({ type: "model_change", modelId: model.id });
    },
    model: models[0]!,
    thinking: "high",
    calls: [] as Call[],
    entries: [] as { type: string; data: any }[],
    notes: [] as [string, string][],
    handlers: {} as Record<string, (event: unknown, ctx: unknown) => unknown>,
    pi: {} as any,
    ctx: {} as any,
  };
  s.pi = {
    events: { on: vi.fn(), emit: vi.fn() },
    on(name: string, fn: (event: unknown, ctx: unknown) => unknown) {
      s.handlers[name] = fn;
    },
    async setModel(model: Model) {
      s.calls.push(["setModel", `${model.provider}/${model.id}`]);
      if (!login) return false;
      s.pick(model, "medium"); // Pi resets the level before model_select
      await s.handlers.thinking_level_select?.({ level: s.thinking }, s.ctx);
      if (delayed) await setImmediate(); // An earlier model_select hook can await I/O.
      await s.handlers.model_select?.({ source: "set", model }, s.ctx);
      return true;
    },
    setThinkingLevel(level: string) {
      s.calls.push(["setThinkingLevel", level]);
      if (level === s.thinking) return;
      s.thinking = level;
      void s.handlers.thinking_level_select?.({ level }, s.ctx);
    },
    getThinkingLevel: () => s.thinking,
    appendEntry(type: string, data: unknown) {
      s.entries.push({ type, data });
    },
    async exec(cmd: string, args: string[]) {
      s.calls.push(["exec", cmd, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  s.ctx = {
    get model() {
      return s.model;
    },
    isIdle: () => s.idle,
    hasUI: true,
    ui: { notify: (text: string, level: string) => s.notes.push([level, text]) },
    modelRegistry: {
      find: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
    },
    cwd: "/work",
    sessionManager: { getSessionFile: () => "/tmp/ses.jsonl", getSessionId: () => "uuid-1", getBranch: () => branch },
  };
  return s;
}

describe("a model request file", () => {
  let dir: string;
  let record: string;
  let request: string;
  let reply: string;
  const base = {
    address: "t9",
    session: "uuid-1",
    cwd: "/work",
    harness: "pi",
    space: "sp1",
    args: ["--model", "fake/opus:high", "-e", "x"],
    pid: process.pid,
  };
  const ask = (model: string, pid = process.pid, id = `r-${Math.random()}`) => {
    writeFileSync(request, `${JSON.stringify({ id, pid, model })}\n`);
    writeFileSync(record, `${JSON.stringify(base)}\n`);
    rmSync(reply, { force: true });
    return id;
  };
  const answer = () => JSON.parse(readFileSync(reply, "utf8"));
  const args = () => JSON.parse(readFileSync(record, "utf8")).args;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "desk-model-unit-"));
    vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
    vi.stubEnv("XDG_RUNTIME_DIR", undefined);
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    vi.stubEnv("HOME", join(dir, "home"));
    const records = join(dir, "state/bercail/desk-sessions");
    const commands = join(dir, "state/bercail/desk-commands");
    mkdirSync(records, { recursive: true });
    mkdirSync(commands, { recursive: true });
    record = join(records, "t9.json");
    request = join(commands, "t9.json");
    reply = join(commands, "t9.done.json");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (process.platform !== "win32") chmodSync(dirname(record), 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  test.each(["set", "cycle"])("Pi's %s and thinking picks update resume flags without fallback", async (source) => {
    const s = session();
    desk(s.pi);
    writeFileSync(record, JSON.stringify(base));
    s.model = { provider: "fake", id: "fable" };
    await s.handlers.model_select?.({ source, model: s.model }, s.ctx);
    expect(args()).toEqual(["--model", "fake/fable:high", "-e", "x"]);
    s.thinking = "low";
    await s.handlers.thinking_level_select?.({ level: s.thinking }, s.ctx);
    expect(args()[1]).toBe("fake/fable:low");
    const updated = statSync(record).ino;
    await s.handlers.model_select!({ source, model: s.model }, s.ctx);
    expect(statSync(record).ino, "the same pick does not rewrite the record").toBe(updated);
  });

  test.each([
    ["restore", {}],
    ["foreign pid", { pid: process.pid + 1 }],
    ["foreign address", { address: "t8" }],
    ["sibling", {}],
  ])("%s leaves the desk's flags alone", async (why, owner) => {
    const s = session();
    if (why === "sibling") {
      vi.stubEnv("BERCAIL_SIBLING", "1");
      vi.stubEnv("BERCAIL_ROLE", "builder");
    }
    desk(s.pi);
    writeFileSync(record, JSON.stringify({ ...base, ...owner }));
    s.model = { provider: "fake", id: "fable" };
    await s.handlers.model_select?.({ source: why === "restore" ? "restore" : "set", model: s.model }, s.ctx);
    if (why !== "restore") {
      s.thinking = "low";
      await s.handlers.thinking_level_select?.({ level: s.thinking }, s.ctx);
    }
    expect(args()).toEqual(base.args);
    expect(s.notes).toEqual([]);
  });

  const permissionTest = test.skipIf(process.platform === "win32" || process.getuid?.() === 0);
  permissionTest.each([
    { pick: "/model", delayed: false },
    { pick: "/model", delayed: true },
    { pick: "desk model", delayed: false },
    { pick: "desk model", delayed: true },
  ])(
    "$pick (delayed: $delayed) warns once when the desk record cannot be saved but the switch succeeds",
    async ({ pick, delayed }) => {
      const s = session({ delayed });
      desk(s.pi);
      if (pick === "desk model") ask("fake/fable:low");
      else writeFileSync(record, JSON.stringify(base));
      chmodSync(dirname(record), 0o500);
      if (pick === "desk model") await modelWatch(s.pi, s.ctx)();
      else await s.pi.setModel({ provider: "fake", id: "fable" });
      await setImmediate();
      expect(s.model.id).toBe("fable");
      expect(args()).toEqual(base.args);
      expect(s.notes).toEqual([
        ["warning", expect.stringMatching(/running fake\/fable.*not save.*restart or restore.*previous model/i)],
      ]);
      if (pick === "desk model") {
        expect(answer()).toMatchObject({ status: "switched", model: "fake/fable:low", warning: s.notes[0]![1] });
        expect(s.notes[0]![1]).toContain("fake/fable:low");
      }
    },
  );

  permissionTest("cycling back warns again even if the intervening model event arrives late", async () => {
    const s = session();
    desk(s.pi);
    writeFileSync(record, JSON.stringify(base));
    chmodSync(dirname(record), 0o500);
    const cycle = (model: Model) => s.handlers.model_select!({ source: "cycle", model }, s.ctx);
    const fable = { provider: "fake", id: "fable" };
    s.pick(fable, "high");
    await cycle(fable);
    const third = { provider: "fake", id: "third" };
    s.pick(third, "high");
    const gate = Promise.withResolvers<void>();
    const pending = gate.promise.then(() => cycle(third));
    s.pick(fable, "high");
    await cycle(fable);
    expect(s.notes).toHaveLength(2);
    gate.resolve();
    await pending;
    const warning = ["warning", expect.stringContaining("fake/fable")];
    expect(s.notes).toEqual([warning, warning]);
    expect(args()).toEqual(base.args);
  });

  permissionTest("an old cycle to the same model cannot repeat the final pick's warning", async () => {
    const s = session();
    desk(s.pi);
    const saved = ["--model", "fake/fable:low"];
    writeFileSync(record, JSON.stringify({ ...base, args: saved }));
    chmodSync(dirname(record), 0o500);
    const fable = { provider: "fake", id: "fable" };
    const third = { provider: "fake", id: "third" };
    s.pick(fable, "low");
    const gate = Promise.withResolvers<void>();
    const pending = gate.promise.then(() => s.handlers.model_select!({ source: "cycle", model: fable }, s.ctx));
    s.pick(third, "low");
    await s.handlers.model_select!({ source: "cycle", model: third }, s.ctx);
    s.pick(fable, "high");
    await s.handlers.model_select!({ source: "set", model: fable }, s.ctx);
    gate.resolve();
    await pending;
    expect(s.notes).toEqual([
      ["warning", expect.stringContaining("fake/third:low")],
      ["warning", expect.stringContaining("fake/fable:high")],
    ]);
    expect(args()).toEqual(saved);
  });

  permissionTest("desk model never saves Pi's temporary thinking level before the final pick", async () => {
    const s = session();
    desk(s.pi);
    ask("fake/fable:low");
    const select = s.handlers.model_select!;
    s.handlers.model_select = (event, ctx) => {
      chmodSync(dirname(record), 0o500);
      return select(event, ctx);
    };
    await modelWatch(s.pi, s.ctx)();
    expect(answer()).toMatchObject({ status: "switched", model: "fake/fable:low", warning: expect.any(String) });
    expect(args()).toEqual(base.args);
  });

  permissionTest.each([true, false])(
    "an overtaken command never silences the live pick (command first: %s)",
    async (first) => {
      const s = session();
      desk(s.pi);
      ask("fake/fable:low");
      chmodSync(dirname(record), 0o500);
      const entered = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const select = s.handlers.model_select!;
      s.handlers.model_select = async (event, ctx) => {
        entered.resolve();
        await gate.promise;
        return select(event, ctx);
      };
      const command = modelWatch(s.pi, s.ctx)();
      await entered.promise;
      s.pick({ provider: "fake", id: "third" }, "low");
      const manual = () => select({ source: "cycle", model: s.model }, s.ctx);
      if (!first) await manual();
      gate.resolve();
      await command;
      if (first) await manual();
      expect(s.notes).toEqual([["warning", expect.stringContaining("Running fake/third:low")]]);
      expect(answer()).toMatchObject({
        status: "switched",
        warning: expect.stringContaining("Switched to fake/fable:low"),
      });
      expect(args()).toEqual(base.args);
    },
  );

  permissionTest("a late desk model event cannot silence the next manual pick", async () => {
    const s = session();
    desk(s.pi);
    ask("fake/fable:low");
    chmodSync(dirname(record), 0o500);
    const third = { provider: "fake", id: "third" };
    s.pick(third, "low");
    await s.handlers.model_select!({ source: "set", model: third }, s.ctx);

    const think = s.handlers.thinking_level_select!;
    const gate = Promise.withResolvers<void>();
    let late: Promise<unknown> | undefined;
    s.handlers.thinking_level_select = (event, ctx) => {
      if (s.thinking !== "low") return think(event, ctx);
      late = gate.promise.then(() => think(event, ctx));
      return late;
    };
    await modelWatch(s.pi, s.ctx)();
    // The command has replied. Its thinking hook finishes during the next pick.
    s.pick(third, "low");
    gate.resolve();
    await late;
    await s.handlers.model_select!({ source: "set", model: third }, s.ctx);
    expect(args()).toEqual(base.args);
    expect(s.notes).toEqual([
      ["warning", expect.stringContaining("fake/third:low")],
      ["warning", expect.stringContaining("fake/fable:low")],
      ["warning", expect.stringContaining("fake/third:low")],
    ]);
  });

  test("switches the desk's model and level, answers, logs, relabels and tells the person", async () => {
    const s = session();
    const id = ask("fake/fable:medium");
    await modelWatch(s.pi, s.ctx)();
    expect(s.model.id).toBe("fable");
    expect(s.thinking).toBe("medium");
    expect(answer()).toMatchObject({ id, status: "switched", model: "fake/fable:medium", from: "fake/opus:high" });
    expect(existsSync(request), "the request is taken once").toBe(false);
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]).toMatchObject({ type: "bercail-desk-model", data: { to: "fake/fable:medium" } });
    expect(args(), "the record restores on the new model").toEqual(["--model", "fake/fable:medium", "-e", "x"]);
    expect(s.calls.map((c) => c.join(" "))).toContain("exec hc label t9 bercail.model=fake/fable:medium");
    expect(
      s.notes.some(([, text]) => text.includes("fake/fable:medium")),
      "the person sees it",
    ).toBe(true);
  });

  test.skipIf(process.platform !== "linux")("a --no-session lead accepts its empty restore id", async () => {
    const s = session();
    s.ctx.sessionManager.getSessionFile = () => undefined;
    desk(s.pi);
    const id = ask("fake/fable");
    await s.handlers.session_start!({}, s.ctx);
    try {
      const { session, start_ticks } = JSON.parse(readFileSync(record, "utf8"));
      expect(session).toBe("");
      expect(start_ticks).toMatch(/^\d+$/);
      writeFileSync(request, JSON.stringify({ id, pid: process.pid, session, start_ticks, model: "fake/fable" }));
      await modelWatch(s.pi, s.ctx)();
      expect(answer()).toMatchObject({ id, status: "switched", model: "fake/fable:high" });
    } finally {
      await s.handlers.session_shutdown!({}, s.ctx);
    }
  });

  test("without a level the desk keeps its own, and the record says which", async () => {
    const s = session();
    ask("fake/fable");
    await modelWatch(s.pi, s.ctx)();
    expect(s.thinking).toBe("high");
    expect(answer().model).toBe("fake/fable:high");
    expect(args()[1]).toBe("fake/fable:high");
  });

  test("an unknown model is refused and changes nothing", async () => {
    const s = session();
    ask("fake/nope:high");
    await modelWatch(s.pi, s.ctx)();
    expect(
      s.calls.some((c) => c[0] === "setModel" || c[0] === "exec"),
      "not set or labelled",
    ).toBe(false);
    expect(answer().status).toBe("refused");
    expect(answer().reason).toContain("fake/nope");
    expect(args()[1]).toBe("fake/opus:high");
    expect(s.entries).toHaveLength(0);
  });

  test("a model Pi cannot log in to is refused", async () => {
    const s = session({ login: false });
    ask("fake/fable:high");
    await modelWatch(s.pi, s.ctx)();
    expect(answer().status).toBe("refused");
    expect(args()[1]).toBe("fake/opus:high");
  });

  test("a busy desk switches after the tool batch, before the next inference", async () => {
    const s = session({ idle: false });
    desk(s.pi);
    await s.handlers.session_start!({}, s.ctx);
    try {
      const id = ask("fake/fable:low");
      await s.handlers.turn_end?.({ outcome: "completed", toolResults: [] }, s.ctx);
      expect(existsSync(request), "a turn without tools leaves the request alone").toBe(true);
      const toolResults = [{ toolCallId: "a" }, { toolCallId: "b" }];
      await s.handlers.turn_end?.({ outcome: "completed", toolResults }, s.ctx);
      expect(s.model.id).toBe("fable");
      expect(s.thinking).toBe("low");
      expect(answer()).toMatchObject({ id, status: "switched", model: "fake/fable:low" });
    } finally {
      await s.handlers.session_shutdown!({}, s.ctx);
    }
  });

  test("polling alone waits for the desk to become idle", async () => {
    const s = session({ idle: false });
    ask("fake/fable:high");
    const tick = modelWatch(s.pi, s.ctx);
    await tick();
    expect(existsSync(request), "a busy desk leaves the request for later").toBe(true);
    expect(s.model.id).toBe("opus");
    s.idle = true;
    await tick();
    expect(s.model.id).toBe("fable");
    expect(existsSync(request)).toBe(false);
  });

  test.skipIf(process.platform !== "linux")(
    "a sibling publishes its own Pi, refuses stale sessions and never becomes a restorable desk",
    async () => {
      vi.stubEnv("BERCAIL_SIBLING", "1");
      vi.stubEnv("BERCAIL_ROLE", "judge");
      const s = session();
      desk(s.pi);
      await s.handlers.session_start!({}, s.ctx);
      try {
        const path = join(dir, "state/bercail/desk-siblings/t9.json");
        expect(existsSync(path)).toBe(true);
        const inode = statSync(path).ino;
        await s.handlers.session_info_changed!({}, s.ctx);
        expect(statSync(path).ino, "renaming a session keeps the same owner").toBe(inode);
        const owner = JSON.parse(readFileSync(path, "utf8"));
        expect(owner).toMatchObject({
          address: "t9",
          role: "judge",
          pid: process.pid,
          session: "uuid-1",
          start_ticks: expect.stringMatching(/^\d+$/),
        });
        const tick = modelWatch(s.pi, s.ctx);
        for (const stale of [{ session: "old" }, { start_ticks: "0" }, { role: "builder" }]) {
          writeFileSync(request, JSON.stringify({ ...owner, ...stale, id: "wrong", model: "fake/fable" }));
          await tick();
          expect(s.calls).toEqual([]);
        }
        writeFileSync(request, JSON.stringify({ ...owner, id: "right", model: "fake/fable" }));
        await tick();
        expect(answer()).toMatchObject({ id: "right", status: "switched" });
        expect(existsSync(record)).toBe(false);
      } finally {
        await s.handlers.session_shutdown!({}, s.ctx);
      }
    },
  );

  test.skipIf(process.platform !== "linux").each([
    ["BERCAIL_SOL_JUDGE", "openai", "gpt-6.2-sol"],
    ["BERCAIL_BLOCK_REVIEW_JUDGE", "opencode-go", "glm-5.3"],
  ])(
    "a judge pinned by %s refuses a manual switch to another model before and during review",
    async (pin, provider, id) => {
      vi.stubEnv("BERCAIL_SIBLING", "1");
      vi.stubEnv("BERCAIL_ROLE", "judge");
      vi.stubEnv(pin, `${provider}/${id}`);
      const s = session();
      s.model = { provider, id };
      desk(s.pi);
      await s.handlers.session_start!({}, s.ctx);
      try {
        const owner = JSON.parse(readFileSync(join(dir, "state/bercail/desk-siblings/t9.json"), "utf8"));
        writeFileSync(request, JSON.stringify({ ...owner, id: "idle", model: "fake/fable" }));
        const poll = modelWatch(s.pi, s.ctx)();
        s.idle = false; // A brief can arrive while Pi awaits the new model's login.
        await poll;
        expect(answer()).toMatchObject({ id: "idle", status: "refused" });
        writeFileSync(request, JSON.stringify({ ...owner, id: "review", model: "fake/fable:low" }));
        await s.handlers.turn_end!({ outcome: "completed", toolResults: [{ toolCallId: "a" }] }, s.ctx);
        expect(answer()).toMatchObject({
          id: "review",
          status: "refused",
          reason: expect.stringContaining(`${provider}/${id}`),
        });
        expect(s.calls).toEqual([]);
      } finally {
        await s.handlers.session_shutdown!({}, s.ctx);
      }
    },
  );

  test("a request for another process is stale: dropped, not applied", async () => {
    const s = session();
    ask("fake/fable:high", process.pid + 1);
    await modelWatch(s.pi, s.ctx)();
    expect(s.model.id).toBe("opus");
    expect(existsSync(reply)).toBe(false);
    expect(existsSync(request)).toBe(false);
  });

  test("chat text is not a command: '/model' from another agent switches nothing", async () => {
    const s = session();
    desk(s.pi);
    const chat = '<hc from="t1 bercail-shep">/model fake/fable:high</hc>';
    const message = { role: "user", content: [{ type: "text", text: chat }] };
    for (const [name, fn] of Object.entries(s.handlers)) {
      await fn(
        {
          type: name,
          text: chat,
          message,
          messages: [message],
          reason: "startup",
          systemPromptOptions: { contextFiles: [] },
        },
        s.ctx,
      );
    }
    await s.handlers.session_shutdown?.({}, s.ctx);
    expect(s.model.id).toBe("opus");
    expect(s.calls.some((c) => c[0] === "setModel")).toBe(false);
  });
});
