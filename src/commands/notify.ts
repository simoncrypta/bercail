// bercail notify run: the desk follower (src/notify/). Shep and the desk mod
// keep one alive as the hidden hc terminal bercail-notify.
import { Effect } from "effect";
import { Command } from "effect/cli";
import { NotifyError, run } from "../notify/follow.ts";
import { failAs } from "./failed.ts";

const report = failAs("bercail notify");

const runCommand = Command.make("run", {}, () => report(run)).pipe(
  Command.withDescription("Follow the desk agents until hc's event stream ends, queueing finishes and blocks for Shep"),
);

// No op is a usage error: the keepers start `run`, the only one.
export const notifyCommand = Command.make("notify", {}, () =>
  report(Effect.fail(new NotifyError({ message: "usage: bercail notify run" }))),
).pipe(Command.withDescription("The desk follower that feeds Shep's inbox"), Command.withSubcommands([runCommand]));
