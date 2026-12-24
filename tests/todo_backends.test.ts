// What bercail todo reads from a list (src/todoBackends.ts), from scripted answers
// of a stand-in basecamp, which is all that name runs here.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, type TestContext } from "vite-plus/test";
import { signalGroup } from "../src/platform/signals.ts";
import { cli, LIBS, read, todo, url } from "./todo.ts";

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
  // What the next reads print, and how they exit.
  function answers(out: unknown, { err = "", status = 0 } = {}) {
    writeFileSync(join(dir, "out"), typeof out === "string" ? out : JSON.stringify(out));
    writeFileSync(join(dir, "err"), err);
    stub("basecamp", `cat "${dir}/out"; cat "${dir}/err" >&2; exit ${status}`);
  }
  const onList = (todolist: string) =>
    writeFileSync(
      config,
      `[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = "1"\nproject = "2"\ntodolist = "${todolist}"\n`,
    );
  onList("3");
  const list = () => JSON.parse(ok("list", "--json"));
  const said = (...args: string[]) => run([...cli, ...args]).output;
  return { ...fixture, answers, onList, list, said };
}

it("a Basecamp todo keeps its id as written and its title or content, its HTML notes become text, and a completed one is not listed", (ctx) => {
  const { answers, list, ok } = setup(ctx);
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
});

it("a read that fails says why in one line: the answer's error, else the CLI's stderr, else its status", (ctx) => {
  const { answers, onList, said, env } = setup(ctx);
  const failures: [unknown, { err?: string; status?: number }, string][] = [
    [{ ok: false, error: { message: "Not\nlogged in\n" } }, { err: "x", status: 1 }, "Not logged in"],
    [{ ok: false, error: "No list", data: [] }, {}, "No list"],
    [{ error: null, summary: "Try later" }, { err: "boom", status: 1 }, "Try later"],
    [{ error: { code: 1 } }, { err: "one\ntwo\n\n", status: 1 }, "one two"],
    ["not json", { status: 3 }, "exit 3"],
    [{ ok: true }, {}, "exit 0"],
    [{ ok: true, data: [] }, { status: 1 }, "exit 1"],
    [{ error: "x".repeat(400) }, { status: 1 }, "x".repeat(300)],
  ];
  for (const [out, how, why] of failures) {
    answers(out, how);
    expect(said("list")).toBe(`bercail todo: basecamp todos list failed: ${why}\n`);
  }
  // What is no todo is no empty list either.
  answers({ data: [1] });
  expect(said("list")).toBe("bercail todo: basecamp todos list did not return a list: [1]\n");
  answers({ data: null });
  expect(said("show", "5")).toBe("bercail todo: basecamp todos show did not return a todo: null\n");
  onList("3x");
  expect(said("list")).toMatch(
    /^bercail todo: set account, project and todolist for todo target config \(\[todo\.basecamp\] in .*config\.toml\): the numbers in/,
  );
  onList("3");
  env.TMPDIR = "/nonexistent";
  expect(said("list")).toMatch(/^bercail todo: cannot make a temporary file: ENOENT/);
  delete env.TMPDIR;
  env.BASECAMP_BIN = "no-basecamp";
  expect(said("list")).toBe("bercail todo: basecamp todos list failed: cannot run no-basecamp\n");
});

it("a list that does not answer in time is named, the others still listed, on the board too, and its CLI is stopped", async (ctx) => {
  const { twoTargets, stub, checked, dir, config } = setup(ctx);
  rmSync(config);
  twoTargets();
  // It ignores TERM, and so does the child that holds its stdout.
  stub(
    "basecamp",
    `case "$*" in *"--account 1234567 "*) ;; *) exec bash "$ROOT/tests/fixtures/basecamp.sh" "$@" ;; esac
trap '' TERM; sleep 60 & echo "$! $$" >"${dir}/pids"; sleep 60`,
  );
  const late = "basecamp did not answer within 1s";
  const within = (call: string, status = 0) =>
    checked(["bash", "-c", `${LIBS}; TODO_TIMEOUT=1 TODO_BOARD_TIMEOUT=1; ${call}`], status);
  expect(within("todo_list", 1)).toBe(`home:\n- no open todos\nbercail todo: ${late}`);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  expect(within("todo_show 900 --target lesentiel", 1)).toBe(`bercail todo: ${late}`);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  expect(JSON.parse(within("todo_board_json"))).toEqual([
    { target: "home", backend: "basecamp", open: [], finished: [], superseded: [] },
    { target: "lesentiel", error: late },
  ]);
  await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
});

it("an answer counts once the CLI exits, whatever helper it leaves behind, and a helper in its group is stopped", async (ctx) => {
  const { dir, stub, checked } = setup(ctx);
  const listed = () =>
    expect(checked(["bash", "-c", `${LIBS}; TODO_TIMEOUT=5; todo_list`])).toBe("config:\n- no open todos");
  for (const holds of [">/dev/null", "2>/dev/null"]) {
    stub("basecamp", `sleep 60 ${holds} & echo $! >"${dir}/pids"; echo '{"data":[]}'`);
    listed();
    await expect.poll(() => running(join(dir, "pids"))).toEqual([]);
  }
  // One that left the group outlives the read, and does not hold it up.
  stub(
    "basecamp",
    `rm "${dir}/pids"; setsid sh -c 'echo $$ >"${dir}/pids"; exec sleep 60' >/dev/null &
until [ -s "${dir}/pids" ]; do sleep 0.01; done; echo '{"data":[]}'`,
  );
  listed();
  const outside = running(join(dir, "pids"));
  for (const pid of outside) process.kill(Number(pid), "SIGKILL");
  expect(outside).toHaveLength(1);
});

it("a read told to stop kills a CLI that ignores TERM at once, before whoever stopped it kills bercail", async (ctx) => {
  const { dir, stub, start } = setup(ctx);
  stub("basecamp", `trap '' TERM; sleep 60 & echo "$! $$" >"${dir}/pids"; sleep 60`);
  const pids = join(dir, "pids");
  const { pid } = start(["bash", "-c", `${LIBS}; todo_show 5`]);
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

it("the board gives a list's own error when Node warns on stderr, and any other as it is", (ctx) => {
  const { answers, stub, checked, config } = setup(ctx);
  answers({ error: "Access denied" }, { status: 1 });
  const warned = ["env", "NO_COLOR=1", "FORCE_COLOR=1", "bash", "-c", `${LIBS}; todo_board_json`];
  expect(JSON.parse(checked(warned))).toEqual([
    { target: "config", error: "basecamp todos list failed: Access denied" },
  ]);
  // jq's own words, for an answer Fizzy's reads in Bash cannot take.
  stub("fizzy", `echo '{"data":[1]}'`);
  writeFileSync(config, '[todo]\nbackend = "fizzy"\n[todo.fizzy]\naccount = "a"\nboard = "b"\n');
  const board = () => JSON.parse(checked(["bash", "-c", `${LIBS}; todo_board_json`]));
  expect(board()).toEqual([{ target: "config", error: expect.stringMatching(/^jq: error .*Cannot index number/) }]);
  // An error its cut at 300 bytes leaves with half a character.
  stub("fizzy", `echo '{"error":"x${"é".repeat(200)}"}'; exit 1`);
  expect(board()).toEqual([{ target: "config", error: expect.stringMatching(/^fizzy card list failed: xé{100}/) }]);
});
