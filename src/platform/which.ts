import { Effect, FileSystem, Layer } from "effect";
import { Which } from "./capabilities.ts";

// An external command's lookup on PATH, as `command -v` finds a program file
// (not a builtin or function): each dir in order, each name the command may
// have there (Windows adds PATHEXT), the first file that RUNS. A command with
// a folder in it is looked at where it says.
export const whichFrom = (options: {
  readonly dirs: ReadonlyArray<string>;
  readonly names: (command: string) => ReadonlyArray<string>;
  readonly join: (dir: string, name: string) => string;
  readonly hasFolder: (command: string) => boolean;
  readonly runs: (path: string) => Effect.Effect<boolean>;
}) =>
  Layer.effect(
    Which,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const isFile = (path: string) =>
        fs.stat(path).pipe(
          Effect.map((info) => info.type === "File"),
          Effect.orElseSucceed(() => false),
        );
      return Which.of({
        find: (command) =>
          Effect.findFirst(
            options.hasFolder(command)
              ? options.names(command)
              : options.dirs.flatMap((dir) => options.names(command).map((name) => options.join(dir, name))),
            (path) => isFile(path).pipe(Effect.flatMap((file) => (file ? options.runs(path) : Effect.succeed(false)))),
          ),
      });
    }),
  );
