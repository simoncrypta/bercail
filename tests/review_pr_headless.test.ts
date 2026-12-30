import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { absent, cli, fixture, gather, launcher, noRun, pulls, size, text, url } from "./review_pr_launcher.ts";
import { json, ROOT, writeJson } from "./shell.ts";

function headless(ctx: TestContext) {
  const f = launcher(ctx);
  const reply = text(`${ROOT}/tests/review_pr_reply.json`).replaceAll("$SHA7", f.sha).trimEnd();
  function answer(data: string) {
    f.respond("Three decisions.\n\n```json\n" + data + "\n```");
  }
  answer(reply);
  function review(cwd: string, ...args: string[]) {
    const out = f.invoke([cli, "review-pr", ...args], cwd);
    expect(out.status, out.output).toBe(0);
    return out.stdout.replace(/\n+$/, "");
  }
  return { ...f, answer, review, reply, why: JSON.parse(reply).why };
}

it("a thin PR waits for a named pass, keeps CI and infers intent even without a linked issue", async (ctx) => {
  const { answer, docsPr, env, invoke, log, ok, review, settle, work } = headless(ctx);
  const sha = docsPr();
  const stack = `${env.XDG_STATE_HOME}/bercail/reviews/github.com/acme/widgets/stack-8`;
  const dir = `${stack}/pr-8/${sha}`;
  const sib = `${work}.review-8`;
  expect(JSON.parse(review(work, `${pulls}8`))).toMatchObject({ thin: true, pass: "waiting" });
  await settle();
  absent(`${log}/pi.argv`);
  for (const file of ["intent.md", "diff.patch", "ci.json", "pr.json"])
    expect(size(`${dir}/${file}`), file).toBeGreaterThan(0);
  expect(size(`${stack}/stack.json`)).toBeGreaterThan(0);
  expect(json(`${stack}/stack.json`).worktree).toBe(sib);
  expect(ok("git", "-C", sib, "rev-parse", "HEAD")).toBe(sha);
  expect(invoke(["git", "-C", sib, "symbolic-ref", "-q", "HEAD"]).status).toBe(1);
  expect(ok("git", "-C", work, "worktree", "list", "--porcelain")).toContain(sib);
  // gh pr checks exits 8 (pending and failing) but its JSON is still useful.
  expect(json(`${dir}/ci.json`)).toHaveLength(3);
  const notes = text(`${dir}/intent.md`);
  expect(notes).toContain("- thin: empty_body, no_linked_issue");
  expect(notes).toContain("package-lock.json (+40 -2, modified) [lock or generated: name only]");
  expect(review(ROOT, "card", "--stack", stack)).toContain(
    "Decisions pass: waiting: thin (empty_body, no_linked_issue)",
  );
  const ui = invoke([cli, "review-pr", "ui", "--stack", stack], ROOT);
  expect(ui.status, ui.output).toBeGreaterThan(0);
  expect(ui.output).toContain("the Herdr app is not running");

  const why = "Best guess: clarify the README with another note.";
  answer(
    JSON.stringify(
      {
        why,
        why_source: "diff",
        intent_analysis: {
          confidence: "medium",
          evidence: [{ file: "README", line: 2, side: "new" }],
          clues: [
            { source: "linked issues", alignment: "unavailable", detail: "No linked issue clues to compare." },
            { source: `commit ${sha}`, alignment: "agrees", detail: "The commit describes a docs update." },
          ],
          assessment: "A small documentation update looks reasonable; its value depends on the note.",
        },
        decisions: [],
        unmet_intent: [],
        questions: [],
        description: {
          grade: "thin",
          missing: ["intent", "why", "how", "validation", "risks"],
          template: "none",
          contradictions: [],
          questions: [],
        },
      },
      null,
      2,
    ),
  );
  review(ROOT, "run", "8", "--stack", stack);
  expect(JSON.parse(review(ROOT, "state", "--stack", stack)).prs[0].intent).toBe(why);
  const card = review(ROOT, "card", "8", "--stack", stack);
  expect(card).toContain("Evidence: README:2");
  expect(card).toContain("unavailable · linked issues: No linked issue clues to compare.");
  expect(card).not.toContain("Intent unknown");
});

