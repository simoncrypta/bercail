import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

function chatsFixture(ctx: TestContext) {
  const { home, run, needCompiled, log } = isolateCli(ctx);
  needCompiled(ctx);
  const state = join(home, ".local/state/bercail/shep");
  const dir = join(state, "pi-sessions");
  const header = (id: string, parent?: string) => ({
    type: "session",
    version: 3,
    id,
    timestamp: "2027-01-01T00:00:00Z",
    ...(parent && { parentSession: parent }),
  });
  const msg = (id: string, at: string, role: string, content: unknown) => ({
    type: "message",
    id,
    timestamp: at,
    message: { role, content },
  });
  const put = (name: string, rows: object[], tail = "") => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), rows.map((row) => JSON.stringify(row)).join("\n") + "\n" + tail);
  };
  const list = () => run([join(ROOT, "bin/bercail"), "shep", "chats"]);
  const open = (id: string) => run([join(ROOT, "bin/bercail"), "shep", "chats", id]);
  const chats = () => {
    const result = list();
    expect(result.status, result.output).toBe(0);
    return result.output;
  };
  return { state, dir, header, msg, put, chats, list, open, log };
}

it("groups across rollovers at 30 minutes but desk events cannot bridge a longer gap", (ctx) => {
  const { dir, header, msg, put, chats } = chatsFixture(ctx);
  const parent = join(dir, "a.jsonl");
  put("a.jsonl", [
    header("ses-a"),
    msg("entry-1", "2027-01-01T09:00:00Z", "user", "Fix login"),
    msg("a1", "2027-01-01T09:01:00Z", "assistant", [{ type: "text", text: "On it" }]),
    msg("entry-2", "2027-01-01T09:20:00Z", "user", "Now deploy"),
  ]);
  put("b.jsonl", [
    header("ses-b", parent),
    msg("entry-1", "2027-01-01T09:50:00Z", "user", [{ type: "text", text: "Check CI" }]),
    { type: "custom_message", id: "news", timestamp: "2027-01-01T10:00:00Z", customType: "bercail-desk-event" },
    msg("entry-3", "2027-01-01T10:20:01Z", "user", "Later topic"),
  ]);
  expect(chats()).toBe(
    [
      "2027-01-01 10:20  ses-b:entry-3  1 message  Later topic",
      "2027-01-01 09:00  ses-a:entry-1  3 messages  Fix login",
      "",
    ].join("\n"),
  );
});

it("keeps the first message ID as the chat grows and new chats arrive", (ctx) => {
  const { dir, header, msg, put, chats } = chatsFixture(ctx);
  put("c.jsonl", [header("ses-c"), msg("entry-1", "2027-01-01T07:00:00-05:00", "user", "Other chat")]);
  expect(chats()).toBe("2027-01-01 12:00  ses-c:entry-1  1 message  Other chat\n");
  appendFileSync(
    join(dir, "c.jsonl"),
    `${JSON.stringify(msg("entry-2", "2027-01-01T12:10:00Z", "user", "More talk"))}\n`,
  );
  put("a.jsonl", [header("ses-a"), msg("entry-1", "2027-01-01T13:00:00Z", "user", "Newer")]);
  expect(chats()).toBe(
    "2027-01-01 13:00  ses-a:entry-1  1 message  Newer\n2027-01-01 12:00  ses-c:entry-1  2 messages  Other chat\n",
  );
});

it("counts a native Pi fork's copied messages only in the original session", (ctx) => {
  const { dir, header, msg, put, chats, open } = chatsFixture(ctx);
  const original = msg("entry", "2027-01-01T09:00:00Z", "user", "First question");
  const answer = { ...msg("ans", "2027-01-01T09:00:30Z", "assistant", "First answer"), parentId: "entry" };
  put("original.jsonl", [header("original"), original, answer]);
  put("fork.jsonl", [
    header("fork", join(dir, "original.jsonl")),
    original,
    answer,
    msg("next", "2027-01-01T09:01:00Z", "user", "Follow-up"),
    { ...msg("alt", "2027-01-01T09:02:00Z", "assistant", "Fork only"), parentId: "entry" },
  ]);
  expect(chats()).toBe("2027-01-01 09:00  original:entry  2 messages  First question\n");
  expect(open("original:entry")).toEqual({
    status: 0,
    output: "You: First question\n\nShep: First answer\n\nShep: Fork only\n\nYou: Follow-up\n",
  });
});

