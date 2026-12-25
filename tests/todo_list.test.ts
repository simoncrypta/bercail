// What todo list and show say of a list and the ledger (src/todoList.ts), from a
// stand-in fizzy that has the same three cards whatever it is asked.
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, fizzyCard, LIBS, todo, writeJson } from "./todo.ts";

type Line = Record<string, unknown>;

function setup(ctx: TestContext) {
  const fixture = todo(ctx);
  const { dir, targets, ledger, stub } = fixture;
  const at = (id: number, more = {}) => ({ number: id, title: `t${id}`, url: `${fizzyCard}/${id}`, ...more });
  writeJson(join(dir, "list"), { data: [at(1, { description: "Due 2026-11-20" }), at(2), at(3, { url: null })] });
  const first = at(1, { description: "Due 2026-11-20\n\nfirst\nlast", board: { id: "b1" } });
  const shows = (more: object) => writeJson(join(dir, "todo"), { data: { ...first, ...more } });
  shows({});
  stub("fizzy", `echo "fizzy $*" >>"$LOG"; case "$2" in list) cat "${dir}/list" ;; *) cat "${dir}/todo" ;; esac`);
  const board1 = { backend: "fizzy", account: "1", board: "b1" };
  writeJson(targets, { default: "work", targets: { work: board1 } });
  // A line of the ledger for each, of the target work unless it says otherwise.
  const wrote = (...lines: Line[]) =>
    writeFileSync(
      ledger,
      lines.map((line) => `${JSON.stringify({ target: "work", backend: "fizzy", ...line })}\n`).join(""),
    );
  return { ...fixture, wrote, shows, board1 };
}

