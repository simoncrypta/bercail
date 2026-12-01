import { Command } from "effect/cli";
import { doctor } from "./commands/doctor.ts";
import { jobCommand } from "./commands/job.ts";
import { notifyCommand } from "./commands/notify.ts";
import { shepCommand } from "./commands/shep.ts";
import { version } from "./commands/version.ts";

// The commands ported from bash: bin/bercail forwards these and runs the rest.
export const bercail = Command.make("bercail").pipe(
  Command.withDescription("bercail's compiled commands"),
  Command.withSubcommands([version, doctor, jobCommand, notifyCommand, shepCommand]),
);
