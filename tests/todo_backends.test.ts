// What bercail todo reads from a list (src/todoBackends.ts), from scripted answers
// of a stand-in basecamp or fizzy, which is all either name runs here.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, type TestContext } from "vite-plus/test";
import { signalGroup } from "../src/platform/signals.ts";
import { cli, fizzyCard, LIBS, read, todo, url, writeJson } from "./todo.ts";

// The pids in FILE that are still there.
const running = (file: string) =>
  read(file)
    .trim()
    .split(" ")
    .filter((pid) => {
      try {
        return process.kill(Number(pid), 0);
      } catch {
        return false;
      }
    });

function setup(ctx: TestContext) {
  const fixture = todo(ctx);
  const { dir, config, stub, ok, run } = fixture;
  // What the next reads of the CLI NAME print, and how they exit.
  function answers(out: unknown, { err = "", status = 0, name = "fizzy" } = {}) {
    writeFileSync(join(dir, "out"), typeof out === "string" ? out : JSON.stringify(out));
    writeFileSync(join(dir, "err"), err);
    stub(name, `cat "${dir}/out"; cat "${dir}/err" >&2; exit ${status}`);
  }
  const onList = (todolist: string) =>
    writeFileSync(
      config,
      `[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = "1"\nproject = "2"\ntodolist = "${todolist}"\n`,
    );
  const onBoard = (board: string) =>
    writeFileSync(config, `[todo]\nbackend = "fizzy"\n[todo.fizzy]\naccount = "6102600"\nboard = "${board}"\n`);
  onBoard("b1");
  // What fizzy prints: OUT, but LATER for the cards in Not Now.
  function cards(out: unknown, later: unknown = { data: [] }, status = 0) {
    writeFileSync(join(dir, "cards"), JSON.stringify(out));
    writeFileSync(join(dir, "later"), JSON.stringify(later));
    stub("fizzy", `case "$*" in *not_now*) cat "${dir}/later" ;; *) cat "${dir}/cards" ;; esac; exit ${status}`);
  }
  const list = () => JSON.parse(ok("list", "--json"));
  const said = (...args: string[]) => run([...cli, ...args]).output;
  return { ...fixture, answers, onList, onBoard, cards, list, said };
}

it("a Basecamp todo keeps its id as written and its title or content, its HTML notes become text, a completed one is not listed, and a read that fails says why", (ctx) => {
  const { answers: answersOf, onList, list, ok, said } = setup(ctx);
  const answers = (out: unknown, status = 0) => answersOf(out, { status, name: "basecamp" });
  onList("3");
  const description =
    "<div>a &lt;b&gt; &amp;lt; &quot;q&quot; &#39;s&#39;&nbsp;x<br>two<br />three</div><p>p</p><ul><li>one</li></ul>\n\n";
  const todos = [
    { id: 1, title: "Log in", description, due_on: "2026-11-20", app_url: `${url}/1` },
    { id: 2, title: "Did it", completed: true },
    { id: 0, content: "Only content", description: null, completed: false },
  ];
  // An id past 2^53, which a double cannot hold.
  answers(JSON.stringify({ ok: true, data: todos }).replace('"id":0', '"id":12345678901234567891'));
  const none = { target: "config", notes: "", due: null, done: false, url: null };
  expect(list()).toEqual([
    {
      ...none,
      id: "1",
      title: "Log in",
      notes: `a <b> &lt; "q" 's' x\ntwo\nthree\np\none`,
      due: "2026-11-20",
      url: `${url}/1`,
    },
    { ...none, id: "12345678901234567891", title: "Only content" },
  ]);
  answers({ data: todos[0] });
  expect(ok("show", "1").split("\n").slice(0, 3)).toEqual(["Log in", "open in config · due 2026-11-20", `${url}/1`]);

  answers({ error: null, summary: "Try later" }, 1);
  expect(said("list")).toBe("bercail todo: basecamp todos list failed: Try later\n");
  // What is no todo is no empty list either.
  answers({ data: [1] });
  expect(said("list")).toBe("bercail todo: basecamp todos list did not return a list: [1]\n");
  answers({ data: null });
  expect(said("show", "5")).toBe("bercail todo: basecamp todos show did not return a todo: null\n");
  onList("3x");
  expect(said("list")).toMatch(
    /^bercail todo: set account, project and todolist for todo target config \(\[todo\.basecamp\] in .*config\.toml\): the numbers in/,
  );
});

