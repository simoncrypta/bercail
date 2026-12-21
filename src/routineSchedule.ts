// The tick chooses slots without taking them. Each detached run checks its
// slot again under the run locks (routineRun.ts, RoutineRun.tla).
import { createHash } from "node:crypto";
import { uptime } from "node:os";
import { isatty } from "node:tty";
import { Console, Effect, FileSystem, Option, Stdio, Stream } from "effect";
import { writeWhole } from "./notify/inbox.ts";
import { Paths } from "./platform/capabilities.ts";
import { UserConfig, UserConfigLive } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import { routineLaunch } from "./platform/routineLaunch.ts";
import { routineState } from "./routineFinish.ts";
import { failed, localStamp, nextDue, out } from "./routineList.ts";
import { SLOTS, tried, routineLock, now as wallClock } from "./routineRun.ts";
import { routineEntries } from "./routines.ts";
import type { RoutineEntry } from "./routines.ts";

const report = (error: { message: string }) => Console.error(`error: ${error.message}`);

type State = Effect.Success<typeof routineState>;

// Even paused routines need their outbox flushed: no run will do it for them.
const dueFor = (st: State, entry: RoutineEntry, now: number) =>
  Effect.gen(function* () {
    const { name } = entry;
    const read = st.files.state(name).pipe(
      Effect.filterOrFail(
        (s) => s !== undefined,
        () => failed(`routine ${name}: ${st.files.unreadable(name)}`),
      ),
    );
    const { merged, due } = yield* read;
    if (!Array.isArray(merged.outbox) || merged.outbox.length) {
      const waiting = yield* st.locked(name, st.flush(name));
      if (waiting?.failed) {
        yield* Console.error(`error: routine ${name}: its event ${waiting.why}`);
      }
    }
    if (merged.paused || due !== undefined) {
      return merged.paused ? undefined : due;
    }
    // Persist the first slot before launch. A manual run or pause may have
    // won the lock since the tick first read the state.
    return yield* st.locked(
      name,
      Effect.gen(function* () {
        const latest = yield* read;
        if (latest.merged.paused || latest.due !== undefined) {
          return latest.merged.paused ? undefined : latest.due;
        }
        const first = entry.at === null ? now : nextDue(entry, now);
        const updated = Object.fromEntries(Object.entries(latest.merged));
        updated.next_due = first;
        yield* st
          .putState(name, updated)
          .pipe(
            Effect.mapError(() => failed(`routine ${name}: cannot write when it is first due in ${st.dirOf(name)}`)),
          );
        return first;
      }),
    );
  });

const tick = (lib: string, st: State) =>
  Effect.gen(function* () {
    const wait = (yield* variable("BERCAIL_ROUTINE_BOOT_WAIT")) || "300";
    if (!/^\d+$/.test(wait)) {
      return yield* failed(`BERCAIL_ROUTINE_BOOT_WAIT must be whole seconds, not ${wait}`);
    }
    const { dir, flock, held, text } = st.files;
    const lock = yield* routineLock(flock);
    if (!(yield* lock(`${dir}/.tick.lock`))) {
      return yield* out("a tick is running already\n");
    }
    const now = yield* wallClock;
    const file = `${dir}/tick.json`;
    yield* writeWhole(dir, "tick.json.", file, `{"at":${now}}\n`).pipe(
      Effect.mapError(() => failed(`cannot write ${file}, so no routine starts; check that folder`)),
    );
    const log = `${dir}/loop.log`;
    const lines = (yield* text(log).pipe(Effect.orElseSucceed(() => undefined)))?.split("\n");
    if (lines && lines.length > 2001) {
      const tail = lines.slice(lines.at(-1) === "" ? -1001 : -1000).join("\n");
      yield* writeWhole(dir, "loop.log.", log, tail).pipe(Effect.catch(report));
    }
    const up = Math.floor(uptime());
    if (up < Number(wait)) {
      return yield* out(
        `booted ${Math.floor(up / 60)} min ago: no routine starts until ${Math.floor(Number(wait) / 60)} min after a boot\n`,
      );
    }
    let free = 0;
    for (let n = 1; n <= SLOTS; n++) {
      if (!(yield* held(`${dir}/.slots/slot.${n}`))) {
        free++;
      }
    }
    const user = yield* UserConfig;
    for (const entry of routineEntries(Option.getOrElse(user.records, () => []))) {
      if (entry.errors.length) {
        continue;
      }
      const name = entry.name;
      const path = st.dirOf(name);
      // One corrupt state or failed launch must not starve later routines.
      const due = yield* dueFor(st, entry, now).pipe(Effect.catch(report));
      if (
        typeof due !== "number" ||
        due > now ||
        !free ||
        (yield* held(`${path}/lock`)) ||
        (yield* tried(`${path}/tried.json`, due, now))
      ) {
        continue;
      }
      const slot = localStamp(due);
      const launch = routineLaunch(lib, name, due, log, `${localStamp(now)} ${name}: its ${slot} run\n`);
      if (yield* Effect.isSuccess(launch.pipe(Effect.tapError(report)))) {
        free--;
        yield* out(`${name}: started its ${slot} run\n`);
      }
    }
  }).pipe(Effect.scoped);

const encode = (s: string) => Buffer.from(s).toString("base64");

// Herdr resumes only the loop that won the lock. Its token came on stdin,
// never in a child's environment or the resume command.
const resumeReport = (command: string) =>
  Effect.gen(function* () {
    if (!isatty(1)) {
      return;
    }
    const token = (yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)))).replace(
      /\n$/,
      "",
    );
    if (!token) {
      return;
    }
    const argv = ["bash", "-lc", command].map(encode).join(",");
    const body = `pid=${process.pid}:time=${yield* wallClock}:argv=${argv}:cwd=${encode((yield* Paths).home)}`;
    const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
    yield* out(`\u001b]7577;${body}:mac=${mac}\u0007`);
  });

export const routineSchedule = (lib: string, resume: string | undefined) =>
  Effect.gen(function* () {
    const st = yield* routineState;
    const { dir, flock } = st.files;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.mapError(() => failed(`cannot write to ${dir}`)));
    if (resume === undefined) {
      return yield* tick(lib, st);
    }
    const lock = yield* routineLock(flock);
    if (!(yield* lock(`${dir}/.loop.lock`))) {
      return yield* failed(
        "a routine loop is already running on this machine; bercail shep status says when it last ticked",
      );
    }
    yield* resumeReport(resume).pipe(Effect.ignore);
    yield* out(`routine loop: a tick every 60s; what the runs print goes to ${dir}/loop.log\n`);
    // Each tick must see edits made since the loop started.
    return yield* tick(lib, st).pipe(
      Effect.provide(UserConfigLive, { local: true }),
      Effect.catch(report),
      Effect.andThen(Effect.sleep("60 seconds")),
      Effect.forever,
    );
  }).pipe(Effect.scoped);
