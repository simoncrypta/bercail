import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { QuestionStore } from "../shep/pi/questions.ts";
import { cli, read } from "./shep.ts";
import { ROOT } from "./shell.ts";
import { json, shepContext, writeJson } from "./shep_context.ts";

it("shep board exits quietly with 141 when head closes the pipe after one line", (ctx) => {
  const { state, run } = shepContext(ctx);
  const web = join(state, "../web");
  mkdirSync(web);
  // Force a write beyond the pipe buffer even if head hasn't run yet.
  writeFileSync(join(web, "key-stopped"), "x".repeat(1024 * 1024));
  const result = run(["bash", "-o", "pipefail", "-c", '"$@" | head -n 1', "board", ...cli, "board"]);
  expect(result.output).toMatch(/^Desk room: [^\n]+\n$/);
  expect(result.status).toBe(141);
});

it("shep board reports the web holder's refusal and how to try again", (ctx) => {
  const { state, ok } = shepContext(ctx);
  const web = join(state, "../web");
  mkdirSync(web);
  writeFileSync(join(web, "key-stopped"), "Exa refused the key\n");
  expect(ok("board")).toContain("Web search: no holder running: Exa refused the key; run bercail web restart");
});

it("shep board: a line per job in each known repo, other repos, stray desks, and what waits on the person", (ctx) => {
  const { repo, repos, issues, record, desk, hc, ok, env, dir } = shepContext(ctx);
  env.FREE_KIB = join(dir, "free-kib");
  env.NODE_OPTIONS = `--import="${join(ROOT, "tests/free_memory.mjs")}"`;
  writeFileSync(env.FREE_KIB, String(4 * 1024 ** 2));
  const app = repo("app");
  const docs = repo("docs");
  const tools = repo("tools");
  rmSync(join(tools, ".beads"), { recursive: true });
  writeFileSync(repos, `${app}\n${docs}\n${tools}\n`);
  issues(
    app,
    ["app-1", "Fix the login", "in_progress"],
    ["app-2", "Add the export, a title long enough that the board has to cut it short now", "open"],
    ["app-3", "Old job", "open"],
    ["app-4", "Backlog", "open"],
    ["app-5", "Done already", "closed"],
    ["app-6", "Wait for CI", "open"],
    ["app-7", "Blocked on a decision", "blocked"],
  );
  issues(docs, ["docs-1", "Write the guide", "open"]);
  record({ path: `${app}.login`, repo: app, branch: "login", issue: "app-1", desk: "t9" });
  record({ path: `${app}.export`, repo: app, branch: "export", issue: "app-2", desk: "t8" });
  record({ path: `${app}.old`, repo: app, branch: "old", issue: "app-3", desk: "t5" });
  desk("t9", app, "blocked", { "bercail.issue": "app-1" });
  desk("t8", app, "done", { "bercail.issue": "app-2" });
  desk("t20", app, "idle", { "bercail.issue": "app-6", "bercail.shep": "bg" }, "shep-bg-app-6");
  desk("t7", app, "done", { "bercail.issue": "app-5" });
  desk("t6", tools, "blocked");
  expect(ok("board")).toBe(`Desk room: 1 new desk: memory 4.0 GiB free of 32.0 GiB
~/Work/app: 4 jobs, 2 other open issues (1 handed off to a desk that is gone)
- app-1: Fix the login [in_progress] · desk t9 blocked · login
- app-2: Add the export, a title long enough that the board has to cut it shor… · desk t8 done · export
- app-6: Wait for CI · background Shep shep-bg-app-6 idle · -
- app-7: Blocked on a decision [blocked] · no desk · -
Other repos: ~/Work/docs (1 open), ~/Work/tools (no beads)
Desks on closed or unknown issues: desk t7 done (app-5)
Waiting on the person:
- app-1: desk t9 is blocked; bercail shep brief app-1 --repo '${app}' shows what it asks
- app-2: desk t8 finished; read the report and review staged changes
- app-6 finished: report the result, then hc kill shep-bg-app-6
- desk t6 blocked (~/Work/tools)
Decisions:
- nothing`);
  for (const id of ["t9", "t8", "t20", "t7", "t6"]) rmSync(join(hc, `${id}.json`));
  writeJson(join(hc, "ls.json"), { terminals: [] });
  writeJson(join(hc, "explore.json"), {
    terminals: [
      { address: "t3", cwd: app, state: "live" },
      { address: "t2", cwd: docs, state: "finished" },
    ],
  });
  issues(app, ["app-4", "Backlog", "open"]);
  expect(ok("board")).toBe(`Desk room: 1 new desk: memory 4.0 GiB free of 32.0 GiB
Explore sessions on main checkouts, not desks: t3 (~/Work/app)
Other repos: ~/Work/app (1 open), ~/Work/docs (1 open), ~/Work/tools (no beads)
Waiting on the person:
- nothing
Decisions:
- nothing`);
});

