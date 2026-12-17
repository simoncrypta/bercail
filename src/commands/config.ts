// bercail config get <section> <key>: one config.toml value as bercail reads it
// (toml_value), on stdout. Nothing and status 1 when it is not set. set and unset
// change one key and print the diff (lib/config.sh's cmd_config, before the port),
// through editConfigFile, which routine enable and disable share.
// bin/bercail passes the words after --, so a key like --help is a key.
import { Buffer, isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute } from "node:path";
import { isatty } from "node:tty";
import { Console, Context, Effect, FileSystem, Option } from "effect";
import { Argument, Command } from "effect/cli";
import { unifiedDiff } from "../diff.ts";
import { Paths, Which } from "../platform/capabilities.ts";
import { text, UserConfig } from "../platform/config.ts";
import type { ConfigChange } from "../platform/configEdit.ts";
import { editConfig } from "../platform/configEdit.ts";
import { holdFlock } from "../platform/flock.ts";
import { section } from "../platform/toml.ts";
import { Failed, usage as usageError } from "./failed.ts";

const USAGE =
  "usage: bercail config get <section> <key> | set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run]";

export const die = (message: string) =>
  Console.error(`error: ${message}`).pipe(Effect.andThen(Effect.fail(new Failed())));
const usage = usageError(`error: ${USAGE}`);

// bash's [[ -t 0 ]]: a write needs the person's terminal, or a card's --expect.
export const Terminal = Context.Reference<boolean>("bercail/config/Terminal", { defaultValue: () => isatty(0) });

const words = Argument.String("word").pipe(Argument.variadic());

