// lib/todo.sh forwards the words of the compiled commands and asks for
// the targets and runbook step its own commands need.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { compact, pretty } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { resolveTodo, targetLine, targetList, TodoError, todoState, todoTargets } from "../todo.ts";
import { todoClose, todoList, todoShow } from "../todoList.ts";
import { docStep, stepRef, stepRepo } from "../todoStep.ts";
import { Failed, failAs, usage } from "./failed.ts";

const say = failAs("bercail todo");

const state = Command.make("state", {}, () =>
  say(Effect.flatMap(todoState, (found) => Console.log(compact(found)))),
).pipe(Command.withDescription("Every todo target, route and the default, as JSON"));

// For todo add: the target name and the state, a NUL between them.
const resolve = Command.make(
  "resolve",
  { target: Argument.String("target"), repo: Argument.String("repo") },
  ({ target, repo }) =>
    say(
      Effect.flatMap(resolveTodo("", target, repo), ({ name, state: found }) =>
        Console.log([name, compact(found)].join("\0")),
      ),
    ),
).pipe(Command.withDescription("The target a new todo goes to"));

// lib/todo.sh has checked the words: NAME or none, and --json or none.
const target = Command.make(
  "target",
  { name: Argument.String("name"), format: Argument.String("format") },
  ({ name, format }) =>
    say(
      Effect.gen(function* () {
        const { home } = yield* Paths;
        const all = yield* todoTargets;
        if (name === "") {
          return yield* Console.log(format === "" ? targetList(all, home) : pretty(all));
        }
        const found = all.find((each) => each.name === name);
        if (found === undefined) {
          return yield* new TodoError({ message: `no todo target "${name}" (bercail todo target list)` });
        }
        yield* Console.log(format === "" ? targetLine(found, home) : pretty(found));
      }),
    ),
).pipe(Command.withDescription("One todo target, or all of them, as text or JSON"));

// bercail todo's own words, after SECONDS, the time one list gets.
const words = { seconds: Argument.Int("seconds"), words: Argument.String("word").pipe(Argument.variadic()) };

const list = Command.make("list", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    let json = false;
    let only = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      if (word === "--json") {
        json = true;
      } else if (word === "--target") {
        only = words[++i] ?? "";
      } else if (word.startsWith("--target=")) {
        only = word.slice("--target=".length);
      } else {
        return yield* usage("bercail todo: usage: bercail todo list [--target NAME] [--json]");
      }
    }
    if (!(yield* say(todoList(only, json, seconds)))) {
      return yield* new Failed();
    }
  }),
).pipe(Command.withDescription("The open todos of every target, or of one"));

const forId = (words: ReadonlyArray<string>, use: "show" | "write") => {
  let id = "";
  let target = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const named = word === "--target" ? words[++i] : /^--target=(.+)$/s.exec(word)?.[1];
    if (named) {
      // Bash captured the write target with $(...), which drops trailing newlines.
      target = use === "write" ? named.replace(/\n+$/, "") : named;
      if (!target) {
        return undefined;
      }
    } else if (id === "" && !word.startsWith("-")) {
      id = word;
    } else {
      return undefined;
    }
  }
  return id === "" ? undefined : { id, target };
};

const show = Command.make("show", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    const args = forId(words, "show");
    return yield* args
      ? say(todoShow(args.id, args.target, seconds))
      : usage("bercail todo: usage: bercail todo show ID [--target NAME]");
  }),
).pipe(Command.withDescription("One todo, and what the ledger says of it"));

// NodeRuntime turns both TERM and Ctrl-C into 130. Let it interrupt the
// writer and report any uncertain write, then give the caller TERM as Bash did.
const close = (...args: Parameters<typeof todoClose>) =>
  Effect.gen(function* () {
    let terminated = false;
    const remember = () => {
      terminated = true;
    };
    process.prependOnceListener("SIGTERM", remember);
    return yield* say(todoClose(...args)).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          process.off("SIGTERM", remember);
          if (terminated) {
            process.removeAllListeners("SIGTERM");
            process.kill(process.pid, "SIGTERM");
            return yield* Effect.never;
          }
        }),
      ),
    );
  });

const done = Command.make("done", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    const args = forId(words, "write");
    return yield* args
      ? close(args.id, args.target, seconds)
      : usage("bercail todo: usage: bercail todo done ID [--target NAME]");
  }),
).pipe(Command.withDescription("Mark a todo done"));

const supersede = Command.make("supersede", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    const wrong = usage(
      "bercail todo: usage: bercail todo supersede ID (--by ID | --reason TEXT | both) [--target NAME]",
    );
    let by = "";
    let reason = "";
    const rest = [];
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      const option = /^--(by|reason)(?:=(.*))?$/s.exec(word);
      if (!option) {
        rest.push(word);
        continue;
      }
      // Use --reason=TEXT for text starting with a dash.
      const value = option[2] ?? words[++i];
      if (!value || (option[2] === undefined && value.startsWith("-"))) {
        return yield* wrong;
      }
      if (option[1] === "by") {
        by = value;
      } else {
        reason = value.replaceAll(/[ \n\t\r]+/g, " ").replaceAll(/^ | $/g, "");
      }
    }
    const args = forId(rest, "write");
    return yield* args && (by || reason) ? close(args.id, args.target, seconds, { by, reason }) : wrong;
  }),
).pipe(Command.withDescription("Close a todo with a note saying why it is no longer needed"));

const quoteFrom = (main: string, ref: string) =>
  Effect.gen(function* () {
    const found = stepRef(ref);
    if (found === undefined) {
      return yield* usage(
        "bercail todo: --from-doc takes FILE#STEP: the doc's path from the repo's root, then a heading's anchor or a step's label (docs/runbook.md#4.2)",
      );
    }
    yield* say(Effect.flatMap(docStep(main, found), Console.log));
  });

// What todo add --from-doc puts in the notes: lib/todo.sh has the main checkout.
const quote = Command.make("quote", { main: Argument.String("main"), ref: Argument.String("ref") }, ({ main, ref }) =>
  quoteFrom(main, ref),
).pipe(Command.withDescription("A runbook's step, from a repo's main checkout"));

// The same text, for an ask in chat or a desk's Todo:.
const step = Command.make("step", { words: words.words }, ({ words }) =>
  Effect.gen(function* () {
    const wrong = usage("bercail todo: usage: bercail todo step FILE#STEP [--repo DIR]");
    let ref = "";
    let repo = ".";
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      if (word === "--repo") {
        repo = words[++i] ?? "";
      } else if (word.startsWith("--repo=")) {
        repo = word.slice("--repo=".length);
      } else if (ref === "" && !word.startsWith("-")) {
        ref = word;
      } else {
        return yield* wrong;
      }
    }
    if (ref === "") {
      return yield* wrong;
    }
    yield* quoteFrom(yield* say(stepRepo(repo)), ref);
  }),
).pipe(Command.withDescription("A runbook's step, as todo add --from-doc carries it"));

export const todoCommand = Command.make("todo").pipe(
  Command.withDescription("Read and close todos, find targets and quote a runbook step"),
  Command.withSubcommands([state, resolve, target, list, show, done, supersede, quote, step]),
);
