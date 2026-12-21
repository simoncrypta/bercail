// A routine run's result (src/routineResult.ts): the outcome, the state to
// write, the run's line, the findings' statuses and the event, which
// routineFinish.ts writes under state.lock. The expected texts are what
// _routine_finish's jq program printed before the port.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { Schema } from "effect";
import { compact, savedJson } from "../src/json.ts";
import { routineResult } from "../src/routineResult.ts";
import { USAGE, config, home, posixEffect, put, routine, tools } from "./routine_fixture.ts";

const every = { name: "check", run: null, command: ["q"], at: null, every: "4h", errors: [] };
const ctx = (over: Record<string, Schema.Json> = {}) => ({
  name: "check",
  id: "20261219T120000Z-9",
  due: "2026-12-19T12:00:00Z",
  start: "2026-12-19T12:00:00Z",
  end: "2026-12-19T12:00:05Z",
  start_s: 1797671500,
  entry: every,
  load: "",
  slot: null,
  slot_stamp: null,
  ...over,
});
const defaults = { next_due: null, failures: 0, paused: false, sent: {}, outbox: [], outputs: [] };
const finding = (key: string, hash: string) => ({
  key,
  title: key.toUpperCase(),
  detail: null,
  repo: null,
  issue: null,
  hash,
});
const line = (more: object) => ({
  id: "20261219T120000Z-9",
  due: "2026-12-19T12:00:00Z",
  start: "2026-12-19T12:00:00Z",
  end: "2026-12-19T12:00:05Z",
  ...more,
});
const event = (outcome: string, counts: object | null) => ({
  source: "bercail",
  schema: "bercail.routine/v1",
  kind: "routine",
  sink: "shep",
  at: "2026-12-19T12:00:05Z",
  event_id: "routine:check:20261219T120000Z-9",
  routine: "check",
  run: "20261219T120000Z-9",
  outcome,
  counts,
  show: "bercail routine show check --run 20261219T120000Z-9",
});

it("a failed run and a load skip are what the jq program wrote, byte for byte", () => {
  const state = { ...defaults, next_due: 1797670000 };
  expect(compact(routineResult(state, ctx(), null, "exit 3: boom"))).toBe(
    '{"state":{"next_due":1797685900,"failures":1,"paused":false,"sent":{},"outbox":[],"outputs":[],"slot":1797670000},"run":{"id":"20261219T120000Z-9","due":"2026-12-19T12:00:00Z","start":"2026-12-19T12:00:00Z","end":"2026-12-19T12:00:05Z","outcome":"failed","reason":null,"counts":null,"event":null,"error":"exit 3: boom"},"paused_now":false,"findings":null,"event":null}',
  );
  expect(compact(routineResult({ ...state, failures: 1 }, ctx({ load: "all 2 slots busy elsewhere" }), null, ""))).toBe(
    '{"state":{"next_due":1797685900,"failures":1,"paused":false,"sent":{},"outbox":[],"outputs":[],"slot":1797670000},"run":{"id":"20261219T120000Z-9","due":"2026-12-19T12:00:00Z","start":"2026-12-19T12:00:00Z","end":"2026-12-19T12:00:05Z","outcome":"skipped","reason":"load","detail":"all 2 slots busy elsewhere","counts":null,"event":null,"error":null}}',
  );
});

it("new and changed findings emit: the hashes sent, the event in the outbox, and the last ten outputs", () =>
  Effect.gen(function* () {
    // As state.json spells it: the 1.0 in the outbox is kept as written.
    const state = yield* savedJson(
      '{"next_due":1797670000,"failures":2,"sent":{"a":"h1","b":"h2"},"outbox":[{"x":1.0}],"outputs":["r1","r2","r3","r4","r5","r6","r7","r8","r9","r10"],"x":"kept"}',
    );
    const result = routineResult(
      Object.assign({}, defaults, state as Schema.JsonObject),
      ctx(),
      [finding("a", "h1"), finding("b", "h2new"), finding("c", "h3")],
      "",
    );
    const counts = { found: 3, new: 1, changed: 1 };
    expect(result.run).toEqual(
      line({ outcome: "emitted", reason: null, counts, event: "routine:check:20261219T120000Z-9", error: null }),
    );
    const row = (key: string, status: string) => ({
      key,
      title: key.toUpperCase(),
      detail: null,
      repo: null,
      issue: null,
      status,
    });
    expect(result.findings).toEqual([row("a", "same"), row("b", "changed"), row("c", "new")]);
    expect(result.event).toEqual(event("emitted", counts));
    expect(compact(result.state)).toBe(
      `{"next_due":1797685900,"failures":0,"paused":false,"sent":{"a":"h1","b":"h2new","c":"h3"},"outbox":[{"x":1.0},${compact(event("emitted", counts))}],"outputs":["r2","r3","r4","r5","r6","r7","r8","r9","r10","20261219T120000Z-9"],"x":"kept","kept":"20261219T120000Z-9","slot":1797670000}`,
    );
  }).pipe(Effect.runSync));

