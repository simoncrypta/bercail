// review-pr's lock, shared with lib/review.sh's _review_lock: PATH.lock, a
// symlink to its owner's pid. One whose owner is gone is taken over.
import { Effect, FileSystem, Option } from "effect";
import { die } from "./commands/config.ts";
import { reviewLock } from "./reviewCard.ts";

const drop = (path: string) => FileSystem.FileSystem.use((fs) => fs.remove(path)).pipe(Effect.ignore);
const worked = Effect.match({ onFailure: () => false, onSuccess: () => true });

const take = (lock: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // Every taker holds the reap first. Otherwise one that found a dead owner
    // could remove the lock of another that took it since.
    if (!(yield* fs.writeFileString(`${lock}.reap`, "", { flag: "wx" }).pipe(worked))) {
      return false;
    }
    return yield* Effect.gen(function* () {
      if ((yield* reviewLock(lock)) === "live") {
        return false;
      }
      yield* drop(lock);
      return yield* fs.symlink(String(process.pid), lock).pipe(worked);
    }).pipe(Effect.ensuring(drop(`${lock}.reap`)));
  });

const release = (lock: string) =>
  FileSystem.FileSystem.use((fs) => fs.readLink(lock)).pipe(
    Effect.flatMap((pid) => (pid === String(process.pid) ? drop(lock) : Effect.void)),
    Effect.ignore,
  );

// PATH.lock until the scope closes, or false when another has it.
export const holdLock = (path: string) =>
  Effect.acquireRelease(take(`${path}.lock`), (got) => (got ? release(`${path}.lock`) : Effect.void));

// USE while holding PATH.lock, or nothing when another has it.
export const ifUnlocked = <A, E, R>(path: string, use: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    take(`${path}.lock`),
    (got) => (got ? Effect.asSome(use) : Effect.succeedNone),
    (got) => (got ? release(`${path}.lock`) : Effect.void),
  );

// USE while holding PATH.lock, tried ten times a second for SECONDS, or once for 0,
// then BUSY.
export const withReviewLock = <A, E, R>(path: string, seconds: number, busy: string, use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    for (let tries = 1; ; tries++) {
      const done = yield* ifUnlocked(path, use);
      if (Option.isSome(done)) {
        return done.value;
      }
      if (tries >= seconds * 10) {
        return yield* die(busy);
      }
      yield* Effect.sleep("100 millis");
    }
  });
