import { spawn } from "node:child_process";
import { Effect } from "effect";
import type { classify } from "../heavyClass.ts";
import { ownArgv } from "./routineLaunch.ts";

type Job = Effect.Success<ReturnType<typeof classify>>;
export type Observation =
  | {
      readonly root?: string;
      readonly argv: ReadonlyArray<string>;
      readonly state: string;
      readonly agentSkills?: string;
    }
  | { readonly state: string; readonly flock?: string; readonly record: object };

// Interrupting a promise leaves a pending native open holding Node alive.
// Give the recorder its own process and a private channel, not more argv.
export const sendTiming = (request: Observation) =>
  Effect.callback<Job | undefined>((resume) => {
    const [node, ...entry] = ownArgv();
    const child = spawn(node, [...entry, "--heavy-recorder"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const done = () => resume(Effect.undefined);
    child.once("message", (job: Job) => resume(Effect.succeed(job)));
    child.on("error", done);
    child.once("close", done);
    child.send(request);
    return Effect.sync(() => {
      child.kill("SIGKILL");
      child.unref();
      child.channel?.unref();
    });
  }).pipe(
    Effect.timeout(5000),
    Effect.interruptible,
    Effect.catchCause(() => Effect.undefined),
  );
