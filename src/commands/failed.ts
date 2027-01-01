import { Console, Effect, Predicate, Runtime, Schema } from "effect";

// A failure its command has printed: bercail exits 1 and reports nothing more.
export class Failed extends Schema.TaggedError<Failed>()("Failed", {}) {
  readonly [Runtime.errorReported] = false;
}

export const die = (message: string) =>
  Console.error(`error: ${message}`).pipe(Effect.andThen(Effect.fail(new Failed())));

// A command's domain failure, as one line on stderr: "<prefix>: <message>", unless
// it is said already. A defect is a bug, and is still reported whole.
export const failAs =
  (prefix: string) =>
  <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Failed, R> =>
    Effect.catch(effect, (error) =>
      Predicate.isTagged(error, "Failed")
        ? Effect.fail(new Failed())
        : Console.error(`${prefix}: ${error.message}`).pipe(Effect.andThen(Effect.fail(new Failed()))),
    );

// A failure its command has printed, with the exit status bash's would have
// had: a set -e or pipefail exit takes the status of the command that failed.
export class ExitWith extends Schema.TaggedError<ExitWith>()("ExitWith", { code: Schema.Number }) {
  readonly [Runtime.errorReported] = false;
  get [Runtime.errorExitCode]() {
    return this.code;
  }
}

// A usage error: LINE on stderr, exit 2 (docs/cli.md#exit-codes). The caller
// writes the whole line, its command's prefix included, as bash's usage does.
export const usage = (line: string) => Console.error(line).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: 2 }))));
