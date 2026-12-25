import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT, writeJson } from "./shell.ts";
export { json, writeJson } from "./shell.ts";

export const cli = [join(ROOT, "bin/bercail"), "todo"];
export const LIBS = ["common", "config", "todo"].map((lib) => `source "$ROOT/lib/${lib}.sh"`).join("; ");
export const url = "https://3.basecamp.com/1/buckets/2/todos";
export const homeList = "https://3.basecamp.com/111/buckets/222/todolists/334";
export const lesentiel = "https://app.basecamp.com/1234567/buckets/7654321/todolists/1111111";
export const read = (file: string) => readFileSync(file, "utf8");
export const fizzyBoard = "https://app.fizzy.do/6102600/boards/03fboard1";
export const productBoard = "https://app.fizzy.do/6102600/boards/03fboard2";
export const fizzyCard = "https://app.fizzy.do/6102600/cards";

export function todo(ctx: TestContext) {
  const shell = isolateCli(ctx);
  shell.needCompiled(ctx);
  const { dir, home, env, run, stub, log } = shell;
  const bc = join(dir, "bc");
  const todos = join(bc, "todos.json");
  const configDir = join(home, ".config/bercail");
  const config = join(configDir, "config.toml");
  const targets = join(configDir, "todo.json");
  const state = join(home, ".local/state/bercail");
  const ledger = join(state, "todos.jsonl");
  for (const path of [configDir, join(state, "shep"), join(home, "Work")]) mkdirSync(path, { recursive: true });
  const work = realpathSync(join(home, "Work"));
  env.BC_DATA = bc;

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
    expect(read(log)).not.toMatch(/^fizzy/m);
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
  // fizzy's stand-in, logged in, with the bercail board and another.
  function fizzy() {
    const fz = join(dir, "fz");
    mkdirSync(fz);
    env.FZ_DATA = fz;
    writeJson(join(fz, "cards.json"), []);
    writeJson(join(fz, "auth.json"), { ok: true, data: { authenticated: true, account: "6102600" } });
    writeJson(join(fz, "boards.json"), [
      { id: "03fboard1", name: "bercail", url: fizzyBoard },
      { id: "03fboard2", name: "Product", url: productBoard },
    ]);
    stub("fizzy", 'exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@"');
    return { cards: join(fz, "cards.json"), dir: fz };
  }
  // The bercail board as the default target, kept in todo.json with no read of it.
  function bercailBoard() {
    const bercail = { backend: "fizzy", account: "6102600", board: "03fboard1" };
    writeJson(targets, { default: "bercail", targets: { bercail } });
  }
  function legacy() {
    writeFileSync(
      config,
      `[todo]
backend = "fizzy"

[todo.fizzy]
account = "6102600"
board = "03fboard1"
`,
    );
  }
  function twoTargets() {
    const stand = fizzy();
    ok("target", "add", "home", fizzyBoard);
    ok("target", "add", "lesentiel", productBoard);
    return stand;
  }

  const git = (repo: string, ...args: string[]) =>
    checked(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  function init(name: string) {
    const repo = join(work, name);
    checked(["git", "init", "-q", "-b", "main", repo]);
    return repo;
  }
  function repoWithIssue(name = "app", id = "app-7", title = "Put the HA box on the tailnet") {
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
  // Shep's board with no desk: what it says first, on stderr, then what waits on
  // the person, given WAIT seconds in all. Its Desk room line, of this machine's
  // memory, is left out.
  function board(wait = "60") {
    stub("hc", `[ "$1" = ls ] || exit 5; echo '{"terminals":[]}'`);
    const { output } = run([join(ROOT, "bin/bercail"), "shep", "board"], { env: { BERCAIL_SHEP_BOARD_WAIT: wait } });
    const [first = "", rest = ""] = output.replace(/^Desk room: .*\n/m, "").split("Waiting on the person:\n");
    return { first, todos: rest.split("\nDecisions:")[0]!.split("\n") };
  }
  return {
    ...shell,
    board,
    bc,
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
    fizzy,
    bercailBoard,
    legacy,
    twoTargets,
    git,
    init,
    repoWithIssue,
  };
}
