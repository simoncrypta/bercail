// lib/toml.sh in TypeScript: the same subset and the same records, so bash and
// the compiled bercail read one config alike. Strings (basic, literal,
// multi-line), true and false, whole numbers, and one-line arrays of those.
// No I/O: the caller reads the file.

// A whole number past 2^53 is a bigint, so it stays as written.
type Scalar = string | number | bigint | boolean;
export type TomlValue = Scalar | ReadonlyArray<Scalar>;

interface Keyed {
  readonly section: ReadonlyArray<string>;
  readonly key: string;
  readonly line: number;
}

// One per key, in file order. `raw` is a value outside the subset, as written
// (a bare word, 1.5, a nested array). `error` is a line it cannot read; its
// section is null after a malformed header, until the next good one.
export type TomlRecord =
  | (Keyed & { readonly value: TomlValue })
  | (Keyed & { readonly raw: string })
  | { readonly section: ReadonlyArray<string> | null; readonly error: string; readonly line: number };

// All that may follow a value or a header: white space and a comment.
const REST = /^[ \t]*(#.*)?$/s;
const ESCAPES = new Map([
  ["n", "\n"],
  ["t", "\t"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);

// Any other escape stays as written, backslash and all.
const escaped = (c: string) => ESCAPES.get(c) ?? `\\${c}`;

const isQuote = (c: string) => c === '"' || c === "'";

const blank = (s: string, from: number) => {
  let i = from;
  while (s[i] === " " || s[i] === "\t") {
    i++;
  }
  return i;
};

// A one-line string whose opening quote is at `at`: its text, and where it ends.
const readString = (s: string, at: number) => {
  const quote = s.charAt(at);
  let text = "";
  for (let i = at + 1; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === quote) {
      return { text, end: i + 1 };
    }
    text += c === "\\" && quote === '"' ? escaped(s.charAt(++i)) : c;
  }
  return undefined;
};

// A multi-line string's body. In a basic one, a backslash ending a line eats
// the line break and the white space after it.
const multiLine = (quote: string, body: string) =>
  quote === "'''" ? body : body.replaceAll(/\\(\n[ \t\n]*|.?)/gs, (_, c: string) => (c[0] === "\n" ? "" : escaped(c)));

// A key or one part of a name, bare or quoted: its text, and where it ends.
const readWord = (s: string, at: number) => {
  if (isQuote(s.charAt(at))) {
    return readString(s, at);
  }
  const bare = /^[A-Za-z0-9_-]+/.exec(s.slice(at))?.[0];
  return bare === undefined ? undefined : { text: bare, end: at + bare.length };
};

// A dotted name: its path and where it stops. A quoted part is one component,
// dots and all.
const readName = (s: string) => {
  const path: Array<string> = [];
  let i = blank(s, 0);
  while (i < s.length && s[i] !== "]") {
    const part = readWord(s, i);
    if (!part) {
      return undefined;
    }
    path.push(part.text);
    i = blank(s, part.end);
    if (s[i] !== ".") {
      break;
    }
    i = blank(s, i + 1);
  }
  return { path, end: i };
};

const whole = (word: string) => (Number.isSafeInteger(Number(word)) ? Number(word) : BigInt(word));

const scalar = (word: string) =>
  word === "true" ? true : word === "false" ? false : /^-?(0|[1-9][0-9]*)$/.test(word) ? whole(word) : undefined;

// A one-line array. No nesting, and no comma before the closing bracket.
const readArray = (s: string) => {
  const items: Array<Scalar> = [];
  let i = blank(s, 1);
  while (s[i] !== "]") {
    const word = /^[^,\] \t]*/.exec(s.slice(i))?.[0] ?? "";
    const item = isQuote(s.charAt(i)) ? readString(s, i) : { text: scalar(word), end: i + word.length };
    if (item?.text === undefined) {
      return undefined;
    }
    items.push(item.text);
    i = blank(s, item.end);
    if (s[i] === ",") {
      i = blank(s, i + 1);
      if (s[i] === "]") {
        return undefined;
      }
    } else if (s[i] !== "]") {
      return undefined;
    }
  }
  return REST.test(s.slice(i + 1)) ? items : undefined;
};

// A one-line value, or the text as written when it is outside the subset.
const readValue = (s: string): { value: TomlValue } | { raw: string } => {
  let value: TomlValue | undefined;
  let written = s;
  if (isQuote(s.charAt(0))) {
    const str = readString(s, 0);
    if (str && REST.test(s.slice(str.end))) {
      value = str.text;
    }
  } else if (s.startsWith("[")) {
    value = readArray(s);
  } else {
    written = s.replace(/[ \t]*(#.*)?$/s, "");
    value = scalar(written);
  }
  return value === undefined ? { raw: written.replace(/[ \t]+$/, "") } : { value };
};

// A line's key and what follows its `=`, or why it is not one.
const readPair = (line: string) => {
  const s = line.slice(blank(line, 0));
  const key = readWord(s, 0);
  if (!key && isQuote(s.charAt(0))) {
    return "malformed key";
  }
  const eq = blank(s, key?.end ?? 0);
  if (!key || s[eq] !== "=") {
    return "not a key = value line";
  }
  return { key: key.text, rest: s.slice(blank(s, eq + 1)) };
};

// A table header and its line, as toml_tables gives them.
export interface TomlTable {
  readonly section: ReadonlyArray<string>;
  readonly line: number;
}

const parse = (text: string) => {
  const records: Array<TomlRecord> = [];
  const tables: Array<TomlTable> = [];
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  // null while a malformed header hides the keys under it.
  let section: ReadonlyArray<string> | null = [];
  let open: { quote: string; key: string; body: string } | undefined;
  let line = 0;
  const emit = (key: string, read: { value: TomlValue } | { raw: string }) => {
    if (section !== null) {
      records.push({ section, key, ...read, line });
    }
  };
  const bad = (error: string) => {
    records.push({ section, error, line });
  };
  for (const crlf of lines) {
    const s = crlf.replace(/\r$/, "");
    line++;
    if (open) {
      const close = s.indexOf(open.quote);
      if (close < 0) {
        open.body += `${s}\n`;
      } else {
        emit(open.key, { value: multiLine(open.quote, open.body + s.slice(0, close)) });
        open = undefined;
      }
      continue;
    }
    if (/^[ \t]*(#|$)/.test(s)) {
      continue;
    }
    const header = /^[ \t]*\[(.*)$/s.exec(s)?.[1];
    if (header !== undefined) {
      const name = readName(header);
      if (name && header[name.end] === "]" && REST.test(header.slice(name.end + 1))) {
        section = name.path;
        tables.push({ section, line });
      } else {
        section = null;
        bad("malformed table");
      }
      continue;
    }
    const pair = readPair(s);
    if (typeof pair === "string") {
      bad(pair);
      continue;
    }
    const quote = pair.rest.slice(0, 3);
    if (quote !== '"""' && quote !== "'''") {
      emit(pair.key, readValue(pair.rest));
      continue;
    }
    const body = pair.rest.slice(3);
    const close = body.indexOf(quote);
    // A line break right after the opening quotes is not part of the string.
    if (close < 0) {
      open = { quote, key: pair.key, body: body === "" ? "" : `${body}\n` };
    } else if (REST.test(body.slice(close + 3))) {
      emit(pair.key, { value: multiLine(quote, body.slice(0, close)) });
    } else {
      bad("malformed value");
    }
  }
  if (open) {
    bad(`multi-line string for ${open.key} never closes`);
  }
  return { records, tables };
};

export const records = (text: string): ReadonlyArray<TomlRecord> => parse(text).records;

// toml_tables: each header, in file order. One inside a multi-line string is
// none, and a malformed one is left out (records names it).
export const tables = (text: string): ReadonlyArray<TomlTable> => parse(text).tables;

// toml_section: a dotted name as a header writes it (layout, policy."~/a.b"),
// as its path. None when it is not one.
export const section = (name: string) => {
  const read = readName(name);
  return read && blank(name, read.end) === name.length ? read.path : undefined;
};

// The key's last record in the section: a later line wins.
export const get = (all: ReadonlyArray<TomlRecord>, section: ReadonlyArray<string>, key: string) =>
  all.findLast(
    (r): r is Extract<TomlRecord, Keyed> =>
      "key" in r &&
      r.key === key &&
      r.section.length === section.length &&
      r.section.every((part, i) => part === section[i]),
  );
