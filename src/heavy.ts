// The queue for heavy work on this machine: at most [tests] slots jobs run at
// once, each within its share of the cores. tests/statechart/heavy-queue has
// the model, and tests/heavy_statechart.test.ts replays its steps on this file.
//
// A slot is a file in test-slots/ that this process holds a flock on while its
// job runs, with a line naming the job. A waiter takes the next ticket and holds
// a lock on its own file, wait.TICKET.PID; only the first in line tries for a
// slot. The kernel drops the locks of a process that dies. Older checkouts
// queue on the same files from bash, so their names and locks must not change.
import { randomUUID } from "node:crypto";
import { cpus } from "node:os";
import { Clock, Console, Effect, Exit, FileSystem, Option, Schema, Scope } from "effect";
import { measure } from "./heavyTiming.ts";
import { Env, Paths, Processes, Proc, Which } from "./platform/capabilities.ts";
import { configValue, UserConfig } from "./platform/config.ts";
import { holdFlock, lockFd, openLock } from "./platform/flock.ts";
import { foreground, watchScope } from "./platform/foreground.ts";

class HeavyError extends Schema.TaggedError<HeavyError>()("HeavyError", { message: Schema.String }) {}

export interface Queue {
  // The flock program, and the folder of slot and wait files.
  readonly flock: string;
  readonly dir: string;
}

const TICKET = /^wait\.([0-9]+)\.[0-9]+$/;

const fs = FileSystem.FileSystem;
const firstLine = (file: string) =>
  fs
    .use((f) => f.readFileString(file))
    .pipe(
      Effect.map((text) => text.split("\n", 1)[0] ?? ""),
      Effect.orElseSucceed(() => ""),
    );
const remove = (file: string) => fs.use((f) => f.remove(file, { force: true }));
const now = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toTimeString().slice(0, 8)));

// The wait files, first in line first.
export const waiting = (q: Pick<Queue, "dir">) =>
  fs.use((f) => f.readDirectory(q.dir)).pipe(Effect.map((names) => names.filter((name) => TICKET.test(name)).sort()));

// The folder's lock: nobody else can read the tickets until our file is there
// and locked.
export const lockFolder = (q: Queue, wait: number) =>
  openLock(q.dir, "r").pipe(Effect.tap((fd) => lockFd(q.flock, fd, q.dir, ["-x", "-w", String(wait)])));

// The wait file after every other: numbers start at 1 again once it is empty.
export const nextTicket = (q: Queue, pid: number) =>
  waiting(q).pipe(
    Effect.map((names) => Number(TICKET.exec(names.at(-1) ?? "")?.[1] ?? 0) + 1),
    Effect.map((ticket) => `${q.dir}/wait.${String(ticket).padStart(12, "0")}.${pid}`),
  );

// Joins the line. The wait file is held until the scope closes, which removes it.
export const join = (q: Queue, pid: number, who: string, wait: number) =>
  Effect.gen(function* () {
    const held = yield* Effect.scope;
    const files = yield* fs;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* lockFolder(q, wait);
        const file = yield* nextTicket(q, pid);
        yield* Scope.addFinalizer(held, Effect.ignore(files.remove(file, { force: true })));
        yield* holdFlock(q.flock, file, "-n").pipe(Scope.provide(held));
        yield* fs.use((f) => f.writeFileString(file, who));
        return file;
      }),
    );
  });

// The line of the first waiter ahead of MINE, or none. A file nobody locks is a
// dead waiter's, even when its pid runs something else now, and goes. Opened to
// read, so the probe cannot make a file again that its waiter just removed.
export const ahead = (q: Queue, mine: string) =>
  Effect.gen(function* () {
    for (const name of yield* waiting(q)) {
      const file = `${q.dir}/${name}`;
      if (file === mine) {
        return undefined;
      }
      const why = yield* openLock(file, "r").pipe(
        Effect.flatMap((fd) => lockFd(q.flock, fd, file, ["-n", "-s"])),
        Effect.andThen(remove(file)),
        Effect.as(undefined),
        Effect.catchTags({
          FlockFailed: (error) => Effect.succeed(error.busy ? "" : `could not check ${file} (${error.message}): `),
          FlockOpen: () => Effect.undefined,
        }),
        Effect.scoped,
      );
      // A waiter that left between the listing and the probe is not ahead.
      if (why !== undefined && (yield* fs.use((f) => f.exists(file)))) {
        return `${why}${(yield* firstLine(file)) || file}`;
      }
    }
    return `cannot find our ticket ${mine}`;
  });

// A free slot of COUNT, locked until the scope closes, or none.
const freeSlot = (q: Queue, count: number) =>
  Effect.gen(function* () {
    const held = yield* Effect.scope;
    for (let n = 1; n <= count; n++) {
      const file = `${q.dir}/slot.${n}`;
      const attempt = yield* Scope.fork(held);
      const taken = yield* holdFlock(q.flock, file, "-n").pipe(
        Scope.provide(attempt),
        Effect.as(true),
        Effect.catchIf(
          (error) => error._tag === "FlockFailed" && error.busy,
          () => Effect.succeed(false),
        ),
      );
      if (taken) {
        return file;
      }
      yield* Scope.close(attempt, Exit.void);
    }
    return undefined;
  });

