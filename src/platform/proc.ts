import { closeSync, openSync } from "node:fs";
import { constants } from "node:os";
import { isatty } from "node:tty";
import { Effect, Layer, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Proc, ProcError, ProcOutputLimit, ProcTimeout } from "./capabilities.ts";

// Signal numbers by name, for a signaled child's status.
const signals: Readonly<Record<string, number | undefined>> = constants.signals;

// A hook can open /dev/tty even when all three standard streams are redirected.
const hasTerminal = () => {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
};

// Stay in the foreground so hooks can read the terminal. Git resets ignored
// signals in its hooks, so block INT across exec instead. macOS lacks GNU env.
const blockInt = (command: string, args: ReadonlyArray<string>) => {
  if (process.platform === "darwin") {
    const mask = "sigprocmask(SIG_BLOCK, POSIX::SigSet->new(SIGINT)) or die $!; exec @ARGV or die $!";
    return ["/usr/bin/perl", ["-MPOSIX", "-e", mask, "--", command, ...args]] as const;
  }
  return ["env", ["--block-signal=INT", command, ...args]] as const;
};

// Every OS: Effect's spawner takes argv and finds .exe on Windows' PATH. The
// child stays in bercail's process group unless the run asks for its own.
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
        const defer = options?.deferSigint === true && !options.killGroup && process.platform !== "win32";
        // Without a terminal, a separate group also keeps hooks interruptible by their own callers.
        const isolateGroup = defer && !hasTerminal();
        const [program, argv] = defer && !isolateGroup ? blockInt(command, args) : [command, args];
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
        // Each execution has its own: what it read, and the child's own status once known.
        const execution = Effect.suspend(() => {
          const read: Read = { stdout: "", stderr: "", size: 0 };
          let status: number | undefined;
          const run = Effect.gen(function* () {
            const input = options?.stdin;
            const child = yield* spawner.spawn(
              ChildProcess.make(program, argv, {
                cwd: options?.cwd,
                env: options?.env,
                detached: options?.killGroup || isolateGroup,
                forceKillAfter: options?.killGroup ? (options.killAfter ?? 100) : undefined,
                additionalFds: options?.inheritFd === undefined ? undefined : { fd3: options.inheritFd },
                stdin: options?.silent
                  ? "ignore"
                  : input !== undefined && input !== "terminal"
                    ? Stream.make(input)
                    : input === "terminal" && isatty(0)
                      ? "inherit"
                      : Stream.empty,
                stdout: options?.silent
                  ? "ignore"
                  : (options?.stdoutFd ?? (options?.inheritOutput ? "inherit" : "pipe")),
                stderr: options?.silent
                  ? "ignore"
                  : (options?.stderrFd ?? (options?.inheritOutput ? "inherit" : "pipe")),
              }),
            );
            options?.started?.(Number(child.pid));
            // A signal's status is bash's $?: 128 and its number (130 for SIGINT).
            let died: string | undefined;
            const termination = options?.keepOutputOnSignal
              ? child.exitStatus.pipe(
                  Effect.map((status) => {
                    if (status._tag === "Exited") {
                      return status.code;
                    }
                    died = status.signal;
                    return 128 + (signals[status.signal] ?? 0);
                  }),
                )
              : child.exitCode;
            // boundChild, as bash's _git_backend_bounded: once the child itself has
            // ended, what it left running in its group is killed, and its status is
            // kept. (Windows has no process group to signal: there the scope's end does it.)
            const ended = options?.boundChild
              ? termination.pipe(
                  Effect.tap((code) =>
                    Effect.sync(() => {
                      status = code;
                      if (options.killGroup && process.platform !== "win32") {
                        try {
                          process.kill(-Number(child.pid), "SIGKILL");
                        } catch {
                          // The group is gone already.
                        }
                      }
                    }),
                  ),
                )
              : termination;
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [collect(read, "stdout", child.stdout), collect(read, "stderr", child.stderr), ended],
              { concurrency: "unbounded" },
            );
            // Otherwise closing the scope kills even a successful child's background jobs.
            if (isolateGroup && exitCode === 0) {
              yield* Effect.asVoid(child.unref);
            }
            return died === undefined ? { exitCode, stdout, stderr } : { exitCode, stdout, stderr, signal: died };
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
                  // boundChild: a child that ended in time is its own answer, even when
                  // something outside its group still holds a pipe; the time limit is
                  // the child's, not its pipes'. keepOutputOnTimeout: what was read by
                  // the limit, with 124, as a pipe's reader saw it under timeout(1).
                  orElse: () =>
                    options?.boundChild && status !== undefined
                      ? Effect.succeed({ exitCode: status, stdout: read.stdout, stderr: read.stderr })
                      : options?.keepOutputOnTimeout
                        ? Effect.succeed({ exitCode: 124, stdout: read.stdout, stderr: read.stderr })
                        : Effect.fail(new ProcTimeout({ command, timeout })),
                }),
              );
        });
        return execution;
      },
    });
  }),
);
