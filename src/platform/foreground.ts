import { spawn } from "node:child_process";
import { constants } from "node:os";
import { Effect, Schema } from "effect";
import { trapSignals } from "./signals.ts";

export class ForegroundFailed extends Schema.TaggedError<ForegroundFailed>()("ForegroundFailed", {
  message: Schema.String,
}) {}

// Runs ARGV on this process's own stdin, stdout and stderr, in its process
// group, and gives its status as bash's $? has it. TERM and HUP go on to it,
// and this process stays until it ends; Ctrl-C in a terminal reaches both.
export const foreground = (argv: readonly [string, ...Array<string>], env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    let child: ReturnType<typeof spawn> | undefined;
    yield* trapSignals((signal) => {
      if (signal !== "SIGINT") {
        child?.kill(signal);
      }
    });
    return yield* Effect.callback<number, ForegroundFailed>((resume) => {
      const [command, ...args] = argv;
      child = spawn(command, args, { env, stdio: "inherit" });
      child.once("error", (cause) => resume(Effect.fail(new ForegroundFailed({ message: cause.message }))));
      child.once("exit", (code, signal) =>
        resume(Effect.succeed(code ?? 128 + (signal === null ? 0 : constants.signals[signal]))),
      );
    });
  }).pipe(Effect.scoped);
