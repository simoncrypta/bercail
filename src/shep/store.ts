// Shep's standing rules and mistakes. Group membership lives outside the ledger:
// moving a key changes the count of all its past entries without rewriting them.
import { Clock, Console, Effect, FileSystem, Schema } from "effect";
import { ExitWith } from "../commands/failed.ts";
import { FileError, makeDirectory, readText, writeText } from "../files.ts";
import { byBytes, compact, isJsonObject, nullable, savedJson } from "../json.ts";
import { Locks, Paths } from "../platform/capabilities.ts";
import { atomic, badUsage, mainOf, problem, short, stateDir, validId } from "./context.ts";

const HEAD = "# Standing rules the person gave Shep. Edit them with bercail shep remember, forget, and list.";
const REMEMBER =
  'usage: bercail shep remember "RULE" [--scope all|REPO|ISSUE|DESK] [--replaces "exact numbered line from bercail shep list"]';
const GROUP = 'usage: bercail shep mistake group ID "NAME" --against process|tool|conduct [KEY...]';
const MISTAKE =
  'usage: bercail shep mistake KEY "WHAT" [--group ID] [--repo DIR] [--issue ID] | mistake group ID "NAME" --against process|tool|conduct [KEY...] | mistake list [--json]';
const KEY_ERROR =
  "KEY is a short name in a-z, 0-9 and -, the same each time the mistake shows up (bercail shep mistake list shows the ones in use)";
const keyPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const two = (n: number) => String(n).padStart(2, "0");
const clean = (s: string) =>
  s
    .replaceAll(/[ \n\t\r]+/g, " ")
    .replace(/^ /, "")
    .replace(/ $/, "");

// The last value wins except on replacement, where the target and scope must be unambiguous.
const parse = (args: ReadonlyArray<string>, flags: ReadonlyArray<string>, usage: string, limit?: [number, string]) =>
  Effect.gen(function* () {
    const words: Array<string> = [];
    const options = new Map<string, string>();
    const replacing = flags.includes("--replaces") && args.some((arg) => /^--replaces(?:=|$)/.test(arg));
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg.startsWith("-")) {
        const eq = arg.indexOf("=");
        const flag = eq < 0 ? arg : arg.slice(0, eq);
        const value = eq < 0 ? (args[++i] ?? "") : arg.slice(eq + 1);
        if (!flags.includes(flag) || (replacing && (options.has(flag) || value.startsWith("--")))) {
          return yield* badUsage(usage);
        }
        options.set(flag, value);
      } else if (limit && words.length === limit[0]) {
        return yield* badUsage(`${usage} (quote ${limit[1]})`);
      } else if (arg || words.length >= 2) {
        words.push(arg);
      }
    }
    return { words, options };
  });

const contents = (path: string) =>
  Effect.gen(function* () {
    const info = yield* FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(undefined),
      ),
    );
    if (!info) {
      return "";
    }
    if (info.type !== "File") {
      return yield* new FileError({ message: `${path} is not a regular file` });
    }
    return yield* readText(path);
  });

const isRule = (line: string) => line.startsWith("- ");
export const savedRules = Effect.gen(function* () {
  const text = yield* contents(`${yield* stateDir}/preferences.md`);
  return text.split("\n").filter(isRule);
});
export const rules = savedRules.pipe(Effect.orElseSucceed(() => []));

