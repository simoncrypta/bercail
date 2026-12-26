import { spawn } from "node:child_process";
import { constants } from "node:os";
import { Console, Effect, Schema } from "effect";
import { trapSignals } from "./signals.ts";

export class ForegroundFailed extends Schema.TaggedError<ForegroundFailed>()("ForegroundFailed", {
  message: Schema.String,
}) {}

// Wait for the shell to enter its own scope, outside Herdr's cgroup and
// the runner's process group. Only the runner holds the write end: SIGKILL
// gives the shell the same EOF as closing the slot normally. Wait for the
// stop before releasing the slot (exit 5: systemd already collected it).
export const watchScope = (program: string, args: ReadonlyArray<string>, systemctl: string, unit: string) =>
  Effect.acquireRelease(
    Effect.callback<() => Promise<number | null>, ForegroundFailed>((resume) => {
      const script = 'echo ready; read -r _ || exec "$0" --user stop "$1"';
      const watcher = spawn(program, [...args, "/bin/sh", "-c", script, systemctl, unit], {
        detached: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      const stopped = new Promise<number | null>((resolve) => {
        watcher.once("close", resolve);
      });
      const stop = () => {
        watcher.stdin.destroy();
        return stopped;
      };
      watcher.once("error", (cause) => resume(Effect.fail(new ForegroundFailed({ message: cause.message }))));
      const failed = () =>
        resume(
          Effect.fail(
            new ForegroundFailed({ message: `could not start the watcher for ${unit}; check systemctl --user` }),
          ),
        );
      watcher.stdout.once("end", failed);
      watcher.stdout.once("data", () => {
        watcher.stdout.off("end", failed);
        resume(Effect.succeed(stop));
      });
    }),
    (stop) =>
      Effect.promise(stop).pipe(
        Effect.flatMap((code) =>
          code === 0 || code === 5
            ? Effect.void
            : Console.error(`bercail heavy: could not confirm stop of ${unit}; check systemctl --user status ${unit}`),
        ),
      ),
  );

// Runs ARGV on this process's own stdin, stdout and stderr, in its process
// group, and gives its status as bash's $? has it. TERM and HUP go on to it,
// and this process stays until it ends; Ctrl-C in a terminal reaches both.
// With reraise, the launcher takes TERM and HUP itself without waiting.
export const foreground = (
  argv: readonly [string, ...Array<string>],
  env: Readonly<Record<string, string>>,
  options?: { readonly cwd: string; readonly reraise: boolean },
) =>
  Effect.gen(function* () {
    let child: ReturnType<typeof spawn> | undefined;
    let interrupted = false;
    yield* trapSignals((signal) => {
      if (signal !== "SIGINT") {
        child?.kill(signal);
      } else if (options?.reraise) {
        interrupted = true;
      }
    });
    if (options?.reraise) {
      process.removeAllListeners("SIGHUP");
      process.removeAllListeners("SIGTERM");
    }
    const status = yield* Effect.callback<number, ForegroundFailed>((resume) => {
      const [command, ...args] = argv;
      child = spawn(command, args, { cwd: options?.cwd, env, stdio: "inherit" });
      child.once("error", (cause) => resume(Effect.fail(new ForegroundFailed({ message: cause.message }))));
      child.once("exit", (code, signal) =>
        resume(Effect.succeed(code ?? 128 + (signal === null ? 0 : constants.signals[signal]))),
      );
    });
    // Ctrl-C reaches both. Bash exits only if the child died of it too.
    if (interrupted && child?.signalCode === "SIGINT") {
      process.removeAllListeners("SIGINT");
      process.kill(process.pid, "SIGINT");
      return yield* Effect.never;
    }
    return status;
  }).pipe(Effect.scoped);
