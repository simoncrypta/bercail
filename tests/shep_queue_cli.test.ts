import { copyFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigProvider, Effect } from "effect";
import { expect, it, type TestContext } from "vite-plus/test";
import { routineQueueWait } from "../src/routineReady.ts";
import { cli, read } from "./shep.ts";
import { json, shepContext, writeJson } from "./shep_context.ts";
import { ROOT } from "./shell.ts";

function lines(path: string, count: number) {
  writeFileSync(path, Array.from({ length: count }, (_, i) => `${i + 1}\n`).join(""));
}

function queueContext(ctx: TestContext) {
  const shell = shepContext(ctx);
  const { checked, git } = shell;
  function policy(path: string, high: string, budget: number) {
    mkdirSync(join(path, ".bercail"));
    writeFileSync(join(path, ".bercail/policy.toml"), `high_stakes = ["${high}"]\nreview_budget = ${budget}\n`);
    git(path, "add", ".bercail/policy.toml");
    git(path, "commit", "-qm", "policy");
  }
  // The queue sorts by index mtime. Keep files older so git status won't rewrite it.
  function stageAt(path: string, at: number) {
    checked([
      "find",
      path,
      "-name",
      ".git",
      "-prune",
      "-o",
      "-type",
      "f",
      "-exec",
      "touch",
      "-d",
      `@${at - 60}`,
      "{}",
      "+",
    ]);
    git(path, "add", "-A");
    utimesSync(git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"), at, at);
  }
  return { ...shell, policy, stageAt };
}

// export is done, old is gone with staged work on a closed issue, busy is still working.
function queueFixture(ctx: TestContext) {
  const shell = queueContext(ctx);
  const { repo, repos, git, issues, policy, worktree, stageAt, record, desk, github } = shell;
  const app = repo("app");
  const docs = repo("docs");
  git(app, "remote", "add", "origin", "git@github.com:o/app.git");
  policy(app, "lib/*.sh", 10);
  writeFileSync(repos, `${app}\n${docs}\n`);
  issues(
    app,
    ["app-2", "Add the export", "in_progress"],
    ["app-3", "Old job", "closed"],
    ["app-4", "Still going", "in_progress"],
  );
  for (const issue of json(join(app, ".beads/fake/list.json")).slice(0, 2))
    writeJson(join(app, `.beads/fake/${issue.id}.json`), issue);
  const wt = worktree(app, "export");
  const old = worktree(app, "old");
  const busy = worktree(app, "busy");
  mkdirSync(join(wt, "lib"));
  lines(join(wt, "lib/a.sh"), 6);
  lines(join(wt, "yarn.lock"), 40);
  stageAt(wt, 1700000000);
  lines(join(old, "notes.md"), 2);
  stageAt(old, 1700000001);
  lines(join(busy, "wip.md"), 3);
  git(busy, "add", "wip.md");
  record({ path: wt, branch: "export", issue: "app-2", desk: "t8" });
  record({ path: old, branch: "old", issue: "app-3", desk: "t5" });
  record({ path: busy, branch: "busy", issue: "app-4", desk: "t4" });
  desk("t8", wt, "done", { "bercail.issue": "app-2", "bercail.issue_title": "Add the export" });
  desk("t4", busy, "working", { "bercail.issue": "app-4" });
  // Only the review request for simon and the old handoff's PR should count.
  const pr = { isDraft: false, reviewDecision: "", reviewRequests: [], files: [] };
  const prs = github([
    {
      ...pr,
      number: 12,
      title: "Teammate fix",
      url: "https://github.com/o/app/pull/12",
      reviewDecision: "REVIEW_REQUIRED",
      headRefName: "fix",
      reviewRequests: [{ login: "simon" }],
      files: [
        { path: "a.go", additions: 3, deletions: 1 },
        { path: "go.sum", additions: 90, deletions: 0 },
      ],
    },
    {
      ...pr,
      number: 13,
      title: "Draft",
      url: "u13",
      isDraft: true,
      headRefName: "d",
      reviewRequests: [{ login: "simon" }],
    },
    { ...pr, number: 14, title: "Approved", url: "u14", reviewDecision: "APPROVED", headRefName: "export" },
    {
      ...pr,
      number: 15,
      title: "Old job PR",
      url: "https://github.com/o/app/pull/15",
      headRefName: "old",
      files: [{ path: "x.md", additions: 3, deletions: 0 }],
    },
    { ...pr, number: 16, title: "Theirs", url: "u16", headRefName: "theirs", reviewRequests: [{ login: "ana" }] },
  ]);
  function empty() {
    git(wt, "reset", "-q");
    git(old, "reset", "-q");
    writeJson(prs, []);
  }
  return { ...shell, app, docs, wt, empty };
}

it("shep queue: staged work no desk is still on and PRs that wait on the person, their size and stakes, against the repo's review budget", (ctx) => {
  const { wt, docs, ok, log } = queueFixture(ctx);
  expect(ok("queue", "--repo", wt)).toBe(`Review queue: 15 lines in 4 changes
~/Work/app: 15 of 10 lines, over its review budget
- app-2: Add the export · 6 lines staged in 1 file · stakes high, needs the person's LGTM · describe check fails: no .bercail/description.md: run /validate · ~/Work/app.export
- app-3: Old job · 2 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · state unknown: issue closed but staged changes remain; custody/outcome unproven · ~/Work/app.old
- PR #12: Teammate fix · 4 lines · https://github.com/o/app/pull/12
- PR #15: Old job PR · 3 lines · https://github.com/o/app/pull/15
~/Work/app is over its review budget: 15 lines wait on the person, the budget is 10. Report it; accepted work is not held for review budget.`);
  expect(
    read(log)
      .split("\n")
      .filter((line) => line.startsWith("gh ") && line.endsWith(` in ${docs}`)),
  ).toEqual([]);
});

it("shep queue: a repo within its budget, and nothing waiting", (ctx) => {
  const { app, docs, ok, empty } = queueFixture(ctx);
  expect(ok("queue", "--repo", docs)).toMatch(
    /^Review queue: nothing waits on the person\..*\n~\/Work\/docs: 0 of 1000 lines wait on the person; a new desk fits its review budget\.$/s,
  );
  empty();
  expect(ok("queue", "--repo", app)).toBe(`Review queue: nothing waits on the person.
~/Work/app: 0 of 10 lines wait on the person; a new desk fits its review budget.`);
});

it("shep board ends with the review queue, and leaves it out when nothing waits", (ctx) => {
  const { ok, empty } = queueFixture(ctx);
  expect(ok("board")).toMatch(
    /\nWaiting on the person:\n.*\nReview queue: 15 lines in 4 changes\n~\/Work\/app: 15 of 10 lines, over its review budget\n- app-2: /s,
  );
  empty();
  expect(ok("board")).not.toContain("Review queue");
});

function webFixture(ctx: TestContext) {
  const shell = queueContext(ctx);
  const { repo, worktree, record, stageAt } = shell;
  const web = repo("web");
  function staged(branch: string, count: number, at: number) {
    const path = worktree(web, branch);
    lines(join(path, `${branch}.md`), count);
    stageAt(path, at);
    return path;
  }
  function issue(n: number, status: string, type?: string) {
    const id = `web-${n}`;
    const dependencies = type ? [{ issue_id: id, depends_on_id: "web-5", type }] : null;
    writeJson(join(web, `.beads/fake/${id}.json`), { id, title: `Job ${id}`, status, dependencies });
  }
  function handoff(branch: string, n: number, desk = `t${n}`, space?: string) {
    record({ path: `${web}.${branch}`, branch, issue: `web-${n}`, desk, space });
  }
  return { ...shell, web, staged, issue, handoff };
}

it("shep queue --json: each staged worktree's state from beads and the handoff records; only review, LGTM and unknown count; an unknown one keeps its LGTM", (ctx) => {
  const { web, repos, policy, issues, staged, issue, worktree, stageAt, handoff, desk, ok } = webFixture(ctx);
  policy(web, "ops/*", 100);
  writeFileSync(repos, `${web}\n`);
  issues(
    web,
    ["web-1", "Job web-1", "in_progress"],
    ["web-5", "Job web-5", "open"],
    ["web-6", "Job web-6", "in_progress"],
    ["web-8", "Job web-8", "open"],
  );
  const one = staged("one", 1, 1700000500);
  mkdirSync(join(one, "ops"));
  lines(join(one, "ops/deploy"), 4);
  stageAt(one, 1700000500);
  issue(1, "in_progress");
  staged("two", 20, 1700000100);
  issue(2, "closed", "supersedes");
  staged("three", 30, 1700000200);
  issue(3, "closed", "duplicates");
  staged("four", 40, 1700000300);
  issue(4, "closed");
  // web-6 moved, but the old desk still sits idle. web-7 has no answer from bd.
  const old = staged("old", 60, 1700000050);
  const fresh = worktree(web, "new");
  issue(6, "in_progress");
  const seven = worktree(web, "seven");
  lines(join(seven, "seven.md"), 7);
  mkdirSync(join(seven, "ops"));
  lines(join(seven, "ops/run"), 3);
  stageAt(seven, 1700000400);
  staged("eight", 8, 1700000600);
  issue(8, "open");
  const mine = staged("mine", 9, 1700000000);
  handoff("one", 1, "t1", "sp1");
  handoff("two", 2);
  handoff("three", 3);
  handoff("four", 4);
  handoff("old", 6, "t5");
  handoff("new", 6);
  handoff("seven", 7);
  handoff("eight", 8);
  desk("t5", old, "idle", { "bercail.issue": "web-6", "bercail.space": "sp5" });
  desk("t9", mine, "done", { "bercail.space": "sp9" });

  const result = JSON.parse(ok("queue", "--json"));
  expect(result.schema).toBe("bercail.queue/v1");
  expect(result.at).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:]{8}Z$/);
  // Counted first, the longest waiting first; then what doesn't count.
  expect(result.items).toMatchObject([
    { issue: null, path: mine, state: "review", counts: true, by: null, space: "sp9", since: "2023-11-14T22:13:20Z" },
    {
      issue: "web-4",
      title: "Job web-4",
      state: "unknown",
      counts: true,
      by: null,
      space: null,
      since: "2023-11-14T22:18:20Z",
    },
    { issue: "web-7", state: "unknown", counts: true, by: null, space: null, since: "2023-11-14T22:20:00Z" },
    {
      issue: "web-1",
      title: "Job web-1",
      state: "lgtm",
      counts: true,
      by: null,
      space: "sp1",
      since: "2023-11-14T22:21:40Z",
    },
    { issue: "web-8", state: "review", counts: true, by: null, space: null, since: "2023-11-14T22:23:20Z" },
    { issue: "web-6", state: "superseded", counts: false, by: fresh, space: "sp5", since: "2023-11-14T22:14:10Z" },
    { issue: "web-2", state: "superseded", counts: false, by: "web-5", space: null, since: "2023-11-14T22:15:00Z" },
    { issue: "web-3", state: "superseded", counts: false, by: "web-5", space: null, since: "2023-11-14T22:16:40Z" },
  ]);
  expect(result.repos).toEqual([{ path: web, lines: 72, changes: 5, budget: 100, over: false }]);
  expect(ok("queue")).toBe(`Review queue: 72 lines in 5 changes
~/Work/web: 72 of 100 lines
- ~/Work/web.mine · 9 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate
- web-4: Job web-4 · 40 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · state unknown: issue closed but staged changes remain; custody/outcome unproven · ~/Work/web.four
- web-7 · 10 lines staged in 2 files · stakes high, needs the person's LGTM · describe check fails: no .bercail/description.md: run /validate · state unknown: bd does not answer for web-7 · ~/Work/web.seven
- web-1: Job web-1 · 5 lines staged in 2 files · stakes high, needs the person's LGTM · describe check fails: no .bercail/description.md: run /validate · ~/Work/web.one
- web-8: Job web-8 · 8 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · ~/Work/web.eight
- not counted: web-6: Job web-6 · 60 lines staged in 1 file · stakes low · its job moved to another worktree (~/Work/web.new) · ~/Work/web.old
- not counted: web-2: Job web-2 · 20 lines staged in 1 file · stakes low · superseded by web-5 · ~/Work/web.two
- not counted: web-3: Job web-3 · 30 lines staged in 1 file · stakes low · a duplicate of web-5 · ~/Work/web.three`);
});

