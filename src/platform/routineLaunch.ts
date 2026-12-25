import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants, openSync, writeFileSync } from "node:fs";
import { isSea } from "node:sea";
import { Effect } from "effect";
import { failed } from "../routineList.ts";

// Don't let a FIFO in place of loop.log hang the scheduler on open.
const append = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NONBLOCK;

// Only the source and the bundle need a script argument. A SEA is its own entry point.
export const ownArgv = () => (isSea() ? [process.execPath] : [process.execPath, process.argv[1]]);

// A restart can interrupt the tick, but not the handoff or the run it started.
export const routineLaunch = (lib: string, name: string, slot: number, log: string, line: string) =>
  Effect.tryPromise({
    try: async () => {
      const fd = openSync(log, append);
      try {
        writeFileSync(fd, line);
        const [node, ...entry] = ownArgv();
        const child = spawn(node, [...entry, "routine", "run", "--", lib, name, String(slot)], {
          detached: true,
          stdio: ["ignore", fd, fd],
        });
        await once(child, "spawn");
        child.unref();
      } finally {
        closeSync(fd);
      }
    },
    catch: (cause) => failed(`routine ${name}: cannot start its run: ${String(cause)}`),
  }).pipe(Effect.uninterruptible);
