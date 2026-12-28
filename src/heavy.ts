// The queue for heavy work on this machine: at most [tests] slots jobs run at
// once, each within its share of the cores. tests/statechart/heavy-queue has
// the model, and tests/heavy_statechart.test.ts replays its steps on this file.
//
// A slot is a file in test-slots/ that this process holds a flock on while its
// job runs, with a line naming the job. A waiter takes the next ticket and holds
// a lock on its own file, wait.TICKET.PID. Admission metadata follows the
// first line. The kernel drops a dead process's locks. Older checkouts
// queue on the same files from bash, so their names and locks must not change.
import { randomUUID } from "node:crypto";
import { fchmodSync } from "node:fs";
import { cpus } from "node:os";
import { Clock, Console, Effect, Exit, FileSystem, Option, Schema, Scope } from "effect";
import { admit } from "./heavyAdmission.ts";
import type { Waiter } from "./heavyAdmission.ts";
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
const read = (file: string) => fs.use((f) => f.readFileString(file)).pipe(Effect.orElseSucceed(() => ""));
const firstLine = (file: string) => read(file).pipe(Effect.map((text) => text.split("\n", 1)[0] ?? ""));
const millis = Clock.monotonicTimeNanos.pipe(Effect.map((ns) => Number(ns / 1_000_000n)));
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

// An unlocked file is dead even if the pid now runs something else. Only the
// prefix through the first short or legacy ticket can affect this decision.
export const live = (q: Queue) =>
  Effect.gen(function* () {
    const line: Array<Waiter & { label: string }> = [];
    for (const name of yield* waiting(q)) {
      const file = `${q.dir}/${name}`;
      const why = yield* openLock(file, "r").pipe(
        Effect.flatMap((fd) => lockFd(q.flock, fd, file, ["-n", "-s"])),
        Effect.andThen(remove(file)),
        Effect.as(undefined),
        Effect.catchTags({
          FlockFailed: (error) => Effect.succeed(error.busy ? "" : `could not check ${file} (${error.message}): `),
          FlockOpen: (error) => Effect.succeed(`${error.message}: `),
        }),
        Effect.scoped,
      );
      // A waiter that left between the listing and the probe is not ahead.
      if (why !== undefined && (yield* fs.use((f) => f.exists(file)))) {
        const [label, meta] = (yield* read(file)).split("\n");
        const info = yield* fs.use((f) => f.stat(file)).pipe(Effect.orElseSucceed(() => undefined));
        const spent = !info || !(info.mode & 0o200);
        const kind = why ? "legacy" : meta === "v1 ordinary" ? "ordinary" : meta === "v1 short" ? "short" : "legacy";
        line.push({ ticket: file, kind, spent, label: why + (label || file) });
        if (kind !== "ordinary") {
          break;
        }
      }
    }
    return line;
  });

// Seal a bypassed ticket read-only on the descriptor we probed. Unlike a
// write this leaves deskRoom's join time (mtime) intact even across a kill.
const probe = (q: Queue, file: string, action: "check" | "charge" = "check") =>
  Effect.gen(function* () {
    const fd = yield* openLock(file, action === "charge" ? "r" : "a");
    const busy = yield* lockFd(q.flock, fd, file, ["-n", "-s"]).pipe(
      Effect.as(false),
      Effect.catch((error) => (error.busy ? Effect.succeed(true) : Effect.fail(error))),
    );
    if (action === "charge" && busy) {
      yield* Effect.try(() => fchmodSync(fd, 0o400));
    }
    return busy;
  }).pipe(Effect.scoped);

const tryLock = (lock: ReturnType<typeof lockFolder>) =>
  Effect.catch(lock, (error) => (error._tag === "FlockFailed" && error.busy ? Effect.undefined : Effect.fail(error)));

