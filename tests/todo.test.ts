import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { cli, fizzyBoard, fizzyCard, json, productBoard, read, todo, writeJson } from "./todo.ts";

it('an old [todo.fizzy] in config.toml is the default target "config": add, list, show and done reach its list', (ctx) => {
  const { fizzy, legacy, config, calls, ledger, entries, ok, fail } = todo(ctx);
  const { cards } = fizzy();
  legacy();
  const title = "--create the tailnet login";
  const notes = "Log in at the admin page";
  const due = "2026-11-20";
  const line = `${title} · due ${due} · ${fizzyCard}/40`;
  expect(ok("add", "--notes", notes, "--due", due, "--", title)).toBe(`added to config: ${line}`);
  expect(calls()).toContain(`fizzy card create --board 03fboard1 --title=${title} --description=Due ${due}`);

  // Old ledger rows without a target belong to config.
  const stick = { ...json(cards)[0], number: 41, title: "Plug in the Zigbee stick", description: "" };
  writeJson(cards, [...json(cards), { ...stick, url: `${fizzyCard}/41` }]);
  appendFileSync(
    ledger,
    '{"at":"2026-11-15T00:00:00Z","backend":"fizzy","id":"41","url":"u","title":"t","issue":"old-1","repo":"/x"}\n',
  );
  expect(ok("list")).toBe(`config:
- 40: ${line}
- 41: Plug in the Zigbee stick · old-1 · ${fizzyCard}/41`);
  expect(calls()).toContain("fizzy card list --board 03fboard1 --all --profile 6102600 --json");
  expect(JSON.parse(ok("list", "--json"))[0]).toEqual({
    target: "config",
    id: "40",
    title,
    notes,
    due,
    done: false,
    url: `${fizzyCard}/40`,
  });
  expect(ok("show", `${fizzyCard}/40`)).toBe(`${title}\nopen in config · due ${due}\n${fizzyCard}/40\n\n${notes}`);
  expect(ok("done", "40")).toBe(`done in config: ${line}`);
  expect(calls()).toContain("fizzy card close 40 --profile 6102600 --json");
  expect(entries().map(({ target, id, done }) => [target, id, done])).toEqual([
    ["config", "40", undefined],
    [undefined, "41", undefined],
    ["config", "40", true],
  ]);

  expect(fail("target", "rm", "config")).toBe(
    `bercail todo: "config" is [todo] in ${config}; delete [todo] and its table there to remove it`,
  );
  ok("target", "add", "home", productBoard);
  expect(ok("route", "--default", "home")).toBe("default: home");
  expect(ok("add", "Renew the domain")).toBe(`added to home: Renew the domain · ${fizzyCard}/42`);
  expect(calls()).toContain("fizzy card create --board 03fboard2 --title=Renew the domain --profile 6102600 --json");
  expect(ok("add", "Old list", "--target", "config")).toMatch(/^added to config: Old list/);
});

it("todo.json keeps the targets, their routes and the default: target list and show say them, a second add updates, rm drops the routes too", (ctx) => {
  const { twoTargets, targets, init, git, ok, fail } = todo(ctx);
  twoTargets();
  const home = `home: fizzy, board "bercail" · ${fizzyBoard}`;
  const vision = `lesentiel: fizzy, board "Product" · ${productBoard}`;
  expect(ok("target", "list")).toBe(`- ${home}
- ${vision}
no default: a todo with no route needs --target (bercail todo route --default <target>)`);

  const repo = init("lesentiel");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  expect(ok("route", repo, "lesentiel")).toBe(`${repo} → lesentiel`);
  ok("route", "--default", "home");
  expect(JSON.parse(ok("target", "list", "--json"))).toMatchObject([
    { name: "home", default: true, routes: [] },
    { name: "lesentiel", default: false, routes: [repo] },
  ]);
  expect(ok("target", "show", "lesentiel")).toBe(`- ${vision} · routes ~/Work/lesentiel`);
  expect(JSON.parse(ok("target", "show", "home", "--json"))).toMatchObject({
    name: "home",
    default: true,
    board: "03fboard1",
  });

  const updated = ok("target", "add", "lesentiel", fizzyBoard, "--json");
  expect(JSON.parse(updated)).toMatchObject({ name: "lesentiel", board: "03fboard1", routes: [repo] });
  expect(ok("target", "rm", "lesentiel")).toBe("removed lesentiel, and its routes");
  expect(json(targets)).toMatchObject({ default: "home" });
  expect(json(targets).routes).toEqual({});
  expect(Object.keys(json(targets).targets)).toEqual(["home"]);
  ok("target", "rm", "home");
  expect(json(targets)).toEqual({ targets: {}, routes: {} });
  expect(fail("target", "show", "home")).toBe('bercail todo: no todo target "home" (bercail todo target list)');
});

