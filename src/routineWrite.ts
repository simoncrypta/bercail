// bercail routine pause, resume and ask (lib/routine.sh's routine_pause and
// routine_ask, before the port): a routine's paused flag in its state.json,
// under the state.lock shared with the runner and scheduler; and the
// person's request about a routine, as one event in Shep's inbox.
import { Clock, Effect, FileSystem, Option, Stdio, Stream } from "effect";
import { compact } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Paths, Which } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import { holdFlock } from "./platform/flock.ts";
import { failed, out, routineFiles } from "./routineList.ts";
import { routineEntries, routineLabel } from "./routines.ts";
import { settingsRows } from "./shep/settingsRows.ts";

// routine_entry NAME: its entry, valid or not, or the error that says how to declare it.
export const entryOf = (name: string) =>
  Effect.gen(function* () {
    const user = yield* UserConfig;
    const entry = routineEntries(Option.getOrElse(user.records, () => [])).find((e) => e.name === name);
    return entry === undefined
      ? yield* failed(
          `no routine ${name} in ${user.file}; declare [routine.${name}] with command or run, and at or every (docs/routines.md)`,
        )
      : { entry, file: user.file };
  });

// A pause and the end of a run must both read the latest state under this lock.
export const withStateLock = <A, E, R>(dir: string, name: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const lock = `${dir}/state.lock`;
    const flock = Option.getOrUndefined(yield* (yield* Which).find("flock"));
    if (flock === undefined) {
      return yield* failed(
        `routine ${name}: no flock to lock ${lock}; install it (util-linux on Linux, brew install flock on macOS)`,
      );
    }
    yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.mapError(() => failed(`cannot write to ${dir}`)));
    yield* holdFlock(flock, lock, "-x", 10).pipe(
      Effect.catchTags({
        FlockOpen: () => failed(`cannot write to ${lock}`),
        FlockFailed: () => failed(`routine ${name}: its state stayed locked for 10s; see who holds ${lock}`),
      }),
    );
    return yield* effect;
  }).pipe(Effect.scoped);

// A resume clears the failures in a row.
export const routinePause = (name: string, paused: boolean) =>
  Effect.gen(function* () {
    yield* entryOf(name);
    const files = yield* routineFiles();
    const dir = `${files.dir}/${name}`;
    yield* withStateLock(
      dir,
      name,
      Effect.gen(function* () {
        const read = yield* files.state(name);
        if (read === undefined) {
          return yield* failed(`routine ${name}: ${files.unreadable(name)}`);
        }
        // A new object: the failures written are 0, not as the old file spelled its number.
        const state = Object.fromEntries(Object.entries(read.merged));
        state.paused = paused;
        if (!paused) {
          state.failures = 0;
        }
        const file = `${dir}/state.json`;
        yield* writeWhole(dir, "state.json.", file, `${compact(state)}\n`).pipe(
          Effect.mapError(() => failed(`cannot write ${file}`)),
        );
      }),
    );
    yield* out(`${name}: ${paused ? "paused" : "resumed"}\n`);
  });

// bash's [[:space:]] in a UTF-8 locale: glibc's iswspace.
const LEADING = /^[ \t\n\v\f\r\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/;
const TRAILING = /[ \t\n\v\f\r\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/;
const trim = (text: string) => text.replace(LEADING, "").replace(TRAILING, "");

const two = (n: number) => String(n).padStart(2, "0");

const checkRoutine = (name: string) =>
  Effect.gen(function* () {
    const { file: config } = yield* entryOf(name);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
      return yield* failed(
        `routine ${routineLabel(name)}: a name is letters, digits, - and _, at most 64 of them, so Shep's inbox cannot take it; rename [routine.${name}] in ${config}`,
      );
    }
  });

export const panelAsk = (kind: "routine" | "setting", name: string, given: string | undefined) =>
  Effect.gen(function* () {
    if (kind === "setting") {
      const groups = yield* settingsRows;
      if (!Object.values(groups).some((rows) => rows?.some((row) => row.id === name && row.value !== null))) {
        return yield* failed("setting changed or unavailable; reopen Settings and check the row");
      }
    } else {
      yield* checkRoutine(name);
    }
    const read =
      given ??
      (yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin))).pipe(
        Effect.orElseSucceed(() => ""),
      ));
    const text = kind === "setting" ? read.trim() : trim(read);
    if (text === "") {
      const hint = kind === "setting" ? "" : ": its schedule, what it runs, pause or resume";
      return yield* failed(`say what should change on ${name}${hint}`);
    }
    const length = Array.from(text).length;
    if (length > 500) {
      return yield* failed(`a request is at most 500 characters; this one has ${length}`);
    }
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Paths;
    const shep = `${paths.bstackState ?? paths.state}/shep`;
    const inbox = `${shep}/inbox`;
    const isDir = yield* fs.stat(inbox).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!isDir) {
      return yield* failed(`no Shep inbox in ${shep} yet; start Shep once (bercail shep), then ask again`);
    }
    const now = new Date(yield* Clock.currentTimeMillis);
    const stamp = `${now.getUTCFullYear()}${two(now.getUTCMonth() + 1)}${two(now.getUTCDate())}T${two(now.getUTCHours())}${two(now.getUTCMinutes())}${two(now.getUTCSeconds())}Z`;
    const id = `${kind}-ask:${name}:${stamp}-${process.pid}`;
    const event = {
      source: "bercail",
      schema: `bercail.${kind}_ask/v1`,
      kind: `${kind}_ask`,
      sink: "shep",
      at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      event_id: id,
      [kind]: name,
      text,
    };
    yield* writeWhole(inbox, ".event.", `${inbox}/${id.replaceAll(":", "_")}.json`, `${compact(event)}\n`).pipe(
      Effect.mapError(() => failed(`cannot write to Shep's inbox ${inbox}`)),
    );
    yield* out(`${name}: your request is in Shep's inbox\n`);
  });
