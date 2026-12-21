import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { Effect, Schema } from "effect";

export class FlockFailed extends Schema.TaggedError<FlockFailed>()("FlockFailed", {
  message: Schema.String,
  busy: Schema.Boolean,
}) {}
// FILE could not be opened, so nothing was locked.
export class FlockOpen extends Schema.TaggedError<FlockOpen>()("FlockOpen", { message: Schema.String }) {}

// bash's `exec {fd}>>FILE; flock -x $fd`, held until the scope closes; with HOW
// -n, flock -n, which fails at once when another holds it; with WAIT, flock -w
// WAIT, which fails once it waited that many seconds. Node has
// no flock(2), so the flock program (FLOCK, its path) takes it on our descriptor
// as its fd 3: the lock belongs to the open file, not to the process that asked,
// and stays held after flock exits. A child that inherits the returned fd keeps
// the lock even if this process dies.
export const holdFlock = (flock: string, file: string, how: "-x" | "-n" = "-x", wait?: number) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => openSync(file, "a"),
      catch: (cause) => new FlockOpen({ message: `could not open ${file}: ${String(cause)}` }),
    }),
    (fd) => Effect.sync(() => closeSync(fd)),
  ).pipe(
    Effect.tap((fd) =>
      Effect.callback<void, FlockFailed>((resume) => {
        const child = spawn(flock, [how, ...(wait === undefined ? [] : ["-w", String(wait)]), "3"], {
          stdio: ["ignore", "inherit", "inherit", fd],
        });
        child.once("error", (cause) =>
          resume(Effect.fail(new FlockFailed({ message: `could not run ${flock}: ${cause.message}`, busy: false }))),
        );
        child.once("exit", (code, signal) =>
          resume(
            code === 0
              ? Effect.void
              : Effect.fail(
                  new FlockFailed({ message: `flock ${how} ${file} exited ${code ?? signal}`, busy: code === 1 }),
                ),
          ),
        );
        return Effect.sync(() => child.kill());
      }),
    ),
  );
