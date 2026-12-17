// The compiled bercail: packaging/build.sh bundles it into one script and
// builds it into a Node single executable per OS, with Node's services and
// the capabilities of the platform it runs on.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "./cli.ts";
import { InterruptOnChildSigint } from "./git.ts";
import { platformLayer } from "./platform/layer.ts";
import { detect } from "./platform/Platform.ts";
import { usageContract } from "./usage.ts";

bercail.pipe(
  Command.run({ version: manifest.version }),
  usageContract,
  // A git that SIGINT killed interrupts bercail, as it would a shell script.
  Effect.provideService(InterruptOnChildSigint, true),
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);
