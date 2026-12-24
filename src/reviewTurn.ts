// One turn of the reviewer in the review desk's Pi (src/reviewDesk.ts says who that is).
// Its review.ts takes a request from desk/inbox/ when Pi is idle and writes the turn
// to OUT. Why a turn fails goes to stderr.
import { constants } from "node:os";
import { Clock, Deferred, Effect, Exit } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { makeDirectory, readText, remove, writeText } from "./files.ts";
import { compact } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { trapSignals } from "./platform/signals.ts";
import { deskPi, deskReviewer, refuse, ReviewerError } from "./reviewDesk.ts";

// In the desk's SESSION, until review.ts says the turn is settled.
export const deskTurn = (
  helper: string,
  profile: string,
  stack: string,
  session: string,
  out: string,
  prompt: string,
) =>
  Effect.gen(function* () {
    const cancel = `${out}.cancel`;
    yield* remove(cancel).pipe(Effect.ignore);
    // Another pass may have held the desk since the caller looked.
    const reviewer = yield* deskReviewer(helper, profile, stack, session);
    const inbox = `${stack}/desk/inbox`;
    // Named by the time, in nanoseconds as Bash did: review.ts takes the first.
    const request = `${inbox}/${yield* Clock.currentTimeMillis}000000-${process.pid}.json`;
    yield* Effect.acquireUseRelease(
      makeDirectory(inbox, { recursive: true }).pipe(
        Effect.andThen(
          writeWhole(inbox, "turn.", request, `${compact({ prompt, out, pid: process.pid, reviewer })}\n`),
        ),
        Effect.catch((error) => refuse(`could not ask the review desk: ${error.message}`)),
      ),
      () =>
        Effect.gen(function* () {
          while (!(yield* readText(out).pipe(Effect.orElseSucceed(() => ""))).includes('"type":"agent_settled"')) {
            // Only this desk can finish the turn: one started in its place never saw
            // the request, and waiting on it would never end.
            if ((yield* deskPi(stack))?.pid !== reviewer.pid) {
              yield* remove(request).pipe(Effect.ignore);
              return yield* new ReviewerError({ line: "the review desk exited before the turn finished" });
            }
            yield* Effect.sleep("500 millis");
          }
        }),
      // Stopped, so nothing stays behind. A request the desk has not taken is removed.
      // For one it has, review.ts ends the turn when it sees the cancel file, then
      // removes that. The desk is never signaled.
      (_, exit) =>
        Exit.hasInterrupts(exit)
          ? remove(request).pipe(
              Effect.catch(() => writeText(cancel, "")),
              Effect.ignore,
            )
          : Effect.void,
    );
  });

// TURN as a caller's job. The caller ends it with TERM. A Ctrl-C or a closed terminal
// reaches this too, but what they mean is the caller's to say: its exit trap sends the
// TERM, and a pass in the background, which ignores Ctrl-C, goes on.
export const turnJob = <A, E, R>(turn: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const self = yield* Effect.fiber;
    yield* trapSignals((signal) => {
      if (signal === "SIGTERM") {
        self.interruptUnsafe();
      }
    });
    return yield* turn;
  }).pipe(Effect.scoped);

// WORK, ended by any of the three: what it holds is let go, and the status is bash's.
export const stoppable = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const stop = yield* Deferred.make<never, ExitWith>();
    yield* trapSignals((signal) => {
      Deferred.doneUnsafe(stop, new ExitWith({ code: 128 + constants.signals[signal] }));
    });
    return yield* Effect.raceFirst(work, Deferred.await(stop));
  }).pipe(Effect.scoped);
