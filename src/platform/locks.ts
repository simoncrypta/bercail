import { Effect, FileSystem, Layer } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { LockHeld, Locks } from "./capabilities.ts";

// Every OS: exclusive create works the same on each, unlike flock.
export const LocksLive = Layer.effect(
  Locks,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const held = (path: string) =>
      fs.readFileString(path).pipe(
        Effect.orElseSucceed(() => "unknown"),
        Effect.flatMap((holder) => Effect.fail(new LockHeld({ path, holder: holder.trim() }))),
      );
    const take = (path: string): Effect.Effect<void, LockHeld | PlatformError> =>
      fs
        .writeFileString(path, `${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" })
        .pipe(
          Effect.catchTag("PlatformError", (error): Effect.Effect<never, LockHeld | PlatformError> =>
            error.reason._tag === "AlreadyExists" ? held(path) : Effect.fail(error),
          ),
        );
    return Locks.of({
      withLock: <A, E, R>(path: string, effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          take(path),
          () => effect,
          () => Effect.ignore(fs.remove(path)),
        ),
    });
  }),
);
