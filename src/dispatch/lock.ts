import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { lockFd } from "../platform/flock.ts";
import { DispatchError, lockHeld } from "./host.ts";

// Keep the guard inode across runs. The marker also excludes raw handoff-spawn
// and older dispatches, which know only the name bercail-task.lock.
export const holdDispatch = (common: string, lock: string) =>
  Effect.gen(function* () {
    const guard = join(common, "bercail-task.guard");
    const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const fd = yield* Effect.acquireRelease(
      Effect.try(() => openSync(guard, flags, 0o600)),
      (fd) => Effect.sync(() => closeSync(fd)),
    );
    yield* lockFd("flock", fd, guard, ["-n"]);
    const file = yield* Effect.try(() => fstatSync(fd, { bigint: true }));
    if (!file.isFile() || Number(file.uid) !== process.geteuid?.() || (file.mode & 0o077n) !== 0n) {
      return yield* lockHeld(lock);
    }
    const ours = (path: string) => {
      const entry = lstatSync(path, { bigint: true });
      return entry.isFile() && entry.dev === file.dev && entry.ino === file.ino;
    };
    const claimed = yield* Effect.try(() => {
      if (!ours(guard) || file.nlink > 2n) {
        return false;
      }
      // Never replace an entry. If there is already a second link, verify
      // it is the interrupted dispatch's marker and reuse it in place.
      if (file.nlink === 1n) {
        linkSync(guard, lock);
      }
      return ours(lock);
    });
    if (!claimed) {
      return yield* lockHeld(lock);
    }
    // On interruption leave the marker. Close, never unlock: a surviving
    // writer holds the same open file until its own descriptor closes.
    const release = Effect.try(() => {
      if (ours(lock)) {
        unlinkSync(lock);
      }
    });
    yield* Effect.addFinalizer((exit) => (Exit.hasInterrupts(exit) ? Effect.void : Effect.ignore(release)));
    return fd;
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "FlockFailed" && !error.busy
        ? new DispatchError({
            message: `dispatch needs flock (util-linux on Linux, brew install flock on macOS): ${error.message}`,
          })
        : lockHeld(lock),
    ),
  );
