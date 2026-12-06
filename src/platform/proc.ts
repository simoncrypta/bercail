import { Effect, Layer, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Proc, ProcError, ProcOutputLimit, ProcTimeout } from "./capabilities.ts";

// Every OS: Effect's spawner takes argv and finds .exe on Windows' PATH. The
// child stays in bercail's process group, as under a shell: whatever it leaves
// running when it exits is not killed with it, unless the run asks for killGroup.
export const ProcLive = Layer.effect(
  Proc,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Proc.of({
      lines: (command, args) =>
        spawner
          .spawn(ChildProcess.make(command, args, { detached: false, stdin: Stream.empty, stderr: "inherit" }))
          .pipe(
            Effect.map((child) =>
              Stream.concat(
                child.stdout.pipe(Stream.decodeText, Stream.splitLines),
                // Its end is a failure when the child exited non-zero, as under pipefail.
                Stream.fromEffect(child.exitCode).pipe(
                  Stream.flatMap((code) =>
                    code === 0 ? Stream.empty : Stream.fail(new Error(`${command} exited ${code}`)),
                  ),
                ),
              ),
            ),
            Stream.unwrap,
            Stream.mapError((cause) => new ProcError({ command, cause })),
          ),
      run: (command, args, options) => {
        const maxBuffer = options?.maxBuffer;
        // What one run's child printed so far. stdout and stderr share one budget,
        // as spawnSync's maxBuffer did: past it the run fails with what was read,
        // the chunk that crossed it included, and leaving the scope kills the child.
        type Read = { stdout: string; stderr: string; size: number };
        const collect = (read: Read, name: "stdout" | "stderr", stream: Stream.Stream<Uint8Array, PlatformError>) =>
          Effect.gen(function* () {
            const encoding = name === "stdout" ? options?.stdoutEncoding : options?.stderrEncoding;
            const decoder = encoding === "latin1" ? undefined : new TextDecoder();
            yield* Stream.runForEach(stream, (chunk) => {
              read.size += chunk.length;
              read[name] += decoder ? decoder.decode(chunk, { stream: true }) : Buffer.from(chunk).toString("latin1");
              return maxBuffer !== undefined && read.size > maxBuffer
                ? Effect.fail(new ProcOutputLimit({ command, maxBuffer, stdout: read.stdout, stderr: read.stderr }))
                : Effect.void;
            });
            read[name] += decoder?.decode() ?? "";
            return read[name];
          });
        const run = Effect.gen(function* () {
          const read: Read = { stdout: "", stderr: "", size: 0 };
          const child = yield* spawner.spawn(
            ChildProcess.make(command, args, {
              cwd: options?.cwd,
              env: options?.env,
              detached: options?.killGroup ?? false,
              forceKillAfter: options?.killGroup ? 100 : undefined,
              stdin: options?.silent
                ? "ignore"
                : options?.stdin === undefined
                  ? Stream.empty
                  : Stream.make(options.stdin),
              stdout: options?.silent ? "ignore" : options?.inheritOutput ? "inherit" : "pipe",
              stderr: options?.silent ? "ignore" : options?.inheritOutput ? "inherit" : "pipe",
            }),
          );
          const termination = options?.keepOutputOnSignal
            ? child.exitStatus.pipe(Effect.map((status) => (status._tag === "Exited" ? status.code : 1)))
            : child.exitCode;
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [collect(read, "stdout", child.stdout), collect(read, "stderr", child.stderr), termination],
            { concurrency: "unbounded" },
          );
          return { exitCode, stdout, stderr };
        }).pipe(
          Effect.scoped,
          Effect.catchIf(
            (error) => error._tag !== "ProcOutputLimit",
            (cause) => Effect.fail(new ProcError({ command, cause })),
          ),
        );
        const timeout = options?.timeout;
        return timeout === undefined
          ? run
          : run.pipe(
              Effect.timeoutOrElse({
                duration: timeout,
                orElse: () => Effect.fail(new ProcTimeout({ command, timeout })),
              }),
            );
      },
    });
  }),
);
