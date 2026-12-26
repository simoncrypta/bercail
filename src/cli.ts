import { Command } from "effect/cli";
import { beadsCopyCommand } from "./commands/beadsCopy.ts";
import { bstackCommand } from "./commands/bstack.ts";
import { catchUpCommand } from "./commands/catchUp.ts";
import { cleanupCommand } from "./commands/cleanup.ts";
import { configCommand } from "./commands/config.ts";
import { deskCommand } from "./commands/desk.ts";
import { describeCommand } from "./commands/describe.ts";
import { doctor } from "./commands/doctor.ts";
import { heavyCommand } from "./commands/heavy.ts";
import { install } from "./commands/install.ts";
import { jobCommand } from "./commands/job.ts";
import { landCommand } from "./commands/land.ts";
import { notifyCommand } from "./commands/notify.ts";
import { policyCommand } from "./commands/policy.ts";
import { reviewPrCommand } from "./commands/reviewPr.ts";
import { rootCommand } from "./commands/root.ts";
import { routineCommand } from "./commands/routine.ts";
import { scratchCommand } from "./commands/scratch.ts";
import { shepCommand } from "./commands/shep.ts";
import { siblingCommand } from "./commands/sibling.ts";
import { todoCommand } from "./commands/todo.ts";
import { toolCommand } from "./commands/tool.ts";
import { version } from "./commands/version.ts";
import { webCommand } from "./commands/web.ts";

// The commands ported from bash: bin/bercail forwards these and runs the rest.
export const bercail = Command.make("bercail").pipe(
  Command.withDescription("bercail's compiled commands"),
  Command.withSubcommands([
    version,
    doctor,
    install,
    beadsCopyCommand,
    bstackCommand,
    catchUpCommand,
    cleanupCommand,
    configCommand,
    deskCommand,
    describeCommand,
    heavyCommand,
    jobCommand,
    landCommand,
    notifyCommand,
    policyCommand,
    reviewPrCommand,
    rootCommand,
    routineCommand,
    scratchCommand,
    shepCommand,
    siblingCommand,
    todoCommand,
    toolCommand,
    webCommand,
  ]),
);
