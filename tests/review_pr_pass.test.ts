// bercail review-pr's saved stack (tests/review_pr_fixture.ts): what a pass made of a turn, and the
// summary of the cards.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { passResult } from "../src/reviewPass.ts";
import { summaryInput } from "../src/reviewSummary.ts";
import { native } from "./parity_harness.ts";
import {
  blob,
  decision,
  description,
  dir,
  end,
  intent,
  legacy,
  ok,
  pr,
  reply,
  save,
  savedStack,
  saveStack,
  session,
  sha,
  sorted,
  stack,
  state,
  run,
} from "./review_pr_fixture.ts";

savedStack(() => {
  describe("a turn's result", () => {
    const pass = async (events: string[], rc = 0, err = "") => {
      writeFileSync(join(dir, "pass.jsonl"), events.join("\n") + "\n");
      writeFileSync(join(dir, "pass.err"), err);
      return JSON.parse(JSON.stringify(await native(passResult(dir, 7, sha, rc))));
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

    it("uses the first nonempty session and the last complete fence across assistant messages", async () => {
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
      expect(await pass(events)).toEqual({
        status: "ready",
        session_id: "first",
        summary: "3 decisions, 2 undocumented, 1 unmet, description thin, 4 questions",
        review: { ...card, session_id: "first", ...review },
      });
    });

    it("rejects legacy cards, missing intent or description, malformed and multiple JSON values", async () => {
      const bad = [legacy, { ...legacy, description }, { ...legacy, intent_analysis: intent }, { ...reply, why: "" }];
      const inputs = bad.map((value) => JSON.stringify(value));
      for (const text of [...inputs, "{}", "{private model text", `${json}\n${json}`, `{"blocked":"old"}\n${json}`]) {
        expect(await pass([session("s"), end(text)]), text).toEqual(failure(invalid, "s"));
      }
    });

    it("requires intent evidence only for a nonempty diff and fills missing fields in a raw reply", async () => {
      const analysis = { ...intent, evidence: [] };
      const bare = { why: reply.why, why_source: "diff", intent_analysis: analysis, decisions: [], description };
      const events = [end(JSON.stringify(bare))];
      writeFileSync(join(dir, "diff.patch"), "+retry\n");
      expect(await pass(events)).toEqual(failure(invalid));
      writeFileSync(join(dir, "diff.patch"), "");
      expect(await pass(events)).toEqual({
        status: "ready",
        session_id: null,
        summary: "0 decisions, 0 undocumented, 0 unmet, description thin, 0 questions",
        review: { ...card, session_id: "", ...bare, unmet_intent: [], questions: [] },
      });
    });

    it("the last assistant message decides whether a zero exit failed or a retry succeeded", async () => {
      const error = end("", "error", "429 rate limited");
      const tool = JSON.stringify({ type: "message_end", message: { role: "toolResult", stopReason: "stop" } });
      expect(await pass([end(json), error, tool], 0, "ignored")).toEqual(failure("pi failed: 429 rate limited"));
      expect(await pass([end(json, "aborted")])).toEqual(failure("pi failed: aborted"));
      expect(await pass([error, end(json)])).toEqual({
        status: "ready",
        session_id: null,
        summary: "1 decisions, 1 undocumented, 1 unmet, description thin, 0 questions",
        review: { ...card, session_id: "", ...reply },
      });
    });

    it("uses the last stderr line for an exit or missing reply", async () => {
      expect(await pass([end(json)], 3, "first\nprovider error\n")).toEqual(failure("pi exited 3: provider error"));
      expect(await pass([], 0, "first\nlast")).toEqual(failure("no reply: last"));
      expect(await pass([end("")])).toEqual(failure("no reply"));
    });

    it("a blocked reply wins over a nonzero exit or provider failure and omits an empty reason", async () => {
      const blocked = { status: "blocked", summary: "", session_id: null };
      expect(await pass([end('```\n{"blocked":"empty"}\n```')], 3)).toEqual({ ...blocked, reason: "empty" });
      expect(await pass([end('{"blocked":""}', "error")])).toEqual(blocked);
    });
  });

  it("a summary reads sorted JSON plus LF in stack order, preserving saved numbers and extra fields", async () => {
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
    expect(String(await native(summaryInput(stack)))).toBe(`${decimal(expected)}\n`);
  });

  it("a summary has no input from unreadable stacks, a missing current PR or paths in place of heads", async () => {
    const input = () => native(summaryInput(stack));
    writeFileSync(join(stack, "stack.json"), "{");
    expect(await input()).toBeUndefined();
    save("run.json", { status: "ready" });
    save("review.json", reply);
    saveStack(9, [pr]);
    expect(await input()).toBeUndefined();
    saveStack(7, [{ ...pr, head_sha: `../pr-7/${sha}` }]);
    expect(await input()).toBeUndefined();
  });

  it("a summary has no input if a later card is missing, blocked or invalid", async () => {
    saveStack(7, [pr, { ...pr, number: 8 }]);
    save("run.json", { status: "ready" });
    save("review.json", reply);
    const input = () => native(summaryInput(stack));
    expect(await input()).toBeUndefined();
    const last = join(stack, "pr-8", sha);
    mkdirSync(last, { recursive: true });
    writeFileSync(join(last, "review.json"), JSON.stringify(legacy));
    writeFileSync(join(last, "run.json"), JSON.stringify({ status: "blocked" }));
    expect(await input()).toBeUndefined();
    writeFileSync(join(last, "run.json"), JSON.stringify({ status: "ready" }));
    writeFileSync(join(last, "review.json"), JSON.stringify({ ...reply, why: "" }));
    expect(await input()).toBeUndefined();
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
