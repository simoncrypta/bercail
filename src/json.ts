// JSON read from other programs and from bercail's own files: parsed as
// JSON.parse does, then decoded into the fields bercail reads.
import { Buffer } from "node:buffer";
import { Effect, Predicate, Schema } from "effect";

// kind is the name String(error) gave the old code's error: a parse failure
// was JSON.parse's SyntaxError.
export class JsonError extends Schema.TaggedError<JsonError>()("JsonError", {
  message: Schema.String,
  kind: Schema.String,
}) {}

// An error's own message, as `(error as Error).message` read it.
export const messageOf = (error: unknown): string =>
  Predicate.hasProperty(error, "message") ? String(error.message) : String(error);

const isJson = Schema.is(Schema.Json);

export const parseJson = (text: string): Effect.Effect<Schema.Json, JsonError> =>
  Effect.suspend(() => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      return Effect.fail(new JsonError({ message: messageOf(error), kind: "SyntaxError" }));
    }
    return isJson(value) ? Effect.succeed(value) : Effect.die(new Error("JSON.parse gave no JSON"));
  });

// A field compared only by truthiness and === with text: a value of another
// type reads as no value, which every such comparison treats the same way.
// Where no value would let bercail act, a field is `nullable` instead.
export const loose = <S extends Schema.Top>(schema: S) =>
  Schema.optional(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)));

// A field that is missing, null, or of its type; any other value fails the record.
export const nullable = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// A record bercail decides on: a value that is not an object, or a field of
// another type than its schema's, fails with `refusal`, never reads as empty.
export const decodeRecord =
  <S extends Schema.Decoder<unknown>>(schema: S, refusal: string) =>
  (value: unknown): Effect.Effect<S["Type"], JsonError> =>
    isObject(value)
      ? Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(() => new JsonError({ message: refusal, kind: "TypeError" })),
        )
      : Effect.fail(new JsonError({ message: refusal, kind: "TypeError" }));

// decodeRecord, where the old code read the value with `?.`: one that is not
// an object (null, say) has none of its fields. A field of another type still fails.
export const decodeFields =
  <S extends Schema.Decoder<unknown>>(schema: S, refusal: string) =>
  (value: unknown): Effect.Effect<S["Type"], JsonError> =>
    decodeRecord(schema, refusal)(isObject(value) ? value : {});

// value?.[key], as the old code read a field of a value it had not checked.
export const at = (value: unknown, key: string): Schema.Json | undefined => {
  const field = Predicate.hasProperty(value, key) ? value[key] : undefined;
  return isJson(field) ? field : undefined;
};

// value?.includes(item): undefined when there is no value, a search of a list
// or a text, and for anything else the TypeError the old call threw, as `refusal`.
export const includesIn = (
  value: unknown,
  item: string,
  refusal: string,
): Effect.Effect<boolean | undefined, JsonError> =>
  value === undefined || value === null
    ? Effect.succeed(undefined)
    : Array.isArray(value) || typeof value === "string"
      ? Effect.succeed(value.includes(item))
      : Effect.fail(new JsonError({ message: refusal, kind: "TypeError" }));

// A scalar's jq -c text: DEL escaped in a string, a bigint as written.
const scalar = (value: unknown): string =>
  typeof value === "bigint"
    ? String(value)
    : typeof value === "string"
      ? JSON.stringify(value).replaceAll("\u007f", String.raw`\u007f`)
      : (JSON.stringify(value) ?? "null");
// A jq-written file can distinguish 1.0 from 1. A symbol survives a row's
// object spread but cannot collide with a JSON key or appear in the output.
const numbers = Symbol("saved numbers");
type WithNumbers = { [numbers]?: Map<string, string> };
export const literalAt = (obj: object, key: string) => (obj as WithNumbers)[numbers]?.get(key);
// Spread beside fields copied from a saved row to keep their original digits.
export const numbersOf = (source: object, ...keys: ReadonlyArray<string>): object => {
  const saved = (source as WithNumbers)[numbers];
  return saved ? { [numbers]: new Map([...saved].filter(([key]) => keys.includes(key))) } : {};
};
// KEY as the number TEXT, to spread into a row that is written with TEXT's own digits (1.0).
export const numberAs = (key: string, text: string): object => ({
  [key]: Number(text),
  [numbers]: new Map([[key, text]]),
});

