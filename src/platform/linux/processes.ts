import { Effect, FileSystem, Layer, Option } from "effect";
import { Processes } from "../capabilities.ts";
import { alive } from "../posix/alive.ts";

// /proc/<pid>/stat's fields after the command, whose name may hold spaces and
// parentheses: the state is field 3, so field n is at n - 3.
const field = (stat: string, n: number) => stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[n - 3];

export const ProcessesLinux = Layer.effect(
  Processes,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stat = (pid: number) => fs.readFileString(`/proc/${pid}/stat`);
    // PID's environment, when test -O calls its file yours.
    const environ = (pid: string) =>
      Effect.gen(function* () {
        const yours = Option.getOrUndefined((yield* fs.stat(`/proc/${pid}/environ`)).uid) === process.geteuid?.();
        return yours ? yield* fs.readFile(`/proc/${pid}/environ`) : new Uint8Array();
      }).pipe(Effect.orElseSucceed(() => new Uint8Array()));
    return Processes.of({
      startTicks: (pid) => Effect.map(stat(pid), (text) => field(text, 22)),
      parent: (pid) => Effect.map(stat(pid), (text) => Number(field(text, 4))),
      // An upgrade that removes the binary under a running process leaves its
      // exe link reading "…/pi (deleted)"; it is still that program.
      exe: (pid) => Effect.map(fs.readLink(`/proc/${pid}/exe`), (path) => path.replace(/ \(deleted\)$/, "")),
      cwd: (pid) => fs.realPath(`/proc/${pid}/cwd`),
      // lib/scratch.sh's _scratch_held, this process left out, each entry
      // compared whole. One that no NUL ends is none, as for read -d ''.
      inEnvironment: (entry) =>
        Effect.gen(function* () {
          for (const pid of yield* fs.readDirectory("/proc")) {
            const mine = /^[0-9]/.test(pid) && pid !== `${process.pid}` ? yield* environ(pid) : new Uint8Array();
            if (Buffer.concat([Buffer.of(0), mine]).includes(`\0${entry}\0`)) {
              return true;
            }
          }
          return false;
        }).pipe(Effect.orElseSucceed(() => false)),
      alive,
    });
  }),
);
