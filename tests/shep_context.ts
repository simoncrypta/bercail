import { appendFileSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { cli } from "./shep.ts";
import { isolateCli, writeJson } from "./shell.ts";
export { json, writeJson } from "./shell.ts";

// A .wait file names the signal a read must see before it can answer (at most 30s).
const waitForGate = `if [ -f "$gate" ]; then
  for i in $(seq 300); do [ -e "$(cat "$gate")" ] && break; sleep 0.1; done
fi`;

export function shepContext(ctx: TestContext) {
  const shell = isolateCli(ctx);
  const { dir, home, env, run, stub } = shell;
  shell.needCompiled(ctx);
  const state = join(home, ".local/state/bercail/shep");
  const configDir = join(home, ".config/bercail");
  const config = join(configDir, "config.toml");
  const records = join(state, "../handoffs.jsonl");
  const repos = join(state, "repos");
  const hc = join(dir, "hc");
  for (const path of [configDir, state, hc, join(home, "Work")]) mkdirSync(path, { recursive: true });
  const work = realpathSync(join(home, "Work"));
  env.HC_DATA = hc;
  // The interactive 6s and 10s budgets can expire during Node startup on a loaded runner.
  env.BERCAIL_SHEP_QUEUE_WAIT = "120";
  env.BERCAIL_SHEP_BOARD_WAIT = "120";
  stub(
    "bd",
    `printf 'bd %s in %s\\n' "$*" "$PWD" >>"$LOG"
    dir="$PWD/.beads/fake"
    case "$1" in
      list)
        ids=$(printf '%s\\n' "$@" | sed -n '/^--id$/{n;p;}')
        if [ -n "$ids" ]; then
          for id in $(printf '%s' "$ids" | tr , ' '); do cat "$dir/$id.json" 2>/dev/null; done | jq -s 'flatten(1)'
        else cat "$dir/list.json" 2>/dev/null; fi ;;
      show)
        gate="$dir/$2.wait"
        ${waitForGate}
        cat "$dir/$2.json" 2>/dev/null || { echo '{"error":"no issues found matching the provided IDs","schema_version":1}'; exit 1; } ;;
      comments) cat "$dir/$2.comments.json" 2>/dev/null || echo '[]' ;;
      blocked)
        [ "$*" = 'blocked --flags --json' ] && read -r id || exit 2
        if [ -f "$dir/$id.blocked.json" ]; then cat "$dir/$id.blocked.json"
        else jq -nc --arg id "$id" '[{id:$id, is_blocked:false}]'; fi ;;
      *) exit 2 ;;
    esac`,
  );
  stub(
    "hc",
    `case "$1" in
      ls) printf 'hc ls %s\\n' "$*" >>"$LOG"; cat "$HC_DATA/ls.json" ;;
      get)
        gate="$HC_DATA/$2.wait"
        ${waitForGate}
        cat "$HC_DATA/$2.json" 2>/dev/null || { echo '{"error":{"kind":"not_found"}}'; exit 5; } ;;
      read) cat "$HC_DATA/$2.screen" 2>/dev/null || exit 5 ;;
      *) exit 2 ;;
    esac`,
  );

  function checked(argv: string[], status = 0, opts?: Parameters<typeof run>[1]) {
    const result = run(argv, opts);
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
  function desk(
    address: string,
    cwd: string,
    status: string,
    labels: Record<string, string> = {},
    name: string | null = null,
  ) {
    const terminal = { address, cwd, state: "live" };
    writeJson(join(hc, `${address}.json`), {
      ...terminal,
      name,
      status: { app: "pi", state: status },
      labels: { "bercail.role": "agent", ...labels },
    });
    terminals.push(terminal);
    writeJson(join(hc, "ls.json"), { terminals });
  }
  const record = (row: object) => appendFileSync(records, `${JSON.stringify(row)}\n`);
  function herdr(body: string) {
    env.HERDR_APP_BIN = join(dir, "bin/herdr-app");
    stub("herdr-app", body);
  }
  function github(prs: object[]) {
    const file = join(hc, "prs.json");
    writeJson(file, prs);
    stub(
      "gh",
      `printf 'gh %s in %s\\n' "$*" "$PWD" >>"$LOG"
      case "$1 $2" in
        "api user") echo simon ;;
        "pr list") cat "$HC_DATA/prs.json" ;;
        *) exit 2 ;;
      esac`,
    );
    return file;
  }
  function entire() {
    const data = join(hc, "entire");
    mkdirSync(data);
    stub(
      "entire",
      `printf 'entire %s\\n' "$*" >>"$LOG"
      d="$HC_DATA/entire"
      case "$1 $2 $3" in
        'repo view --json') echo '{"id":"R-kvm"}' ;;
        'trail list --project')
          [ "$4" = et/lab ] || exit 2
          case " $* " in
            *' --repo entire://aws-us-east-2.entire.io/et/lab/kvm '*) ;;
            *' --repo '*) exit 2 ;;
            *) if [ -f "$d/list-project.json" ]; then cat "$d/list-project.json"; exit; fi ;;
          esac
          page=$(printf '%s\\n' "$*" | sed -n 's/.* --page-token \\([^ ]*\\).*/\\1/p')
          cat "$d/list\${page:+-$page}.json" ;;
        'trail show '*) cat "$d/show-$3.json" ;;
        'trail finding list')
          [ "$4" = --trail ] || exit 2
          case " $* " in
            *' --project et/lab '*) cat "$d/findings-$(echo "$5" | tr / -).json" ;;
            *) exit 2 ;;
          esac ;;
        *) exit 2 ;;
      esac`,
    );
    return data;
  }
  function beforeRead(name: string, body: string) {
    renameSync(join(dir, "bin", name), join(dir, "bin", `${name}-data`));
    stub(name, `${body}\nexec ${name}-data "$@"`);
  }
  // meet GROUP NAME N: each reader waits for N distinct names. Serial reads time out.
  function barrier(attempts = 100) {
    stub(
      "meet",
      `group="$HC_DATA/meet/$1"
      mkdir -p "$group" && touch "$group/$2" || exit 1
      count=$3
      for i in $(seq ${attempts}); do
        set -- "$group"/*
        [ "$#" -ge "$count" ] && exit 0
        sleep 0.05
      done
      exit 1`,
    );
  }
  function routineQueue(...args: string[]) {
    return JSON.parse(
      checked(
        [
          "bash",
          "-c",
          'unset BERCAIL_SHEP_QUEUE_WAIT; source "$ROOT/lib/routine/ready/common.sh"; shep_queue "$@" --json',
          "bash",
          ...args,
        ],
        1,
      ),
    );
  }
  return {
    ...shell,
    state,
    configDir,
    config,
    records,
    repos,
    hc,
    work,
    git,
    checked,
    ok,
    fail,
    usage,
    repo,
    worktree,
    issues,
    desk,
    record,
    herdr,
    github,
    entire,
    beforeRead,
    barrier,
    routineQueue,
  };
}

export function briefFixture(ctx: TestContext) {
  const shell = shepContext(ctx);
  const { repo, worktree, desk, record, hc, ok } = shell;
  const app = repo("app");
  const wt = worktree(app, "login");
  const fake = join(app, ".beads/fake");
  const issue = join(fake, "app-1.json");
  const comments = join(fake, "app-1.comments.json");
  const blocked = join(fake, "app-1.blocked.json");
  const terminal = join(hc, "t9.json");
  writeJson(issue, {
    id: "app-1",
    title: "Fix the\nlogin",
    status: "in_progress",
    priority: 1,
    issue_type: "bug",
    labels: ["auth", "web"],
  });
  writeJson(comments, [
    { author: "Simon", created_at: "2026-11-10T11:00:00Z", text: "bercail handoff: stage bstack, desk agent pi" },
    { author: "Desk", created_at: "2026-11-10T11:30:00Z", text: "first report" },
    { author: "Desk", created_at: "2026-11-10T12:00:05Z", text: `REPORT-HEAD ${"x".repeat(2600)} REPORT-TAIL` },
  ]);
  record({ path: wt, branch: "login", issue: "app-1", desk: "t9", space: "sp1", label: "Login_App" });
  desk("t9", wt, "blocked", { "bercail.issue": "app-1", "bercail.space": "sp1" });
  const screen = Array.from({ length: 30 }, (_, i) => `screen line ${i + 1}   \n`).join("");
  writeFileSync(join(hc, "t9.screen"), `${screen}────────────\n\n   \nAllow git push origin main? [y/n]\n`);
  const brief = (...args: string[]) => ok("brief", "app-1", ...args);
  return { ...shell, app, wt, issue, comments, blocked, terminal, brief };
}