function held(id: string, ...blockers: string[]) {
  return { id, title: "Slice", status: "open", metadata: { bercail_hold: { reason: "shared file", blockers } } };
}

it("shep board --json lists exactly the text board's jobs, not the backlog or repos without beads", (ctx) => {
  const { repo, repos, worktree, desk, ok } = shepContext(ctx);
  const app = repo("app");
  const tools = repo("tools");
  rmSync(join(tools, ".beads"), { recursive: true });
  writeFileSync(repos, `${tools}\n`);
  desk("t9", worktree(app, "login"), "working", { "bercail.issue": "app-5" });
  writeJson(join(app, ".beads/fake/list.json"), [
    { id: "app-1", title: "Backlog", status: "open" },
    held("app-2", "app-1"),
    { id: "app-3", status: "blocked" },
    { id: "app-4", title: "Export", status: "in_progress" },
    { id: "app-5", title: "Login", status: "open" },
  ]);
  const text = ok("board");
  const { jobs, ...rest } = JSON.parse(ok("board", "--json"));
  const project = { repo: join(app, ".git"), project: app };
  expect(rest).toEqual({});
  expect(jobs).toEqual([
    { ...project, issue: "app-2", title: "Slice" },
    { ...project, issue: "app-3", title: null },
    { ...project, issue: "app-4", title: "Export" },
    { ...project, issue: "app-5", title: "Login" },
  ]);
  expect(text).toContain("~/Work/app: 4 jobs, 1 other open issue");
  for (const { issue } of jobs) expect(text).toContain(`\n- ${issue}:`);
});

it("shep board --json names orphaned job desks even without a matching handoff", (ctx) => {
  const { repo, issues, record, desk, hc, state, ok } = shepContext(ctx);
  const app = repo("app");
  const fork = repo("fork");
  issues(app, ["app-1", "Login", "open"]);
  issues(fork, ["app-1", "Fork", "in_progress"]);
  record({ repo: app, path: `${app}.gone`, issue: "app-1", desk: "t6", space: "s1" });
  // Both terminals now report the fork, but neither session ran there.
  const sessions = join(state, "../desk-sessions");
  mkdirSync(sessions);
  for (const [address, space, cwd, pid] of [
    ["t6", "s1", `${app}.gone`, 4242],
    ["t7", "s2", `${app}.other`, 4243],
  ] as const) {
    desk(address, fork, "idle", { "bercail.issue": "app-1", "bercail.space": space });
    const file = join(hc, `${address}.json`);
    writeJson(file, { ...json(file), pid });
    writeJson(join(sessions, `${address}.json`), { address, pid, cwd });
  }
  desk("t8", `${app}.unassigned`, "idle");
  expect(JSON.parse(ok("board", "--json"))).toEqual({
    jobs: [
      { repo: join(app, ".git"), project: app, issue: "app-1", title: "Login" },
      { repo: join(fork, ".git"), project: fork, issue: "app-1", title: "Fork" },
    ],
    orphans: [
      { terminal: "t6", space: "s1", issue: "app-1", folder: `${app}.gone`, project: app },
      { terminal: "t7", space: "s2", issue: "app-1", folder: `${app}.other`, project: null },
    ],
  });
  expect(ok("board")).toContain("Fork [in_progress] · no desk");
});

it.for(["beads", "hc", "git", "discovery", "worktree"])(
  "shep board --json refuses a partial list when %s fails",
  (source, ctx) => {
    const { repo, repos, issues, desk, stub, fail } = shepContext(ctx);
    const app = repo("app");
    const docs = repo("docs");
    if (source === "discovery") mkdirSync(repos);
    else writeFileSync(repos, `${app}\n${docs}\n`);
    issues(app, ["app-1", "Login", "in_progress"]);
    issues(docs, ["docs-1", "Guide", "blocked"]);
    desk("t9", app, "working", { "bercail.issue": "app-1" });
    if (source === "beads") writeJson(join(docs, ".beads/fake/list.json"), null);
    if (source === "hc") stub("hc", "exit 1");
    if (source === "git" || source === "worktree") {
      const pattern = source === "git" ? "--git-common-dir" : "worktree*list";
      stub("git", `case "$*" in *docs*${pattern}*) exit 1 ;; esac\nPATH=\${PATH#*:} exec git "$@"`);
    }
    const said = fail("board", "--json");
    expect(said).toMatch(/^Board incomplete: UNKNOWN/m);
    expect(said, "names the cause").toMatch(/^bercail shep: ./m);
  },
);

