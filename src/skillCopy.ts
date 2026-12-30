import { Buffer, isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { FileError } from "./files.ts";
import { Proc } from "./platform/capabilities.ts";
import { skillPlan } from "./skillOwnership.ts";

const fail = (message: string) => Effect.fail(new FileError({ message }));
const preview = (line: string) => Console.log(`→ [dry-run] ${line}`);
// find treats a path starting with - as an expression even after --.
const findRoot = (path: string) => (path.startsWith("-") ? `./${path}` : path);

// What PATH is, or undefined when nothing is there.
export const kind = Effect.fn(function* (path: string, follow = true) {
  const fs = yield* FileSystem.FileSystem;
  return yield* (follow ? fs.stat(path) : fs.lstat(path)).pipe(
    Effect.map((info) => info.type),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
});

// lib/common.sh's copy_file, and the file helpers under it.
export const copier = (dryRun: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const run = Effect.fn(function* (command: string, ...args: Array<string>) {
      const result = yield* proc.run(command, args, { stdoutEncoding: "latin1" });
      if (result.exitCode !== 0) {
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

    const mkdir = (path: string) =>
      dryRun ? preview(`mkdir -p ${path}`) : fs.makeDirectory(path, { recursive: true });

    // A staged profile reports its final name. Last-shipped records are silent.
    const copy = Effect.fn(function* (src: string, dest: string, display: string | null = dest) {
      const parent = dirname(dest);
      yield* mkdir(parent);
      const entry = yield* kind(dest, false);
      const link = entry === "SymbolicLink";
      const type = link ? yield* kind(dest) : entry;
      // A cmp that fails has not shown them equal: copy.
      const same = proc.run("cmp", ["-s", "--", src, dest]).pipe(
        Effect.map(({ exitCode }) => exitCode === 0),
        Effect.orElseSucceed(() => false),
      );
      if (type === "File" && (yield* same)) {
        return display === null ? undefined : yield* Console.log(`→ unchanged: ${display}`);
      }
      if (display !== null) {
        yield* Console.log(`→ install: ${display}`);
      }
      if (dryRun) {
        return yield* preview(`cp ${src} -> ${display}`);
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

      // Let the kernel walk link/.. unchanged. makeTempDirectoryScoped normalizes
      // it, and the path realpath returns need not be UTF-8 even when parent is.
      const tmp = `${parent}/.bc-${randomBytes(6).toString("hex")}`;
      yield* Effect.acquireRelease(fs.makeDirectory(tmp, { mode: 0o700 }), () =>
        fs.remove(tmp, { recursive: true, force: true }).pipe(Effect.orDie),
      );
      // Keep the old mode but not its inode: a running script keeps reading the old bytes.
      if (type === "File") {
        yield* run("cp", "-p", "--", dest, `${tmp}/f`);
      }
      yield* run("cp", "--", src, `${tmp}/f`);
      yield* fs.rename(`${tmp}/f`, dest);
    }, Effect.scoped);

    const treeFiles = Effect.fn(function* (src: string) {
      const root = findRoot(src);
      const files: Array<string> = [];
      for (const file of yield* paths("find", root, "-type", "f", "-print0")) {
        const rel = file.slice(root.length + 1);
        if (!file.startsWith(`${root}/`) || rel.split("/").some((part) => !part || part === "." || part === "..")) {
          return yield* fail(`unexpected path from find: ${file}`);
        }
        files.push(rel);
      }
      return files;
    });

    return { run, paths, mkdir, copy, treeFiles };
  });

export const skillCopy = (source: string, dir: string, ids: ReadonlyArray<string>, dryRun: boolean) =>
  Effect.gen(function* () {
    // Node already decoded argv. Only Bash can safely use a literal U+FFFD root.
    if (source.includes("\uFFFD") || dir.includes("\uFFFD")) {
      return yield* fail("ambiguous skill directory name; use the Bash installer");
    }
    const { run, mkdir, treeFiles, copy } = yield* copier(dryRun);
    const selected: Array<string> = [];
    for (const id of ids) {
      const dest = `${dir}/${id}`;
      const plan = yield* skillPlan(dir, source, id);
      if (!plan) {
        yield* Console.error(
          id === "statechart"
            ? `warning: keeping ${dest}: another statechart skill is there; move it to use bercail's`
            : `warning: keeping ${dest}: linked path or unrecognized handoff skill`,
        );
        continue;
      }
      if (plan.stale.length > 0) {
        if (dryRun) {
          yield* preview(`rm -f ${plan.stale.join(" ")}`);
        } else {
          yield* run("rm", "-f", "--", ...plan.stale);
        }
      }
      selected.push(id);
    }
    for (const id of selected) {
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
      for (const rel of yield* treeFiles(src)) {
        yield* copy(`${src}/${rel}`, `${dest}/${rel}`);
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
