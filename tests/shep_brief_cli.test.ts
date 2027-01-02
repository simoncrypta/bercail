import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { busyOnce } from "./bd_busy.ts";
import { briefFixture, json, shepContext, writeJson } from "./shep_context.ts";
import { read } from "./shep.ts";
import { ROOT } from "./shell.ts";

const deskLine = "desk t9 blocked · space Login_App (sp1) · branch login · worktree ~/Work/app.login";

function reportBody(out: string) {
  const lines = out.split("\n");
  const heading = lines.findIndex((line) => line.startsWith("latest report"));
  expect(heading, out).toBeGreaterThan(-1);
  return lines.slice(heading + 1).join("\n");
}

it("shep brief: the issue, its desk, the blocked desk's question, and the latest report cut to the budget", (ctx) => {
  const { brief } = briefFixture(ctx);
  // Outside the repo, only the handoff record names the checkout.
  const out = brief();
  const lines = out.split("\n");
  expect(lines.slice(0, 4)).toEqual([
    "app-1: Fix the login",
    "in_progress P1 bug · labels auth, web · repo ~/Work/app",
    deskLine,
    "desk t9 is blocked; its screen ends with:",
  ]);
  const screen = lines.filter((line) => line.startsWith("  | "));
  expect(screen).toHaveLength(15);
  expect(screen[0]).toBe("  | screen line 17");
  expect(screen.at(-1)).toBe("  | Allow git push origin main? [y/n]");
  expect(lines).toContain("(the whole screen: hc read t9 --lines 60)");
  expect(lines).toContain("latest report: comment 3 of 3, Desk at 2026-11-10 12:00 (2624 characters):");
  const report = reportBody(out);
  expect(report).toMatch(
    /^REPORT-HEAD .*\n\[… 1124 characters cut; the whole comment: bd comments app-1\]\n.* REPORT-TAIL$/s,
  );
  expect(report.length).toBeLessThanOrEqual(1500 + 70);
  expect(out).not.toMatch(/first report|bercail handoff/);
  const shorter = reportBody(brief("--budget", "300"));
  expect(shorter.length).toBeLessThanOrEqual(300 + 70);
  expect(shorter).toContain("2324 characters cut");
});

it("shep brief picks the desk's own report by its author, over a later note from Shep or a builder", (ctx) => {
  const { brief, comments, hc, terminal } = briefFixture(ctx);
  const notes = [
    { author: "shep", created_at: "2026-11-10T11:00:00Z", text: "bercail handoff: stage bstack, desk agent pi" },
    { author: "desk t9", created_at: "2026-11-10T11:30:00Z", text: "DESK-REPORT" },
    { author: "builder t3", created_at: "2026-11-10T11:40:00Z", text: "builder note" },
    { author: "shep", created_at: "2026-11-10T12:00:00Z", text: "LGTM from Simon; landing" },
  ];
  writeJson(comments, notes);
  const out = brief();
  const heading = "latest report: comment 2 of 4, desk t9 at 2026-11-10 11:30 (11 characters):";
  expect(out.split("\n")).toContain(heading);
  expect(reportBody(out)).toBe("DESK-REPORT");
  // A gone desk's record still names its report.
  rmSync(terminal);
  writeJson(join(hc, "ls.json"), { terminals: [] });
  expect(brief().split("\n")).toContain(heading);
  notes.splice(1, 1);
  writeJson(comments, notes);
  expect(brief().split("\n")).toContain("no report yet (3 comments; bd comments app-1)");
  writeJson(comments, [
    ...notes,
    { author: "autopilot t4", created_at: "2026-11-10T12:10:00Z", text: "other job" },
    { author: "desk t8", created_at: "2026-11-10T12:20:00Z", text: "other desk" },
  ]);
  expect(brief().split("\n")).toContain("no report yet (5 comments; bd comments app-1)");
});

