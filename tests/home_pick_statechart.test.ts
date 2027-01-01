// Replay every branch, including both winners of the OK/Undo race. The host
// supplies panel snapshots and the live check; only Shep can do the actual undo.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { DEFAULT_SOURCE, QuestionStore, tokenOf, type QuestionSpec } from "../shep/pi/questions.ts";
import { homeWindow } from "./home_window.ts";
import { isolate, json } from "./shell.ts";

const spec = join(import.meta.dirname, "statechart/home-pick");
const graph = json(join(spec, "graph.json"));
type Step = [number, string, number];
function paths(at: number): Step[][] {
  return graph.steps
    .filter(([from]: Step) => from === at)
    .flatMap((step: Step) => (step[1] === "End" ? [[step]] : paths(step[2]).map((tail) => [step, ...tail])));
}

beforeAll(() => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(spec, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/home-pick/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const options = ["Start", "Wait"];
const keys: Record<string, string> = {
  Highlight: "down",
  Other: "down",
  Click: "pick",
  Send: "enter",
  Reverse: "r",
  Adopt: "o",
  Refresh: "draw",
  ReadBack: "draw",
};
for (const path of paths(graph.states.findIndex((s: any) => s.start))) {
  it(`Home: ${path.map(([, action, to]) => `${action}:${to}`).join(" ")}`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-11-14T12:00:00Z");
    const { dir } = isolate();
    const store = new QuestionStore(dir);
    const plan: QuestionSpec = {
      kind: "planning",
      prompt: "Start today?",
      options,
      reversible: true,
      recommendation: { choice: "Start", why: "Ready" },
      origin: { event: "plan", session: "shep", entry: null },
      target: {
        repo: dir,
        topic: "plan",
        issue: null,
        desk: null,
        space: null,
        session: null,
        worktree: null,
        head: null,
        stagedTree: null,
        base: null,
        baseRef: null,
        action: null,
      },
    };
    store.create("open", plan, () => plan);
    let check = { status: "fresh", current: plan.target, reasons: [] as string[] };
    const checked: Record<string, typeof check> = {};
    const cards = () => {
      const q = store.snapshot().questions.at(-1)!;
      const defaulted = q.answer?.source === DEFAULT_SOURCE && q.settled?.outcome !== "ok";
      return q.status === "pending" || (q.status === "answered" && defaulted)
        ? [{ ...q, ...check, token: tokenOf(q), defaulted: q.answer, reversed: q.settled, canUndo: true }]
        : [];
    };
    const windows = { a: await homeWindow(cards), b: await homeWindow(cards) };
    const messages: Record<string, any> = {};
    for (const [from, action, to] of path) {
      const pre = graph.states[from].vars;
      const post = graph.states[to].vars;
      const w = ["on", "sees", "sent"].some((k) => JSON.stringify(pre[k].b) !== JSON.stringify(post[k].b)) ? "b" : "a";
      let input: string | { accepted: boolean } = keys[action];
      if (action === "Changed") check = { ...check, status: "stale", reasons: ["target moved"] };
      else if (action === "Verify") checked[w] = check;
      else if (action === "Replace") store.revise("replace", "Q1@1", plan, () => plan);
      else if (action === "Timeout") {
        vi.setSystemTime(Date.now() + 3600000);
        store.expire("Q1@1", check);
      } else if (action === "Remove") store.withdraw("remove", "Q1@1", "undone");
      else if (action === "Save" || action === "Refuse") {
        const { requestId, token, choice, outcome, source } = messages[w];
        // A stale target goes straight to Refuse, without a successful Verify.
        const live = checked[w] ?? check;
        input = outcome
          ? store.settle(requestId, token, outcome, choice ?? null, source, live)
          : store.answer(requestId, token, choice, source, live);
        expect(input.accepted).toBe(post.say[w] === "recorded");
      } else if (!input && action !== "End") throw Error(action);
      if (input) {
        const { request, screen, ids } = await windows[w].step(input);
        messages[w] = request;
        const sent = post.sent[w];
        const fields = sent.ch
          ? { choice: options[sent.ch - 1] }
          : { outcome: sent.kind === "undo" ? "reversed" : "ok" };
        expect(request, action).toEqual(
          sent.rev
            ? { requestId: expect.any(String), token: `Q1@${sent.rev}`, source: "panel picker", ...fields }
            : undefined,
        );
        expect(screen.includes("Not recorded")).toBe(post.say[w] === "refused");
        if (action === "Click") expect(screen).toContain(`Enter answer “${options[post.pick[w] - 1]}”`);
        if (action === "Highlight") expect(screen).not.toContain("Enter answer");
        if (input === "draw") {
          const cardsShown = ids.filter((id) => id.startsWith("home-Q"));
          expect(cardsShown).toEqual(post.seen[w] ? [`home-Q1@${post.seen[w]}`] : []);
          expect(screen.includes("Undoing")).toBe(post.sees[w] === "reversed");
          expect(screen.includes("Shep picked")).toBe(post.sees[w] === "defaulted");
          if (post.say[w] !== "recorded") expect(ids.includes("home-discuss-Q1@" + post.seen[w])).toBe(post.on[w]);
          expect(screen).not.toContain("Enter answer");
        }
      }
      const q = store.snapshot().questions.at(-1)!;
      const status =
        q.status === "withdrawn"
          ? q.status
          : (q.settled?.outcome ?? (q.answer?.source === DEFAULT_SOURCE ? "defaulted" : q.status));
      expect([q.revision, status, q.answer?.choice], action).toEqual([
        post.rev,
        post.st,
        options[post.took[post.rev] - 1],
      ]);
      if (status === "reversed") expect(q.settled?.choice).toBeNull();
    }
  });
}
