// What todo list says of a list and the ledger (src/todoList.ts), from a stand-in
// basecamp that has the same three todos whatever it is asked.
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { LIBS, todo, url, writeJson } from "./todo.ts";

type Line = Record<string, unknown>;

function setup(ctx: TestContext) {
  const fixture = todo(ctx);
  const { dir, targets, ledger, stub } = fixture;
  const at = (id: number, more = {}) => ({ id, title: `t${id}`, app_url: `${url}/${id}`, ...more });
  writeJson(join(dir, "list"), { data: [at(1, { due_on: "2026-11-20" }), at(2), at(3, { app_url: null })] });
  stub("basecamp", `cat "${dir}/list"`);
  const basecamp = { backend: "basecamp", account: "1", project: "2", todolist: "3" };
  writeJson(targets, { default: "work", targets: { work: basecamp } });
  // A line of the ledger for each, of the target work unless it says otherwise.
  const wrote = (...lines: Line[]) =>
    writeFileSync(
      ledger,
      lines.map((line) => `${JSON.stringify({ target: "work", backend: "basecamp", ...line })}\n`).join(""),
    );
  return { ...fixture, wrote, basecamp };
}

it("list links a todo to the issue and repo of its first open line in the ledger, of its own target and backend, and not once closed", (ctx) => {
  const { wrote, ok, ledger } = setup(ctx);
  const bare = [`work:`, `- 1: t1 · due 2026-11-20 · ${url}/1`, `- 2: t2 · ${url}/2`, `- 3: t3`].join("\n");
  expect(ok("list")).toBe(bare);
  wrote(
    { id: "2", issue: "app-2", repo: "/x" },
    { id: "2", issue: "app-9", repo: "/y" },
    { id: "3", issue: "app-3" },
    { id: "3", done: true },
    { id: "1", issue: "app-1", target: "home" },
    { id: "1", issue: "app-1", backend: "fizzy" },
    { id: 1, issue: "app-1" },
  );
  writeFileSync(ledger, "not json\n[]\n", { flag: "a" });
  expect(ok("list", "--target", "work")).toBe(bare.replace("- 2: t2", "- 2: t2 · app-2"));
  const rows = JSON.parse(ok("list", "--json", "--target=work"));
  expect(rows.map(Object.keys)).toEqual([
    ["target", "id", "title", "notes", "due", "done", "url"],
    ["target", "id", "title", "notes", "due", "done", "url", "issue", "repo"],
    ["target", "id", "title", "notes", "due", "done", "url"],
  ]);
  expect(rows[1]).toMatchObject({ target: "work", id: "2", issue: "app-2", repo: "/x" });
});

it("the board calls finished what bercail added and no longer finds, by id, and superseded only what it superseded", (ctx) => {
  const { wrote, checked } = setup(ctx);
  const at = new Date().toISOString();
  wrote(
    ...["7", "5", "1"].map((id) => ({ id, issue: `app-${id}` })),
    { id: 6, issue: "a number is no id" },
    ...["8", "7"].map((id) => ({ id, issue: `app-${id}` })),
    { id: "8", at, done: true },
    { id: "7", at, superseded: true },
    { id: "2", at, superseded: true },
  );
  const [board] = JSON.parse(checked(["bash", "-c", `${LIBS}; todo_board_json`]));
  expect(board.open.map((each: Line) => [each.id, each.issue])).toEqual([
    ["1", "app-1"],
    ["2", undefined],
    ["3", undefined],
  ]);
  expect(board.finished).toEqual([{ target: "work", backend: "basecamp", id: "5", issue: "app-5" }]);
  expect(board.superseded).toEqual([
    { target: "work", backend: "basecamp", id: "7", at, superseded: true, issue: "app-7" },
  ]);
});

it("list takes the words it always took, the last target named, and any other is a usage error that reads nothing", (ctx) => {
  const { ok, usage, calls, log } = setup(ctx);
  const last = [
    ["--target=nope", "--target", "work"],
    ["--target", "nope", "--target=work"],
  ];
  for (const words of [["--target"], ["--target="], ["--target", ""], ...last])
    expect(ok("list", ...words)).toMatch(/^work:\n/);
  writeFileSync(log, "");
  for (const words of [["work"], ["--jso"], [""], ["--json", "-x"]])
    expect(usage("list", ...words)).toBe("bercail todo: usage: bercail todo list [--target NAME] [--json]");
  expect(calls()).toEqual([""]);
});

it("a target that cannot be read is named and the rest still listed, in name order, with status 1", (ctx) => {
  const { targets, basecamp, fail, checked } = setup(ctx);
  writeJson(targets, { targets: { work: basecamp, b: { backend: "trello" }, a: null, "10": basecamp } });
  const listed = [`- 1: t1 · due 2026-11-20 · ${url}/1`, `- 2: t2 · ${url}/2`, `- 3: t3`];
  const has = checked(["bash", "-c", `${LIBS}; _todo_backends`]);
  const errors = [
    'bercail todo: no todo target "a"; the targets are: 10, a, b, work (bercail todo target list)',
    `bercail todo: todo target "b" names backend "trello", which bercail does not have (it has: ${has})`,
  ];
  expect(fail("list").split("\n")).toEqual(["10:", ...listed, ...errors, "work:", ...listed]);
  expect(fail("list", "--json", "--target", "a")).toBe(`${errors[0]}\n[]`);
  expect(fail("list", "--target", "__proto__")).toMatch(/^bercail todo: no todo target "__proto__"; /);
  rmSync(targets);
  expect(fail("list")).toMatch(/^bercail todo: no todo target yet: /);
  expect(fail("list", "--target", "a")).toMatch(/^bercail todo: no todo target "a"; the targets are: none /);
});

it.skipIf(process.getuid?.() === 0)(
  "a ledger that cannot be read is named and costs the links, not the todos, in list and on the board",
  (ctx) => {
    const { checked, ledger, wrote } = setup(ctx);
    wrote({ id: "2", issue: "app-2" }, { id: "9", issue: "app-9" });
    chmodSync(ledger, 0);
    const why = `bercail todo: could not read ${ledger}`;
    const said = (call: string) => checked(["bash", "-c", `${LIBS}; ${call}`]).split("\n");
    expect(said("cmd_todo list")).toEqual([
      why,
      "work:",
      `- 1: t1 · due 2026-11-20 · ${url}/1`,
      `- 2: t2 · ${url}/2`,
      "- 3: t3",
    ]);
    const [line, board = ""] = said("todo_board_json");
    expect(line).toBe(why);
    expect(JSON.parse(board)[0]).toMatchObject({
      open: [{ id: "1" }, { id: "2" }, { id: "3" }],
      finished: [],
      superseded: [],
    });
  },
);
