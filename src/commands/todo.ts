// What lib/todo.sh hands to the program: list with its words, and what its other
// commands read of the targets and their lists.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { compact, isJsonObject, pretty, savedJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { resolveTodo, targetLine, targetList, TodoError, todoState, todoTargets } from "../todo.ts";
import { todoItem } from "../todoBackends.ts";
import { openList, todoList } from "../todoList.ts";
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

// {open, ledger, closed}: the list's open todos and the target's own lines of the
// ledger, for the board.
const open = Command.make("open", loaded, ({ seconds, name, fields }) =>
  say(
    Effect.flatMap(fieldsOf(fields), (target) => openList(name, target, seconds)).pipe(
      Effect.flatMap(({ open, ledger }) => Console.log(compact({ open, ledger: ledger.open, closed: ledger.closed }))),
    ),
  ),
).pipe(Command.withDescription("A target's open todos and its lines of the ledger, as JSON"));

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

const show = Command.make("show", { ...loaded, id: Argument.String("id") }, ({ seconds, name, fields, id }) =>
  say(
    Effect.flatMap(fieldsOf(fields), (target) => todoItem(name, target, seconds, id)).pipe(
      Effect.flatMap((todo) => Console.log(compact(todo))),
    ),
  ),
).pipe(Command.withDescription("One todo of a target, as JSON"));

export const todoCommand = Command.make("todo").pipe(
  Command.withDescription("What lib/todo.sh reads of the todo targets and their lists"),
  Command.withSubcommands([state, resolve, target, open, show, list]),
);