// One look at the queue from MINE: the slot it took, whose line then says WHO,
// or the waiter ahead of it, or neither when every slot is held.
export const poll = (q: Queue, mine: string, count: number, who: string) =>
  Effect.gen(function* () {
    const behind = yield* ahead(q, mine);
    if (behind !== undefined) {
      return { behind };
    }
    const slot = yield* freeSlot(q, count);
    if (slot === undefined) {
      return {};
    }
    yield* fs.use((f) => f.writeFileString(slot, who));
    yield* remove(mine);
    return { slot };
  });

// Whether PID runs inside the job that holds SLOT: the pid its line names, the
// job's or an older checkout's, is one of PID's parents. The environment alone
// does not say so: a process the job left behind, or a terminal it opened,
// carries that too.
export const heldBy = (slot: string, pid: number, parent: (pid: number) => Effect.Effect<number | undefined>) =>
  Effect.gen(function* () {
    const holder = Number(/, pid ([0-9]+), since [0-9:]+$/.exec(yield* firstLine(slot))?.[1]);
    let at = pid;
    while (holder > 0 && at > 1) {
      if (at === holder) {
        return true;
      }
      const next = yield* parent(at);
      // A script with no way to read parents must not start itself again forever.
      if (next === undefined) {
        return true;
      }
      at = next;
    }
    return false;
  });

export const inside = (slot: string, pid: number) =>
  Effect.flatMap(Processes, (p) => heldBy(slot, pid, (at) => p.parent(at).pipe(Effect.orElseSucceed(() => 0))));

export const slotCount = (records: UserConfig["Service"]["records"]) => {
  const slots = Option.isSome(records) ? (configValue(records.value, ["tests"], "slots") ?? "2") : "2";
  return /^[1-9][0-9]*$/.test(slots)
    ? Effect.succeed(slots)
    : Effect.fail(
        new HeavyError({
          message: `[tests] slots must be a whole number above 0, not ${slots} (~/.config/bercail/config.toml)`,
        }),
      );
};

// The line of each job in a slot: those whose file someone holds.
const holders = (q: Queue, count: number) =>
  Effect.gen(function* () {
    const lines: Array<string> = [];
    for (let n = 1; n <= count; n++) {
      const file = `${q.dir}/slot.${n}`;
      const free = yield* openLock(file, "r").pipe(
        Effect.flatMap((fd) => lockFd(q.flock, fd, file, ["-n", "-s"])),
        Effect.isSuccess,
        Effect.scoped,
      );
      if (!free) {
        lines.push(`  ${yield* firstLine(file)}`);
      }
    }
    return lines.join("\n");
  });

// The words that start a job in a systemd user scope of its own with PERCENT of
// a core for its whole process tree, or just setpriv without a user manager
// (CI, macOS). Left in the cgroup that holds every Herdr terminal, a job adds
// to it, and when systemd-oomd ends that cgroup, Shep and every desk go with it
// (bercail-fcaz). No ManagedOOMPreference: for swap kills oomd ignores it on a
// user's units, and it can only spare a unit. --expand-environment=no: systemd
// 254 and later would expand ${NAME} and $NAME in the job's words; one too old
// for the flag fails the probe, so no scope.
const scopeWords = (who: string, percent: number) =>
  Effect.gen(function* () {
    const program = Option.getOrUndefined(yield* (yield* Which).find("systemd-run"));
    const words = ["--user", "--scope", "--quiet", "--collect", "--expand-environment=no"];
    const limited = [...words, "--property", `CPUQuota=${percent}%`, "--property", "TimeoutStopSec=1s"];
    if (program === undefined || !(yield* works(program, [...limited, "--", "true"]))) {
      return yield* deathWords;
    }
    const systemctl = yield* (yield* Which).find("systemctl");
    if (Option.isNone(systemctl)) {
      return yield* new HeavyError({ message: "cannot stop a job's scope without systemctl; put it on PATH" });
    }
    // Never stop another run's scope, even if this pid has been used before.
    const id = `${process.pid}-${randomUUID()}`;
    const unit = `bercail-heavy-${id}`;
    const watcher = `bercail-watch-${id}`;
    yield* watchScope(program, [...words, "--unit", watcher, "--"], systemctl.value, `${unit}.scope`);
    // BindsTo with After makes systemd refuse a late start if the watcher
    // already ended, and stop the job if the watcher itself is killed.
    const bound = ["--property", `BindsTo=${watcher}.scope`, "--property", `After=${watcher}.scope`];
    return [program, ...limited, ...bound, "--unit", unit, "--description", who, "--"];
  });

