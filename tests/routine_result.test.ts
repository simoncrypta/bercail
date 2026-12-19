// A routine run's result (src/routineResult.ts): the outcome, the state to
// write, the run's line, the findings' statuses and the event, which
// lib/routine.sh's routine_run then writes under its locks. The expected texts
// are what _routine_finish's jq program printed before the port.
// tests/routine.bats runs whole runs through bin/bercail.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import type { Schema } from "effect";
import { compact, savedJson } from "../src/json.ts";
import { routineResult } from "../src/routineResult.ts";
import { USAGE, config, home, posixEffect, put, routine } from "./routine_fixture.ts";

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

posixEffect("routine result reads state.json under the caller's lock and refuses what routine_run did not write", () =>
  Effect.gen(function* () {
    config('[routine.check]\ncommand = ["q"]\nevery = "4h"\n');
    const findings = join(home.dir, "findings.json");
    writeFileSync(findings, `${JSON.stringify([finding("a", "h1")])}\n`);
    put("check/state.json", '{"next_due":1797670000,"sent":{"a":"h1"}}\n');
    const ran = yield* routine("2026-12-19T12:00:00Z", "result", JSON.stringify(ctx()), findings, "");
    expect(ran.status).toBe(0);
    expect(JSON.parse(ran.stdout).run.reason).toBe("quiet");
    expect(yield* routine("2026-12-19T12:00:00Z", "result", "{}", "", "")).toEqual({
      status: 1,
      stdout: "",
      stderr: "error: routine result: the run's context is not what routine_run writes\n",
    });
    writeFileSync(findings, "[{");
    expect((yield* routine("2026-12-19T12:00:00Z", "result", JSON.stringify(ctx()), findings, "")).stderr).toBe(
      `error: cannot read ${findings}\n`,
    );
    put("check/state.json", "[]\n");
    expect((yield* routine("2026-12-19T12:00:00Z", "result", JSON.stringify(ctx()), "", "x")).stderr).toBe(
      `error: routine check: cannot read ${home.state}/check/state.json; fix it, or move it aside to start the routine over\n`,
    );
    expect((yield* routine("2026-12-19T12:00:00Z", "result", "{}", "")).stderr).toBe(USAGE);
  }),
);
