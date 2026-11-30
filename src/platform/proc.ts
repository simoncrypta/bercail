import { Effect, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Proc, ProcError } from "./capabilities.ts";

// Every OS: Effect's spawner takes argv and finds .exe on Windows' PATH.
export const ProcLive = Layer.effect(
  Proc,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Proc.of({
      run: (command, args, options) =>
        Effect.gen(function* () {
          const child = yield* spawner.spawn(ChildProcess.make(command, args, { cwd: options?.cwd }));
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              Stream.mkString(Stream.decodeText(child.stdout)),
              Stream.mkString(Stream.decodeText(child.stderr)),
              child.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          return { exitCode, stdout, stderr };
        }).pipe(
          Effect.scoped,
          Effect.mapError((cause) => new ProcError({ command, cause })),
        ),
    });
  }),
);
