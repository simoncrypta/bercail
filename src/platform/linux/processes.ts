import { Effect, FileSystem, Layer } from "effect";
import { Processes } from "../capabilities.ts";

// /proc/<pid>/stat's fields after the command, whose name may hold spaces and
// parentheses: the state is field 3, so field n is at n - 3.
const field = (stat: string, n: number) => stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[n - 3];

export const ProcessesLinux = Layer.effect(
  Processes,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stat = (pid: number) => fs.readFileString(`/proc/${pid}/stat`);
    return Processes.of({
      startTicks: (pid) => Effect.map(stat(pid), (text) => field(text, 22)),
      parent: (pid) => Effect.map(stat(pid), (text) => Number(field(text, 4))),
      // An upgrade that removes the binary under a running process leaves its
      // exe link reading "…/pi (deleted)"; it is still that program.
      exe: (pid) => Effect.map(fs.readLink(`/proc/${pid}/exe`), (path) => path.replace(/ \(deleted\)$/, "")),
      cwd: (pid) => fs.realPath(`/proc/${pid}/cwd`),
    });
  }),
);
