import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { Effect, Schema } from "effect";

export class FlockFailed extends Schema.TaggedError<FlockFailed>()("FlockFailed", { message: Schema.String }) {}

// bash's `exec {fd}>>FILE; flock -x $fd`, held until the scope closes. Node has
// no flock(2), so the flock program (FLOCK, its path) takes it on our descriptor
// as its fd 3: the lock belongs to the open file, not to the process that asked,
// and stays held after flock exits, against bash's flock on the same file too.
export const holdFlock = (flock: string, file: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => openSync(file, "a"),
      catch: (cause) => new FlockFailed({ message: `could not open ${file}: ${String(cause)}` }),
    }),
    (fd) => Effect.sync(() => closeSync(fd)),
  ).pipe(
    Effect.flatMap((fd) =>
      Effect.callback<void, FlockFailed>((resume) => {
        const child = spawn(flock, ["-x", "3"], { stdio: ["ignore", "inherit", "inherit", fd] });
        child.once("error", (cause) =>
          resume(Effect.fail(new FlockFailed({ message: `could not run ${flock}: ${cause.message}` }))),
        );
        child.once("exit", (code, signal) =>
          resume(
            code === 0
              ? Effect.void
              : Effect.fail(new FlockFailed({ message: `flock -x ${file} exited ${code ?? signal}` })),
          ),
        );
        return Effect.sync(() => child.kill());
      }),
    ),
  );
