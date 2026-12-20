import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { constants } from "node:os";
import type { Readable } from "node:stream";
import { Effect, Latch } from "effect";
import { signalGroup, trapSignals } from "./signals.ts";

// Like head -c: close just this pipe when it fills, even if the writer never stops.
const capture = (stream: Readable, chunks: Array<Buffer>, limit: number) => {
  let left = limit;
  stream.on("data", (chunk: Buffer) => {
    const bytes = chunk.subarray(0, left);
    chunks.push(bytes);
    left -= bytes.length;
    if (left === 0) {
      stream.destroy();
    }
  });
};

// The leader can exit first. Wait for the group, even after KILL: its last
// member can still be waiting to be reaped.
const stop = (child: ChildProcess, pid: number) =>
  Effect.gen(function* () {
    const alive = Effect.isSuccess(Effect.try(() => process.kill(-pid, 0)));
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      signalGroup(pid, signal);
      for (let i = 0; i < 10; i++) {
        if (!(yield* alive)) {
          return;
        }
        yield* Effect.sleep("200 millis");
      }
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        // A process outside the group might still have a pipe open.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }),
    ),
  );

// Linux can't reopen Node's socketpairs as /dev/stdout or /dev/stderr.
// Give the query real pipes. Keep Bash builtin lookup and strict failures
// without ever parsing the configured arguments as shell text.
const invoke = `set -euo pipefail
if [[ -v BERCAIL_QUERY_ENV ]]; then export BASH_ENV=$BERCAIL_QUERY_ENV; unset BERCAIL_QUERY_ENV; fi
command -v cat >/dev/null
exec > >(exec cat 2>/dev/null) 2> >(exec cat >&2 2>/dev/null)
"$@"`;

export const routineQuery = (args: ReadonlyArray<string>, home: string, env: Record<string, string>, seconds: number) =>
  Effect.gen(function* () {
    const stdout: Array<Buffer> = [];
    const stderr: Array<Buffer> = [];
    const interrupted = yield* Latch.make();
    yield* trapSignals(() => interrupted.openUnsafe());
    const query = Effect.callback<number>((resume) => {
      const failed = (cause: unknown) => {
        const reason = cause instanceof Error && "code" in cause ? cause.code : undefined;
        const message =
          reason === "ENOENT" ? "command not found" : reason === "EACCES" ? "Permission denied" : "cannot execute";
        stderr.push(Buffer.from(`bash: ${message}\n`).subarray(0, 4096));
        resume(Effect.succeed(reason === "ENOENT" ? 127 : 126));
      };
      let child;
      try {
        child = spawn("bash", ["-c", invoke, "routine", ...args], {
          cwd: home,
          // Only the user's command should source its startup file. Output
          // from an extra startup in this wrapper would count as findings.
          env: { ...process.env, ...env, BERCAIL_QUERY_ENV: process.env.BASH_ENV, BASH_ENV: undefined },
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        return failed(error);
      }
      child.once("error", failed);
      if (child.pid === undefined) {
        return;
      }
      capture(child.stdout, stdout, 65_537);
      capture(child.stderr, stderr, 4096);
      // close waits for both pipes as well as the query's exit, as the two heads did.
      child.once("close", (code, signal) => {
        resume(Effect.succeed(code ?? (signal === null ? 1 : 128 + constants.signals[signal])));
      });
      // Only a losing query is stopped: a successful one may leave children behind.
      return stop(child, child.pid);
    });
    const code = yield* Effect.raceAllFirst([
      query,
      interrupted.await.pipe(Effect.as(143)),
      Effect.sleep(seconds * 1000).pipe(Effect.as(124)),
    ]);
    return { code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), interrupted: interrupted.isOpen() };
  }).pipe(Effect.scoped);
