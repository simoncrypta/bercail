// bash's _config_edit, and the _config_* helpers named below, that lib/config.sh
// had through 5b0933c7 (tests/fixtures/config-edit.json holds what it made): set or
// unset one key of config.toml's text, line for line as its awk rewrote it. No
// I/O: the caller reads and writes.
import { Option, Schema } from "effect";
import { json, knownKeys, listKeys, tableName } from "./config.ts";
import type { TomlRecord } from "./toml.ts";
import { get, records, section, tables } from "./toml.ts";

export type ConfigChange =
  | { readonly op: "set"; readonly section: string; readonly key: string; readonly value: string }
  | { readonly op: "add"; readonly section: string; readonly key: "command"; readonly value: ReadonlyArray<string> }
  | { readonly op: "unset"; readonly section: string; readonly key: string };

const BARE = /^[A-Za-z0-9_-]+$/;
const name = (s: string) => (BARE.test(s) ? s : json(s));

const same = (a: ReadonlyArray<string> | null, b: ReadonlyArray<string>) =>
  a !== null && a.length === b.length && a.every((part, i) => part === b[i]);

// The lines as awk reads them; awk writes each back with its newline, the last too.
const split = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
const join = (lines: ReadonlyArray<string>) => lines.map((line) => `${line}\n`).join("");

const canon = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === "bigint" ? { bigint: String(v) } : v));

// Every record but the key's own, without line numbers: what must read the same.
const others = (all: ReadonlyArray<TomlRecord>, path: ReadonlyArray<string>, key: string) =>
  canon(all.flatMap((r) => ("key" in r && same(r.section, path) && r.key === key ? [] : [{ ...r, line: 0 }])));

// _config_line_record: one line's key and value as the reader takes it alone.
const lineRecord = (line: string) => {
  const found = records(`${line}\n`).find((r) => "key" in r);
  return found === undefined ? undefined : { found, text: canon({ ...found, line: 0, section: [] }) };
};

// _config_comment: what follows the value on LINE, the space before it included.
const comment = (line: string) => {
  const whole = lineRecord(line)?.text;
  if (whole === undefined) {
    return "";
  }
  for (let i = 1; i < line.length; i++) {
    if (line[i] === "#" && lineRecord(line.slice(0, i))?.text === whole) {
      return `${/[ \t]*$/.exec(line.slice(0, i))?.[0] ?? ""}${line.slice(i)}`;
    }
  }
  return "";
};

// _config_drop_table: the empty table whose header is line H (N: the next
// header's, 0 at the end), the blank lines under it, and at the end the blank
// lines above it. A comment in it, or on its header, keeps it.
const dropTable = (text: string, h: number, n: number) => {
  const l = split(text);
  const to = n ? n - 1 : l.length;
  const filled = (i: number) => /[^ \t]/.test(l[i - 1] ?? "");
  let keep = (l[h - 1] ?? "").includes("#");
  for (let i = h + 1; i <= to; i++) {
    keep ||= filled(i);
  }
  let from = h;
  while (!n && from > 1 && !filled(from - 1)) {
    from--;
  }
  return join(l.filter((_, i) => keep || i + 1 < from || i + 1 > to));
};

// The card must show each word as written, without line breaks or direction controls.
export const visible = (word: string) => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(word);

const readList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

// A list key's VALUE as given to set, or what is wrong with it.
const listValue = (value: string) => {
  const list = Option.getOrUndefined(readList(value));
  if (list === undefined) {
    return `takes a one-line JSON array of strings, like '["one", "two"]'`;
  }
  return visible(value) && list.every(visible)
    ? list
    : "would hold a line break, a control character or an invisible one; leave it out";
};

