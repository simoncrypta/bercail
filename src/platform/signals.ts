// A worker's own trap for SIGINT, SIGTERM and SIGHUP, in place of the runtime's,
// which interrupts the main fiber on the first two and leaves SIGHUP to Node's
// default, an exit: bash's trap ... TERM INT HUP. The runtime's listeners come
// back when the scope closes.
import { Effect } from "effect";

const TRAPPED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export const trapSignals = (handler: (signal: NodeJS.Signals) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const saved = TRAPPED.map((name) => [name, process.listeners(name)] as const);
      for (const name of TRAPPED) {
        process.removeAllListeners(name);
        process.on(name, handler);
      }
      return saved;
    }),
    (saved) =>
      Effect.sync(() => {
        for (const [name, listeners] of saved) {
          process.removeAllListeners(name);
          for (const listener of listeners) {
            process.on(name, listener);
          }
        }
      }),
  );

// Back to what a signal does to a program that never asked: it ends at once.
export const untrapSignals = Effect.sync(() => {
  for (const name of TRAPPED) {
    process.removeAllListeners(name);
  }
});

// kill -SIGNAL -- -PID: the process group PID leads, gone or not.
export const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone already.
  }
};

// Until the scope closes, SIGINT or SIGTERM kills the group GROUP gives at once.
// The runtime's interrupt gives a child time to end, and whoever sent the signal
// may kill bercail before that is over. One listener for them all: Node warns of a
// leak past ten.
const groups = new Set<() => number | undefined>();
const killGroups = () => {
  for (const group of groups) {
    const pid = group();
    if (pid !== undefined) {
      signalGroup(pid, "SIGKILL");
    }
  }
};
export const killOnSignal = (group: () => number | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      if (groups.size === 0) {
        process.on("SIGINT", killGroups).on("SIGTERM", killGroups);
      }
      groups.add(group);
    }),
    () =>
      Effect.sync(() => {
        groups.delete(group);
        if (groups.size === 0) {
          process.off("SIGINT", killGroups).off("SIGTERM", killGroups);
        }
      }),
  );