it("shep brief reads a comment list and a handoff record larger than one argument may be", (ctx) => {
  const { brief, comments, records } = briefFixture(ctx);
  // Both inputs exceed Linux's 128 KiB limit on a single argument.
  writeFileSync(records, `${JSON.stringify({ ...json(records), note: "x".repeat(140000) })}\n`);
  writeJson(comments, [
    ...Array.from({ length: 200 }, (_, i) => ({
      author: "Desk",
      created_at: "2026-11-10T11:30:00Z",
      text: `note ${i} ${"x".repeat(1000)}`,
    })),
    { author: "desk t9", created_at: "2026-11-10T12:00:00Z", text: "LAST-REPORT" },
  ]);
  const lines = brief().split("\n");
  expect(lines).toContain(deskLine);
  expect(lines).toContain("latest report: comment 201 of 201, desk t9 at 2026-11-10 12:00 (11 characters):");
  expect(lines.at(-1)).toBe("LAST-REPORT");
});

it("shep brief: no desk or report, a desk that is gone, and an issue no known repo has", (ctx) => {
  const { dir, repo, repos, record, ok, fail } = shepContext(ctx);
  const app = repo("app");
  const fake = join(app, ".beads/fake");
  writeFileSync(repos, `${app}\n`);
  writeJson(join(fake, "app-2.json"), {
    id: "app-2",
    title: "Plan the API",
    status: "open",
    priority: 2,
    issue_type: "task",
    labels: [],
  });
  writeJson(join(fake, "app-2.comments.json"), [
    { author: "Simon", created_at: "2026-11-10T11:00:00Z", text: "bercail handoff: stage bstack" },
  ]);
  writeJson(join(fake, "app-3.json"), [{ id: "app-3", title: "Old job", status: "open", labels: [] }]);
  record({ path: `${app}.old`, repo: app, branch: "old", issue: "app-3", desk: "t5", space: "sp5" });
  expect(ok("brief", "app-2")).toBe(`app-2: Plan the API
open P2 task · repo ~/Work/app
no desk
no report yet (1 comment; bd comments app-2)`);
  expect(ok("brief", "app-3")).toBe(`app-3: Old job
open · repo ~/Work/app
desk t5 gone · space sp5 · branch old · worktree ~/Work/app.old
no report yet (0 comments; bd comments app-3)`);
  expect(fail("brief", "app-9")).toBe("bercail shep: no known repo has app-9; pass its checkout with --repo");
  expect(fail("brief", "app-2", "--repo", dir)).toContain("is not a git checkout");
  expect(fail("brief", "app 2;x")).toContain("is neither a beads id nor a trail (trail:N)");
});

function delayedShow(ctx: TestContext, delay: string) {
  const { dir, repo, stub, ok } = shepContext(ctx);
  const app = repo("app");
  writeJson(join(app, ".beads/fake/app-2.json"), { id: "app-2", title: "Plan the API", status: "open", labels: [] });
  renameSync(join(dir, "bin/bd"), join(dir, "bin/bd-now"));
  stub("bd", `if [ "$1" = show ]; then\n${delay}\nfi\nexec bd-now "$@"`);
  return ok("brief", "app-2", "--repo", app).split("\n")[0];
}

it("shep brief reports unreadable comments instead of an absent report", (ctx) => {
  const { dir, stub, fail, app } = briefFixture(ctx);
  renameSync(join(dir, "bin/bd"), join(dir, "bin/bd-now"));
  stub("bd", `if [ "$1" = comments ]; then echo '{"error":"store offline"}'; exit 1; fi\nexec bd-now "$@"`);
  expect(fail("brief", "app-1", "--repo", app)).toContain("bd comments app-1: store offline");
});

it("shep brief keeps the report when bd's workspace gate is busy once on comments", (ctx) => {
  const { dir, brief } = briefFixture(ctx);
  busyOnce(join(dir, "bin/bd"), "comments");
  expect(brief()).toContain("latest report: comment 3 of 3");
});

it("shep brief waits out a bd whose workspace gate is busy for a moment", (ctx) => {
  const first = delayedShow(
    ctx,
    `if [ ! -e "$HOME/gate-was-busy" ]; then
    : >"$HOME/gate-was-busy"
    echo '{"error":"a maintenance operation is running on this workspace; retry when it completes: workspacegate: held by another bd process: workspace gate busy"}'
    exit 1
  fi`,
  );
  expect(first).toBe("app-2: Plan the API");
});

