// bercail review-pr's saved stack (tests/review_pr_fixture.ts): dir, card and state, the
// reply and summary shapes, eligible and report. prepare, seed and summary-result
// are in tests/review_pr_prepare.test.ts, a pass's result in tests/review_pr_pass.test.ts.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { validReply, validSummary } from "../src/reviewState.ts";
import {
  clue,
  decision,
  description,
  dir,
  failed,
  home,
  intent,
  legacy,
  meta,
  ok,
  pr,
  reply,
  save,
  savedStack,
  saveStack,
  sha,
  silent,
  stack,
  state,
  summary,
  tools,
  run,
} from "./review_pr_fixture.ts";

savedStack(() => {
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

  it.each([
    ["dir", ["8", "7"], 'unexpected argument "7"'],
    ["state", ["7.0"], 'Invalid value for argument <pr>: "7.0". Expected: a PR number'],
    ["card", ["--wrong"], "unknown option --wrong"],
    ["dir", ["--stack"], "Missing value for flag --stack. Expected: string"],
    ["card", ["--head", ""], "Missing value for flag --head. Expected: a saved run"],
    ["dir", ["--stack", ""], "Missing value for flag --stack. Expected: a review stack directory"],
  ] as const)("%s rejects invalid arguments %j before reading the stack", (sub, args, error) => {
    expect(run([sub, ...args])).toEqual({
      status: 2,
      stdout: "",
      stderr: `bercail review-pr ${sub}: ${error}; run bercail review-pr ${sub} --help\n`,
    });
  });

  it("refuses an absent stack, absent PR or missing run", () => {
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

  it("reports a broken stack", () => {
    writeFileSync(join(stack, "stack.json"), "{");
    expect(run(["card"])).toEqual(failed(`cannot read review stack at ${stack}/stack.json`));
  });

  describe("load", () => {
    const writeStack = (fields: object) =>
      writeFileSync(join(stack, "stack.json"), JSON.stringify({ current: 7, prs: [pr], ...fields }));
    const loaded = (...fields: string[]) => ({ status: 0, stdout: `${fields.join("\0")}\0`, stderr: "" });

    it("uses the requested stack, PR and head but the root PR's URL and the saved git backend", () => {
      const head = "earlier\nrun";
      const worktree = "/review wt\n";
      const source = "/source\trepo";
      mkdirSync(join(stack, "pr-9", head), { recursive: true });
      writeStack({
        ...meta,
        current: 8,
        prs: [{ ...pr, number: 8, url: "url-8" }, pr, { ...pr, number: 9, url: "url-9" }],
        git: "origin",
        via: "graphite",
        worktree,
        source,
      });
      expect(run(["load", "9", "--head", head, "--stack", "stack 7"], home, home)).toEqual(
        loaded("stack 7", "9", head, worktree, "origin", "3", "acme", "widgets", source, pr.url),
      );
    });

    it.each([
      { via: "origin", backend: "origin" },
      { via: "graphite", backend: "gt" },
      { via: undefined, backend: "gh" },
    ])("uses the current head, empty metadata and $backend for a sparse stack via $via", ({ via, backend }) => {
      writeStack({ via, prs: [{ number: 8, head_sha: "other" }, pr] });
      expect(run(["load"], home, stack)).toEqual(loaded(stack, "7", sha, "", backend, "2", "", "", "", ""));
    });

    it("rejects a head that traverses to an existing run", () => {
      const head = `../pr-7/${sha}`;
      expect(run(["load", "--head", head])).toEqual(failed(`no run dir for PR #7 at ${head}`));
    });

    it("writes no fields if the worktree contains a NUL", () => {
      writeStack({ worktree: "/review\0wt" });
      expect(run(["load"])).toMatchObject({ status: 1, stdout: "" });
    });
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

  it("state passes each row through in stack order with its pass, intent, review, checks and questions", () => {
    const at = (n: number, head: string, file: string, text: string) => {
      mkdirSync(join(stack, `pr-${n}`, head), { recursive: true });
      writeFileSync(join(stack, `pr-${n}`, head, file), text);
    };
    const rows = [
      { ...pr, base_sha: "b".repeat(40), labels: ["infra"] },
      { ...pr, number: 8 },
      { ...pr, number: 9, head_sha: "c".repeat(40) },
      { ...pr, number: 10, thin: ["empty_body"] },
    ];
    saveStack(8, rows);
    writeFileSync(join(stack, "stack.md"), "# Stack\n");
    const ev = (line: number, end_line?: number) => [{ file: `f${line}.sh`, line, end_line }];
    const card = {
      why: "Retry failures",
      intent_analysis: { confidence: "low" },
      extra: { kept: true },
      decisions: [
        { statement: "a", evidence: ev(3, 9), question: "Why here?" },
        { statement: "b", evidence: ev(12, 12), question: "Why five?" },
        { statement: "c", question: "Why at all?" },
        { statement: "d", evidence: ev(1) },
      ],
      unmet_intent: [{ promise: "Log", question: "Another PR?" }, { promise: "Quiet" }],
      description: { questions: [{ text: "Which is meant?" }] },
      questions: ["Why now?", { text: "Ready?" }, {}],
    };
    const ci = [{ bucket: "fail", name: "lint", state: "FAILURE" }];
    save("review.json", card);
    save("ci.json", ci);
    save("run.json", { status: "ready", summary: "4 decisions" });
    const legacy = { why: "Old context", decisions: [] };
    at(8, sha, "review.json", JSON.stringify(legacy));
    symlinkSync(String(process.pid), join(stack, "pr-8", sha, "pass.lock"));
    at(9, "c".repeat(40), "ci.json", "{");
    symlinkSync("gone", join(stack, "pr-9", "c".repeat(40), "pass.lock"));
    const q = (text: string, at: string | null = null) => ({ text, at });
    const row = (i: number, status: string, intent: string, review: unknown = null, ci: unknown[] = []) => ({
      ...rows[i],
      dir: join(stack, `pr-${rows[i]!.number}`, rows[i]!.head_sha),
      status,
      pass: status.split(":")[0],
      intent,
      review,
      ci,
      questions: [],
    });
    const awaiting = "Awaiting code-based intent inference.";
    const expected = {
      schema: "bercail.review-ui/v1",
      stack,
      repo: "acme/widgets",
      root: 7,
      current: 8,
      source: "/src/widgets",
      header: "# Stack\n",
      prs: [
        {
          ...row(0, "ready: 4 decisions", "Retry failures", card, ci),
          questions: [
            q("Why here?", "f3.sh:3-9"),
            q("Why five?", "f12.sh:12"),
            q("Why at all?"),
            q("Another PR?"),
            q("Which is meant?"),
            q("Why now?"),
            q("Ready?"),
          ],
        },
        row(1, "running", "Re-review for code-based intent.", legacy),
        row(2, "failed: the pass stopped before it finished; bercail review-pr run", awaiting),
        row(3, "waiting: thin (empty_body); bercail review-pr run", awaiting),
      ],
      summary: { status: "waiting", reason: "Stack summary follows when every card is ready." },
    };
    expect(state("--stack", stack)).toEqual(expected);
    // A named PR is validated but does not change the selection.
    expect(state("7", "--stack", stack)).toEqual(expected);
    expect(run(["state", "10", "--stack", stack], home)).toEqual(failed(`no run dir for PR #10 at ${sha}`));
  });

  it("state refuses a path in a different row before reading that run", () => {
    saveStack(7, [pr, { ...pr, number: 8, head_sha: "../pr-7" }]);
    expect(run(["state"])).toEqual(failed(`cannot read review stack at ${stack}/stack.json`));
  });

  it("validReply requires every field read by the card and tuicr to have the right shape", () => {
    expect(validReply(reply)).toBe(true);
    expect(validReply(legacy)).toBe(true);
    const analysis = (change: object) => ({ intent_analysis: { ...intent, ...change } });
    const desc = (change: object) => ({ description: { ...description, ...change } });
    for (const change of [
      { why: "" },
      { why_source: "issue #12" },
      analysis({ confidence: "certain" }),
      analysis({ evidence: "a" }),
      analysis({ evidence: [{ file: "../outside" }] }),
      analysis({ clues: [{ ...clue, alignment: "okay" }] }),
      analysis({ clues: [] }),
      analysis({ assessment: 42 }),
      { decisions: ["not an object"] },
      { decisions: [{ ...decision, evidence: { file: "a", line: 1 } }] },
      { unmet_intent: ["not an object"] },
      { questions: [{ text: 42 }] },
      desc({ grade: "fine" }),
      desc({ missing: ["style"] }),
      desc({ grade: "complete" }),
      desc({ template: "yes" }),
      desc({ grade: "contradicts", contradictions: [{ claim: "it retries" }] }),
      desc({ grade: "contradicts", contradictions: [{ claim: "a", detail: "b", evidence: [] }] }),
    ]) {
      expect(validReply({ ...reply, ...change }), JSON.stringify(change)).toBe(false);
    }
  });

  it("validSummary requires a nonempty overview and three arrays of strings", () => {
    expect(validSummary(summary)).toBe(true);
    for (const change of [{ overview: "" }, { overview: 2 }, { order: "#7" }, { risks: [1] }, { start_here: null }]) {
      expect(validSummary({ ...summary, ...change }), JSON.stringify(change)).toBe(false);
    }
  });

  describe("eligible", () => {
    const eligible = () => run(["eligible", stack], home);

    it("lists only passes due at the prepared heads in stack order, leaving runs and locks alone", () => {
      const head = (n: number) => (n === 3 ? "retry\nuploads" : String(n).padStart(40, "0"));
      const path = (n: number) => join(stack, `pr-${n}`, head(n));
      const row = (number: number, pass?: object, pid?: string) => {
        mkdirSync(path(number), { recursive: true });
        if (pass) writeFileSync(join(path(number), "run.json"), JSON.stringify(pass));
        if (pid) symlinkSync(pid, join(path(number), "pass.lock"));
        return { ...pr, number, head_sha: head(number) };
      };
      save("run.json", { status: "ready" }); // Earlier head of #7.
      const stale = "2147483647";
      const failed = { status: "failed", reason: "retry" };
      saveStack(7, [
        row(7),
        row(8, undefined, String(process.pid)),
        row(3, failed),
        row(6, undefined, stale),
        row(9, { status: "ready" }, stale),
        row(12, { status: "blocked" }),
        { ...row(11), thin: ["empty_body"] },
        row(4, { status: "ready", summary: 42 }),
        row(5, { status: "running" }),
      ]);
      const stdout = [7, 3, 6, 12, 5].map((n) => `${n}\0${head(n)}\0`).join("");
      expect(eligible()).toEqual({ ...silent(0), stdout });
      expect(readlinkSync(join(path(6), "pass.lock"))).toBe(stale);
      expect(readFileSync(join(path(3), "run.json"), "utf8")).toBe(JSON.stringify(failed));
      expect(readdirSync(path(7))).toEqual([]);
    });

    it("writes zero bytes for a lone thin PR", () => {
      saveStack(7, [{ ...pr, thin: ["no_linked_issue"] }]);
      expect(eligible()).toEqual(silent(0));
    });

    it.each([
      { bad: "missing stack", prs: undefined },
      { bad: "empty stack", prs: [] },
      { bad: "head path", prs: [pr, { ...pr, number: 8, head_sha: "../pr-7" }] },
      { bad: "NUL in head", prs: [pr, { ...pr, number: 8, head_sha: "retry\0uploads" }] },
      { bad: "missing thin", prs: [pr, { ...pr, number: 8, thin: undefined }] },
      { bad: "duplicate number", prs: [pr, pr] },
      { bad: "nonpositive number", prs: [pr, { ...pr, number: 0 }] },
    ])("fails silently without emitting earlier numbers: $bad", ({ prs }) => {
      if (prs) saveStack(7, prs);
      else rmSync(join(stack, "stack.json"));
      expect(eligible()).toEqual(silent(1));
    });
  });

  describe("report", () => {
    const url = `${pr.url}/files`;
    const invoke = (...spawned: string[]) => run(["report", stack, url, ...spawned], home);
    const report = (...spawned: string[]) => {
      const out = invoke(...spawned);
      expect(out.status, out.stderr).toBe(0);
      const value = JSON.parse(out.stdout);
      expect(out).toEqual(ok(JSON.stringify(value)));
      return value;
    };
    const awaiting = "Awaiting code-based intent inference.";

    it("projects only public fields and counts each check, including unnamed and unfamiliar buckets", () => {
      const flags = { linked: [12, 3], linear: ["ENG-7"], thin: ["empty_body", "no_linked_issue"] };
      const prs = [{ ...pr, ...flags, draft: true, intent: "stale", base_sha: sha }];
      writeFileSync(
        join(stack, "stack.json"),
        JSON.stringify({ ...meta, current: 7, worktree: "/review wt", space: "s1", gather_s: 2.5, prs }),
      );
      save("ci.json", [
        { bucket: "pass" },
        { bucket: "fail" },
        { bucket: "pending" },
        { name: "starting" },
        { bucket: "pass" },
        { bucket: "other" },
        { bucket: "__proto__" },
      ]);
      expect(report()).toEqual({
        schema: "bercail.review-pr/v1",
        url,
        repo: "acme/widgets",
        stack,
        worktree: "/review wt",
        space: "s1",
        prs: [
          {
            number: 7,
            title: pr.title,
            author: pr.author,
            url: pr.url,
            head_sha: sha,
            dir,
            summary: awaiting,
            ...flags,
            ci: { pass: 2, fail: 1, pending: 2, other: 1, ["__proto__"]: 1 },
            pass: "waiting",
          },
        ],
        thin: true,
        pass: "waiting",
        next: `bercail review-pr run --stack ${stack}`,
        gather_s: 2.5,
      });
    });

    it("keeps a large multiline intent on one JSON line, trimming only trailing LFs and ignoring legacy context", () => {
      const why = `  first\n${"x".repeat(170000)}\nlast  `;
      const other = join(stack, "pr-3", sha);
      saveStack(7, [pr, { ...pr, number: 3 }]);
      save("review.json", { ...reply, why: `${why}\n\n` });
      writeFileSync(join(dir, "ci.json"), "{");
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, "review.json"), JSON.stringify(legacy));
      const result = report();
      expect(result).toMatchObject({ gather_s: null, thin: false });
      expect(result.prs).toEqual([
        expect.objectContaining({ number: 7, summary: why, ci: {} }),
        expect.objectContaining({ number: 3, dir: other, summary: awaiting, ci: {} }),
      ]);
    });

    it.each([
      { pass: "done", numbers: [7], spawned: [], passes: ["done"] },
      { pass: "waiting", numbers: [3, 10, 7], spawned: [], passes: ["waiting", "waiting", "done"] },
      { pass: "running", numbers: [3, 8, 7], spawned: [], passes: ["waiting", "running", "done"] },
      {
        pass: "started",
        numbers: [7, 8, 3, 4, 10],
        spawned: [4, 7],
        passes: ["started", "running", "waiting", "started", "waiting"],
      },
    ])("keeps stack order and reports $pass across mixed locks, saved runs and newly spawned passes", (test) => {
      const { numbers, spawned, passes, pass } = test;
      saveStack(
        7,
        numbers.map((number) => ({ ...pr, number })),
      );
      const runDir = (n: number) => join(stack, `pr-${n}`, sha);
      const passFiles = (n: number, status?: string, pid?: string) => {
        const path = runDir(n);
        mkdirSync(path, { recursive: true });
        if (pid) symlinkSync(pid, join(path, "pass.lock"));
        if (status) writeFileSync(join(path, "run.json"), JSON.stringify({ status }));
      };
      passFiles(7, "ready", "gone");
      passFiles(3, "failed");
      passFiles(10, undefined, "gone");
      passFiles(8, "ready", String(process.pid));
      passFiles(4, "ready", String(process.pid));
      expect(report(...spawned.map(runDir))).toMatchObject({
        pass,
        next: pass === "waiting" ? `bercail review-pr run --stack ${stack}` : null,
        prs: numbers.map((number, i) => ({ number, pass: passes[i] })),
      });
    });

    it("does not mark a replacement head or another PR at the launched head as started", () => {
      const replacement = `${sha.slice(0, -1)}b`;
      const current = join(stack, "pr-7", replacement);
      saveStack(7, [
        { ...pr, head_sha: replacement },
        { ...pr, number: 8 },
      ]);
      mkdirSync(current);
      writeFileSync(join(current, "run.json"), JSON.stringify({ status: "ready" }));
      expect(report(dir)).toMatchObject({
        prs: [
          { number: 7, head_sha: replacement, dir: current, pass: "done" },
          { number: 8, head_sha: sha, pass: "waiting" },
        ],
        pass: "waiting",
        next: `bercail review-pr run --stack ${stack}`,
      });
    });

    it.each([undefined, "{private", "{}", '{"current":7,"prs":[]}'])(
      "fails silently for a missing or malformed stack: %s",
      (raw) => {
        const file = join(stack, "stack.json");
        if (raw === undefined) rmSync(file);
        else writeFileSync(file, raw);
        expect(invoke()).toEqual(silent(1));
      },
    );

    it.each([7, 8])("writes no partial report for a path in the head of PR #%i", (bad) => {
      const rows = [7, 8].map((number) => ({ ...pr, number, head_sha: number === bad ? `../pr-7/${sha}` : sha }));
      saveStack(7, rows);
      expect(invoke()).toEqual(silent(1));
    });
  });
});
