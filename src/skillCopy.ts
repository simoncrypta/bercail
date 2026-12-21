import { Buffer, isUtf8 } from "node:buffer";
import { dirname } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { FileError } from "./files.ts";
import { Proc } from "./platform/capabilities.ts";

const fail = (message: string) => Effect.fail(new FileError({ message }));
const preview = (line: string) => Console.log(`→ [dry-run] ${line}`);
// find treats a path starting with - as an expression even after --.
const findRoot = (path: string) => (path.startsWith("-") ? `./${path}` : path);

export const skillCopy = (source: string, dir: string, ids: ReadonlyArray<string>, dryRun: boolean) =>
  Effect.gen(function* () {
    // Node already decoded argv. Only Bash can safely use a literal U+FFFD root.
    if (source.includes("\uFFFD") || dir.includes("\uFFFD")) {
      return yield* fail("ambiguous skill directory name; use the Bash installer");
    }
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const run = Effect.fn(function* (command: string, ...args: Array<string>) {
      const result = yield* proc.run(command, args, { stdoutEncoding: "latin1" });
      if (result.exitCode !== 0 && !(command === "cmp" && result.exitCode === 1)) {
        return yield* fail(result.stderr.trim() || `${command} ${args.join(" ")} exited ${result.exitCode}`);
      }
      return result;
    });

    // Decoding a bad name as U+FFFD could overwrite a different file.
    const paths = Effect.fn(function* (command: string, ...args: Array<string>) {
      const { stdout } = yield* run(command, ...args);
      const bytes = Buffer.from(stdout, "latin1");
      if (!isUtf8(bytes)) {
        return yield* fail(`${command} returned a path that is not UTF-8`);
      }
      const names = bytes.toString("utf8").split("\0");
      if (names.pop() !== "") {
        return yield* fail(`${command} returned an incomplete path`);
      }
      return names;
    });

    const kind = (path: string, follow = true) =>
      (follow ? fs.stat(path) : fs.lstat(path)).pipe(
        Effect.map((info) => info.type),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.undefined,
        ),
      );
    const mkdir = (path: string) =>
      dryRun ? preview(`mkdir -p ${path}`) : fs.makeDirectory(path, { recursive: true });

    const copy = Effect.fn(function* (src: string, dest: string) {
      const parent = dirname(dest);
      yield* mkdir(parent);
      const entry = yield* kind(dest, false);
      const link = entry === "SymbolicLink";
      const type = link ? yield* kind(dest) : entry;
      if (type === "File" && (yield* run("cmp", "-s", "--", src, dest)).exitCode === 0) {
        return yield* Console.log(`→ unchanged: ${dest}`);
      }
      yield* Console.log(`→ install: ${dest}`);
      if (dryRun) {
        return yield* preview(`cp ${src} -> ${dest}`);
      }
      if (type === "Directory") {
        return yield* fail(`${dest} is a folder where a file goes; move it away and run this again`);
      }
      // A link into someone's dotfiles stays a link. Never open a pipe through it.
      if (link) {
        if (type !== "File") {
          return yield* fail(`${dest} does not point to a regular file`);
        }
        yield* run("cp", "--", src, dest);
        return;
      }

      // The temp directory helper can join paths lexically. For link/.. let
      // Linux walk the parent first, without changing the destination spelling.
      let directory = parent;
      if (parent.split("/").includes("..")) {
        const resolved = yield* paths("realpath", "-e", "-z", "--", parent);
        if (resolved.length !== 1 || !resolved[0]?.startsWith("/")) {
          return yield* fail(`cannot resolve ${parent}`);
        }
        directory = resolved[0];
      }
      const tmp = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".bercail-" });
      // Keep the old mode but not its inode: a running script keeps reading the old bytes.
      if (type === "File") {
        yield* run("cp", "-p", "--", dest, `${tmp}/f`);
      }
      yield* run("cp", "--", src, `${tmp}/f`);
      yield* fs.rename(`${tmp}/f`, dest);
    });

    for (const id of ids) {
      const src = `${source}/${id}`;
      const dest = `${dir}/${id}`;
      yield* mkdir(dest);
      if ((yield* kind(src)) !== "Directory") {
        return yield* fail(`skill source missing: ${src}`);
      }
      // Both deploy_skill_tree and deploy_tree report the mkdir on a dry run.
      if (dryRun) {
        yield* mkdir(dest);
      }
      const root = findRoot(src);
      for (const file of yield* paths("find", root, "-type", "f", "-print0")) {
        const rel = file.slice(root.length + 1);
        if (!file.startsWith(`${root}/`) || rel.split("/").some((part) => !part || part === "." || part === "..")) {
          return yield* fail(`unexpected path from find: ${file}`);
        }
        yield* copy(`${src}/${rel}`, `${dest}/${rel}`).pipe(Effect.scoped);
      }
      const manifest = `${dest}/MANIFEST`;
      if (dryRun) {
        yield* preview(`rm -f ${manifest}`);
      } else {
        yield* run("rm", "-f", "--", manifest);
      }
      const scripts = `${dest}/scripts`;
      if ((yield* kind(scripts)) === "Directory") {
        const args = ["-type", "f", "-exec", "chmod", "+x", "{}", "+"];
        if (dryRun) {
          yield* preview(`find ${scripts} ${args.join(" ")}`);
        } else {
          yield* run("find", findRoot(scripts), ...args);
        }
      }
    }
  });