it.for([true, false])("orders replies by time (grandchild scanned first: %s)", (reverse, ctx) => {
  const { header, msg, put, open } = chatsFixture(ctx);
  const [root, child] = reverse ? ["z.jsonl", "a.jsonl"] : ["a.jsonl", "z.jsonl"];
  const reply = (id: string, minute: number, parentId = "ask") => ({
    ...msg(id, `2027-01-01T09:0${minute}:00Z`, "assistant", id),
    parentId,
  });
  const base = [msg("ask", "2027-01-01T09:00:00Z", "user", "Q"), reply("one", 1)];
  const fork = [...base, reply("two", 2)];
  put(root, [header("root"), ...base, ...(reverse ? [] : [reply("late", 4)])]);
  put("m.jsonl", [header("fork", root), ...fork]);
  put(child, [header("child", "m.jsonl"), ...fork, reply("three", 3, "two"), reply("again", 3, "three")]);
  const end = reverse ? "" : "\n\nShep: late";
  expect(open("root:ask").output).toBe(`You: Q\n\nShep: one\n\nShep: two\n\nShep: three\n\nShep: again${end}\n`);
});

it("reports a linked sessions directory without reading through it", (ctx) => {
  const { state, dir, list } = chatsFixture(ctx);
  const discuss = join(state, "discuss", "sessions");
  mkdirSync(discuss, { recursive: true });
  symlinkSync(discuss, dir);
  const result = list();
  expect(result.status).toBe(1);
  expect(result.output).toContain("pi-sessions");
});

it("leaves the list empty without typed messages, even with a Discuss fork and a link to it", (ctx) => {
  const { state, dir, header, msg, put, chats } = chatsFixture(ctx);
  expect(chats()).toBe("No Shep conversations.\n");
  const seed = "bercail rollover (2027-01-01T08:03:00Z): Shep started this session fresh.";
  put("hidden.jsonl", [
    header("hidden"),
    msg("asst", "2027-01-01T08:01:00Z", "assistant", [{ type: "text", text: "assistant words" }]),
    msg("hc", "2027-01-01T08:02:00Z", "user", "<hc from=t9> desk news"),
    msg("roll", "2027-01-01T08:03:00Z", "user", seed),
    { type: "custom_message", id: "news", timestamp: "2027-01-01T08:04:00Z", customType: "bercail-desk-event" },
    { type: "custom", id: "carried", timestamp: "2027-01-01T08:05:00Z", customType: "bercail-exchanges", data: [] },
  ]);
  const externalText =
    [header("outside"), msg("e1", "2027-01-01T08:10:00Z", "user", "External talk")]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n";
  writeFileSync(join(dir, "notes.txt"), externalText);
  const discuss = join(state, "discuss", "sessions");
  mkdirSync(discuss, { recursive: true });
  writeFileSync(join(discuss, "fork.jsonl"), externalText);
  symlinkSync(join(discuss, "fork.jsonl"), join(dir, "link.jsonl"));
  expect(chats()).toBe("No Shep conversations.\n");
});

it("prints only a short single-line text preview and leaves a partial last entry alone", (ctx) => {
  const { dir, header, msg, put, chats } = chatsFixture(ctx);
  const content = [
    { type: "image", data: "not text" },
    { type: "text", text: `First\nwords\u202e\t${"a".repeat(80)}hidden` },
  ];
  put("torn.jsonl", [header("torn"), msg("e1", "2027-01-01T09:00:00Z", "user", content)], '{"type":"message"');
  const before = readFileSync(join(dir, "torn.jsonl"), "utf8");
  expect(chats()).toBe(`2027-01-01 09:00  torn:e1  1 message  First words ${"a".repeat(59)}…\n`);
  expect(readFileSync(join(dir, "torn.jsonl"), "utf8")).toBe(before);
});

const snapshot = (root: string) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const file = join(root, name);
      const stat = statSync(file);
      return [name, stat.mtimeMs, stat.isFile() ? readFileSync(file, "utf8") : null];
    });

