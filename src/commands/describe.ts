// bercail describe (lib/describe.sh's cmd_describe): a change's description in
// .bercail/description.md, checked against the staged tree it was stamped for,
// and printed for git and the forges. bin/bercail passes the words after --.
import { Buffer } from "node:buffer";
import { unlink } from "node:fs/promises";
import { Console, Effect, Exit, FileSystem, Predicate, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { changeLine, DESC_FILE, descState, descTemplate, policyAt, printed, stamp } from "../describe.ts";
import { gitOut, OptionalLocks } from "../git.ts";
import { compact, messageOf } from "../json.ts";
import { ExitWith, Failed, usage } from "./failed.ts";

const fail = (message: string) =>
  (message === "" ? Effect.void : Console.error(`bercail describe: ${message}`)).pipe(
    Effect.andThen(Effect.fail(new Failed())),
  );

type Sub = "check" | "stamp" | "template" | "title" | "body" | "commit";
type Parsed =
  | { readonly error: string }
  | {
      readonly json: boolean;
      readonly dir: string;
      readonly reviewer: string;
      readonly since: string;
      readonly out: string;
    };

// cmd_describe's options, read in its order: the first bad one is the error.
const parse = (sub: Sub, words: ReadonlyArray<string>): Parsed => {
  let json = false;
  let dir = ".";
  let out = "";
  let reviewer = "";
  let since = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const value = words[i + 1] ?? "";
    if (word === "--json") {
      json = true;
    } else if (word === "--reviewed-by") {
      if (value === "" || value.includes("\n")) {
        return { error: "--reviewed-by takes the reviewer's name" };
      }
      reviewer = value;
      i++;
    } else if (word === "--checkpoints") {
      if (value === "") {
        return { error: "--checkpoints takes the base ref, as in --checkpoints origin/main" };
      }
      since = value;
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
  if (out !== "" && (sub === "check" || sub === "stamp" || sub === "template")) {
    return { error: "--out goes with title, body or commit" };
  }
  return { json, dir: dir === "" ? "." : dir, reviewer, since, out };
};

const words = Argument.String("word").pipe(Argument.variadic());

// rm -f PATH: a file or a link goes, nothing there is fine, and a folder stays,
// with why it could not go.
const unlinkIfThere = (path: string) =>
  Effect.promise(() =>
    unlink(path).then(
      () => undefined,
      (error: unknown) => {
        const code = Predicate.hasProperty(error, "code") ? error.code : undefined;
        return code === "ENOENT"
          ? undefined
          : `cannot remove ${path}: ${code === "EISDIR" ? "Is a directory" : messageOf(error)}`;
      },
    ),
  );

// The checkout's top, then SUB's run with no optional git locks: no index refresh,
// so describe commit | git commit -F - finds the index free.
const run = (sub: Sub) =>
  Command.make(sub, { words }, ({ words }) =>
    Effect.gen(function* () {
      const parsed = parse(sub, words);
      if ("error" in parsed) {
        return yield* usage(`bercail describe: ${parsed.error}`);
      }
      // Once the options read well, a refusal leaves no file, so no older text ships.
      const fs = yield* FileSystem.FileSystem;
      if (parsed.out !== "") {
        const kept = yield* unlinkIfThere(parsed.out);
        if (kept !== undefined) {
          return yield* fail(kept);
        }
      }
      const top = yield* gitOut(["-C", parsed.dir, "rev-parse", "--show-toplevel"], { quiet: true });
      if (!top.ok) {
        return yield* fail(`${parsed.dir} is not a git checkout`);
      }
      const root = top.out;
      if (sub === "title" || sub === "body" || sub === "commit") {
        const print = (write: (text: string) => Effect.Effect<void, Failed>) =>
          Effect.gen(function* () {
            const result = yield* printed(sub, root, parsed.reviewer, parsed.since);
            if (!("report" in result)) {
              return yield* fail(result.error);
            }
            for (const line of result.report) {
              yield* Console.error(line);
            }
            if (typeof result.text !== "string") {
              return yield* fail(result.text.error);
            }
            yield* write(result.text);
          });
        if (parsed.out === "") {
          // Through stdout's own stream, so a write that fails (a full disk, a
          // closed pipe) fails the command, as bash's printf did.
          const stdio = yield* Stdio.Stdio;
          return yield* print((text) =>
            Stream.make(Buffer.from(text)).pipe(
              Stream.run(stdio.stdout({ endOnDone: false })),
              Effect.catch((error) => fail(`cannot write the text: ${messageOf(error.cause ?? error)}`)),
            ),
          );
        }
        // The text as a file, for a forge's --body-file or git commit -F, in any
        // shell. Opened once, before the check reads the checkout, as bash's
        // redirection was (a file inside it counts as a change, or as a
        // template), and written through that same handle. Whatever stops the
        // print after that, a refusal or a fault, removes it.
        const out = parsed.out;
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fs
              .open(out, { flag: "w" })
              .pipe(Effect.catch((error) => fail(`cannot write ${out}: ${error.message}`)));
            yield* print((text) =>
              file
                .writeAll(Buffer.from(text))
                .pipe(Effect.catch((error) => fail(`cannot write ${out}: ${error.message}`))),
            );
          }),
        ).pipe(
          // Removed when it can be; when it cannot, the caller hears it is still there.
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : unlinkIfThere(out).pipe(
                  Effect.flatMap((kept) =>
                    kept === undefined ? Effect.void : Console.error(`bercail describe: ${kept}`),
                  ),
                ),
          ),
        );
      }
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
    }).pipe(
      Effect.provideService(OptionalLocks, false),
      // A fault says so on stderr: stdout is the text, which a caller may pipe
      // to git commit -F -, and the runtime would print its trace there.
      Effect.catchDefect((defect) => fail(`internal error: ${messageOf(defect)}`)),
    ),
  );

export const describeCommand = Command.make("describe").pipe(
  Command.withDescription("A change's description: check, stamp, template, title, body and commit"),
  Command.withSubcommands([
    run("check").pipe(Command.withDescription("Check .bercail/description.md: [--json] [dir]")),
    run("stamp").pipe(Command.withDescription("Stamp the staged tree into the description: [dir]")),
    run("template").pipe(Command.withDescription("The repo's PR template: [--json] [dir]")),
    run("title").pipe(Command.withDescription("The commit subject: [--out FILE] [dir]")),
    run("body").pipe(
      Command.withDescription(
        "The body with its provenance: [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]",
      ),
    ),
    run("commit").pipe(
      Command.withDescription("The commit message: [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]"),
    ),
  ]),
);
