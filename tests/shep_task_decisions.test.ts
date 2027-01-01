// A first dispatch checks the subject of the job, not the work message.
import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { World } from "./shep_task_fixture.ts";

let w: World;
beforeEach(() => {
  const world = new World();
  w = world;
  const desk = w.terminals.get("t9")!;
  w.partialLaunch();
  w.spawn = w.startsT9(desk);
  w.put({ id: "app-1", title: "Gateway token", status: "open", metadata: {} });
  return () => world.remove();
});

const ledger = (contents: string) => {
  mkdirSync(join(w.state, "shep"), { recursive: true });
  writeFileSync(join(w.state, "shep/questions.json"), contents);
};

it.effect("only the first launch needs every decision from the preview, at its current revision", () =>
  Effect.gen(function* () {
    const target = { repo: join(w.repo, ".git"), issue: "app-9", topic: "gateway-token" };
    const card = {
      id: "Q5",
      revision: 2,
      kind: "planning",
      status: "answered",
      prompt: "Which option?",
      target,
      answer: { choice: "Old default", source: "default after timeout" },
      settled: { outcome: "reversed", choice: "Drop it", at: "2026-12-01T10:00:00Z" },
    };
    ledger(
      JSON.stringify({
        questions: [
          card,
          { ...card, id: "Q6", target: { ...target, repo: "/elsewhere/.git" } },
          { ...card, id: "Q7", status: "withdrawn", settled: undefined, answer: undefined },
          { ...card, id: "Q8", target: { ...target, topic: "gateway-logs" } },
          { ...card, id: "Q9", kind: "guard" },
          { ...card, id: "Q10", status: "withdrawn", withdrawal: { reason: "Reversal handled" } },
        ],
      }),
    );
    const request = w.request("r1", { branch: "fix" });
    const dry = yield* w.dispatch(request, { dryRun: true });
    expect(dry).toMatchObject({ status: "would-start", authority: false });
    expect(dry.warning).toBe("Decided before: Q5@2, Q10@2. Check these records before proceeding.");
    expect(w.spawns).toHaveLength(0);
    const first = yield* w.dispatch(request, { waitReady: true }).pipe(Effect.result);
    expect(w.spawns).toHaveLength(0);
    expect(w.task()).toBeUndefined();
    expect(first).toMatchObject({ failure: { data: { missing: ["Q5@2", "Q10@2"] } } });
    const text = { ...request, decisionsRead: "Q5@2, Q10@2" };
    expect(yield* Effect.flip(w.dispatch(text))).toMatchObject({ data: { missing: ["Q5@2", "Q10@2"] } });
    const partial = { ...request, decisionsRead: ["Q5@2", "Q10@1"] };
    expect(yield* Effect.flip(w.dispatch(partial))).toMatchObject({ data: { missing: ["Q10@2"] } });
    expect(w.spawns).toHaveLength(0);
    expect(w.task()).toBeUndefined();

    const corrected = { ...request, decisionsRead: ["Q10@2", "Q5@2"] };
    expect(yield* w.dispatch(corrected)).toMatchObject({ status: "started", warning: dry.warning });
    expect(yield* w.dispatch(request)).toMatchObject({ status: "queued" });
    expect(w.spawns).toHaveLength(1);
    const follow = yield* w.dispatch(w.request("r2"));
    expect(follow.status).toBe("queued");
    expect(follow.warning).toBeUndefined();
  }),
);

it.effect("a dropped job warns alongside low memory even without a ledger, a landed job does not", () =>
  Effect.gen(function* () {
    w.memory.free = 1024 ** 3;
    const old = { title: "Gateway token", status: "closed" };
    w.put({ ...old, id: "app-2", close_reason: "Dropped: keep passwords" });
    w.put({ ...old, id: "app-3", close_reason: "Landed: rejected old login design" });
    w.put({ ...old, id: "app-4", title: "Gateway logs", close_reason: "Dropped" });
    w.put({ ...old, id: "app-5\nnot an ID", close_reason: "Dropped" });
    const out = yield* w.dispatch(w.request("r1", { branch: "fix" }), { dryRun: true });
    expect(out.warning).toContain("No room:");
    expect(out.warning).toContain("Decided before: app-2");
    expect(out.warning).not.toMatch(/app-[345]|keep passwords/);
  }),
);

it("a FIFO ledger warns and releases the dispatch lock without waiting for a writer", async () => {
  const path = join(w.state, "shep/questions.json");
  mkdirSync(join(w.state, "shep"), { recursive: true });
  execFileSync("mkfifo", [path]);
  // Give a stuck reader EOF, even if it reaches the FIFO after the first deadline.
  let rescued = false;
  const rescue = setInterval(() => {
    rescued = true;
    closeSync(openSync(path, constants.O_RDWR | constants.O_NONBLOCK));
  }, 2000);
  try {
    const out = await Effect.runPromise(w.dispatch(w.request("r1", { branch: "fix" })));
    expect(rescued, "dispatch waited for a FIFO writer").toBe(false);
    expect(out.status).toBe("started");
    expect(w.spawns).toHaveLength(1);
    expect(existsSync(join(w.repo, ".git/bercail-task.lock"))).toBe(false);
    expect(out.warning).toBe("Dispatch could not read the question ledger. Check it before proceeding.");
  } finally {
    clearInterval(rescue);
  }
});

it.effect("an unreadable ledger warns without refusing a new desk", () =>
  Effect.gen(function* () {
    const request = w.request("r1", { branch: "fix" });
    ledger('{"questions":{}}');
    const dry = yield* w.dispatch(request, { dryRun: true });
    expect(dry.warning).toContain("could not read");
    ledger("{ not json");
    expect((yield* w.dispatch(request, { dryRun: true })).warning).toBe(dry.warning);
    ledger('{"questions":[1e999]}');
    expect(yield* w.dispatch(request)).toMatchObject({ status: "started", warning: dry.warning });
  }),
);
