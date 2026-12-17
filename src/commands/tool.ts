// bercail tool update NAME --path FILE [--version X.Y.Z]: a tool lib/deps.json gives an
// update entry, from its release archive checked against the release's
// checksums.txt, over FILE, which must be the program PATH finds, in that same folder. Never sudo,
// never another folder. The guard asks the person first.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Console, Effect, FileSystem, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import deps from "../../lib/deps.json" with { type: "json" };
import { Proc, Which } from "../platform/capabilities.ts";
import { Platform } from "../platform/Platform.ts";
import { failAs, usage } from "./failed.ts";

class ToolError extends Schema.TaggedError<ToolError>()("ToolError", { message: Schema.String }) {}

const Tools = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    known: Schema.String,
    update: Schema.optional(
      Schema.Struct({
        archive: Schema.String,
        checksums: Schema.String,
        targets: Schema.Record(Schema.String, Schema.String),
        bins: Schema.NonEmptyArray(Schema.String),
      }),
    ),
  }),
);

const updatable = Schema.decodeUnknownSync(Tools)(deps).flatMap(({ name, known, update }) =>
  update === undefined ? [] : [{ name, known, ...update }],
);

const fail = (message: string) => Effect.fail(new ToolError({ message }));

// The first version a program's --version prints, prerelease and all: entire
// says `Entire CLI 0.13.5`, a nightly `0.14.1-nightly.3`, which is not 0.14.1.
const versionOf = (program: string) =>
  Effect.gen(function* () {
    const result = yield* (yield* Proc)
      .run(program, ["--version"], { timeout: 30_000 })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })));
    return result.exitCode === 0 ? /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(result.stdout)?.[0] : undefined;
  });

const update = Command.make(
  "update",
  {
    name: Argument.String("name").pipe(Argument.withDescription("the tool: entire")),
    version: Flag.String("version").pipe(
      Flag.optional,
      Flag.withDescription("the release to install, X.Y.Z (default: the one lib/deps.json knows)"),
    ),
    at: Flag.String("path").pipe(
      Flag.withDescription(
        "the program to replace, as PATH finds it: a guard card shows it, and the run refuses any other",
      ),
    ),
  },
  ({ name, version, at }) =>
    Effect.gen(function* () {
      // A tool or version the words get wrong is a usage error (exit 2), before anything runs.
      const tool = updatable.find((t) => t.name === name);
      if (!tool) {
        return yield* usage(`error: bercail updates only ${updatable.map((t) => t.name).join(", ")}, not ${name}`);
      }
      const wanted = Option.getOrElse(version, () => tool.known);
      // A release, never a prerelease or nightly.
      if (!/^\d+\.\d+\.\d+$/.test(wanted)) {
        return yield* usage(`error: --version takes a release as X.Y.Z, not ${wanted}`);
      }
      return yield* Effect.gen(function* () {
        const { target } = yield* Platform;
        const asset = tool.targets[target];
        if (asset === undefined) {
          return yield* fail(`bercail cannot update ${name} on ${target}`);
        }
        const [main, ...helpers] = tool.bins;
        const found = yield* (yield* Which).find(main);
        if (Option.isNone(found)) {
          return yield* fail(`${main} is not on PATH: install it first`);
        }
        const path = found.value;
        // The card's words name the file the person allowed; the worker's PATH may find another.
        if (path !== at) {
          return yield* fail(`PATH finds ${main} at ${path}, not ${at}; nothing installed`);
        }
        const fs = yield* FileSystem.FileSystem;
        const kind = (yield* fs.lstat(path)).type;
        // What a link leads to is another installer's to replace.
        if (kind === "SymbolicLink") {
          return yield* fail(`${path} is a link, which a package manager or mise owns: update ${name} there`);
        }
        if (kind !== "File") {
          return yield* fail(`${path} is not a regular file`);
        }
        const dir = dirname(path);
        const old = yield* versionOf(path);
        if (old === wanted) {
          return yield* Console.log(`→ ${name} is already ${wanted} (${path})`);
        }

        const proc = yield* Proc;
        const temp = yield* fs.makeTempDirectoryScoped({ prefix: `bercail-${name}-` });
        const url = (template: string) => template.replaceAll("{version}", wanted).replaceAll("{target}", asset);
        const download = (from: string) =>
          Effect.gen(function* () {
            const file = join(temp, basename(from));
            const ok = yield* proc
              .run("curl", ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "-o", file, from], {
                timeout: 300_000,
              })
              .pipe(
                Effect.map((result) => result.exitCode === 0),
                Effect.orElseSucceed(() => false),
              );
            return ok ? file : yield* fail(`could not download ${from}; nothing installed`);
          });
        const archive = yield* download(url(tool.archive));
        const sums = new TextDecoder().decode(yield* fs.readFile(yield* download(url(tool.checksums))));
        const expected = sums
          .split("\n")
          .map((line) => line.trim().split(/\s+/))
          .find(([, file]) => file === basename(archive) || file === `*${basename(archive)}`)?.[0];
        const actual = createHash("sha256")
          .update(yield* fs.readFile(archive))
          .digest("hex");
        if (expected?.toLowerCase() !== actual) {
          return yield* fail(
            `${basename(archive)}'s sha256 is ${actual}, and the release's checksums.txt says ${expected ?? "nothing for it"}; nothing installed`,
          );
        }

        const unpacked = join(temp, "unpacked");
        yield* fs.makeDirectory(unpacked);
        const untar = yield* proc.run("tar", ["-xzf", archive, "-C", unpacked]).pipe(Effect.option);
        if (Option.getOrUndefined(untar)?.exitCode !== 0) {
          return yield* fail(`tar could not unpack ${basename(archive)}; nothing installed`);
        }
        for (const bin of tool.bins) {
          const type = yield* fs.lstat(join(unpacked, bin)).pipe(
            Effect.map((info) => info.type),
            Effect.orElseSucceed(() => undefined),
          );
          if (type !== "File") {
            return yield* fail(`${basename(archive)} has no program ${bin}; nothing installed`);
          }
        }
        const got = yield* versionOf(join(unpacked, main));
        if (got !== wanted) {
          return yield* fail(
            `the ${main} in ${basename(archive)} says ${got ?? "no version"}, not ${wanted}; nothing installed`,
          );
        }

        // Every program is copied into a new folder beside the old ones before any
        // lands, so a failed copy changes nothing; each then lands by a rename on
        // the same disk, the main one last. The scope removes the folder.
        const staged = yield* fs.makeTempDirectoryScoped({ directory: dir, prefix: `.${name}.bercail-` });
        for (const bin of tool.bins) {
          yield* fs.copyFile(join(unpacked, bin), join(staged, bin));
          yield* fs.chmod(join(staged, bin), 0o755);
        }
        for (const bin of [...helpers, main]) {
          yield* fs.rename(join(staged, bin), join(dir, bin));
        }
        const now = yield* versionOf(path);
        if (now !== wanted) {
          return yield* fail(`${path} says ${now ?? "no version"} after the update, not ${wanted}`);
        }
        yield* Console.log(`→ updated ${name} ${old ?? "(unknown version)"} → ${wanted} in ${dir}`);
      }).pipe(Effect.scoped, failAs("error"));
    }),
).pipe(Command.withDescription("Update a tool from its release archive, checked against the release's checksums.txt"));

export const toolCommand = Command.make("tool").pipe(
  Command.withDescription("The tools bercail tracks: update NAME --path FILE [--version X.Y.Z]"),
  Command.withSubcommands([update]),
);
