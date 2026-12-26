// A routine run's result (lib/routine.sh's _routine_finish decision, before
// the port): from state.json as it is under the state lock, the run's
// context, what it found and its error, the outcome, the state to write, the
// run's line, what it found with each status, and the event. routineFinish.ts
// writes these under state.lock.
// The highest slot met and next_due keep tests/statechart/routine-run's
// OneRunPerSlot and NextAfterLast.
import { Schema } from "effect";
import { compact, isJsonObject } from "./json.ts";
import { KEEP_OUTPUTS, nextDue } from "./routineList.ts";
import type { RoutineEntry } from "./routines.ts";

type Json = Schema.Json;
type Row = { [key: string]: Json };

export interface RunContext {
  name: string;
  id: string;
  due: string;
  start: string;
  end: string;
  start_s: number;
  entry: Pick<RoutineEntry, "at" | "every" | "run">;
  load: string;
  slot: number | null;
  slot_stamp: string | null;
}

const isList = Schema.is(Schema.Array(Schema.Json));
const list = (value: Json | undefined) => (isList(value) ? value : []);
const truthy = (value: Json | undefined) => value !== null && value !== undefined && value !== false;
// jq's .x // 0 on a number field.
const orZero = (value: Json | undefined) => (typeof value === "number" ? value : 0);
// The findings command gives each finding a string key.
const keyOf = (finding: Schema.JsonObject) => (typeof finding.key === "string" ? finding.key : compact(finding.key));

export interface RoutineResult {
  state: Row;
  run: Row;
  paused_now?: boolean;
  findings?: Array<Schema.JsonObject> | null;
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
  const next = nextDue(c.entry, Math.max(top, c.start_s));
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
    // Reopen the same offer when room returns, even in the same hour.
    if (c.entry.run === "night" && isJsonObject(s.sent) && isJsonObject(s.sent.night)) {
      s.sent = { night: { ids: [] } };
    }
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
    const nextSent = new Map<string, Json>();
    const found = findings.map(({ offer, hash, ...f }): Row => {
      const key = keyOf(f);
      if (isJsonObject(offer)) {
        // Night has one offer. Compare across midnight and remember departures
        // even on quiet runs, so an issue returning to the list counts again.
        const prior = sent.night ?? sent[key];
        const ids = list(offer.ids);
        const seen = isJsonObject(prior) && prior.repo === f.repo ? list(prior.ids) : [];
        nextSent.set("night", { repo: f.repo, ids });
        const same = offer.working && ids.every((id) => seen.includes(id));
        return { ...f, status: prior === undefined ? "new" : same ? "same" : "changed" };
      }
      const h = sent[key];
      nextSent.set(key, hash ?? null);
      return { ...f, status: h === undefined || h === null ? "new" : h === hash ? "same" : "changed" };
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
        sent: Object.fromEntries(nextSent),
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
      findings: found,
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
