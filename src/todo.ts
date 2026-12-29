// Where a todo goes: the targets, routes and default of todo.json beside
// config.toml, an old [todo] in config.toml, and the ledger of what bercail
// added, marked done or superseded.
import { Buffer, isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, posix } from "node:path";
import { Clock, Console, Effect, FileSystem, Option, Schema } from "effect";
import { jqText } from "./desk/resume.ts";
import { entryAt, exists, makeDirectory, nodeMessage, readText, writeText } from "./files.ts";
import { byBytes, compact, isJsonObject, jqCompare, jqEqual, jsonOf, pretty, savedJson } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Paths } from "./platform/capabilities.ts";
import { configValue, text, UserConfig } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import { isFile, mainCheckout } from "./repo.ts";
import { short } from "./shep/context.ts";

export class TodoError extends Schema.TaggedError<TodoError>()("TodoError", {
  message: Schema.String,
  noWrite: Schema.optional(Schema.Boolean),
}) {}

// jq's //: null and false are no value.
export const given = (value: Schema.Json | undefined) => (value === null || value === false ? undefined : value);

// Native realpath follows links before `..`. The final /. requires a directory.
const folder = (path: string) =>
  Effect.tryPromise(() => realpath(`${path}/.`)).pipe(Effect.orElseSucceed(() => undefined));

// Routes name the main checkout, or the folder itself where git has none.
export const todoRepo = (dir: string) =>
  Effect.gen(function* () {
    const main = yield* mainCheckout(dir);
    if (main !== undefined || !dir) {
      return main;
    }
    // Bash cd checks a directory before eliding it for `..`.
    const pwd = yield* variable("PWD");
    const cwd = pwd?.startsWith("/") && (yield* folder(pwd)) === process.cwd() ? pwd : process.cwd();
    let logical = dir.startsWith("/") ? "/" : cwd;
    for (const part of dir.split("/")) {
      if (part === ".." && !(yield* folder(logical))) {
        return yield* folder(dir);
      }
      logical = posix.join(logical, part);
    }
    return (yield* folder(logical)) ?? (yield* folder(dir));
  });

const invalid = (file: string) =>
  new TodoError({
    message: `${file} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  });

// Keep the file separate from the [todo] overlay: writing the latter would
// leave a permanent "config" target even after the person removed [todo].
const readTodo = Effect.gen(function* () {
  const user = yield* UserConfig;
  const file = `${dirname(user.file)}/todo.json`;
  const written = yield* Effect.gen(function* () {
    if (!(yield* entryAt(file))) {
      return {};
    }
    if (!(yield* isFile(file))) {
      return undefined;
    }
    const bytes = yield* (yield* FileSystem.FileSystem).readFile(file);
    return isUtf8(bytes) ? yield* savedJson(Buffer.from(bytes).toString()) : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
  const targets = isJsonObject(written) ? (given(written.targets) ?? {}) : undefined;
  const routes = isJsonObject(written) ? (given(written.routes) ?? {}) : undefined;
  if (
    !isJsonObject(written) ||
    !isJsonObject(targets) ||
    !isJsonObject(routes) ||
    Object.values(targets).some((target) => target !== null && !isJsonObject(target))
  ) {
    return yield* invalid(file);
  }
  const document = { file, written, targets, routes };
  const state = { default: written.default ?? null, targets, routes };
  const records = Option.getOrElse(user.records, () => []);
  const backend = configValue(records, ["todo"], "backend") ?? "";
  if (backend === "") {
    return { ...document, state };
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
    ...document,
    state: {
      default: given(state.default) ?? "config",
      targets: Object.fromEntries([...Object.entries(targets), ["config", config]]),
      routes,
    },
  };
});

// List can still show the other targets beside a null one. A writer must
// never turn a malformed field into an empty collection or drop a bad entry.
export const todoDocument = Effect.gen(function* () {
  const { file, written, targets, routes, state } = yield* readTodo;
  if (
    (written.targets !== undefined && !isJsonObject(written.targets)) ||
    (written.routes !== undefined && !isJsonObject(written.routes)) ||
    (written.default !== undefined && typeof written.default !== "string") ||
    Object.values(targets).includes(null) ||
    Object.values(routes).some((to) => typeof to !== "string")
  ) {
    return yield* invalid(file);
  }
  const dir = dirname(file);
  // These maps belong to this read. Only attach an absent map when the edit needs it.
  type Fields = Record<string, Schema.Json>;
  const raw: Fields = written;
  const names: Fields = targets;
  const paths: Fields = routes;
  const save = () =>
    FileSystem.FileSystem.use((fs) => fs.makeDirectory(dir, { recursive: true })).pipe(
      Effect.andThen(writeWhole(dir, "todo.json.", file, `${pretty(raw)}\n`)),
      Effect.mapError((error) => new TodoError({ message: `could not update ${file}: ${nodeMessage(error)}` })),
    );
  return { raw, targets: names, routes: paths, state, save };
});

export const todoState = Effect.map(readTodo, ({ state }) => state);
export type State = Effect.Success<typeof todoState>;
export const targetNames = (state: State) => Object.keys(state.targets).sort(byBytes);
export const NO_TARGET = "no todo target yet: bercail todo target add <name> <to-do list URL> (docs/config.md#todos)";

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

// A JSON line per todo bercail added, or Shep marked done or superseded.
const ledgerFile = Effect.map(Paths, ({ bstackState }) => `${bstackState}/todos.jsonl`);

export const recordTodo = (
  target: string,
  backend: string,
  id: string,
  result:
    | { url: Schema.Json; title: Schema.Json; issue?: string; repo?: string; attempt?: string }
    | { done: true }
    | { title: string; superseded: true; by?: string; reason?: string },
) =>
  Effect.gen(function* () {
    const file = yield* ledgerFile;
    const at = new Date(yield* Clock.currentTimeMillis).toISOString().replace(/\.\d+Z$/, "Z");
    const line = compact({ at, target, backend, id, ...result });
    const action = "url" in result ? "was added to" : "is closed in";
    yield* makeDirectory(dirname(file), { recursive: true }).pipe(
      Effect.andThen(writeText(file, `${line}\n`, { flag: "a" })),
      Effect.mapError(
        ({ message }) =>
          new TodoError({ message: `card ${id} ${action} ${target}, but could not update ${file}: ${message}` }),
      ),
    );
  });

const ledgerLines = (file: string) =>
  readText(file).pipe(
    Effect.flatMap((text) => Effect.forEach(text.split("\n"), jsonOf)),
    Effect.map((lines) => lines.filter(isJsonObject)),
    Effect.mapError(() => new TodoError({ message: `could not read ${file}` })),
  );

// The request identifies competing adds, not the card: only this attempt's
// ledger row can explain a crash between append and cleanup.
export const reserveAdd = (name: string, account: string, board: string, title: string, description: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = `${(yield* Paths).bstackState}/todo-adds`;
    const key = createHash("sha256")
      .update(JSON.stringify([account, board, title, description]))
      .digest("hex");
    const path = `${dir}/${key}`;
    const attempt = randomUUID();
    const claimed = yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(
        fs.writeFileString(path, attempt, { flag: "wx", mode: 0o600 }).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            () => Effect.succeed(false),
          ),
        ),
      ),
      Effect.mapError((error) => new TodoError({ message: `cannot reserve ${path}: ${nodeMessage(error)}` })),
    );
    if (!claimed) {
      const held = yield* readText(path).pipe(
        Effect.mapError(() => new TodoError({ message: `could not read ${path}; check Fizzy before trying again` })),
      );
      const file = yield* ledgerFile;
      const lines = held && (yield* isFile(file)) ? yield* ledgerLines(file) : [];
      const id = lines.find((line) => line.attempt === held)?.id;
      const wait = "wait for the other add to finish";
      if (typeof id === "string") {
        return yield* new TodoError({
          message: `card ${id} is already recorded; ${wait}, then move ${path} aside only if you want a new card`,
        });
      }
      return yield* new TodoError({
        message:
          `the card may exist; ${wait}, then check https://app.fizzy.do/${account}/boards/${board}. ` +
          `If found, run bercail todo show ID --target NAME (NAME is ${JSON.stringify(name)}) and link its URL by hand. ` +
          `Even if the caller exited and the board is empty, Fizzy can still finish the request. ` +
          `Keep the marker if unsure. Only if no card was made and the request is over, move ${path} aside and try again`,
      });
    }
    const release = Effect.gen(function* () {
      if ((yield* fs.readFileString(path)) === attempt) {
        yield* fs.remove(path);
      }
    }).pipe(Effect.catch((error) => Console.error(`bercail todo: could not clear ${path}: ${nodeMessage(error)}`)));
    return { attempt, release };
  });

