// lib/catch-up.sh still runs catch-up; this is the check it asks for.
import { Argument, Command } from "effect/cli";
import { checkHistory } from "../catchUp.ts";
import { failAs } from "./failed.ts";

// Exits 0 when replaying the staged patch cannot revert trunk work, else says why it may.
const history = Command.make(
  "history",
  {
    head: Argument.String("head"),
    staged: Argument.String("staged"),
    branch: Argument.String("branch"),
  },
  ({ head, staged, branch }) => checkHistory(head, staged, branch).pipe(failAs("error: catch-up")),
);

export const catchUpCommand = Command.make("catch-up").pipe(
  Command.withDescription("The check of catch-up's staged patch"),
  Command.withSubcommands([history]),
);
