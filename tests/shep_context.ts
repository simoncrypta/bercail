import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { cli, read } from "./shep.ts";
import { isolate } from "./shell.ts";

export const json = (file: string) => JSON.parse(read(file));
export const writeJson = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data));

export function shepContext(ctx: TestContext) {
  const shell = isolate();
  const { dir, home, env, run, stub } = shell;
  shell.need(ctx, "git", "jq");
  shell.needCompiled(ctx);
  const state = join(home, ".local/state/bercail/shep");
  const configDir = join(home, ".config/bercail");
  const config = join(configDir, "config.toml");
  const records = join(state, "../handoffs.jsonl");
  const repos = join(state, "repos");
  const log = join(dir, "log");
  const hc = join(dir, "hc");
  for (const path of [configDir, state, hc, join(home, "Work")]) mkdirSync(path, { recursive: true });
  const work = realpathSync(join(home, "Work"));
  Object.assign(env, {
    PATH: `${dir}/bin:/usr/bin:/bin`,
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    BASECAMP_BIN: "basecamp",
    ENTIRE_BIN: "entire",
    GH_BIN: "gh",
    GIT_ALLOW_PROTOCOL: "file",
    LOG: log,
    HC_DATA: hc,
  });
  writeFileSync(log, "");
  for (const name of ["pi", "gh", "mise", "entire", "basecamp", "curl", "wget"])
    stub(name, `printf '${name} %s\\n' "$*" >>"$LOG"; exit 1`);
  stub(
    "bd",
    `printf 'bd %s in %s\\n' "$*" "$PWD" >>"$LOG"
    case "$1" in
      list) cat "$PWD/.beads/fake/list.json" 2>/dev/null ;;
      *) exit 2 ;;
    esac`,
  );
  stub(
    "hc",
    `case "$1" in
      ls) printf 'hc ls %s\\n' "$*" >>"$LOG"; cat "$HC_DATA/ls.json" ;;
      get) cat "$HC_DATA/$2.json" 2>/dev/null || { echo '{"error":{"kind":"not_found"}}'; exit 5; } ;;
      *) exit 2 ;;
    esac`,
  );

  function checked(argv: string[], status = 0) {
    const result = run(argv);
    expect(result.status, result.output).toBe(status);
    return result.output.replace(/\n+$/, "");
  }
  const ok = (...args: string[]) => checked([...cli, ...args]);
  const fail = (...args: string[]) => checked([...cli, ...args], 1);
  const usage = (...args: string[]) => checked([...cli, ...args], 2);
  const git = (path: string, ...args: string[]) =>
    checked(["git", "-C", path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  function repo(name: string) {
    const path = join(work, name);
    checked(["git", "init", "-q", "-b", "main", path]);
    git(path, "commit", "-q", "--allow-empty", "-m", "init");
    mkdirSync(join(path, ".beads/fake"), { recursive: true });
    return path;
  }
  function worktree(path: string, branch: string) {
    const checkout = `${path}.${branch}`;
    git(path, "worktree", "add", "-q", "-b", branch, checkout);
    return checkout;
  }
  function issues(path: string, ...rows: [string, string, string][]) {
    writeJson(
      join(path, ".beads/fake/list.json"),
      rows.map(([id, title, status]) => ({ id, title, status, labels: [] })),
    );
  }
  const terminals: { address: string; cwd: string; state: string }[] = [];
  // Herdr is up with no desks until a case adds one.
  writeJson(join(hc, "ls.json"), { terminals });
  function desk(address: string, cwd: string, status: string) {
    const terminal = { address, cwd, state: "live" };
    writeJson(join(hc, `${address}.json`), {
      ...terminal,
      name: null,
      status: { app: "pi", state: status },
      labels: { "bercail.role": "agent" },
    });
    terminals.push(terminal);
    writeJson(join(hc, "ls.json"), { terminals });
  }
  const record = (row: object) => appendFileSync(records, `${JSON.stringify(row)}\n`);
  return {
    ...shell,
    state,
    configDir,
    config,
    records,
    repos,
    log,
    work,
    checked,
    ok,
    fail,
    usage,
    repo,
    worktree,
    issues,
    desk,
    record,
  };
}
