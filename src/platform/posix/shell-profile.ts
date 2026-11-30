import { homedir } from "node:os";
import { posix } from "node:path";
import { Config, Effect, Layer } from "effect";
import { ShellProfile } from "../capabilities.ts";

// shell_rc_for (lib/detect.sh): the rc file of $SHELL.
export const ShellProfilePosix = Layer.effect(
  ShellProfile,
  Effect.gen(function* () {
    const home = yield* Config.String("HOME").pipe(Config.withDefault(homedir()));
    const shell = posix.basename(yield* Config.String("SHELL").pipe(Config.withDefault("/bin/bash")));
    return ShellProfile.of({ rcFile: Effect.succeed(posix.join(home, `.${shell}rc`)) });
  }),
);
