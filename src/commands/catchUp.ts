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
After the fast-forward it regenerates those rows. If the rest of the patch replays unchanged,
it reports "added and removed lines: rebuilt reader rows only". With no other edits, /validate
keeps the passed independent review and green GitHub run. Otherwise it retraces other staged
tests and reports "changed" for a fresh review and full run. Rerun /validate on the new base.`,
  ),
);
