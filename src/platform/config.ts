// config.toml: its keys and their types as one Schema, read with the same
// subset reader as bash (lib/toml.sh). Every key bercail reads is in ConfigFile,
// those only bash reads too.
import { isUtf8 } from "node:buffer";
import { Context, Effect, FileSystem, Layer, Option, Schema, SchemaAST } from "effect";
import { Paths } from "./capabilities.ts";
import type { TomlRecord, TomlValue } from "./toml.ts";
import { get, records } from "./toml.ts";

const key = Schema.optionalKey;
const Argv = Schema.Array(Schema.String);

const GitBackend = Schema.Literals(["gh", "gt", "origin", "entire"]);

export const ConfigFile = Schema.Struct({
  layout: key(
    Schema.Struct({
      review: key(Schema.String),
      auto_review: key(Schema.Boolean),
      focus_follows_mouse: key(Schema.Boolean),
    }),
  ),
  bstack: key(
    Schema.Struct({
      claude: key(Schema.String),
      fable: key(Schema.String),
      gpt: key(Schema.String),
      opencode: key(Schema.String),
      effort: key(Schema.String),
      lead: key(Schema.String),
      build: key(Schema.String),
      judge: key(Schema.String),
      statechart: key(Schema.Boolean),
      compact_at: key(Schema.Int),
      exa_key_ref: key(Schema.String),
      aa_key_ref: key(Schema.String),
      op_service_account: key(Schema.String),
    }),
  ),
  models: key(
    Schema.Struct({
      lead: key(Argv),
      autopilot: key(Argv),
      shep: key(Argv),
      discuss: key(Argv),
      background: key(Argv),
      builder: key(Argv),
      builder_small: key(Argv),
      judge: key(Argv),
      web_reader: key(Argv),
    }),
  ),
  beads: key(Schema.Struct({ dolt: key(Schema.Boolean) })),
  shep: key(
    Schema.Struct({
      model: key(Schema.String),
      compact_at: key(Schema.Int),
      keep_recent: key(Schema.Int),
      rollover: key(Schema.Boolean),
      spawn_timeout: key(Schema.Int),
      decision_timeout: key(Schema.Int),
    }),
  ),
  tests: key(Schema.Struct({ slots: key(Schema.Int) })),
  todo: key(Schema.Struct({ backend: key(Schema.String) })),
  herdr: key(Schema.Struct({ backend: key(Schema.String) })),
  // A main checkout's path, then its backend.
  git: key(Schema.Record(Schema.String, GitBackend)),
  // [policy."<repo>"], [desk_secrets."<repo>"] and [routine.<name>]: a table each.
  policy: key(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        push: key(Schema.String),
        integrate: key(Schema.String),
        pr_draft: key(Schema.Boolean),
        release: key(Schema.String),
        agent_may_release: key(Schema.Boolean),
        merge_reversible: key(Schema.Boolean),
        rebase_keeps_pick: key(Schema.Boolean),
        rules: key(Schema.String),
      }),
    ),
  ),
  desk_secrets: key(Schema.Record(Schema.String, Schema.Struct({ op_service_account: key(Schema.String) }))),
  routine: key(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        run: key(Schema.String),
        command: key(Argv),
        at: key(Schema.String),
        every: key(Schema.String),
        repo: key(Schema.String),
        hours: key(Schema.String),
        review_budget_mode: key(Schema.String),
        label: key(Schema.String),
        source: key(Schema.String),
        source_command: key(Argv),
        skip: key(Argv),
        go_plan: key(Schema.Literals(["go", "go-plus", "go-teams"])),
      }),
    ),
  ),
});
export type ConfigFile = typeof ConfigFile.Type;

// The tables that take a name ([policy."<repo>"]), and every "table key" a
// table reads, those that hold a list too. [git]'s keys are paths.
const keyed = new Set<string>();
const known = new Set<string>();
const lists = new Set<string>();
const walk = (ast: SchemaAST.AST, table: string) => {
  if (!SchemaAST.isObjects(ast)) {
    return;
  }
  for (const { name, type } of ast.propertySignatures) {
    const key = String(name);
    const each = SchemaAST.isObjects(type) ? type.indexSignatures[0]?.type : undefined;
    if (SchemaAST.isObjects(type) && type.propertySignatures.length > 0) {
      walk(type, table ? `${table}.${key}` : key);
    } else if (each && SchemaAST.isObjects(each)) {
      keyed.add(key);
      walk(each, key);
    } else if (table) {
      known.add(`${table} ${key}`);
      if (SchemaAST.isArrays(type)) {
        lists.add(`${table} ${key}`);
      }
    }
  }
};
walk(ConfigFile.ast, "");
export const knownKeys: ReadonlySet<string> = known;
export const listKeys: ReadonlySet<string> = lists;

// A named table goes by its kind; a bare [policy] or one
// nested deeper names nothing a key could belong to.
export const tableName = (section: ReadonlyArray<string>) => {
  const [kind = ""] = section;
  if (!keyed.has(kind) || section.length > 2) {
    return section.join(".");
  }
  return section.length === 2 ? kind : "";
};

const bareName = (s: string) => (/^[A-Za-z0-9_-]+$/.test(s) ? s : JSON.stringify(s));

// A value as jq's tojson writes it: a number as written (-0, digits past
// 2^53), and DEL escaped in a string.
export const json = (v: TomlValue): string => {
  if (Array.isArray(v)) {
    return `[${v.map(json).join(",")}]`;
  }
  if (typeof v === "string") {
    return JSON.stringify(v).replaceAll("\u007f", String.raw`\u007f`);
  }
  return Object.is(v, -0) ? "-0" : String(v);
};