// jq's text of VALUE: -c's with no indent, else its default of two spaces a
// level. One loop over a stack of what is left to write, so a value nested
// deeper than the call stack holds is written whole, as jq writes it.
const write = (value: unknown, sortKeys: boolean, indent: number): string => {
  const out: Array<string> = [];
  // Last first: text to write as it is, or a value in a box at its depth.
  const todo: Array<string | { readonly value: unknown; readonly depth: number }> = [{ value, depth: 0 }];
  const line = (depth: number) => (indent ? `\n${" ".repeat(indent * depth)}` : "");
  while (todo.length > 0) {
    const next = todo.pop() ?? "";
    if (typeof next === "string") {
      out.push(next);
    } else if (typeof next.value === "object" && next.value !== null) {
      const array = Array.isArray(next.value);
      const entries: ReadonlyArray<readonly [string | undefined, unknown]> = Array.isArray(next.value)
        ? next.value.map((item: unknown) => [undefined, item] as const)
        : sortKeys
          ? Object.entries(next.value).sort(([a], [b]) => byBytes(a, b))
          : Object.entries(next.value);
      out.push(array ? "[" : "{");
      todo.push(`${entries.length > 0 ? line(next.depth) : ""}${array ? "]" : "}"}`);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, item] = entries[i] ?? [];
        const literal = typeof item === "number" ? literalAt(next.value, key ?? String(i)) : undefined;
        const name = key === undefined ? "" : `${scalar(key)}:${indent ? " " : ""}`;
        todo.push(
          literal ?? { value: item, depth: next.depth + 1 },
          `${i > 0 ? "," : ""}${line(next.depth + 1)}${name}`,
        );
      }
    } else {
      out.push(scalar(next.value));
    }
  }
  return out.join("");
};

export const compact = (value: unknown, sortKeys = false): string => write(value, sortKeys, 0);

// jq's own output, as with no -c: what a person reads.
export const pretty = (value: unknown): string => write(value, false, 2);

// A JSON object as jq takes one: neither an array nor null.
export const isJsonObject = (value: unknown): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// JSON.parse's result is JSON all the way down, so its top is all there is to
// check: a deep check of it would recurse as deep as the text nests.
const fromParse = (value: unknown): value is Schema.Json =>
  value === null || ["string", "number", "boolean", "object"].includes(typeof value);

const HEX4 = /^[0-9a-fA-F]{4}$/;
const NUMBER_CHAR = /[0-9eE+\-.]/;
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

type ParseMode = "clamp" | "preserve" | "jsonl";

// TEXT, a JSON document, rewritten so JSON.parse reads what jq reads, or none
// where jq refuses it: a \u high surrogate escape no \u low one follows is no
// JSON (even in a member a later one of the same name replaces, which
// JSON.parse would drop unread), a lone \u low one is U+FFFD, and a number
// past a double's range is the largest one, not infinity. One pass, one
// character at a time: no regular expression or walk whose stack grows with a
// string's length or the text's nesting.
const asJq = (text: string, mode: ParseMode): string | undefined => {
  const out: Array<string> = [];
  let stack = 0;
  let from = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      i++;
      let highEnds = -1;
      while (i < text.length && text[i] !== '"') {
        const escapeAt = i;
        const unit =
          text[i] === "\\" && text[i + 1] === "u" && HEX4.test(text.slice(i + 2, i + 6))
            ? Number.parseInt(text.slice(i + 2, i + 6), 16)
            : -1;
        i += unit >= 0 ? 6 : text[i] === "\\" ? 2 : 1;
        const low = unit >= 0xdc_00 && unit <= 0xdf_ff;
        if (highEnds >= 0 && !(low && highEnds === escapeAt)) {
          return undefined;
        }
        if (low && highEnds !== escapeAt) {
          out.push(text.slice(from, escapeAt), String.raw`\ufffd`);
          from = i;
        }
        highEnds = unit >= 0xd8_00 && unit <= 0xdb_ff ? i : -1;
      }
      if (highEnds >= 0) {
        return undefined;
      }
      i++;
    } else if (mode !== "preserve" && (c === "-" || (c !== undefined && c >= "0" && c <= "9"))) {
      const start = i;
      while (i < text.length && NUMBER_CHAR.test(text[i] ?? "")) {
        i++;
      }
      // Only a number JSON allows, past a double's range; anything else is left
      // for JSON.parse to refuse, as jq does.
      const token = text.slice(start, i);
      if (JSON_NUMBER.test(token) && Math.abs(Number(token)) === Number.POSITIVE_INFINITY) {
        out.push(text.slice(from, start), `${c === "-" ? "-" : ""}1.7976931348623157e308`);
        from = i;
      }
    } else {
      // jq checks before opening a container. An object also holds its current key.
      if (mode === "jsonl") {
        if (c === "[" || c === "{") {
          if (stack >= 10_000) {
            return undefined;
          }
          stack += c === "[" ? 1 : 2;
        } else if (c === "]" || c === "}") {
          stack -= c === "]" ? 1 : 2;
        }
      }
      i++;
    }
  }
  out.push(text.slice(from));
  return out.join("");
};

