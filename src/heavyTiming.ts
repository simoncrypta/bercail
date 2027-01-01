import { constants } from "node:fs";
import { lstat, mkdir, open, rename } from "node:fs/promises";
import { Clock, Effect, Exit } from "effect";
import { classify } from "./heavyClass.ts";
import { Paths } from "./platform/capabilities.ts";
import { lockFd } from "./platform/flock.ts";
import type { Observation } from "./platform/heavyRecorder.ts";
import { sendTiming } from "./platform/heavyRecorder.ts";

// One append per job. Only rotation needs a lock: two finishers must not
// replace the backup with the new, almost empty log. Never wait for it.
const append = (path: string, flock: string | undefined, line: string) =>
  Effect.gen(function* () {
    const flags =
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NONBLOCK | constants.O_NOFOLLOW;
    for (let attempt = 0; attempt < 2; attempt++) {
      const file = yield* Effect.acquireRelease(
        Effect.tryPromise(() => open(path, flags, 0o600)),
        (handle) => Effect.tryPromise(() => handle.close()).pipe(Effect.ignore),
      );
      const info = yield* Effect.tryPromise(() => file.stat());
      if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
        return;
      }
      if (info.size < 1024 * 1024) {
        yield* Effect.tryPromise(() => file.write(line));
        return;
      }
      if (flock === undefined) {
        return;
      }
      yield* lockFd(flock, file.fd, path, ["-n"]);
      if ((yield* Effect.tryPromise(() => lstat(path))).ino === info.ino) {
        yield* Effect.tryPromise(() => rename(path, `${path}.1`));
      }
    }
  }).pipe(Effect.scoped);

export const recordTiming = (request: Observation) =>
  Effect.gen(function* () {
    if ("argv" in request) {
      const job = yield* classify(request.root, request.argv, request.state, request.agentSkills);
      process.send?.(job);
      return;
    }
    const { state, flock, record } = request;
    if (flock === undefined) {
      yield* Effect.tryPromise(() => mkdir(state, { recursive: true }));
    }
    yield* append(`${state}/heavy.jsonl`, flock, `${JSON.stringify(record)}\n`);
  }).pipe(Effect.ignore);

// Estimate before joining. Register first so the log write follows lock release.
export const measure = (root: string | undefined, argv: ReadonlyArray<string>, slots: number | null, flock?: string) =>
  Effect.gen(function* () {
    const { state, agentSkills } = yield* Paths;
    const job =
      (yield* sendTiming({ root, argv, state, agentSkills })) ?? ({ class: "ordinary", estimate_ms: null } as const);
    const time = yield* Clock.currentTimeMillis;
    const joined = yield* Clock.monotonicTimeNanos;
    const blockers = new Set<"waiter" | "slots" | "folder">();
    const route = flock === undefined ? "unqueued" : "fifo";
    const timing = { job, route, start: flock === undefined ? joined : undefined, timeout: false, blockers };
    yield* Effect.addFinalizer((exit) =>
      Effect.gen(function* () {
        const end = yield* Clock.monotonicTimeNanos;
        const start = timing.start ?? end;
        const record = {
          time: new Date(time).toISOString(),
          slots,
          wait_ms: Number((start - joined) / 1_000_000n),
          run_ms: Number((end - start) / 1_000_000n),
          outcome: Exit.isSuccess(exit) ? exit.value : timing.timeout ? "timeout" : "error",
          ...job,
          classified: "entry",
          route: timing.route,
          blockers: [...blockers],
        };
        yield* sendTiming({ state, flock, record });
      }),
    );
    return timing;
  });
