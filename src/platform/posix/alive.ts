import { Effect } from "effect";

// kill -0 PID: true when this process may signal it. Another user's process,
// like one that is gone, is not.
export const alive = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
