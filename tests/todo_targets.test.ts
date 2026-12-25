// Which target a todo is in or goes to (src/todo.ts), as bercail todo asks it.
// basecamp is a stand-in that knows no todo: its account says which target was asked.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, LIBS, read, todo, url, writeJson } from "./todo.ts";

const basecamp = (account: unknown) => ({ backend: "basecamp", account, project: "2", todolist: "3" });

function setup(ctx: TestContext) {
  const fixture = todo(ctx);
  const { log, run } = fixture;
  // The account of each basecamp call ARGS makes, and what bercail printed.
  function asked(...args: string[]) {
    writeFileSync(log, "");
    const { output } = run([...cli, ...args]);
    return { accounts: Array.from(read(log).matchAll(/^basecamp .*--account (\S+)/gm), ([, a]) => a), output };
  }
  return { ...fixture, asked };
}

it("show asks the target bercail added the todo to, by its id or URL, else the default, and --target over both", (ctx) => {
  const { targets, ledger, asked } = setup(ctx);
  writeJson(targets, { default: "home", targets: { home: basecamp("1"), work: basecamp("9") } });
  const added = (id: string | number, more: object) =>
    JSON.stringify({ backend: "basecamp", id, url: `${url}/${id}`, ...more });
  const lines = [
    added("41", { target: "work" }),
    added("41", { target: "work" }),
    JSON.stringify({ target: "work", backend: "basecamp", id: "41", done: true }),
    "not json",
    '["41"]',
    added("42", {}),
    added("43", { target: "work", superseded: true }),
    added(44, { target: "work" }),
    // As jq takes them, 0 and "" are true.
    added("46", { target: "work", done: 0 }),
    added("47", { target: "work", superseded: "" }),
  ];
  writeFileSync(ledger, `${lines.join("\n")}\n`);
  for (const id of ["41", `${url}/41`, `${url}/41/?tab=open#top`]) expect(asked("show", id).accounts).toEqual(["9"]);
  for (const id of ["42", "43", "44", "45", "46", "47"]) expect(asked("show", id).accounts).toEqual(["1"]);
  expect(asked("show", "41", "--target", "home").accounts).toEqual(["1"]);

  // The same id in two targets: neither is picked.
  writeFileSync(ledger, `${added("41", { target: "work" })}\n${added("41", { url: "u" })}\n`);
  expect(asked("show", "41")).toEqual({
    accounts: [],
    output: `bercail todo: bercail added several todos with id 41 (config: u, work: ${url}/41): pass --target to act on the one that target holds now\n`,
  });
});

it("config.toml's [todo] is the target \"config\", its numbers as text and a key's last line, and todo.json's default stays", (ctx) => {
  const { config, targets, ok, asked } = setup(ctx);
  writeFileSync(
    config,
    '[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = "7"\naccount = 5\nproject = 2\ntodolist = 3\n',
  );
  expect(JSON.parse(ok("target", "show", "config", "--json"))).toEqual({
    name: "config",
    account: "5",
    project: "2",
    todolist: "3",
    backend: "basecamp",
    from: "config.toml",
    default: true,
    routes: [],
  });
  expect(ok("target", "list")).toBe("- config (default): basecamp, [todo.basecamp] in config.toml");
  expect(asked("add", "x").accounts).toEqual(["5"]);
  // A number past 2^53, as written.
  writeFileSync(
    targets,
    `{"default":"home","targets":{"home":${JSON.stringify(basecamp(0)).replace(":0", ":12345678901234567891")}}}`,
  );
  expect(asked("add", "x").accounts).toEqual(["12345678901234567891"]);
  expect(asked("add", "x", "--target", "config").accounts).toEqual(["5"]);
});

it("a todo.json bercail did not write stops every reader with one line, and reaches no list", (ctx) => {
  const { targets, asked, fail } = setup(ctx);
  const broken = `bercail todo: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`;
  const texts = [
    "",
    "[]",
    '{"targets":{}}\n{"targets":{}}',
    '{"targets":"abc"}',
    '{"targets":[]}',
    '{"targets":{"home":false}}',
    '{"routes":"x"}',
  ];
  for (const text of texts) {
    writeFileSync(targets, text);
    expect(asked("show", "41"), text).toEqual({ accounts: [], output: `${broken}\n` });
  }
  for (const args of [["list"], ["add", "x"], ["target", "list"], ["target", "show", "home"]])
    expect(fail(...args)).toBe(broken);
});

it("without a jq that runs, Bash's doctor and commands say so, not that there is no target", (ctx) => {
  const { dir, targets, checked } = setup(ctx);
  writeJson(targets, { default: "home", targets: { home: basecamp("1") } });
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const tool of ["/bin/sh", "/usr/bin/dirname", "/usr/bin/sed", join(dir, "bin/node")])
    symlinkSync(tool, join(tools, basename(tool)));
  const said = (call: string, status: number) =>
    checked(["bash", "-c", `${LIBS}; PATH="$1"; ${call}`, "no-jq", tools], status);
  expect(said("doctor_todo", 0)).toBe("  broken  todos: jq: command not found");
  expect(said("todo_done 41 --target home", 1)).toBe("bercail todo: jq: command not found");
  // list and show need none, only the CLI.
  for (const call of ["list", "show 41"])
    expect(said(`cmd_todo ${call}`, 1)).toMatch(
      /^bercail todo: basecamp todos (list|show) failed: cannot run basecamp$/,
    );
  writeFileSync(join(tools, "jq"), "#!/bin/sh\necho 'jq: boom' >&2\nexit 127\n", { mode: 0o755 });
  expect(said("doctor_todo", 0)).toBe("  broken  todos: jq: boom");
  expect(said("todo_done 41 --target home", 1)).toBe("jq: boom");
});

it("the board and Bash's doctor read the targets, or say why they cannot, when Node warns on stderr", (ctx) => {
  const { targets, checked, board, env } = setup(ctx);
  Object.assign(env, { NO_COLOR: "1", FORCE_COLOR: "1" });
  const doctor = () => checked(["bash", "-c", `${LIBS}; doctor_todo`]);
  writeJson(targets, { targets: { home: { backend: "trello" } } });
  const trello = 'todo target "home" names backend "trello", which bercail does not have (it has: basecamp fizzy)';
  expect(board().todos).toEqual([`- todos in home: ${trello}`]);
  expect(doctor()).toBe(`  unknown  todos home: ${trello}`);
  writeJson(targets, { targets: { home: { backend: "tre\nllo" } } });
  expect(board().todos).toEqual([`- todos in home: ${trello.replace("trello", "tre llo")}`]);
  writeFileSync(targets, "[]");
  const broken = `${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`;
  expect(board().todos).toEqual([`- todos: ${broken}`]);
  expect(doctor()).toBe(`  broken  todos: ${broken}`);
});