it("a PR with intent: the pass runs bstack's Pi reviewer and writes review.json and run.json", async (ctx) => {
  const { home, invoke, log, ok, review, sha, stack, why, work } = headless(ctx);
  const dir = `${stack}/pr-7/${sha}`;
  const report = JSON.parse(review(work, `${url}/files`));
  expect(report).toMatchObject({ thin: false, pass: "started" });
  const notes = text(`${dir}/intent.md`);
  expect(notes).toContain("### #12 Uploads fail on flaky networks");
  expect(notes).toContain(`commit ${sha}`);
  expect(notes).toContain("Use a retry helper to isolate upload retries.");
  expect([why, "Awaiting code-based intent inference."]).toContain(report.prs[0].summary);
  await vi.waitFor(() => lstatSync(`${dir}/run.json`), { timeout: 30_000 });
  const argv = text(`${log}/pi.argv`).replace(/\n+$/, "").split("\n");
  const reviewer = json(`${home}/.local/share/bercail/pi/review.json`).slice(1);
  expect(argv.slice(0, -1)).toEqual([...reviewer, "-p", "--mode", "json", "--session-dir", `${stack}/sessions`, "--"]);
  expect(argv.at(-1)).toContain(`pr-7/${sha}/source/`);
  expect(text(`${log}/pi.pwd`)).toBe(`${stack}\n`);
  absent(`${stack}/.pi`);
  expect(json(`${dir}/run.json`)).toMatchObject({
    status: "ready",
    session_id: "ses_fake",
    summary: "3 decisions, 2 undocumented, 1 unmet, description thin, 3 questions",
  });
  const saved = json(`${dir}/review.json`);
  expect(saved).toMatchObject({
    schema: "bercail.review/v1",
    pr: 7,
    head_sha: sha,
    session_id: "ses_fake",
    why_source: "diff",
  });
  expect(saved.decisions).toHaveLength(3);
  expect(saved.intent_analysis.confidence).toBe("medium");
  expect(saved.intent_analysis.evidence[0].file).toBe("lib/retry.sh");
  expect(saved.intent_analysis.clues.map((clue: { alignment: string }) => clue.alignment)).toEqual([
    "less",
    "agrees",
    "stale",
  ]);
  expect(JSON.parse(review(ROOT, "state", "--stack", stack)).prs[0].intent).toBe(
    "Best guess: make uploads resilient by retrying failures.",
  );
  const sib = `${work}.review-7`;
  expect(lstatSync(`${sib}/lib/host-link`).isSymbolicLink()).toBe(true);
  expect(lstatSync(`${dir}/source/lib/host-link`).isSymbolicLink()).toBe(false);
  expect(text(`${dir}/source/lib/host-link`)).toBe("/etc/hostname");
  expect(size(`${dir}/source/lib/retry.sh`)).toBeGreaterThan(0);
  absent(`${dir}/source/package-lock.json`);
  expect(ok("git", "-C", sib, "status", "--porcelain")).toBe("");
  const config = invoke(["git", "-C", work, "config", "--get", "core.symlinks"]);
  expect([0, 1]).toContain(config.status);
  expect(config.stdout.trimEnd()).not.toBe("false");
});

it("the shipped card and dir find the review worktree's stack; state includes the pass", async (ctx) => {
  const { review, settle, sha, stack, work } = headless(ctx);
  review(work, `${url}/files`);
  await settle();
  const sib = `${work}.review-7`;
  const card = review(sib, "card");
  expect(card).toContain("PR #7  Retry flaky uploads");
  expect(card).toContain("Description: thin\n  Missing: validation, risks");
  const { prs } = JSON.parse(review(ROOT, "state", "--stack", stack));
  expect(prs.find((pr: { number: number }) => pr.number === 7).status).toContain("ready: 3 decisions");
  expect(review(sib, "dir")).toBe(`${stack}/pr-7/${sha}`);
});

it("a PR's description is graded against the template at its base, not its head", (ctx) => {
  const { dir, env, fix, invoke, ok, pr } = fixture(ctx);
  ok(
    "bash",
    "-ec",
    `cd seed
    git switch -q main && mkdir -p .github
    printf '# Summary\\n\\n# How to test\\n' >.github/pull_request_template.md
    git add .github && git commit -qm template && git push -q "$REMOTE" main
    git switch -qc speed && printf '# Anything\\n' >.github/pull_request_template.md
    echo 'retry() { sleep 0; }' >retry.sh && git add . && git commit -qm speed
    git push -q "$REMOTE" HEAD:refs/pull/9/head`,
  );
  const baseRefOid = ok("git", "-C", `${dir}/seed`, "rev-parse", "main");
  const head = ok("git", "-C", `${dir}/seed`, "rev-parse", "speed");
  pr("Faster retries", "# Summary\n\nRetries now back off.", [], 9, head);
  const view = `${fix}/pr-9.json`;
  writeFileSync(view, JSON.stringify({ ...json(view), baseRefOid, headRefName: "speed" }, null, 2) + "\n");
  const out = invoke([cli, "review-pr", `${pulls}9`, "--no-run"]);
  expect(out.status, out.output).toBe(0);
  const stack = `${env.XDG_STATE_HOME}/bercail/reviews/github.com/acme/widgets/stack-9`;
  expect(text(`${stack}/pr-9/${head}/template.md`).replace(/\n+$/, "")).toBe("# Summary\n\n# How to test");
});

