// One turn of the reviewer, its events in OUT: in the review desk's Pi (src/reviewDesk.ts
// says who that is), whose review.ts takes a request from desk/inbox/ when Pi is idle, or
// in a headless Pi of its own.
import { open } from "node:fs/promises";
import { constants } from "node:os";
import { Clock, Deferred, Effect, Exit } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith } from "./commands/failed.ts";
import { makeDirectory, readText, remove, writeText } from "./files.ts";
import { heedSignal } from "./git.ts";
import { compact } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { trapSignals, untrapSignals } from "./platform/signals.ts";
import { deskPi, deskReviewer, refuse, ReviewerError } from "./reviewDesk.ts";

// TEXT over what FILE has, as a shell's >: the desk appends to the same file.
export const inPlace = (file: string, text: string) =>
  Effect.catch(writeText(file, text), () => die(`cannot write ${file}`));

// In the desk's SESSION, until review.ts says the turn is settled: its exit status, and in
// ERR why it failed.
export const deskTurn = (
  helper: string,
  profile: string,
  stack: string,
  session: string,
  out: string,
  err: string,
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
    return 0;
  }).pipe(Effect.catch(({ line }) => Effect.as(inPlace(err, `${line}\n`), 1)));

const opened = (path: string) =>
  Effect.acquireRelease(
    Effect.promise(() => open(path, "w")),
    (file) => Effect.promise(() => file.close()),
  );

// The same of ARGV, a Pi with no desk. In the stack dir, so it loads no project config or
// context files from the author's repo.
export const piTurn = (argv: ReadonlyArray<string>, stack: string, out: string, err: string, prompt: string) =>
  Effect.gen(function* () {
    // BERCAIL_ROOT is this program's own.
    const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
    const plan = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"].flatMap((name) => ["-u", name]);
    const print = ["-p", "--mode", "json", "--session-dir", `${stack}/sessions`, "--", prompt];
    const [stdout, stderr] = [yield* opened(out), yield* opened(err)];
    const ran = yield* (yield* Proc).run("env", [...plan, "BERCAIL_GPT_SEAT=judge", ...argv, ...print], {
      cwd: stack,
      env: { ...env, PWD: stack },
      keepOutputOnSignal: true,
      stdoutFd: stdout.fd,
      stderrFd: stderr.fd,
    });
    return (yield* heedSignal(ran)).exitCode;
  }).pipe(Effect.scoped, Effect.orDie);

// WORK, ended by any of the three: what it holds is let go, and the status is bash's.
export const stoppable = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const stop = yield* Deferred.make<never, ExitWith>();
    yield* trapSignals((signal) => {
      Deferred.doneUnsafe(stop, new ExitWith({ code: 128 + constants.signals[signal] }));
    });
    return yield* Effect.raceFirst(work, Deferred.await(stop));
  }).pipe(Effect.scoped);

// WORK as stoppable has it, but a signal then ends this program itself: a script that runs
// it stops on a Ctrl-C, and goes on after a plain exit 130.
export const endedBySignal = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  stoppable(Effect.result(work)).pipe(
    Effect.catch(({ code }) =>
      untrapSignals.pipe(
        Effect.andThen(Effect.sync(() => process.kill(process.pid, code - 128))),
        Effect.andThen(Effect.never),
      ),
    ),
    Effect.flatMap(Effect.fromResult),
  );
