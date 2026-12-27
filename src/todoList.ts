// The todos of a list, with what the ledger knows of them.
import { Clock, Console, Effect } from "effect";
import type { Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { jqCompare, pretty } from "./json.ts";
import { given, ledgerOf, NO_TARGET, recordTodo, resolveTodo, targetNames, TodoError, todoState } from "./todo.ts";
import type { Target } from "./todoBackends.ts";
import { closeCard, head, openTodos, targetOf, todoItem } from "./todoBackends.ts";

// The open todos of a target, each with the issue and repo bercail linked it to,
// if any, and the target's own lines of the ledger. A ledger that cannot be read
// is named on stderr: it costs the links, not the todos.
const openList = (target: Target, seconds: number) =>
  Effect.gen(function* () {
    const todos = yield* openTodos(target, seconds);
    const ledger = yield* ledgerOf(target.name, target.backend).pipe(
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
      const read = yield* targetOf(state, target, "read").pipe(
        Effect.flatMap((board) => openList(board, seconds)),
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
        targetOf(state, target, "read").pipe(
          Effect.flatMap((board) => openList(board, seconds)),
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
const listedTodo = (target: Target, seconds: number, id: string, url: string) =>
  Effect.gen(function* () {
    const { name, backend } = target;
    const todo = yield* todoItem(target, seconds, id);
    if (url !== "" && jqText(given(todo.url) ?? "") !== url) {
      return yield* new TodoError({
        message: `${id} in ${name} is not the todo bercail added there (${url}): ${name} names another list now; pass --target`,
      });
    }
    const { open, closed } = yield* ledgerOf(name, backend);
    const added = open.find((line) => line.id === todo.id);
    const superseded = closed.find((line) => line.id === todo.id && line.superseded !== undefined);
    return { todo, added, superseded };
  });

// jq -r's text of a value: anything but text as JSON, over lines.
export const said = (value: Schema.Json) => (typeof value === "string" ? value : pretty(value));

export const todoLine = (todo: Pick<Effect.Success<ReturnType<typeof todoItem>>, "title" | "due" | "url">) => {
  const parts = [todo.title, todo.due === null ? undefined : `due ${todo.due}`, given(todo.url)];
  return parts
    .flatMap((part) => (part === undefined ? [] : [jqText(part)]))
    .join(" · ")
    .replace(/\n+$/, "");
};

const findTodo = (id: string, target: string, seconds: number, use: "read" | "write") =>
  Effect.gen(function* () {
    const { name, url, state } = yield* resolveTodo(id, target, "");
    const board = yield* targetOf(state, name, use);
    return { board, ...(yield* listedTodo(board, seconds, id, url)) };
  });

// Once a card is closed, only the ledger distinguishes a change of plan
// from work the person did. A reopened card can be closed either way again.
export const todoClose = (id: string, target: string, seconds: number, change?: { by: string; reason: string }) =>
  Effect.gen(function* () {
    const { board, todo, superseded } = yield* findTodo(id, target, seconds, "write");
    const { name, backend } = board;
    const title = said(todo.title).replace(/\n+$/, "");
    if (change === undefined) {
      if (!todo.done) {
        yield* closeCard(board, seconds, todo.id);
      } else if (superseded) {
        return yield* new TodoError({ message: `"${title}" was superseded in ${name}, not done; nothing to do` });
      }
      yield* recordTodo(name, backend, todo.id, { done: true });
    } else {
      if (todo.done) {
        return yield* new TodoError({
          message: superseded
            ? `"${title}" is already superseded in ${name}`
            : `"${title}" is done in ${name}: the person did it, so run bercail todo done ${todo.id}`,
        });
      }
      let note = "bercail: superseded, not done";
      let by = change.by;
      if (by !== "") {
        const { todo: replacement } = yield* listedTodo(board, seconds, by, "");
        by = replacement.id;
        if (by === todo.id) {
          return yield* new TodoError({
            message: `--by names the todo itself (${by}): name the one that replaces it, or give --reason alone`,
          });
        }
        note += `; replaced by "${jqText(replacement.title)}"`;
        if (given(replacement.url) !== undefined) {
          note += ` (${jqText(replacement.url)})`;
        }
      }
      const { reason } = change;
      if (reason !== "") {
        note += `. ${reason}`;
      }
      yield* closeCard(board, seconds, todo.id, note);
      yield* recordTodo(name, backend, todo.id, {
        title,
        superseded: true,
        ...(by && { by }),
        ...(reason && { reason }),
      });
    }
    yield* Console.log(`${change ? "superseded" : "done"} in ${name}: ${todoLine(todo)}`);
  });

export const todoShow = (id: string, target: string, seconds: number) =>
  Effect.gen(function* () {
    const { board, todo, added, superseded } = yield* findTodo(id, target, seconds, "read");
    const by = superseded?.by === undefined ? "" : ` by ${jqText(superseded.by)}`;
    const status = superseded ? `superseded${by}` : todo.done ? "done" : "open";
    const due = given(todo.due) === undefined ? "" : ` · due ${jqText(todo.due)}`;
    const issue = given(added?.issue) === undefined ? "" : ` · for ${jqText(added?.issue)}`;
    yield* Console.log(
      [
        said(todo.title),
        `${status} in ${board.name}${due}${issue}`,
        ...(given(todo.url) === undefined ? [] : [said(todo.url)]),
        ...(superseded?.reason === undefined ? [] : [`why: ${jqText(superseded.reason)}`]),
        ...(todo.notes === "" ? [] : ["", todo.notes]),
      ].join("\n"),
    );
  });