it("shep board --json drops a handoff whose worktree lost its repo", (ctx) => {
  const { work, record, ok } = shepContext(ctx);
  const gone = join(work, "gone");
  mkdirSync(gone);
  writeFileSync(join(gone, ".git"), `gitdir: ${work}/moved/.git/worktrees/gone\n`);
  record({ path: gone, issue: "old-1" });
  expect(JSON.parse(ok("board", "--json"))).toEqual({ jobs: [] });
});

it("shep hold: board shows deskless jobs and waits for every issue without writing", (ctx) => {
  const { repo, repos, log, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  writeJson(join(app, ".beads/fake/list.json"), [
    held("app-1", "app-5", "app-6.1"),
    held("app-2", "app-5", "app-7"),
    held("app-3", "app-5", "app-8"),
    held("app-4"),
    { id: "app-5", title: "First", status: "closed" },
    { id: "app-6.1", title: "Second", status: "open" },
    { id: "app-7", title: "Third", status: "closed" },
  ]);
  const board = ok("board");
  expect(board).toMatch(/^- app-1: Slice.*held.*app-5.*app-6\.1.*shared file/m);
  expect(board).not.toMatch(/^- app-1:.*(?:ready to release|UNKNOWN)/m);
  expect(board).toMatch(/^- app-2:.*held.*app-5.*app-7.*ready to release/m);
  expect(board).toMatch(/^- app-3:.*held.*app-8.*UNKNOWN/m);
  expect(board).toMatch(/^- app-4:.*held.*UNKNOWN/m);
  expect(board.match(/ready to release/g)).toHaveLength(1);
  expect(read(log).match(/^bd .*/gm)).toEqual([expect.stringMatching(/^bd list .*--all/)]);
});

it("shep hold: only commits on the remote trunk count as landed", (ctx) => {
  const { repo, repos, git, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  const base = git(app, "rev-parse", "HEAD");
  git(app, "commit", "-q", "--allow-empty", "-m", "trunk");
  git(app, "update-ref", "refs/remotes/origin/stable", "HEAD");
  git(app, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable");
  git(app, "commit", "-q", "--allow-empty", "-m", "local only");
  const local = git(app, "rev-parse", "HEAD");
  writeJson(join(app, ".beads/fake/list.json"), [
    held("app-1", `commit:${base}`),
    held("app-2", `commit:${local}`),
    held("app-3", `commit:${"f".repeat(base.length)}`),
  ]);
  const board = ok("board");
  expect(board).toMatch(new RegExp(`^- app-1:.*held.*commit:${base}.*ready to release`, "m"));
  expect(board).toMatch(new RegExp(`^- app-2:.*held.*commit:${local}`, "m"));
  expect(board).not.toMatch(/^- app-2:.*UNKNOWN/m);
  expect(board).toMatch(/^- app-3:.*held.*UNKNOWN/m);
  expect(board.match(/ready to release/g)).toHaveLength(1);
});

it("shep hold: a local default branch does not prove the remote trunk", (ctx) => {
  const { repo, repos, git, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  git(app, "update-ref", "refs/remotes/origin/main", "HEAD");
  const sha = git(app, "rev-parse", "HEAD");
  writeJson(join(app, ".beads/fake/list.json"), [held("app-1", `commit:${sha}`)]);
  const board = ok("board");
  expect(board).toMatch(/^- app-1:.*held.*UNKNOWN/m);
  expect(board).not.toContain("ready to release");
});

it("shep hold: a shallow boundary can hide an ancestor but not the tip", (ctx) => {
  const { repo, repos, git, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  const base = git(app, "rev-parse", "HEAD");
  git(app, "commit", "-q", "--allow-empty", "-m", "tip");
  const tip = git(app, "rev-parse", "HEAD");
  git(app, "update-ref", "refs/remotes/origin/main", tip);
  git(app, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  writeFileSync(join(app, ".git/shallow"), `${tip}\n`);
  writeJson(join(app, ".beads/fake/list.json"), [held("app-1", `commit:${base}`), held("app-2", `commit:${tip}`)]);
  const board = ok("board");
  expect(board).toMatch(/^- app-1:.*held.*UNKNOWN/m);
  expect(board).toMatch(/^- app-2:.*held.*ready to release/m);
});

it("shep hold: missing reason or blockers, self and abbreviated commits cannot write", (ctx) => {
  const { repo, usage, log } = shepContext(ctx);
  const app = repo("app");
  writeJson(join(app, ".beads/fake/app-1.json"), { id: "app-1", title: "Slice", status: "open" });
  const args = ["hold", "app-1", "--repo", app, "--reason"];
  expect(usage(...args, " ", "app-2")).toMatch(/hold|reason/);
  usage(...args, "shared file");
  usage(...args, "shared file", "app-1");
  usage(...args, "shared file", "commit:abc1234");
  expect(read(log)).not.toMatch(/^bd update /m);
});

it("shep hold: brief names the hold and clearing it keeps other job metadata", (ctx) => {
  const { repo, beforeRead, ok } = shepContext(ctx);
  const app = repo("app");
  const file = join(app, ".beads/fake/app-1.json");
  const other = { owner: { branch: "login" } };
  writeJson(file, { id: "app-1", title: "Slice", status: "open", metadata: other });
  beforeRead(
    "bd",
    `if [ "$1" = update ]; then
      file="$PWD/.beads/fake/$2.json"
      [ "$#" = 4 ] || exit 2
      case "$3" in
        --metadata) jq --argjson patch "$4" '.metadata += $patch' "$file" ;;
        --unset-metadata) jq --arg key "$4" 'del(.metadata[$key])' "$file" ;;
        *) exit 2 ;;
      esac >"$file.new" && mv "$file.new" "$file"
      exit
    fi`,
  );
  const args = ["app-1", "--repo", app];
  ok("hold", ...args, "--reason", "shared file", "app-2", "app-3");
  expect(json(file).metadata).toEqual({ ...other, ...held("app-1", "app-2", "app-3").metadata });
  expect(ok("brief", ...args)).toMatch(/held.*app-2.*app-3.*shared file/);
  ok("hold", ...args, "--clear");
  expect(json(file).metadata).toEqual(other);
});

it("shep board, brief and queue read a handoff record set larger than one argument may be", (ctx) => {
  const { repo, worktree, git, issues, record, github, desk, ok } = shepContext(ctx);
  const app = repo("app");
  const path = worktree(app, "login");
  git(app, "remote", "add", "origin", "git@github.com:o/app.git");
  issues(app, ["app-1", "Fix the login", "in_progress"]);
  writeJson(join(app, ".beads/fake/app-1.json"), { id: "app-1", title: "Fix the login", status: "in_progress" });
  record({ path, branch: "login", issue: "app-1", desk: "t9" });
  // Both the records and the queue's branch list exceed Linux's 128 KiB argument limit.
  for (let i = 0; i < 700; i++) {
    const branch = `${i}-${"x".repeat(200)}`;
    record({ path: `${app}.${branch}`, branch, issue: `app-old-${i}`, desk: "t5", repo: app });
  }
  github([
    {
      number: 7,
      title: "Login PR",
      url: "u7",
      isDraft: false,
      reviewDecision: "",
      headRefName: "login",
      reviewRequests: [],
      files: [],
    },
  ]);
  desk("t9", path, "blocked", { "bercail.issue": "app-1" });
  expect(ok("board")).toContain("- app-1: Fix the login [in_progress] · desk t9 blocked · login");
  expect(ok("brief", "app-1")).toContain("desk t9 blocked · branch login");
  expect(JSON.parse(ok("queue", "--json")).items).toMatchObject([{ kind: "pr", number: 7, branch: "login" }]);
});

it("shep board and queue over 450 handoff records, 18 desks and 6 staged jobs read each desk once and at once, the repos at once, and the issues in one bd call", (ctx) => {
  const { repo, repos, worktree, issues, git, record, records, desk, barrier, beforeRead, env, log, ok } =
    shepContext(ctx);
  barrier(200); // Up to 10s, with separate meetings for the two snapshots.
  beforeRead(
    "bd",
    `case " $* " in
    *' --id '*) ;;
    ' list '*) meet repos "\${PWD##*/}" 4 || exit 1 ;;
  esac`,
  );
  beforeRead(
    "hc",
    `if [ "$1" = get ]; then
    printf 'hc get %s\\n' "$2" >>"$LOG"
    meet "desks-$MEET" "$2" 18 || exit 1
  fi`,
  );
  const paths = ["a", "b", "c", "d"].map((name) => {
    const main = repo(name);
    for (let i = 0; i < 111; i++) {
      record({ path: `${main}.gone${i}`, branch: `gone${i}`, issue: `${name}-old-${i}`, desk: "t-old", repo: main });
    }
    if (name !== "a") issues(main, [`${name}-1`, "Backlog", "open"]);
    return main;
  });
  writeFileSync(repos, `${paths.join("\n")}\n`);
  const [a, b] = paths;
  const jobs = Array.from({ length: 6 }, (_, i) => i + 1);
  issues(a, ...jobs.map((n): [string, string, string] => [`a-${n}`, `Job ${n}`, "in_progress"]));
  const reads = [];
  for (const n of jobs) {
    const id = `a-${n}`;
    const branch = `job${n}`;
    const address = `t-a-${branch}`;
    writeJson(join(a, `.beads/fake/${id}.json`), { id, title: `Job ${id}`, status: "in_progress" });
    const path = worktree(a, branch);
    writeFileSync(join(path, "notes.md"), "1\n2\n3\n");
    git(path, "add", "notes.md");
    record({ path, branch, issue: id, desk: address });
    desk(address, path, "done", { "bercail.issue": id });
    reads.push(`hc get ${address}`);
  }
  for (let n = 1; n <= 12; n++) {
    desk(`t-idle-${n}`, b, "idle");
    reads.push(`hc get t-idle-${n}`);
  }
  expect(read(records).trimEnd().split("\n")).toHaveLength(450);
  const deskReads = () =>
    read(log)
      .split("\n")
      .filter((line) => line.startsWith("hc get "))
      .sort();
  env.MEET = "board";
  const board = ok("board-snapshot");
  expect(board).toContain("~/Work/a: 6 jobs");
  expect(board).toContain("Review queue: 18 lines in 6 changes");
  expect(board).toContain("Other repos: ~/Work/b (1 open), ~/Work/c (1 open), ~/Work/d (1 open)");
  expect(deskReads()).toEqual(reads.sort());
  writeFileSync(log, "");
  env.MEET = "queue";
  const { items } = JSON.parse(ok("queue-snapshot", "--json"));
  expect(items.map(({ issue, state }: { issue: string; state: string }) => [issue, state]).sort()).toEqual(
    jobs.map((n) => [`a-${n}`, "review"]),
  );
  expect(deskReads()).toEqual(reads);
  expect(read(log).match(/^bd .*/gm)).toEqual([expect.stringMatching(/^bd list (.* )?--id /)]);
});

it("shep board checks 40 Decisions concurrently within the default budget and prints them in ledger order", (ctx) => {
  const { repo, git, state, env, barrier, beforeRead, ok } = shepContext(ctx);
  const app = repo("app");
  const moved = repo("moved");
  const offline = repo("offline");
  const base = git(moved, "rev-parse", "HEAD");
  const store = new QuestionStore(state);
  const lines = Array.from({ length: 40 }, (_, i) => {
    const worktree = i === 0 ? moved : i === 39 ? offline : app;
    const topic = `plan-${i}`;
    // Cutting the prompt at 99 UTF-16 units splits the emoji in the board's first record.
    const prompt = i === 1 ? `${"x".repeat(98)}😀?` : `Pick ${i}?`;
    store.create(topic, {}, () => ({
      kind: "planning",
      prompt,
      options: ["yes", "no"],
      origin: { event: "chat", session: "shep-1", entry: null },
      target: {
        repo: join(worktree, ".git"),
        worktree,
        issue: null,
        topic,
        desk: null,
        space: null,
        session: null,
        action: null,
        head: null,
        stagedTree: null,
        base: worktree === moved ? base : null,
        baseRef: worktree === moved ? "HEAD" : null,
      },
    }));
    return `- app: ${prompt}`;
  });
  git(moved, "commit", "-q", "--allow-empty", "-m", "advance base");
  lines[0] = "- moved: Pick 0? · stale: base changed";
  lines[39] = "- offline: Pick 39? · unavailable: policy unavailable; not checked";
  barrier();
  beforeRead(
    "node",
    `if [ "$2 $3 $4" = 'policy show --json' ]; then
      case "$5" in */offline) exit 1 ;; esac
      meet policies "\${5##*/}" 2 || exit 1
      printf '{"repo":"%s","root":"%s","policy":{}}' "$5" "$5"
      exit
    fi`,
  );
  delete env.BERCAIL_SHEP_BOARD_WAIT;
  expect(ok("board").split("\nDecisions:\n").at(-1)).toBe(lines.join("\n"));
});

it("shep board lists the ledger's pending cards under Decisions, and nothing once they are answered", (ctx) => {
  const { repo, git, checked, ok, state, env, herdr, hc, dir, log } = shepContext(ctx);
  const app = repo("app");
  const card = {
    kind: "planning",
    origin: { event: "chat", session: "shep-1", entry: null },
    repo: app,
    base: null,
    action: null,
  };
  function question(verb: string, body: object) {
    checked([...cli, "question", verb], 0, { input: JSON.stringify(body) });
  }
  question("create", {
    ...card,
    requestId: "r1",
    prompt: "Which desk first?",
    options: ["auth", "search"],
    issue: null,
    topic: "plan",
    desk: null,
  });
  expect(ok("board")).toMatch(/\nDecisions:\n- app: Which desk first\?$/);
  question("answer", { requestId: "a1", token: "Q1@1", choice: "auth", source: "panel picker" });
  expect(ok("board")).toMatch(/\nDecisions:\n- nothing$/);

  // The check can finish only once the queue has started.
  const issue = join(app, ".beads/fake/app-1");
  writeJson(`${issue}.json`, [{ id: "app-1", title: "Fix the login", status: "in_progress", labels: [] }]);
  mkdirSync(join(state, "../desk-sessions"));
  writeJson(join(state, "../desk-sessions/t5.json"), {});
  question("create", {
    ...card,
    requestId: "r2",
    prompt: "Login first?",
    options: ["yes", "no"],
    reversible: true,
    recommendation: { choice: "yes", why: "It unblocks search" },
    issue: "app-1",
    topic: "login",
    desk: "t5",
  });
  herdr(`: >"$HC_DATA/queue-read"
echo '{"spaces":[]}'`);
  const gate = join(hc, "t5.wait");
  writeFileSync(gate, join(hc, "queue-read"));
  const fresh = /\nDecisions:\n- app-1: Login first\? · two-way door: defaults to yes in \d+ min$/;
  expect(ok("board")).toMatch(fresh);
  rmSync(gate);

  // Only the panel checks the card against Beads.
  writeFileSync(`${issue}.wait`, join(dir, "never"));
  expect(ok("board")).toMatch(fresh);
  rmSync(`${issue}.wait`);
  writeFileSync(log, "");
  ok("question", "panel");
  expect(read(log)).toMatch(/^bd show app-1 --json/m);

  // A hung check cannot offer its default or hide a later card's result.
  question("create", {
    ...card,
    requestId: "r3",
    prompt: "Start search?",
    options: ["yes", "no"],
    issue: null,
    topic: "search",
    desk: null,
    base: "HEAD",
  });
  git(app, "commit", "-q", "--allow-empty", "-m", "advance base");
  writeFileSync(gate, join(dir, "never"));
  delete env.BERCAIL_SHEP_BOARD_WAIT;
  const slow = ok("board");
  const partial = "Decisions:\n- app-1: Login first? · unchecked\n- app: Start search? · stale: base changed";
  expect(slow.endsWith(`Waiting on the person:\n- nothing\n${partial}`), slow).toBe(true);
  rmSync(gate);

  writeFileSync(join(state, "questions.json"), "not json\n");
  const unknown =
    "Decisions: UNKNOWN (the ledger could not be read, or its cards checked within 4s; the Decisions panel shows them)";
  const broken = ok("board");
  expect(broken.endsWith(`\n${unknown}`), broken).toBe(true);
  env.BERCAIL_SHEP_BOARD_WAIT = "9";
  expect(ok("board")).toContain("cards checked within 4s;");
  env.BERCAIL_SHEP_BOARD_WAIT = "120";
  expect(ok("board")).toContain("cards checked within 114s;");
});

it("shep brief and board show a desk's --model from its label, or its handoff when the desk is gone", (ctx) => {
  const { repo, repos, issues, record, desk, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  issues(
    app,
    ["app-1", "Fix the login", "in_progress"],
    ["app-2", "Old job", "in_progress"],
    ["app-3", "Plain", "in_progress"],
  );
  for (const issue of json(join(app, ".beads/fake/list.json")).slice(0, 2))
    writeJson(join(app, `.beads/fake/${issue.id}.json`), issue);
  record({
    path: `${app}.login`,
    repo: app,
    branch: "login",
    issue: "app-1",
    desk: "t9",
    model: "claude-bridge/fable:low",
  });
  record({
    path: `${app}.old`,
    repo: app,
    branch: "old",
    issue: "app-2",
    desk: "t5",
    model: "claude-bridge/fable:high",
  });
  record({ path: `${app}.plain`, repo: app, branch: "plain", issue: "app-3", desk: "t4" });
  desk("t9", app, "working", { "bercail.issue": "app-1", "bercail.model": "claude-bridge/fable:high" });
  desk("t4", app, "working", { "bercail.issue": "app-3" });
  expect(ok("brief", "app-1").split("\n")).toContain(
    "desk t9 working · branch login · worktree ~/Work/app.login · model claude-bridge/fable:high",
  );
  expect(ok("brief", "app-2").split("\n")).toContain(
    "desk t5 gone · branch old · worktree ~/Work/app.old · model claude-bridge/fable:high",
  );
  const lines = ok("board").split("\n");
  expect(lines).toContain(
    "- app-1: Fix the login [in_progress] · desk t9 working · login · model claude-bridge/fable:high",
  );
  expect(lines).toContain("- app-2: Old job [in_progress] · desk t5 gone · old · model claude-bridge/fable:high");
  expect(lines).toContain("- app-3: Plain [in_progress] · desk t4 working · plain");
});

for (const source of ["terminal", "session"]) {
  it(`shep board and brief match the orphan's ${source} folder to its handoff and show the live model`, (ctx) => {
    const { repo, issues, record, desk, home, hc, state, ok } = shepContext(ctx);
    const app = repo("app");
    const path = `${app}.gone`;
    issues(app, ["app-1", "Fix the login", "in_progress"]);
    writeJson(join(app, ".beads/fake/app-1.json"), json(join(app, ".beads/fake/list.json"))[0]);
    record({ repo: app, path, issue: "app-1", desk: "t6", space: "s1", model: "old" });
    desk("t6", source === "terminal" ? path : home, "idle", {
      "bercail.issue": "app-1",
      "bercail.space": "s1",
      "bercail.model": "live",
    });
    if (source === "session") {
      const file = join(hc, "t6.json");
      writeJson(file, { ...json(file), pid: process.pid });
      mkdirSync(join(state, "../desk-sessions"));
      const stat = process.platform === "linux" ? read("/proc/self/stat") : undefined;
      writeJson(join(state, "../desk-sessions/t6.json"), {
        address: "t6",
        pid: process.pid,
        start_ticks: stat?.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19],
        cwd: path,
      });
    }
    for (const view of [ok("board"), ok("brief", "app-1")]) {
      expect(view).toContain("desk t6 idle, orphaned session");
      expect(view).toContain("folder ~/Work/app.gone is missing");
      expect(view).toContain("model live");
      expect(view).not.toMatch(
        /desk t6 gone|closed or unknown issues|model old|desk restart t6|desk t6 finished|review staged changes/,
      );
    }
  });
}

it("shep board shows an unassigned orphan, not a previous process's folder or a bare shell", (ctx) => {
  const { home, state, hc, desk, ok } = shepContext(ctx);
  const gone = join(home, "Work/gone");
  desk("t6", home, "idle");
  const pi = join(hc, "t6.json");
  writeJson(pi, { ...json(pi), pid: process.pid });
  mkdirSync(join(state, "../desk-sessions"));
  writeJson(join(state, "../desk-sessions/t6.json"), {
    address: "t6",
    pid: process.pid,
    start_ticks: "-1",
    cwd: gone,
  });
  desk("t7", gone, "idle");
  const shell = join(hc, "t7.json");
  writeJson(shell, {
    ...json(shell),
    pid: 7,
    status: null,
    reported: false,
    foreground: { name: "bash", pid: 7, argv: ["bash"] },
  });
  desk("t8", gone, "idle");
  const board = ok("board");
  expect(board).toContain("desk t8 has an orphaned session: folder ~/Work/gone is missing");
  expect(board).not.toMatch(/desk t[67]/);
});

it("update, board and brief distinguish stale desks in error, review desks, ordinary desks and orphaned sessions", (ctx) => {
  const { repo, repos, issues, desk, hc, home, state, env, checked, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  issues(
    app,
    ["app-1", "Fix the login", "in_progress"],
    ["app-2", "Review the stack", "in_progress"],
    ["app-3", "Plain", "in_progress"],
  );
  for (const issue of json(join(app, ".beads/fake/list.json")).slice(0, 2))
    writeJson(join(app, `.beads/fake/${issue.id}.json`), issue);
  desk("t9", app, "working", { "bercail.issue": "app-1", "bercail.issue_title": "Fix the login" });
  desk("t8", app, "working", {
    "bercail.issue": "app-2",
    "bercail.issue_title": "Review the stack",
    "bercail.review.session": "stack-2",
  });
  desk("t4", app, "working", { "bercail.issue": "app-3" });
  desk("t6", `${app}.gone`, "idle");
  for (const [name, pid] of [
    ["t9", 4242],
    ["t8", 4848],
    ["t4", 4343],
    ["t6", 4646],
  ] as const) {
    const file = join(hc, `${name}.json`);
    writeJson(file, { ...json(file), pid });
  }
  const extensions = join(home, ".local/share/bercail/pi/extensions");
  mkdirSync(extensions, { recursive: true });
  const guard = join(extensions, "guard.ts");
  writeFileSync(guard, "");
  utimesSync(guard, 3000, 3000);
  const proc = env.BERCAIL_PROC_DIR!;
  const ticks = Number(checked(["getconf", "CLK_TCK"]));
  function pi(pid: number, ppid: number, started: number, terminal: string) {
    const dir = join(proc, String(pid));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(proc, "stat"), "cpu 0\nbtime 1000\n");
    writeFileSync(join(dir, "comm"), "pi\n");
    writeFileSync(join(dir, "cmdline"), `pi\0-e\0${guard}\0`);
    writeFileSync(join(dir, "environ"), `HOME=${home}\0HC_TERMINAL_ID=${terminal}\0`);
    writeFileSync(join(dir, "stat"), `${pid} (pi) S ${ppid} ${"0 ".repeat(17)}${(started - 1000) * ticks}\n`);
  }
  pi(4646, 1, 2000, "t6");
  pi(4242, 1, 2000, "t9");
  pi(4848, 1, 2000, "t8");
  pi(4343, 1, 4000, "t4");
  pi(4444, 77, 2000, "t4"); // An old Pi in t4's shell, not the desk's own.
  const sessions = join(state, "../desk-sessions");
  mkdirSync(sessions);
  const record = join(sessions, "t9.json");
  // An earlier Pi's record must not make the live desk look orphaned.
  writeJson(record, { address: "t9", pid: 1234, cwd: `${app}.old` });
  const restart =
    "desk t9 may run bercail code older than what is installed; restart it: bercail desk restart t9 once it is idle";
  const reopen = "let it finish, /quit Pi there and reopen the stack";
  const report = ok("stale-code", "--report");
  const board = ok("board");
  const brief = ok("brief", "app-1").split("\n");
  const review = ok("brief", "app-2");
  expect(report).toContain(
    "desk t9 (app-1: Fix the login) is working; bercail desk restart t9 restarts it once it is idle",
  );
  expect.soft(report).toContain(`desk t8 (app-2: Review the stack) is working; ${reopen}`);
  expect.soft(review).toContain(`desk t8 may run bercail code older than what is installed; ${reopen}`);
  for (const view of [report, board, review]) expect.soft(view).not.toContain("bercail desk restart t8");
  expect(brief).toContain("desk t9 working, may run stale code · worktree ~/Work/app");
  expect(brief).toContain(restart);
  const lines = board.split("\n");
  expect(lines).toContain("- app-1: Fix the login [in_progress] · desk t9 working, may run stale code · -");
  expect(lines).toContain("- app-3: Plain [in_progress] · desk t4 working · -");
  expect(lines).toContain("- app-2: Review the stack [in_progress] · desk t8 working, may run stale code · -");
  expect(lines.filter((line) => /desk restart|reopen the stack/.test(line))).toEqual([
    `Stale code: t9: bercail desk restart <id> once idle · review t8: ${reopen}`,
  ]);
  expect(board).not.toContain("older than what is installed");
  expect(board).not.toContain("bercail desk restart t6");
  expect(lines).toContain("desk t6 has an orphaned session: folder ~/Work/app.gone is missing");

  // Restart uses the session's folder even when hc still reports a live checkout.
  writeJson(record, { address: "t9", pid: 4242, cwd: `${app}.login` });
  const orphan = ok("board");
  expect(orphan.split("\n")).toContain(`Stale code: review t8: ${reopen}`);
  expect(orphan).not.toContain("desk restart");
  for (const view of [orphan, ok("brief", "app-1")]) {
    expect(view).toContain("desk t9 working, orphaned session");
    expect(view).toContain("desk t9 has an orphaned session: folder ~/Work/app.login is missing");
    expect(view).not.toContain("bercail desk restart t9");
  }
  expect(existsSync(`${app}.login`)).toBe(false);

  writeJson(record, { address: "t9", pid: 4242, cwd: app });
  const live = join(hc, "t9.json");
  writeJson(live, { ...json(live), status: { state: "error" } });
  const stopped = ok("board");
  expect.soft(stopped).toContain("desk t9 error, may run stale code");
  for (const view of [stopped, ok("brief", "app-1"), ok("stale-code", "--report")]) {
    expect.soft(view).toContain("check the error. Never retry a safety stop");
    expect.soft(view).toContain("For auth, Shep needs your explicit pick");
    expect.soft(view).toContain("one decision follow-up to the same session");
    expect.soft(view).not.toMatch(/desk restart (?:t9|<id>)/);
  }
});

it("a process whose command line cannot be read in time holds up neither the board nor its desks", (ctx) => {
  const { repo, repos, issues, desk, env, checked, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  issues(app, ["app-1", "Fix the login", "in_progress"]);
  desk("t9", app, "working", { "bercail.issue": "app-1" });
  const dir = join(env.BERCAIL_PROC_DIR!, "4242");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "../stat"), "btime 1000\n");
  checked(["mkfifo", join(dir, "cmdline")]);
  expect(ok("board").split("\n")).toContain("- app-1: Fix the login [in_progress] · desk t9 working · -");
});

it("the job board is already readable while a slow review queue is still running", (ctx) => {
  const { hc, herdr, checked } = shepContext(ctx);
  herdr(`grep -q '^Waiting on the person:' "$HC_DATA/board" && touch "$HC_DATA/board.ready"
exit 1`);
  checked(["bash", "-c", 'exec "$@" >"$HC_DATA/board"', "bash", ...cli, "board"]);
  expect(existsSync(join(hc, "board.ready"))).toBe(true);
});
