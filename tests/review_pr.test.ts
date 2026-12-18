import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { validReply, validSummary } from "../src/reviewState.ts";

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
const state = (...args: string[]) => {
  const out = run(["state", ...args], home);
  expect({ status: out.status, stderr: out.stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(out.stdout);
};
const meta = { owner: "acme", repo: "widgets", root: 7, via: "github", trunk: "main", source: "/src/widgets" };
const saveStack = (current: number, prs: object[]) =>
  writeFileSync(join(stack, "stack.json"), JSON.stringify({ ...meta, worktree: "/wt", space: "s1", current, prs }));
// The Bash summary fingerprint: git's blob id of the input as `jq -cS` writes it.
const sorted = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(sorted).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${sorted(x)}`)
          .join(",")}}`
      : JSON.stringify(v);
const blob = (text: string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");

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
    expect(run(["card", "--wrong"]), "a usage error").toEqual({ ...failed("unknown argument: --wrong"), status: 2 });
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
    expect(run(["dir", "--stack"]), "a usage error").toEqual({ ...failed("--stack needs a value"), status: 2 });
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

  const evidence = [{ file: "lib/retry.sh", line: 1, side: "new" }];
  const clue = { source: "issue #12", alignment: "less", detail: "Missing backoff" };
  const intent = { confidence: "medium", evidence, clues: [clue], assessment: "Useful" };
  const decision = { kind: "approach", statement: "Retry", evidence, fits_intent: "yes" };
  const description = { grade: "thin", missing: ["risks"], template: "none", contradictions: [] };
  const legacy = {
    why: "Retry failures",
    why_source: "diff",
    decisions: [decision],
    unmet_intent: [{ promise: "Log retries" }],
    questions: [],
  };
  const reply = { ...legacy, intent_analysis: intent, description };
  const summary = { overview: "Two changes", order: ["#8", "#7"], risks: [], start_here: ["retry.sh"] };
  const silent = (status: number) => ({ status, stdout: "", stderr: "" });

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

  const session = (id: string) => JSON.stringify({ type: "session", id });
  const end = (text: string, stopReason = "stop", errorMessage?: string) =>
    JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }], stopReason, errorMessage },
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

  describe("prepare", () => {
    const order = { via: "graphite", trunk: "release/v2", numbers: [7] };
    const metadata = ["git.example", "acme", "widgets", "gh", "/review wt", "/source repo"];
    const prepare = (args = metadata) => run(["prepare", dir, "^built/", ...args]);
    const trunk = "b".repeat(40);
    const gather = (n: number, input: object, base = trunk, issues: object[] = [], commits = "") => {
      save(`pr-${n}.json`, { number: n, headRefOid: sha, ...input });
      writeFileSync(join(dir, `base-${n}`), `${base}\n`);
      writeFileSync(join(dir, `issues-${n}.jsonl`), issues.map((issue) => JSON.stringify(issue) + "\n").join(""));
      writeFileSync(join(dir, `commits-${n}`), commits);
      save(`checks-${n}.json`, []);
    };
    const prepared = (...numbers: number[]) => {
      save("order.json", { ...order, numbers });
      expect(prepare()).toEqual(silent(0));
      return JSON.parse(readFileSync(join(dir, "stack.json"), "utf8"));
    };
    const note = (n: number) => readFileSync(join(dir, `intent-${n}.md`), "utf8");
    const check = (cases: [input: object, linear: string[], thin: string[]][]) => {
      const expected = cases.map(([input, linear, thin], i) => {
        const number = 7 + i;
        gather(number, input);
        return { number, linear, thin };
      });
      expect(prepared(...expected.map(({ number }) => number)).prs).toMatchObject(expected);
      return expected.map(({ number }) => note(number));
    };

    it("writes a private stack in discovery order with pinned bases, flags and pending intent", () => {
      const second = "c".repeat(40);
      const last = "d".repeat(40);
      gather(7, {
        title: pr.title,
        url: pr.url,
        author: { login: pr.author, name: "Dana" },
        isDraft: true,
        baseRefName: pr.base,
        headRefName: pr.head,
        body: "See ENG-7.",
        closingIssuesReferences: [{ number: 12 }, { number: 3 }, {}, { number: 12 }],
      });
      gather(3, { title: "Docs", headRefOid: second, baseRefOid: trunk, isDraft: false }, sha);
      gather(9, { title: "Tests", headRefOid: last, closingIssuesReferences: null }, second);
      const intent = "Awaiting code-based intent inference.";
      const sparse = {
        number: 3,
        title: "Docs",
        author: null,
        url: null,
        draft: false,
        base: null,
        head: null,
        head_sha: second,
        base_sha: sha,
        linked: [],
        linear: [],
        thin: ["empty_body", "no_linked_issue"],
        intent,
      };
      expect(prepared(7, 3, 9)).toEqual({
        schema: "bercail.stack/v1",
        host: "git.example",
        owner: "acme",
        repo: "widgets",
        git: "gh",
        via: "graphite",
        trunk: "release/v2",
        root: 7,
        current: 7,
        worktree: "/review wt",
        source: "/source repo",
        space: null,
        gathered_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
        prs: [
          { ...pr, draft: true, base_sha: trunk, linked: [12, 3, null, 12], linear: ["ENG-7"], intent },
          sparse,
          { ...sparse, number: 9, title: "Tests", draft: null, head_sha: last, base_sha: second },
        ],
      });
      for (const file of ["stack.json", "stack.md"]) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
    });

    const gatherChecks = (n: number, raw: string, statusCheckRollup?: object[]) => {
      gather(n, { title: pr.title, statusCheckRollup });
      writeFileSync(join(dir, `checks-${n}.json`), raw);
    };
    const ci = (n: number) => {
      const file = `ci-${n}.json`;
      expect(readdirSync(dir)).toContain(file);
      expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
      return readFileSync(join(dir, file), "utf8");
    };

    it.each(["gh", "gt"])("keeps %s checks verbatim and falls back to the PR rollup only without an array", (git) => {
      const raw = '[\n  {"bucket":"pass", "extra":[9007199254740993,1.00e-3]}\n]';
      const rollup = [
        { name: "lint", workflowName: "CI", conclusion: "FAILURE", status: "COMPLETED", detailsUrl: "https://ci/lint" },
      ];
      gatherChecks(7, `${raw}\n\n`, rollup);
      gatherChecks(8, "[]", rollup);
      gatherChecks(9, "", rollup);
      gatherChecks(10, "{}", rollup);
      gatherChecks(11, "[invalid", rollup);
      gatherChecks(12, "");
      save("order.json", { ...order, numbers: [7, 8, 9, 10, 11, 12] });
      expect(prepare(metadata.with(3, git))).toEqual(silent(0));
      expect(ci(7)).toBe(`${raw}\n`);
      expect(ci(8)).toBe("[]\n");
      for (const n of [9, 10, 11]) {
        expect(JSON.parse(ci(n))).toEqual([
          { name: "lint", workflow: "CI", state: "FAILURE", link: "https://ci/lint", bucket: "fail" },
        ]);
      }
      expect(JSON.parse(ci(12))).toEqual([]);
    });

    it.each(["gh", "origin"])("maps %s states, names and links using the backend's own defaults", (git) => {
      const buckets = [
        // State, GitHub rollup, Origin checks.
        ["SUCCESS", "pass", "pass"],
        ["FAILURE", "fail", "fail"],
        ["ERROR", "fail", "fail"],
        ["TIMED_OUT", "fail", "fail"],
        ["ACTION_REQUIRED", "fail", "fail"],
        ["STARTUP_FAILURE", "fail", "pending"],
        ["FAILING", "pending", "fail"],
        ["CANCELLED", "cancel", "cancel"],
        ["SKIPPED", "skipping", "skipping"],
        ["NEUTRAL", "skipping", "skipping"],
        ["DéLAYED", "pending", "pending"],
      ];
      const checks = [
        ...buckets.map(([state]) => ({ name: "test", conclusion: state.toLowerCase(), status: "completed" })),
        { conclusion: "", state: "error", status: "success", context: "build", targetUrl: "target" },
        { conclusion: null, state: "", status: "success", name: "", context: "x", detailsUrl: "", targetUrl: "y" },
        { state: "success", status: "error", name: null, context: "test", detailsUrl: null, targetUrl: "url" },
        { name: "lint", status: "queued", workflowName: "CI", detailsUrl: "details", targetUrl: "ignored" },
        {},
      ];
      const origin = git === "origin";
      if (origin) gatherChecks(7, JSON.stringify(checks));
      else gatherChecks(7, "", checks);
      save("order.json", order);
      expect(prepare(metadata.with(3, git))).toEqual(silent(0));
      const test = { name: "test", workflow: "", link: "" };
      expect(JSON.parse(ci(7))).toEqual([
        ...buckets.map(([state, gh, org]) => ({ ...test, state, bucket: origin ? org : gh })),
        origin
          ? { name: null, workflow: "", link: "", state: "", bucket: "pending" }
          : { name: "build", workflow: "", link: "target", state: "ERROR", bucket: "fail" },
        { name: "", workflow: "", link: "", state: "SUCCESS", bucket: "pass" },
        origin
          ? { name: null, workflow: "", link: "", state: "ERROR", bucket: "fail" }
          : { name: "test", workflow: "", link: "url", state: "SUCCESS", bucket: "pass" },
        { name: "lint", workflow: origin ? "" : "CI", link: "details", state: "QUEUED", bucket: "pending" },
        { name: origin ? null : "", workflow: "", link: "", state: "", bucket: "pending" },
      ]);
    });

    it("refuses a malformed GitHub rollup only when the checks need it", () => {
      const malformed = [{ status: 42 }];
      gatherChecks(7, "[]", malformed);
      gatherChecks(8, "", malformed);
      save("order.json", { ...order, numbers: [7, 8] });
      expect(prepare()).toEqual(failed("could not read GitHub check rollup for PR #8"));
    });

    it.each(["", '{"message":"private"}', "[private"])("refuses Origin checks without an array: %s", (raw) => {
      gather(7, { title: pr.title });
      gatherChecks(8, raw, [{ conclusion: "success" }]);
      save("order.json", { ...order, numbers: [7, 8] });
      const out = prepare(metadata.with(3, "origin"));
      expect(out).toMatchObject({ status: 1, stdout: "" });
      expect(out.stderr).toContain("could not read Origin checks for PR #8");
      expect(out.stderr).not.toContain("private");
    });

    it("renders the draft with its flags, fetched issues, raw pinned commits and caller-marked files", () => {
      const issues = [
        { number: 12, title: "Upload failed", url: "issue/12", body: "Try again.\nKeep the timeout." },
        { number: 3, title: "Backoff", url: "issue/3", body: null },
      ];
      const input = {
        title: pr.title,
        url: pr.url,
        author: { login: pr.author },
        baseRefName: pr.base,
        headRefName: "dana/lef-42-retry",
        headRefOid: sha,
        isDraft: true,
        body: "Retry",
        closingIssuesReferences: issues.map(({ number, url }) => ({ number, url })),
        files: [
          { path: "built/out.ts", additions: 40, deletions: 2, changeType: "MODIFIED" },
          { path: "package-lock.json", additions: 1, deletions: 0, changeType: "ADDED" },
        ],
      };
      const commits = `\ufeffcommit ${sha}\nretry\n\n  Keep the timeout.\n`;
      gather(7, input, trunk, issues, commits);
      expect(prepared(7).prs).toMatchObject([{ number: 7, linear: ["LEF-42"], thin: ["restates_title"] }]);
      const md = note(7);
      expect(statSync(join(dir, "intent-7.md")).mode & 0o777).toBe(0o600);
      expect(md).toBe(`# PR #7: Retry flaky uploads

- url: ${pr.url}
- author: dana
- base: main, head: dana/lef-42-retry @ ${sha}
- draft
- thin: restates_title

## Comparison clues

Infer intent from diff.patch first, then compare it with these clues.
Issues may be loose or sloppy; commit messages are further clues.
PR title/body are the weakest clues and may be stale.

## Linked issues

### #12 Upload failed

issue/12

Try again.
Keep the timeout.

### #3 Backoff

issue/3




## Linear

Detected, not fetched: LEF-42. An id alone is not issue content.

## Commit messages

${commits}

## PR body (weak hint)

Retry

## Changed files

- built/out.ts (+40 -2, modified) [lock or generated: name only]
- package-lock.json (+1 -0, added)
`);
    });

    it("orders thin flags and distinguishes missing links from unfetched GitHub and Linear clues in the notes", () => {
      const linked = { closingIssuesReferences: [{ number: 1 }] };
      const upload = { title: "Retry flaky uploads", ...linked };
      const retry = { title: "Retry", body: "Adds a helper so uploads retry.", closingIssuesReferences: [] };
      const [empty, , unfetched, , noLink, linear] = check([
        [{ title: "Docs", body: "" }, [], ["empty_body", "no_linked_issue"]],
        [{ title: "Docs", body: "<!-- template -->" }, [], ["empty_body", "no_linked_issue"]],
        [{ ...upload, body: "Retry flaky uploads." }, [], ["restates_title"]],
        [{ ...upload, body: "retry" }, [], ["restates_title"]],
        [retry, [], ["no_linked_issue"]],
        [{ ...retry, headRefName: "dana/lef-123-retry" }, ["LEF-123"], []],
        [{ ...linked, title: "Retry", body: "Part 2 of 3" }, [], ["part_n_of_m_only"]],
        [{ ...linked, title: "Retry: storage", body: "Part 2/3 — retry: storage" }, [], ["part_n_of_m_only"]],
        [{ ...linked, title: "Retry", body: "Part 2 of 3: adds the backoff schedule." }, [], []],
        [{ title: "Retry PR2/3", body: "pr2/3" }, [], ["restates_title", "no_linked_issue", "part_n_of_m_only"]],
        [{ title: "Docs", body: "<!--\nPart 1/2\nENG-8\n-->" }, ["ENG-8"], ["empty_body"]],
        [{ ...linked, title: "Docs", body: "Part\u0085٢/٣" }, [], ["part_n_of_m_only"]],
        [{ ...linked, title: "Docs", body: "Part\ufeff2/3" }, [], []],
        [{ ...linked, title: "Docs", body: "①Part 2/3" }, [], ["part_n_of_m_only"]],
        [{ ...linked, title: "Docs", body: "ⒶPart 2/3" }, [], []],
        [{ ...linked, title: "Docs", body: "²Part 2/3" }, [], []],
        [
          { title: "Docs", body: null, headRefName: null, closingIssuesReferences: null },
          [],
          ["empty_body", "no_linked_issue"],
        ],
      ]);
      expect(empty).toContain(`- url: null\n- author: null\n- base: null, head: null @ ${sha}`);
      expect(empty).toContain("## Commit messages\n\n(none)\n\n## PR body (weak hint)\n\n(empty)");
      expect(noLink).toContain("No linked issue clues to compare; still infer intent from the code.");
      expect(noLink).toContain(`## PR body (weak hint)\n\n${retry.body}`);
      const missing = "Linked issue content was not fetched; comparison is unavailable.";
      expect(unfetched).toContain(`${missing}\n\n## Commit messages`);
      expect(linear).toContain("- thin: none");
      expect(linear).toContain(`${missing}\n\n## Linear\n\nDetected, not fetched: LEF-123`);
      expect(linear).not.toContain("Intent unknown");
    });

    it("sorts unique Linear IDs from raw prose and branch segment starts, ignoring reserved prefixes", () => {
      check([
        [{ title: "Retry", body: "See PR-12 and CI-123.", headRefName: "retry" }, [], ["no_linked_issue"]],
        [
          { title: "LEF-42 retry", body: "See UTF-8 and SHA-256, also ENG-7.", headRefName: "dana/lef-99-retry" },
          ["ENG-7", "LEF-42", "LEF-99"],
          [],
        ],
        [{ title: "x", body: "", headRefName: "review-pr-slice-1" }, [], ["empty_body", "no_linked_issue"]],
        [{ title: "Docs", body: "éAA-7 AA-7é 👋BB-8" }, ["BB-8"], []],
        [{ title: "Docs", body: "ÅA-8 AA-6１ AA-7१" }, [], ["no_linked_issue"]],
        [{ title: "Docs", body: "AB0-1 AB-15 AB-2" }, ["AB-15", "AB-2", "AB0-1"], []],
        [
          { title: "ISO-1 RFC-2 CVE-3 GPT-4 HTTP-5 TLS-6 SSL-7 PEP-8 ES-9 MD-10 ID-11" },
          [],
          ["empty_body", "no_linked_issue"],
        ],
        [
          {
            title: "ZZ-2 ZZ-10 A1-1 ABCDEF-123456",
            body: "ZZ-2 ab-1 A-1 ABCDEFG-1 AB-1234567 xAB-1 AB-2x _AB-3 AB-4_",
            headRefName: "zz-2/Ab-5-retry/a1-6/cd-1234567/ef-7more",
          },
          ["A1-1", "AB-5", "ABCDEF-123456", "EF-7", "ZZ-10", "ZZ-2"],
          [],
        ],
      ]);
    });

    const later = (change: object) => JSON.stringify({ number: 8, title: "Later", headRefOid: sha, ...change });
    it.each([
      ["pr-8.json", undefined],
      ["pr-8.json", "{"],
      ["pr-8.json", later({ title: undefined })],
      ["pr-8.json", later({ body: 42 })],
      ["pr-8.json", later({ number: 9 })],
      ["pr-8.json", later({ headRefOid: undefined })],
      ["pr-8.json", later({ headRefOid: "" })],
      ["pr-8.json", later({ headRefOid: "../other" })],
      ["pr-8.json", later({ closingIssuesReferences: [{ number: "3" }] })],
      ["base-8", undefined],
      ["base-8", "\n"],
      ["base-8", `${trunk}\n${sha}\n`],
      ["issues-8.jsonl", undefined],
      ["issues-8.jsonl", "{private issue text"],
      ["issues-8.jsonl", '{"number":3}'],
      ["commits-8", undefined],
      ["checks-8.json", undefined],
    ] as const)("fails silently for missing or invalid %s: %s", (file, raw) => {
      gather(7, { title: "Docs" });
      gather(8, { title: "Later" });
      if (raw === undefined) rmSync(join(dir, file));
      else writeFileSync(join(dir, file), raw);
      save("order.json", { ...order, numbers: [7, 8] });
      expect(prepare()).toEqual(silent(1));
    });

    it.each(["intent-7.md", "ci-7.json", "stack.json", "stack.md"])("refuses to replace an existing %s", (file) => {
      gather(7, { title: "Docs" });
      save("order.json", order);
      const path = join(dir, file);
      writeFileSync(path, "original");
      expect(prepare()).toEqual(silent(1));
      expect(readFileSync(path, "utf8")).toBe("original");
    });

    it("renders stack.md in discovery order without any run directories", () => {
      gather(12, { title: pr.title, baseRefName: "release/v2", headRefName: "retry" }, "0123456789".repeat(4));
      gather(
        7,
        { title: "`é` & $1%", baseRefName: "retry", headRefName: "log", headRefOid: "deadbeef".repeat(5) },
        sha,
      );
      prepared(12, 7);
      expect(readFileSync(join(dir, "stack.md"), "utf8")).toBe(`# Stack #12 acme/widgets

via graphite, trunk release/v2

1. #12 Retry flaky uploads — base release/v2 @ 0123456 — head retry @ aaaaaaa
2. #7 \`é\` & $1% — base retry @ aaaaaaa — head log @ deadbee

## Intent

- #12: Awaiting code-based intent inference.
- #7: Awaiting code-based intent inference.
`);
    });

    it.each(metadata)("refuses a stack with a blank value in place of %s", (field) => {
      gather(7, { title: "Docs" });
      save("order.json", order);
      expect(prepare(metadata.map((value) => (value === field ? "" : value)))).toEqual(silent(1));
    });

    it.each([undefined, "{"])("fails silently for a missing or malformed order.json: %s", (raw) => {
      gather(7, { title: "Docs" });
      if (raw !== undefined) writeFileSync(join(dir, "order.json"), raw);
      expect(prepare()).toEqual(silent(1));
    });

    it.each([
      { trunk: null },
      { trunk: "" },
      { via: null },
      { via: "" },
      { numbers: [] },
      { numbers: [0] },
      { numbers: ["7"] },
      { numbers: [7, 7] },
    ])("refuses invalid discovery data: %j", (change) => {
      gather(0, { title: "Zero" });
      gather(7, { title: "Docs" });
      save("order.json", { ...order, ...change });
      expect(prepare()).toEqual(silent(1));
    });
  });

  describe("seed-input", () => {
    it("writes one tuicr note per question in card order, anchored only at the first decision evidence", () => {
      save("review.json", {
        decisions: [
          {
            question: "Why five?",
            evidence: [
              { file: "upload.sh", line: 12 },
              { file: "ignored.sh", line: 3 },
            ],
          },
          { question: "Drop this?", evidence: [{ file: "retry.sh", side: "old", line: 2, end_line: 8 }] },
          { question: "Why here?", evidence: [{ file: "README.md", line: null, side: null }] },
          { question: "Which limit?", evidence: [{ file: "env", side: "new", line: 1, end_line: 1 }] },
          { question: "Why now?" },
          {},
        ],
        unmet_intent: [{ question: "Log retries?", evidence }],
        description: { questions: [{ text: "Update the description?" }] },
        questions: ['What about "retry"?\nAnd backoff?', {}, { text: "Ready?" }],
      });
      const note = (content: string, anchor = {}) =>
        JSON.stringify({ content: `[AI Agent] ${content}`, type: "note", username: "bstack", ...anchor });
      const lines = [
        note("Why five?", { file: "upload.sh", side: "new", line: 12 }),
        note("Drop this?", { file: "retry.sh", side: "old", start_line: 2, end_line: 8 }),
        note("Why here?", { file: "README.md", side: "new" }),
        note("Which limit?", { file: "env", side: "new", line: 1 }),
        note("Why now?"),
        note("Log retries?"),
        note("Update the description?"),
        note('What about "retry"?\nAnd backoff?'),
        note("Ready?"),
      ];
      expect(run(["seed-input", dir], home)).toEqual(ok(lines.join("\n")));
    });

    it("writes zero bytes for a saved review with no questions", () => {
      save("review.json", {});
      expect(run(["seed-input", dir], home)).toEqual(silent(0));
    });

    it.each([undefined, "{bad json", "null", "[]", '{"questions":["Private?"]}\n{}'])(
      "fails silently unless review.json contains one object: %s",
      (raw) => {
        if (raw !== undefined) writeFileSync(join(dir, "review.json"), raw);
        expect(run(["seed-input", dir], home)).toEqual(silent(1));
      },
    );
  });

  describe("summary-result", () => {
    const fingerprint = blob("input");
    const desk = { fingerprint, session_id: "desk" };
    const result = (events?: string[], rc = 0) => {
      if (events) writeFileSync(join(stack, "summary.jsonl"), events.join("\n") + "\n");
      return run(["summary-result", stack, fingerprint, desk.session_id, String(rc)], home);
    };
    const json = JSON.stringify(summary);
    const ready = ok(JSON.stringify({ ...summary, status: "ready", ...desk }));
    const failure = ok(
      JSON.stringify({
        status: "failed",
        ...desk,
        reason: "the desk did not return a valid stack summary; see summary.err and summary.log",
      }),
    );

    it("accepts exactly one raw summary, without echoing malformed or invalid replies", () => {
      expect(result([end(`${json}\n`)])).toEqual(ready);
      for (const bad of ["", "{}", "{private model text", `${json}\n${json}`]) {
        expect(result([end(bad)]), bad).toEqual(failure);
      }
    });

    it("keeps extra fields and number spellings from the last complete fence but uses the desk identity", () => {
      const model = { ...summary, extra: 1, status: "failed", fingerprint: "old", session_id: "model" };
      const decimal = (value: object) => JSON.stringify(value).replace('"extra":1', '"extra":1.0');
      const events = [
        "not JSON",
        session("log"),
        end("```\n{}\n```\nFinal:\n```json"),
        end(decimal(model)),
        end("```\nAfterword\n```\n{}"),
      ];
      expect(result(events)).toEqual(ok(decimal({ ...model, status: "ready", ...desk })));
    });

    it("accepts a retry but fails on a nonzero exit or a final assistant error or abort", () => {
      const error = end("", "error", "private provider error");
      const tool = JSON.stringify({ type: "message_end", message: { role: "toolResult", stopReason: "stop" } });
      expect(result([error, end(json)])).toEqual(ready);
      expect(result([end(json)], 3)).toEqual(failure);
      expect(result([end(json), error, tool])).toEqual(failure);
      expect(result([end(json, "aborted")])).toEqual(failure);
    });

    it("fails silently when summary.jsonl is missing", () => {
      expect(result()).toEqual(silent(1));
    });
  });

  describe("pass-result", () => {
    const pass = (events: string[], rc = 0, err = "") => {
      writeFileSync(join(dir, "pass.jsonl"), events.join("\n") + "\n");
      writeFileSync(join(dir, "pass.err"), err);
      const out = run(["pass-result", dir, "7", sha, String(rc)], home);
      expect(out).toEqual({ status: 0, stdout: expect.stringMatching(/^[^\n]+\n$/), stderr: "" });
      return JSON.parse(out.stdout);
    };
    const failure = (reason: string, session_id: string | null = null) => ({
      status: "failed",
      summary: "",
      session_id,
      reason,
    });
    const invalid = "the reply is not a valid decisions JSON block";
    const json = JSON.stringify(reply);
    const card = { schema: "bercail.review/v1", pr: 7, head_sha: sha };

    it("uses the first nonempty session and the last complete fence across assistant messages", () => {
      const review = {
        ...reply,
        decisions: [
          { ...decision, stated: "commit abc" },
          { ...decision, question: "Why?" },
          { ...decision, stated: null },
        ],
        unmet_intent: [{ promise: "Log retries", question: "When?" }],
        description: { ...description, questions: [{ text: "Which retry count?" }] },
        questions: [{ text: "Ready?" }],
      };
      writeFileSync(join(dir, "diff.patch"), "+retry\n");
      const events = [
        "not JSON",
        session(""),
        session("first"),
        end('```json\n{"blocked":"old"}\n```'),
        session("second"),
        end("Final:\n  ```json"),
        end(JSON.stringify({ ...review, extra: true })),
        end("```\nAfterword\n```\n{}"),
      ];
      expect(pass(events)).toEqual({
        status: "ready",
        session_id: "first",
        summary: "3 decisions, 2 undocumented, 1 unmet, description thin, 4 questions",
        review: { ...card, session_id: "first", ...review },
      });
    });

    it("rejects legacy cards, missing intent or description, malformed and multiple JSON values", () => {
      const bad = [legacy, { ...legacy, description }, { ...legacy, intent_analysis: intent }, { ...reply, why: "" }];
      const inputs = bad.map((value) => JSON.stringify(value));
      for (const text of [...inputs, "{}", "{private model text", `${json}\n${json}`, `{"blocked":"old"}\n${json}`]) {
        expect(pass([session("s"), end(text)]), text).toEqual(failure(invalid, "s"));
      }
    });

    it("requires intent evidence only for a nonempty diff and fills missing fields in a raw reply", () => {
      const analysis = { ...intent, evidence: [] };
      const bare = { why: reply.why, why_source: "diff", intent_analysis: analysis, decisions: [], description };
      const events = [end(JSON.stringify(bare))];
      writeFileSync(join(dir, "diff.patch"), "+retry\n");
      expect(pass(events)).toEqual(failure(invalid));
      writeFileSync(join(dir, "diff.patch"), "");
      expect(pass(events)).toEqual({
        status: "ready",
        session_id: null,
        summary: "0 decisions, 0 undocumented, 0 unmet, description thin, 0 questions",
        review: { ...card, session_id: "", ...bare, unmet_intent: [], questions: [] },
      });
    });

    it("the last assistant message decides whether a zero exit failed or a retry succeeded", () => {
      const error = end("", "error", "429 rate limited");
      const tool = JSON.stringify({ type: "message_end", message: { role: "toolResult", stopReason: "stop" } });
      expect(pass([end(json), error, tool], 0, "ignored")).toEqual(failure("pi failed: 429 rate limited"));
      expect(pass([end(json, "aborted")])).toEqual(failure("pi failed: aborted"));
      expect(pass([error, end(json)])).toEqual({
        status: "ready",
        session_id: null,
        summary: "1 decisions, 1 undocumented, 1 unmet, description thin, 0 questions",
        review: { ...card, session_id: "", ...reply },
      });
    });

    it("uses the last stderr line for an exit or missing reply", () => {
      expect(pass([end(json)], 3, "first\nprovider error\n")).toEqual(failure("pi exited 3: provider error"));
      expect(pass([], 0, "first\nlast")).toEqual(failure("no reply: last"));
      expect(pass([end("")])).toEqual(failure("no reply"));
    });

    it("a blocked reply wins over a nonzero exit or provider failure and omits an empty reason", () => {
      const blocked = { status: "blocked", summary: "", session_id: null };
      expect(pass([end('```\n{"blocked":"empty"}\n```')], 3)).toEqual({ ...blocked, reason: "empty" });
      expect(pass([end('{"blocked":""}', "error")])).toEqual(blocked);
    });
  });

  it("summary-input writes sorted JSON plus LF in stack order, preserving saved numbers and extra fields", () => {
    const other = { ...pr, number: 8, labels: ["résumé"] };
    saveStack(7, [other, pr]);
    const first = join(stack, "pr-8", sha);
    mkdirSync(first, { recursive: true });
    writeFileSync(join(first, "run.json"), JSON.stringify({ status: "ready" }));
    const old = { why: "Old context", decisions: [] };
    writeFileSync(join(first, "review.json"), JSON.stringify(old));
    save("run.json", { status: "ready" });
    const decimal = (text: string) => text.replace('"line":1', '"line":1.0');
    writeFileSync(join(dir, "review.json"), decimal(JSON.stringify(reply)));
    const prs = [
      { ...other, review: old },
      { ...pr, review: reply },
    ];
    const expected = sorted({ repo: "acme/widgets", root: 7, via: "github", trunk: "main", prs });
    expect(run(["summary-input", stack], home)).toEqual(ok(decimal(expected)));
  });

  it("summary-input refuses unreadable stacks, a missing current PR and paths in place of heads", () => {
    const input = () => run(["summary-input", stack], home);
    writeFileSync(join(stack, "stack.json"), "{");
    expect(input()).toEqual(silent(1));
    save("run.json", { status: "ready" });
    save("review.json", reply);
    saveStack(9, [pr]);
    expect(input()).toEqual(silent(1));
    saveStack(7, [{ ...pr, head_sha: `../pr-7/${sha}` }]);
    expect(input()).toEqual(silent(1));
  });

  it("summary-input writes nothing if a later card is missing, blocked or invalid", () => {
    saveStack(7, [pr, { ...pr, number: 8 }]);
    save("run.json", { status: "ready" });
    save("review.json", reply);
    const input = () => run(["summary-input", stack], home);
    expect(input()).toEqual(silent(1));
    const last = join(stack, "pr-8", sha);
    mkdirSync(last, { recursive: true });
    writeFileSync(join(last, "review.json"), JSON.stringify(legacy));
    writeFileSync(join(last, "run.json"), JSON.stringify({ status: "blocked" }));
    expect(input()).toEqual(silent(1));
    writeFileSync(join(last, "run.json"), JSON.stringify({ status: "ready" }));
    writeFileSync(join(last, "review.json"), JSON.stringify({ ...reply, why: "" }));
    expect(input()).toEqual(silent(1));
  });

  it("state shows a summary only for the exact ready cards it was made from", () => {
    saveStack(7, [pr]);
    const card = { why: "Retry failures", decisions: [] };
    save("review.json", card);
    save("run.json", { status: "ready", summary: "0 decisions" });
    const input = { repo: "acme/widgets", root: 7, via: "github", trunk: "main", prs: [{ ...pr, review: card }] };
    const fingerprint = blob(`${sorted(input)}\n`);
    const summary = (value?: object) => {
      if (value) writeFileSync(join(stack, "stack-summary.json"), JSON.stringify(value));
      return state("--stack", stack).summary;
    };
    const desk = { status: "waiting", reason: "Waiting for the desk to summarize the ready stack." };
    const cards = { status: "waiting", reason: "Stack summary follows when every card is ready." };
    expect(summary()).toEqual(desk);
    const ready = { overview: "One PR", order: ["#7"], risks: [], start_here: [], status: "ready", fingerprint };
    expect(summary(ready)).toEqual(ready);
    const lock = join(stack, "summary.lock");
    symlinkSync(String(process.pid), lock);
    expect(summary()).toEqual({ status: "running" });
    rmSync(lock);
    symlinkSync("gone", lock);
    const failure = { status: "failed", fingerprint, session_id: "s", reason: "no valid summary" };
    expect(summary(failure)).toEqual(failure);
    expect(summary({ ...ready, fingerprint: blob("{}\n") })).toEqual(desk);
    const changed = [{ statement: "New", kind: "scope", fits_intent: "yes", evidence: [] }];
    save("review.json", { ...card, decisions: changed });
    expect(summary(ready)).toEqual(desk);
    save("review.json", { why: "No decisions" });
    expect(summary()).toEqual(cards);
    save("review.json", { ...card, questions: ["A legacy question?"] });
    expect(summary()).toEqual(cards);
    save("review.json", card);
    save("run.json", { status: "blocked", reason: "empty diff" });
    expect(summary()).toEqual(cards);
  });

  it("state waits for valid cards even when the summary lock is live", () => {
    saveStack(7, [pr]);
    save("run.json", { status: "ready" });
    symlinkSync(String(process.pid), join(stack, "summary.lock"));
    const evidence = [{ file: "a", line: 3, side: "new" }];
    const decision = { statement: "Retry", kind: "scope", fits_intent: "yes", evidence };
    const intent = {
      confidence: "high",
      assessment: "Useful",
      evidence,
      clues: [{ source: "body", detail: "Retry", alignment: "agrees" }],
    };
    const description = { grade: "complete", template: "none", missing: [], contradictions: [] };
    const valid = { why: "Retry", why_source: "diff", intent_analysis: intent, decisions: [decision], description };
    save("review.json", valid);
    expect(state("--stack", stack).summary.status).toBe("running");
    for (const change of [
      { decisions: [{ ...decision, evidence: [{ file: "a", side: "bad" }] }] },
      { decisions: [{ ...decision, evidence: [{ file: "../a" }] }] },
      { decisions: [{ ...decision, kind: "bad" }] },
      { intent_analysis: { ...intent, confidence: "bad" } },
      { description: { ...description, grade: "thin" } },
    ]) {
      save("review.json", { ...valid, ...change });
      expect(state("--stack", stack).summary, JSON.stringify(change)).toEqual({
        status: "waiting",
        reason: "Stack summary follows when every card is ready.",
      });
    }
  });

  it("dir and card ignore unrelated metadata in older saved files", () => {
    writeFileSync(join(stack, "stack.json"), JSON.stringify({ current: 7, root: "7", prs: [pr] }));
    save("review.json", {
      why: "Old context",
      decisions: [{ statement: "Retry", evidence: [{ file: "a", side: 1 }] }],
    });
    expect(run(["dir"])).toEqual(ok(dir));
    expect(run(["card"]).stdout).toContain("[?] Retry\n     a  UNDOCUMENTED");
  });

  it("state distinguishes a saved evidence line of 1.0 from 1 in the summary fingerprint", () => {
    saveStack(7, [pr]);
    const decision = {
      kind: "scope",
      statement: "Retry",
      fits_intent: "yes",
      question: "Why?",
      evidence: [{ file: "x", line: 1 }],
    };
    const review = { why: "Retry failures", decisions: [decision] };
    const input = sorted({ repo: "acme/widgets", root: 7, via: "github", trunk: "main", prs: [{ ...pr, review }] });
    const decimal = (text: string) => text.replace('"line":1', '"line":1.0');
    save("run.json", { status: "ready" });
    writeFileSync(join(dir, "review.json"), decimal(JSON.stringify(review)));
    const show = (text: string) => {
      writeFileSync(
        join(stack, "stack-summary.json"),
        JSON.stringify({ status: "ready", fingerprint: blob(`${text}\n`) }),
      );
      return state("--stack", stack);
    };
    expect(show(input).summary.status).toBe("waiting");
    const fresh = show(decimal(input));
    expect(fresh.summary.status).toBe("ready");
    expect(fresh.prs[0].questions).toEqual([{ text: "Why?", at: "x:1.0" }]);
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
