// lib/todo.sh forwards the words of each command after --.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { isTrail } from "../jobs/trails.ts";
import { TodoError, todoRepo } from "../todo.ts";
import { checkIssue, todoAdd } from "../todoAdd.ts";
import { todoClose, todoList, todoShow } from "../todoList.ts";
import { docStep, stepRef } from "../todoStep.ts";
import { addTarget, removeTarget, routeTodo, showTarget } from "../todoTarget.ts";
import { Failed, failAs, usage } from "./failed.ts";

const say = failAs("bercail todo");

const checkout = (dir: string, whose: "repo" | "job") =>
  say(
    Effect.flatMap(todoRepo(dir), (path) =>
      path === undefined
        ? new TodoError({ message: `no folder ${dir}; pass the ${whose}'s checkout with --repo` })
        : Effect.succeed(path),
    ),
  );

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
).pipe(Command.withDescription("List open todos: [--target NAME] [--json]"));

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
).pipe(Command.withDescription("Show a todo and its ledger entry: ID [--target NAME]"));

const done = Command.make("done", words, ({ seconds, words }) =>
  Effect.gen(function* () {
    const args = forId(words, "write");
    return yield* args
      ? say(todoClose(args.id, args.target, seconds))
      : usage("bercail todo: usage: bercail todo done ID [--target NAME]");
  }),
).pipe(Command.withDescription("Mark a todo done: ID [--target NAME]"));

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
    return yield* args && (by || reason) ? say(todoClose(args.id, args.target, seconds, { by, reason })) : wrong;
  }),
).pipe(
  Command.withShortDescription("Take a todo off the list without marking it done"),
  Command.withDescription("supersede ID [--by ID] [--reason TEXT] [--target NAME]\nGive --by, --reason or both."),
);

const target = Command.make("target", words, ({ seconds, words: [op, ...args] }) =>
  Effect.gen(function* () {
    const wrong = usage(
      "bercail todo: usage: bercail todo target add NAME URL [--backend NAME] [--json] | list [--json] | show NAME [--json] | rm NAME",
    );
    const [first = "", format] = args;
    if (op === "list") {
      return yield* first === "" || first === "--json"
        ? Effect.flatMap(say(showTarget("", first === "--json")), Console.log)
        : usage("bercail todo: usage: bercail todo target list [--json]");
    }
    if (op === "show") {
      return yield* first && !first.startsWith("-") && (args.length === 1 || (args.length === 2 && format === "--json"))
        ? Effect.flatMap(say(showTarget(first, format === "--json")), Console.log)
        : usage("bercail todo: usage: bercail todo target show NAME [--json]");
    }
    if (op === "rm") {
      return yield* first && args.length === 1
        ? Effect.flatMap(say(removeTarget(first)), Console.log)
        : usage("bercail todo: usage: bercail todo target rm NAME");
    }
    if (op !== "add") {
      return yield* wrong;
    }
    let name = "";
    let url = "";
    let backend = "";
    let json = false;
    for (let i = 0; i < args.length; i++) {
      const word = args[i] ?? "";
      if (word === "--json") {
        json = true;
      } else if (word === "--backend") {
        backend = args[++i] ?? "";
      } else if (word.startsWith("--backend=")) {
        backend = word.slice("--backend=".length);
      } else if (word === "--create" || word.startsWith("--create=")) {
        return yield* usage("bercail todo: --create is no longer supported: pass the URL of an existing list or board");
      } else if (word.startsWith("-") || url) {
        return yield* wrong;
      } else if (!name) {
        name = word;
      } else {
        url = word;
      }
    }
    return yield* name && url ? Effect.flatMap(say(addTarget(name, url, backend, json, seconds)), Console.log) : wrong;
  }),
).pipe(Command.withDescription("Add, list, show or remove todo targets"));

const route = Command.make("route", words, ({ words }) =>
  Effect.gen(function* () {
    const [op, value] = words;
    if (
      !op ||
      value === undefined ||
      words.length !== 2 ||
      (op.startsWith("-") && op !== "--default" && op !== "--rm")
    ) {
      return yield* usage(
        "bercail todo: usage: bercail todo route REPO TARGET | route --default TARGET | route --rm REPO | route --rm --default",
      );
    }
    yield* Console.log(yield* say(routeTodo(op, value)));
  }),
).pipe(Command.withDescription("REPO TARGET | --default TARGET | --rm REPO | --rm --default"));

const quoteFrom = (main: string, ref: string) =>
  Effect.gen(function* () {
    const found = stepRef(ref);
    if (found === undefined) {
      return yield* usage(
        "bercail todo: --from-doc takes FILE#STEP: the doc's path from the repo's root, then a heading's anchor or a step's label (docs/runbook.md#4.2)",
      );
    }
    return yield* say(docStep(main, found));
  });

const add = Command.make(
  "add",
  { seconds: words.seconds, help: Argument.String("usage"), words: words.words },
  ({ seconds, help, words }) =>
    Effect.gen(function* () {
      const wrong = `bercail todo: ${help}`;
      const options: Record<string, string> = {};
      let title = "";
      for (let i = 0; i < words.length; i++) {
        const word = words[i] ?? "";
        const option = /^--(notes|from-doc|due|issue|repo|target)(?:=(.*))?$/s.exec(word);
        if (option) {
          options[option[1]] = option[2] ?? words[++i] ?? "";
        } else if (word === "--") {
          if (title || i !== words.length - 2) {
            return yield* usage(`${wrong} (-- goes last, before the title)`);
          }
          title = words[++i];
        } else if (word.startsWith("-")) {
          return yield* usage(wrong);
        } else if (title) {
          return yield* usage(`${wrong} (quote the title)`);
        } else {
          title = word;
        }
      }
      title = title.replaceAll(/[ \n\t\r]+/g, " ").replaceAll(/^ | $/g, "");
      if (!title) {
        return yield* usage(wrong);
      }
      const { notes = "", "from-doc": doc, due = "", issue = "", repo = "", target = "" } = options;
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
        return yield* usage("bercail todo: --due takes a date as YYYY-MM-DD");
      }
      const dir = repo || (issue || doc !== undefined ? "." : "");
      const main = dir ? (yield* checkout(dir, "job")).replace(/\n+$/, "") : "";
      if (issue) {
        if (!isTrail(issue) && !/^[A-Za-z0-9._-]+$/.test(issue)) {
          return yield* usage(`bercail todo: issue id '${issue}' is neither a beads id nor a trail (trail:N)`);
        }
        yield* say(checkIssue(main, issue));
      }
      const quote = doc === undefined ? "" : yield* quoteFrom(main, doc);
      yield* say(todoAdd({ title, notes, quote, due, issue, main, target }, seconds));
    }),
).pipe(
  Command.withShortDescription("Add a todo, optionally linked to a job"),
  Command.withDescription(
    `add "TITLE" [--notes TEXT] [--from-doc FILE#STEP] [--due YYYY-MM-DD]
    [--issue ID|trail:N] [--repo DIR] [--target NAME]
Shep adds todos. Desks report Todo: "text". Without --target, use the repo's route or the default list.
Preview --from-doc with todo step.`,
  ),
);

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
    yield* Console.log(yield* quoteFrom(yield* checkout(repo, "repo"), ref));
  }),
).pipe(Command.withDescription("FILE#STEP [--repo DIR]: quote a step from the main checkout's HEAD"));

export const todoCommand = Command.make("todo").pipe(
  Command.withDescription("Add, read and close todos, manage targets and routes and quote a runbook step"),
  Command.withSubcommands([add, target, route, list, show, done, supersede, step]),
);
