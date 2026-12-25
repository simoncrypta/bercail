// bercail todo list and show, the todos on Shep's board, and what lib/todo.sh reads
// for done and supersede: the todos of a list, with what the ledger knows of them.
import { Clock, Console, Effect } from "effect";
import type { Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { isJsonObject, jqCompare, pretty } from "./json.ts";
import type { State } from "./todo.ts";
import { given, ledgerOf, NO_TARGET, resolveTodo, targetNames, TodoError, todoState } from "./todo.ts";
import { backendOf, head, openTodos, todoItem } from "./todoBackends.ts";

const fieldsOf = (state: State, name: string) =>
  Effect.gen(function* () {
    const fields = Object.hasOwn(state.targets, name) ? state.targets[name] : undefined;
    if (!isJsonObject(fields)) {
      return yield* new TodoError({
        message: `no todo target "${name}"; the targets are: ${targetNames(state).join(", ") || "none"} (bercail todo target list)`,
      });
    }
    return fields;
  });

// The open todos of a target, each with the issue and repo bercail linked it to,
// if any, and the target's own lines of the ledger. A ledger that cannot be read
// is named on stderr: it costs the links, not the todos.
const openList = (name: string, fields: Schema.JsonObject, seconds: number) =>
  Effect.gen(function* () {
    const todos = yield* openTodos(name, fields, seconds);
    const ledger = yield* ledgerOf(name, backendOf(fields)).pipe(
      Effect.catch(({ message }) => Effect.as(Console.error(`bercail todo: ${message}`), { open: [], closed: [] })),
    );
    const added = new Map(ledger.open.map((line) => [line.id, line]));
    const open = todos.map((todo) => {
      const line = added.get(todo.id);
      const [issue, repo] = [given(line?.issue), given(line?.repo)];
      return { ...todo, ...(issue === undefined ? null : { issue }), ...(repo === undefined ? null : { repo }) };
    });
    return { open, ledger };
  });

// Every target's open todos, or ONLY's, grouped by target. One that does not
// answer is named on stderr and the others still listed. Whether all of them did.
export const todoList = (only: string, json: boolean, seconds: number) =>
  Effect.gen(function* () {
    const state = yield* todoState;
    const names = only === "" ? targetNames(state) : [only];
    if (names.length === 0) {
      return yield* new TodoError({ message: NO_TARGET });
    }
    const all: Array<object> = [];
    let whole = true;
    for (const target of names) {
      const read = yield* fieldsOf(state, target).pipe(
        Effect.flatMap((fields) => openList(target, fields, seconds)),
        Effect.catch(({ message }) => Effect.as(Console.error(`bercail todo: ${message}`), undefined)),
      );
      if (read === undefined) {
        whole = false;
        continue;
      }
      all.push(...read.open.map((todo) => ({ target, ...todo })));
      if (!json) {
        const lines = read.open.map(({ id, title, due, issue, url }) => {
          const rest = [given(due) === undefined ? undefined : `due ${jqText(due)}`, given(issue), given(url)];
          return `- ${id}: ${[title, ...rest.filter((part) => part !== undefined)].map(jqText).join(" · ")}`;
        });
        yield* Console.log([`${target}:`, ...(lines.length === 0 ? ["- no open todos"] : lines)].join("\n"));
      }
    }
    if (json) {
      yield* Console.log(pretty(all));
    }
    return whole;
  });

// Why a list could not be read, short enough for a line of the board.
const briefly = (message: string) => head(message.replaceAll("\0", ""), 300).replaceAll("\n", " ").replace(/ +$/, "");

// For Shep's board, in name order: {target, error} for a target that cannot be
// read, else its open todos, the ones bercail added that are no longer open there
// but Shep has not marked done, and the ones superseded this week that are not
// open again. The targets are read side by side, each in SECONDS at most. Read
// when the board is, so nothing polls.
export const todoBoard = (seconds: number) =>
  Effect.gen(function* () {
    const state = yield* todoState;
    const week = new Date((yield* Clock.currentTimeMillis) - 7 * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
    return yield* Effect.forEach(
      targetNames(state),
      (target) =>
        fieldsOf(state, target).pipe(
          Effect.flatMap((fields) => openList(target, fields, seconds)),
          Effect.map(({ open, ledger }) => {
            const listed = new Set<Schema.Json | undefined>(open.map((todo) => todo.id));
            const finished = ledger.open.filter((line) => !listed.has(line.id));
            const superseded = ledger.closed.filter(
              (line) => line.superseded !== undefined && jqCompare(line.at ?? "", week) >= 0 && !listed.has(line.id),
            );
            return { target, open, finished, superseded };
          }),
          Effect.catch(({ message }) => Effect.succeed({ target, error: briefly(message) })),
        ),
      { concurrency: "unbounded" },
    );
  }).pipe(Effect.catch(({ message }) => Effect.succeed([{ error: briefly(message) }])));

// Todo ID of a target, and the ledger's open and last closing line for it. With
// URL, what the ledger has for it, it must be that todo: a target pointed at
// another list since may hold another one with that id. A ledger that cannot be
// read fails it: done may not be the person's, and nothing could be recorded.
export const listedTodo = (name: string, fields: Schema.JsonObject, seconds: number, id: string, url: string) =>
  Effect.gen(function* () {
    const todo = yield* todoItem(name, fields, seconds, id);
    if (url !== "" && jqText(given(todo.url) ?? "") !== url) {
      return yield* new TodoError({
        message: `${id} in ${name} is not the todo bercail added there (${url}): ${name} names another list now; pass --target`,
      });
    }
    const { open, closed } = yield* ledgerOf(name, backendOf(fields));
    const added = open.find((line) => line.id === todo.id);
    const superseded = closed.find((line) => line.id === todo.id && line.superseded !== undefined);
    return { todo, added, superseded };
  });

// jq -r's text of a value: anything but text as JSON, over lines.
const said = (value: Schema.Json) => (typeof value === "string" ? value : pretty(value));

// One todo as text: TARGET when it is named, else the target bercail added it
// to, else the default.
export const todoShow = (id: string, target: string, seconds: number) =>
  Effect.gen(function* () {
    const { name, url, state } = yield* resolveTodo(id, target, "");
    const fields = yield* fieldsOf(state, name);
    const { todo, added, superseded } = yield* listedTodo(name, fields, seconds, id, url);
    const by = superseded?.by === undefined ? "" : ` by ${jqText(superseded.by)}`;
    const status = superseded ? `superseded${by}` : todo.done ? "done" : "open";
    const due = given(todo.due) === undefined ? "" : ` · due ${jqText(todo.due)}`;
    const issue = given(added?.issue) === undefined ? "" : ` · for ${jqText(added?.issue)}`;
    yield* Console.log(
      [
        said(todo.title),
        `${status} in ${name}${due}${issue}`,
        ...(given(todo.url) === undefined ? [] : [said(todo.url)]),
        ...(superseded?.reason === undefined ? [] : [`why: ${jqText(superseded.reason)}`]),
        ...(todo.notes === "" ? [] : ["", todo.notes]),
      ].join("\n"),
    );
  });
