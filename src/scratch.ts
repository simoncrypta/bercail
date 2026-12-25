// Which of lib/scratch.sh's leased folders are nobody's any more. It only
// looks: Bash takes each folder's lease lock and removes the folder.
import { Effect, FileSystem } from "effect";
import { Proc, Processes } from "./platform/capabilities.ts";

// The pids whose run in ROOT has ended (ps sees a process kill -0 may not
// signal) and whose folder no process has as TMPDIR: every lease's, or ONLY's.
// CALLER is the Bash that asks. Asking about its own folder, it is at its end.
export const ended = (root: string, caller: number, only: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const names = only === undefined ? yield* fs.readDirectory(root) : [`.${only}`];
    const leases = yield* Effect.filter(names.filter((name) => /^\.[0-9]+$/.test(name)).sort(), (name) =>
      fs.lstat(`${root}/${name}`).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      ),
    );
    const gone = yield* Effect.filter(
      leases.map((name) => name.slice(1)),
      (pid) =>
        only === `${caller}`
          ? Effect.succeed(true)
          : proc.run("ps", ["-p", pid]).pipe(
              Effect.map(({ exitCode }) => exitCode === 1),
              Effect.mapError(({ message }) => ({ message: message || "ps did not run" })),
            ),
    );
    const folder = (pid: string) => `${root}/${pid}`;
    // No /proc to read (macOS): the lease lock alone says who holds a folder.
    const held = yield* (yield* Processes)
      .tmpdirs(gone.map(folder), caller)
      .pipe(Effect.catchTag("Unsupported", () => Effect.succeed(new Set<string>())));
    return gone.filter((pid) => !held.has(folder(pid)));
  });