it("shep queue: a job recorded by a short id, which bd show resolves and bd list --id leaves out, keeps its state", (ctx) => {
  const { web, repos, staged, handoff, stub, ok } = webFixture(ctx);
  writeFileSync(repos, `${web}\n`);
  staged("one", 10, 1700000000);
  staged("two", 20, 1700000100);
  handoff("one", 1);
  handoff("two", 2);
  stub(
    "bd",
    `case "$1 $2" in
    'list '*) echo '[{"id":"web-1","title":"Job web-1","status":"in_progress"}]' ;;
    'show web-2') echo '[{"id":"web-2abc","title":"Job web-2abc","status":"closed","dependencies":[{"id":"web-5","dependency_type":"supersedes"}]}]' ;;
    *) exit 1 ;;
  esac`,
  );
  expect(JSON.parse(ok("queue", "--json")).items).toMatchObject([
    { issue: "web-1", state: "review", by: null },
    { issue: "web-2", state: "superseded", by: "web-5" },
  ]);
});

it("shep queue: a closed issue with staged work is unknown custody, never an automatic cleanup candidate", (ctx) => {
  const { web, repos, staged, issue, handoff, ok } = webFixture(ctx);
  writeFileSync(repos, `${web}\n`);
  staged("four", 4, 1700000300);
  issue(4, "closed");
  handoff("four", 4);
  expect(ok("queue", "--repo", web)).toBe(`Review queue: 4 lines in 1 change
~/Work/web: 4 of 1000 lines
- web-4: Job web-4 · 4 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · state unknown: issue closed but staged changes remain; custody/outcome unproven · ~/Work/web.four
~/Work/web: 4 of 1000 lines wait on the person; a new desk fits its review budget.`);
});

