// lib/scratch.sh still runs scratch; these are the checks it asks for.
import { Console, Effect, Option, Pull, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { Processes } from "../platform/capabilities.ts";
import { eachOld, ended } from "../scratch.ts";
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

// Prints each free entry with a NUL after it: Bash removes only what it reads
// whole, so a look that fails or stops keeps the rest. It looks at the next one
// only once Bash answers with a line that it is done with this one: a mount made
// during a long rm must count. When stdin ends, so does the list.
const oldCommand = Command.make(
  "old",
  { root: Argument.String("root"), days: Argument.Int("days") },
  ({ root, days }) =>
    Effect.gen(function* () {
      if (root.includes("\uFFFD")) {
        yield* Console.error(`error: the temp dir's path is not UTF-8, so its entries stay: ${root}`);
        return yield* new Failed();
      }
      const held = yield* (yield* Processes).held.pipe(
        failAs("error: cannot tell what processes hold, so the temp dir's entries stay"),
      );
      const stdio = yield* Stdio.Stdio;
      const answer = yield* Stream.toPull(stdio.stdin);
      yield* eachOld(root, days, held, (path) =>
        Stream.run(Stream.make(Buffer.from(`${path}\0`, "latin1")), stdio.stdout({ endOnDone: false })).pipe(
          Effect.andThen(answer),
        ),
      ).pipe(
        Pull.catchDone(() => Effect.void),
        failAs("error: cannot tell which of the temp dir's entries may go, so the rest stay"),
      );
    }).pipe(Effect.scoped),
);

export const scratchCommand = Command.make("scratch").pipe(
  Command.withDescription("The checks scratch makes before it removes something"),
  Command.withSubcommands([endedCommand, oldCommand]),
);
