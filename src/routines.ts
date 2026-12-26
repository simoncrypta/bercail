// lib/routine.sh's reading of config.toml in TypeScript: each [routine.<name>]
// and what is wrong with it, as routine_entries' jq program gives them, so bash
// and the compiled bercail read one entry alike. tests/routines.test.ts holds
// the two together. No I/O: the caller reads the file.
import { json } from "./platform/config.ts";
import type { TomlRecord, TomlValue } from "./platform/toml.ts";

// The built-ins whose query is bercail routine query <built-in> <name>. The others are lib/routine/<name>.sh.
export const COMPILED_QUERIES = ["deps", "entire-dispatch", "issues", "mistakes", "models", "night", "rules"];

// The built-ins a routine's run may name, as routine_builtins lists them.
// tests/routines.test.ts fails when the two lists differ.
export const ROUTINE_BUILTINS = [
  "cleanup",
  "deps",
  "entire-dispatch",
  "issues",
  "mistakes",
  "models",
  "night",
  "rules",
];

// A key's value. null is jq's `.value // .raw` on a false, which has no raw,
// and a key the routine does not write.
type Field = TomlValue | null;

// {name, run, command, at, every, errors}: errors says what is wrong, in words.
export interface RoutineEntry {
  readonly name: string;
  readonly run: Field;
  readonly command: Field;
  readonly at: Field;
  readonly every: Field;
  readonly errors: ReadonlyArray<string>;
  // Both issues and night read repo, each with its own keys below.
  readonly repo?: Field;
  // night
  readonly hours?: Field;
  readonly review_budget_mode?: Field;
  // issues
  readonly label?: Field;
  readonly source?: Field;
  readonly source_command?: Field;
}

// _routine_label: the routine's name as config.toml writes it.
export const routineLabel = (name: string) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : json(name));

// jq's test(): ^ is the start of the text, and $ its end or the line break
// that ends it.
export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\n?$/;
export const AT = /^((Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?([01][0-9]|2[0-3]):[0-5][0-9]\n?$/;
const EVERY = /^[1-9][0-9]*[mhd]\n?$/;
const HOURS = /^([01][0-9]|2[0-3])-([01][0-9]|2[0-3])\n?$/;

// jq's "\(v)": a string as it is, anything else as JSON.
const shown = (v: Field) => (v === null ? "null" : typeof v === "string" ? v : json(v));

export const isArgv = (v: Field): v is ReadonlyArray<string> =>
  Array.isArray(v) && v.length > 0 && v.every((item) => typeof item === "string");
const isText = (v: Field) => typeof v === "string" && v !== "";

const entry = (name: string, keys: ReadonlyMap<string, Field>): RoutineEntry => {
  const has = (key: string) => keys.has(key);
  const at = (key: string) => keys.get(key) ?? null;
  const given = (key: string, fallback: string) => (has(key) ? at(key) : fallback);
  const [run, command, source, every] = [at("run"), at("command"), given("source", "beads"), at("every")];
  const issues = run === "issues";
  const night = run === "night";
  const budgetMode = given("review_budget_mode", "blocking");

  const runs = () => {
    if (has("run") && has("command")) {
      return ["run and command are both set"];
    }
    if (!has("run") && !has("command")) {
      return ["no run or command"];
    }
    if (has("run")) {
      return typeof run === "string" && ROUTINE_BUILTINS.includes(run)
        ? []
        : [`no built-in ${shown(run)} (lib/routine/<name>.sh)`];
    }
    return isArgv(command) ? [] : ['command must be a list of strings, like ["~/bin/check", "--json"]'];
  };
  const issueSource = () => {
    if (source !== "beads" && source !== "command") {
      return [`source must be beads or command, not ${shown(source)}`];
    }
    if (source === "command") {
      if (!has("source_command")) {
        return ['source = "command" needs source_command, like ["~/bin/issues", "--json"]'];
      }
      return isArgv(at("source_command"))
        ? []
        : ['source_command must be a list of strings, like ["~/bin/issues", "--json"]'];
    }
    return has("source_command") ? ['source_command is read only with source = "command"'] : [];
  };
  const repo = () => {
    if (!has("repo")) {
      return [];
    }
    if (issues || night) {
      return isText(at("repo")) ? [] : ['repo must be a path, like "~/Work/bercail"'];
    }
    return ['repo is read only with run = "issues" or "night"'];
  };
  const hours = () => {
    if (!has("hours")) {
      return [];
    }
    const window = at("hours");
    return typeof window === "string" &&
      (window === "all" || (HOURS.test(window) && window.slice(0, 2) !== window.slice(3, 5)))
      ? []
      : [`hours must be all or two different hours, like 22-08, not ${shown(window)}`];
  };
  const nightKeys = () =>
    night
      ? [
          ...hours(),
          ...(budgetMode === "blocking" || budgetMode === "advisory"
            ? []
            : [`review_budget_mode must be blocking or advisory, not ${shown(budgetMode)}`]),
        ]
      : ["hours", "review_budget_mode"].flatMap((key) => (has(key) ? [`${key} is read only with run = "night"`] : []));
  const issueKeys = () =>
    issues
      ? [...(has("label") && !isText(at("label")) ? ['label must be a label, like "routine"'] : []), ...issueSource()]
      : ["label", "source", "source_command"].flatMap((key) =>
          has(key) ? [`${key} is read only with run = "issues"`] : [],
        );
  const schedule = () => {
    if (has("at") && has("every")) {
      return ["at and every are both set"];
    }
    if (!has("at") && !has("every")) {
      return ["no at or every"];
    }
    if (has("at")) {
      const when = at("at");
      return typeof when === "string" && AT.test(when)
        ? []
        : [`at must be HH:MM, or a day and HH:MM such as Mon 08:00, not ${shown(when)}`];
    }
    return typeof every === "string" && EVERY.test(every)
      ? []
      : [`every must be <n>m, <n>h or <n>d, at least 1m, not ${shown(every)}`];
  };

  const read = {
    name,
    run,
    command,
    at: at("at"),
    every,
    errors: NAME.test(name)
      ? [...runs(), ...repo(), ...nightKeys(), ...issueKeys(), ...schedule()]
      : ["a name is letters, digits, - and _, at most 64 of them"],
  };
  if (issues) {
    return {
      ...read,
      repo: given("repo", "~/Work/bercail"),
      label: given("label", "routine"),
      source,
      source_command: at("source_command"),
    };
  }
  return night
    ? { ...read, repo: given("repo", "~/Work/bercail"), hours: given("hours", "22-08"), review_budget_mode: budgetMode }
    : read;
};

// routine_entries: each [routine.<name>] of config.toml, in the order the file
// first names them. A key's last line is its value.
export const routineEntries = (records: ReadonlyArray<TomlRecord>): ReadonlyArray<RoutineEntry> => {
  // Maps, for jq's order: an object would put a name of digits first.
  const routines = new Map<string, Map<string, Field>>();
  for (const record of records) {
    const [table, name] = record.section ?? [];
    if (!("key" in record) || record.section.length !== 2 || table !== "routine" || name === undefined) {
      continue;
    }
    const value = "raw" in record ? record.raw : record.value === false ? null : record.value;
    routines.set(name, (routines.get(name) ?? new Map<string, Field>()).set(record.key, value));
  }
  return [...routines].map(([name, keys]) => entry(name, keys));
};