it("run: failed (no block, crash), blocked (drops the old review), a long pass, one pass at a time, a dead pass", async (ctx) => {
  const { answer, env, invoke, reply, respond, review, settle, sha, stack, work } = headless(ctx);
  const dir = `${stack}/pr-7/${sha}`;
  const record = `${dir}/run.json`;
  const lock = `${dir}/pass.lock`;
  review(work, `${url}/files`);
  await settle();
  function run(mode = "ok") {
    env.FAKE_PI = mode;
    const out = invoke([cli, "review-pr", "run", "--stack", stack], ROOT);
    delete env.FAKE_PI;
    return out;
  }
  function status() {
    const { prs } = JSON.parse(review(ROOT, "state", "--stack", stack));
    return prs.find((pr: { number: number }) => pr.number === 7).status;
  }
  function failed(mode: string, reason: string) {
    const out = run(mode);
    expect(out.status, out.output).toBeGreaterThan(0);
    expect(json(record), mode).toMatchObject({ status: "failed", reason });
  }
  failed("noblock", "the reply is not a valid decisions JSON block");
  failed("crash", "pi exited 3: provider error");
  // Too large for a single argument on Linux. Keep the entire reason.
  failed("large_error", "pi exited 3: " + "x".repeat(180000));
  failed("provider", "pi failed: 429 rate limited");

  const malformed = JSON.parse(reply);
  delete malformed.intent_analysis;
  answer(JSON.stringify(malformed, null, 2));
  expect(run().status).toBeGreaterThan(0);
  expect(json(record)).toMatchObject({ status: "failed", session_id: "ses_fake" });
  absent(`${dir}/review.json`);
  expect(review(ROOT, "card", "--stack", stack)).toContain("not a valid decisions JSON block");
  const question = JSON.parse(reply);
  question.description.questions = [{ text: "Which retry count is meant?" }];
  answer(JSON.stringify(question, null, 2));
  expect(run().status).toBe(0);
  answer(reply);
  expect(run("blocked").status).toBe(0);
  expect(json(record)).toMatchObject({ status: "blocked", reason: "diff.patch is empty", session_id: "ses_fake" });
  expect(status()).toContain("blocked: diff.patch is empty");
  absent(`${dir}/review.json`);
  expect(review(ROOT, "card", "--stack", stack)).toContain("Decisions pass: blocked: diff.patch is empty");

  respond("```json\n" + reply + "\n```");
  expect(run("long").status).toBe(0);
  expect(json(record)).toMatchObject({ status: "ready", session_id: "ses_fake" });
  answer(reply);
  symlinkSync(String(process.pid), lock);
  const busy = run();
  expect(busy.status, busy.output).toBeGreaterThan(0);
  expect(busy.output).toContain("already running");
  expect(status()).toContain("running");
  rmSync(record);
  rmSync(lock);
  symlinkSync("2147483647", lock);
  expect(status()).toContain("failed: the pass stopped before it finished");
  expect(run().status).toBe(0);
  absent(lock);
  expect(run().status).toBe(0);
  expect(json(record).status).toBe("ready");
});