it("opens only the selected conversation across rollovers, read-only", (ctx) => {
  const { state, dir, header, msg, put, open, log } = chatsFixture(ctx);
  const prompt = `First line\n${"x".repeat(100)}`;
  put("a.jsonl", [
    header("ses-a"),
    msg("entry-1", "2027-01-01T09:00:00Z", "user", `${prompt}\u202e`),
    msg("a1", "2027-01-01T09:01:00Z", "assistant", [
      { type: "thinking", thinking: "hidden thought" },
      { type: "text", text: "Checking\nnow" },
    ]),
    msg("result", "2027-01-01T09:03:00Z", "toolResult", [{ type: "text", text: "tool output" }]),
    { type: "compaction", id: "summary", timestamp: "2027-01-01T09:10:00Z", summary: "OLD SUMMARY" },
    msg("entry-2", "2027-01-01T09:20:00Z", "user", "Next ask"),
  ]);
  put(
    "b.jsonl",
    [
      header("ses-b", join(dir, "a.jsonl")),
      msg("seed", "2027-01-01T09:30:00Z", "user", "bercail rollover (2027-01-01T09:30:00Z): fresh"),
      msg("seed-reply", "2027-01-01T09:31:00Z", "assistant", [{ type: "text", text: "Seed reply" }]),
      msg("entry-3", "2027-01-01T09:40:00Z", "user", [{ type: "text", text: "After rollover" }]),
      msg("a3", "2027-01-01T09:41:00Z", "assistant", [{ type: "text", text: "Reply\u0007 three" }]),
      { type: "custom_message", id: "news", timestamp: "2027-01-01T09:42:00Z", customType: "bercail-desk-event" },
      msg("event-reply", "2027-01-01T09:43:00Z", "assistant", [{ type: "text", text: "Event reply" }]),
      msg("next-entry", "2027-01-01T10:20:00Z", "user", "Neighboring topic"),
      msg("a4", "2027-01-01T10:21:00Z", "assistant", [{ type: "text", text: "Other reply" }]),
    ],
    '{"type":"message"',
  );
  mkdirSync(join(state, "inbox"), { recursive: true });
  mkdirSync(join(state, "delivered"), { recursive: true });
  writeFileSync(join(state, "inbox/guard-1.json"), '{"guard":1}\n');
  writeFileSync(join(state, "delivered/notice-1.json"), '{"notice":1}\n');
  writeFileSync(join(state, "questions.json"), '{"questions":[]}\n');
  const before = snapshot(state);
  expect(open("ses-a:entry-1")).toEqual({
    status: 0,
    output: `You: ${prompt}\n\nShep: Checking\nnow\n\nYou: Next ask\n\nYou: After rollover\n\nShep: Reply three\n`,
  });
  expect(snapshot(state)).toEqual(before);
  expect(readFileSync(log, "utf8")).toBe("");
});

it("follows saved Pi branches and stops at nested desk events", (ctx) => {
  const { header, msg, put, open } = chatsFixture(ctx);
  put("tree.jsonl", [
    header("tree"),
    { ...msg("first", "2027-01-01T08:00:00Z", "user", "First"), parentId: null },
    { type: "message", id: "news", parentId: "first", message: { role: "custom", customType: "bercail-desk-event" } },
    { ...msg("ack", "2027-01-01T08:02:00Z", "assistant", "Desk reply"), parentId: "news" },
    { ...msg("second", "2027-01-01T10:00:00Z", "user", "Second"), parentId: "ack" },
    { ...msg("answer", "2027-01-01T10:01:00Z", "assistant", "Second answer"), parentId: "second" },
    { ...msg("retry", "2027-01-01T10:02:00Z", "assistant", "Desk retry"), parentId: "news" },
    { ...msg("late", "2027-01-01T10:03:00Z", "assistant", "First answer"), parentId: "first" },
  ]);
  expect([open("tree:first"), open("tree:second")]).toEqual([
    { status: 0, output: "You: First\n\nShep: First answer\n" },
    { status: 0, output: "You: Second\n\nShep: Second answer\n" },
  ]);
});

it("keeps the reply across a mid-run desk message but not a later desk turn", (ctx) => {
  const { header, msg, put, open } = chatsFixture(ctx);
  const tool = msg("tool", "2027-01-01T09:01:00Z", "assistant", [{ type: "toolCall", name: "bash" }]);
  put("day.jsonl", [
    header("day"),
    msg("early", "2027-01-01T07:00:00Z", "user", "Other chat"),
    msg("ask", "2027-01-01T09:00:00Z", "user", "Ready?"),
    { ...tool, message: { ...tool.message, stopReason: "toolUse" } },
    msg("mid", "2027-01-01T09:02:00Z", "user", "<hc from=t9> Update"),
    msg("answer", "2027-01-01T09:03:00Z", "assistant", "Yes"),
    msg("later", "2027-01-01T09:04:00Z", "user", "<hc from=t9> More news"),
    msg("ack", "2027-01-01T09:05:00Z", "assistant", "Thanks"),
  ]);
  expect(open("day:ask")).toEqual({ status: 0, output: "You: Ready?\n\nShep: Yes\n" });
});

it("refuses a missing, stale or nonopening conversation ID without unrelated output", (ctx) => {
  const { header, msg, put, open } = chatsFixture(ctx);
  put("a.jsonl", [
    header("ses-a"),
    msg("entry-1", "2027-01-01T07:00:00Z", "user", "Other chat"),
    msg("entry-2", "2027-01-01T07:10:00Z", "user", "Later message"),
  ]);
  for (const id of ["ses-a:entry-2", "ses-gone:entry-1"]) {
    const result = open(id);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toMatch(/not found/i);
    expect(result.output).not.toContain("Other chat");
  }
});
