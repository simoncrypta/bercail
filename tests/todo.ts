import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

export const cli = [join(ROOT, "bin/bercail"), "todo"];
export const url = "https://3.basecamp.com/1/buckets/2/todos";
export const homeList = "https://3.basecamp.com/111/buckets/222/todolists/334";
export const lesentiel = "https://app.basecamp.com/1234567/buckets/7654321/todolists/1111111";
export const read = (file: string) => readFileSync(file, "utf8");
export const json = (file: string) => JSON.parse(read(file));
export const writeJson = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data));

export function todo(ctx: TestContext) {
  const shell = isolate();
  const { dir, home, env, run, stub } = shell;
  shell.need(ctx, "git", "jq");
  const log = join(dir, "log");
  const bc = join(dir, "bc");
  const todos = join(bc, "todos.json");
  const configDir = join(home, ".config/bercail");
  const config = join(configDir, "config.toml");
  const targets = join(configDir, "todo.json");
  const state = join(home, ".local/state/bercail");
  const ledger = join(state, "todos.jsonl");
  for (const path of [configDir, join(state, "shep"), join(home, "Work")]) mkdirSync(path, { recursive: true });
  const work = realpathSync(join(home, "Work"));
  Object.assign(env, {
    PATH: `${dir}/bin:/usr/bin:/bin`,
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    BASECAMP_BIN: "basecamp",
    ENTIRE_BIN: "entire",
    GH_BIN: "gh",
    GIT_ALLOW_PROTOCOL: "file",
    LOG: log,
    BC_DATA: bc,
  });
  writeFileSync(log, "");
  for (const name of ["basecamp", "hc", "bd", "gh", "mise", "entire", "pi", "curl", "wget"])
    stub(name, `printf '${name} %s\\n' "$*" >>"$LOG"; exit 1`);

  function checked(argv: string[], status = 0, cwd = dir) {
    const result = run(argv, { cwd });
    expect(result.status, result.output).toBe(status);
    return result.output.replace(/\n+$/, "");
  }
  const ok = (...args: string[]) => checked([...cli, ...args]);
  const fail = (...args: string[]) => checked([...cli, ...args], 1);
  const usage = (...args: string[]) => checked([...cli, ...args], 2);
  const calls = () => read(log).split("\n");
  const entries = () =>
    read(ledger)
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  function nothingAdded() {
    expect(read(log)).not.toMatch(/^basecamp/m);
    expect(existsSync(ledger)).toBe(false);
  }

  function basecamp() {
    mkdirSync(bc);
    writeJson(todos, []);
    writeJson(join(bc, "lists.json"), [
      {
        id: 333,
        title: "bercail",
        bucket: { id: 222, name: "Home" },
        app_url: "https://3.basecamp.com/111/buckets/222/todolists/333",
      },
      { id: 334, title: "Errands", bucket: { id: 222, name: "Home" }, app_url: homeList },
      {
        id: 1111111,
        title: "Lesentiel",
        bucket: { id: 7654321, name: "Show the vision" },
        app_url: "https://3.basecamp.com/1234567/buckets/7654321/todolists/1111111",
      },
    ]);
    stub("basecamp", 'exec bash "$ROOT/tests/fixtures/basecamp.sh" "$@"');
  }
  function legacy() {
    writeFileSync(
      config,
      `[todo]
backend = "basecamp"

[todo.basecamp]
account = "111"
project = "222"
todolist = "333"
`,
    );
  }
  function twoTargets() {
    basecamp();
    ok("target", "add", "home", homeList);
    ok("target", "add", "lesentiel", lesentiel);
  }

  const git = (repo: string, ...args: string[]) =>
    checked(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  function init(name: string) {
    const repo = join(work, name);
    checked(["git", "init", "-q", "-b", "main", repo]);
    return repo;
  }
  function repoWithIssue(name = "app", id = "app-7", title = "Put the HA box on the tailnet") {
    shell.needCompiled(ctx);
    const repo = init(name);
    git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    const fake = join(repo, ".beads/fake");
    mkdirSync(fake, { recursive: true });
    writeJson(join(fake, `${id}.json`), { id, title, status: "open", labels: [] });
    writeJson(join(fake, "list.json"), [{ id, title, status: "in_progress", labels: [] }]);
    stub(
      "bd",
      `printf 'bd %s in %s\\n' "$*" "$PWD" >>"$LOG"
      printf '%s %s %s\\n' "$1" "\${BEADS_DIR-unset}" "\${BEADS_ACTOR-unset}" >>"$HOME/bd-env"
      dir="$PWD/.beads/fake"
      case "$1" in
        list) cat "$dir/list.json" ;;
        show) cat "$dir/$2.json" 2>/dev/null || { echo '{"error":"no issues found matching the provided IDs","schema_version":1}'; exit 1; } ;;
        comments) cat "$dir/$2.comments.json" 2>/dev/null || echo '[]' ;;
        comment) jq -n --arg t "$3" '{author: "bercail", created_at: "2026-11-15T12:00:00Z", text: $t}' >>"$dir/$2.added" ;;
        *) exit 2 ;;
      esac`,
    );
    return repo;
  }
  return {
    ...shell,
    log,
    bc,
    todos,
    config,
    targets,
    state,
    ledger,
    checked,
    ok,
    fail,
    usage,
    calls,
    entries,
    nothingAdded,
    basecamp,
    legacy,
    twoTargets,
    git,
    init,
    repoWithIssue,
  };
}
