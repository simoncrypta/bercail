// lib/scratch.sh still runs scratch; these are the checks it asks for.
import { Console, Effect, Option } from "effect";
import { Argument, Command } from "effect/cli";
import { Processes } from "../platform/capabilities.ts";
import { ended } from "../scratch.ts";
import { Failed, failAs } from "./failed.ts";

// Prints one pid a line. Bash removes only a folder whose pid it reads here,
// so a check that fails, or never ran, keeps them all.
const endedCommand = Command.make(
  "ended",
  {
    root: Argument.String("root"),
    caller: Argument.Int("caller-pid"),
    pid: Argument.String("pid").pipe(Argument.optional),
  },
  ({ root, caller, pid }) =>
    Effect.gen(function* () {
      // Node decoded argv: a root that is not UTF-8 would read as another folder's name.
      if (root.includes("�")) {
        yield* Console.error(`error: the scratch root's path is not UTF-8, so its folders stay: ${root}`);
        return yield* new Failed();
      }
      const pids = yield* ended(root, caller, Option.getOrUndefined(pid)).pipe(
        failAs(`error: cannot tell which scratch folders under ${root} have ended`),
      );
      yield* Effect.forEach(pids, (one) => Console.log(one));
    }),
);

// Prints one file a line. Bash clears nothing from the temp dir without them.
const heldCommand = Command.make("held", {}, () =>
  Effect.gen(function* () {
    const held = yield* (yield* Processes).held.pipe(
      failAs("error: cannot tell what processes hold, so the temp dir's entries stay"),
    );
    yield* Console.log([...held].join("\n"));
  }),
);

export const scratchCommand = Command.make("scratch").pipe(
  Command.withDescription("The checks scratch makes before it removes a folder"),
  Command.withSubcommands([endedCommand, heldCommand]),
);