it("list links a todo to the issue and repo of its first open line in the ledger, of its own target and backend, and not once closed", (ctx) => {
  const { wrote, ok, ledger } = setup(ctx);
  const bare = [`work:`, `- 1: t1 · due 2026-11-20 · ${fizzyCard}/1`, `- 2: t2 · ${fizzyCard}/2`, `- 3: t3`].join("\n");
  expect(ok("list")).toBe(bare);
  wrote(
    { id: "2", issue: "app-2", repo: "/x" },
    { id: "2", issue: "app-9", repo: "/y" },
    { id: "3", issue: "app-3" },
    { id: "3", done: true },
    { id: "1", issue: "app-1", target: "home" },
    { id: "1", issue: "app-1", backend: "basecamp" },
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

it("show says open, done or superseded: the ledger's last close of the todo tells a supersede from the person's done", (ctx) => {
  const { wrote, shows, ok, run } = setup(ctx);
  const added = { id: "1", url: `${fizzyCard}/1`, issue: "app-1" };
  const status = () => ok("show", "1", "--target", "work").split("\n")[1];
  wrote({ id: "0", issue: "app-0" }, added);
  expect(ok("show", "1")).toBe(`t1\nopen in work · due 2026-11-20 · for app-1\n${fizzyCard}/1\n\nfirst\nlast`);
  shows({ closed: true });
  expect(status()).toBe("done in work · due 2026-11-20 · for app-1");
  wrote(added, { id: "1", superseded: true, by: "2", reason: "the plan changed" });
  expect(ok("show", "1").split("\n").slice(1, 4)).toEqual([
    "superseded by 2 in work · due 2026-11-20",
    `${fizzyCard}/1`,
    "why: the plan changed",
  ]);
  wrote(added, { id: "1", superseded: true }, { id: "1", done: true });
  expect(status()).toBe("done in work · due 2026-11-20");
  wrote(added, { id: "1", superseded: true, target: "home" }, { id: "1", superseded: true, backend: "basecamp" });
  expect(status()).toBe("done in work · due 2026-11-20 · for app-1");
  shows({ url: null, description: "" });
  wrote({ id: "1", done: true }, { id: "1", superseded: true, by: null });
  expect(run([...cli, "show", "1"]).output).toBe("t1\nsuperseded in work\n");
});

it("the board calls done what bercail added and no longer finds, by id, and superseded what it superseded this week", (ctx) => {
  const { wrote, board } = setup(ctx);
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  wrote(
    ...["7", "5", "1"].map((id) => ({ id, title: `l${id}`, issue: `app-${id}` })),
    { id: 6, title: "a number is no id" },
    ...["8", "7", "40"].map((id) => ({ id, title: `l${id}`, issue: `app-${id}` })),
    { id: "8", at: at(1), done: true },
    { id: "7", at: at(6), title: "l7", superseded: true, by: "5" },
    { id: "9", at: at(8), title: "l9", superseded: true },
    { id: "2", at: at(1), title: "l2", superseded: true },
  );
  expect(board().todos).toEqual([
    `- todo for app-1: t1 · due 2026-11-20 · open in work · ${fizzyCard}/1`,
    `- todo: t2 · open in work · ${fizzyCard}/2`,
    "- todo: t3 · open in work",
    "- todo for app-40: l40 · done in work; continue app-40, then bercail todo done 40",
    "- todo for app-5: l5 · done in work; continue app-5, then bercail todo done 5",
    "- todo for app-7: l7 · superseded in work by 5, not done; nothing to do",
  ]);
});

it("list and show take the words they always took, the last target named, and any other is a usage error that reads nothing", (ctx) => {
  const { ok, usage, calls, log } = setup(ctx);
  const last = [
    ["--target=nope", "--target", "work"],
    ["--target", "nope", "--target=work"],
  ];
  for (const words of [["--target"], ["--target="], ["--target", ""], ...last])
    expect(ok("list", ...words)).toMatch(/^work:\n/);
  for (const words of [["1", "--target", "work"], ["", "1"], ...last.map((each) => [...each, "1"])])
    expect(ok("show", ...words)).toMatch(/^t1\n/);
  writeFileSync(log, "");
  for (const words of [["work"], ["--jso"], [""], ["--json", "-x"]])
    expect(usage("list", ...words)).toBe("bercail todo: usage: bercail todo list [--target NAME] [--json]");
  for (const words of [
    [],
    ["1", "2"],
    ["1", "--target"],
    ["1", "--target="],
    ["1", "--target", ""],
    ["1", "--json"],
    ["-1"],
  ])
    expect(usage("show", ...words)).toBe("bercail todo: usage: bercail todo show ID [--target NAME]");
  expect(calls()).toEqual([""]);
});

it("a target that cannot be read is named and the rest still listed, in name order, with status 1", (ctx) => {
  const { targets, board1, fail, checked } = setup(ctx);
  writeJson(targets, { targets: { work: board1, b: { backend: "trello" }, a: null, "10": board1 } });
  const listed = [`- 1: t1 · due 2026-11-20 · ${fizzyCard}/1`, `- 2: t2 · ${fizzyCard}/2`, `- 3: t3`];
  const has = checked(["bash", "-c", `${LIBS}; _todo_backends`]);
  const errors = [
    'bercail todo: no todo target "a"; the targets are: 10, a, b, work (bercail todo target list)',
    `bercail todo: todo target "b" names backend "trello", which bercail does not have (it has: ${has})`,
  ];
  expect(fail("list").split("\n")).toEqual(["10:", ...listed, ...errors, "work:", ...listed]);
  expect(fail("show", "1", "--target", "b")).toBe(errors[1]);
  expect(fail("list", "--json", "--target", "a")).toBe(`${errors[0]}\n[]`);
  expect(fail("list", "--target", "__proto__")).toMatch(/^bercail todo: no todo target "__proto__"; /);
  rmSync(targets);
  expect(fail("list")).toMatch(/^bercail todo: no todo target yet: /);
  expect(fail("list", "--target", "a")).toMatch(/^bercail todo: no todo target "a"; the targets are: none /);
});

it.skipIf(process.getuid?.() === 0)(
  "a ledger that cannot be read is named: list and the board lose the links, and show, done and supersede stop before they write",
  (ctx) => {
    const { checked, ledger, wrote, fail, calls, board } = setup(ctx);
    wrote({ id: "2", issue: "app-2" }, { id: "9", issue: "app-9" });
    chmodSync(ledger, 0);
    const why = `bercail todo: could not read ${ledger}`;
    const said = (call: string) => checked(["bash", "-c", `${LIBS}; ${call}`]).split("\n");
    expect(said("cmd_todo list")).toEqual([
      why,
      "work:",
      `- 1: t1 · due 2026-11-20 · ${fizzyCard}/1`,
      `- 2: t2 · ${fizzyCard}/2`,
      "- 3: t3",
    ]);
    expect(board()).toEqual({
      first: `${why}\n`,
      todos: [
        `- todo: t1 · due 2026-11-20 · open in work · ${fizzyCard}/1`,
        `- todo: t2 · open in work · ${fizzyCard}/2`,
        "- todo: t3 · open in work",
      ],
    });
    for (const words of [["show"], ["done"], ["supersede", "--reason", "r"]])
      expect(fail(...words, "1", "--target", "work")).toBe(why);
    expect(calls().filter((call) => / (close|create) /.test(call))).toEqual([]);
  },
);
