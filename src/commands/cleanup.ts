// lib/cleanup.sh still runs cleanup; these are the checks it asks for.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { archiveRefusal, worktreeRefusal } from "../cleanup.ts";
import { ExitWith } from "./failed.ts";

// A refusal exits 3: 1 is also what a program that never ran its check gives.
const refuse = (why: string | undefined) =>
  why === undefined
    ? Effect.void
    : Console.error(`error: ${why}`).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: 3 }))));

const worktree = Command.make(
  "check-worktree",
  { worktree: Argument.String("worktree"), main: Argument.String("main"), common: Argument.String("common-git-dir") },
  (a) =>
    Effect.gen(function* () {
      const why = yield* worktreeRefusal(a.worktree, a.main, a.common);
      yield* refuse(why && `refusing to clean up ${a.worktree}: ${why}`);
    }),
);

const archive = Command.make(
  "check-archive",
  { worktree: Argument.String("worktree"), dir: Argument.String("archive-dir") },
  (a) => Effect.flatMap(archiveRefusal(a.worktree, a.dir), refuse),
);

export const cleanupCommand = Command.make("cleanup").pipe(
  Command.withDescription("The checks cleanup makes before it changes anything"),
  Command.withSubcommands([worktree, archive]),
);