const listed = (line: string, i: number) => `${i + 1}. ${line.slice(2)}`;
const remember = (path: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { words, options } = yield* parse(args, ["--scope", "--replaces"], REMEMBER, [1, "the rule"]);
    const rule = clean(words[0] ?? "");
    const target = options.get("--replaces");
    const inherited = target?.match(/^[1-9]\d*\. \d{4}-\d{2}-\d{2} \[([^\]]+)\] [^\n]+$/)?.[1];
    const scope = (options.get("--scope") ?? inherited ?? "all")
      .replaceAll(/[[\]\n\t\r]/g, "")
      .replace(/^ +/, "")
      .replace(/ +$/, "");
    if (!scope || !rule || (target !== undefined && !inherited)) {
      return yield* badUsage(REMEMBER);
    }
    if (inherited && scope !== inherited) {
      return yield* problem(`the rule has scope [${inherited}]; check bercail shep list and omit --scope`);
    }
    const text = yield* contents(path);
    const lines = text.replace(/\n$/, "").split("\n");
    let count = 0;
    const index = target ? lines.findIndex((line) => isRule(line) && listed(line, count++) === target) : -1;
    if (target && index < 0) {
      return yield* problem("no such numbered rule; copy the current line from bercail shep list");
    }
    const want = `[${scope}] ${rule}`;
    const old = lines.find((line) => isRule(line) && line.slice(line.indexOf("[")) === want);
    if (old) {
      const message = `already a standing rule: ${old.slice(2)}`;
      return yield* target ? problem(`not replaced: ${message}`) : Console.log(message);
    }
    const date = new Date(yield* Clock.currentTimeMillis);
    const line = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${want}`;
    if (target) {
      // The rules routine uses file order to decide which rule came later.
      const [gone] = lines.splice(index, 1);
      lines.push(`- ${line}`);
      yield* atomic(path, `${lines.join("\n")}\n`);
      yield* Console.log(`replaced: ${gone.slice(2)}`);
    } else {
      yield* writeText(path, `${text ? "" : `${HEAD}\n\n`}- ${line}\n`, { flag: "a" });
    }
    yield* Console.log(`remembered: ${line}`);
  });

const forget = (path: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [n] = args;
    if (args.length !== 1 || !/^\d+$/.test(n) || Number(n) < 1) {
      return yield* badUsage("usage: bercail shep forget N (N from bercail shep list)");
    }
    const lines = (yield* contents(path)).replace(/\n$/, "").split("\n");
    let count = 0;
    const index = lines.findIndex((line) => isRule(line) && ++count === Number(n));
    if (index < 0) {
      return yield* problem(`there is no rule ${n}; bercail shep list shows ${count}`);
    }
    const [gone] = lines.splice(index, 1);
    yield* atomic(path, lines.map((line) => `${line}\n`).join(""));
    yield* Console.log(`forgot: ${gone.slice(2)}`);
  });

const groupMap = Schema.is(
  Schema.Record(Schema.String, Schema.Struct({ name: Schema.String, against: Schema.String })),
);
const keyMap = Schema.is(Schema.Record(Schema.String, Schema.String));
const readGroups = (dir: string) =>
  Effect.gen(function* () {
    const path = `${dir}/mistake-groups.json`;
    const text = yield* contents(path);
    const data = text ? yield* savedJson(text) : {};
    const groups: unknown = isJsonObject(data) ? (data.groups ?? {}) : undefined;
    const keys: unknown = isJsonObject(data) ? (data.keys ?? {}) : undefined;
    if (!groupMap(groups) || !keyMap(keys)) {
      return yield* problem(`${path} is not JSON; fix or remove it`);
    }
    return { groups: new Map(Object.entries(groups)), keys: new Map(Object.entries(keys)) };
  });
type Groups = Effect.Success<ReturnType<typeof readGroups>>;
const saveGroups = (dir: string, { groups, keys }: Groups) =>
  atomic(
    `${dir}/mistake-groups.json`,
    `${compact({ groups: Object.fromEntries(groups), keys: Object.fromEntries(keys) })}\n`,
  );

export const againstText = (kind: string) => (kind === "process" ? "the process" : kind === "tool" ? "a tool" : kind);
export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const group = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { words, options } = yield* parse(args, ["--against"], GROUP);
    const [id, raw, ...keys] = words;
    const name = clean(raw ?? "");
    const against = options.get("--against");
    if (!id || !name) {
      return yield* badUsage(GROUP);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/.test(id)) {
      return yield* problem("ID is a short name in A-Z, a-z, 0-9 and -, such as G2");
    }
    if (against !== "process" && against !== "tool" && against !== "conduct") {
      return yield* badUsage(
        "--against is process, tool or conduct: what the group's mistakes count against, and so what fixes them",
      );
    }
    if (keys.some((k) => !keyPattern.test(k))) {
      return yield* problem(KEY_ERROR);
    }
    const dir = yield* stateDir;
    const map = yield* readGroups(dir);
    map.groups.set(id, { name, against });
    for (const key of keys) {
      map.keys.set(key, id);
    }
    yield* saveGroups(dir, map);
    const size = [...map.keys.values()].filter((value) => value === id).length;
    yield* Console.log(`group ${id} ${name}: counts against ${againstText(against)}, ${count(size, "key")}`);
  });

const field = nullable(Schema.String);
const Entry = Schema.Struct({ key: Schema.String, at: field, what: field, repo: field, issue: field });
type Entry = typeof Entry.Type;
const isEntry = Schema.is(Entry);
const ledger = (path: string, text: string) =>
  Effect.gen(function* () {
    const entries: Array<Entry> = [];
    for (const [i, line] of text.split("\n").entries()) {
      if (!line.trim()) {
        continue;
      }
      const item = yield* savedJson(line);
      if (item === undefined) {
        yield* Console.error(`bercail shep: ${path}:${i + 1} is not JSON; fix or remove it`);
        return yield* new ExitWith({ code: 5 });
      }
      if (isEntry(item)) {
        entries.push(item);
      }
    }
    return entries;
  });
const where = (entry: Omit<Entry, "key">, home: string, separator: string) =>
  [entry.issue, entry.repo ? short(entry.repo, home) : undefined].filter(Boolean).join(separator);

const record = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { words, options } = yield* parse(args, ["--group", "--repo", "--issue"], MISTAKE, [2, "WHAT"]);
    const [key, raw] = words;
    const what = clean(raw ?? "");
    if (!key || !what) {
      return yield* badUsage(MISTAKE);
    }
    if (!keyPattern.test(key)) {
      return yield* problem(KEY_ERROR);
    }
    const issue = options.get("--issue");
    if (issue) {
      yield* validId(issue);
    }
    const repo = options.get("--repo");
    const main = repo ? yield* mainOf(repo) : undefined;
    if (repo && !main) {
      return yield* problem(`${repo} is not a git checkout`);
    }
    const dir = yield* stateDir;
    const map = yield* readGroups(dir);
    const had = map.keys.get(key);
    const id = options.get("--group") || had;
    if (!id) {
      return yield* problem(
        `${key} is in no group yet: give it a --group (bercail shep mistake list shows the groups)`,
      );
    }
    if (had && had !== id) {
      return yield* problem(
        `${key} is in group ${had}; move it, with all its entries, by: bercail shep mistake group ${id} "NAME" --against KIND ${key}`,
      );
    }
    const cause = map.groups.get(id);
    if (!cause) {
      return yield* problem(
        `there is no group ${id}; make it with: bercail shep mistake group ${id} "NAME" --against process|tool|conduct`,
      );
    }
    if (!had) {
      map.keys.set(key, id);
      yield* saveGroups(dir, map);
    }
    const path = `${dir}/mistakes.jsonl`;
    const at = new Date(yield* Clock.currentTimeMillis).toISOString().replace(/\.\d+Z$/, "Z");
    const entry = { at, key, what, ...(main ? { repo: main } : null), ...(issue ? { issue } : null) };
    yield* writeText(path, `${compact(entry)}\n`, { flag: "a" });
    yield* Console.log(`recorded ${key} (${id}): ${what}`);
    const entries = (yield* ledger(path, yield* readText(path))).filter((e) => map.keys.get(e.key) === id);
    if (entries.length < 2) {
      return;
    }
    const first = entries[0];
    const place = where(first, (yield* Paths).home, ", ");
    const keys = new Set(entries.map((e) => e.key));
    yield* Console.log(
      `${id} ${cause.name} has now happened ${count(entries.length, "time")} under ${count(keys.size, "key")}; the first: ${first.at?.slice(0, 10) ?? "null"}${place ? ` (${place})` : ""}.`,
    );
    yield* Console.log(
      cause.against === "process"
        ? "It counts against the process, not the desks: file an issue that removes or simplifies the step that caused it, instead of adding a check on the desks."
        : cause.against === "conduct"
          ? "A mistake seen twice is fixed in the system: file an issue for a rule in SHEP.md or a skill, or a check that catches it, instead of fixing it by hand again."
          : "A mistake seen twice is fixed in the system: file an issue for a guardrail (a lint rule, a test, the guard, or a doctor check) instead of fixing it by hand again.",
    );
  });

// Count in ledger order, before sorting the keys: the first entry and the issue
// order belong to the group, not its most frequent key.
const summarize = (all: Array<Entry>, map: Groups) => {
  const sets = Map.groupBy(all, (e) => map.keys.get(e.key) ?? null);
  const ids: Array<string | null> = [...map.groups.keys()].sort(byBytes);
  if (sets.has(null)) {
    ids.push(null);
  }
  return ids
    .map((id) => {
      const groupInfo = id === null ? undefined : map.groups.get(id);
      const rows = sets.get(id) ?? [];
      const issues = new Map<string, { id: string; repo?: string }>();
      for (const row of rows) {
        if (row.issue) {
          const issue = { id: row.issue, ...(row.repo ? { repo: row.repo } : null) };
          issues.set(compact(issue), issue);
        }
      }
      const keys = [...Map.groupBy(rows, (e) => e.key)]
        .sort(([a, x], [b, y]) => y.length - x.length || byBytes(x[0].at ?? "", y[0].at ?? "") || byBytes(a, b))
        .map(([key, entries]) => ({
          key,
          count: entries.length,
          entries: entries.map((entry) => {
            const { key: _key, ...rest } = entry;
            return rest;
          }),
        }));
      return {
        id,
        name: groupInfo?.name ?? null,
        against: groupInfo?.against ?? null,
        count: rows.length,
        keys,
        issues: [...issues.values()],
        first: rows[0]?.at ?? "~",
      };
    })
    .sort((a, b) => Number(a.id === null) - Number(b.id === null) || b.count - a.count || byBytes(a.first, b.first))
    .map((summary) => {
      const { first: _first, ...rest } = summary;
      return rest;
    });
};

// The ledger by group, [] with no ledger yet.
export const mistakeGroups = Effect.gen(function* () {
  const dir = yield* stateDir;
  const path = `${dir}/mistakes.jsonl`;
  const text = yield* contents(path);
  if (!text) {
    return [];
  }
  const map = yield* readGroups(dir);
  return summarize(yield* ledger(path, text), map);
});

const listMistakes = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const flag = args.join(" ");
    if (flag && flag !== "--json") {
      return yield* badUsage(MISTAKE);
    }
    const groups = yield* mistakeGroups;
    if (groups.length === 0) {
      return yield* Console.log(
        flag
          ? "[]"
          : 'no mistakes recorded yet; record one with: bercail shep mistake KEY "WHAT" --group ID [--repo DIR] [--issue ID]',
      );
    }
    if (flag) {
      return yield* Console.log(compact(groups));
    }
    const { home } = yield* Paths;
    for (const g of groups) {
      const title =
        g.id === null
          ? 'no group (bercail shep mistake group ID "NAME" --against KIND KEY... puts a key in one)'
          : `${g.id} ${g.name} (counts against ${againstText(g.against ?? "")})`;
      yield* Console.log(`${title}: ${count(g.count, "time")}, ${count(g.keys.length, "key")}`);
      for (const key of g.keys) {
        yield* Console.log(`  ${key.key}: ${count(key.count, "time")}`);
        for (const entry of key.entries) {
          const place = where(entry, home, " · ");
          yield* Console.log(
            `    ${entry.at?.slice(0, 10) ?? "null"}  ${place ? `${place}: ` : ""}${entry.what ?? ""}`,
          );
        }
      }
    }
  });

export const store = (verb: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (verb === "remember" || verb === "forget") {
      const dir = yield* stateDir;
      yield* makeDirectory(dir, { recursive: true });
      const write = verb === "remember" ? remember : forget;
      return yield* (yield* Locks)
        .withLock(`${dir}/preferences.lock`, write(`${dir}/preferences.md`, args))
        .pipe(
          Effect.catchTag("LockHeld", (e) =>
            problem(`rules busy: ${e.message}; check bercail shep list before retrying`),
          ),
        );
    }
    if (verb === "list") {
      if (args.length > 0) {
        return yield* badUsage("usage: bercail shep list");
      }
      const lines = yield* rules;
      return yield* Console.log(
        lines.length
          ? lines.map(listed).join("\n")
          : 'no standing rules yet; add one with: bercail shep remember "RULE" [--scope SCOPE]',
      );
    }
    if (args[0] === "list") {
      return yield* listMistakes(args.slice(1));
    }
    if (args[0] === "group") {
      return yield* group(args.slice(1));
    }
    return yield* record(args);
  }).pipe(Effect.catch((error) => (error._tag === "ExitWith" ? Effect.fail(error) : problem(error.message))));
