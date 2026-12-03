// bercail config get <section> <key>: one config.toml value as bercail reads it
// (toml_value), on stdout. Nothing and status 1 when it is not set. bin/bercail
// passes the words after --, so a key like --help is a key; set and unset stay
// in bash (lib/config.sh).
import { Console, Effect, Option } from "effect";
import { Argument, Command } from "effect/cli";
import { text, UserConfig } from "../platform/config.ts";
import { section } from "../platform/toml.ts";
import { Failed } from "./failed.ts";

const USAGE =
  "usage: bercail config get <section> <key> | set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run]";

const usage = Console.error(`error: ${USAGE}`).pipe(Effect.andThen(Effect.fail(new Failed())));

const get = Command.make("get", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    const [name, key] = words;
    if (words.length !== 2 || name === undefined || key === undefined) {
      return yield* usage;
    }
    const { records } = yield* UserConfig;
    const path = section(name);
    const value = path && Option.isSome(records) ? text(records.value, path, key) : undefined;
    if (value === undefined) {
      return yield* new Failed();
    }
    yield* Console.log(value);
  }),
).pipe(Command.withDescription("A config.toml value as bercail reads it: <section> <key>"));

export const configCommand = Command.make("config", {}, () => usage).pipe(
  Command.withDescription("bercail's config.toml"),
  Command.withSubcommands([get]),
);
