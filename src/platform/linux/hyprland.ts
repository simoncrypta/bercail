import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { Config, Effect, FileSystem, Layer, Option } from "effect";
import { Hyprland } from "../capabilities.ts";

export const hyprlandWith = (systemOmarchy: Effect.Effect<boolean>) =>
  Layer.effect(
    Hyprland,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Config.String("PATH").pipe(Config.withDefault(""));
      const omarchy = yield* Config.String("OMARCHY_PATH").pipe(Config.withDefault(""));
      const matches = (name: string, directory: boolean) =>
        fs.stat(name).pipe(
          Effect.map((info) => (info.type === "Directory") === directory),
          Effect.orElseSucceed(() => false),
        );
      return Hyprland.of({
        hasOmarchy: Effect.fn(function* (home: string) {
          if ((yield* matches(`${home}/.local/share/omarchy`, true)) || (omarchy && (yield* matches(omarchy, true)))) {
            return true;
          }
          // Bash's `command -v omarchy` also succeeds for a non-executable PATH
          // entry when no executable was found. Here we only ask whether one exists.
          const entry = yield* Effect.findFirst(path.split(":"), (dir) => {
            const root = dir === "~" || dir.startsWith("~/") ? home + dir.slice(1) : dir || ".";
            return matches(`${root}/omarchy`, false);
          });
          return Option.isSome(entry) || (yield* systemOmarchy);
        }),
      });
    }),
  );

export const HyprlandLinux = hyprlandWith(
  Effect.tryPromise(() => access("/usr/share/omarchy/bin/omarchy", constants.X_OK)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  ),
);