// As with Bash's &, ignore INT and QUIT so the launcher puts its job in a separate group.
function background(argv: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn("bash", ["-c", `trap '' INT QUIT; exec "$@"`, "held", ...argv], {
    cwd,
    env,
    timeout: 35_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (s) => (stdout += s));
  child.stderr.setEncoding("utf8").on("data", (s) => (stderr += s));
  const done = once(child, "close").then(([status]) => ({ status, stdout, stderr }));
  return { child, done };
}

it("concurrent passes and gathers refused, termination kills pi, dead locks have one successor", async (ctx) => {
  const { env, invoke, lock, log, review, settle, sha, stack, work } = headless(ctx);
  const dir = `${stack}/pr-7/${sha}`;
  const pass = `${dir}/pass.lock`;
  const args = [cli, "review-pr", "run", "--stack", stack];
  review(work, `${url}/files`);
  await settle();
  function refused(argv: string[], cwd: string) {
    const out = invoke(argv, cwd);
    expect(out.status, out.output).toBeGreaterThan(0);
    return out.output;
  }
  const held = () => background(args, ROOT, { ...env, FAKE_HOLD: "1" });
  const ready = `${log}/pi.child`;
  const release = `${log}/pi.release`;
  const runner = held();
  try {
    await vi.waitFor(() => expect(size(ready)).toBeGreaterThan(0), { timeout: 30_000 });
    const pid = Number(text(ready));
    expect(refused(args, ROOT)).toContain("already running");
    expect(refused(gather, work)).toContain("review stack is busy");
    expect(runner.child.kill("SIGTERM")).toBe(true);
    expect((await runner.done).status).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
    expect(json(`${dir}/run.json`).status).toBe("failed");
    absent(pass, lock);
  } finally {
    writeFileSync(release, "");
    await runner.done;
  }

  // A fresh acquisition cannot bypass a recoverer between checking and replacing the link.
  writeFileSync(`${pass}.reap`, "");
  expect(refused(gather, work)).toContain("busy running a pass");
  expect(refused(args, ROOT)).toContain("already running");
  absent(pass);
  rmSync(`${pass}.reap`);

  symlinkSync("2147483647", pass);
  rmSync(ready);
  rmSync(release);
  const workers = Array.from({ length: 8 }, held);
  const ended = Promise.all(workers.map((worker) => worker.done));
  try {
    // Don't wait on the winner, or on a second winner if exclusion broke.
    await vi.waitUntil(() => size(ready) > 0, { timeout: 30_000 });
    await vi.waitUntil(
      () => text(ready).trim().includes("\n") || workers.filter(({ child }) => child.exitCode !== null).length >= 7,
      { timeout: 30_000 },
    );
    expect(workers.filter(({ child }) => child.exitCode === null)).toHaveLength(1);
  } finally {
    writeFileSync(release, "");
    await ended;
  }
  expect(text(ready).trim().split("\n")).toHaveLength(1);
  expect((await ended).filter(({ status }) => status === 0)).toHaveLength(1);
});

it("review-pr prints its JSON on one line; a rerun under a pass or a gather is refused, prints the stack and names its dir", async (ctx) => {
  const { env, invoke, lock, log, settle, sha, stack, work } = headless(ctx);
  env.FAKE_HOLD = "1";
  try {
    const start = invoke(gather);
    expect(start.status, start.stderr).toBe(0);
    expect(JSON.parse(start.stdout.replace(/\n$/, "").split("\n").at(-1)!)).toMatchObject({ stack, pass: "started" });
    expect(start.stderr).toContain(`the stack is ${stack}`);
    await vi.waitUntil(() => size(`${log}/pi.child`) > 0, { timeout: 30_000 });
    const busy = invoke(gather);
    expect(busy.status, busy.output).toBeGreaterThan(0);
    expect(JSON.parse(busy.stdout)).toMatchObject({ stack, pass: "running" });
    expect(busy.stderr).toContain(`the review stack is busy running a pass; try again when it ends (${stack})`);
  } finally {
    writeFileSync(`${log}/pi.release`, "");
    await settle();
  }

  const card = `${stack}/pr-7/${sha}/review.json`;
  writeJson(card, { ...json(card), why: "x".repeat(180000) });
  const holder = background(noRun, work, { ...env, FAKE_GH_HOLD: "1" });
  try {
    await vi.waitFor(() => lstatSync(`${log}/gh.held`), { timeout: 30_000 });
    expect(lstatSync(lock).isSymbolicLink()).toBe(true);
    const busy = invoke(noRun);
    expect(busy.status, busy.output).toBeGreaterThan(0);
    expect(busy.stderr).toContain(`review stack is busy gathering; try again when it ends (${stack})`);
    const report = JSON.parse(busy.stdout);
    expect(report.stack).toBe(stack);
    expect(report.prs[0].summary).toHaveLength(180000);
  } finally {
    writeFileSync(`${log}/gh.release`, "");
    await holder.done;
  }
  const out = await holder.done;
  expect(out.status, out.stderr).toBe(0);
  expect(JSON.parse(out.stdout).prs[0].summary).toHaveLength(180000);
});
