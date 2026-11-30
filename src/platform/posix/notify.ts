import { Effect, Layer } from "effect";
import { Notify, Proc, ProcError } from "../capabilities.ts";

// Notify through a program that takes the title and body as argv; a non-zero
// exit fails the send.
export const notifyWith = (command: string, argv: (title: string, body: string) => ReadonlyArray<string>) =>
  Layer.effect(
    Notify,
    Effect.gen(function* () {
      const proc = yield* Proc;
      return Notify.of({
        send: (title, body) =>
          proc.run(command, argv(title, body)).pipe(
            // No time or output limit is given, so none is passed.
            Effect.catchTags({ ProcTimeout: Effect.die, ProcOutputLimit: Effect.die }),
            Effect.flatMap((result) =>
              result.exitCode === 0
                ? Effect.void
                : Effect.fail(
                    new ProcError({ command, cause: new Error(`exit ${result.exitCode}: ${result.stderr.trim()}`) }),
                  ),
            ),
          ),
      });
    }),
  );
