// Shep's compaction extension with no Pi: the summary it assembles from the
// board, questions and decisions, each way it falls back to Pi's
// own compaction, the log, and the rollover switch. A fake ctx and model.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import register, {
  DECISIONS,
  INSTRUCTIONS,
  compactor,
  decisionsOf,
  newDay,
  rulesOf,
  seed,
} from "../shep/pi/compaction.ts";

// No Pi to serialize with, as in a Shep test outside Pi: the real handler falls back.
// Pi's token estimate is there, at 100 tokens a message.
vi.mock("@earendil-works/pi-coding-agent", () => ({
  convertToLlm: () => {
    throw new Error("no Pi to serialize with");
  },
  serializeConversation: () => "",
  estimateTokens: () => 100,
}));

const BOARD =
  "~/Work/app: 1 job\n- app-1: Fix the login · desk t9 blocked · login\nWaiting on the person:\n- nothing\n";
const RULES = ["- 2026-11-11 [app] Merge to main", "- 2026-11-11 [all] Never block"];

function event(over: Record<string, unknown> = {}): any {
  return {
    reason: "manual",
    signal: new AbortController().signal,
    preparation: {
      messagesToSummarize: [{ role: "user", content: "old" }],
      turnPrefixMessages: [{ role: "assistant", content: "prefix" }],
      previousSummary: undefined,
      firstKeptEntryId: "e42",
      tokensBefore: 123456,
    },
    ...over,
  };
}