// jq's "\(v)": a string as it is, anything else as JSON. `.value // .raw`
// takes raw for a false value too, and false has none.
const shown = (record: { readonly value?: TomlValue; readonly raw?: string }) => {
  const v = record.value === false || record.value === undefined ? (record.raw ?? null) : record.value;
  return v === null ? "null" : typeof v === "string" ? v : json(v);
};

const choices = (words: ReadonlyArray<string>) => `${words.slice(0, -1).join(", ")}, or ${words.at(-1)}`;

// For doctor: keys nothing reads, [git] values that are no backend, and
// lines the reader cannot take, each named once. None of them is a failure.
export const problems = (all: ReadonlyArray<TomlRecord>): ReadonlyArray<string> => {
  const lines = all.flatMap((record) => {
    if ("error" in record) {
      return [`unread  config.toml line ${record.line}: ${record.error}`];
    }
    if (record.section.length === 1 && record.section[0] === "git") {
      const value = "value" in record ? record.value : record.raw;
      return Schema.is(GitBackend)(value)
        ? []
        : [`unknown  [git] ${bareName(record.key)} = ${shown(record)} (use ${choices(GitBackend.literals)})`];
    }
    return knownKeys.has(`${tableName(record.section)} ${record.key}`)
      ? []
      : [`unknown  [${record.section.map(bareName).join(".")}] ${record.key} (nothing reads it)`];
  });
  return [...new Set(lines)];
};

interface Tree {
  readonly [key: string]: Tree | TomlValue;
}
const isTree = (v: Tree | TomlValue | undefined): v is Tree => typeof v === "object" && !Array.isArray(v);

// The value at PATH set in a copy of TREE.
const setIn = (tree: Tree, [head, ...rest]: ReadonlyArray<string>, value: TomlValue): Tree => {
  if (head === undefined) {
    return tree;
  }
  const child = tree[head];
  return { ...tree, [head]: rest.length === 0 ? value : setIn(isTree(child) ? child : {}, rest, value) };
};

// The last record of each key, of any kind, in file order.
const lastOfEach = (all: ReadonlyArray<TomlRecord>) => [
  ...new Map(
    all.flatMap((record) =>
      "key" in record ? [[JSON.stringify([...record.section, record.key]), record] as const] : [],
    ),
  ).values(),
];

// The typed view: each key's last line, kept when it is of the key's type. A
// last line of the wrong type, or outside the subset, leaves the key unset,
// not at an earlier line's value; a key nothing reads is left out.
export const decode = (all: ReadonlyArray<TomlRecord>): ConfigFile => {
  const fits = Schema.is(ConfigFile);
  let tree: Tree = {};
  for (const record of lastOfEach(all)) {
    if ("value" in record) {
      const next = setIn(tree, [...record.section, record.key], record.value);
      if (fits(next)) {
        tree = next;
      }
    }
  }
  return Schema.decodeUnknownSync(ConfigFile)(tree);
};

// toml_value, for what bash still reads as text: the key's last line, a string
// as it is, anything else as jq writes it, a raw value as written.
const recordText = (record: ReturnType<typeof get>) => {
  if (record === undefined) {
    return undefined;
  }
  if ("raw" in record) {
    return record.raw;
  }
  return typeof record.value === "string" ? record.value : json(record.value);
};

export const text = (all: ReadonlyArray<TomlRecord>, section: ReadonlyArray<string>, key: string) =>
  recordText(get(all, section, key));

// $(toml_value "$BERCAIL_USER_CONFIG" SECTION KEY), such as a bstack pin or the
// backend: Bash drops physical NULs before jq renders an array. Removing them
// after JSON encoding would leave six literal escape bytes.
export const configValue = (all: ReadonlyArray<TomlRecord>, section: ReadonlyArray<string>, key: string) => {
  const record = get(all, section, key);
  const result =
    record && "value" in record && typeof record.value === "object"
      ? json(record.value.map((item) => (typeof item === "string" ? item.replaceAll("\0", "") : item)))
      : recordText(record);
  return result?.replaceAll("\0", "").replace(/\n+$/, "");
};

// config.toml as this run found it: none when there is no file.
export class UserConfig extends Context.Service<
  UserConfig,
  {
    readonly file: string;
    readonly records: Option.Option<ReadonlyArray<TomlRecord>>;
    // Missing config means defaults. The guard cannot assume that on a read error.
    readonly unreadable?: boolean;
    readonly config: ConfigFile;
    // The bytes behind records were UTF-8: a U+FFFD in a value is the file's own.
    readonly utf8: boolean;
  }
>()("bercail/UserConfig") {}

export const readUserConfig = (configFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // Follow dotfile links, but do not open a FIFO: a read would wait for a writer.
    // Decoded as readFileString does, U+FFFD for bytes that are not UTF-8.
    const { bytes, unreadable } = yield* fs.readFile(configFile).pipe(
      Effect.when(fs.stat(configFile).pipe(Effect.map((info) => info.type === "File"))),
      Effect.match({
        onSuccess: (bytes) => ({ bytes, unreadable: Option.isNone(bytes) }),
        onFailure: (error) => ({ bytes: Option.none<Uint8Array>(), unreadable: error.reason._tag !== "NotFound" }),
      }),
    );
    // records strips the first BOM, as Bash does; the decoder must not strip a second.
    const found = Option.map(bytes, (read) => records(new TextDecoder("utf-8", { ignoreBOM: true }).decode(read)));
    return UserConfig.of({
      file: configFile,
      records: found,
      unreadable,
      config: decode(Option.getOrElse(found, () => [])),
      utf8: Option.exists(bytes, isUtf8),
    });
  });

export const UserConfigLive = Layer.effect(
  UserConfig,
  Effect.flatMap(Paths, ({ configFile }) => readUserConfig(configFile)),
);
