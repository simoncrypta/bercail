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
    // The entries of PID's environment, a character a byte, and whether they are
    // all of them: an exec can deny the read or cut it short.
    const entries = (pid: string) =>
      Effect.gen(function* () {
        const line = yield* stat(Number(pid));
        // Linux sets startstack (28) after building the environment. Until then
        // even env_start == env_end (50, 51) need not mean empty.
        const [vsize, startcode, startstack, start, end] = [23, 26, 28, 50, 51].map((n) => field(line, n));
        // No address space, or a process Linux hides from us (startcode reads
        // as 1, even outside exec): the lease lock covers a managed one.
        if (end !== undefined && (vsize === "0" || startcode === "1")) {
          return { all: true, found: [] };
        }
        const text = Buffer.from(yield* fs.readFile(`/proc/${pid}/environ`)).toString("latin1");
        const all = startstack !== "0" && text.length === Number(end) - Number(start) && /(^|\0)$/.test(text);
        return { all, found: text.split("\0") };
      }).pipe(Effect.orElseSucceed(() => ({ all: false, found: [] })));
    return Processes.of({
      startTicks: (pid) => Effect.map(stat(pid), (text) => field(text, 22)),
      parent: (pid) => Effect.map(stat(pid), (text) => Number(field(text, 4))),
      // An upgrade that removes the binary under a running process leaves its
      // exe link reading "…/pi (deleted)"; it is still that program.
      exe: (pid) => Effect.map(fs.readLink(`/proc/${pid}/exe`), (path) => path.replace(/ \(deleted\)$/, "")),
      cwd: (pid) => fs.realPath(`/proc/${pid}/cwd`),
      // For doctor's scratch check, this process left out, each entry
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
      tmpdirs: (dirs, except) =>
        Effect.gen(function* () {
          const held = new Set<string>();
          if (!(yield* fs.exists("/proc/self"))) {
            return held;
          }
          const wanted = new Map(dirs.map((dir) => [Buffer.from(`TMPDIR=${dir}`).toString("latin1"), dir]));
          // The pid directory's owner: environ's can change during an exec.
          let unread = yield* Effect.filter(yield* fs.readDirectory("/proc"), (pid) =>
            /^[0-9]/.test(pid) && pid !== `${process.pid}` && pid !== `${except}`
              ? fs.stat(`/proc/${pid}`).pipe(
                  Effect.map((info) => Option.getOrUndefined(info.uid) === process.geteuid?.()),
                  Effect.orElseSucceed(() => false),
                )
              : Effect.succeed(false),
          );
          // Only the unread ones again, so an unrelated exec can finish. One
          // that still runs and stays unread may hold any of them.
          for (let attempt = 0; attempt < 3 && unread.length > 0; attempt++) {
            if (attempt > 0) {
              yield* Effect.sleep("20 millis");
            }
            unread = yield* Effect.filter(unread, (pid) =>
              Effect.gen(function* () {
                const { all, found } = yield* entries(pid);
                for (const entry of found) {
                  const dir = wanted.get(entry);
                  if (dir !== undefined) {
                    held.add(dir);
                  }
                }
                return !all && (yield* fs.exists(`/proc/${pid}`));
              }),
            );
          }
          return unread.length > 0 ? new Set(dirs) : held;
        }).pipe(Effect.orElseSucceed(() => new Set(dirs))),
      alive,
    });
  }),
);
