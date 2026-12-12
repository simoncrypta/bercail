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

// The JSON in a file's text, or none where it is no JSON, as jq failing on it.
export const jsonOf = (text: string): Effect.Effect<Schema.Json | undefined> =>
  parseJson(text).pipe(Effect.orElseSucceed(() => undefined));