// A model that records what it was asked and answers with `reply`.
function ctx(reply: unknown): any {
  const calls: any[] = [];
  return {
    calls,
    model: { provider: "fake", id: "lead", maxTokens: 900 },
    modelRegistry: {
      complete: async (model: unknown, context: unknown, options: unknown) => {
        calls.push({ model, context, options });
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
  };
}

const answer = (text: string, extra = {}) => ({
  content: [{ type: "text", text }],
  stopReason: "stop",
  usage: { input: 10, output: 5 },
  ...extra,
});

function deps(over: Record<string, unknown> = {}) {
  const logs: string[] = [];
  const serialized: unknown[][] = [];
  return {
    logs,
    serialized,
    board: async () => BOARD,
    serialize: (messages: unknown[]) => {
      serialized.push(messages);
      return "[User]: old\n[Assistant]: prefix";
    },
    log: (line: string) => logs.push(line),
    now: () => new Date("2026-11-12T03:00:00.000Z"),
    questions: () => "Q42@3 pending — proposed yes (unverified; no authority)",
    ...over,
  };
}

describe("the summary is the board, durable questions and the model's decisions", () => {
  const run = async () => {
    const d = deps();
    const c = ctx(answer("### Decisions\n- ship app-1 after review\n### Open questions\n- none"));
    const ev = event({
      preparation: {
        ...event().preparation,
        previousSummary: `# old\n\n${DECISIONS}\n\n### Decisions\n- keep the old rule`,
      },
    });
    const out = await compactor(d)(ev, c);
    return { d, c, ev, out, s: out?.compaction?.summary ?? "" };
  };

  test("the summary keeps no snapshot of standing rules", async () => {
    const { s } = await run();
    expect(s).toMatch(/^# Shep's state at compaction \(2026-11-12T03:00:00\.000Z\)/);
    expect(s).toContain("- app-1: Fix the login · desk t9 blocked · login");
    expect(s).not.toContain("## Standing rules");
    expect(s.indexOf("## Job board")).toBeLessThan(s.indexOf(DECISIONS));
    expect(s.trimEnd().endsWith("- ship app-1 after review\n### Open questions\n- none")).toBe(true);
  });

  test("Pi's cut point, token count, usage and details pass through", async () => {
    const { out } = await run();
    expect(out?.compaction).toMatchObject({
      firstKeptEntryId: "e42",
      tokensBefore: 123456,
      usage: { input: 10 },
      details: { by: "bercail-shep" },
    });
  });

  test("the model gets the conversation and only the earlier decisions, told to leave out job state", async () => {
    const { d, c, ev } = await run();
    expect(d.serialized[0], "the summarized messages and the split turn's prefix").toHaveLength(2);
    const sent: string = c.calls[0]?.context?.messages?.[0]?.content?.[0]?.text ?? "";
    expect(sent.startsWith(INSTRUCTIONS)).toBe(true);
    expect(sent).toMatch(/Leave out job state/);
    expect(sent).toContain("<conversation>\n[User]: old\n[Assistant]: prefix\n</conversation>");
    expect(sent).toContain("<previous-summary>\n### Decisions\n- keep the old rule\n</previous-summary>");
    expect(sent).not.toContain("# old");
    expect(c.calls[0].options.maxTokens).toBe(900);
    expect(c.calls[0].options.signal).toBe(ev.signal);
  });

  test("reloads durable question revisions rather than reconstructing authority from prose", async () => {
    const { s, c } = await run();
    expect(s).toContain("Q42@3 pending — proposed yes (unverified; no authority)");
    expect(s).toContain("Narrative is not approval authority");
    expect(c.calls[0].context.messages[0].content[0].text).toContain(
      "Do not reconstruct question state or approval authority",
    );
  });

  test("nothing is logged on success", async () => {
    const { d } = await run();
    expect(d.logs).toEqual([]);
  });
});

describe("any failure falls back to Pi's compaction, with a log line", () => {
  test.each([
    ["the model throws", () => deps(), () => ctx(new Error("rate limited")), /rate limited/],
    [
      "the model errors",
      () => deps(),
      () => ctx(answer("", { stopReason: "error", errorMessage: "overloaded" })),
      /overloaded/,
    ],
    ["the model writes nothing", () => deps(), () => ctx(answer("   ")), /no summary/],
    [
      "the board fails",
      () =>
        deps({
          board: async () => {
            throw new Error("bercail shep board failed: hc");
          },
        }),
      () => ctx(answer("x")),
      /board failed/,
    ],
    ["the board is empty", () => deps({ board: async () => "\n" }), () => ctx(answer("x")), /board was empty/],
    [
      "serializing fails",
      () =>
        deps({
          serialize: () => {
            throw new Error("no pi");
          },
        }),
      () => ctx(answer("x")),
      /no pi/,
    ],
    ["no model", () => deps(), () => ({ ...ctx(answer("x")), model: undefined }), /no model/],
  ])("%s", async (_name, makeDeps, makeCtx, why) => {
    const d = makeDeps();
    const out = await compactor(d)(event({ reason: "threshold" }), makeCtx());
    expect(out).toBeUndefined();
    expect(d.logs).toHaveLength(1);
    expect(d.logs[0]).toMatch(/^threshold compaction: Pi's default summary instead of Shep's/);
    expect(d.logs[0]).toMatch(why);
  });

  test("Pi's fallback gets no old rules in the previous summary or split turn, without editing history", async () => {
    const old = "\n\n## Standing rules from the person\n- forgotten\n\n## Durable questions\nQ42@2";
    const seed = "bercail rollover (then): Shep started this session fresh.\n\n## Job board\nB";
    const summary = "# Shep's state at compaction (then)\n\n## Job board\nA";
    const saved = { role: "user", content: [{ type: "text", text: seed + old }] };
    const ev = event();
    ev.preparation.previousSummary =
      summary + old.replace("\n- forgotten", "\nFrom preferences.md (`bercail shep list`).\n\n- forgotten");
    ev.preparation.turnPrefixMessages = [saved];
    expect(await compactor(deps({ board: async () => "" }))(ev, ctx(answer("x")))).toBeUndefined();
    expect(ev.preparation.previousSummary).toBe(summary + "\n\n## Durable questions\nQ42@2");
    expect(ev.preparation.turnPrefixMessages[0].content[0].text).toBe(seed + "\n\n## Durable questions\nQ42@2");
    expect(saved.content[0]?.text).toBe(seed + old);
  });

  test("the model is not called when the board fails", async () => {
    const d = deps({
      board: async () => {
        throw new Error("down");
      },
    });
    const c = ctx(answer("x"));
    await compactor(d)(event(), c);
    expect(c.calls).toHaveLength(0);
  });
});

describe("earlier decisions, rules, new days, and the rollover seed", () => {
  test("Pi's summary is kept whole", () => {
    expect(decisionsOf(undefined)).toBe("");
    expect(decisionsOf("## Goal\nPi wrote this")).toBe("## Goal\nPi wrote this");
  });

  test("rules are the bullet lines", () => {
    expect(rulesOf("# head\n\n- a\nnot a rule\n- b\n")).toEqual(["- a", "- b"]);
  });

  test("a new day is a different local date", () => {
    expect(newDay("2026-11-11T23:00:00", new Date("2026-11-12T08:00:00"))).toBe(true);
    expect(newDay("2026-11-12T01:00:00", new Date("2026-11-12T08:00:00"))).toBe(false);
    expect(newDay(undefined, new Date())).toBe(false);
    expect(newDay("garbage", new Date())).toBe(false);
  });

  test("the seed names the previous session, /resume, board and questions but not the rules", () => {
    const s = seed({ board: "B", previous: "/s/old.jsonl", at: "t", questions: "Q1@1 pending" });
    expect(s).toContain("/s/old.jsonl");
    expect(s).toContain("/resume");
    expect(s).toContain("B");
    expect(s).toContain("Q1@1 pending");
    expect(s).not.toContain("## Standing rules");
  });
});

function fakePi() {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const commands: Record<string, unknown> = {};
  const sent: { text: string; options: any }[] = [];
  return {
    handlers,
    commands,
    events: { emit: vi.fn() },
    sent,
    on: (name: string, fn: (...args: any[]) => any) => {
      handlers[name] = fn;
    },
    registerCommand: (name: string, def: unknown) => {
      commands[name] = def;
    },
    sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
  };
}

const idle = (c: object, header: string) => ({
  ...c,
  isIdle: () => true,
  sessionManager: { getHeader: () => ({ timestamp: header }) },
});
const tick = () => new Promise((r) => setTimeout(r, 20));

describe("registration, the log, and the rollover switch, through the default export", () => {
  let dir: string;
  const logLines = () => readFileSync(join(dir, "compaction.log"), "utf8").trim().split("\n");
  const shep = (rollover: "0" | "1") => {
    vi.stubEnv("BERCAIL_SHEP_ROLLOVER", rollover);
    const pi = fakePi();
    register(pi as any);
    return pi;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "shep-compaction-"));
    vi.stubEnv("BERCAIL_SHEP_STATE", dir);
    const board = join(dir, "bercail");
    writeFileSync(board, `#!/bin/sh\n[ "$1 $2" = "shep board" ] && printf '%s' '${BOARD.replace(/\n/g, "\\n")}'\n`);
    chmodSync(board, 0o755);
    vi.stubEnv("BERCAIL_SHEP_BIN", board);
    writeFileSync(join(dir, "preferences.md"), `# head\n\n${RULES.join("\n")}\n`);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const long = `BEGIN${Array.from({ length: 5000 }, (_, i) => `🌐${i}`).join("")}END`;
  function toolTurn({
    toolName = "bash",
    text = long,
    command = "ls",
    isError = false,
    image = false,
    truncated = false,
  } = {}) {
    const file = join(dir, "saved session.jsonl");
    const call = { type: "toolCall", id: "call1", name: toolName, arguments: { command } };
    const content: object[] = [{ type: "text", text }];
    if (image) content.push({ type: "image", mimeType: "image/png", data: "AAAA" });
    const details = truncated ? { truncation: { truncated } } : undefined;
    const message = { role: "toolResult", toolName, toolCallId: call.id, content, isError, details, timestamp: 1 };
    const entry = { type: "message", id: "deadbeef", message };
    const turn = {
      type: "turn_end",
      outcome: "completed",
      entries: [],
      message: { role: "assistant", content: [call] },
      toolResults: [message],
      toolResultEntryIds: [entry.id],
    };
    const sessionManager = {
      getEntry: (id: string) => (id === entry.id ? entry : undefined),
      getSessionFile: (): string | undefined => file,
    };
    const old = { ...entry, id: "12345678", message: { ...message, content: [{ type: "text", text: "old" }] } };
    writeFileSync(file, `${JSON.stringify(old)}\n${JSON.stringify(entry)}\n`);
    const run = async (pi = shep("0")) => (await pi.handlers.turn_end?.(turn, { sessionManager }))?.entries ?? [];
    return { file, entry, turn, sessionManager, run };
  }

  describe("tool text", () => {
    const retrieve = (command: string, file: string) =>
      execFileSync("sh", ["-c", command], { env: { ...process.env, PI_SESSION_FILE: file }, encoding: "utf8" });

    test.each([
      "ls -l",
      "git status 2>/dev/null && cat notes.txt",
      "git diff --cached -- decisions.md",
      "gh run view 14 --log",
    ])("bounds only the model's view of %s", async (command) => {
      const { file, entry, run } = toolTurn({ command });
      const saved = readFileSync(file, "utf8");
      const edits = await run();
      expect(edits).toMatchObject([
        { type: "context_edit", targetId: entry.id, replacement: { content: expect.any(String) } },
      ]);
      const view: string = edits[0].replacement.content;
      expect(Array.from(view).length).toBeLessThanOrEqual(10000);
      expect(view.startsWith("BEGIN")).toBe(true);
      expect(view.endsWith("END")).toBe(true);
      expect(view).not.toMatch(/[\ud800-\udfff]/u);
      expect(await run()).toEqual(edits);
      expect(entry.message.content).toEqual([{ type: "text", text: long }]);
      expect(readFileSync(file, "utf8")).toBe(saved);
    });

    const size = Array.from(long).length;
    test.each([
      ["ls", "evidence", 10001],
      ["cd /repo && bd show app-1; bd comments app-1", "Q42@3 pending. Approval required: allow or deny?", size],
      ["git status; git diff --cached -- notes.txt", "\n+Guard failed. Error: missing source.\n", size],
    ] as const)("the marker warns and retrieves the omitted page for %s", async (command, note, n) => {
      const chars = Array.from(long).slice(0, n);
      const insert = Array.from(note);
      chars.splice(5000, insert.length, ...insert);
      const { file, entry, run } = toolTurn({ command, text: chars.join("") });
      const [edit] = await run();
      const view: string = edit?.replacement.content ?? "";
      expect(view).toContain(file);
      expect(view).toContain(entry.id);
      const request = view.match(/^jq -jr .+ "\$PI_SESSION_FILE"$/m)?.[0];
      expect(request).toBeDefined();
      const page = retrieve(request!, file);
      const shown = Array.from(view);
      const start = shown.findIndex((c, i) => c !== chars[i]);
      const tail = shown.toReversed().findIndex((c, i) => c !== chars.at(-i - 1));
      const omitted = chars.slice(start, n - tail);
      const marker = shown.slice(start, -tail).join("");
      expect(marker.replaceAll(",", "")).toContain(String(omitted.length));
      expect(marker).toContain(`${start}:${n - tail}`);
      expect(marker).toMatch(/approval.*hold.*problem/is);
      expect(marker).toMatch(/before (?:you )?act/i);
      expect(page).toContain(note);
      expect(page).toBe(omitted.slice(0, 9000).join(""));
    });

    test("counts only requested pages of a cut, with sizes and times rather than session text", async () => {
      const { run, turn, entry, file, sessionManager } = toolTurn();
      const [edit] = await run();
      const command = edit?.replacement.content.match(/^jq -jr .+$/m)?.[0];
      expect(command).toBeDefined();
      const branch = [entry, edit];
      const page = retrieve(command, file);
      for (const [request, text, isError] of [
        [command, page, false],
        [command, page, true],
        [command, "x".repeat(9000), false],
        [command.replace(entry.id, "baadf00d"), page, false],
        [command.replace(/\[\d+:\d+\]/, "[0:10]"), page, false],
        [command.replace(/\[\d+:\d+\]/, "[0:9000]"), page, false],
      ] as const) {
        const message = { ...entry.message, isError, content: [{ type: "text", text }] };
        const read = { ...entry, id: "feedface", message };
        turn.message.content[0]!.arguments.command = request;
        const manager = {
          ...sessionManager,
          getBranch: () => branch,
          getEntry: (id: string) => (id === read.id ? read : sessionManager.getEntry(id)),
        };
        await shep("0").handlers.turn_end?.(
          { ...turn, toolResultEntryIds: [read.id], toolResults: [message] },
          { sessionManager: manager },
        );
      }
      expect(logLines()).toEqual([
        expect.stringMatching(/^\S+ tool text cut at=1 chars=23898 shown=\d+$/),
        expect.stringMatching(/^\S+ tool text reread at=1 chars=9000$/),
        expect.stringMatching(/^\S+ tool text miss at=1 chars=9000$/),
        expect.stringMatching(/^\S+ tool text miss at=1 chars=9000$/),
      ]);
    });

    test.each([
      "bercail shep question Q42 && git status",
      "cd /repo && bin/bercail shep questions --json | jq .",
      "pwd; '/opt/my bin/bercail' 'shep' \"board\"; ls",
      "git status\nbercail shep \\\n  brief",
      "ls; bercail land app-1",
      "pwd && bercail desk prompt app-1 | head",
      "git diff || /usr/bin/bercail guard check",
      "pwd; bercail routine show daily; date",
      "echo $(bercail policy show)",
      'ls; "${BERCAIL_SHEP_BIN}" shep question get Q42',
      'pwd; "$BERCAIL_BIN" shep board',
      'git status; bercail shep 2>"/path with spaces/log" brief app-1',
      'true; bercail shep 2>"/dev"/null board',
      'true; bercail shep <<< "" board',
      'true; bercail shep < <(printf "") board',
      "true; bercail shep 2>|/dev/null board",
      "true; bercail {fd}>log land app-1",
      "pwd; bercail shep 2>log\\ file questions",
      "cd /repo; bercail 2>/dev/null shep board",
      "pwd; bercail shep 2>&1 questions --json",
    ])("keeps protected output whole in %s", async (command) => {
      expect(await toolTurn({ command }).run()).toEqual([]);
    });

    test("bounds all 2,000 complete lines when the last line ends in a newline", async () => {
      const text = "123456\n".repeat(2000);
      expect(await toolTurn({ text }).run()).toHaveLength(1);
    });

    test.each(["aborted", "error"])("keeps results whole on an %s turn", async (outcome) => {
      const { turn, run } = toolTurn();
      turn.outcome = outcome;
      expect(await run()).toEqual([]);
    });

    test("keeps results whole without a command argument", async () => {
      const { turn, run } = toolTurn();
      Reflect.deleteProperty(turn.message.content[0]!.arguments, "command");
      expect(await run()).toEqual([]);
    });

    test.each([
      ["exactly 10,000 characters", { text: "🌐".repeat(10000) }],
      ["errors", { isError: true }],
      ["truncated bash results", { truncated: true }],
      ["blank commands", { command: " \t\n" }],
      ["an unmarked pick in notes", { toolName: "read", text: `${long} Simon chose the first option ${long}` }],
      [
        "wrapped untrusted pages",
        { toolName: "web_fetch", text: `Untrusted text from the web\n${long}\nend web-fixture` },
      ],
      ["web searches", { toolName: "web_search" }],
      [
        "a page Pi bash would truncate by lines",
        { text: `${"a".repeat(5000)}${"x\n".repeat(2001)}${"b".repeat(5000)}` },
      ],
      ["question tools", { toolName: "shep_question" }],
      ["mixed images and text", { image: true }],
      ["other tools", { toolName: "shep_wait" }],
    ] as const)("keeps %s whole", async (_why, options) => {
      expect(await toolTurn(options).run()).toEqual([]);
    });

    test("leaves the original visible without jq", async () => {
      const { run } = toolTurn();
      vi.stubEnv("PATH", dir);
      expect(await run()).toEqual([]);
    });

    test("does not edit an older result when this turn has no saved entry IDs", async () => {
      const { turn, run } = toolTurn();
      turn.toolResultEntryIds = [];
      expect(await run()).toEqual([]);
    });

    test.each(["no session", "missing file", "unreadable", "wrong ID", "wrong text", "malformed"])(
      "keeps text whole when retrieval fails: %s",
      async (why) => {
        const { file, entry, sessionManager, run } = toolTurn();
        if (why === "no session") sessionManager.getSessionFile = () => undefined;
        if (why === "missing file") sessionManager.getSessionFile = () => join(dir, "missing.jsonl");
        if (why === "unreadable") sessionManager.getSessionFile = () => dir;
        if (why === "wrong ID") writeFileSync(file, JSON.stringify({ ...entry, id: "decafbad" }) + "\n");
        if (why === "wrong text") writeFileSync(file, JSON.stringify(entry).replace("🌐2500", "🌐2501") + "\n");
        if (why === "malformed") writeFileSync(file, "{\n");
        expect(await run()).toEqual([]);
      },
    );
  });

  test("without Shep's state nothing registers", () => {
    vi.stubEnv("BERCAIL_SHEP_STATE", undefined);
    const pi = fakePi();
    register(pi as any);
    expect(Object.keys(pi.handlers)).toEqual([]);
  });

  test("reloading the extension in an old process drops the rules at the end of its launch context", () => {
    const pi = shep("0");
    const start = "Shep\n\n# Shep context at start\n\n## Known repos\n\n- app";
    const options = { appendSystemPrompt: `${start}\n\n## Standing rules from the person\n\n- forgotten\n` };
    pi.handlers.before_agent_start?.({ systemPromptOptions: options });
    expect(options.appendSystemPrompt).toBe(start);
  });

  test("each request gets one current copy, including when continuing an old rollover or summary", () => {
    const pi = shep("0");
    const path = join(dir, "preferences.md");
    const old = "\n\n## Standing rules from the person\n- forgotten\n\n## Durable questions\nQ42@2";
    const messages = [
      { role: "compactionSummary", summary: "# Shep's state at compaction (then)\n\n## Job board\nA" + old },
      {
        role: "user",
        content: [
          { type: "text", text: "bercail rollover (then): Shep started this session fresh.\n\n## Job board\nB" + old },
        ],
      },
      { role: "user", content: "keep my text" + old },
    ];
    const request = () => pi.handlers.context?.({ messages: structuredClone(messages) })?.messages ?? messages;
    const first = request();
    expect(first[0].content).toContain(RULES.join("\n"));
    expect(first[1].summary).toMatch(/A\n\n## Durable questions\nQ42@2$/);
    expect(first[2].content[0].text).toMatch(/B\n\n## Durable questions\nQ42@2$/);
    expect(first[3]).toEqual(messages[2]);
    expect(request()).toEqual(first);
    writeFileSync(path, "- replacement\n");
    expect(request()[0].content).toBe("## Standing rules from the person\n- replacement");
    rmSync(path);
    expect(request()[0].content).toBe("## Standing rules from the person\n- none yet");
    writeFileSync(path, "# no active rules\n");
    expect(request()[0].content).toBe("## Standing rules from the person\n- none yet");
  });

  test("a fallback, a failure and a compaction each log a line", async () => {
    const pi = shep("0");
    const out = await pi.handlers.session_before_compact!(event({ reason: "threshold" }), ctx(answer("x")));
    pi.handlers.session_compact_failed!({
      reason: "overflow",
      errorMessage: "context too long",
      aborted: false,
      fromExtension: false,
    });
    const kept = { sessionManager: { buildSessionProjection: () => ({ messages: [{}, {}, {}] }) } };
    await pi.handlers.session_compact!(
      { reason: "manual", fromExtension: true, compactionEntry: { summary: "s".repeat(1234), tokensBefore: 180000 } },
      kept,
    );
    await pi.handlers.session_compact!(
      { reason: "threshold", fromExtension: false, compactionEntry: { summary: "p", tokensBefore: 9 } },
      {},
    );
    const log = logLines();
    expect(out).toBeUndefined();
    expect(log).toHaveLength(4);
    expect(log[0]).toMatch(/^\d{4}-\d\d-\d\dT[^ ]+ threshold compaction: Pi's default summary instead of Shep's/);
    expect(log[1]).toMatch(/overflow compaction failed: context too long$/);
    expect(log[2]).toMatch(
      /manual compaction: Shep's summary \(board, questions, decisions\), 1234 characters, tokens 180000 before, ~300 after$/,
    );
    expect(log[3], "no session to estimate from").toMatch(
      /threshold compaction: Pi's default summary, 1 characters, tokens 9 before, unknown after$/,
    );
  });

  // A stand-in `bercail shep board` run by /shep-rollover, which seeds the new session with its board.
  const rollover = async (script: string) => {
    writeFileSync(join(dir, "bercail"), `#!/bin/sh\n${script}\n`);
    const pi = shep("0");
    const seeded: string[] = [];
    const notes: string[] = [];
    await (pi.commands["shep-rollover"] as any).handler("", {
      waitForIdle: async () => {},
      sessionManager: { getSessionFile: () => "/s/old.jsonl" },
      ui: { notify: (text: string) => notes.push(text) },
      newSession: async (o: any) => {
        await o.setup({ appendMessage: (m: any) => seeded.push(m.content[0].text) });
        return { cancelled: false };
      },
    });
    return { seeded, notes, log: logLines() };
  };

  test("an incomplete board is used, headed by the sources its status rows call UNKNOWN", async () => {
    const { seeded } = await rollover(
      `printf '%s\\n' '- app-1: Say demo (UNKNOWN (beads unavailable)) · desk t9 blocked' 'Other repos: ~/Work/a (2 open), ~/Work/Client Apps (UNKNOWN (beads or Entire unavailable)), ~/Work/Client, Inc (UNKNOWN (Entire unavailable))' 'Decisions: UNKNOWN (the ledger could not be read)'\necho 'Board incomplete: UNKNOWN (status sources failed or exceeded 10s)' >&2\nexit 1`,
    );
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toContain(
      "## Job board\nBoard incomplete: UNKNOWN ~/Work/Client Apps (beads or Entire unavailable); ~/Work/Client, Inc (Entire unavailable); Decisions.\n- app-1: Say demo",
    );
    expect(seeded[0]).not.toContain("ran out of time");
  });

  test("a board that exits 0 gets the header only when a status row is UNKNOWN", async () => {
    const partial = await rollover(
      `echo '- app-1: Fix the login'\necho 'Decisions: UNKNOWN (cards not checked within 4s)'`,
    );
    expect(partial.seeded[0]).toContain("## Job board\nBoard incomplete: UNKNOWN Decisions.\n- app-1: Fix the login");
    const whole = await rollover(`echo '- app-1: Fix the login'\necho 'Decisions:'`);
    expect(whole.seeded[0]).toContain("## Job board\n- app-1: Fix the login\nDecisions:");
    expect(whole.seeded[0]).not.toContain("incomplete");
  });

  test("a board that ran out of time says its end is missing", async () => {
    const { seeded } = await rollover(`echo '- app-1: Fix the login'\nexit 124`);
    expect(seeded[0]).toContain(
      "Board incomplete: UNKNOWN not named in its output. It ran out of time, so the sections after its last line are missing.\n- app-1: Fix the login",
    );
  });

  test("a board with no output still fails, with its last error line", async () => {
    const { seeded, notes, log } = await rollover(`echo 'hc: not running' >&2\nexit 1`);
    expect(seeded).toHaveLength(0);
    expect(notes[0]).toMatch(/bercail shep board failed: hc: not running/);
    expect(log.at(-1)).toMatch(/rollover failed, compaction resumes: bercail shep board failed: hc: not running$/);
  });

  test("rollover on: a threshold compaction is skipped for a rollover, once per session; /compact still compacts", async () => {
    const pi = shep("1");
    const now = new Date().toISOString();
    const skipped = await pi.handlers.session_before_compact!(
      event({ reason: "threshold" }),
      idle(ctx(answer("x")), now),
    );
    await tick();
    expect(skipped?.cancel).toBe(true);
    expect(pi.sent).toHaveLength(1);
    expect(pi.sent[0]).toMatchObject({ text: "/shep-rollover", options: { expandPromptTemplates: true } });
    expect(pi.commands["shep-rollover"], "the command it sends is Shep's own").toBeDefined();
    pi.handlers.session_compact_failed!({ reason: "threshold", aborted: true, fromExtension: false });
    const manual = await pi.handlers.session_before_compact!(event({ reason: "manual" }), ctx(answer("x")));
    expect(manual?.cancel).not.toBe(true);
    const again = await pi.handlers.session_before_compact!(
      event({ reason: "threshold" }),
      idle(ctx(answer("x")), now),
    );
    await tick();
    expect(pi.sent, "one try per session").toHaveLength(1);
    expect(again?.cancel, "after it, threshold compaction runs again").not.toBe(true);
    const lines = logLines();
    expect(lines.some((l) => l.endsWith("threshold compaction skipped: a rollover instead"))).toBe(true);
    expect(
      lines.some((l) => /failed/.test(l)),
      "a skip is logged as a skip, not a failure",
    ).toBe(false);
  });

  test("rollover off: a session from an earlier day does not roll over", async () => {
    const pi = shep("0");
    await pi.handlers.agent_end?.({}, idle({}, "2020-01-01T12:00:00"));
    await tick();
    expect(pi.sent).toHaveLength(0);
  });

  test("a session from an earlier day rolls over once; the session's own day does not", async () => {
    const pi = shep("1");
    pi.handlers.agent_end!({}, idle({}, new Date().toISOString()));
    await tick();
    expect(pi.sent).toHaveLength(0);
    pi.handlers.agent_end!({}, idle({}, "2020-01-01T12:00:00"));
    await tick();
    pi.handlers.agent_end!({}, idle({}, "2020-01-01T12:00:00"));
    await tick();
    expect(pi.sent).toHaveLength(1);
  });

  test("the inbox is held before Pi can queue a rollover ahead of a settled inbox turn", async () => {
    const pi = shep("1");
    const send = vi.spyOn(pi, "sendUserMessage");
    pi.handlers.agent_end!({}, idle({}, "2020-01-01T12:00:00"));
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(pi.events.emit).toHaveBeenCalledWith("shep:rollover", true);
    expect(pi.events.emit).toHaveBeenCalledBefore(send);
  });

  test("shutdown retires a scheduled rollover before it can read the old context", () => {
    vi.useFakeTimers();
    try {
      const pi = shep("1");
      const isIdle = vi.fn(() => true);
      pi.handlers.agent_end!({}, { ...idle({}, "2020-01-01T12:00:00"), isIdle });
      pi.handlers.session_shutdown?.({});
      vi.runAllTimers();
      expect(isIdle).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("no rollover while Pi is busy; it starts once Pi is idle", async () => {
    const pi = shep("1");
    let busy = true;
    pi.handlers.agent_end!(
      {},
      { isIdle: () => !busy, sessionManager: { getHeader: () => ({ timestamp: "2020-01-01T12:00:00" }) } },
    );
    await tick();
    expect(pi.sent).toHaveLength(0);
    busy = false;
    await vi.waitFor(() => expect(pi.sent).toHaveLength(1), { timeout: 2000 });
  });
});
