import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { Config, Effect, Layer } from "effect";
import { whichFrom } from "../which.ts";

// command -v on Linux and macOS: PATH split on ":", an empty entry the current
// folder, and a file this process may execute.
export const WhichPosix = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Config.String("PATH").pipe(Config.withDefault(""));
    return whichFrom({
      dirs: path.split(":").map((dir) => dir || "."),
      names: (command) => [command],
      join: (dir, name) => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`),
      hasFolder: (command) => command.includes("/"),
      runs: (file) =>
        Effect.tryPromise(() => access(file, constants.X_OK)).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
    });
  }),
);