function spacesFixture(ctx: TestContext) {
  const shell = webFixture(ctx);
  const { web, repos, issues, staged, issue, handoff, desk, home, hc, herdr } = shell;
  writeFileSync(repos, `${web}\n`);
  issues(web, ...[1, 2, 3, 4].map((n): [string, string, string] => [`web-${n}`, `Job web-${n}`, "in_progress"]));
  staged("spaced", 3, 1700000100);
  const folder = staged("folder", 4, 1700000200);
  const term = staged("term", 2, 1700000300);
  const gone = staged("gone", 5, 1700000400);
  for (let n = 1; n <= 4; n++) issue(n, "in_progress");
  handoff("spaced", 1, "t1", "sp1");
  handoff("folder", 2);
  handoff("term", 3, "t9");
  handoff("gone", 4, "t4", "sp-gone");
  desk("t9", term, "done", { "bercail.issue": "web-3" });
  writeJson(join(hc, "spaces.json"), {
    spaces: [
      { id: "sp1", folder: "/elsewhere", machine: null, tabs: [] },
      { id: "sp2", folder, machine: null, tabs: [] },
      { id: "sp3", folder: home, machine: null, tabs: [{ terminals: [{ terminal: "t9" }] }] },
      { id: "box/sp4", folder: gone, machine: "box", tabs: [] },
    ],
  });
  herdr('[ "$1" = ls ] && cat "$HC_DATA/spaces.json"');
  return shell;
}

