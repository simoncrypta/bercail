import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { cli, homeList, json, lesentiel, read, todo, url, writeJson } from "./todo.ts";

it('an old [todo.basecamp] in config.toml is the default target "config": add, list, show and done reach its list', (ctx) => {
  const { basecamp, legacy, config, calls, todos, ledger, entries, ok, fail } = todo(ctx);
  basecamp();
  legacy();
  const title = "--create the tailnet login";
  const notes = "Log in at the admin page";
  const due = "2026-11-20";
  const line = `${title} · due ${due} · ${url}/900`;
  expect(ok("add", "--notes", notes, "--due", due, "--", title)).toBe(`added to config: ${line}`);
  expect(calls()).toContain(
    `basecamp todos create - --in 222 --list 333 --description=${notes} --due=${due} --account 111 --json`,
  );
  expect(calls()).toContain(`stdin ${title}`);

  // Old ledger rows without a target belong to config.
  writeJson(todos, [
    ...json(todos),
    {
      id: 901,
      title: "Plug in the Zigbee stick",
      description: "",
      due_on: null,
      completed: false,
      list: "333",
      app_url: `${url}/901`,
    },
  ]);
  appendFileSync(
    ledger,
    '{"at":"2026-11-15T00:00:00Z","backend":"basecamp","id":"901","url":"u","title":"t","issue":"old-1","repo":"/x"}\n',
  );
  expect(ok("list")).toBe(`config:
- 900: ${line}
- 901: Plug in the Zigbee stick · old-1 · ${url}/901`);
  expect(calls()).toContain("basecamp todos list --in 222 --list 333 --all --account 111 --json");
  expect(JSON.parse(ok("list", "--json"))[0]).toEqual({
    target: "config",
    id: "900",
    title,
    notes,
    due,
    done: false,
    url: `${url}/900`,
  });
  expect(ok("show", `${url}/900`)).toBe(`${title}\nopen in config · due ${due}\n${url}/900\n\n${notes}`);
  expect(ok("done", "900")).toBe(`done in config: ${line}`);
  expect(calls()).toContain("basecamp todos complete 900 --account 111 --json");
  expect(entries().map(({ target, id, done }) => [target, id, done])).toEqual([
    ["config", "900", undefined],
    [undefined, "901", undefined],
    ["config", "900", true],
  ]);

  expect(fail("target", "rm", "config")).toBe(
    `bercail todo: "config" is [todo] in ${config}; delete [todo] and its table there to remove it`,
  );
  ok("target", "add", "home", homeList);
  expect(ok("route", "--default", "home")).toBe("default: home");
  expect(ok("add", "Renew the domain")).toBe(`added to home: Renew the domain · ${url}/902`);
  expect(calls()).toContain("basecamp todos create - --in 222 --list 334 --account 111 --json");
  expect(ok("add", "Old list", "--target", "config")).toMatch(/^added to config: Old list/);
});

