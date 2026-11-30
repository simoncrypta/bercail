// The compiled bercail: `bun build --compile` starts here (packaging/build.sh),
// with Bun's services and the capabilities of the platform it runs on.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "./cli.ts";
import { platformLayer } from "./platform/layer.ts";
import { detect } from "./platform/Platform.ts";

bercail.pipe(
  Command.run({ version: manifest.version }),
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer))),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
);
