// bercail routine start, and the restart an update makes: the scheduler
// (src/routineSchedule.ts) as the hidden hc terminal bercail-routines. The desk
// mod starts it the same way (bercail/mods/bercail-desk/main.js).
import { Console, Effect, Option } from "effect";
import { coreResumes, hc, hcQuiet } from "./herdr.ts";
import { at, jsonOf } from "./json.ts";
import { Env } from "./platform/capabilities.ts";
import { configValue, UserConfig } from "./platform/config.ts";
import { out } from "./routineList.ts";

const LOOP = "bercail-routines";

// [herdr] backend, whose loop is the one, or "" for this machine's.
const loopMachine = Effect.map(
  UserConfig,
  ({ records }) =>
    configValue(
      Option.getOrElse(records, () => []),
      ["herdr"],
      "backend",
    ) ?? "",
);

// The address of the loop's live terminal on MACHINE, or none.
const liveLoop = (machine: string) =>
  Effect.gen(function* () {
    const said = yield* hcQuiet(["ls", "--json"]);
    const terminals = said.exitCode === 0 ? at(yield* jsonOf(said.stdout), "terminals") : undefined;
    return (Array.isArray(terminals) ? terminals : [])
      .filter((t) => at(t, "name") === LOOP && at(t, "state") === "live")
      .map((t) => at(t, "address"))
      .filter((address) => typeof address === "string")
      .find((address) => (machine === "" ? !address.includes("/") : address.startsWith(`${machine}/`)));
  });

// Run COMMAND as the loop on MACHINE unless one is live there: hc's exit status.
// Kept only where that core resumes it, so Herdr brings it back after a reboot. An
// older core would bring back a bare shell under its name, which every start takes
// for the loop.
const start = (machine: string, command: string) =>
  Effect.gen(function* () {
    if ((yield* liveLoop(machine)) !== undefined) {
      return 0;
    }
    const keep = (yield* coreResumes(machine)) ? ["--keep"] : [];
    const on = machine === "" ? [] : ["--on", machine];
    const run = ["run", "--bg", "--no-parent", "--no-notify", "--rm", ...keep, ...on, "--name", LOOP];
    const { exitCode } = yield* hc([...run, "--label", "bercail.role=routines", "bash", "-lc", command]);
    if (exitCode === 127) {
      yield* Console.error(`error: ${(yield* (yield* Env).vars).HC_BIN || "hc"}: command not found`);
    }
    return exitCode;
  });

// start: hc's exit status, 0 when a loop is live already.
export const routineStart = (command: string) =>
  Effect.gen(function* () {
    const status = yield* start(yield* loopMachine, command);
    if (status === 0) {
      yield* out(`the routine loop runs as hc terminal ${LOOP}\n`);
    }
    return status;
  });

// A live loop keeps running the bercail it started with. After an update, end
// it and start the new one; the runs it started keep going. None live: none
// starts, as with the notify follower.
export const routineRestart = (command: string) =>
  Effect.gen(function* () {
    const machine = yield* loopMachine;
    const address = yield* liveLoop(machine);
    if (address === undefined) {
      return;
    }
    yield* hcQuiet(["kill", address]);
    for (let i = 0; i < 25 && (yield* liveLoop(machine)) !== undefined; i++) {
      yield* Effect.sleep("200 millis");
    }
    if ((yield* liveLoop(machine)) !== undefined || (yield* start(machine, command)) !== 0) {
      yield* Console.error(`could not restart the routine loop; run: hc kill ${address}, then bercail routine start`);
    } else {
      yield* out(`restarted the routine loop (hc terminal ${LOOP})\n`);
    }
  });
