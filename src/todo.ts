// Where a todo goes: the targets, routes and default of todo.json beside
// config.toml, an old [todo] in config.toml, and the ledger of what bercail
// added. lib/todo.sh loads the target's backend and talks to it.
import { dirname } from "node:path";
import { Effect, Option, Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { exists, readText } from "./files.ts";
import { byBytes, isJsonObject, jqCompare, jqEqual, jsonOf, savedJson } from "./json.ts";
import { Paths } from "./platform/capabilities.ts";
import { configValue, text, UserConfig } from "./platform/config.ts";
import { isFile } from "./repo.ts";
import { short } from "./shep/context.ts";

export class TodoError extends Schema.TaggedError<TodoError>()("TodoError", { message: Schema.String }) {}

// jq's //: null and false are no value.
export const given = (value: Schema.Json | undefined) => (value === null || value === false ? undefined : value);

// Every target, route and the default, with [todo] in config.toml as the
// target "config" and the default when todo.json names none.
export const todoState = Effect.gen(function* () {
  const user = yield* UserConfig;
  const file = `${dirname(user.file)}/todo.json`;
  const written = (yield* isFile(file))
    ? yield* readText(file).pipe(
        Effect.flatMap(savedJson),
        Effect.orElseSucceed(() => undefined),
      )
    : {};
  const targets = isJsonObject(written) ? (given(written.targets) ?? {}) : undefined;
  const routes = isJsonObject(written) ? (given(written.routes) ?? {}) : undefined;
  if (
    !isJsonObject(written) ||
    !isJsonObject(targets) ||
    !isJsonObject(routes) ||
    Object.values(targets).some((target) => target !== null && !isJsonObject(target))
  ) {
    return yield* new TodoError({
      message: `${file} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
    });
  }
  const state = { default: written.default ?? null, targets, routes };
  const records = Option.getOrElse(user.records, () => []);
  const backend = configValue(records, ["todo"], "backend") ?? "";
  if (backend === "") {
    return state;
  }
  // [todo.<backend>]'s values as jq's tostring gives them, a key's last one.
  const fields = Object.fromEntries(
    records.flatMap((record) =>
      "value" in record && record.section.length === 2 && record.section[0] === "todo" && record.section[1] === backend
        ? [[record.key, text([record], record.section, record.key) ?? ""]]
        : [],
    ),
  );
  const config = { ...fields, backend, from: "config.toml" };
  return {
    default: given(state.default) ?? "config",
    targets: Object.fromEntries([...Object.entries(targets), ["config", config]]),
    routes,
  };
});
type State = Effect.Success<typeof todoState>;

// Each target as {name, backend, label, url, default, routes, from, ...its fields}.
export const todoTargets = Effect.map(todoState, (state) =>
  Object.entries(state.targets).map(([name, fields]): Schema.JsonObject =>
    Object.assign({ name }, isJsonObject(fields) ? fields : {}, {
      default: state.default === name,
      routes: Object.keys(state.routes)
        .filter((repo) => state.routes[repo] === name)
        .sort(byBytes),
    }),
  ),
);

// One target as text: name, backend and list, its link, and its routes.
export const targetLine = (target: Schema.JsonObject, home: string) => {
  const backend = jqText(target.backend);
  const unnamed = target.from === "config.toml" ? `[todo.${backend}] in config.toml` : "?";
  const routes = Array.isArray(target.routes) ? target.routes.map((repo) => short(String(repo), home)) : [];
  return [
    `- ${jqText(target.name)}${target.default === true ? " (default)" : ""}: ${backend}, ${jqText(given(target.label) ?? unnamed)}`,
    ...(given(target.url) === undefined ? [] : [jqText(target.url)]),
    ...(routes.length === 0 ? [] : [`routes ${routes.join(", ")}`]),
  ].join(" · ");
};

export const targetList = (targets: ReadonlyArray<Schema.JsonObject>, home: string) =>
  targets.length === 0
    ? "no todo targets yet: bercail todo target add <name> <to-do list URL>"
    : [
        ...targets.map((target) => targetLine(target, home)),
        ...(targets.some((target) => target.default === true)
          ? []
          : ["no default: a todo with no route needs --target (bercail todo route --default <target>)"]),
      ].join("\n");

// The target bercail added todo ID (or its URL) to, and the todo's URL then.
// Fails when it added several todos with that id, in one target or in several:
// a Fizzy card's number is only unique in its account, and a target can be
// pointed at another list.
const ledgerFind = (todo: string) =>
  Effect.gen(function* () {
    const file = `${(yield* Paths).bstackState}/todos.jsonl`;
    if (!(yield* exists(file))) {
      return { target: "", url: "" };
    }
    const id = todo
      .replace(/[?#].*$/s, "")
      .replace(/\/$/, "")
      .replace(/^.*\//s, "");
    const lines = yield* Effect.mapError(readText(file), () => new TodoError({ message: `could not read ${file}` }));
    const entries = yield* Effect.forEach(lines.split("\n"), jsonOf);
    const found = entries
      .filter(isJsonObject)
      .filter((entry) => entry.id === id && given(entry.done) === undefined && given(entry.superseded) === undefined)
      .map((entry) => ({ target: given(entry.target) ?? "", url: given(entry.url) ?? "" }))
      .sort(jqCompare)
      .filter((entry, i, all) => i === 0 || !jqEqual(entry, all[i - 1] ?? null));
    if (found.length > 1) {
      const each = found.map(({ target, url }) => `${jqText(target) || "config"}: ${jqText(url)}`).join(", ");
      return yield* new TodoError({
        message: `bercail added several todos with id ${id} (${each}): pass --target to act on the one that target holds now`,
      });
    }
    return { target: jqText(found[0]?.target ?? ""), url: jqText(found[0]?.url ?? "") };
  });

// The target a todo with none named goes to: the route of REPO (its main
// checkout, or empty), else the default. With none, says what to run.
const routed = (state: State, repo: string) => {
  const name = given(state.routes[repo]) ?? given(state.default) ?? "";
  if (name !== "") {
    return Effect.succeed(jqText(name));
  }
  const names = Object.keys(state.targets).sort(byBytes);
  return new TodoError({
    message:
      names.length === 0
        ? "no todo target yet: bercail todo target add <name> <to-do list URL> (docs/config.md#todos)"
        : `no todo target for ${repo || "a todo with no repo"}: pass --target (the targets: ${names.join(", ")}), route the repo (bercail todo route <repo> <target>), or set a default (bercail todo route --default <target>)`,
  });
};

// The target of a todo: TARGET when it is named, else the one bercail added
// todo ID to, with the URL it had there, else REPO's route or the default.
export const resolveTodo = (id: string, target: string, repo: string) =>
  Effect.gen(function* () {
    const state = yield* todoState;
    const added = id === "" || target !== "" ? { target, url: "" } : yield* ledgerFind(id);
    return { name: added.target || (yield* routed(state, repo)), url: added.url, state };
  });
