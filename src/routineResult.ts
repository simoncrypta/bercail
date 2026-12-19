// A routine run's result (lib/routine.sh's _routine_finish decision, before
// the port): from state.json as it is under the state lock, the run's
// context, what it found and its error, the outcome, the state to write, the
// run's line, what it found with each status, and the event. lib/routine.sh
// still holds every lock, runs the query, and writes these in its order.
// The highest slot met and next_due keep tests/statechart/routine-run's
// OneRunPerSlot and NextAfterLast.
import { Effect, FileSystem, Schema } from "effect";
import { compact, isJsonObject, savedJson } from "./json.ts";
import { KEEP_OUTPUTS, failed, nextDue, out, routineFiles } from "./routineList.ts";

type Json = Schema.Json;
type Row = { [key: string]: Json };

// What routine_run hands over for the run, as its ctx JSON spells it.
export const RunContext = Schema.Struct({
  name: Schema.String,
  id: Schema.String,
  due: Schema.String,
  start: Schema.String,
  end: Schema.String,
  start_s: Schema.Number,
  entry: Schema.Json,
  load: Schema.String,
  slot: Schema.NullOr(Schema.Number),
  slot_stamp: Schema.NullOr(Schema.String),
});
type RunContext = typeof RunContext.Type;

const isList = Schema.is(Schema.Array(Schema.Json));
const list = (value: Json | undefined) => (isList(value) ? value : []);
const truthy = (value: Json | undefined) => value !== null && value !== undefined && value !== false;
// jq's .x // 0 on a number field.
const orZero = (value: Json | undefined) => (typeof value === "number" ? value : 0);
// The findings command gives each finding a string key.
const keyOf = (finding: Schema.JsonObject) => (typeof finding.key === "string" ? finding.key : compact(finding.key));
const text = (entry: Json, key: string) => {
  const value = isJsonObject(entry) ? entry[key] : undefined;
  return typeof value === "string" ? value : null;
};

export interface RoutineResult {
  state: Row;
  run: Row;
  paused_now?: boolean;
  findings?: Json;
  event?: Json;
}

// _routine_finish's jq program. FINDINGS is null for a failed or
// load-skipped run; ERROR is the failure's words.
export const routineResult = (
  state: Schema.JsonObject,
  c: RunContext,
  findings: ReadonlyArray<Schema.JsonObject> | null,
  error: string,
): RoutineResult => {
  const due = state.next_due;
  const top = Math.max(orZero(state.slot), c.slot ?? 0, typeof due === "number" && due <= c.start_s ? due : 0);
  const next = nextDue({ at: text(c.entry, "at"), every: text(c.entry, "every") }, Math.max(top, c.start_s));
  const run: Row = { id: c.id, due: c.due, start: c.start, end: c.end };
  const eid = `routine:${c.name}:${c.slot_stamp ?? c.id}`;
  // Its fields only: no finding text or error, which the query wrote.
  const event = (outcome: string, counts: Json): Row => ({
    source: "bercail",
    schema: "bercail.routine/v1",
    kind: "routine",
    sink: "shep",
    at: c.end,
    event_id: eid,
    routine: c.name,
    run: c.id,
    outcome,
    counts,
    show: `bercail routine show ${c.name} --run ${c.id}`,
  });
  // A new object, so a number it sets is not written as the old file spelled it.
  const s: Row = Object.fromEntries(Object.entries(state));
  let result: RoutineResult;
  if (c.load !== "") {
    result = {
      state: Object.assign(s, { next_due: next }),
      run: Object.assign(run, {
        outcome: "skipped",
        reason: "load",
        detail: c.load,
        counts: null,
        event: null,
        error: null,
      }),
    };
  } else if (findings === null) {
    const n = orZero(s.failures) + 1;
    const now = !truthy(s.paused) && n >= 3;
    result = {
      state: Object.assign(s, { failures: n, paused: truthy(s.paused) || n >= 3, next_due: next }),
      run: Object.assign(run, { outcome: "failed", reason: null, counts: null, event: now ? eid : null, error }),
      paused_now: now,
      findings: null,
      event: now ? event("paused", null) : null,
    };
  } else {
    const sent = isJsonObject(s.sent) ? s.sent : {};
    const found = findings.map((f): Row => {
      const h = sent[keyOf(f)];
      return Object.assign({}, f, {
        status: h === undefined || h === null ? "new" : h === f.hash ? "same" : "changed",
      });
    });
    const counts = {
      found: found.length,
      new: found.filter((f) => f.status === "new").length,
      changed: found.filter((f) => f.status === "changed").length,
    };
    const outcome = counts.new + counts.changed > 0 ? "emitted" : "skipped";
    result = {
      state: Object.assign(s, {
        failures: 0,
        next_due: next,
        sent: Object.fromEntries(findings.map((f) => [keyOf(f), f.hash ?? null])),
        kept: c.id,
      }),
      run: Object.assign(run, {
        outcome,
        reason: outcome === "skipped" ? "quiet" : null,
        counts,
        event: outcome === "emitted" ? eid : null,
        error: null,
      }),
      paused_now: false,
      findings: found.map((f) => Object.fromEntries(Object.entries(f).filter(([key]) => key !== "hash"))),
      event: outcome === "emitted" ? event(outcome, counts) : null,
    };
  }
  if (truthy(result.event) && result.event !== undefined) {
    result.state.outbox = [...list(result.state.outbox), result.event];
  }
  if (result.run.outcome === "emitted") {
    result.state.outputs = [...list(result.state.outputs), c.id].slice(-KEEP_OUTPUTS);
  }
  if (top > 0) {
    result.state.slot = top;
  }
  return result;
};

// routine result CTX FINDINGS ERROR: _routine_result for routine_run, read
// under its state lock. FINDINGS is the file the findings command wrote, or
// empty for a run with none.
export const routineResultCommand = (ctxText: string, findingsFile: string, error: string) =>
  Effect.gen(function* () {
    const ctx = yield* savedJson(ctxText);
    if (!Schema.is(RunContext)(ctx)) {
      return yield* failed("routine result: the run's context is not what routine_run writes");
    }
    const files = yield* routineFiles();
    const read = yield* files.state(ctx.name);
    if (read === undefined) {
      return yield* failed(`routine ${ctx.name}: ${files.unreadable(ctx.name)}`);
    }
    let findings: ReadonlyArray<Schema.JsonObject> | null = null;
    if (findingsFile !== "") {
      const rows = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(findingsFile)).pipe(
        Effect.flatMap(savedJson),
        Effect.mapError(() => failed(`cannot read ${findingsFile}`)),
      );
      if (!Schema.is(Schema.Array(Schema.Record(Schema.String, Schema.Json)))(rows)) {
        return yield* failed(`cannot read ${findingsFile}`);
      }
      findings = rows;
    }
    yield* out(`${compact(routineResult(read.merged, ctx, findings, error))}\n`);
  });