it("shep brief waits for a bd that takes 3 seconds, as one under load does", (ctx) => {
  expect(delayedShow(ctx, "sleep 3")).toBe("app-2: Plan the API");
});

const diskFailure = 'echo "Error: failed to open database: disk I/O error" >&2\nexit 1';

it("shep brief prints bd's own error when bd fails, not that bd does not know the issue", (ctx) => {
  const { repo, stub, fail } = shepContext(ctx);
  const app = repo("app");
  stub("bd", diskFailure);
  expect(fail("brief", "app-2", "--repo", app)).toBe(
    `bd show app-2 in ${app} failed: Error: failed to open database: disk I/O error`,
  );
});

it("shep brief does not say no known repo has an issue when bd failed in one", (ctx) => {
  const { repo, repos, stub, fail } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  stub("bd", diskFailure);
  expect(fail("brief", "app-2")).toBe(`bd show app-2 in ${app} failed: Error: failed to open database: disk I/O error
bercail shep: no known repo that bd could read has app-2; pass its checkout with --repo`);
});

it("a brief identifies a failed desk scan and leaves an absent issue title blank", (ctx) => {
  const { repo, hc, ok, fail } = shepContext(ctx);
  const app = repo("app");
  writeJson(join(app, ".beads/fake/app-1.json"), { id: "app-1", title: null });
  expect(ok("brief", "app-1", "--repo", app).split("\n")[0]).toBe("app-1: ");
  writeJson(join(hc, "ls.json"), {});
  expect(fail("brief", "app-1", "--repo", app)).toBe("bercail shep: hc did not list the desks");
});

it("shep brief reads a bd that answers with no JSON as a failure, not an unknown issue", (ctx) => {
  const { repo, stub, fail } = shepContext(ctx);
  const app = repo("app");
  stub("bd", "echo broken");
  expect(fail("brief", "app-2", "--repo", app)).toBe(`bd show app-2 in ${app} failed: bd answered with no JSON`);
});

it("shep brief says bd does not know an issue only when bd answers that it has none", (ctx) => {
  const { repo, fail } = shepContext(ctx);
  const app = repo("app");
  expect(fail("brief", "app-9", "--repo", app)).toBe(
    `bercail shep: bd does not know app-9 in ${app}; pass its checkout with --repo`,
  );
});

it("brief and board keep identical issue ids tied to their original repos", (ctx) => {
  const { repo, worktree, repos, record, desk, issues, hc, ok, fail, checked } = shepContext(ctx);
  function job(name: string, address: string) {
    const app = repo(name);
    const branch = `fix-${name}`;
    const path = worktree(app, branch);
    const space = `sp${name}`;
    issues(app, ["same-1", `Job ${name}`, "in_progress"]);
    writeJson(join(app, ".beads/fake/same-1.json"), { id: "same-1", title: `Job ${name}`, status: "in_progress" });
    record({ path, branch, issue: "same-1", desk: address, space });
    desk(address, path, "working", { "bercail.issue": "same-1", "bercail.space": space });
    return app;
  }
  const a = job("a", "t9");
  const b = job("b", "t8");
  writeFileSync(repos, `${a}\n${b}\n`);
  expect(fail("brief", "same-1")).toContain("more than one repo");
  const brief = ok("brief", "same-1", "--repo", a);
  expect(brief).toContain("desk t9");
  expect(brief).not.toContain("desk t8");
  expect(brief).toContain("fix-a");
  const board = ok("board");
  expect(board).toMatch(/Job a.*desk t9.*fix-a/);
  expect(board).toMatch(/Job b.*desk t8.*fix-b/);

  // Run the board's command, including the quoting around the checkout.
  function suggestedBrief() {
    const out = ok("board");
    const command = out.match(/desk t9 is blocked; (.*) shows what it asks/)?.[1];
    expect(command, out).toBe(`bercail shep brief same-1 --repo '${a}'`);
    return checked(["bash", "-c", `"$ROOT/bin/"${command}`]);
  }
  const t9 = join(hc, "t9.json");
  writeJson(t9, { ...json(t9), status: { app: "pi", state: "done" } });
  expect(ok("board")).toContain("- same-1: desk t9 finished; read the report and review staged changes");
  writeJson(t9, { ...json(t9), status: { app: "pi", state: "blocked" } });
  const blocked = suggestedBrief();
  expect(blocked).toContain("desk t9 blocked");
  expect(blocked).toContain("fix-a");
  // Even with b's desk gone and issue closed, its handoff still names same-1.
  issues(b, ["same-1", "Job b", "closed"]);
  rmSync(join(hc, "t8.json"));
  const ls = join(hc, "ls.json");
  writeJson(ls, { terminals: json(ls).terminals.filter((t: { address: string }) => t.address !== "t8") });
  expect(suggestedBrief()).toContain("desk t9 blocked");
});