it("nothing new is a quiet skip that keeps no output and sends no event", () => {
  const result = routineResult({ ...defaults, sent: { a: "h1" } }, ctx(), [finding("a", "h1")], "");
  expect(result.run).toMatchObject({
    outcome: "skipped",
    reason: "quiet",
    counts: { found: 1, new: 0, changed: 0 },
    event: null,
  });
  expect([result.event, result.state.outbox, result.state.outputs]).toEqual([null, [], []]);
});

it("the third failure in a row pauses the routine once, with a paused event; a paused one counts on quietly", () => {
  const third = routineResult({ ...defaults, failures: 2 }, ctx(), null, "timed out after 600s");
  expect([third.paused_now, third.state.paused, third.state.failures, third.run.event]).toEqual([
    true,
    true,
    3,
    "routine:check:20261219T120000Z-9",
  ]);
  expect(third.state.outbox).toEqual([event("paused", null)]);
  const later = routineResult({ ...defaults, failures: 5, paused: true }, ctx(), null, "exit 1");
  expect([later.paused_now, later.state.failures, later.event, later.state.outbox]).toEqual([false, 6, null, []]);
});

it("a scheduled run names its event by its slot and records the highest slot met; next due comes after it", () => {
  const result = routineResult(
    { ...defaults, next_due: 1797671400, slot: 1797657000 },
    ctx({ slot: 1797671400, slot_stamp: "20261219T123000Z" }),
    [finding("a", "h1")],
    "",
  );
  expect([result.state.slot, result.state.next_due, result.run.event]).toEqual([
    1797671400,
    1797671500 + 4 * 3600,
    "routine:check:20261219T123000Z",
  ]);
  // A clock that went back: the slot met is after the start, and next due comes after the slot.
  const back = routineResult({ ...defaults, slot: 1797680000 }, ctx(), [], "");
  expect([back.state.slot, back.state.next_due]).toEqual([1797680000, 1797680000 + 4 * 3600]);
  // A next_due still ahead of the start is no slot met; with none, none is written.
  const ahead = routineResult({ ...defaults, next_due: 1797999999 }, ctx(), [], "");
  expect(["slot" in ahead.state, ahead.state.next_due]).toEqual([false, 1797671500 + 4 * 3600]);
  vi.stubEnv("TZ", "America/Toronto");
  const at = routineResult(defaults, ctx({ entry: { ...every, at: "Mon 07:30", every: null } }), [], "");
  expect(at.state.next_due).toBe(Date.parse("2026-12-21T12:30:00Z") / 1000);
  vi.unstubAllEnvs();
});

const now = "2026-12-19T12:00:00Z";
const run = (...args: string[]) => routine(now, "run", home.dir, "check", ...args);
const query = (script: string) => {
  writeFileSync(join(home.dir, "query"), script);
  config(`[routine.check]\ncommand = ["${tools}/bash", "query"]\nevery = "4h"\n`);
};

posixEffect("run starts in HOME with stdin closed, reads saved hashes and never saves a dry run", () =>
  Effect.gen(function* () {
    query(`read -r line && exit 4
[[ $BERCAIL_ROUTINE_DRY_RUN == 1 && $BERCAIL_ROUTINE_RUN == *Z-* ]] || exit 5
echo '{"key":"a","title":"A"}'`);
    put("check/state.json", '{"sent":{"a":"old"}}\n');
    const ran = yield* run("--dry-run");
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("1 changed");
    expect(existsSync(join(home.state, "check/state.lock"))).toBe(false);
    expect((yield* run("--bad")).stderr).toBe(USAGE);
    put("check/state.json", "[]\n");
    expect((yield* run()).stderr).toContain(
      `error: routine check: cannot read ${home.state}/check/state.json; fix it, or move it aside to start the routine over\n`,
    );
    expect(existsSync(join(home.state, "check/runs.jsonl"))).toBe(false);
  }),
);

