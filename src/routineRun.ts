// The admission and query half of RoutineRun.tla. The tick can be stale by
// the time its run takes both locks, even about what time it is.
import { Clock, Effect, FileSystem } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { isJsonObject, savedJson } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { holdFlock } from "./platform/flock.ts";
import { ownArgv } from "./platform/routineLaunch.ts";
import { routineQuery } from "./platform/routineQuery.ts";
import { routineFindings } from "./routineFindings.ts";
import { routineFinish, routineSkip } from "./routineFinish.ts";
import { failed, iso, localStamp, out, routineFiles } from "./routineList.ts";
import { entryOf } from "./routineWrite.ts";
import { COMPILED_QUERIES, isArgv, routineLabel } from "./routines.ts";

// Tick checks capacity and retries first; a run checks again under its locks.
export const SLOTS = 2;
const RETRY = 900;
const stamp = (s: number) => iso(s).replaceAll(/[-:]/g, "");
const excerpt = (line: string | undefined) =>
  Array.from(line ?? "")
    .slice(0, 300)
    .join("");
export const now = Effect.flatMap(Proc, (proc) => proc.run("date", ["+%s"])).pipe(
  Effect.mapError(() => failed("cannot read the clock")),
  Effect.flatMap(({ exitCode, stdout }) =>
    exitCode === 0 && /^\d+\n?$/.test(stdout) ? Effect.succeed(Number(stdout)) : failed("cannot read the clock"),
  ),
);

export const tried = (file: string, slot: number, start: number) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(savedJson),
    Effect.map(
      (v) => isJsonObject(v) && v.due === slot && typeof v.at === "number" && v.at <= start && start - v.at < RETRY,
    ),
    Effect.orElseSucceed(() => false),
  );

export const routineLock = (flock: string | undefined) =>
  flock === undefined
    ? Effect.fail(
        failed(
          "no flock here, and a routine never runs unlocked; install it (util-linux on Linux, brew install flock on macOS)",
        ),
      )
    : Effect.succeed((path: string) =>
        holdFlock(flock, path, "-n").pipe(
          Effect.as(true),
          Effect.catchTags({ FlockFailed: () => Effect.succeed(false), FlockOpen: (e) => failed(e.message) }),
        ),
      );

export const validEntry = (name: string) =>
  Effect.gen(function* () {
    const { entry, file } = yield* entryOf(name);
    if (entry.errors.length > 0) {
      return yield* failed(
        `routine ${routineLabel(name)}: ${entry.errors.join("; ")}; fix [routine.${name}] in ${file}`,
      );
    }
    return { entry, file };
  });

export const routineRun = (lib: string, name: string, when: number | "--dry-run" | undefined) =>
  Effect.gen(function* () {
    const dry = when === "--dry-run";
    const slot = typeof when === "number" ? when : null;
    const { entry } = yield* validEntry(name);
    const files = yield* routineFiles();
    const lock = yield* routineLock(files.flock);
    const limit = (yield* variable("BERCAIL_ROUTINE_TIMEOUT")) || "600";
    if (!/^[1-9][0-9]*$/.test(limit)) {
      return yield* failed(`BERCAIL_ROUTINE_TIMEOUT must be whole seconds above 0, not ${limit}`);
    }
    const fs = yield* FileSystem.FileSystem;
    const dir = `${files.dir}/${name}`;
    const slots = `${files.dir}/.slots`;
    const mkdir = (path: string) =>
      fs.makeDirectory(path, { recursive: true }).pipe(Effect.mapError(() => failed(`cannot write to ${path}`)));
    yield* mkdir(dir);
    const before = yield* now;
    const micros = ((yield* Clock.currentTimeNanos) / 1000n) % 1_000_000n;
    const id = `${stamp(before)}-${process.pid}${String(micros).padStart(6, "0")}`;
    const skip = (start: number, reason: string, detail: string) =>
      routineSkip(name, dry, id, start, reason, slot ?? start, `${name}: skipped (${reason})${detail}`);
    if (!(yield* lock(`${dir}/lock`))) {
      return skip(before, "overlap", ": a run of it is still going");
    }
    yield* mkdir(slots);
    let n = 1;
    while (n <= SLOTS && !(yield* lock(`${slots}/slot.${n}`))) {
      n++;
    }
    if (n > SLOTS) {
      return skip(before, "load", `: ${SLOTS} routines are running`);
    }

    const start = yield* now;
    const read = yield* files.state(name);
    if (!read) {
      return yield* failed(`routine ${name}: ${files.unreadable(name)}`);
    }
    if (read.merged.paused === true) {
      return skip(start, "paused", `; bercail routine resume ${name}`);
    }
    if (slot !== null) {
      const local = localStamp(slot);
      if (read.merged.next_due !== null && read.merged.next_due !== slot) {
        return skip(start, "done", `: its ${local} run is done`);
      }
      if (slot > start) {
        return skip(start, "early", `: its ${local} run is not due by this clock, ${localStamp(start)}`);
      }
      const path = `${dir}/tried.json`;
      if (yield* tried(path, slot, start)) {
        return skip(start, "tried", `: its ${local} run ran its query under 15 minutes ago`);
      }
      yield* writeWhole(dir, "tried.json.", path, `${JSON.stringify({ due: slot, at: start })}\n`).pipe(
        Effect.mapError(() => failed(`routine ${name}: cannot write ${path}, so its query does not run`)),
      );
    }

    const { home } = yield* Paths;
    const run = String(entry.run);
    const args = isArgv(entry.command)
      ? entry.command.map((arg, i) => (i === 0 && arg.startsWith("~/") ? home + arg.slice(1) : arg))
      : COMPILED_QUERIES.includes(run)
        ? [...ownArgv(), "routine", "query", run, name]
        : ["bash", `${lib}/${run}.sh`, name];
    const query = yield* routineQuery(
      args,
      home,
      { PWD: home, HOME: home, BERCAIL_ROUTINE_DRY_RUN: dry ? "1" : "0", BERCAIL_ROUTINE_RUN: id },
      Number(limit),
    );
    if (query.interrupted) {
      return yield* new ExitWith({ code: 143 });
    }
    const { code, stdout, stderr } = query;
    let load = "",
      error = "";
    let found = null;
    if (code === 124) {
      error = `timed out after ${limit}s`;
    } else if (stdout.length > 65_536) {
      error = "output over 64 KB";
    } else if (code !== 0) {
      const lines = stderr.toString().replace(/\n$/, "").split("\n");
      // A busy issues/night query met the slot without a failure.
      if (code === 75 && !stdout.length && stderr.length && (entry.run === "issues" || entry.run === "night")) {
        load = excerpt(lines.at(-1));
      } else {
        const tail = excerpt(lines.findLast((line) => line.trim() !== ""));
        error = `exit ${code}${tail ? `: ${tail}` : ""}`;
      }
    } else {
      if (run === "models") {
        for (const warning of stderr.toString().match(/^Scale Labs .*$/gm) ?? []) {
          yield* out(`${warning}\n`);
        }
      }
      const rows = yield* Effect.result(routineFindings(stdout.toString(), run));
      if (rows._tag === "Failure") {
        error = `bad output: ${rows.failure}`;
      } else {
        found = rows.success;
      }
    }
    return yield* routineFinish(
      {
        name,
        id,
        due: iso(slot ?? start),
        start: iso(start),
        end: iso(yield* now),
        start_s: start,
        entry,
        load,
        slot,
        slot_stamp: slot === null ? null : stamp(slot),
      },
      found,
      error,
      dry,
    );
  }).pipe(Effect.scoped, Effect.flatten);
