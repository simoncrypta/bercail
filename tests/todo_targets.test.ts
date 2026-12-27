// Which target a todo is in or goes to (src/todo.ts), as bercail todo asks it.
// fizzy is a stand-in that knows no card: its account says which target was asked.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, LIBS, read, todo, writeJson } from "./todo.ts";

const fizzy = (account: unknown) => ({ backend: "fizzy", account, board: "3" });

function setup(ctx: TestContext) {
  const fixture = todo(ctx);
  const { log, run } = fixture;
  // The account of each fizzy call ARGS makes, and what bercail printed.
  function asked(...args: string[]) {
    writeFileSync(log, "");
    const { output } = run([...cli, ...args]);
    return { accounts: Array.from(read(log).matchAll(/^fizzy .*--profile (\S+)/gm), ([, a]) => a), output };
  }
  return { ...fixture, asked };
}

it("show asks the target bercail added the todo to, by its id or URL, else the default, and --target over both", (ctx) => {
  const { targets, ledger, asked } = setup(ctx);
  writeJson(targets, { default: "home", targets: { home: fizzy("1"), work: fizzy("9") } });
  const url = "https://app.fizzy.do/9/cards";
  const added = (id: string | number, more: object) =>
    JSON.stringify({ backend: "fizzy", id, url: `${url}/${id}`, ...more });
  const lines = [
    added("41", { target: "work" }),
    added("41", { target: "work" }),
    JSON.stringify({ target: "work", backend: "fizzy", id: "41", done: true }),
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
  for (const id of ["41", `${url}/41`, `${url}/41/`, `${url}/41?tab=open#top`])
    expect(asked("show", id).accounts).toEqual(["9"]);
  for (const id of ["42", "43", "44", "45", "46", "47"]) expect(asked("show", id).accounts).toEqual(["1"]);
  expect(asked("show", "41", "--target", "home").accounts).toEqual(["1"]);

  // The same id in two targets: neither is picked.
  writeFileSync(ledger, `${added("41", { target: "work" })}\n${added("41", { url: "u" })}\n`);
  for (const id of ["41", `${url}/41/?tab=open#top`])
    expect(asked("show", id)).toEqual({
      accounts: [],
      output: `bercail todo: bercail added several todos with id 41 (config: u, work: ${url}/41): pass --target to act on the one that target holds now\n`,
    });
});

it("config.toml's [todo] is the target \"config\", its numbers as text and a key's last line, and todo.json's default stays", (ctx) => {
  const { config, targets, ok, asked } = setup(ctx);
  writeFileSync(config, '[todo]\nbackend = "fizzy"\n[todo.fizzy]\naccount = "7"\naccount = 5\nboard = 3\n');
  expect(JSON.parse(ok("target", "show", "config", "--json"))).toEqual({
    name: "config",
    account: "5",
    board: "3",
    backend: "fizzy",
    from: "config.toml",
    default: true,
    routes: [],
  });
  expect(ok("target", "list")).toBe("- config (default): fizzy, [todo.fizzy] in config.toml");
  expect(asked("add", "x").accounts).toEqual(["5"]);
  // A number past 2^53, as written.
  writeFileSync(
    targets,
    `{"default":"home","targets":{"home":${JSON.stringify(fizzy(0)).replace(":0", ":12345678901234567891")}}}`,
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

it("a newline-only write target never falls back to the default board", (ctx) => {
  const { bercailBoard, usage, nothingAdded } = todo(ctx);
  bercailBoard();
  usage("done", "41", "--target", "\n");
  usage("supersede", "41", "--target=\n", "--reason", "changed");
  nothingAdded();
});

it("without a jq that runs, the commands say so, not that there is no target", (ctx) => {
  const { dir, targets, checked, entries } = setup(ctx);
  writeJson(targets, { default: "home", targets: { home: fizzy("1") } });
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const tool of ["/bin/sh", "/usr/bin/dirname", "/usr/bin/sed", "/usr/bin/tr", join(dir, "bin/node")])
    symlinkSync(tool, join(tools, basename(tool)));
  const said = (call: string, status: number) =>
    checked(["bash", "-c", `${LIBS}; PATH="$1"; ${call}`, "no-jq", tools], status);
  expect(said("cmd_todo add title --target home", 1)).toBe("bercail todo: jq: command not found");
  // The compiled commands need only the CLI.
  for (const call of ["list", "show 41", "done 41 --target home", "supersede 41 --reason changed"])
    expect(said(`cmd_todo ${call}`, 1)).toMatch(/^bercail todo: fizzy card (list|show) failed: cannot run fizzy$/);
  writeFileSync(join(tools, "jq"), "#!/bin/sh\necho 'jq: boom' >&2\nexit 127\n", { mode: 0o755 });
  expect(said("cmd_todo add title --target home", 1)).toBe("jq: boom");
  writeFileSync(
    join(tools, "fizzy"),
    `#!/bin/sh
    case "$2" in
      show) echo '{"ok":true,"data":{"number":41,"title":"Plug in","board":{"id":"3"}}}' ;;
      close) echo '{"ok":true,"data":{}}' ;;
    esac`,
    { mode: 0o755 },
  );
  expect(said("cmd_todo done 41 --target $'home\\n'", 0)).toBe("done in home: Plug in");
  expect(entries()).toMatchObject([{ target: "home", id: "41", done: true }]);
});

it("the board reads the targets, or says why it cannot, when Node warns on stderr", (ctx) => {
  const { targets, board, env } = setup(ctx);
  Object.assign(env, { NO_COLOR: "1", FORCE_COLOR: "1" });
  writeJson(targets, { targets: { home: { backend: "trello" } } });
  const trello = 'todo target "home" names backend "trello", which bercail does not have (it has: fizzy)';
  expect(board().todos).toEqual([`- todos in home: ${trello}`]);
  writeJson(targets, { targets: { home: { backend: "tre\nllo" } } });
  expect(board().todos).toEqual([`- todos in home: ${trello.replace("trello", "tre llo")}`]);
  writeFileSync(targets, "[]");
  const broken = `${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`;
  expect(board().todos).toEqual([`- todos: ${broken}`]);
});
