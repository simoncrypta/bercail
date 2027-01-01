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
    `A conflict leaves the desk unchanged. Follow any recovery steps printed for your checkout.
In bercail, only a replay that changes the patch's added or removed lines retraces staged tests.
After a fast-forward, check whether additions or removals changed, then rerun /validate on the new base.`,
  ),
);
