// JSON read from other programs and from bercail's own files: parsed as
// JSON.parse does, then decoded into the fields bercail reads.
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

// jq -c's text of VALUE: DEL escaped in a string, a bigint as written.
export const compact = (value: unknown): string => {
  if (typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value).replaceAll("\u007f", String.raw`\u007f`);
  }
  if (Array.isArray(value)) {
    return `[${value.map(compact).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .map(([key, item]) => `${compact(key)}:${compact(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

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

// TEXT, a JSON document, rewritten so JSON.parse reads what jq reads, or none
// where jq refuses it: a \u high surrogate escape no \u low one follows is no
// JSON (even in a member a later one of the same name replaces, which
// JSON.parse would drop unread), a lone \u low one is U+FFFD, and a number
// past a double's range is the largest one, not infinity. One pass, one
// character at a time: no regular expression or walk whose stack grows with a
// string's length or the text's nesting.
const asJq = (text: string): string | undefined => {
  const out: Array<string> = [];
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
    } else if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) {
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
      i++;
    }
  }
  out.push(text.slice(from));
  return out.join("");
};

// The JSON in a file's text, as jq reads it, or none where jq would fail on it.
// One value: a stream of several, which jq would take one at a time, is none.
// jq skips one BOM at the start of its input.
export const jsonOf = (text: string): Effect.Effect<Schema.Json | undefined> =>
  Effect.sync(() => {
    try {
      const rewritten = asJq(text.startsWith("\uFEFF") ? text.slice(1) : text);
      const value: unknown = rewritten === undefined ? undefined : JSON.parse(rewritten);
      return fromParse(value) ? value : undefined;
    } catch {
      return undefined;
    }
  });