it("shep queue: a staged worktree no open Herdr space has is a stale cleanup candidate, not counted", (ctx) => {
  const { web, ok } = spacesFixture(ctx);
  expect(ok("queue", "--repo", web)).toBe(`Review queue: 9 lines in 3 changes
~/Work/web: 9 of 1000 lines
- web-1: Job web-1 · 3 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · ~/Work/web.spaced
- web-2: Job web-2 · 4 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · ~/Work/web.folder
- web-3: Job web-3 · 2 lines staged in 1 file · stakes low · describe check fails: no .bercail/description.md: run /validate · ~/Work/web.term
- not counted: 1 stale worktree with no Herdr space, cleanup candidates: ~/Work/web.gone
~/Work/web: 9 of 1000 lines wait on the person; a new desk fits its review budget.`);
  const { items, repos } = JSON.parse(ok("queue", "--json"));
  expect(items).toMatchObject([
    { issue: "web-1", state: "review", counts: true, why: null },
    { issue: "web-2", state: "review", counts: true, why: null },
    { issue: "web-3", state: "review", counts: true, why: null },
    { issue: "web-4", state: "stale", counts: false, why: "no Herdr space" },
  ]);
  expect(repos).toEqual([{ path: web, lines: 9, changes: 3, budget: 1000, over: false }]);
});

