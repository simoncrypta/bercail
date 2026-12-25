// What lib/todo.sh hands to the program: list, show and step with their words, and
// what its own commands read of the targets, their lists and a runbook.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { compact, isJsonObject, pretty, savedJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { resolveTodo, targetLine, targetList, TodoError, todoState, todoTargets } from "../todo.ts";
import { listedTodo, todoList, todoShow } from "../todoList.ts";
import { docStep, stepRef, stepRepo } from "../todoStep.ts";
import { Failed, failAs, usage } from "./failed.ts";

const say = failAs("bercail todo");

const state = Command.make("state", {}, () =>
  say(Effect.flatMap(todoState, (found) => Console.log(compact(found)))),
).pipe(Command.withDescription("Every todo target, route and the default, as JSON"));

// The target's name, the todo's URL in the ledger and the state, a NUL between them.
const resolve = Command.make(
  "resolve",
  { id: Argument.String("id"), target: Argument.String("target"), repo: Argument.String("repo") },
  ({ id, target, repo }) =>
    say(
      Effect.flatMap(resolveTodo(id, target, repo), ({ name, url, state: found }) =>
        Console.log([name, url, compact(found)].join("\0")),
      ),
    ),
).pipe(Command.withDescription("The target a todo is in or goes to"));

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

// A target lib/todo.sh has loaded: its name and its fields as JSON, read in SECONDS at most.
const loaded = {
  seconds: Argument.Int("seconds"),
  name: Argument.String("name"),
  fields: Argument.String("fields"),
};
const fieldsOf = (text: string) => Effect.map(savedJson(text), (fields) => (isJsonObject(fields) ? fields : {}));

// The todo ID, which must be the one URL names when the ledger has one, and
// whether bercail superseded it, for done and supersede.
const item = Command.make(
  "item",
  { ...loaded, id: Argument.String("id"), url: Argument.String("url") },
  ({ seconds, name, fields, id, url }) =>
    say(
      Effect.flatMap(fieldsOf(fields), (target) => listedTodo(name, target, seconds, id, url)).pipe(
        Effect.flatMap(({ todo, superseded }) =>
          Console.log(compact({ ...todo, superseded: superseded !== undefined })),
        ),
      ),
    ),
).pipe(Command.withDescription("One todo of a target, as JSON"));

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

const show = Command.make("show", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    const wrong = usage("bercail todo: usage: bercail todo show ID [--target NAME]");
    let id = "";
    let target = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      const named = word === "--target" ? words[++i] : /^--target=(.+)$/s.exec(word)?.[1];
      if (named) {
        target = named;
      } else if (id === "" && !word.startsWith("-")) {
        id = word;
      } else {
        return yield* wrong;
      }
    }
    return yield* id === "" ? wrong : say(todoShow(id, target, seconds));
  }),
).pipe(Command.withDescription("One todo, and what the ledger says of it"));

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
  Command.withDescription("What lib/todo.sh reads of the todo targets, their lists and a runbook"),
  Command.withSubcommands([state, resolve, target, item, list, show, quote, step]),
);
