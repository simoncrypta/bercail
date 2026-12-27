// Change only the fields kept in todo.json. The legacy config.toml target
// participates in lookups but never gets copied to the file.
import { Effect } from "effect";
import { isJsonObject, pretty } from "./json.ts";
import { Paths } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import { targetLine, targetList, todoDocument, TodoError, todoRepo, todoTargets } from "./todo.ts";
import { asText, boardTarget, targetOf } from "./todoBackends.ts";

const missing = (name: string) => new TodoError({ message: `no todo target "${name}" (bercail todo target list)` });

export const showTarget = (name: string, json: boolean) =>
  Effect.gen(function* () {
    const { home } = yield* Paths;
    const all = yield* todoTargets;
    if (name === "") {
      return json ? pretty(all) : targetList(all, home);
    }
    const found = all.find((each) => each.name === name);
    if (found === undefined) {
      return yield* missing(name);
    }
    return json ? pretty(found) : targetLine(found, home);
  });

export const addTarget = (name: string, url: string, backend: string, json: boolean, seconds: number) =>
  Effect.gen(function* () {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) {
      return yield* new TodoError({
        message: `a target name is 1-32 of a-z 0-9 - _, starting with a letter or digit: ${name}`,
      });
    }
    if (name === "config") {
      return yield* new TodoError({ message: '"config" is the list [todo] in config.toml names; pick another name' });
    }
    // Refuse a broken file before asking Fizzy. Keep changes made while it answered.
    const before = yield* todoDocument;
    const fields = yield* boardTarget(url, backend, seconds);
    const { raw, targets, save } = yield* todoDocument;
    targets[name] = fields;
    raw.targets = targets;
    yield* save();
    if (json) {
      return yield* showTarget(name, true);
    }
    const verb = isJsonObject(before.targets[name]) ? "updated" : "added";
    return `${verb} ${name}: ${fields.backend}, ${fields.label} · ${asText(fields, "url")}`.replace(/\n+$/, "");
  });

export const removeTarget = (name: string) =>
  Effect.gen(function* () {
    const { raw, targets, routes, state, save } = yield* todoDocument;
    const target = state.targets[name];
    if (!Object.hasOwn(state.targets, name) || !isJsonObject(target)) {
      return yield* missing(name);
    }
    if (name === "config" && target.from === "config.toml") {
      return yield* new TodoError({
        message: `"config" is [todo] in ${(yield* UserConfig).file}; delete [todo] and its table there to remove it`,
      });
    }
    delete targets[name];
    for (const [repo, to] of Object.entries(routes)) {
      if (to === name) {
        delete routes[repo];
      }
    }
    raw.routes = routes;
    if (raw.default === name) {
      delete raw.default;
    }
    yield* save();
    return `removed ${name}, and its routes`;
  });

export const routeTodo = (op: string, value: string) =>
  Effect.gen(function* () {
    const remove = op === "--rm";
    const repo = remove ? value : op;
    const key = repo === "--default" ? undefined : yield* todoRepo(repo);
    if (!remove && repo !== "--default" && key === undefined) {
      return yield* new TodoError({ message: `no folder ${repo}: route a repo's checkout` });
    }
    const { raw, routes, state, save } = yield* todoDocument;
    if (!remove) {
      yield* targetOf(state, value, "write");
    }
    if (repo === "--default") {
      if (remove) {
        delete raw.default;
      } else {
        raw.default = value;
      }
      yield* save();
      return remove ? "no default" : `default: ${value}`;
    }
    // A removed checkout can still have a route under its old absolute path.
    const path = key?.replace(/\n+$/, "") ?? repo;
    if (remove) {
      delete routes[path];
    } else {
      routes[path] = value;
      raw.routes = routes;
    }
    yield* save();
    return remove ? `no route for ${path}` : `${path} → ${value}`;
  });
