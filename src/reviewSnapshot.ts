import { Buffer } from "node:buffer";
import { mkdir, open, rename } from "node:fs/promises";
import { basename } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { templatePick } from "./describe.ts";
import { git } from "./git.ts";

export const lockish =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock|go\.sum|mix\.lock|Podfile\.lock|flake\.lock)$|(^|\/)(dist|vendor|node_modules)\/|\.(min\.js|map|snap)$|[._-]generated[._-]/;

// Each Git component must also be one filename on the host: backslash may separate directories.
const safe = (path: string) =>
  !path.startsWith("-") &&
  !/[:\n]/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== ".." && part !== ".git" && basename(part) === part);

// Stream Git's bytes straight to disk, including patches too large to buffer.
const gitFile = (cwd: string, args: ReadonlyArray<string>, path: string, checkBinary = false) =>
  Effect.gen(function* () {
    const file = yield* Effect.acquireRelease(
      Effect.tryPromise(() => open(path, "wx+", 0o600)),
      (handle) => Effect.promise(() => handle.close()),
    );
    const result = yield* git(args, { cwd, stdoutFd: file.fd });
    if (result.exitCode !== 0) {
      return yield* Effect.fail("could not read review input");
    }
    if (!checkBinary) {
      return false;
    }
    const prefix = Buffer.alloc(8192);
    const { bytesRead } = yield* Effect.tryPromise(() => file.read(prefix, 0, prefix.length, 0));
    return prefix.subarray(0, bytesRead).includes(0);
  }).pipe(Effect.scoped);

// The caller publishes only after every PR in the stack has succeeded.
export const reviewSnapshot = (cwd: string, base: string, head: string, scratch: string, n: number) =>
  Effect.gen(function* () {
    yield* gitFile(cwd, ["--no-pager", "diff", "--no-ext-diff", `${base}...${head}`], `${scratch}/diff-${n}`);
    yield* gitFile(
      cwd,
      ["--no-pager", "log", "--no-show-signature", "--no-decorate", "--format=commit %H%n%B", `${base}..${head}`, "--"],
      `${scratch}/commits-${n}`,
    );
    const fs = yield* FileSystem.FileSystem;
    const dir = `${scratch}/snapshot-${n}`;
    const source = `${dir}/source`;
    yield* fs.makeDirectory(dir, { mode: 0o700 });
    yield* fs.makeDirectory(source, { mode: 0o700 });
    const fork = yield* git(["merge-base", "--", base, head], { cwd });
    if (fork.exitCode !== 0) {
      return yield* Effect.fail("no merge base");
    }
    // Without rename detection each destination is an addition; deletions need no blob.
    const diff = yield* git(
      [
        "diff-tree",
        "-r",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--diff-filter=AMT",
        "-z",
        fork.stdout.trim(),
        head,
        "--",
      ],
      { cwd, stdoutEncoding: "latin1" },
    );
    if (diff.exitCode !== 0) {
      return yield* Effect.fail("could not list changed files");
    }
    const fields = diff.stdout.split("\0");
    if (fields.pop() !== "" || fields.length % 2) {
      return yield* Effect.fail("incomplete path listing");
    }
    for (let i = 0; i < fields.length; i += 2) {
      const [, mode, , oid] = (fields[i] ?? "").split(" ");
      const path = fields[i + 1] ?? "";
      if (!oid || !mode) {
        return yield* Effect.fail("missing review blob");
      }
      if (!safe(path)) {
        yield* Console.error(`skipping unsafe path ${Buffer.from(path, "latin1").toString()}`);
        continue;
      }
      if (mode === "160000" || lockish.test(path)) {
        continue;
      }
      const tmp = `${dir}/blob`;
      // A symlink becomes a regular file containing its target, never a checkout read.
      if (yield* gitFile(cwd, ["cat-file", "blob", oid], tmp, true)) {
        yield* fs.remove(tmp);
        continue;
      }
      // Git paths are bytes. Decoding as UTF-8 could merge distinct names.
      const dest = Buffer.concat([Buffer.from(`${source}/`), Buffer.from(path, "latin1")]);
      yield* Effect.tryPromise(() => mkdir(dest.subarray(0, dest.lastIndexOf("/")), { recursive: true }));
      yield* Effect.tryPromise(() => rename(tmp, dest));
    }
    const paths = yield* git(["ls-tree", "-r", "--name-only", base], { cwd });
    if (paths.exitCode !== 0) {
      return yield* Effect.fail("could not list base templates");
    }
    const { template } = templatePick(paths.stdout.split("\n"));
    if (template) {
      yield* gitFile(cwd, ["cat-file", "blob", `${base}:${template}`], `${dir}/template.md`);
    }
  });
