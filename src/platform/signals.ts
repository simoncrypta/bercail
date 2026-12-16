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

// kill -SIGNAL -- -PID: the process group PID leads, gone or not.
export const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone already.
  }
};
