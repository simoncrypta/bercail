// Replay the proposed Home gesture's boundary with the real ledger. The input
// steps in graph.json are cases for the Home change, not a second UI in tests.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import { door, mergesIn, QuestionStore } from "../shep/pi/questions.ts";
import { env, ok, spec } from "./shep_question_cli_fixture.ts";
import { json } from "./shell.ts";

const model = join(import.meta.dirname, "statechart/home-press");
const graph = json(join(model, "graph.json"));
beforeAll(() => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(model, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/home-press/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

const plan = () =>
  spec({
    kind: "planning",
    prompt: "Start today?",
    recommendation: { choice: "yes", why: "Ready" },
    issue: null,
    desk: null,
    base: null,
    action: null,
  });

test("a revised card keeps reversible only on the revision asked for it, even without a timer", () => {
  env.BERCAIL_SHEP_DECISION_TIMEOUT = "0";
  ok("create", { ...plan(), reversible: true });
  ok("revise", { ...plan(), requestId: "remove", token: "Q1@1" });
  ok("revise", { ...plan(), requestId: "restore", token: "Q1@2", reversible: true });
  const stored = ok("json").questions;
  expect(stored.map((q: any) => [q.revision, q.reversible, q.deadline])).toEqual([
    [1, true, undefined],
    [2, undefined, undefined],
    [3, true, undefined],
  ]);
});

for (const [from, , to] of graph.steps) {
  const pre = graph.states[from].vars;
  const post = graph.states[to].vars;
  if (pre.phase !== "Checking" || from === to) continue;
  test(`Home ${pre.card} ${pre.armed ? "confirm" : "direct"} ${pre.input}: ${post.fault || "save"}`, () => {
    const marked = pre.card === "marked";
    ok("create", { ...plan(), reversible: marked });
    const token = "Q1@1";
    const store = new QuestionStore(env.BERCAIL_SHEP_STATE!);
    const [q] = store.snapshot().questions;
    const check = ok("check", undefined, [token]);
    expect(check.status).toBe("fresh");
    // The CLI only prints a door for marked revisions. The function also
    // calls the plain plan two-way; that alone must not justify a direct send.
    expect(door(q, () => mergesIn(check)).door).toBe("two-way");
    expect(q.reversible === true && check.door?.door === "two-way").toBe(marked);
    if (!marked) expect(pre.armed).toBe(true);

    if (post.fault === "revision") ok("revise", { ...plan(), requestId: "replace", token });
    if (post.fault === "refusal") check.status = "stale";
    if (post.fault === "deadline") vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(q.deadline!);
    try {
      const result = store.answer("pick", token, "no", "panel picker", check);
      const saved = post.phase === "Recorded";
      expect(result.accepted).toBe(saved);
      const answers = store.snapshot().questions.flatMap((r) => (r.answer ? [r.answer.choice] : []));
      expect(answers).toEqual(saved ? ["no"] : []);
    } finally {
      vi.useRealTimers();
    }
  });
}
