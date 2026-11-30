import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import manifest from "../../manifest.json" with { type: "json" };
import { Platform } from "../platform/Platform.ts";

export const version = Command.make("version", {}, () =>
  Effect.gen(function* () {
    const platform = yield* Platform;
    yield* Console.log(`bercail ${manifest.version} ${platform.target}`);
  }),
).pipe(Command.withDescription("Print bercail's version and the build it runs (os-arch)"));
