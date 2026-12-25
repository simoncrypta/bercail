// bercail routine list [--json] (lib/routine.sh's routine_list and
// routine_list_json, before the port): each routine's schedule, when it is next
// due, its last run and whether it is paused; and, for the Routines panel, the
// same as data with what its last emitted run found and whether the loop runs.
// List, the scheduler and the runner all use nextDue.
import { Buffer } from "node:buffer";
import { Clock, Console, Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { compact, isJsonObject, literalAt, pretty, savedJson } from "./json.ts";
import { Paths, Proc, Which } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import type { RoutineEntry } from "./routines.ts";
import { routineEntries } from "./routines.ts";

export class RoutineListError extends Schema.TaggedError<RoutineListError>()("RoutineListError", {
  message: Schema.String,
}) {}

export const failed = (message: string) => new RoutineListError({ message });

// The emitted runs whose findings are kept (lib/routine.sh's ROUTINE_KEEP_OUTPUTS before the port).
export const KEEP_OUTPUTS = 10;

const UNIT: Readonly<Record<string, number>> = { m: 60, h: 3600, d: 86_400 };
// %u, not %a: Monday is 1 and Sunday 7, whatever the locale.
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const two = (n: number) => String(n).padStart(2, "0");
const hhmm = (s: number) => {
  const t = new Date(s * 1000);
  return `${two(t.getHours())}:${two(t.getMinutes())}`;
};
// $( ... ) drops the line breaks that end a value bash read through jq -r.
export const bare = (text: string) => text.replace(/\n+$/, "");

// _routine_next_at: the epoch second after FROM that next reads HH:MM, local time.
const nextAt = (at: string, from: number) => {
  const t = new Date(from * 1000);
  const midnight = from - t.getHours() * 3600 - t.getMinutes() * 60 - t.getSeconds();
  let n = midnight + Number(at.slice(0, 2)) * 3600 + Number(at.slice(3, 5)) * 60;
  if (n <= from) {
    n += 86_400;
  }
  // A day with a clock change is shorter or longer (by an hour, or by half an
  // hour on Lord Howe Island): take the moment that reads HH:MM.
  for (const shift of [0, -3600, 3600, -1800, 1800]) {
    if (hhmm(n + shift) === at && n + shift > from) {
      return n + shift;
    }
  }
  return n;
};

// _routine_next_due: the epoch second a valid entry is next due after FROM. An
// every routine is due that long after it; an at routine at its next local
// HH:MM, on its day of the week when it names one.
export const nextDue = (entry: Pick<RoutineEntry, "at" | "every">, from: number) => {
  const every = typeof entry.every === "string" ? bare(entry.every) : "";
  if (every !== "") {
    return from + Number(every.slice(0, -1)) * (UNIT[every.slice(-1)] ?? 0);
  }
  let at = typeof entry.at === "string" ? bare(entry.at) : "";
  let day = 0;
  if (at.includes(" ")) {
    day = DAYS.indexOf(at.slice(0, at.indexOf(" "))) + 1;
    at = at.slice(at.indexOf(" ") + 1);
  }
  let n = nextAt(at, from);
  while (day && ((new Date(n * 1000).getDay() + 6) % 7) + 1 !== day) {
    n = nextAt(at, n);
  }
  return n;
};

export const localStamp = (s: number) => {
  const t = new Date(s * 1000);
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${hhmm(s)}`;
};
export const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

// jq's "\(v)" and -r: a string as it is, anything else as JSON.
export const shown = (value: unknown) => (typeof value === "string" ? value : compact(value ?? null));

// printf's %-*s: bash pads to that many bytes.
const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - Buffer.byteLength(text)));

export const schedule = (entry: RoutineEntry) =>
  bare(entry.at !== null && entry.at !== false ? `at ${shown(entry.at)}` : `every ${shown(entry.every)}`);

// The lines of FILE that hold a JSON value each, or an error naming it.
export const values = (file: string, text: string) =>
  Effect.forEach(
    text.split("\n").filter((line) => line.trim() !== ""),
    (line) =>
      Effect.flatMap(savedJson(line), (value) =>
        value === undefined ? Effect.fail(failed(`cannot read ${file}`)) : Effect.succeed(value),
      ),
  );

// TEXT on stdout as it is: a short write must not leave a reader a partial list.
export const out = (text: string) =>
  Stdio.Stdio.use((stdio) => Stream.make(text).pipe(Stream.run(stdio.stdout({ endOnDone: false }))));

// A missing or null state has the defaults. An unreadable state has none.
const routineStates = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Paths;
  const dir = `${paths.bstackState ?? paths.state}/routines`;
  const rawState = (name: string): Effect.Effect<Schema.JsonObject | undefined> =>
    Effect.gen(function* () {
      const file = `${dir}/${name}/state.json`;
      const read = (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))
        ? yield* fs.readFileString(file).pipe(
            Effect.flatMap(savedJson),
            Effect.orElseSucceed(() => undefined),
          )
        : null;
      return read === null ? {} : isJsonObject(read) ? read : undefined;
    });
  return { fs, dir, rawState };
});

const isPaused = (value: unknown) => value !== undefined && value !== null && value !== false;

// Shep's board only needs state.json, not the schedule, runs or kept findings.
export const routineBoard = Effect.gen(function* () {
  const user = yield* UserConfig;
  const { rawState } = yield* routineStates;
  const parts: Array<string> = [];
  for (const entry of routineEntries(Option.getOrElse(user.records, () => []))) {
    if (entry.errors.length > 0) {
      continue;
    }
    const name = bare(entry.name);
    const read = yield* rawState(name);
    // Keep the count as written for display, but never evaluate shell arithmetic.
    const n = read === undefined ? "" : (literalAt(read, "failures") ?? bare(shown(read.failures ?? 0)));
    if (!/^[ \t]*[+-]?[0-9]+[ \t]*$/.test(n)) {
      parts.push(`${name}'s state cannot be read (bercail routine show ${name})`);
      continue;
    }
    const count = Number(n);
    if (isPaused(read?.paused)) {
      parts.push(
        count > 0
          ? `${name} is paused after ${n} failures in a row (bercail routine resume ${name} once it is fixed)`
          : `${name} is paused (bercail routine resume ${name})`,
      );
    } else if (count > 0) {
      parts.push(`${name} failed ${n} time${count === 1 ? "" : "s"} in a row (bercail routine show ${name})`);
    }
  }
  if (parts.length > 0) {
    yield* out(`Routines: ${parts.join("; ")}\n`);
  }
});

