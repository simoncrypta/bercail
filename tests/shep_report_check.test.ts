import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { read } from "./shep.ts";
import { briefFixture, json, writeJson } from "./shep_context.ts";
import { ROOT } from "./shell.ts";

// Start from a desk whose own report passes the real, read-only cleanup preflight.
function reportDesk(ctx: TestContext) {
  const shell = briefFixture(ctx);
  const { env, wt, terminal, comments, brief, state, log } = shell;
  env.BERCAIL_HERDR_LAYOUT = join(ROOT, "config/worktrunk/herdr-layout.sh");
  const desk = json(terminal);
  function update(status: string, turn: number) {
    writeJson(terminal, { ...desk, status: { ...desk.status, state: status }, turn, pid: 101 });
  }
  update("done", 3);
  writeJson(comments, [{ author: "desk t9", text: "Still investigating." }]);
  const out = brief("--repo", wt);
  expect(out).toMatch(/desk t9 done · turn 3.*report check: HEAD on main · cleanup --check passed/s);
  expect(out.endsWith("Still investigating.")).toBe(true);
  expect(statSync(wt).isDirectory()).toBe(true);
  expect(existsSync(join(state, "../retired.jsonl"))).toBe(false);
  expect(read(log)).not.toMatch(/^bd close/m);
  return { ...shell, update };
}

it("shep brief keeps the old report but withholds the report check after a newer ask", (ctx) => {
  const { comments, update, brief } = reportDesk(ctx);
  writeJson(comments, [
    { author: "desk t9", text: "Inventory complete." },
    { author: "shep", text: "Check the archive too." },
  ]);
  update("done", 4);
  const out = brief();
  expect(out).toMatch(/comment 1 of 2.*Inventory complete\.$/s);
  expect(out).not.toContain("report check:");
});

it("shep brief shows the live turn even for a staged finish", (ctx) => {
  const { wt, git, update, brief } = reportDesk(ctx);
  update("done", 4);
  writeFileSync(join(wt, "file"), "change\n");
  git(wt, "add", "file");
  const out = brief();
  expect(out).toMatch(/desk t9 done · turn 4.*staged:/s);
  expect(out).not.toContain("report check:");
});

it("shep brief holds the report check until the blocking beads issue closes", (ctx) => {
  const { issue, blocked, brief } = reportDesk(ctx);
  function dependency(status: string) {
    writeJson(blocked, [{ id: "app-1", is_blocked: status === "open" }]);
    writeJson(issue, {
      id: "app-1",
      status: "in_progress",
      dependencies: [{ id: "app-2", dependency_type: "blocks", status }],
    });
    return brief();
  }
  const open = dependency("open");
  expect(open).toContain("blocked: waits on app-2");
  expect(open).not.toContain("report check:");
  const closed = dependency("closed");
  expect(closed).not.toContain("blocked:");
  expect(closed).toContain("report check:");
});

it("shep brief can check blockers without GNU timeout", (ctx) => {
  const { dir, checked, env, brief, wt } = reportDesk(ctx);
  const tools = join(dir, "tools");
  checked([
    "bash",
    "-c",
    `source "$ROOT/tests/tool_path.sh" && tool_path "$1" bash dirname git jq env cat tr cut grep awk sort sleep mktemp mkdir rm head tail sed wc readlink stat date ps find pgrep id basename flock realpath xargs uname`,
    "bash",
    tools,
  ]);
  env.PATH = `${dir}/bin:${tools}`;
  expect(brief("--repo", wt)).toContain("report check:");
});

it("shep brief checks inherited blockers and withholds the report check on an unread flag", (ctx) => {
  const { issue, blocked, brief } = reportDesk(ctx);
  writeJson(issue, {
    id: "app-1",
    status: "in_progress",
    dependencies: [{ id: "app-2", dependency_type: "parent-child", status: "open" }],
  });
  expect(brief()).toContain("report check:");
  writeJson(blocked, [{ id: "app-1", is_blocked: true }]);
  const inherited = brief();
  expect(inherited).toContain("blocked:");
  expect(inherited).not.toContain("report check:");
  writeJson(blocked, []);
  const unread = brief();
  expect(unread).toContain("could not check");
  expect(unread).not.toContain("report check:");
});

it("shep brief keeps a valid report check across a malformed handoff line", (ctx) => {
  const { wt, records, record, brief } = reportDesk(ctx);
  appendFileSync(records, "not json\n");
  expect(brief()).toContain("report check:");
  record({ path: wt, branch: "login", issue: "app-2", desk: "t7", space: "sp1" });
  expect(brief()).not.toContain("report check:");
});

it("shep brief pairs the live turn with a read-only cleanup check and drops it when the worktree locks", (ctx) => {
  const { app, wt, git, brief } = reportDesk(ctx);
  git(app, "worktree", "lock", wt);
  expect(brief()).not.toContain("report check:");
});

it("shep brief withholds the report check when the desk resumes or blocks", (ctx) => {
  const { update, brief } = reportDesk(ctx);
  for (const state of ["working", "blocked"]) {
    update(state, 3);
    const out = brief();
    expect(out).toContain(`desk t9 ${state}`);
    expect(out).not.toContain("report check:");
  }
});

it("shep brief withholds the report check for dirty, staged or pushed but unlanded work", (ctx) => {
  const { wt, git, checked, brief } = reportDesk(ctx);
  writeFileSync(join(wt, "file"), "change\n");
  expect(brief()).not.toContain("report check:");
  git(wt, "add", "file");
  const staged = brief();
  expect(staged).toContain("staged:");
  expect(staged).not.toContain("report check:");
  git(wt, "commit", "-qm", "change");
  git(wt, "update-ref", "refs/remotes/origin/login", "HEAD");
  checked([join(ROOT, "bin/bercail"), "cleanup", "--check", wt]);
  expect(brief()).not.toContain("report check:");
});

it("shep brief needs the current desk's own report and the latest handoff on the checkout", (ctx) => {
  const { wt, comments, record, brief } = reportDesk(ctx);
  writeJson(comments, [{ author: "someone", text: "All done" }]);
  const other = brief();
  expect(other).toContain("All done");
  expect(other).not.toContain("report check:");
  writeJson(comments, [{ author: "desk t9", text: "Done" }]);
  record({ path: wt, branch: "login", issue: "app-2", desk: "t7", space: "sp1" });
  expect(brief()).not.toContain("report check:");
});