it("shep queue returns 14 stale worktrees without looking up their optional titles", (ctx) => {
  const { staged, issue, record, herdr, ok, log } = webFixture(ctx);
  const expected = [];
  for (let n = 1; n <= 14; n++) {
    const branch = `gone${n}`;
    const path = staged(branch, 1, 1700000000 + n);
    issue(n, "in_progress");
    record({ path, branch, issue: `web-${n}` });
    expected.push({ issue: `web-${n}`, state: "stale", counts: false });
  }
  herdr(`echo '{"spaces":[]}'`);
  const { items, repos } = JSON.parse(ok("queue", "--json"));
  expect(items).toMatchObject(expected);
  expect(repos[0].changes).toBe(0);
  expect(read(log)).not.toMatch(/^bd /m);
});

it("shep queue: with no Herdr window answering, a worktree is not called stale", (ctx) => {
  const { herdr, ok } = spacesFixture(ctx);
  herdr("exit 1");
  expect(JSON.parse(ok("queue", "--json")).items).toMatchObject(
    [1, 2, 3, 4].map((n) => ({ issue: `web-${n}`, state: "review", counts: true })),
  );
});

it("shep queue: a merge under way is listed even when it changes no file; a merge of the trunk is measured against the trunk side", (ctx) => {
  const { web, repos, issues, issue, worktree, git, stageAt, handoff, ok } = webFixture(ctx);
  writeFileSync(repos, `${web}\n`);
  issues(web, ...[1, 2, 3, 4, 5].map((n): [string, string, string] => [`web-${n}`, `Job web-${n}`, "in_progress"]));
  for (let n = 1; n <= 5; n++) issue(n, "in_progress");
  for (const branch of ["same", "docs", "zero", "side", "other", "clean"]) worktree(web, branch);
  function commit(path: string, file: string, count: number, message: string) {
    lines(join(path, file), count);
    git(path, "add", file);
    git(path, "commit", "-qm", message);
  }
  commit(web, "trunk.md", 50, "trunk");
  for (const branch of ["same", "docs"]) commit(`${web}.${branch}`, "own.md", 4, "own");
  for (const branch of ["same", "zero"]) commit(`${web}.${branch}`, "trunk.md", 50, "trunk-copy");
  for (const branch of ["side", "other"]) commit(`${web}.${branch}`, "side.md", 3, `side-${branch}`);
  const merged = ["same", "docs", "zero", "side"];
  for (const branch of merged) {
    git(`${web}.${branch}`, "merge", "-q", "--no-ff", "--no-commit", branch === "side" ? "other" : "main");
    if (branch !== "docs") git(`${web}.${branch}`, "diff", "--cached", "--quiet");
  }
  lines(join(`${web}.docs`, "docs.md"), 2);
  merged.forEach((branch, i) => stageAt(`${web}.${branch}`, 1700000100 + i * 100));
  [...merged, "clean"].forEach((branch, i) => handoff(branch, i + 1));
  expect(JSON.parse(ok("queue", "--json")).items).toMatchObject([
    { issue: "web-1", change: { files: 1, lines: 4, against: "main" } },
    { issue: "web-2", change: { files: 2, lines: 6, against: "main" } },
    { issue: "web-3", change: { files: 0, lines: 0, against: "main" } },
    { issue: "web-4", change: { files: 0, lines: 0, against: null } },
  ]);
  let rest = ok("queue", "--repo", web);
  for (const row of [
    "- web-1: Job web-1 · 4 lines staged in 1 file, measured against main, the trunk side of this merge · stakes low · ",
    "- web-2: Job web-2 · 6 lines staged in 2 files, measured against main, the trunk side of this merge · stakes low · ",
    "- web-3: Job web-3 · 0 lines staged in 0 files, measured against main, the trunk side of this merge · stakes low · ",
    "- web-4: Job web-4 · 0 lines staged in 0 files · stakes low · ",
  ]) {
    const index = rest.indexOf(`\n${row}`);
    expect(index, rest).toBeGreaterThan(-1);
    rest = rest.slice(index + row.length + 1);
  }
});

