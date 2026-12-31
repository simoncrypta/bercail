import { basename, dirname } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { ExitWith, failAs } from "./commands/failed.ts";
import { FileError } from "./files.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { copier, kind } from "./skillCopy.ts";

// prune_for_deploy keeps only the named files at the top level, never links.
// Check every path before the first rm. A real parent must have appeared in
// find's preorder walk: a name below a linked directory cannot qualify.
const staleFiles = Effect.fn(function* (dir: string, entries: ReadonlyArray<string>, files: ReadonlyArray<string>) {
  const dirs = new Set([dir]);
  const keep = new Set(entries.map((entry) => `${dir}/${entry}`));
  const stale: Array<string> = [];
  for (const file of files) {
    const parent = dirname(file);
    const name = basename(file);
    if (!dirs.has(parent) || name === "." || name === ".." || file !== `${parent}/${name}`) {
      return yield* new FileError({ message: `unexpected path from find: ${file}` });
    }
    const type = yield* kind(file, false);
    if (type === "Directory") {
      dirs.add(file);
    } else if (!keep.has(file) || type === "SymbolicLink") {
      stale.push(file);
    }
  }
  return stale;
});

export const installShep = Effect.fn(function* (args: {
  readonly step: "probe" | "copy";
  readonly dry: boolean;
  readonly source: string;
  readonly dest: string;
  readonly entries: ReadonlyArray<string>;
}) {
  const { step, dry, source, dest, entries } = args;
  const { HOME, PATH = "" } = yield* (yield* Env).vars;
  // Unlike a file copy this can remove a whole tree. Only Shep's installed
  // pi/ belongs to the caller, never an arbitrary destination from argv.
  if (
    !HOME?.startsWith("/") ||
    dest !== `${HOME}/.local/share/bercail/shep` ||
    !source.startsWith("/") ||
    !source.endsWith("/shep") ||
    source === dest ||
    source.startsWith(`${dest}/`) ||
    [source, dest, PATH].some((path) => path.includes("\uFFFD")) ||
    !entries.every((name) => /^[a-z][a-z0-9-]*\.ts$/.test(name)) ||
    new Set(entries).size !== entries.length
  ) {
    return yield* new FileError({ message: "invalid Shep install paths or extension names; use the Bash installer" });
  }

  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const run = Effect.fn(function* (command: string, ...argv: Array<string>) {
    if (dry) {
      return yield* Console.log(`→ [dry-run] ${command} ${argv.join(" ")}`);
    }
    const { exitCode } = yield* proc
      .run(command, argv, { inheritOutput: true, keepOutputOnSignal: true })
      .pipe(failAs("error"));
    if (exitCode !== 0) {
      return yield* new ExitWith({ code: exitCode });
    }
  });
  const { paths, copy } = yield* copier(dry, run);
  const dir = `${dest}/pi`;
  // Leave mkdir's diagnostics to Bash if the first existing parent is blocked.
  let parent = dest;
  let parentType = yield* kind(parent, false);
  while (parentType === undefined) {
    parent = dirname(parent);
    parentType = yield* kind(parent, false);
  }
  if (parent === dest && parentType !== "Directory") {
    return yield* new FileError({ message: `expected a Shep directory at ${dest}` });
  }
  yield* fs.access(parent, { writable: true });
  const root = yield* kind(dir, false);
  if (root === "Directory") {
    yield* fs.access(dir, { writable: true });
  } else if (root !== undefined && root !== "SymbolicLink") {
    return yield* new FileError({ message: `expected a Pi directory at ${dir}` });
  }
  const files = ["SHEP.md", "BACKGROUND.md", ...entries.map((entry) => `pi/${entry}`)];
  for (const rel of files) {
    const src = `${source}/${rel}`;
    if ((yield* kind(src)) !== "File") {
      return yield* new FileError({ message: `missing Shep source file: ${src}` });
    }
    yield* fs.access(src, { readable: true });
    // A real prune unlinks pi/ and the links under it before copying. A
    // preview still sees them. Leave dangling briefs and access errors to cp.
    const extension = rel.startsWith("pi/");
    if (extension && !dry && root === "SymbolicLink") {
      continue;
    }
    const file = `${dest}/${rel}`;
    const entry = yield* kind(file, false);
    const link = entry === "SymbolicLink";
    if (extension && !dry && link) {
      continue;
    }
    const type = link ? yield* kind(file) : entry;
    if (type === "File") {
      yield* fs.access(file, { readable: true, writable: !dry });
    } else if (link && !extension && type !== "Directory") {
      return yield* new FileError({ message: `${file} does not point to a regular file` });
    }
  }

  // Probe for raw filename bytes. Reject out-of-tree names on the action,
  // not by falling back to the bootstrap's unchecked find loop.
  const names = root === "Directory" ? yield* paths("find", dir, "-mindepth", "1", "-print0") : [];
  if (step === "probe") {
    return yield* Console.log("install-shep-v1");
  }

  // A dry rm leaves a directory link in place. Bash's -d follows it, but
  // find does not: it lists the link itself for a second previewed rm.
  const linked = root === "SymbolicLink";
  const walk = root === "Directory" || (linked && dry && (yield* kind(dir)) === "Directory");
  const stale = linked ? [dir] : yield* staleFiles(dir, entries, names);
  if (linked && walk) {
    stale.push(dir);
  }
  for (const file of stale) {
    yield* run("rm", "-f", file);
  }
  if (walk) {
    yield* run("find", dir, "-mindepth", "1", "-depth", "-type", "d", "-empty", "-delete");
  }
  for (const rel of files) {
    yield* copy(`${source}/${rel}`, `${dest}/${rel}`);
  }
});
