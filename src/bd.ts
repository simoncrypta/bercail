// bd 1.4 waits 30s for maintenance, past our read deadline. Give it half a
// second per attempt. Never replay a timeout or a possibly completed write.
import { Effect, Schedule } from "effect";
import type { RunError } from "./exec.ts";
import { at, jsonOf } from "./json.ts";
import type { ProcResult } from "./platform/capabilities.ts";

// A narrow COLUMNS clips sql-server from ps output. bd 1.4 then mistakes
// its live Dolt PID for a reused one and removes the pid and port files.
export const bdEnv = { COLUMNS: "32768" };
export const readEnv = { ...bdEnv, BEADS_GATE_WAIT_TIMEOUT: "500ms" };

// An inherited BD_ALLOW_MIGRATE can authorize a one-way store migration.
export const bdChildEnv = (vars: Readonly<Record<string, string>>, settings = bdEnv) => ({
  ...Object.fromEntries(Object.entries(vars).filter(([key]) => !key.startsWith("BD_"))),
  ...settings,
});

export const isBdRead = (args: ReadonlyArray<string>) =>
  ["show", "list", "blocked", "ready", "export"].includes(args[0]) || (args[0] === "comments" && args[1] !== "add");

export const bdProblem = (raw: unknown, stderr: string, status: number) => {
  const error = at(raw, "error");
  return (typeof error === "string" && error) || stderr.trim() || (status ? `status ${status}` : "invalid answer");
};

const busy = (status: number | null, stdout = "", stderr = "") =>
  Effect.gen(function* () {
    if (status !== 1) {
      return false;
    }
    const error = at(yield* jsonOf(stdout), "error");
    return (
      (typeof error === "string" && error.includes("workspace gate busy")) || stderr.includes("workspace gate busy")
    );
  });

// Proc returns a nonzero status, while the exec and Shep runners fail with it.
const gate = { schedule: Schedule.spaced(500), times: 9 };
export const repeatBdRead = <E, R>(read: Effect.Effect<ProcResult, E, R>) =>
  Effect.repeat(read, { ...gate, while: (r) => busy(r.exitCode, r.stdout, r.stderr) });
export const retryBdRead =
  (args: ReadonlyArray<string>, tries = 10) =>
  <R>(run: Effect.Effect<string, RunError, R>) =>
    isBdRead(args)
      ? Effect.retry(run, {
          schedule: gate.schedule,
          times: tries - 1,
          while: (e) => busy(e.status, e.stdout, e.stderr),
        })
      : run;