const get = Command.make("get", { words }, ({ words }) =>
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

// bash's config_flags: --dry-run anywhere, as the guard reads it (never a value), and
// last, --expect SHA, which a guard card's worker adds. None: usage.
interface Flags {
  readonly dry: boolean;
  readonly expect: string | undefined;
  readonly args: ReadonlyArray<string>;
}
export const flags = (all: ReadonlyArray<string>): Flags | undefined => {
  const expect = all.at(-2) === "--expect" ? all.at(-1) : undefined;
  const rest = expect === undefined ? all : all.slice(0, -2);
  return (expect !== undefined && !/^[0-9a-f]{64}$/.test(expect)) || rest.includes("--expect")
    ? undefined
    : { dry: rest.includes("--dry-run"), expect, args: rest.filter((word) => word !== "--dry-run") };
};

// realpath(1)'s default: every part but the last must exist, so a link to a file
// not made yet names that file.
const realPath = (fs: FileSystem.FileSystem, path: string, depth = 0): Effect.Effect<string, unknown> =>
  fs.realPath(path).pipe(
    Effect.catch(() =>
      Effect.gen(function* () {
        const dir = yield* fs.realPath(dirname(path));
        const at = `${dir === "/" ? "" : dir}/${basename(path)}`;
        const link = yield* fs.readLink(at).pipe(Effect.option);
        if (Option.isNone(link)) {
          yield* fs.lstat(at).pipe(Effect.flip);
          return at;
        }
        if (depth >= 40) {
          return yield* Effect.fail("too many links");
        }
        return yield* realPath(fs, isAbsolute(link.value) ? link.value : `${dir}/${link.value}`, depth + 1);
      }),
    ),
  );

// What PATH is through its links: "File", "Directory", …, or none.
const kind = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(
    Effect.map((info) => info.type),
    Effect.orElseSucceed(() => undefined),
  );

type Edit = (text: string, file: string) => { readonly text: string } | { readonly error: string };

// bash's config_copy, an EDIT of the text as read (FILE names config.toml in its
// error), and config_keep: print the diff, and write it unless a dry run. WHAT names what
// it changes when the file is not UTF-8.
export const editConfigFile = (parsed: Flags, what: string, edit: Edit) =>
  Effect.gen(function* () {
    const { config: dir, configFile } = yield* Paths;
    const fs = yield* FileSystem.FileSystem;
    // One writer at a time from this read to its write; a card's write does not go without it.
    if (!parsed.dry) {
      const flock = yield* (yield* Which).find("flock");
      if (Option.isSome(flock)) {
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* holdFlock(flock.value, `${dir}/config.lock`);
      } else if (parsed.expect) {
        return yield* die(
          "a card's config change needs flock, so no other bercail writes between its check and its write (util-linux on Linux, brew install flock on macOS)",
        );
      }
    }
    // The file config.toml is through its links; nothing there, nor its folder: no link to follow yet.
    let target = configFile;
    const there = (yield* fs.exists(configFile)) || Option.isSome(yield* fs.readLink(configFile).pipe(Effect.option));
    if (there) {
      target = yield* realPath(fs, configFile).pipe(
        Effect.catch(() => die(`could not tell which file ${configFile} is through its links; nothing written`)),
      );
    } else if ((yield* kind(fs, dir)) === "Directory") {
      target = `${yield* fs.realPath(dir)}/config.toml`;
    }
    const existed = (yield* kind(fs, target)) === "File";
    const was = existed ? yield* fs.readFile(target) : new Uint8Array();
    const read = new TextDecoder("utf-8", { ignoreBOM: true }).decode(was);
    const edited = edit(read, configFile);
    if ("error" in edited) {
      return yield* die(edited.error);
    }
    const changed = edited.text !== read;
    // The edit is of text: a file that is not UTF-8 would not be written back byte for byte.
    if (changed && !isUtf8(was)) {
      return yield* die(`could not change ${what} alone in ${configFile}; change it by hand`);
    }
    const label = target === configFile ? configFile : `${configFile} -> ${target}`;
    const out = changed ? unifiedDiff(label, read, edited.text) : `unchanged: ${label}`;
    const lines = out.split("\n").filter((line) => /^[-+]/.test(line));
    const shown = lines.length > 0 ? lines.join("\n") : out;
    if (parsed.expect && createHash("sha256").update(shown).digest("hex") !== parsed.expect) {
      return yield* die(`${configFile} changed since its card: this edit is now ${shown}; nothing written`);
    }
    yield* Console.log(out);
    if (parsed.dry || !changed) {
      return;
    }
    // A write comes from the person's terminal or a card's worker, never an agent's shell:
    // an agent's guard can predate the rule that puts its write on a card.
    if (!parsed.expect && !(yield* Terminal)) {
      return yield* die(
        "config.toml is the person's: bercail changes it only from their terminal or on Shep's Decisions card, and this has no terminal; nothing written. An agent says in its report what should change, and Shep asks.",
      );
    }
    const now = (yield* kind(fs, target)) === "File" ? Option.some(yield* fs.readFile(target)) : Option.none();
    if (Option.isSome(now) ? Buffer.compare(now.value, was) !== 0 : existed) {
      return yield* die(`${configFile} changed while bercail edited it; nothing written, run it again`);
    }
    // In place, not a rename: a link stays one, the mode stays.
    yield* fs.makeDirectory(dirname(target), { recursive: true });
    yield* fs.writeFile(target, new TextEncoder().encode(edited.text));
  }).pipe(
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (error) => die(error.message),
      FlockFailed: (error) => die(error.message),
      FlockOpen: (error) => die(error.message),
    }),
  );

// set (a VALUE) or unset one key.
const change = (op: "set" | "unset") =>
  Command.make(op, { words }, ({ words }) =>
    Effect.gen(function* () {
      const parsed = flags(words);
      const [header, key, value] = parsed?.args ?? [];
      if (!parsed || parsed.args.length !== (op === "set" ? 3 : 2) || header === undefined || key === undefined) {
        return yield* usage;
      }
      const one: ConfigChange =
        op === "set" ? { op, section: header, key, value: value ?? "" } : { op, section: header, key };
      yield* editConfigFile(parsed, `[${header}] ${key}`, (text, file) => editConfig(text, file, one));
    }),
  ).pipe(
    Command.withDescription(
      op === "set"
        ? "Change one config.toml key: <section> <key> <value> [--dry-run]"
        : "Remove one config.toml key: <section> <key> [--dry-run]",
    ),
  );

export const configCommand = Command.make("config", {}, () => usage).pipe(
  Command.withDescription("bercail's config.toml"),
  Command.withSubcommands([get, change("set"), change("unset")]),
);
