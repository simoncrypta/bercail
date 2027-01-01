// bercail catch-up: a desk with one staged patch, fast-forwarded to its trunk.
import { Argument, Command } from "effect/cli";
import { catchUp } from "../catchUp.ts";
import { failAs } from "./failed.ts";

const worktree = Argument.String("worktree").pipe(
  Argument.filter(
    (path) => path !== "" && !path.startsWith("-"),
    () => "a worktree path",
  ),
);

export const catchUpCommand = Command.make("catch-up", { worktree }, (args) =>
  catchUp(args.worktree).pipe(failAs("error: catch-up")),
).pipe(
  Command.withShortDescription("Fast-forward a desk to its trunk, its change staged"),
  Command.withDescription(
    `An unresolved conflict leaves the desk unchanged. Follow any recovery steps printed for your checkout.
In bercail, catch-up can retry conflicts confined to tests/readers/*.reads with trunk's rows.
The checkout must include the recorder, the rows and their tests with simple names.
After the fast-forward it regenerates those rows and reports the patch as changed for a fresh review.
It retraces other staged tests only if the rest of the patch changed. Rerun /validate on the new base.`,
  ),
);
