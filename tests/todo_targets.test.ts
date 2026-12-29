// Which target a todo is in or goes to (src/todo.ts), as bercail todo asks it.
// fizzy is a stand-in that knows no card: its account says which target was asked.
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, fizzyBoard, json, LIBS, read, todo, writeJson } from "./todo.ts";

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
  // The first call to account 5 got no reply. Naming config explicitly is still the same add.
  expect(asked("add", "x", "--target", "config").accounts).toEqual([]);
  expect(asked("add", "y", "--target", "config").accounts).toEqual(["5"]);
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

it("target and route take names literally, even newlines, without relying on jq", (ctx) => {
  const { stub, fail, targets, bercailBoard, ok, nothingAdded } = todo(ctx);
  bercailBoard();
  stub("jq", "exit 127");
  expect(fail("target", "add", "\n", fizzyBoard)).toContain("a target name is 1-32");
  expect(fail("target", "rm", "\n")).toContain('no todo target "\n"');
  expect(fail("route", "--default", "\n")).toContain('no todo target "\n"');
  expect(json(targets).default).toBe("bercail");
  nothingAdded();
  stub("fizzy", `echo '{"ok":true,"data":{"name":"Home"}}'`);
  expect(ok("target", "add", "home", fizzyBoard)).toBe(`added home: fizzy, board "Home" · ${fizzyBoard}`);
  expect(ok("route", "--default", "home")).toBe("default: home");
  expect(ok("target", "rm", "home")).toBe("removed home, and its routes");
  expect(json(targets)).toEqual({ targets: { bercail: { ...fizzy("6102600"), board: "03fboard1" } }, routes: {} });
});

it("route removes the same checkout Bash saved through a symlink followed by ..", (ctx) => {
  const { targets, ok, fail, checked } = todo(ctx);
  const dir = checked(["bash", "-c", "pwd -P"]);
  const repo = join(dir, "outer/repo");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(dir, "second/child"), { recursive: true });
  symlinkSync("../second/child", join(dir, "outer/link"));
  writeJson(targets, { targets: { home: fizzy("1") }, routes: { [repo]: "home" } });
  const path = "outer/link/../repo";
  expect(ok("route", "--rm", path)).toBe(`no route for ${repo}`);
  expect(json(targets).routes).toEqual({});
  expect(ok("route", path, "home")).toBe(`${repo} → home`);
  expect(json(targets).routes).toEqual({ [repo]: "home" });
  expect(fail("route", "outer/missing/../repo", "home")).toContain("no folder");

  const other = join(dir, "second/repo");
  mkdirSync(other);
  mkdirSync(join(dir, "second/middle"));
  const both = { targets: { home: fizzy("1") }, routes: { [repo]: "home", [other]: "home" } };
  writeJson(targets, both);
  const fromLink = ["bash", "-c", 'cd outer/link && exec "$@"', "cwd", ...cli];
  expect(checked([...fromLink, "route", "--rm", "../repo"])).toBe(`no route for ${repo}`);
  expect(json(targets).routes).toEqual({ [other]: "home" });
  writeJson(targets, both);
  expect(ok("route", "--rm", "outer/link/../middle/../repo")).toBe(`no route for ${other}`);
  expect(json(targets).routes).toEqual({ [repo]: "home" });
});

it("a malformed todo.json stops every writer, even removing a route", (ctx) => {
  const { targets, fail, nothingAdded } = todo(ctx);
  const broken = `bercail todo: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`;
  for (const args of [
    ["target", "add", "home", fizzyBoard],
    ["target", "rm", "home"],
    ["route", "--default", "home"],
    ["route", ".", "home"],
    ["route", "--rm", "gone"],
    ["route", "--rm", "--default"],
  ]) {
    const raw = '{"targets":[],"default":"home","routes":{"gone":"home"}}';
    writeFileSync(targets, raw);
    expect(fail(...args)).toBe(broken);
    expect(read(targets)).toBe(raw);
  }
  nothingAdded();
});

it("removing a default never rewrites invalid target or route records", (ctx) => {
  const { targets, fail } = todo(ctx);
  for (const raw of ['{"targets":false}', '{"targets":{"a":null}}', '{"routes":{"/app":[]}}', '{"default":{}}']) {
    writeFileSync(targets, raw);
    expect(fail("route", "--rm", "--default")).toContain("is not the JSON bercail todo writes");
    expect(read(targets)).toBe(raw);
  }
});

it("a target label with invalid UTF-8 stops writes without replacing any bytes", (ctx) => {
  const { targets, fail, nothingAdded } = todo(ctx);
  const raw = Buffer.from('{"default":"a","targets":{"a":{"backend":"fizzy","label":"\xff"}}}', "latin1");
  writeFileSync(targets, raw);
  expect(fail("route", "--rm", "--default")).toContain("is not the JSON bercail todo writes");
  expect(fail("target", "add", "home", fizzyBoard)).toContain("is not the JSON bercail todo writes");
  expect(readFileSync(targets)).toEqual(raw);
  nothingAdded();
});

