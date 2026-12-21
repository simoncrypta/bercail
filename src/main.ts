// The compiled bercail: packaging/build.sh bundles it into one script and
// builds it into a Node single executable per OS, with Node's services and
// the capabilities of the platform it runs on.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Stdio } from "effect";
import { InterruptOnChildSigint } from "./git.ts";
import { platformLayer } from "./platform/layer.ts";
import { detect } from "./platform/Platform.ts";
import { runCli } from "./usage.ts";

Stdio.Stdio.use(({ args }) => Effect.flatMap(args, runCli)).pipe(
  // A git that SIGINT killed interrupts bercail, as it would a shell script.
  Effect.provideService(InterruptOnChildSigint, true),
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);
