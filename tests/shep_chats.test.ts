import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

function chatsFixture(ctx: TestContext) {
  const { home, run, needCompiled } = isolateCli(ctx);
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
  const chats = () => {
    const result = list();
    expect(result.status, result.output).toBe(0);
    return result.output;
  };
  return { state, dir, header, msg, put, chats, list };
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
  const { dir, header, msg, put, chats } = chatsFixture(ctx);
  const original = msg("entry", "2027-01-01T09:00:00Z", "user", "First question");
  put("original.jsonl", [header("original"), original]);
  put("fork.jsonl", [
    header("fork", join(dir, "original.jsonl")),
    original,
    msg("next", "2027-01-01T09:01:00Z", "user", "Follow-up"),
  ]);
  expect(chats()).toBe("2027-01-01 09:00  original:entry  2 messages  First question\n");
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