// The routines folder and what list and show read of it.
export const routineFiles = () =>
  Effect.gen(function* () {
    const { fs, dir, rawState } = yield* routineStates;
    const proc = yield* Proc;
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const flock = Option.getOrUndefined(yield* (yield* Which).find("flock"));

    const text = (file: string) =>
      fs.stat(file).pipe(
        Effect.flatMap((info) => (info.type === "File" ? fs.readFile(file) : Effect.undefined)),
        Effect.map((bytes) => (bytes === undefined ? undefined : new TextDecoder().decode(bytes))),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.undefined,
        ),
        Effect.mapError(() => failed(`cannot read ${file}`)),
      );
    // A failed probe counts as held. Bash's status callers also show flock's diagnostic.
    const held = (lock: string, reportErrors = false) =>
      Effect.gen(function* () {
        if (flock === undefined || !(yield* fs.exists(lock).pipe(Effect.orElseSucceed(() => false)))) {
          return false;
        }
        return yield* proc.run(flock, ["-n", lock, "true"], { stderrFd: reportErrors ? 2 : undefined }).pipe(
          Effect.map((ran) => ran.exitCode !== 0),
          Effect.tapError(() =>
            reportErrors
              ? Console.error(`cannot run ${flock} to check ${lock}; check the flock installation`)
              : Effect.void,
          ),
          Effect.orElseSucceed(() => true),
        );
      });

    // routine_state: state.json with what a routine that never ran has, or none
    // when it cannot be read. One from before outputs gets the files there, by id.
    const state = (name: string) =>
      Effect.gen(function* () {
        const read = yield* rawState(name);
        if (read === undefined) {
          return undefined;
        }
        const ids =
          "outputs" in read
            ? []
            : yield* fs.readDirectory(`${dir}/${name}/outputs`).pipe(
                Effect.flatMap((names) =>
                  Effect.filter(names.filter((f) => f.endsWith(".jsonl") && !f.startsWith(".")).sort(), (f) =>
                    fs.stat(`${dir}/${name}/outputs/${f}`).pipe(
                      Effect.map((info) => info.type === "File"),
                      Effect.orElseSucceed(() => false),
                    ),
                  ),
                ),
                Effect.map((files) => files.map((f) => f.slice(0, -".jsonl".length))),
                Effect.orElseSucceed(() => []),
              );
        const merged: Schema.JsonObject = Object.assign(
          { next_due: null, failures: 0, paused: false, sent: {}, outbox: [], outputs: ids },
          read,
        );
        // A next_due that is no whole number has no time to show.
        const next = merged.next_due;
        const due =
          next === null || next === false
            ? undefined
            : typeof next === "number" && Number.isSafeInteger(next)
              ? next
              : typeof next === "string" && /^-?[0-9]+$/.test(next)
                ? Number(next)
                : null;
        return due === null ? undefined : { merged, due };
      });

    // _routine_shown_next: one that never ran is due now, or at its next slot.
    const shownNext = (entry: RoutineEntry, due: number | undefined) =>
      due ?? (entry.every !== null ? now : nextDue(entry, now));

    // _routine_last: the last line of runs.jsonl, as tail -n 1 gives it.
    const lastRun = (name: string) =>
      Effect.gen(function* () {
        const file = `${dir}/${name}/runs.jsonl`;
        const all = (yield* text(file)) ?? "";
        const line = all.replace(/\n$/, "").split("\n").at(-1) ?? "";
        if (line === "") {
          return { file, value: undefined };
        }
        const value = yield* savedJson(line);
        return value === undefined ? yield* failed(`cannot read the last line of ${file}`) : { file, value };
      });

    const unreadable = (name: string) =>
      `cannot read ${dir}/${name}/state.json; fix it, or move it aside to start the routine over`;
    return { dir, now, flock, text, held, state, shownNext, lastRun, unreadable };
  });