it("todo add goes to --target, else the route of the job's repo or the issue's, else the default; with none it says what to run", (ctx) => {
  const { twoTargets, repoWithIssue, git, log, calls, entries, checked, ok, fail } = todo(ctx);
  twoTargets();
  const app = repoWithIssue();
  const repo = repoWithIssue("lesentiel", "les-3", "Show the vision");
  git(repo, "worktree", "add", "-q", `${repo}.deck`, "-b", "deck");
  writeFileSync(log, "");
  expect(fail("add", "Plug in the stick")).toBe(
    "bercail todo: no todo target for a todo with no repo: pass --target (the targets: home, lesentiel), route the repo (bercail todo route <repo> <target>), or set a default (bercail todo route --default <target>)",
  );
  expect(
    fail("add", "Plug in the stick", "--repo", app).startsWith(
      `bercail todo: no todo target for ${app}: pass --target`,
    ),
  ).toBe(true);
  expect(read(log)).not.toMatch(/^fizzy/m);

  ok("route", repo, "lesentiel");
  expect(ok("add", "Approve the vision deck", "--repo", `${repo}.deck`)).toBe(
    `added to lesentiel: Approve the vision deck · ${fizzyCard}/40`,
  );
  expect(calls()).toContain(
    "fizzy card create --board 03fboard2 --title=Approve the vision deck --profile 6102600 --json",
  );
  ok("route", app, "home");
  expect(checked([...cli, "add", "Create the tailnet login", "--issue", "app-7"], 0, app)).toBe(
    `added to home: Create the tailnet login · ${fizzyCard}/41\nlinked on app-7`,
  );
  expect(json(join(app, ".beads/fake/app-7.added")).text).toBe(
    `bercail todo: "Create the tailnet login" waits on the person in fizzy (home): ${fizzyCard}/41`,
  );
  expect(ok("add", "Sign the form", "--repo", repo, "--target", "home")).toMatch(/^added to home: Sign the form/);
  ok("route", "--default", "lesentiel");
  expect(ok("add", "Renew the domain")).toMatch(/^added to lesentiel: Renew the domain/);
  expect(ok("route", "--rm", app)).toBe(`no route for ${app}`);
  expect(ok("add", "Print the badge", "--repo", app)).toMatch(/^added to lesentiel: Print the badge/);
  expect(entries().map((e) => e.target)).toEqual(["lesentiel", "home", "home", "lesentiel", "lesentiel"]);
  expect(fail("add", "x", "--target", "nope")).toBe(
    'bercail todo: no todo target "nope"; the targets are: home, lesentiel (bercail todo target list)',
  );
  fail("route", app, "nope");

  expect(ok("list")).toBe(`home:
- 41: Create the tailnet login · app-7 · ${fizzyCard}/41
- 42: Sign the form · ${fizzyCard}/42
lesentiel:
- 40: Approve the vision deck · ${fizzyCard}/40
- 43: Renew the domain · ${fizzyCard}/43
- 44: Print the badge · ${fizzyCard}/44`);
  expect(ok("done", "42")).toBe(`done in home: Sign the form · ${fizzyCard}/42`);
  expect(calls()).toContain("fizzy card close 42 --profile 6102600 --json");
});

