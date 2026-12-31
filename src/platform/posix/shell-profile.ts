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
    const xdg = yield* Config.String("XDG_CONFIG_HOME").pipe(Config.withDefault(`${home}/.config`));
    const rc = shell === "fish" ? `${xdg}/fish/conf.d/bercail.fish` : posix.join(home, `.${shell}rc`);
    return ShellProfile.of({ rcFile: Effect.succeed(rc) });
  }),
);
