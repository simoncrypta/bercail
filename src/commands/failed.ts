import { Console, Effect, Runtime, Schema } from "effect";

// A failure its command has printed: bercail exits 1 and reports nothing more.
export class Failed extends Schema.TaggedError<Failed>()("Failed", {}) {
  readonly [Runtime.errorReported] = false;
}

// A command's domain failure, as one line on stderr: "<prefix>: <message>". A
// defect is a bug, and is still reported whole.
export const failAs =
  (prefix: string) =>
  <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Failed, R> =>
    Effect.catch(effect, (error) =>
      Console.error(`${prefix}: ${error.message}`).pipe(Effect.andThen(Effect.fail(new Failed()))),
    );