// A probe is not a reservation: an older runner can still win the real flock.
const decide = (q: Queue, mine: string, count: number, who: string, held: Scope.Closeable) =>
  Effect.gen(function* () {
    if ((yield* lockFolder(q, 0).pipe(tryLock)) === undefined) {
      return { folder: true };
    }
    const line = yield* live(q);
    const behind = line[0]?.ticket === mine ? undefined : line[0]?.label;
    if (!line.some((w) => w.ticket === mine)) {
      return { behind };
    }
    const slots = [];
    for (let n = 1; n <= count; n++) {
      const file = `${q.dir}/slot.${n}`;
      const busy = yield* probe(q, file);
      const fast = busy && /^v1 fast (\d+)$/.exec((yield* read(file)).split("\n")[1] ?? "");
      // A legacy runner can lock the slot before replacing stale metadata.
      const priority = fast && (yield* probe(q, `${q.dir}/fast.${n}`));
      slots.push(!busy ? null : fast && priority ? { fastSince: Number(fast[1]) } : {});
    }
    const take = admit(line, slots, yield* millis, mine);
    if (!take) {
      return { behind, vacancy: slots.includes(null) };
    }
    const slot = `${q.dir}/slot.${take.slot}`;
    const claim = (file: string) => holdFlock(q.flock, file, "-n").pipe(Scope.provide(held), tryLock);
    const priority = take.route !== "fifo";
    if (
      (yield* claim(slot)) === undefined ||
      (priority && (yield* claim(`${q.dir}/fast.${take.slot}`)) === undefined) ||
      (take.charge && !(yield* probe(q, take.charge, "charge").pipe(Effect.orElseSucceed(() => false))))
    ) {
      return { behind, vacancy: true };
    }
    const meta = priority ? `v1 fast ${yield* millis}\n` : "";
    yield* fs.use((f) => f.writeFileString(slot, who + meta));
    yield* remove(mine);
    return { slot, route: take.route };
  }).pipe(Effect.scoped);

export const poll = (q: Queue, mine: string, count: number, who: string) =>
  Effect.gen(function* () {
    const held = yield* Scope.fork(yield* Effect.scope);
    const seen = yield* decide(q, mine, count, who, held);
    if (!seen.slot) {
      yield* Scope.close(held, Exit.void);
    }
    return seen;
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
    const line = `${who.replaceAll("\n", " ")}, pid ${process.pid}`;
    const ticket = `${line}, waiting since ${yield* now}\nv1 ${timing.job.class}\n`;
    const mine = yield* join(q, process.pid, ticket, limit).pipe(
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
        timing.route = seen.route;
        timing.start = yield* Clock.monotonicTimeNanos;
        // The machine's cores: availableParallelism is only a job's share inside one.
        const share = Math.max(1, Math.floor((cpus().length * 100) / count));
        const words = [...(yield* scopeWords(who, share)), ...argv];
        const [program = "", ...args] = words;
        return yield* foreground([program, ...args], { ...env, BERCAIL_TEST_SLOT: seen.slot });
      }
      timing.blockers.add(seen.folder ? "folder" : seen.behind === undefined ? "slots" : "waiter");
      if (!said) {
        yield* Console.error(
          seen.behind === undefined
            ? seen.folder || seen.vacancy
              ? `${what}: waiting for a heavy-work slot; ${seen.folder ? "queue folder busy" : "no eligible slot this poll"}`
              : `${what}: waiting for a heavy-work slot; all ${count} ([tests] slots) are taken by:\n${yield* holders(q, count)}`
            : `${what}: waiting for a heavy-work slot; first in line:\n  ${seen.behind}`,
        );
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        timing.timeout = true;
        return yield* new HeavyError({
          message: seen.folder
            ? `gave up after ${limit}s waiting for the queue folder lock. Run it again or check ${q.dir}`
            : seen.behind === undefined
              ? `gave up after ${limit}s waiting for a heavy-work slot. Run it again once one of those ends, or raise [tests] slots in ~/.config/bercail/config.toml`
              : `gave up after ${limit}s waiting for a heavy-work slot. Check the first waiter:\n  ${seen.behind}`,
        });
      }
      yield* Effect.sleep("1 second");
    }
  }).pipe(Effect.scoped);
