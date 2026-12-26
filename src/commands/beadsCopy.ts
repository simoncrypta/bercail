// bercail beads-copy REPO OWNER/NAME: the daily copy of a repo's beads.
import { Argument, Command } from "effect/cli";
import { beadsCopy } from "../beadsCopy.ts";
import { failAs } from "./failed.ts";

const repo = Argument.String("repo");
const target = Argument.String("owner/name").pipe(
  Argument.filter(
    (name) => /^[\w.-]+\/[\w.-]+$/.test(name),
    () => "a GitHub repo as OWNER/NAME",
  ),
);

export const beadsCopyCommand = Command.make("beads-copy", { repo, target }, (args) =>
  beadsCopy(args.repo, args.target).pipe(failAs("error: beads-copy")),
).pipe(Command.withDescription("Push a repo's beads to one private GitHub repo, and say which copy is stale"));
