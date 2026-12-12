// bercail describe check, stamp and template (lib/describe.sh's cmd_describe
// for these three): a change's description in .bercail/description.md, checked
// against the staged tree it was stamped for. title, body and commit are still
// bash's. bin/bercail passes the words after --.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { changeLine, DESC_FILE, descState, descTemplate, policyAt, stamp } from "../describe.ts";
import { gitOut, OptionalLocks } from "../git.ts";
import { compact } from "../json.ts";
import { ExitWith, Failed } from "./failed.ts";

const fail = (message: string) =>
  (message === "" ? Effect.void : Console.error(`bercail describe: ${message}`)).pipe(
    Effect.andThen(Effect.fail(new Failed())),
  );

type Parsed = { readonly error: string } | { readonly json: boolean; readonly dir: string };

// cmd_describe's options, read in its order: the first bad one is the error.
const parse = (words: ReadonlyArray<string>): Parsed => {
  let json = false;
  let dir = ".";
  let out = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const value = words[i + 1] ?? "";
    if (word === "--json") {
      json = true;
    } else if (word === "--reviewed-by") {
      if (value === "" || value.includes("\n")) {
        return { error: "--reviewed-by takes the reviewer's name" };
      }
      i++;
    } else if (word === "--checkpoints") {
      if (value === "") {
        return { error: "--checkpoints takes the base ref, as in --checkpoints origin/main" };
      }
      i++;
    } else if (word === "--out") {
      if (value === "") {
        return { error: "--out takes the file to write the text to" };
      }
      out = value;
      i++;
    } else if (word.startsWith("-")) {
      return { error: `unknown option: ${word}` };
    } else {
      dir = word;
    }
  }
  if (out !== "") {
    return { error: "--out goes with title, body or commit" };
  }
  return { json, dir: dir === "" ? "." : dir };
};

const words = Argument.String("word").pipe(Argument.variadic());

// The checkout's top, then SUB's run with no optional git locks: no index refresh,
// so describe commit | git commit -F - finds the index free.
const run = (sub: "check" | "stamp" | "template") =>
  Command.make(sub, { words }, ({ words }) =>
    Effect.gen(function* () {
      const parsed = parse(words);
      if ("error" in parsed) {
        return yield* fail(parsed.error);
      }
      const top = yield* gitOut(["-C", parsed.dir, "rev-parse", "--show-toplevel"], { quiet: true });
      if (!top.ok) {
        return yield* fail(`${parsed.dir} is not a git checkout`);
      }
      const root = top.out;
      if (sub === "template") {
        const picked = yield* descTemplate(root, yield* policyAt(root));
        if ("error" in picked) {
          return yield* fail(picked.error);
        }
        const { template, choices } = picked.pick;
        yield* Console.log(
          parsed.json
            ? compact(picked.pick)
            : template !== null
              ? template
              : choices.length > 0
                ? `pick one: ${choices.join(", ")}`
                : "none",
        );
        if (picked.status !== 0) {
          return yield* new ExitWith({ code: picked.status });
        }
        return;
      }
      if (sub === "stamp") {
        const stamped = yield* stamp(root);
        if ("error" in stamped) {
          return yield* stamped.code === undefined ? fail(stamped.error) : new ExitWith({ code: stamped.code });
        }
        for (const line of stamped.lines) {
          yield* Console.log(line);
        }
        return;
      }
      const read = yield* descState(root);
      if ("error" in read) {
        return yield* fail(read.error);
      }
      const { state } = read;
      if (parsed.json) {
        yield* Console.log(compact(state));
      } else {
        for (const line of [...state.fails.map((f) => `fail: ${f}`), ...state.warns.map((w) => `warn: ${w}`)]) {
          yield* Console.error(line);
        }
        if (state.fails.length === 0) {
          yield* Console.log(
            `ok ${DESC_FILE}: ${state.style ?? ""} style, tree ${(state.tree ?? "null").slice(0, 12)}`,
          );
          yield* Console.log(`the change: ${changeLine(state.change)}`);
        }
      }
      if (state.fails.length > 0) {
        return yield* new Failed();
      }
    }).pipe(Effect.provideService(OptionalLocks, false)),
  );

export const describeCommand = Command.make("describe").pipe(
  Command.withDescription("A change's description: check, stamp and template (title, body and commit are bash's)"),
  Command.withSubcommands([
    run("check").pipe(Command.withDescription("Check .bercail/description.md: [--json] [dir]")),
    run("stamp").pipe(Command.withDescription("Stamp the staged tree into the description: [dir]")),
    run("template").pipe(Command.withDescription("The repo's PR template: [--json] [dir]")),
  ]),
);
