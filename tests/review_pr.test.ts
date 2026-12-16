import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
const tools = join(process.env.HOME!, "tools");
const sha = "a".repeat(40);
const pr = {
  number: 7,
  title: "Retry flaky uploads",
  author: "dana",
  base: "main",
  head: "retry",
  head_sha: sha,
  url: "https://github.com/acme/widgets/pull/7",
  thin: [],
};
let home: string;
let stack: string;
let dir: string;

const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
const run = (args: string[], cwd = stack, fromEnv = "", pwd?: string) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(root, "src/main.ts"), "review-pr", args[0]!, "--", ...args.slice(1)],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      env: {
        PATH: tools,
        PWD: pwd,
        HOME: home,
        TMPDIR: home,
        XDG_RUNTIME_DIR: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CEILING_DIRECTORIES: process.env.HOME,
        BERCAIL_REVIEW_STACK: fromEnv,
        NODE_COMPILE_CACHE: join(process.env.HOME!, "cache"),
      },
    },
  );
  return { status, stdout, stderr };
};
const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n`, stderr: "" });
const failed = (message: string) => ({ status: 1, stdout: "", stderr: `error: ${message}\n` });

describe.skipIf(process.platform === "win32")("review-pr saved stack", () => {
  beforeAll(() => {
    execFileSync("bash", ["-c", 'source tests/tool_path.sh; tool_path "$1" git hc mise', "bash", tools], { cwd: root });
  });
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(process.env.HOME!, "review-")));
    stack = join(home, "stack 7");
    dir = join(stack, "pr-7", sha);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(stack, "stack.json"),
      JSON.stringify({
        current: 7,
        prs: [pr, { ...pr, number: 8, draft: true, thin: ["empty_body", "no_linked_issue"] }],
      }),
    );
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("dir defaults to the stack's current PR; arguments override the environment and head", () => {
    const old = join(stack, "pr-8", "earlier");
    mkdirSync(old, { recursive: true });
    expect(run(["dir"])).toEqual(ok(dir));
    expect(run(["dir"], home, stack)).toEqual(ok(dir));
    expect(run(["dir", "8", "--head", "earlier", "--stack", "stack 7"], home, home)).toEqual(
      ok("stack 7/pr-8/earlier"),
    );
  });

  it("dir preserves the logical stack path only if PWD points to the current directory", () => {
    const link = join(home, "linked");
    symlinkSync(stack, link);
    expect(run(["dir"], link, "", link)).toEqual(ok(join(link, "pr-7", sha)));
    expect(run(["dir"], link, "", home)).toEqual(ok(dir));
  });

  it("dir reads the per-worktree marker from below the checkout root", () => {
    const sub = join(home, "repo", "sub");
    mkdirSync(sub, { recursive: true });
    execFileSync(join(tools, "git"), ["init", "-q", join(home, "repo")]);
    writeFileSync(join(home, "repo/.git/bercail-review-stack"), `${stack}\n`);
    expect(run(["dir"], sub)).toEqual(ok(dir));
  });

  it("refuses an unknown argument, absent stack, absent PR or missing run", () => {
    expect(run(["card", "--wrong"])).toEqual(failed("unknown argument: --wrong"));
    expect(run(["dir"], home)).toEqual(
      failed("no review stack here; pass --stack DIR (bercail review-pr <url> prints it)"),
    );
    expect(run(["dir", "9", "--head", sha])).toEqual(failed(`PR #9 is not in the stack at ${stack}`));
    expect(run(["card", "8"])).toEqual(failed(`no run dir for PR #8 at ${sha}`));
  });

  it("accepts a trailing slash but requires a single run name for --head", () => {
    for (const head of ["..", "../", ".", "/", `${sha}/../${sha}`]) {
      expect(run(["dir", "--head", head])).toEqual(failed(`no run dir for PR #7 at ${head}`));
    }
    expect(run(["dir", "--head", `${sha}/`])).toEqual(ok(`${dir}/`));
  });

  it("reports a missing stack argument or broken stack", () => {
    expect(run(["dir", "--stack"])).toEqual(failed("--stack needs a value"));
    writeFileSync(join(stack, "stack.json"), "{");
    expect(run(["card"])).toEqual(failed(`cannot read review stack at ${stack}/stack.json`));
  });

  it("card shows a thin draft, waiting, running and interrupted passes, and a saved reason", () => {
    mkdirSync(join(stack, "pr-8", sha), { recursive: true });
    const status = (text: string) =>
      expect(run(["card"])).toEqual(
        ok(`PR #7  Retry flaky uploads
by dana · main ← retry · aaaaaaa
${pr.url}

Decisions pass: ${text}

CI  no checks

[t] tuicr with these questions as [AI Agent] drafts · [o] open in the browser`),
      );
    expect(run(["card", "8"]).stdout).toContain(
      `aaaaaaa · draft\n${pr.url}\nthin: empty_body, no_linked_issue\n\nDecisions pass: waiting: thin (empty_body, no_linked_issue); bercail review-pr run`,
    );
    status("waiting: bercail review-pr run");
    const lock = join(dir, "pass.lock");
    symlinkSync("gone", lock);
    status("failed: the pass stopped before it finished; bercail review-pr run");
    save("run.json", { status: "blocked", reason: "empty diff" });
    status("blocked: empty diff");
    rmSync(lock);
    symlinkSync(String(process.pid), lock);
    status("running");
  });

  it("card preserves intent, decision evidence, question order, contradictions and CI buckets", () => {
    const evidence = [{ file: "lib/retry.sh", line: 3, end_line: 9 }];
    save("review.json", {
      why: "Retry failures",
      why_source: "diff",
      intent_analysis: {
        confidence: "medium",
        evidence,
        assessment: "Worth building",
        clues: [
          { alignment: "less", source: "issue #12", detail: "Missing backoff" },
          { alignment: "stale", source: "PR body", detail: "No logs" },
        ],
      },
      decisions: [
        {
          kind: "approach",
          statement: "Retry in a helper",
          evidence,
          stated: "commit abc",
          fits_intent: "yes",
          question: "Why here?",
        },
        {
          statement: "Try five times",
          evidence: [{ file: "upload.sh", line: 12 }],
          alternative: "backoff",
          fits_intent: "partial",
          question: "Why five?",
        },
        { statement: "Keep the timeout" },
      ],
      unmet_intent: [{ promise: "Log each retry", source: "issue #12", question: "Another PR?" }],
      description: {
        grade: "contradicts",
        template: "partial",
        missing: ["validation", "risks"],
        contradictions: [{ claim: "Retries back off", detail: "No sleep", evidence }],
        questions: [{ text: "Which is meant?" }],
      },
      questions: ["Why now?", { text: "Ready?" }],
    });
    save("ci.json", [
      { bucket: "pass", name: "test", link: "hidden" },
      { bucket: "fail", name: "lint", workflow: "CI", link: "link" },
      { bucket: "cancel", name: "old" },
      { bucket: "pending", name: "slow", link: "pending" },
      { name: "starting" },
    ]);
    expect(run(["card", "--stack", stack], home)).toEqual(
      ok(`PR #7  Retry flaky uploads
by dana · main ← retry · aaaaaaa
${pr.url}

Inferred intent (best guess)
  Retry failures  [diff]
  Confidence: medium
  Evidence: lib/retry.sh:3-9
  Right thing to build: Worth building

Clue comparison
  less · issue #12: Missing backoff
  stale · PR body: No logs

Decisions (3, 2 undocumented)
  1. [approach] Retry in a helper
     lib/retry.sh:3-9  stated: commit abc · fits intent: yes
  2. [?] Try five times
     upload.sh:12  UNDOCUMENTED · fits intent: partial
     over: backoff
  3. [?] Keep the timeout
       UNDOCUMENTED · fits intent: unclear

Intent with no change
  - Log each retry  [issue #12]

Description: contradicts · template partial
  Missing: validation, risks
  Contradicts the diff: Retries back off  [lib/retry.sh:3-9]
     No sleep

Questions for the author
  1. lib/retry.sh:3-9  Why here?
  2. upload.sh:12  Why five?
  3. (whole PR)  Another PR?
  4. (whole PR)  Which is meant?
  5. (whole PR)  Why now?
  6. (whole PR)  Ready?

CI  1 fail · 2 pending · 1 cancel · 1 pass
  fail     lint (CI)  link
  pending  slow  pending
  pending  starting
  cancel   old
  pass     test

[t] tuicr with these questions as [AI Agent] drafts · [o] open in the browser`),
    );
  });

  it("renders a saved pass larger than a single shell argument", () => {
    const why = "large review ".repeat(12000);
    save("review.json", { why, decisions: [] });
    const card = run(["card"]);
    expect(card.status, card.stderr).toBe(0);
    expect(card.stdout).toContain(`${why}\n\nDecisions (0, 0 undocumented)`);
  });

  it("old reviews need no description; a broken review or checks file falls back", () => {
    save("review.json", { why: "Old context", decisions: [] });
    writeFileSync(join(dir, "ci.json"), "{");
    const card = run(["card"]);
    expect(card.status).toBe(0);
    expect(card.stdout).toContain(
      "Saved review context (Re-review for code-based intent)\n  Old context\n\nDecisions (0, 0 undocumented)\n\nCI  no checks",
    );
    writeFileSync(join(dir, "review.json"), "{");
    save("run.json", { status: "ready", summary: "3 decisions" });
    expect(run(["card"]).stdout).toContain("Decisions pass: ready: 3 decisions");
  });
});