// jsonOf's parse, with SEE shown each value, the object or array holding it,
// its key there, and its text as written.
const parsed = (
  text: string,
  mode: ParseMode = "clamp",
  see?: (holder: object, key: string, item: unknown, source: string | undefined) => void,
): Schema.Json | undefined => {
  try {
    const rewritten = asJq(mode !== "jsonl" && text.startsWith("\uFEFF") ? text.slice(1) : text, mode);
    const value: unknown =
      rewritten === undefined
        ? undefined
        : see === undefined
          ? JSON.parse(rewritten)
          : JSON.parse(rewritten, function (this: object, key: string, item: unknown, context?: { source?: string }) {
              see(this, key, item, context?.source);
              return item;
            });
    return fromParse(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

// The JSON in a file's text, as jq reads it, or none where jq would fail on it.
// One value: a stream of several, which jq would take one at a time, is none.
// jq skips one BOM at the start of its input.
export const jsonOf = (text: string): Effect.Effect<Schema.Json | undefined> => Effect.sync(() => parsed(text));

// One row of a decoded JSONL file: the decoder already consumed any initial BOM.
export const jsonLine = (text: string) => Effect.sync(() => parsed(text, "jsonl"));

// For files already serialized by jq that must round-trip through compact.
// Keep overflow literals only when passing decimals back to jq for comparison.
export const savedJson = (text: string, overflow: "clamp" | "preserve" = "clamp") =>
  Effect.sync(() =>
    parsed(text, overflow, (holder: WithNumbers, key, item, source) => {
      if (typeof item === "number" && source !== undefined && source !== String(item)) {
        (holder[numbers] ??= new Map()).set(key, source);
      }
    }),
  );

// A whole number as written: no fraction, exponent or -0.
const WHOLE = /^(?:0|-?[1-9]\d*)$/;

// jsonOf's value, and inexact(object, key): whether the number at object[key]
// is not written as a whole number a double holds exactly (1.0, 1e2, 2^53 + 1).
// jq 1.7+ keeps such a literal, so its == and tostring tell apart what a double
// reads as one. JSON.parse's reviver sees each literal's text. It recurses, so a
// document nested deeper than its stack holds, which JSON.parse alone reads, is
// none: a caller treats it as an answer it could not read whole.
export const jsonRead = (text: string) =>
  Effect.sync(() => {
    const loose = new WeakMap<object, Set<string>>();
    const value = parsed(text, "clamp", (holder, key, item, source) => {
      if (typeof item === "number" && !(WHOLE.test(source ?? "") && Number.isSafeInteger(item))) {
        loose.set(holder, (loose.get(holder) ?? new Set()).add(key));
      }
    });
    return value === undefined
      ? undefined
      : {
          value,
          inexact: (object: Schema.Json, key: string) => isJsonObject(object) && loose.get(object)?.has(key) === true,
        };
  });

// jq's order of JSON values: null, false, true, numbers, strings (by their
// UTF-8 bytes), arrays (item by item), then objects (by their sorted keys,
// then their values in that order). Numbers compare as doubles.
const rank = (value: Schema.Json) =>
  value === null
    ? 0
    : value === false
      ? 1
      : value === true
        ? 2
        : typeof value === "number"
          ? 3
          : typeof value === "string"
            ? 4
            : Array.isArray(value)
              ? 5
              : 6;
export const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export const jqCompare = (a: Schema.Json, b: Schema.Json): number => {
  const kind = rank(a) - rank(b);
  if (kind !== 0) {
    return Math.sign(kind);
  }
  if (typeof a === "number" && typeof b === "number") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") {
    return byBytes(a, b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const [x, y] = [a as ReadonlyArray<Schema.Json>, b as ReadonlyArray<Schema.Json>];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const item = jqCompare(x[i] ?? null, y[i] ?? null);
      if (item !== 0) {
        return item;
      }
    }
    return Math.sign(x.length - y.length);
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const keys = Object.keys(a).sort(byBytes);
    const order = jqCompare(keys, Object.keys(b).sort(byBytes));
    if (order !== 0) {
      return order;
    }
    for (const key of keys) {
      const item = jqCompare(a[key] ?? null, b[key] ?? null);
      if (item !== 0) {
        return item;
      }
    }
  }
  return 0;
};
// jq's ==.
export const jqEqual = (a: Schema.Json, b: Schema.Json) => jqCompare(a, b) === 0;