it("target add rechecks the file after board show and preserves unrelated fields, not the config overlay", (ctx) => {
  const { targets, stub, legacy, ok, fail } = todo(ctx);
  legacy();
  const lookup = (text: string) => stub("fizzy", `echo '${text}' >"${targets}"; echo '{"ok":true,"data":{}}'`);
  lookup('{"other":12345678901234567891,"routes":{"/work":"home"}}');
  expect(JSON.parse(ok("target", "add", "home", fizzyBoard, "--json"))).toMatchObject({ routes: ["/work"] });
  expect(read(targets)).toContain("12345678901234567891");
  expect(Object.keys(json(targets))).toEqual(["other", "routes", "targets"]);
  expect(Object.keys(json(targets).targets)).toEqual(["home"]);
  expect(statSync(targets).mode & 0o777).toBe(0o600);
  lookup('{"routes":[]}');
  expect(fail("target", "add", "home", fizzyBoard)).toContain("is not the JSON bercail todo writes");
  expect(read(targets)).toBe('{"routes":[]}\n');
});

it.skipIf(process.getuid?.() === 0)("a failed route write leaves the old todo.json whole", (ctx) => {
  const { targets, fail, bercailBoard } = todo(ctx);
  bercailBoard();
  const raw = read(targets);
  chmodSync(dirname(targets), 0o500);
  try {
    expect(fail("route", "--rm", "--default")).toContain(`could not update ${targets}`);
    expect(read(targets)).toBe(raw);
  } finally {
    chmodSync(dirname(targets), 0o700);
  }
});

it("SIGTERM to the public target add PID stops the board lookup without saving", async (ctx) => {
  const { dir, targets, start, stub, bercailBoard } = todo(ctx);
  bercailBoard();
  const before = read(targets);
  stub(
    "fizzy",
    `echo $$ >"${dir}/ready"; until [ -f "${dir}/release" ]; do sleep 0.02; done; echo '{"ok":true,"data":{}}'`,
  );
  const child = start([...cli, "target", "add", "home", fizzyBoard]);
  const exited = once(child, "exit");
  const ready = join(dir, "ready");
  await expect.poll(() => existsSync(ready) && Number(read(ready)) > 0, { timeout: 20_000 }).toBe(true);
  child.kill("SIGTERM");
  try {
    expect(await exited).toEqual([null, "SIGTERM"]);
    expect(() => process.kill(Number(read(ready)), 0)).toThrow(/ESRCH/);
    expect(read(targets)).toBe(before);
  } finally {
    writeFileSync(join(dir, "release"), "");
  }
});

it("todo commands reach Fizzy without jq and add keeps every digit of the card number", (ctx) => {
  const { dir, targets, checked, entries } = setup(ctx);
  writeJson(targets, { default: "home", targets: { home: fizzy("1") } });
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const tool of ["/bin/sh", "/usr/bin/dirname", "/usr/bin/sed", "/usr/bin/tr", join(dir, "bin/node")])
    symlinkSync(tool, join(tools, basename(tool)));
  const said = (call: string, status: number) =>
    checked(["bash", "-c", `${LIBS}; PATH="$1"; ${call}`, "no-jq", tools], status);
  for (const call of [
    "add title --target home",
    "list",
    "show 41",
    "done 41 --target home",
    "supersede 41 --reason changed",
  ])
    expect(said(`cmd_todo ${call}`, 1)).toMatch(
      /^bercail todo: fizzy card (create|list|show) failed: cannot run fizzy$/,
    );
  writeFileSync(join(tools, "jq"), "#!/bin/sh\necho 'jq: boom' >&2\nexit 127\n", { mode: 0o755 });
  const number = "12345678901234567891";
  writeFileSync(
    join(tools, "fizzy"),
    `#!/bin/sh
    case "$2" in
      create) echo '{"ok":true,"data":{"number":${number},"title":"Plug in"}}' ;;
      show) echo '{"ok":true,"data":{"number":41,"title":"Plug in","board":{"id":"3"}}}' ;;
      close) echo '{"ok":true,"data":{}}' ;;
    esac`,
    { mode: 0o755 },
  );
  expect(said("cmd_todo done 41 --target $'home\\n'", 0)).toBe("done in home: Plug in");
  expect(said("cmd_todo add title --target $'\\n'", 1)).toContain('no todo target "\n"');
  expect(said("cmd_todo add title --target home", 0)).toBe("added to home: Plug in");
  expect(entries()).toMatchObject([
    { target: "home", id: "41", done: true },
    { target: "home", id: number, title: "Plug in", url: null },
  ]);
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