it("shep brief and queue show the job's staged size, stakes and describe check", (ctx) => {
  const { app, wt, ok, git, checked } = queueFixture(ctx);
  expect(ok("brief", "app-2").split("\n")).toContain(
    "staged: 6 lines in 1 file (1 more left out: lockfiles, generated or binary), stakes high: lib/a.sh; the person reviews it before it is committed or merged · describe check fails: no .bercail/description.md: run /validate",
  );
  writeJson(join(wt, ".bercail/validate.json"), {
    tree: git(wt, "write-tree"),
    checks: [{ kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed" }],
  });
  writeFileSync(
    join(wt, ".bercail/description.md"),
    "---\ntitle: Add the export\n---\nAdds the export for readers of lib/a.sh.\n\nValidation: bash tests/run.sh passed.\n",
  );
  checked([join(ROOT, "bin/bercail"), "describe", "stamp"], 0, { cwd: wt });
  expect(ok("brief", "app-2")).toContain(
    "stakes high: lib/a.sh; the person reviews it before it is committed or merged · describe check ok",
  );
  expect(ok("queue", "--repo", app)).toContain(
    "app-2: Add the export · 6 lines staged in 1 file · stakes high, needs the person's LGTM · described · ~/Work/app.export",
  );
});

it("repo queue neither queries unrelated slow GitHub repos nor waits on their status", (ctx) => {
  const { app, docs, git, stub, ok, log } = queueFixture(ctx);
  git(docs, "remote", "add", "origin", "https://github.com/o/docs.git");
  stub(
    "gh",
    `case "$PWD" in */docs) echo unrelated >>"$LOG"; exec sleep 30 ;; esac
    case "$1" in api) echo me ;; pr) cat "$HC_DATA/prs.json" ;; *) exit 2 ;; esac`,
  );
  expect(JSON.parse(ok("queue", "--repo", app, "--json")).repos).toHaveLength(1);
  expect(read(log)).not.toContain("unrelated");
});

it("the global queue reads 30 desks once and skips full Beads lists", (ctx) => {
  const { repo, worktree, work, desk, git, ok, log } = shepContext(ctx);
  for (const name of ["app", "api", "web"]) {
    const main = repo(name);
    for (let n = 1; n <= 10; n++) desk(`t-${name}-${n}`, worktree(main, `feat${n}`), "idle");
  }
  const path = join(work, "web.feat10");
  writeFileSync(join(path, "change"), "change\n");
  git(path, "add", "change");
  expect(JSON.parse(ok("queue", "--json")).items).toMatchObject([{ path, state: "review" }]);
  expect(read(log).match(/hc ls .*--label/g)).toHaveLength(1);
  expect(read(log)).not.toMatch(/^bd list /m);
});

it("the global queue reads each repo's staged work and open PRs at once, not one repo after another", (ctx) => {
  const { repo, repos, worktree, git, record, barrier, stub, ok } = shepContext(ctx);
  // Two bd lists and two gh pr lists must meet inside their 2s bounds.
  barrier();
  stub("bd", `[ "$1" = list ] && meet sources "bd-\${PWD##*/}" 4 && jq -s . "$PWD/.beads/fake/"*.json`);
  stub(
    "gh",
    `case "$1 $2" in
    'api user') echo simon ;;
    'pr list') meet sources "gh-\${PWD##*/}" 4 && echo '[]' ;;
    *) exit 2 ;;
  esac`,
  );
  const paths = ["a", "b"].map((name) => {
    const main = repo(name);
    git(main, "remote", "add", "origin", `git@github.com:o/${name}.git`);
    const id = `${name}-1`;
    writeJson(join(main, `.beads/fake/${id}.json`), { id, title: `Job ${id}`, status: "in_progress" });
    const path = worktree(main, "feat");
    lines(join(path, "notes.md"), 3);
    git(path, "add", "notes.md");
    record({ path, branch: "feat", issue: id });
    return main;
  });
  writeFileSync(repos, `${paths.join("\n")}\n`);
  const { items } = JSON.parse(ok("queue", "--json"));
  // Reads may touch an index staged in this same second.
  expect(items.sort((a: { issue: string }, b: { issue: string }) => a.issue.localeCompare(b.issue))).toMatchObject([
    { issue: "a-1", title: "Job a-1", state: "review" },
    { issue: "b-1", title: "Job b-1", state: "review" },
  ]);
});

it("a desk lookup that answers for another terminal cannot hide a working desk", (ctx) => {
  const { repo, desk, hc, fail } = shepContext(ctx);
  const a = repo("a");
  desk("t1", a, "working");
  desk("t2", a, "idle");
  copyFileSync(join(hc, "t2.json"), join(hc, "t1.json"));
  expect(JSON.parse(fail("queue", "--repo", a, "--json"))).toMatchObject({ status: "unknown", items: null });
});

it("a staged item the queue cannot build is UNKNOWN, never an empty queue", (ctx) => {
  const { repo, worktree, git, desk, fail } = shepContext(ctx);
  const a = repo("a");
  const path = worktree(a, "feat");
  lines(join(path, "notes.md"), 3);
  git(path, "add", "notes.md");
  desk("t1", path, "idle", { "bercail.issue": "a-1" });
  writeFileSync(git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"), "not an index");
  expect(JSON.parse(fail("queue", "--repo", a, "--json"))).toMatchObject({ status: "unknown", items: null });
});

it("slow or failed PR status is bounded UNKNOWN, never an invented empty queue", (ctx) => {
  const { app, stub, env, fail } = queueFixture(ctx);
  stub("gh", `case "$1" in api) echo me ;; pr) exit 3 ;; *) exit 2 ;; esac`);
  delete env.BERCAIL_SHEP_QUEUE_WAIT;
  const failed = fail("queue", "--repo", app, "--json");
  expect(JSON.parse(failed)).toMatchObject({
    status: "unknown",
    items: null,
    repos: null,
    error: "status sources failed or exceeded 6s; not a dispatch gate",
  });
  env.BERCAIL_SHEP_QUEUE_WAIT = "120";
  stub("gh", "exec sleep 30");
  const start = performance.now();
  const slow = fail("queue", "--repo", app, "--json");
  expect(performance.now() - start).toBeLessThan(8000);
  expect(JSON.parse(slow)).toMatchObject({ status: "unknown", items: null });
});

it("the default routine budget gives the queue 30 seconds, not the interactive six", async (ctx) => {
  const { stub, env, fail } = shepContext(ctx);
  const seconds = await Effect.runPromise(
    routineQueueWait.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );
  env.BERCAIL_SHEP_QUEUE_WAIT = String(seconds);
  stub("hc", "exit 1");
  expect(JSON.parse(fail("queue", "--json"))).toMatchObject({
    status: "unknown",
    error: "status sources failed or exceeded 30s; not a dispatch gate",
  });
});

it("BERCAIL_SHEP_QUEUE_WAIT sets the queue's budget: a source past it, though inside its own bound, makes the queue UNKNOWN", (ctx) => {
  const { env, herdr, checked } = shepContext(ctx);
  // Herdr answers inside its own 2s, but after the queue's 1s.
  herdr(`sleep 1.5\necho '{"spaces":[]}'`);
  env.BERCAIL_SHEP_QUEUE_WAIT = "1";
  expect(JSON.parse(checked([...cli, "queue", "--json"], 124))).toMatchObject({
    status: "unknown",
    error: "status sources failed or exceeded 1s; not a dispatch gate",
  });
  expect(checked([...cli, "queue"], 124)).toBe(
    "Review queue: UNKNOWN (status sources failed or exceeded 1s); accepted work can still dispatch.",
  );
});
