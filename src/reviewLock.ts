// PATH.lock points to its owner's pid. One whose owner is gone is taken over.
import { Effect, FileSystem, Option } from "effect";
import { die } from "./commands/config.ts";
import type { Failed } from "./commands/failed.ts";
import { entryAt, readDirectory } from "./files.ts";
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

type Busy<R> = string | Effect.Effect<never, Failed, R>;

// USE while holding PATH.lock, tried ten times a second for SECONDS, or once for 0,
// then BUSY.
export const withReviewLock = <A, E, R>(path: string, seconds: number, busy: Busy<R>, use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    for (let tries = 1; ; tries++) {
      const done = yield* ifUnlocked(path, use);
      if (Option.isSome(done)) {
        return done.value;
      }
      if (tries >= seconds * 10) {
        return yield* typeof busy === "string" ? die(busy) : busy;
      }
      yield* Effect.sleep("100 millis");
    }
  });

const names = (dir: string) => readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
// Check older heads too, even those no longer listed in stack.json.
export const passesLive = (stack: string) =>
  Effect.gen(function* () {
    for (const pr of (yield* names(stack)).filter((name) => name.startsWith("pr-"))) {
      for (const head of (yield* names(`${stack}/${pr}`)).filter((name) => !name.startsWith("."))) {
        const lock = `${stack}/${pr}/${head}/pass.lock`;
        const reaping = yield* entryAt(`${lock}.reap`).pipe(Effect.orElseSucceed(() => false));
        if (reaping || (yield* reviewLock(lock)) === "live") {
          return true;
        }
      }
    }
    return false;
  });
