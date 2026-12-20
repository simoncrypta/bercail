// The state-lock half of a routine run (lib/routine.sh's _routine_finish
// writes, _routine_skip, _routine_flush and the run's last lines, before the
// port). state.lock is the only way to write a routine's state.json and
// runs.jsonl, as tests/statechart/routine-run/RoutineRun.tla has it: a run's
// end writes what an emitted run found, its line, then state.json with its
// event in the outbox, in that one rename; then every run that ended, a
// skipped one too, flushes the outbox into Shep's inbox and only then takes
// the events out. lib/routine.sh still holds the run and slot locks and runs
// the query.
import { Console, Effect, FileSystem, Schema } from "effect";
import { compact, isJsonObject, savedJson } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Paths } from "./platform/capabilities.ts";
import { withStateLock } from "./routineWrite.ts";
import { NAME } from "./routines.ts";
import { failed, out, routineFiles } from "./routineList.ts";
import { RunContext, routineResult } from "./routineResult.ts";
import { findingLines, said } from "./routineShow.ts";

// lib/routine.sh's ROUTINE_KEEP_RUNS: the lines runs.jsonl keeps.
const KEEP_RUNS = 100;

const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
const errorLine = (message: string) => Console.error(`error: ${message}`);
// A failure that says nothing itself: the run's last line says it.
const quiet = () => failed("");

const isRows = Schema.is(Schema.Array(Schema.JsonObject));

// Why an event waits after a flush, and whether that is a failure.
interface Waiting {
  readonly why: string;
  readonly failed: boolean;
}

const routineState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Paths;
  const files = yield* routineFiles();
  const shep = `${paths.bstackState ?? paths.state}/shep`;
  const dirOf = (name: string) => `${files.dir}/${name}`;

  const locked = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) => withStateLock(dirOf(name), name, effect);

  // _routine_put_state: state.json whole, a temp file then a rename.
  const putState = (name: string, state: Schema.JsonObject) =>
    writeWhole(dirOf(name), "state.json.", `${dirOf(name)}/state.json`, `${compact(state)}\n`);

  // _routine_put_run: the run's line, then the last 100 kept. The trim is best
  // effort: one that fails leaves more, and the next run trims them.
  const putRun = (name: string, run: Schema.JsonObject) =>
    Effect.gen(function* () {
      const file = `${dirOf(name)}/runs.jsonl`;
      yield* fs.writeFileString(file, `${compact(run)}\n`, { flag: "a" });
      const lines = (yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""))).split("\n").slice(0, -1);
      if (lines.length > KEEP_RUNS) {
        yield* writeWhole(dirOf(name), "runs.jsonl.", file, `${lines.slice(-KEEP_RUNS).join("\n")}\n`).pipe(
          Effect.ignore,
        );
      }
    });

  // _routine_trim_outputs: the outputs the state no longer lists, gone, only
  // from a list it could read; best effort.
  const trimOutputs = (name: string, outputs: unknown) =>
    Effect.gen(function* () {
      if (!Array.isArray(outputs)) {
        return;
      }
      const keep = new Set(outputs.map((id) => `${typeof id === "string" ? id : compact(id)}.jsonl`));
      const dir = `${dirOf(name)}/outputs`;
      for (const file of yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []))) {
        if (file.endsWith(".jsonl") && !file.startsWith(".") && !keep.has(file)) {
          yield* fs.remove(`${dir}/${file}`).pipe(Effect.ignore);
        }
      }
    });

  // _routine_flush, under the state lock: each event in the outbox into Shep's
  // inbox, whole, as <event id>.json, unless that id is queued or delivered
  // already; then out of the outbox. Before Shep's first start there is no
  // inbox, and they wait.
  const flush = (name: string) =>
    Effect.gen(function* () {
      const read = yield* files.state(name);
      if (read === undefined) {
        return { why: "was not sent: its state.json cannot be read", failed: true } satisfies Waiting;
      }
      const outbox = read.merged.outbox;
      if (!Array.isArray(outbox)) {
        return { why: "was not sent: outbox in state.json is not an array", failed: true } satisfies Waiting;
      }
      if (outbox.length === 0) {
        return undefined;
      }
      const inbox = `${shep}/inbox`;
      const isDir = yield* fs.stat(inbox).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      if (!isDir) {
        return {
          why: `no Shep inbox in ${shep} yet; start Shep once (bercail shep) and the next run sends it`,
          failed: false,
        } satisfies Waiting;
      }
      let n = 0;
      for (const event of outbox) {
        const id = isJsonObject(event) && typeof event.event_id === "string" ? event.event_id : "";
        if (!/^routine:[A-Za-z0-9_-]+:[0-9TZ-]+$/.test(id)) {
          break;
        }
        const base = `${id.replaceAll(":", "_")}.json`;
        const there = (path: string) => fs.exists(path).pipe(Effect.orElseSucceed(() => false));
        if (!(yield* there(`${inbox}/${base}`)) && !(yield* there(`${inbox}/../delivered/${base}`))) {
          const wrote = yield* writeWhole(inbox, ".event.", `${inbox}/${base}`, `${compact(event)}\n`).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (!wrote) {
            break;
          }
        }
        n++;
      }
      if (n > 0) {
        const state = Object.fromEntries(Object.entries(read.merged));
        state.outbox = outbox.slice(n);
        const taken = yield* putState(name, state).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!taken) {
          return {
            why: "is in Shep's inbox, but could not be taken out of state.json; the next run finds it there and does not send it again",
            failed: true,
          } satisfies Waiting;
        }
      }
      return n < outbox.length
        ? ({
            why: `could not be written to Shep's inbox ${inbox}; it waits in state.json, and the next run sends it`,
            failed: true,
          } satisfies Waiting)
        : undefined;
    });

  return { dirOf, files, locked, putState, putRun, trimOutputs, flush };
});