// Bash printf '%(%Y-%m-%d %H:%M)T' on what jq printed for tick.json's at.
// A leading quote is the next character's code, else it is strtoimax's number,
// base 0; -1 and -2 are now. None where printf fails, on no number or one past
// 64 bits. A time Date cannot hold prints the Unix epoch, as Bash does where
// localtime fails; Bash goes further, to year 2^31.
const tickStamp = (at: string, now: number) => {
  const number = /^[ \t\n\v\f\r]*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(at);
  if (number === null && !/^['"]/.test(at)) {
    return undefined;
  }
  const [, sign = "", digits = ""] = number ?? [];
  const size = number === null ? BigInt(at.codePointAt(1) ?? 0) : BigInt(digits.replace(/^0(?=[0-7])/, "0o"));
  const secs = sign === "-" ? -size : size;
  if (BigInt.asIntN(64, secs) !== secs) {
    return undefined;
  }
  const time = secs === -1n || secs === -2n ? now : Number(secs);
  return localStamp(Number.isNaN(new Date(time * 1000).getTime()) ? 0 : time);
};

// The loop's line, for doctor and shep status, which also shows flock's error. Without jq there is no last tick.
export const routineLoopStatus = Effect.fn(function* (caller: "shep" | "doctor") {
  const { dir, flock, held, now } = yield* routineFiles();
  const jq = yield* (yield* Which).find("jq");
  let last = "never ticked";
  if (Option.isSome(jq)) {
    const at = yield* (yield* Proc)
      .run(jq.value, ["-r", ".at // empty", `${dir}/tick.json`], {
        stdoutEncoding: "latin1",
        keepOutputOnSignal: true,
        killGroup: true,
      })
      .pipe(
        Effect.map(({ stdout }) => bare(Buffer.from(stdout, "latin1").toString().replaceAll("\0", ""))),
        Effect.orElseSucceed(() => ""),
      );
    const ticked = tickStamp(at, now);
    if (ticked !== undefined) {
      last = `last tick ${ticked}`;
    }
  }
  const running = yield* held(`${dir}/.loop.lock`, caller === "shep");
  const line = running
    ? `routine loop: running, ${last}`
    : `routine loop: not running (${last}); the desk mod starts it while Herdr is open, or run bercail routine start`;
  return { dir, flock, running, line };
});

export const routineList = (json: boolean) =>
  Effect.gen(function* () {
    const user = yield* UserConfig;
    const { dir, now, text, held, state, shownNext, lastRun, unreadable } = yield* routineFiles();
    const entries = routineEntries(Option.getOrElse(user.records, () => []));

    if (!json) {
      if (entries.length === 0) {
        return yield* out(`No routines. Declare one as [routine.<name>] in ${user.file} (docs/routines.md).\n`);
      }
      // jq's length of a name: its code points.
      const width = Math.max(...entries.map((entry) => Array.from(entry.name).length));
      for (const entry of entries) {
        const name = bare(entry.name);
        if (entry.errors.length > 0) {
          yield* out(`${pad(name, width)}  invalid: ${bare(entry.errors.join("; "))}\n`);
          continue;
        }
        const read = yield* state(name);
        if (read === undefined) {
          return yield* failed(`routine ${name}: ${unreadable(name)}`);
        }
        const { file, value } = yield* lastRun(name);
        if (value !== undefined && !isJsonObject(value)) {
          return yield* failed(`cannot read the last line of ${file}`);
        }
        const last =
          value === undefined
            ? "never run"
            : bare(value.outcome === "skipped" ? `skipped (${shown(value.reason)})` : shown(value.outcome));
        const paused = isPaused(read.merged.paused) ? "paused" : "active";
        yield* out(
          `${pad(name, width)}  ${pad(schedule(entry), 12)}  next ${localStamp(shownNext(entry, read.due))}  ${pad(last, 17)}  ${paused}\n`,
        );
      }
      return;
    }

    const routines = yield* Effect.forEach(entries, (entry) =>
      Effect.gen(function* () {
        const name = bare(entry.name);
        const row = {
          ...entry,
          schedule: null as string | null,
          state_error: null as string | null,
          paused: null as unknown,
          failures: null as unknown,
          running: null as boolean | null,
          next_due: null as string | null,
          last: null as unknown,
          found: null as unknown,
        };
        if (entry.errors.length > 0) {
          return row;
        }
        row.schedule = schedule(entry);
        const read = yield* state(name);
        if (read === undefined) {
          return { ...row, state_error: unreadable(name) };
        }
        const { value } = yield* lastRun(name);
        // The last emitted run whose findings are kept, and its line while runs.jsonl has it.
        const outputs = read.merged.outputs;
        if (outputs !== null && !Array.isArray(outputs)) {
          return yield* failed(`cannot read ${dir}/${name}/state.json: outputs is no list`);
        }
        const newest: unknown = Array.isArray(outputs) ? outputs.at(-1) : undefined;
        const id = newest === undefined || newest === null || newest === false ? "" : bare(shown(newest));
        const kept = `${dir}/${name}/outputs/${id}.jsonl`;
        const findingsText = yield* text(kept);
        let found: unknown = null;
        if (findingsText !== undefined) {
          const findings = yield* values(kept, findingsText);
          const runs = `${dir}/${name}/runs.jsonl`;
          const lines = yield* values(runs, (yield* text(runs)) ?? "");
          let emitted: Schema.JsonObject | undefined;
          for (const line of lines) {
            if (line !== null && !isJsonObject(line)) {
              return yield* failed(`cannot read ${runs}`);
            }
            if (line !== null && line.id === id) {
              emitted = line;
            }
          }
          const counts =
            emitted?.counts !== undefined && emitted.counts !== null && emitted.counts !== false
              ? emitted.counts
              : {
                  found: findings.length,
                  new: findings.filter((f) => isJsonObject(f) && f.status === "new").length,
                  changed: findings.filter((f) => isJsonObject(f) && f.status === "changed").length,
                };
          found = findings.length === 0 ? null : { run: id, end: emitted?.end ?? null, findings, counts };
        }
        return {
          ...row,
          paused: read.merged.paused,
          failures: read.merged.failures,
          running: yield* held(`${dir}/${name}/lock`),
          next_due: iso(shownNext(entry, read.due)),
          last: value ?? null,
          found,
        };
      }),
    );
    const tick = yield* text(`${dir}/tick.json`).pipe(
      Effect.flatMap((t) => (t === undefined ? Effect.undefined : savedJson(t))),
      Effect.orElseSucceed(() => undefined),
    );
    const at = isJsonObject(tick) ? tick.at : undefined;
    const lastTick =
      typeof at === "number" && Number.isSafeInteger(at)
        ? iso(at)
        : typeof at === "string" && /^-?[0-9]+$/.test(at)
          ? iso(Number(at))
          : null;
    const doc = {
      at: iso(now),
      loop: { running: yield* held(`${dir}/.loop.lock`), last_tick: lastTick },
      routines,
    };
    yield* out(`${pretty(doc)}\n`);
  });
