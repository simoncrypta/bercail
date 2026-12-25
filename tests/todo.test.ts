import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { cli, fizzyBoard, fizzyCard, homeList, json, lesentiel, productBoard, read, todo, writeJson } from "./todo.ts";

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

it("todo target add writes nothing for a URL that is not one list it can read; a todoset's error lists its lists, and --create makes one", (ctx) => {
  const { basecamp, targets, calls, log, ok, fail } = todo(ctx);
  basecamp();
  const todoset = "https://app.basecamp.com/1234567/buckets/7654321/todosets/77";
  const reject = (...args: string[]) => fail("target", "add", ...args);
  expect(reject("lesentiel", todoset)).toBe(`bercail todo: ${todoset} is a project's to-dos, not one list. Its lists:
- Lesentiel: https://3.basecamp.com/1234567/buckets/7654321/todolists/1111111
Pass one of those URLs, or --create "<list name>" to make one there`);
  expect(calls()).toContain("basecamp todolists list --in 7654321 --todoset 77 --all --account 1234567 --json");
  expect(reject("errands", "https://3.basecamp.com/111/projects/999")).toMatch(
    /is a project's to-dos, not one list\. It has no list yet; pass --create "<list name>" to make one there$/,
  );
  expect(reject("home", "https://3.basecamp.com/111/buckets/222/todolists/999")).toBe(
    "bercail todo: basecamp todolists show failed: Todolist not found",
  );
  expect(
    reject("home", "https://3.basecamp.com/111/buckets/222/todos/5").startsWith(
      "bercail todo: https://3.basecamp.com/111/buckets/222/todos/5 is not a Basecamp to-do list: open the list and copy its URL",
    ),
  ).toBe(true);
  expect(reject("home", homeList, "--create", "New")).toMatch(
    /^bercail todo: --create makes a list in a project: pass the project's To-dos URL/,
  );
  expect(existsSync(targets)).toBe(false);
  expect(read(log)).not.toContain("todolists create");

  expect(ok("target", "add", "lesentiel", todoset, "--create", "Simon's todos")).toBe(
    `added lesentiel: basecamp, to-do list "Simon's todos" in Show the vision · https://3.basecamp.com/1234567/buckets/7654321/todolists/703`,
  );
  expect(calls()).toContain(
    "basecamp todolists create Simon's todos --in 7654321 --todoset 77 --account 1234567 --json",
  );
  expect(json(targets).targets.lesentiel.todolist).toBe("703");
});

it("a Basecamp target is a list on either host; add gives the title on stdin, supersede comments why, then trashes the todo, list asks for all, and done completes one", (ctx) => {
  const { basecamp, targets, bc, calls, log, entries, ok, fail } = todo(ctx);
  basecamp();
  expect(ok("target", "add", "home", homeList)).toBe(
    `added home: basecamp, to-do list "Errands" in Home · ${homeList}`,
  );
  expect(calls()).toContain("basecamp todolists show 334 --in 222 --account 111 --json");
  expect(ok("target", "add", "lesentiel", `${lesentiel}?tab=open#top`)).toMatch(/^added lesentiel: basecamp, /);
  expect(json(targets).targets.lesentiel).toMatchObject({
    backend: "basecamp",
    account: "1234567",
    project: "7654321",
    todolist: "1111111",
  });
  ok("route", "--default", "home");
  expect(fail("add", "Do it", "--notes", "-")).toBe("bercail todo: --notes cannot be just -");
  ok("add", "--notes", "why", "--due", "2026-11-20", "--", "--create it");
  const added = "basecamp todos create - --in 222 --list 334 --description=why --due=2026-11-20 --account 111 --json";
  expect(calls()).toContain(added);
  expect(calls()).toContain("stdin --create it");

  writeFileSync(join(bc, "fail-trash"), "");
  expect(fail("supersede", "900", "--reason", "Not needed")).toBe(
    "bercail todo: basecamp todos trash failed: Forbidden",
  );
  expect(entries()).toHaveLength(1);
  rmSync(join(bc, "fail-trash"));
  ok("supersede", "900", "--reason", "Not needed");
  const comment = "basecamp comments create 900 bercail: superseded, not done. Not needed --account 111 --json";
  expect(calls().slice(-3)).toEqual([comment, "basecamp todos trash 900 --account 111 --json", ""]);
  expect(read(log)).not.toContain("todos complete");
  ok("add", "Finish it");
  ok("list", "--target", "home");
  expect(calls()).toContain("basecamp todos list --in 222 --list 334 --all --account 111 --json");
  ok("done", "901");
  expect(calls()).toContain("basecamp todos complete 901 --account 111 --json");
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
  expect(fail("add", "Do it")).toBe(
    `bercail todo: unknown [todo] backend "linear" in ${config}; bercail has: basecamp fizzy`,
  );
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
    `  unknown  todos config: unknown [todo] backend "linear" in ${config}; bercail has: basecamp fizzy`,
  );
  expect(unknown.join("\n")).not.toContain("unknown  [todo");
  writeFileSync(targets, "not json");
  expect(doctor()).toContain(
    `  broken  todos: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
});
