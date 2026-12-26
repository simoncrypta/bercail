import { spawn } from "node:child_process";
import { Effect } from "effect";
import { ownArgv } from "./routineLaunch.ts";

export interface Observation {
  readonly state: string;
  readonly flock?: string;
  readonly root?: string;
  readonly argv: ReadonlyArray<string>;
  readonly record: object;
}

// Interrupting a promise leaves a pending native open holding Node alive.
// Give the recorder its own process and a private channel, not more argv.
export const sendTiming = (request: Observation) =>
  Effect.callback<void>((resume) => {
    const [node, ...entry] = ownArgv();
    const child = spawn(node, [...entry, "--heavy-recorder"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const done = () => resume(Effect.void);
    child.on("error", done);
    child.once("exit", done);
    child.send(request);
    return Effect.sync(() => {
      child.kill("SIGKILL");
      child.unref();
      child.channel?.unref();
    });
  }).pipe(Effect.timeout(1000), Effect.interruptible, Effect.ignoreCause);