it("a Fizzy board lists its open and Not Now cards once each by number, a first line that is only Due and a date as the due date", (ctx) => {
  const { answers, cards, list, ok } = setup(ctx);
  const card = (number: number, description: string | null = null, more = {}) => ({
    number,
    title: `c${number}`,
    description,
    url: `${fizzyCard}/${number}`,
    ...more,
  });
  // U+0085 is a space to jq, and U+FEFF is not.
  const first = [card(10, "Due 2026-11-20\n\n \u0085Log in\ufeff \u0085\n"), card(9, "Due 2026-11-20 or so"), card(40)];
  cards(
    { data: first },
    { data: [card(9, "again"), card(100, "Due 2026-11-21"), card(8, null, { closed: true, description: 5 })] },
  );
  const row = (number: number, notes: string, due: string | null) => ({
    target: "config",
    id: String(number),
    title: `c${number}`,
    notes,
    due,
    done: false,
    url: `${fizzyCard}/${number}`,
  });
  expect(list()).toEqual([
    row(9, "Due 2026-11-20 or so", null),
    row(10, "Log in\ufeff", "2026-11-20"),
    row(40, "", null),
    row(100, "", "2026-11-21"),
  ]);
  cards({ data: card(40, null, { board: { id: "b1" } }) });
  for (const id of ["40/", `${fizzyCard}/40/`, `${fizzyCard}/40?from=copy#c`])
    expect(ok("show", id), id).toBe(`c40\nopen in config\n${fizzyCard}/40`);
  // A number past 2^53, which a double cannot hold.
  answers('{"data":[{"number":12345678901234567891}]}');
  expect(list()[0].id).toBe("12345678901234567891");
});

