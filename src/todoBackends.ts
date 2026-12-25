// The todos in a target's list, read through its CLI (basecamp 0.30.0, fizzy 4.1)
// and that CLI's --json envelope ({ok, data}, or ok false and an error). Bash still
// writes there, and makes the same of a todo it adds.
import { closeSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { Effect, FileSystem } from "effect";
import type { Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { nodeMessage, readText } from "./files.ts";
import { at, compact, isJsonObject, jqCompare, jqEqual, literalAt, savedJson } from "./json.ts";
import { Proc } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import { killOnSignal } from "./platform/signals.ts";
import { given, TodoError } from "./todo.ts";

// A target as todoState has it, and where its fields are kept, for an error to name.
interface Target {
  readonly name: string;
  readonly fields: Schema.JsonObject;
  readonly from: string;
}

const fail = (message: string) => Effect.fail(new TodoError({ message }));
export const head = (text: string, bytes: number) => Buffer.from(text).subarray(0, bytes).toString();
const chomp = (text: string) => text.replace(/\n+$/, "");
// jq's tostring: a number as it was written, past 2^53 too.
const asText = (object: Schema.JsonObject, key: string) => literalAt(object, key) ?? jqText(object[key]);
const fieldOf = ({ fields }: Target, key: string) =>
  given(fields[key]) === undefined ? "" : chomp(asText(fields, key));

// The envelope's data. When it fails, why in one line: what WHY finds in the
// answer, else the CLI's stderr, else its status. The answer is there once the
// CLI exits: a helper it left in its process group is killed, not waited for, and
// stderr is a file, which one outside the group can hold.
const ask = (
  cli: string,
  args: ReadonlyArray<string>,
  account: ReadonlyArray<string>,
  why: (answer: Schema.Json | undefined) => Schema.Json | undefined,
) =>
  Effect.gen(function* () {
    const bin = (yield* variable(`${cli.toUpperCase()}_BIN`)) ?? cli;
    const errors = yield* FileSystem.FileSystem.use((fs) => fs.makeTempFileScoped()).pipe(
      Effect.catch((error) => fail(`cannot make a temporary file: ${nodeMessage(error)}`)),
    );
    const stderrFd = openSync(errors, "w");
    let group: number | undefined;
    const started = (pid: number) => void (group = pid);
    yield* killOnSignal(() => group);
    const options = { killGroup: true, killAfter: 1000, boundChild: true, keepOutputOnSignal: true, stderrFd, started };
    const ran = yield* (yield* Proc).run(bin, [...args, ...account, "--json"], options).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.ensuring(
        Effect.sync(() => {
          group = undefined;
          closeSync(stderrFd);
        }),
      ),
    );
    if (ran === undefined) {
      return yield* fail(`${cli} ${args[0]} ${args[1]} failed: cannot run ${bin}`);
    }
    const answer = yield* savedJson(ran.stdout);
    if (ran.exitCode === 0 && isJsonObject(answer) && answer.ok !== false && answer.data !== undefined) {
      return answer.data;
    }
    const said = why(answer);
    const stderr = yield* readText(errors).pipe(Effect.orElseSucceed(() => ""));
    const text = (typeof said === "string" && chomp(said)) || chomp(stderr) || `exit ${ran.exitCode}`;
    return yield* fail(`${cli} ${args[0]} ${args[1]} failed: ${head(text, 300).replaceAll("\n", " ")}`);
  }).pipe(Effect.scoped);

// A todo as bercail has it, or none when DATA is not one. Basecamp's notes come
// back as HTML: tags dropped, the common entities decoded.
const basecampTodo = (data: Schema.Json) => {
  const html = isJsonObject(data) ? (given(data.description) ?? "") : undefined;
  if (!isJsonObject(data) || typeof html !== "string") {
    return undefined;
  }
  const notes = html
    .replaceAll(/<br\s*\/?>|<\/(p|div|li)>/g, "\n")
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&");
  return {
    id: asText(data, "id"),
    title: given(data.title) ?? given(data.content) ?? "",
    notes: chomp(notes),
    due: data.due_on ?? null,
    done: data.completed === true,
    url: data.app_url ?? null,
  };
};
type Todo = NonNullable<ReturnType<typeof basecampTodo>>;

const basecamp = (target: Target) =>
  Effect.gen(function* () {
    const [account = "", project = "", list = ""] = ["account", "project", "todolist"].map((key) =>
      fieldOf(target, key),
    );
    if (![account, project, list].every((number) => /^[0-9]+$/.test(number))) {
      return yield* fail(
        `set account, project and todolist for todo target ${target.name} (${target.from}): the numbers in its to-do list's URL, https://3.basecamp.com/<account>/buckets/<project>/todolists/<todolist>`,
      );
    }
    const read = (...args: ReadonlyArray<string>) =>
      ask(
        "basecamp",
        args,
        ["--account", account],
        (answer) =>
          given(at(at(answer, "error"), "message")) ??
          given(at(answer, "error")) ??
          given(at(answer, "message")) ??
          at(answer, "summary"),
      );
    const open = Effect.gen(function* () {
      const data = yield* read("todos", "list", "--in", project, "--list", list, "--all");
      const todos = Array.isArray(data) ? data.map(basecampTodo) : [undefined];
      // Not a list: an empty one would make the board call every todo done.
      return todos.every((todo) => todo !== undefined)
        ? todos.filter((todo) => !todo.done)
        : yield* fail(`basecamp todos list did not return a list: ${head(compact(data), 200)}`);
    });
    // ID: a todo id, or its Basecamp URL.
    const item = (id: string) =>
      Effect.gen(function* () {
        const data = yield* read("todos", "show", id, "--no-comments");
        return (
          basecampTodo(data) ?? (yield* fail(`basecamp todos show did not return a todo: ${head(compact(data), 200)}`))
        );
      });
    return { open, item };
  });

// A Fizzy card as a todo, the due date taken off the description's first line
// when that line is the date alone.
const fizzyTodo = (card: Schema.Json): Todo | undefined => {
  const text = isJsonObject(card) ? (given(card.description) ?? "") : undefined;
  if (!isJsonObject(card) || typeof text !== "string") {
    return undefined;
  }
  const [, due = null, rest = text] = /^Due (\d{4}-\d{2}-\d{2})(?:\n\p{White_Space}*|$)([\s\S]*)$/u.exec(text) ?? [];
  return {
    id: asText(card, "number"),
    title: given(card.title) ?? "",
    notes: rest.replace(/\p{White_Space}+$/u, ""),
    due,
    done: card.closed === true,
    url: card.url ?? null,
  };
};

const numberOf = (card: Schema.Json) => at(card, "number") ?? null;

const fizzy = (target: Target) =>
  Effect.gen(function* () {
    const [account, board] = [fieldOf(target, "account"), fieldOf(target, "board")];
    if (!/^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(account) || !/^[A-Za-z0-9]+$/.test(board)) {
      return yield* fail(
        `set account and board for todo target ${target.name} (${target.from}): the two ids in its board's URL, https://app.fizzy.do/<account>/boards/<board>`,
      );
    }
    const read = (...args: ReadonlyArray<string>) =>
      ask("fizzy", args, ["--profile", account], (answer) =>
        [given(at(at(answer, "error"), "message")) ?? at(answer, "error"), at(answer, "hint")]
          .flatMap((text) => (typeof text === "string" && text !== "" ? [text] : []))
          .join(". "),
      );
    // The board's cards that are not closed: the open ones, and the ones Fizzy put
    // in Not Now when nobody touched them for a while. Those are not done.
    const open = Effect.gen(function* () {
      const cards = yield* read("card", "list", "--board", board, "--all");
      const later = yield* read("card", "list", "--board", board, "--indexed-by", "not_now", "--all");
      const all = [cards, later].every((data) => Array.isArray(data))
        ? [cards, later]
            .flat()
            .toSorted((a, b) => jqCompare(numberOf(a), numberOf(b)))
            .filter((card, i, sorted) => i === 0 || !jqEqual(numberOf(card), numberOf(sorted[i - 1] ?? null)))
            .filter((card) => at(card, "closed") !== true)
            .map(fizzyTodo)
        : [undefined];
      // Not a list: an empty one would make the board call every todo done.
      return all.every((todo) => todo !== undefined) ? all : yield* fail("fizzy card list did not return a list");
    });
    // ID: a card number, or its Fizzy URL in the target's account. A number names
    // a card in the whole account, so one on another board is refused: done there
    // would close it.
    const item = (id: string) =>
      Effect.gen(function* () {
        const word = id.replace(/\/$/, "");
        const [, theirs = account, number = word] =
          /^https?:\/\/app\.fizzy\.do\/([^/]+)\/cards\/([0-9]+)(?:[?#][\s\S]*)?$/.exec(word) ?? [];
        if (theirs !== account) {
          return yield* fail(
            `${id} is a card in account ${theirs}, not in ${target.name}'s (${account}); pass --target with the target of its board`,
          );
        }
        if (!/^[0-9]+$/.test(number)) {
          return yield* fail(`${id} is not a Fizzy card: pass its number or its URL`);
        }
        const card = yield* read("card", "show", number);
        if (at(at(card, "board"), "id") !== board) {
          return yield* fail(
            `card ${number} is on board "${jqText(given(at(at(card, "board"), "name")) ?? "?")}", not ${target.name}'s; pass --target with the target of its board`,
          );
        }
        return fizzyTodo(card) ?? (yield* fail(`fizzy card show did not return a card: ${head(compact(card), 200)}`));
      });
    return { open, item };
  });

const BACKENDS = new Map([
  ["basecamp", basecamp],
  ["fizzy", fizzy],
]);

export const backendOf = (fields: Schema.JsonObject) => jqText(given(fields.backend) ?? "");

// What READ takes from the list of target NAME, all its calls together given at
// most SECONDS.
const within = <A, R>(
  name: string,
  fields: Schema.JsonObject,
  seconds: number,
  read: (list: Effect.Success<ReturnType<typeof basecamp>>) => Effect.Effect<A, TodoError, R>,
) =>
  Effect.gen(function* () {
    const { file } = yield* UserConfig;
    const backend = backendOf(fields);
    const old = fields.from === "config.toml";
    const list = BACKENDS.get(backend);
    if (list === undefined) {
      const has = Array.from(BACKENDS.keys()).join(" ");
      return yield* fail(
        old
          ? `unknown [todo] backend "${backend}" in ${file}; bercail has: ${has}`
          : `todo target "${name}" names backend "${backend}", which bercail does not have (it has: ${has})`,
      );
    }
    const from = old ? `[todo.${backend}] in ${file}` : `${dirname(file)}/todo.json`;
    return yield* list({ name, fields, from }).pipe(
      Effect.flatMap(read),
      Effect.timeoutOrElse({
        duration: seconds * 1000,
        orElse: () => fail(`${backend} did not answer within ${seconds}s`),
      }),
    );
  });

export const openTodos = (name: string, fields: Schema.JsonObject, seconds: number) =>
  within(name, fields, seconds, ({ open }) => open);
export const todoItem = (name: string, fields: Schema.JsonObject, seconds: number, id: string) =>
  within(name, fields, seconds, ({ item }) => item(id));
