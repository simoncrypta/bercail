import { lstatSync, writeFileSync } from "node:fs";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { absent, cli, fixture, launcher, pulls, size, text, url } from "./review_pr_launcher.ts";
import { json, ROOT } from "./shell.ts";

function headless(ctx: TestContext) {
  const f = launcher(ctx);
  const reply = text(`${ROOT}/tests/review_pr_reply.json`).replaceAll("$SHA7", f.sha).trimEnd();
  f.respond("Three decisions.\n\n```json\n" + reply + "\n```");
  function review(cwd: string, ...args: string[]) {
    const out = f.invoke([cli, "review-pr", ...args], cwd);
    expect(out.status, out.output).toBe(0);
    return out.stdout.replace(/\n+$/, "");
  }
  return { ...f, review, why: JSON.parse(reply).why };
}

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