it("a Fizzy read that fails says why with the answer's hint, and what is no card is no empty board", (ctx) => {
  const { cards, onBoard, said, stub, checked } = setup(ctx);
  const failures: [unknown, string][] = [
    [{ ok: false, error: { message: "Not found" }, hint: "Run setup" }, "Not found. Run setup"],
    [{ error: "No board", hint: "" }, "No board"],
    [{ error: { code: 1 }, hint: "Only a hint" }, "Only a hint"],
    [{ message: "Fizzy has none" }, "exit 1"],
  ];
  for (const [out, why] of failures) {
    cards(out, {}, 1);
    expect(said("list")).toBe(`bercail todo: fizzy card list failed: ${why}\n`);
  }
  for (const [open, later] of [
    [[1], []],
    [[], {}],
    [[null], []],
  ]) {
    cards({ data: open }, { data: later });
    expect(said("list")).toBe("bercail todo: fizzy card list did not return a list\n");
  }
  cards({ data: { number: 40, description: 5, board: { id: "b1" } } });
  expect(said("show", "40")).toMatch(/^bercail todo: fizzy card show did not return a card: \{"number":40,/);
  expect(said("show", "forty")).toBe("bercail todo: forty is not a Fizzy card: pass its number or its URL\n");
  onBoard("b/1");
  expect(said("list")).toMatch(
    /^bercail todo: set account and board for todo target config \(\[todo\.fizzy\] in .*config\.toml\): the two ids in/,
  );
  // The two reads of a board share its time.
  onBoard("b1");
  stub("fizzy", `sleep 0.7; echo '{"data":[]}'`);
  expect(checked(["bash", "-c", `${LIBS}; TODO_TIMEOUT=1; cmd_todo list`], 1)).toBe(
    "bercail todo: fizzy did not answer within 1s",
  );
});

it("a read that fails says why in one line: the answer's error, else the CLI's stderr, else its status", (ctx) => {
  const { answers, said, env } = setup(ctx);
  const failures: [unknown, { err?: string; status?: number }, string][] = [
    [{ ok: false, error: { message: "Not\nlogged in\n" } }, { err: "x", status: 1 }, "Not logged in"],
    [{ ok: false, error: "No list", data: [] }, {}, "No list"],
    [{ error: { code: 1 } }, { err: "one\ntwo\n\n", status: 1 }, "one two"],
    ["not json", { status: 3 }, "exit 3"],
    [{ ok: true }, {}, "exit 0"],
    [{ ok: true, data: [] }, { status: 1 }, "exit 1"],
    [{ error: "x".repeat(400) }, { status: 1 }, "x".repeat(300)],
  ];
  for (const [out, how, why] of failures) {
    answers(out, how);
    expect(said("list")).toBe(`bercail todo: fizzy card list failed: ${why}\n`);
  }
  env.TMPDIR = "/nonexistent";
  expect(said("list")).toMatch(/^bercail todo: cannot make a temporary file: ENOENT/);
  delete env.TMPDIR;
  env.FIZZY_BIN = "no-fizzy";
  expect(said("list")).toBe("bercail todo: fizzy card list failed: cannot run no-fizzy\n");
});

it("a list that does not answer in time is named, the others still listed, on the board too, and its CLI is stopped", async (ctx) => {
  const { twoTargets, stub, checked, dir, config, board, ok } = setup(ctx);
  rmSync(config);
  twoTargets();
  ok("add", "Plug it in", "--target", "home");
  // It ignores TERM, and so does the child that holds its stdout.
  stub(
    "fizzy",
    `case "$*" in *03fboard2* | "card show"*) ;; *) exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@" ;; esac
trap '' TERM; sleep 60 & echo "$! $$" >"${dir}/pids"; sleep 60`,
  );
  const late = "fizzy did not answer within 1s";
  const within = (call: string, status = 0) => checked(["bash", "-c", `${LIBS}; TODO_TIMEOUT=1; ${call}`], status);
  expect(within("cmd_todo list", 1)).toBe(`home:\n- 40: Plug it in · ${fizzyCard}/40\nbercail todo: ${late}`);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  expect(within("cmd_todo show 41 --target lesentiel", 1)).toBe(`bercail todo: ${late}`);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  // The board gives it less than its own time, and still says the rest.
  expect(board("5").todos).toEqual([
    `- todo: Plug it in · open in home · ${fizzyCard}/40`,
    expect.stringMatching(/^- todos in lesentiel: fizzy did not answer within [12]s$/),
  ]);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
});

it("an answer counts once the CLI exits, whatever helper it leaves behind, and a helper in its group is stopped", async (ctx) => {
  const { dir, stub, checked } = setup(ctx);
  const card = `echo '{"data":{"number":5,"title":"Plug it in","board":{"id":"b1"}}}'`;
  const shown = () =>
    expect(checked(["bash", "-c", `${LIBS}; TODO_TIMEOUT=5; cmd_todo show 5`])).toBe("Plug it in\nopen in config");
  for (const holds of [">/dev/null", "2>/dev/null"]) {
    stub("fizzy", `sleep 60 ${holds} & echo $! >"${dir}/pids"; ${card}`);
    shown();
    await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  }
  // One that left the group outlives the read, and does not hold it up.
  stub(
    "fizzy",
    `rm "${dir}/pids"; setsid sh -c 'echo $$ >"${dir}/pids"; exec sleep 60' >/dev/null &
until [ -s "${dir}/pids" ]; do sleep 0.01; done; ${card}`,
  );
  shown();
  const outside = running(join(dir, "pids"));
  for (const pid of outside) process.kill(Number(pid), "SIGKILL");
  expect(outside).toHaveLength(1);
});

it("a read told to stop kills a CLI that ignores TERM at once, before whoever stopped it kills bercail", async (ctx) => {
  const { dir, stub, start } = setup(ctx);
  stub("fizzy", `trap '' TERM; sleep 60 & echo "$! $$" >"${dir}/pids"; sleep 60`);
  const pids = join(dir, "pids");
  const { pid } = start(["bash", "-c", `${LIBS}; cmd_todo show 5`]);
  await expect.poll(() => existsSync(pids) && running(pids).length, { timeout: 20_000 }).toBe(2);
  // As the board stops a read, with less time to spare than the CLI gets at the deadline.
  signalGroup(pid!, "SIGTERM");
  await sleep(500);
  signalGroup(pid!, "SIGKILL");
  await sleep(100);
  const left = running(pids);
  for (const each of left) process.kill(Number(each), "SIGKILL");
  expect(left).toEqual([]);
});

it("the board gives a list's own error on one line, no NUL in it, and nothing of Node's warnings", (ctx) => {
  const { answers, stub, board, env } = setup(ctx);
  Object.assign(env, { NO_COLOR: "1", FORCE_COLOR: "1" });
  answers({ error: "Access denied" }, { status: 1 });
  expect(board().todos).toEqual(["- todos in config: fizzy card list failed: Access denied"]);
  stub("fizzy", `printf 'x\\0y\\nz  \\n' >&2; exit 1`);
  expect(board().todos).toEqual(["- todos in config: fizzy card list failed: xy z"]);
});

it("the board reads a dozen targets side by side, and says nothing of it", (ctx) => {
  const { stub, board, targets, config, dir } = setup(ctx);
  rmSync(config);
  const names = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, "0")}`);
  const target = { backend: "fizzy", account: "6102600", board: "b1" };
  writeJson(targets, { targets: Object.fromEntries(names.map((name) => [name, target])) });
  // Each answers once all twelve ask.
  stub(
    "fizzy",
    `echo x >>"${dir}/asked"; for i in $(seq 200); do [ "$(wc -l <"${dir}/asked")" -ge 12 ] && break; sleep 0.05; done
[ "$i" -lt 200 ] && echo '{"data":[{"number":1,"title":"one"}]}'`,
  );
  expect(board()).toEqual({ first: "", todos: names.map((name) => `- todo: one · open in ${name}`) });
});
