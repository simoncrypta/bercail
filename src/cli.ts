import { Command } from "effect/cli";
import { version } from "./commands/version.ts";

// The commands ported from bash: bin/bercail forwards these and runs the rest.
export const bercail = Command.make("bercail").pipe(
  Command.withDescription("bercail's compiled commands"),
  Command.withSubcommands([version]),
);