// _routine_tell_waiting: why an event waits, if one does. False when its write failed.
const tell = (name: string, waiting: Waiting | undefined) =>
  waiting === undefined
    ? Effect.succeed(true)
    : waiting.failed
      ? Effect.as(errorLine(`routine ${name}: its event ${waiting.why}`), false)
      : Effect.as(out(`${name}: its event waits: ${waiting.why}\n`), true);

// A run's end (routine finish CTX FINDINGS ERROR DRY): its result decided and,
// unless dry, written under state.lock, its outbox flushed, then what it did,
// in words. False when the run failed, or its run or event was not written.
export const routineFinish = (ctxText: string, findingsFile: string, error: string, dry: boolean) =>
  Effect.gen(function* () {
    const ctx = yield* savedJson(ctxText);
    if (!Schema.is(RunContext)(ctx) || !NAME.test(ctx.name) || !/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(ctx.id)) {
      return yield* failed("routine finish: the run's context is not what routine_run writes");
    }
    const name = ctx.name;
    const fs = yield* FileSystem.FileSystem;
    const st = yield* routineState;
    const decide = Effect.gen(function* () {
      const read = yield* st.files.state(name);
      if (read === undefined) {
        return yield* failed(`routine ${name}: ${st.files.unreadable(name)}`);
      }
      if (!Array.isArray(read.merged.outbox)) {
        return yield* failed(`routine ${name}: outbox in state.json is not an array`);
      }
      let found: ReadonlyArray<Schema.JsonObject> | null = null;
      if (findingsFile !== "") {
        const rows = yield* fs.readFileString(findingsFile).pipe(
          Effect.flatMap(savedJson),
          Effect.mapError(() => failed(`cannot read ${findingsFile}`)),
        );
        if (!isRows(rows)) {
          return yield* failed(`cannot read ${findingsFile}`);
        }
        found = rows;
      }
      return routineResult(read.merged, ctx, found, error);
    });
    let waiting: Waiting | undefined;
    const written = dry
      ? decide
      : st.locked(
          name,
          Effect.gen(function* () {
            const result = yield* decide;
            const dir = st.dirOf(name);
            if (result.run.outcome === "emitted") {
              const rows = result.findings ?? [];
              yield* fs.makeDirectory(`${dir}/outputs`, { recursive: true }).pipe(Effect.mapError(quiet));
              yield* fs
                .writeFileString(`${dir}/outputs/${ctx.id}.jsonl`, rows.map((row) => `${compact(row)}\n`).join(""))
                .pipe(Effect.mapError(quiet));
            }
            yield* st.putRun(name, result.run).pipe(Effect.mapError(quiet));
            yield* st.putState(name, result.state).pipe(Effect.mapError(quiet));
            yield* st.trimOutputs(name, result.state.outputs);
            waiting = yield* st.flush(name);
            return result;
          }),
        );
    const result = yield* written.pipe(
      Effect.catchTag("RoutineListError", (e) => (e.message === "" ? Effect.void : errorLine(e.message))),
    );
    if (result === undefined) {
      yield* errorLine(
        `routine ${name}: could not write its run in ${st.dirOf(name)}, so it may count the same findings again`,
      );
      return false;
    }
    const runs = `${st.dirOf(name)}/runs.jsonl`;
    yield* out(`${name}: ${yield* said(runs, result.run)}; ${dry ? "dry run, nothing written" : `run ${ctx.id}`}\n`);
    // A dry run keeps no findings for show --run, so it prints them.
    if (dry) {
      for (const finding of result.findings ?? []) {
        yield* out(yield* findingLines(runs, finding));
      }
    }
    if (result.paused_now === true && !dry) {
      yield* out(`${name}: failed 3 times in a row and is paused; bercail routine resume ${name}\n`);
    }
    return (yield* tell(name, waiting)) && error === "";
  });

// A run that went no further than its locks (routine skip NAME DRY ID START
// REASON DUE MESSAGE): its line, unless dry, and the outbox flushed, then
// MESSAGE. DUE is the slot it was for, or its start.
export const routineSkip = (
  name: string,
  dry: boolean,
  id: string,
  start: number,
  reason: string,
  due: number,
  message: string,
) =>
  Effect.gen(function* () {
    const st = yield* routineState;
    let waiting: Waiting | undefined;
    if (!dry) {
      const line = {
        id,
        due: iso(due),
        start: iso(start),
        end: iso(start),
        outcome: "skipped",
        reason,
        counts: null,
        event: null,
        error: null,
      };
      const wrote = yield* st
        .locked(
          name,
          Effect.gen(function* () {
            yield* st.putRun(name, line).pipe(Effect.mapError(() => failed("")));
            waiting = yield* st.flush(name);
          }),
        )
        .pipe(
          Effect.as(true),
          Effect.catchTag("RoutineListError", (e) =>
            (e.message === "" ? Effect.void : errorLine(e.message)).pipe(Effect.as(false)),
          ),
        );
      if (!wrote) {
        yield* errorLine(`routine ${name}: could not write its run in ${st.dirOf(name)}`);
        return false;
      }
    }
    yield* out(`${message}\n`);
    return yield* tell(name, waiting);
  });

// The scheduler's flush (routine flush NAME): an outbox a run left, sent.
export const routineFlush = (name: string) =>
  Effect.gen(function* () {
    const st = yield* routineState;
    const waiting = yield* st.locked(name, st.flush(name));
    if (waiting?.failed === true) {
      yield* errorLine(`routine ${name}: its event ${waiting.why}`);
      return false;
    }
    return true;
  });
