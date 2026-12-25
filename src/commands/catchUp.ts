// lib/catch-up.sh still runs catch-up; these are the checks it asks for.
import { Buffer } from "node:buffer";
import { Effect, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { continuesLanded, undoneByDescribed } from "../catchUp.ts";
import { Failed } from "./failed.ts";

// Exits 0 when the described patch undoes no trunk commit, else names each file and why.
const described = Command.make(
  "described",
  {
    head: Argument.String("head"),
    base: Argument.String("base"),
    staged: Argument.String("staged"),
    branch: Argument.String("branch"),
    missed: Argument.String("missed"),
  },
  (range) =>
    Effect.gen(function* () {
      const reasons = yield* undoneByDescribed(range);
      if (reasons?.size === 0) {
        return;
      }
      // Bytes, as the patch has them: 120 of a line can end inside a character.
      const said = [...(reasons ?? [])].map(([path, why]) => `catch-up: ${path}: ${why.slice(0, 120)}\n`).join("");
      const stdio = yield* Stdio.Stdio;
      yield* Stream.run(Stream.make(Buffer.from(said, "latin1")), stdio.stderr({ endOnDone: false }));
      return yield* new Failed();
    }),
);

// Exits 0 when the patch only goes on with what the commit at HEAD did.
const continuation = Command.make(
  "continuation",
  {
    head: Argument.String("head"),
    base: Argument.String("base"),
    staged: Argument.String("staged"),
    branch: Argument.String("branch"),
  },
  (range) =>
    continuesLanded(range).pipe(Effect.flatMap((goesOn) => (goesOn ? Effect.void : Effect.fail(new Failed())))),
);

export const catchUpCommand = Command.make("catch-up").pipe(
  Command.withDescription("The checks of catch-up's staged patch"),
  Command.withSubcommands([continuation, described]),
);