posixEffect("run caps stderr independently and keeps 300 whole characters of its last nonblank line", () =>
  Effect.gen(function* () {
    query(`printf '%65536s' ''
printf '%04090d\\nlast!\\nnot collected' 1 >&2
exit 7`);
    expect((yield* run("--dry-run")).stdout).toContain("failed: exit 7: last!;");
    query(`echo '${"🌙".repeat(301)}' >&2\nexit 8`);
    expect((yield* run("--dry-run")).stdout).toContain(`failed: exit 8: ${"🌙".repeat(300)};`);
  }),
);

// Exercise every tick inside the five-minute boot window, as on a fresh CI runner.
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  uptime: () => 240,
}));

const tick = () => routine(now, "tick", home.dir);

posixEffect("a zero boot wait lets a tick schedule a routine four minutes after boot", () =>
  Effect.gen(function* () {
    config('[routine.daily]\ncommand = ["true"]\nat = "12:00"\n');
    expect(yield* tick()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(existsSync(join(home.state, "daily/state.json"))).toBe(true);
  }),
);

posixEffect("the next minute's tick sees routines declared after the loop started", () =>
  Effect.gen(function* () {
    const loop = yield* routine(now, "loop", home.dir, "resume").pipe(Effect.forkChild);
    const sleeping = Effect.gen(function* () {
      for (let i = 0; i < 500; i++) {
        const { timestamp, sleeps } = yield* TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe()));
        if (sleeps[0]?.[0] === timestamp + 60_000) return true;
        yield* TestClock.withLive(Effect.sleep("10 millis"));
      }
      return false;
    });
    expect(yield* sleeping).toBe(true);
    config('[routine.daily]\ncommand = ["true"]\nat = "12:00"\n');
    yield* TestClock.adjust("60 seconds");
    expect(yield* sleeping).toBe(true);
    yield* Fiber.interrupt(loop);
    expect(existsSync(join(home.state, "daily/state.json"))).toBe(true);
  }),
);

posixEffect("tick writes its heartbeat and trims a long log even with no routines", () =>
  Effect.gen(function* () {
    const log = join(home.state, "loop.log");
    const lines = Array.from({ length: 2001 }, (_, i) => `${i}\n`);
    put("loop.log", lines.slice(1).join(""));
    expect((yield* tick()).status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe(lines.slice(1).join(""));
    put("loop.log", lines.join(""));
    expect((yield* tick()).status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe(lines.slice(-1000).join(""));
    expect(JSON.parse(readFileSync(join(home.state, "tick.json"), "utf8")).at).toBeGreaterThan(0);
  }),
);

posixEffect("tick and finish report a malformed outbox without replacing it", () =>
  Effect.gen(function* () {
    const saved = '{"next_due":4102444800,"outbox":true}\n';
    put("check/state.json", saved);
    query(`echo '{"key":"a","title":"A"}'`);
    for (const [command, status] of [
      [tick(), 0],
      [run(), 1],
    ] as const) {
      const result = yield* command;
      expect(result.status).toBe(status);
      expect(result.stderr).toContain("outbox");
      expect(readFileSync(join(home.state, "check/state.json"), "utf8")).toBe(saved);
    }
  }),
);

posixEffect("a skip flushes only the published prefix; a tick delivers the repaired tail", () =>
  Effect.gen(function* () {
    const state = join(home.state, "check/state.json");
    const inbox = join(home.state, "../shep/inbox");
    put("../shep/inbox/routine_check_1.json", "queued");
    put("../shep/delivered/routine_check_2.json", "delivered");
    put(
      "check/state.json",
      JSON.stringify({
        paused: true,
        outbox: ["routine:check:1", "routine:check:2", "routine:check:3", "bad"].map((event_id) => ({ event_id })),
      }),
    );
    query("exit 1");
    const skipped = yield* run();
    expect(skipped.status).toBe(1);
    expect(skipped.stdout).toContain("skipped (paused)");
    expect(skipped.stderr).toContain("it waits in state.json");
    expect(readFileSync(join(inbox, "routine_check_1.json"), "utf8")).toBe("queued");
    expect(existsSync(join(inbox, "routine_check_2.json"))).toBe(false);
    expect(readFileSync(join(inbox, "routine_check_3.json"), "utf8")).toBe('{"event_id":"routine:check:3"}\n');
    const saved = JSON.parse(readFileSync(state, "utf8"));
    expect(saved).toMatchObject({ paused: true, outbox: [{ event_id: "bad" }] });
    put("check/state.json", JSON.stringify({ ...saved, outbox: [{ event_id: "routine:check:4" }] }));
    expect(yield* tick()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(existsSync(join(inbox, "routine_check_4.json"))).toBe(true);
    expect(JSON.parse(readFileSync(state, "utf8")).outbox).toEqual([]);
  }),
);