// Set or unset one key of TEXT, config.toml as read (FILE names it in errors):
// only a key bercail reads, and only its line. true, false and whole numbers go
// in bare, a list key's JSON array as a one-line array, anything else as a
// string. A new key goes at the end of its table, a new table at the end of the
// file; an unset drops a table left with nothing in it. The error names the fix,
// for a key it cannot place, or when the file would read differently anywhere else.
export const editConfig = (
  text: string,
  file: string,
  change: ConfigChange,
): { readonly text: string } | { readonly error: string } => {
  const { section: header, key } = change;
  const path = section(header);
  if (path === undefined || path.length === 0) {
    return {
      error: `${header} is not a table name; write it as a header names it: shep, routine.deps, 'policy."~/Work/a"'`,
    };
  }
  if (!same(path, ["git"]) && !knownKeys.has(`${tableName(path)} ${key}`)) {
    return { error: `bercail reads no [${header}] ${key}; docs/config.md lists the keys it reads` };
  }
  const isList = change.op === "set" && listKeys.has(`${tableName(path)} ${key}`);
  if (isList && key === "command") {
    return {
      error:
        "config set does not write a routine's command: bercail routine enable <name> --at <when> --command '<json>' adds a new routine; change an existing one's by hand",
    };
  }
  const value = change.op === "unset" ? "" : isList ? listValue(change.value) : change.value;
  if (isList && typeof value === "string") {
    return { error: `[${header}] ${key} ${value}` };
  }
  const keytext = name(key);
  const want =
    change.op === "unset"
      ? ""
      : typeof value === "string" && /^(true|false|-?(0|[1-9][0-9]*))$/.test(value)
        ? value
        : json(value);
  const written = typeof value === "string" ? want : `[${value.map(json).join(", ")}]`;
  const read = records(text);
  const before = others(read, path, key);
  const headers = tables(text).filter((t) => same(t.section, path));
  const at = read.filter((r) => "key" in r && same(r.section, path) && r.key === key);
  if (headers.length > 1 || at.length > 1) {
    return { error: `[${header}] or its ${key} appears twice in ${file}; remove one by hand first` };
  }
  if (change.op === "add" && headers.length > 0) {
    return { error: `[${header}] already exists in ${file}; use a new routine name` };
  }
  let next = text;
  const lines = split(text);
  if (at[0] !== undefined) {
    const line = lines[at[0].line - 1] ?? "";
    const alone = lineRecord(line)?.found;
    if ((alone && "key" in alone ? alone.key : "") !== key) {
      return { error: `[${header}] ${key} is a multi-line value in ${file}; change it by hand` };
    }
    // Its first line reads as the key alone, and the lines under it would stay.
    if ((isList || change.op === "unset") && alone && "raw" in alone && alone.raw.startsWith("[")) {
      return { error: `[${header}] ${key} is a list bercail cannot read as one line in ${file}; change it by hand` };
    }
    if (change.op === "set" && !isList && alone && "value" in alone && Array.isArray(alone.value)) {
      return { error: `[${header}] ${key} is an array in ${file}; change it by hand` };
    }
    if (change.op === "set") {
      lines[at[0].line - 1] = `${/^[ \t]*/.exec(line)?.[0] ?? ""}${keytext} = ${written}${comment(line)}`;
    } else {
      lines.splice(at[0].line - 1, 1);
    }
    next = join(lines);
  } else if (change.op === "set" && headers[0] !== undefined) {
    const last = read.findLast((r) => same(r.section, path))?.line ?? headers[0].line;
    lines.splice(last, 0, `${keytext} = ${written}`);
    next = join(lines);
  } else if (change.op !== "unset") {
    // A blank line after what is there, which ends in a newline first.
    next = next === "" ? "" : `${next.replace(/([^\n])$/, "$1\n")}\n`;
    next += `[${path.map(name).join(".")}]\n${keytext} = ${written}\n`;
  }
  if (change.op === "unset" && headers[0] !== undefined && !records(next).some((r) => same(r.section, path))) {
    const h = headers[0].line;
    next = dropTable(next, h, tables(next).find((t) => t.line > h)?.line ?? 0);
  }
  // The key reads back as WANT, as bash's toml_get text did. The reader keeps a \b,
  // \f or \u escape as written, so a control character or DEL fails here as there.
  const after = records(next);
  const last = get(after, path, key);
  const reads =
    change.op === "unset" ? last === undefined : last !== undefined && "value" in last && json(last.value) === want;
  if (others(after, path, key) !== before || !reads) {
    return { error: `could not change [${header}] ${key} alone in ${file}; change it by hand` };
  }
  return { text: next };
};