it("todo target add reads the list a to-do list URL names, on both Basecamp hosts, and keeps it in todo.json", (ctx) => {
  const { basecamp, targets, init, git, calls, ok, fail } = todo(ctx);
  basecamp();
  const home = `home: basecamp, to-do list "Errands" in Home · ${homeList}`;
  const vision =
    'lesentiel: basecamp, to-do list "Lesentiel" in Show the vision · https://3.basecamp.com/1234567/buckets/7654321/todolists/1111111';
  expect(ok("target", "add", "home", homeList)).toBe(`added ${home}`);
  expect(calls()).toContain("basecamp todolists show 334 --in 222 --account 111 --json");
  expect(ok("target", "add", "lesentiel", `${lesentiel}?tab=open#top`)).toBe(`added ${vision}`);
  expect(json(targets).targets.lesentiel).toMatchObject({
    backend: "basecamp",
    account: "1234567",
    project: "7654321",
    todolist: "1111111",
  });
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
    todolist: "334",
  });

  const updated = ok("target", "add", "lesentiel", "https://3.basecamp.com/111/buckets/222/todolists/333", "--json");
  expect(JSON.parse(updated)).toMatchObject({ name: "lesentiel", todolist: "333", routes: [repo] });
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
  expect(reject("home", "https://example.com/lists/1")).toBe(
    "bercail todo: no backend knows https://example.com/lists/1; name one with --backend (bercail has: basecamp fizzy)",
  );
  expect(reject("home", homeList, "--create", "New")).toMatch(
    /^bercail todo: --create makes a list in a project: pass the project's To-dos URL/,
  );
  expect(reject("config", homeList)).toBe(
    'bercail todo: "config" is the list [todo] in config.toml names; pick another name',
  );
  expect(reject("Home List", homeList)).toMatch(/^bercail todo: a target name is 1-32 of a-z 0-9 - _/);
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
  expect(read(log)).not.toMatch(/^basecamp/m);

  ok("route", repo, "lesentiel");
  expect(ok("add", "Approve the vision deck", "--repo", `${repo}.deck`)).toBe(
    `added to lesentiel: Approve the vision deck · ${url}/900`,
  );
  expect(calls()).toContain("basecamp todos create - --in 7654321 --list 1111111 --account 1234567 --json");
  ok("route", app, "home");
  expect(checked([...cli, "add", "Create the tailnet login", "--issue", "app-7"], 0, app)).toBe(
    `added to home: Create the tailnet login · ${url}/901\nlinked on app-7`,
  );
  expect(json(join(app, ".beads/fake/app-7.added")).text).toBe(
    `bercail todo: "Create the tailnet login" waits on the person in basecamp (home): ${url}/901`,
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
- 901: Create the tailnet login · app-7 · ${url}/901
- 902: Sign the form · ${url}/902
lesentiel:
- 900: Approve the vision deck · ${url}/900
- 903: Renew the domain · ${url}/903
- 904: Print the badge · ${url}/904`);
  expect(ok("done", "902")).toBe(`done in home: Sign the form · ${url}/902`);
  expect(calls()).toContain("basecamp todos complete 902 --account 111 --json");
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
  writeFileSync(config, '[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = "111"\n');
  expect(
    fail("add", "Do it").startsWith(
      `bercail todo: set account, project and todolist for todo target config ([todo.basecamp] in ${config})`,
    ),
  ).toBe(true);
  legacy();
  expect(fail("add", "Do it", "--notes", "-")).toBe("bercail todo: --notes cannot be just -");
  writeFileSync(targets, "not json");
  expect(fail("add", "Do it")).toBe(
    `bercail todo: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
  fail("route", "--default", "config");
  expect(read(targets)).toBe("not json");
  expect(usage("frobnicate")).toMatch(/^bercail todo: usage: bercail todo add/);
  expect(usage("target", "frobnicate")).toMatch(/^bercail todo: usage: bercail todo target add/);
  expect(read(log)).not.toMatch(/^basecamp/m);
});

it("a Basecamp error reaches the person in one line, and nothing is recorded", (ctx) => {
  const { basecamp, legacy, bc, fail, ledger } = todo(ctx);
  basecamp();
  legacy();
  writeFileSync(join(bc, "fail"), "Not logged in to https://3.basecampapi.com");
  expect(fail("add", "Do it")).toBe(
    "bercail todo: basecamp todos create failed: Not logged in to https://3.basecampapi.com",
  );
  expect(existsSync(ledger)).toBe(false);
});

it("doctor has a line per target, whether its list answers, and a hint to move config.toml's list; never the token", (ctx) => {
  const { basecamp, legacy, config, bc, log, targets, stub, checked, ok } = todo(ctx);
  basecamp();
  const auth = join(bc, "auth.json");
  writeJson(auth, {
    ok: true,
    data: { authenticated: true, base_url: "https://3.basecampapi.com", token: "SECRET-TOKEN-123" },
  });
  // The auth response belongs on jq's stdin, not its command line.
  stub("jq", 'printf "jq %s\\n" "$*" >>"$LOG"; PATH=/usr/bin:/bin exec jq "$@"');
  function doctor() {
    // As in bash_doctor: this is the Bash doctor, not Linux's compiled one.
    const output = checked(
      [
        "bash",
        "-euo",
        "pipefail",
        "-c",
        'source "$ROOT/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$n.sh"; done; cmd_doctor',
      ],
      1,
    );
    expect(output).not.toContain("SECRET-TOKEN");
    expect(read(log)).not.toContain("SECRET-TOKEN");
    return output.split("\n");
  }
  expect(doctor()).toContain(
    "  --  todos: no target (bercail todo target add <name> <to-do list URL>; docs/config.md#todos)",
  );
  legacy();
  ok("target", "add", "lesentiel", lesentiel);
  expect(doctor().filter((line) => line.includes("todos"))).toEqual([
    '  ok  todos config: basecamp, logged in; to-do list "bercail" in Home',
    '  ok  todos lesentiel: basecamp, logged in; to-do list "Lesentiel" in Show the vision',
    '  hint  todos: "config" is [todo] in config.toml; move it: bercail todo target add <name> <its URL>, bercail todo route --default <name>, then delete [todo] and [todo.basecamp] from config.toml',
  ]);
  writeFileSync(join(bc, "fail-1111111"), "Access denied");
  expect(doctor()).toContain(
    "  unreachable  todos lesentiel: basecamp, logged in, but to-do list 1111111 does not answer: basecamp todolists show failed: Access denied",
  );
  writeJson(auth, { ok: true, data: { authenticated: false }, notice: "Run: basecamp auth login" });
  expect(doctor()).toContain(
    "  --  todos lesentiel: basecamp, not logged in (you run: basecamp auth login --device-code)",
  );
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