it("no target, an unknown backend, an incomplete config and a broken todo.json fail clearly and run nothing", (ctx) => {
  const { config, targets, legacy, log, fail, usage } = todo(ctx);
  const none =
    "bercail todo: no todo target yet: bercail todo target add <name> <to-do list URL> (docs/config.md#todos)";
  expect(fail("list")).toBe(none);
  expect(fail("add", "Do it")).toBe(none);
  writeFileSync(config, '[todo]\nbackend = "linear"\n');
  expect(fail("add", "Do it")).toBe(`bercail todo: unknown [todo] backend "linear" in ${config}; bercail has: fizzy`);
  writeFileSync(config, '[todo]\nbackend = "../todo"\n');
  expect(fail("list")).toContain('unknown [todo] backend "../todo"');
  writeFileSync(config, '[todo]\nbackend = "fizzy"\n[todo.fizzy]\naccount = "111"\n');
  expect(
    fail("add", "Do it").startsWith(
      `bercail todo: set account and board for todo target config ([todo.fizzy] in ${config})`,
    ),
  ).toBe(true);
  legacy();
  writeFileSync(targets, "not json");
  expect(fail("add", "Do it")).toBe(
    `bercail todo: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
  fail("route", "--default", "config");
  expect(read(targets)).toBe("not json");
  expect(usage("frobnicate")).toMatch(/^bercail todo: usage: bercail todo add/);
  expect(usage("target", "frobnicate")).toMatch(/^bercail todo: usage: bercail todo target add/);
  expect(read(log)).not.toMatch(/^fizzy/m);
});

it("old Basecamp targets explain how to switch to Fizzy without hiding a working board or changing the ledger", (ctx) => {
  const { fizzy, config, targets, ledger, log, fail, checked } = todo(ctx);
  const { cards } = fizzy();
  const old = { backend: "basecamp", account: "1", project: "2", todolist: "3" };
  const work = { backend: "fizzy", account: "6102600", board: "03fboard1" };
  writeJson(targets, { targets: { old, work } });
  writeFileSync(
    config,
    '[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = "1"\nproject = "2"\ntodolist = "3"\n',
  );
  writeJson(cards, [{ number: 40, title: "Sign the form", board: { id: work.board } }]);
  const rows = '{"backend":"basecamp","id":"41"}\n{"target":"old","backend":"basecamp","id":"42"}\n';
  writeFileSync(ledger, rows);

  const list = fail("list");
  const legacy = fail("show", "41");
  const named = fail("show", "42");
  const doctor = checked([join(ROOT, "bin/bercail"), "doctor"], 1);

  expect(read(log)).not.toMatch(/^basecamp/m);
  expect(read(ledger)).toBe(rows);
  expect(list).toContain("work:\n- 40: Sign the form");
  expect(named).toContain('todo target "old"');
  expect(named).toContain("bercail todo target add old <Fizzy board URL> or bercail todo target rm old");
  expect(legacy).toContain("bercail todo target add NAME <Fizzy board URL>");
  expect(legacy).toContain(`remove [todo] and [todo.basecamp] from ${config}`);
  for (const error of [legacy, named]) {
    expect(error).toContain("Basecamp");
    expect(list).toContain(error);
  }
  expect(doctor).toContain("unknown  todos old:");
  expect(doctor).toContain("unknown  todos config:");
  expect(doctor).toContain("ok  todos work: fizzy");
  expect(doctor).not.toContain("hint  todos:");
});

it("a Fizzy error reaches the person in one line, and nothing is recorded", (ctx) => {
  const { fizzy, legacy, fail, ledger } = todo(ctx);
  const { dir } = fizzy();
  legacy();
  writeFileSync(join(dir, "fail"), "Not logged in");
  expect(fail("add", "Do it")).toBe("bercail todo: fizzy card create failed: Not logged in");
  expect(existsSync(ledger)).toBe(false);
});

it("doctor has a line per target, whether its list answers, and a hint to move config.toml's list; never the token", (ctx) => {
  const { fizzy, legacy, config, log, targets, stub, checked, ok, needNode } = todo(ctx);
  needNode();
  const { dir } = fizzy();
  const auth = join(dir, "auth.json");
  writeJson(auth, { ok: true, data: { authenticated: true, token: "SECRET-TOKEN-123" } });
  // The auth response belongs on jq's stdin, not its command line.
  stub("jq", 'printf "jq %s\\n" "$*" >>"$LOG"; PATH=/usr/bin:/bin exec jq "$@"');
  function doctor() {
    const output = checked([join(ROOT, "bin/bercail"), "doctor"], 1);
    expect(output).not.toContain("SECRET-TOKEN");
    expect(read(log)).not.toContain("SECRET-TOKEN");
    return output.split("\n");
  }
  expect(doctor()).toContain(
    "  --  todos: no target (bercail todo target add <name> <to-do list URL>; docs/config.md#todos)",
  );
  legacy();
  ok("target", "add", "lesentiel", productBoard);
  expect(doctor().filter((line) => line.includes("todos"))).toEqual([
    '  ok  todos config: fizzy, logged in; board "bercail"',
    '  ok  todos lesentiel: fizzy, logged in; board "Product"',
    '  hint  todos: "config" is [todo] in config.toml; move it: bercail todo target add <name> <its URL>, bercail todo route --default <name>, then delete [todo] and [todo.fizzy] from config.toml',
  ]);
  writeFileSync(join(dir, "fail-03fboard2"), "Access denied");
  expect(doctor()).toContain(
    "  unreachable  todos lesentiel: fizzy, logged in, but board 03fboard2 does not answer: fizzy board show failed: Access denied",
  );
  writeJson(auth, { ok: true, data: { authenticated: false } });
  expect(doctor()).toContain("  --  todos lesentiel: fizzy, not logged in to account 6102600 (you run: fizzy setup)");
  writeFileSync(config, '[todo]\nbackend = "linear"\n');
  const unknown = doctor();
  expect(unknown).toContain(
    `  unknown  todos config: unknown [todo] backend "linear" in ${config}; bercail has: fizzy`,
  );
  expect(unknown.join("\n")).not.toContain("unknown  [todo");
  expect(unknown.join("\n")).not.toContain("hint  todos:");
  writeFileSync(targets, "not json");
  expect(doctor()).toContain(
    `  broken  todos: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
});