it("a v0.17 request ledger no longer keeps a closed issue on the board, the queue or the brief", (ctx) => {
  const { repo, worktree, repos, git, record, stub, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  const old = worktree(app, "old");
  writeFileSync(join(old, "notes.md"), "1\n2\n");
  git(old, "add", "notes.md");
  record({ path: old, branch: "old", issue: "app-3", desk: "t5" });
  const request = {
    id: "amend2",
    outcome: "publish",
    authoring: "gt m -a",
    status: "queued",
    next: "Original desk processes this work",
  };
  const issue = {
    id: "app-3",
    title: "Old job",
    status: "closed",
    labels: [],
    metadata: { bercail_task: { requests: [request] } },
  };
  writeJson(join(app, ".beads/fake/app-3.json"), issue);
  writeJson(join(app, ".beads/fake/list.json"), [issue]);
  // The old handoff also has an open PR on its branch.
  git(app, "remote", "add", "origin", "git@github.com:o/app.git");
  stub(
    "gh",
    `printf 'gh %s in %s\\n' "$*" "$PWD" >>"$LOG"
    case "$1 $2" in
    "api user") echo simon ;;
    "pr list") echo '[{"number":15,"title":"Old job PR","url":"https://github.com/o/app/pull/15","isDraft":false,"reviewDecision":"","headRefName":"old","reviewRequests":[],"files":[{"path":"x.md","additions":3,"deletions":0}]}]' ;;
    *) exit 2 ;;
  esac`,
  );
  const { items } = JSON.parse(ok("queue", "--repo", app, "--json"));
  expect(items).toContainEqual(expect.objectContaining({ issue: "app-3", title: "Old job", state: "unknown" }));
  expect(items).toContainEqual(expect.objectContaining({ kind: "pr", number: 15 }));
  expect(items).not.toContainEqual(expect.objectContaining({ state: "outstanding" }));
  expect(ok("brief", "app-3", "--repo", app)).not.toMatch(/amend2|request/);
  expect(ok("board")).not.toMatch(/amend2|requested work remains/);
});

const job = [join(ROOT, "bin/bercail"), "desk", "job", "t9"];
const stdout = ["bash", "-c", 'exec "$@" 2>"$HC_DATA/err"', "bash", ...job];

it("desk job reads the named desk's request, report and staged counts in a shared repo", (ctx) => {
  const { app, wt, issue, comments, record, worktree, desk, git, checked } = briefFixture(ctx);
  const pay = worktree(app, "pay");
  record({ path: pay, branch: "pay", issue: "app-2", desk: "t8", space: "sp2", repo: app });
  writeJson(join(app, ".beads/fake/app-2.json"), { id: "app-2", title: "Ship pay", status: "open" });
  desk("t8", pay, "working", { "bercail.issue": "app-2", "bercail.space": "sp2" });
  writeJson(issue, {
    id: "app-1",
    title: "Fix the login",
    description: "Fix the\nlogin form\n\nKeep layout",
    status: "in_progress",
    metadata: { bercail_task: { token: "META-SECRET" } },
  });
  writeJson(comments, [
    { author: "shep", created_at: "2026-11-10T11:00:00Z", text: "bercail handoff: stage bstack" },
    { author: "desk t9", created_at: "2026-11-10T11:30:00Z", text: "first report" },
    { author: "desk t9", created_at: "2026-11-10T12:00:00Z", text: "latest line one\nlatest line two" },
    { author: "shep", created_at: "2026-11-10T12:10:00Z", text: "later shep" },
    { author: "builder t9", text: "same address, wrong role" },
    { author: "autopilot t8", text: "other desk" },
    { author: "desk t9", created_at: "2026-11-10T12:30:00Z", text: "bercail handoff: later" },
  ]);
  mkdirSync(join(wt, ".bercail"), { recursive: true });
  writeFileSync(join(wt, ".bercail/policy.toml"), "# review this\n");
  writeFileSync(join(wt, "login.txt"), "a\nb\n");
  writeFileSync(join(wt, "package-lock.json"), "{\n}\n");
  git(wt, "add", "login.txt", ".bercail/policy.toml", "package-lock.json");
  writeFileSync(join(pay, "other.txt"), "1\n2\n3\n4\n");
  git(pay, "add", "other.txt");
  writeFileSync(join(app, "main.txt"), "m\n");
  git(app, "add", "main.txt");
  const out = checked(job, 0, { env: { GIT_INDEX_FILE: join(app, ".git/index") } });
  expect(JSON.parse(out)).toMatchObject({
    desk: "t9",
    space: "sp1",
    repo: app,
    worktree: wt,
    issue: "app-1",
    state: "blocked",
    title: "Fix the login",
    request: "Fix the\nlogin form\n\nKeep layout",
    url: null,
    report: "latest line one\nlatest line two",
    reportedAt: "2026-11-10T12:00:00Z",
    overview: { tree: git(wt, "write-tree"), description: null, reportCurrent: false, unstaged: false },
    staged: { files: 2, lines: 3, leftOut: 1, highStakes: [".bercail/policy.toml"], review: "required" },
  });
  expect(out).not.toMatch(/META-SECRET|screen line|Allow git push|bercail handoff/);
});

it("desk job splits staged lines and suggests the three largest counted code paths", (ctx) => {
  const { wt, checked, git } = briefFixture(ctx);
  for (const dir of ["tests", "docs"]) mkdirSync(join(wt, dir));
  writeFileSync(join(wt, ".gitattributes"), "generated.ts linguist-generated\n");
  const code = { "c.ts": 2, "b.ts": 2, "a.ts": 2, "z.ts": 3 };
  const tests = { "tests/data": 5, "a.test.ts": 6, "a.spec.js": 7 };
  const docs = { "docs/page": 3, "README.md": 4 };
  const paths = { ...code, ...tests, ...docs, "package-lock.json": 8, "generated.ts": 9 };
  for (const [path, lines] of Object.entries(paths)) writeFileSync(join(wt, path), "x\n".repeat(lines));
  writeFileSync(join(wt, "binary"), "\0");
  git(wt, "add", "binary", ...Object.keys(paths));
  expect(JSON.parse(checked(job)).staged).toMatchObject({
    files: 9,
    lines: 34,
    leftOut: 3,
    split: {
      code: { files: 4, lines: 9 },
      tests: { files: 3, lines: 18 },
      docs: { files: 2, lines: 7 },
      generated: { files: 1, lines: 9 },
      other: { files: 2, lines: 8 },
    },
    readFirst: [
      { path: "z.ts", lines: 3 },
      { path: "a.ts", lines: 2 },
      { path: "b.ts", lines: 2 },
    ],
  });
});

const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;

it("desk job shows only consecutive choices with costs at the current report footer", (ctx) => {
  const { wt, comments, checked, git } = briefFixture(ctx);
  writeFileSync(join(wt, "login"), "first");
  git(wt, "add", "login");
  const stamp = `Review-Tree: ${git(wt, "write-tree")}`;
  const choices = (body: string, tree = stamp) => {
    const text = `${body}\n${tree}\nDecision-Reply: Q3@1 ${"a".repeat(64)}\n`;
    writeJson(comments, [{ author: "desk t9", text }]);
    return JSON.parse(checked(job)).overview.choices;
  };
  const line = "Desk-Choice: Cache | Cost: Memory";
  const last = "Desk-Choice: Wait | Cost: Time";
  expect(choices(`${line}\n${line}\n${last}\n${line}`)).toEqual([
    { choice: "Cache", cost: "Memory" },
    { choice: "Wait", cost: "Time" },
    { choice: "Cache", cost: "Memory" },
  ]);
  expect(choices(line, `Review-Tree: ${"0".repeat(40)}`)).toBeUndefined();
  for (const body of [
    fence(line),
    `${line}\nOther`,
    `~~~\n${line}`,
    "Desk-Choice:  | Cost: X",
    "Desk-Choice: X | Cost:  ",
    line.padEnd(101, "x"),
  ]) {
    expect(choices(body), body).toBeUndefined();
  }
});

it("desk job binds the description and the last report to the staged tree, not unstaged edits", (ctx) => {
  const { wt, comments, checked, git, beforeRead } = briefFixture(ctx);
  const overview = () => JSON.parse(checked(job)).overview;
  expect(overview()).toBeNull();
  writeFileSync(join(wt, "login"), "first");
  expect(overview()).toMatchObject({ unstaged: true, description: null, reportCurrent: false });
  git(wt, "add", "login");
  const tree = git(wt, "write-tree");
  const stamp = `Review-Tree: ${tree}`;
  const report = (text: string) => writeJson(comments, [{ author: "desk t9", text }]);
  const file = join(wt, ".bercail/description.md");
  mkdirSync(join(wt, ".bercail"));
  const description = `---\ntitle: "Café"\ntree: ${tree}\n---\n\nRésumé.\n`;
  writeFileSync(file, description);
  report(`${fence("graph TD\nA --> B")}\n${stamp}\nDecision-Reply: Q3@1 ${"a".repeat(64)}\n`);
  expect(overview()).toEqual({
    tree,
    description: { title: "Café", body: "Résumé." },
    reportCurrent: true,
    unstaged: true,
  });
  writeFileSync(file, description.replace("title:", `base: ${tree}\ntitle:`));
  expect(overview().description).toBe("stale");
  writeFileSync(file, description.replace("title:", `tree: ${tree}\ntitle:`));
  for (const text of [`${stamp}\n${stamp}`, `${stamp}\nMore`, `~~~~md\n~~~\n${stamp}`, stamp.slice(0, -1)]) {
    report(text);
    expect(overview(), text).toMatchObject({ description: "stale", reportCurrent: false });
  }
  writeFileSync(file, description);
  report(stamp);
  expect(overview().reportCurrent).toBe(true);
  writeFileSync(join(wt, "login"), "second");
  beforeRead("bd", `if [ "$1" = comments ]; then git -C "${wt}" add login; fi`);
  expect(overview()).toMatchObject({ tree: null, description: "stale", reportCurrent: false });
  expect(overview()).toMatchObject({ tree: git(wt, "write-tree"), description: "stale", reportCurrent: false });
});

it("desk job accepts the description stamped against the trunk side of a staged merge", (ctx) => {
  const { wt, app, checked, git } = briefFixture(ctx);
  git(wt, "commit", "--allow-empty", "-m", "desk");
  writeFileSync(join(app, "notes"), "trunk");
  git(app, "add", "notes");
  git(app, "commit", "-m", "notes");
  git(wt, "merge", "--no-commit", "--no-ff", "main");
  writeFileSync(join(wt, "login"), "first");
  git(wt, "add", "login");
  mkdirSync(join(wt, ".bercail"));
  writeFileSync(join(wt, ".bercail/description.md"), "---\ntitle: Add login\n---\nAllow sign-in.\n");
  const tree = git(wt, "write-tree");
  const checks = [{ kind: "test", command: "login", exit_code: 0, evidence: "passed" }];
  writeJson(join(wt, ".bercail/validate.json"), { tree, checks });
  for (const action of ["stamp", "check"]) checked([join(ROOT, "bin/bercail"), "describe", action], 0, { cwd: wt });
  expect(read(join(wt, ".bercail/description.md"))).toContain(`\nbase: ${git(app, "rev-parse", "main")}\n`);
  expect(JSON.parse(checked(job)).overview.description).toMatchObject({ title: "Add login" });
});

it("desk job never presents committed work as the pending edit or a clean checkout as ready", (ctx) => {
  const { wt, comments, checked, git, beforeRead } = briefFixture(ctx);
  writeFileSync(join(wt, "login"), "first");
  git(wt, "add", "login");
  const tree = git(wt, "write-tree");
  git(wt, "commit", "-m", "done");
  writeFileSync(join(wt, "login"), "second");
  writeJson(comments, [{ author: "desk t9", text: `Review-Tree: ${tree}` }]);
  mkdirSync(join(wt, ".bercail"));
  writeFileSync(join(wt, ".bercail/description.md"), `---\ntitle: Old\ntree: ${tree}\n---\nOld`);
  const overview = () => JSON.parse(checked(job)).overview;
  expect(overview()).toMatchObject({ tree: null, description: "stale", reportCurrent: false });
  rmSync(join(wt, ".bercail/description.md"));
  git(wt, "add", "login");
  beforeRead("bd", `if [ "$1" = comments ]; then git -C "${wt}" restore --source=HEAD --staged --worktree login; fi`);
  expect(overview()).toBeNull();
});

it("desk job splits fenced charts in place and filters controls and links without changing the request", (ctx) => {
  const { issue, checked } = briefFixture(ctx);
  const source = "stateDiagram-v2\nA --> B: café";
  const filtered = fence(`${source}; cl\u001bick A "url"\nli\u0085nk A "url"`);
  // A longer closing fence must not swallow the prose or the next chart.
  const before = "~~~text\nA literal delimiter:\n```\n~~~\nBefore\n";
  const description = `${before}${filtered}\`\nBetween\n${fence(source)}\nAfter`;
  writeJson(issue, { id: "app-1", title: "Login", description });
  const result = JSON.parse(checked(job));
  expect(result.request).toBe(description);
  const chart = { source, width: expect.any(Number), art: expect.any(Array), transitions: ["A --> B: café"] };
  expect(result.requestBlocks).toEqual([before, chart, "\nBetween\n", chart, "\nAfter"]);
  expect(result.requestBlocks[1].art).toContainEqual({ role: "edgeLabel", text: expect.stringContaining("café") });
  expect(result).not.toHaveProperty("reportBlocks");
});

it("desk job lists transitions under overlapping labels, including a missing duplicate and its alias", (ctx) => {
  const { comments, checked } = briefFixture(ctx);
  const sample = `stateDiagram-v2
    direction TB
    Reviewing --> Reviewing: save progress
    Reviewing --> Gate: OpenAI safety stop
    Gate --> Stop: not eligible
    Gate --> Handoff: win one try
    Handoff --> Stop: launch uncertain
    Handoff --> Continue: matching notes
    Handoff --> FullReview: unusable notes
    Continue --> Check: report or stop
    FullReview --> Check: report or stop
    Check --> Verdict: complete and same
    Check --> Stop: incomplete or drift`;
  const repeated = 'stateDiagram-v2\nstate "Start Here" as A\nA --> B: repeated\nA --> C: repeated';
  const longName = `${"VeryLong".repeat(15)} --> End`;
  const text = `${fence(sample)}\nThen\n${fence(repeated)}\n${fence(`stateDiagram-v2\n${longName}`)}`;
  writeJson(comments, [{ author: "desk t9", text }]);
  expect(JSON.parse(checked(job))).toMatchObject({
    report: text,
    reportBlocks: [
      { art: expect.any(Array), transitions: sample.split("\n    ").slice(2) },
      "\nThen\n",
      { art: expect.any(Array), transitions: repeated.split("\n").slice(1) },
      "\n",
      { art: expect.any(Array), transitions: [longName] },
    ],
  });
});

it("desk job keeps unsupported, partially parsed or oversized charts as filtered source", (ctx) => {
  const { issue, comments, checked } = briefFixture(ctx);
  writeJson(issue, { id: "app-1", title: "Login", description: "Use ```mermaid\nA --> B\n```" });
  const sources = [
    "gantt\ntitle Plan",
    "stateDiagram-v2\nA --> B\ninvalid statement",
    `graph TD\nA[${"x".repeat(4096)}]`,
  ];
  writeJson(comments, [{ author: "desk t9", text: sources.map((s) => fence(`${s}\nclick A "url"`)).join("\n") }]);
  const result = JSON.parse(checked(job));
  expect(result).not.toHaveProperty("requestBlocks");
  const [unsupported, partial, oversized] = sources.map((source) => ({ source }));
  expect(result.reportBlocks).toEqual([unsupported, "\n", partial, "\n", oversized]);
});

it("desk job withholds the snapshot if the desk changes while reading comments", (ctx) => {
  const { stub, checked, terminal, records, env } = briefFixture(ctx);
  env.RECORDS = records;
  stub(
    "bd",
    `case $1 in
    show) cat .beads/fake/app-1.json ;;
    comments)
      jq '.labels["bercail.issue"]="app-2"' "$HC_DATA/t9.json" >"$HC_DATA/next"
      mv "$HC_DATA/next" "$HC_DATA/t9.json"
      jq -c '.issue="app-2"' "$RECORDS" >"$RECORDS.next"
      mv "$RECORDS.next" "$RECORDS"
      echo '[]' ;;
  esac`,
  );
  expect(checked(stdout, 1)).toBe("");
  expect(json(terminal).labels["bercail.issue"]).toBe("app-2");
  expect(json(records).issue).toBe("app-2");
});

it("desk job refuses two live desks in one space or a superseded handoff", (ctx) => {
  const { app, wt, worktree, desk, record, checked, hc, stub } = briefFixture(ctx);
  stub(
    "hc",
    `case $1 in
    get) cat "$HC_DATA/$2.json" ;;
    ls) case "$*" in
      *bercail.issue=app-1) jq '.terminals |= map(select(.address == "t9"))' "$HC_DATA/ls.json" ;;
      *bercail.space=sp1|*bercail.role=agent) cat "$HC_DATA/ls.json" ;;
      *) echo '{"terminals":[]}' ;;
    esac ;;
    *) exit 2 ;;
  esac`,
  );
  desk("t8", worktree(app, "pay"), "working", { "bercail.issue": "app-2", "bercail.space": "sp1" });
  expect(checked(stdout, 1)).toBe("");
  writeJson(join(hc, "ls.json"), { terminals: [{ address: "t9", cwd: wt, state: "live" }] });
  record({ path: wt, branch: "login", issue: "app-2", desk: "t8", space: "sp1", repo: app });
  expect(checked(stdout, 1)).toBe("");
});

it("desk job stops a stalled tracker before its own ten-second timeout", (ctx) => {
  const { checked, stub, hc } = briefFixture(ctx);
  stub("bd", `trap '' TERM; sleep 30 & echo $! >"$HC_DATA/helper"; wait`);
  expect(checked(stdout, 1)).toBe("");
  expect(read(join(hc, "err"))).toContain("five seconds");
  const pid = Number(read(join(hc, "helper")));
  expect(() => process.kill(pid, 0)).toThrow();
});

it("desk job keeps the request but reports no count if Git cannot classify staged files", (ctx) => {
  const { checked, stub, git, wt } = briefFixture(ctx);
  writeFileSync(join(wt, "login.txt"), "a\n");
  git(wt, "add", "login.txt");
  stub("git", `case "$*" in *check-attr*) exit 1 ;; esac\nPATH=\${PATH#*:} exec git "$@"`);
  expect(JSON.parse(checked(job))).toMatchObject({ issue: "app-1", staged: null, report: null });
});
