// What dispatch runs on: its errors, its dry-run switch, bercail's state
// folder, and the git, bd, hc and gh it calls.
import { availableParallelism, loadavg } from "node:os";
import { Context, Effect, Schema } from "effect";
import { bdEnv, bdProblem, isBdRead, readEnv, retryBdRead } from "../bd.ts";
import { runner } from "../exec.ts";
import { realPath } from "../files.ts";
import { jsonOf, parseJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { CommandError, step } from "../reasons.ts";

// timedOut: a bd call ran out of time and may still have written. starting:
// what is missing is what a new desk's Pi writes as it starts.
export class DispatchError extends Schema.TaggedError<DispatchError>()("DispatchError", {
  message: Schema.String,
  timedOut: Schema.optional(Schema.Boolean),
  starting: Schema.optional(Schema.Boolean),
}) {}

export const fail = (message: string) => Effect.fail(new DispatchError({ message }));

const DISPATCH = ["bercail", "shep", "task", "dispatch"];

// The request may have been recorded, or have started a desk: only a rerun of
// that request, with its own JSON, settles it. A v0.17 creation's id may be a
// number.
export const unknownOutcome = (message: string, requestId: unknown) =>
  new CommandError({
    reason: "unknown_outcome",
    message,
    next: [step(DISPATCH, `with request ${String(requestId)}'s own JSON on stdin`)],
    data: { requestId },
  });

export const lockHeld = (lock: string) =>
  new CommandError({
    reason: "dispatch_lock_held",
    message: `dispatch lock held: ${lock}; retry the same JSON after the writer exits; never remove an unverified lock`,
    next: [step(DISPATCH, "once the dispatch that holds the lock ends, with the same JSON on stdin")],
    data: { lock },
  });

// A writer still running after dispatch dies must keep its lock.
export const DispatchFd = Context.Reference<number | undefined>("bercail/dispatch/Fd", {
  defaultValue: () => undefined,
});

// --dry-run: save, queue and create write nothing; dispatch's checks around
// them run as in a real dispatch.
export const DryRun = Context.Reference<boolean>("bercail/dispatch/DryRun", { defaultValue: () => false });

export const processEnded = (dry: boolean) =>
  new CommandError({
    reason: "dispatch_refused",
    message: "a process needed to verify the desk has ended",
    next: [step(dry ? [...DISPATCH, "--dry-run"] : DISPATCH, "once the desk is up, with the same JSON on stdin")],
  });

export const state = Effect.map(Paths, (paths) => paths.state);

export const bin = (name: string) => Effect.map(variable(`${name.toUpperCase()}_BIN`), (value) => value || name);

// bd's time limit: 10 s on an idle machine, growing with the load per core
// up to a minute. bd answers in a second alone, and in several while test
// suites run beside it; a flat 3 s failed dispatches.
export function patience(load: number, cores = availableParallelism()): number {
  return Math.round(Math.min(60_000, 10_000 * Math.max(1, load / cores)));
}

// Inherited store and git addressing goes; BEADS_ACTOR, who writes the handoff note, stays.
const exec = (extra = {}, maxBuffer = 4 * 1024 * 1024) =>
  runner(/^(BD_|BEADS_(?!ACTOR$)|GIT_)/, { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...extra }, maxBuffer);
const normal = exec();
// Ownership needs the whole tracker, so give bd list the same room as bd export.
const list = exec(readEnv, 256 * 1024 * 1024);
const read = exec(readEnv);
const write = exec(bdEnv);
export const run = (command: string, args: ReadonlyArray<string>, cwd: string | undefined, timeout = 3000) =>
  command === "timeout" || args[0] === "label"
    ? Effect.flatMap(DispatchFd, (fd) => normal(command, args, cwd, timeout, undefined, fd))
    : normal(command, args, cwd, timeout);

export const git = (repo: string, ...args: ReadonlyArray<string>) => run("git", args, repo);

// hc's JSON answer.
export const hc = (repo: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    return yield* parseJson(yield* run(yield* bin("hc"), args, repo));
  });

// A bd call that runs out of time may still have written: a retry of the
// identical request picks up whatever this attempt recorded.
export const bd = (repo: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const load = yield* Effect.sync(() => loadavg()[0]);
    const limit = patience(load, yield* Effect.sync(availableParallelism));
    const command = (yield* variable("HANDOFF_BD_BIN")) || (yield* bin("bd"));
    const invoke = args[0] === "list" ? list : isBdRead(args) ? read : write;
    const fd = invoke === write ? yield* DispatchFd : undefined;
    const out = yield* invoke(command, args, repo, limit, undefined, fd).pipe(
      retryBdRead(args),
      Effect.catchIf(
        (error) => isBdRead(args) && error.status === 1 && !!error.stdout,
        (e) =>
          jsonOf(e.stdout ?? "").pipe(
            Effect.flatMap((raw) => fail(`bd ${args[0]}: ${bdProblem(raw, e.stderr ?? "", 1)}`)),
          ),
      ),
      Effect.catchIf(
        (error) => error._tag === "RunError" && error.code === "ETIMEDOUT",
        () =>
          Effect.fail(
            new DispatchError({
              message: `bd ${args[0]} did not answer in ${limit / 1000}s (load ${load.toFixed(1)}); this request may be partly recorded, so retry the identical request (the same JSON), never a reworded one`,
              timedOut: true,
            }),
          ),
      ),
    );
    return out ? yield* parseJson(out) : null;
  });

export const mainOf = (path: string) =>
  Effect.gen(function* () {
    const first = (yield* git(yield* realPath(path), "worktree", "list", "--porcelain")).split("\n")[0];
    return yield* realPath(first.slice("worktree ".length));
  });