// The words that have the kernel send the job TERM when this process dies, so
// that a kill -9 here, which frees the slot, ends at least the command itself
// where there is no scope to stop.
const deathWords = Effect.gen(function* () {
  const program = Option.getOrUndefined(yield* (yield* Which).find("setpriv"));
  const words = ["--pdeathsig", "TERM", "--"];
  return program !== undefined && (yield* works(program, [...words, "true"])) ? [program, ...words] : [];
});

const works = (program: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(Proc, (proc) => proc.run(program, args, { silent: true, timeout: 10_000 })).pipe(
    Effect.map(({ exitCode }) => exitCode === 0),
    Effect.orElseSucceed(() => false),
  );

// Runs ARGV in a free slot and gives its status. Waits up to
// BERCAIL_TEST_SLOT_WAIT seconds (1800) and says once that it waits, for whom.
// Inside a job that holds a slot, or with no flock, ARGV just runs. The job gets
// BERCAIL_TEST_SLOT, the slot's file ("none" with no flock).
export const heavy = (argv: readonly [string, ...Array<string>], name: string | undefined) =>
  Effect.gen(function* () {
    // What run_compiled and bin/bercail set for this process, not for the job.
    const { BERCAIL_ROOT: root, BERCAIL_PACKAGED: _packaged, ...env } = yield* (yield* Env).vars;
    const flock = Option.getOrUndefined(yield* (yield* Which).find("flock"));
    if (flock === undefined) {
      if (env.BERCAIL_TEST_SLOT !== "none") {
        yield* measure(root, argv, null);
      }
      return yield* foreground(argv, { ...env, BERCAIL_TEST_SLOT: "none" });
    }
    if (env.BERCAIL_TEST_SLOT && (yield* inside(env.BERCAIL_TEST_SLOT, process.pid))) {
      return yield* foreground(argv, env);
    }

    const count = Number(yield* slotCount((yield* UserConfig).records));
    const wait = env.BERCAIL_TEST_SLOT_WAIT || "1800";
    if (!/^[0-9]+$/.test(wait)) {
      return yield* new HeavyError({ message: `BERCAIL_TEST_SLOT_WAIT must be whole seconds, not ${wait}` });
    }
    const timing = yield* measure(root, argv, count, flock);
    const limit = Number(wait);
    const deadline = (yield* Clock.currentTimeMillis) + limit * 1000;

    const q = { flock, dir: `${(yield* Paths).state}/test-slots` };
    yield* fs.use((f) => f.makeDirectory(q.dir, { recursive: true }));
    // One line, and not the whole command, which may hold a token.
    const what = (name ?? argv.slice(0, 2).join(" ").slice(0, 60)).replaceAll(/\s+/g, " ");
    const who = `${what} in ${process.cwd()}${env.HC_TERMINAL_ID ? `, desk ${env.HC_TERMINAL_ID}` : ""}`;
    const line = `${who}, pid ${process.pid}`;
    const mine = yield* join(q, process.pid, `${line}, waiting since ${yield* now}\n`, limit).pipe(
      Effect.tapError((error) => {
        if (error._tag === "FlockFailed" && error.busy) {
          timing.blockers.add("folder");
          timing.timeout = true;
        }
        return Effect.void;
      }),
      Effect.mapError(
        (error) =>
          new HeavyError({
            message: `could not join the queue in ${q.dir} (${error.message}); run it again or check that folder`,
          }),
      ),
    );
    for (let said = false; ; said = true) {
      const seen = yield* poll(q, mine, count, `${line}, since ${yield* now}\n`).pipe(
        Effect.mapError(
          (error) => new HeavyError({ message: `could not take a slot (${error.message}); check ${q.dir}` }),
        ),
      );
      if (seen.slot !== undefined) {
        timing.start = yield* Clock.monotonicTimeNanos;
        // The machine's cores: availableParallelism is only a job's share inside one.
        const share = Math.max(1, Math.floor((cpus().length * 100) / count));
        const words = [...(yield* scopeWords(who, share)), ...argv];
        const [program = "", ...args] = words;
        return yield* foreground([program, ...args], { ...env, BERCAIL_TEST_SLOT: seen.slot });
      }
      timing.blockers.add(seen.behind === undefined ? "slots" : "waiter");
      if (!said) {
        yield* Console.error(
          seen.behind === undefined
            ? `${what}: waiting for a heavy-work slot; all ${count} ([tests] slots) are taken by:\n${yield* holders(q, count)}`
            : `${what}: waiting for a heavy-work slot; first in line:\n  ${seen.behind}`,
        );
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        timing.timeout = true;
        return yield* new HeavyError({
          message:
            seen.behind === undefined
              ? `gave up after ${limit}s waiting for a heavy-work slot. Run it again once one of those ends, or raise [tests] slots in ~/.config/bercail/config.toml`
              : `gave up after ${limit}s waiting for a heavy-work slot. Check the first waiter:\n  ${seen.behind}`,
        });
      }
      yield* Effect.sleep("1 second");
    }
  }).pipe(Effect.scoped);