// One line an id, the first, by id: jq's unique_by(.id).
const perId = (lines: ReadonlyArray<Schema.JsonObject>) =>
  Array.from(new Map(lines.toReversed().map((line) => [line.id, line])).values()).sort((a, b) =>
    jqCompare(a.id ?? null, b.id ?? null),
  );
const closes = (line: Schema.JsonObject) => given(line.done) !== undefined || given(line.superseded) !== undefined;

// Target NAME's lines in the ledger, only those of its BACKEND: a todo added
// before the target was pointed at another one cannot be read or closed there,
// and its id may be another todo's now. open: each todo bercail added that Shep
// has not marked done or superseded. closed: the last line that closed each id,
// so a later done wins over a supersede, with the issue bercail linked it to.
export const ledgerOf = (name: string, backend: string) =>
  Effect.gen(function* () {
    const file = yield* ledgerFile;
    const lines = (yield* isFile(file)) ? yield* ledgerLines(file) : [];
    const ours = lines.filter(
      ({ id, target, backend: on }) =>
        typeof id === "string" && (given(target) ?? "config") === name && (given(on) ?? backend) === backend,
    );
    const closing = ours.filter(closes);
    const gone = new Set(closing.map((line) => line.id));
    const issues = new Map(ours.filter((line) => !closes(line)).map((line) => [line.id, line.issue ?? null]));
    return {
      open: perId(ours.filter((line) => !gone.has(line.id))),
      closed: perId(closing.toReversed()).map((line): Schema.JsonObject => {
        const all = Object.assign({}, line, { issue: issues.get(line.id) ?? null });
        return Object.fromEntries(Object.entries(all).filter(([, value]) => given(value) !== undefined));
      }),
    };
  });

// The target bercail added todo ID (or its URL) to, and the todo's URL then.
// Fails when it added several todos with that id, in one target or in several:
// a Fizzy card's number is only unique in its account, and a target can be
// pointed at another list.
const ledgerFind = (todo: string) =>
  Effect.gen(function* () {
    const file = yield* ledgerFile;
    if (!(yield* exists(file))) {
      return { target: "", url: "" };
    }
    const id = todo
      .replace(/[?#].*$/s, "")
      .replace(/\/$/, "")
      .replace(/^.*\//s, "");
    const found = (yield* ledgerLines(file))
      .filter((entry) => entry.id === id && !closes(entry))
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
  const names = targetNames(state);
  return new TodoError({
    message:
      names.length === 0
        ? NO_TARGET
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
