// bercail review-pr's saved stack (tests/review_pr_fixture.ts): prepare, seed-input and
// summary-result.
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  blob,
  dir,
  end,
  evidence,
  failed,
  home,
  ok,
  pr,
  save,
  savedStack,
  session,
  sha,
  silent,
  stack,
  summary,
  run,
} from "./review_pr_fixture.ts";

savedStack(() => {
  describe("prepare", () => {
    const order = { via: "graphite", trunk: "release/v2", numbers: [7] };
    const metadata = ["git.example", "acme", "widgets", "gh", "/review wt", "/source repo"];
    const prepare = (args = metadata) => run(["prepare", dir, ...args]);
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

    it("renders the draft with its flags, fetched issues, raw pinned commits and lock or generated files", () => {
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
          { path: "dist/out.ts", additions: 40, deletions: 2, changeType: "MODIFIED" },
          { path: "package-lock.json", additions: 1, deletions: 0, changeType: "ADDED" },
          { path: "built/out.ts", additions: 1, deletions: 0, changeType: "ADDED" },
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

- dist/out.ts (+40 -2, modified) [lock or generated: name only]
- package-lock.json (+1 -0, added) [lock or generated: name only]
- built/out.ts (+1 -0, added)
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
});
