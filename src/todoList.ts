// bercail todo list, and what lib/todo.sh reads of a list for the board: the open
// todos there, with what the ledger knows of them.
import { Console, Effect } from "effect";
import type { Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { isJsonObject, pretty } from "./json.ts";
import type { State } from "./todo.ts";
import { given, ledgerOf, NO_TARGET, targetNames, TodoError, todoState } from "./todo.ts";
import { backendOf, openTodos } from "./todoBackends.ts";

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
// if any, and the target's own lines of the ledger.
export const openList = (name: string, fields: Schema.JsonObject, seconds: number) =>
  Effect.gen(function* () {
    const todos = yield* openTodos(name, fields, seconds);
    const ledger = yield* ledgerOf(name, backendOf(fields));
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
