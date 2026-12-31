// bercail describe: a change's description in
// .bercail/description.md, checked against the staged tree it was stamped for,
// and printed for git and the forges.
import { Buffer } from "node:buffer";
import { unlink } from "node:fs/promises";
import { Console, Effect, Exit, FileSystem, Predicate, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { changeLine, DESC_FILE, descState, descTemplate, policyAt, printed, stamp } from "../describe.ts";
import { gitOut, OptionalLocks } from "../git.ts";
import { compact, messageOf } from "../json.ts";
import { ExitWith, Failed } from "./failed.ts";

const fail = (message: string) =>
  (message === "" ? Effect.void : Console.error(`bercail describe: ${message}`)).pipe(
    Effect.andThen(Effect.fail(new Failed())),
  );

type Sub = "check" | "stamp" | "template" | "title" | "body" | "commit";
interface Options {
  readonly dir: string;
  readonly json?: boolean;
  readonly reviewer?: string;
  readonly since?: string;
  readonly out?: string;
}

const dir = Argument.String("dir").pipe(Argument.withDefault("."));
const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON"));
const out = Flag.String("out").pipe(
  Flag.filter(
    (file) => file !== "",
    () => "a file to write the text to",
  ),
  Flag.withDefault(""),
  Flag.withDescription("Write here instead of stdout. A refusal removes this file."),
);
const message = {
  dir,
  out,
  reviewer: Flag.String("reviewed-by").pipe(
    Flag.filter(
      (name) => name !== "" && !name.includes("\n"),
      () => "the reviewer's name",
    ),
    Flag.withDefault(""),
    Flag.withDescription("Name the reviewer in the provenance line"),
  ),
  since: Flag.String("checkpoints").pipe(
    Flag.filter(
      (base) => base !== "",
      () => "a base ref, as in --checkpoints origin/main",
    ),
    Flag.withDefault(""),
    Flag.withDescription("Include Entire-Checkpoint trailers since this base ref"),
  ),
};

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
const run =
  (sub: Sub) =>
  ({ dir, json, out = "", reviewer = "", since = "" }: Options) =>
    Effect.gen(function* () {
      // Once the options read well, a refusal leaves no file, so no older text ships.
      const fs = yield* FileSystem.FileSystem;
      if (out !== "") {
        const kept = yield* unlinkIfThere(out);
        if (kept !== undefined) {
          return yield* fail(kept);
        }
      }
      const top = yield* gitOut(["-C", dir, "rev-parse", "--show-toplevel"], { quiet: true });
      if (!top.ok) {
        return yield* fail(`${dir} is not a git checkout`);
      }
      const root = top.out;
      if (sub === "title" || sub === "body" || sub === "commit") {
        const print = (write: (text: string) => Effect.Effect<void, Failed>) =>
          Effect.gen(function* () {
            const result = yield* printed(sub, root, reviewer, since);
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
        if (out === "") {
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
          json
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
      if (json) {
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
    );

export const describeCommand = Command.make("describe").pipe(
  Command.withDescription("A change's description: check, stamp, template, title, body and commit"),
  Command.withSubcommands([
    Command.make("check", { dir, json }, run("check")).pipe(
      Command.withDescription("Check .bercail/description.md, size, stakes and base changes"),
    ),
    Command.make("stamp", { dir }, run("stamp")).pipe(
      Command.withDescription("Stamp the staged tree into the description"),
    ),
    Command.make("template", { dir, json }, run("template")).pipe(Command.withDescription("The repo's PR template")),
    Command.make("title", { dir, out }, run("title")).pipe(Command.withDescription("The commit subject")),
    Command.make("body", message, run("body")).pipe(Command.withDescription("The body with its provenance")),
    Command.make("commit", message, run("commit")).pipe(
      Command.withDescription("Print the message. Direct commits awaiting review need --reviewed-by."),
    ),
  ]),
);
