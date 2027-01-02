import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { dirname } from "node:path";
import { Effect, FileSystem, Stdio, Stream } from "effect";
import { Failed, failAs } from "./commands/failed.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { ambiguousEnv } from "./platform/env.ts";
import { exists, firstLineBuildId, isDir, isFile } from "./platform/posix/installSource.ts";
import { copier, kind } from "./skillCopy.ts";

// Keep diagnostics as bytes until Bash selects the lines to show.
const write = (bytes: string) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(Buffer.from(bytes, "latin1")), stdio.stdout({ endOnDone: false })));
const reply = (plan: string) => write(`install-compiled-v1:${plan.replace(/\n+$/, "")}\n`);

// Only a .git in the source itself counts, not a checkout above an unpacked release.
const buildId = Effect.fn(function* (src: string) {
  if (!(yield* exists(Buffer.from(src), ".git"))) {
    return (yield* firstLineBuildId(`${src}/build-id`)) ?? "unknown";
  }
  const proc = yield* Proc;
  const git = (...argv: Array<string>) =>
    proc.run("env", ["-u", "GIT_DIR", "-u", "GIT_WORK_TREE", "-u", "GIT_INDEX_FILE", "git", ...argv], {
      stderrFd: 2,
      stdoutEncoding: "latin1",
    });
  const head = yield* git("-C", src, "rev-parse", "--verify", "--quiet", "HEAD");
  if (head.exitCode !== 0) {
    return "unknown";
  }
  const status = yield* git("--no-optional-locks", "-C", src, "status", "--porcelain", "--untracked-files=normal");
  if (status.exitCode !== 0) {
    return "unknown";
  }
  if (status.stdout.replace(/\n+$/, "")) {
    return "dirty";
  }
  const id = head.stdout.replace(/\n+$/, "");
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64}|dirty)$/.test(id) ? id : "unknown";
});

// Probe before choosing a writer. treeFiles rejects names argv cannot carry;
// the trailing /. follows a linked libexec just as cd would.
const libFiles = Effect.fn(function* (share: string) {
  const from = `${share}/libexec`;
  if (!(yield* isDir(Buffer.from(from)))) {
    return [];
  }
  return yield* (yield* copier(false)).treeFiles(`${from}/.`);
});

// Bash alone owns the lock and can publish. Even if it dies while cp is
// running, the launcher's recovery glob cannot see this nested candidate.
const copyLib = Effect.fn(function* (src: string, share: string, initial: string, work: string) {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const run = Effect.fn(function* (command: string, ...args: Array<string>) {
    const { exitCode } = yield* proc.run(command, args, { stderrFd: 2 });
    if (exitCode !== 0) {
      return yield* new Failed();
    }
  });
  // A failed link falls back to cp; only a successful diff can skip publication.
  const succeeds = (command: string, ...args: Array<string>) =>
    proc.run(command, args, { silent: true }).pipe(
      Effect.map(({ exitCode }) => exitCode === 0),
      Effect.orElseSucceed(() => false),
    );

  const parent = yield* fs.lstat(work);
  if (parent.type !== "Directory" || (parent.mode & 0o077) !== 0 || work.startsWith("-")) {
    return yield* new Failed();
  }
  const ready = `${work}/ready`;
  yield* fs.makeDirectory(ready, { mode: 0o700 });
  yield* run("cp", "-R", `${src}/lib/.`, `${ready}/`);
  yield* run("find", ready, "-type", "l", "-delete");
  for (const rel of ["git-backend.sh", "toml.sh"]) {
    yield* run("cp", `${src}/skills/handoff/scripts/${rel}`, `${ready}/${rel}`);
  }
  yield* run("find", ready, "-name", "*.sh", "-exec", "chmod", "+x", "{}", "+");
  const id = yield* buildId(src);
  yield* fs.writeFileString(`${ready}/build-id`, `${id}\n`);
  yield* fs.makeDirectory(`${ready}/libexec`, { recursive: true });
  for (const rel of yield* libFiles(share)) {
    const from = `${share}/libexec/${rel}`;
    const to = `${ready}/libexec/${rel}`;
    yield* fs.makeDirectory(dirname(to), { recursive: true });
    if (!(yield* succeeds("ln", from, to))) {
      yield* run("cp", "-p", from, to);
    }
  }
  if (id !== initial) {
    return yield* reply("changed");
  }
  const dest = `${share}/lib`;
  const same = (yield* kind(dest, false)) === "SymbolicLink" && (yield* succeeds("diff", "-r", `${dest}/`, ready));
  return yield* reply(same ? "same" : "ready");
});

export const installCompiled = Effect.fn(function* (step: string, dry: boolean, args: ReadonlyArray<string>) {
  const [src, dir] = args;
  const env = yield* Env;
  if (args.some((arg) => arg.includes("\uFFFD")) || !(yield* env.namesIntact) || ambiguousEnv(yield* env.vars)) {
    return yield* new Failed();
  }

  const proc = yield* Proc;
  if (step === "runtime" && !dry && args.length === 0) {
    // Only macOS installs a private Bash. Its bootstrap must update the parent's PATH.
    const os = yield* proc.run("uname", ["-s"]);
    if (os.exitCode !== 0 || os.stderr || os.stdout.replace(/\n+$/, "") !== "Linux") {
      return yield* new Failed();
    }
    return yield* reply("skip");
  }
  if (step === "build-id" && !dry && src && args.length === 1) {
    return yield* reply(yield* buildId(src));
  }
  if (!src || !dir) {
    return yield* new Failed();
  }

  if (!dry && !src.startsWith("-") && !dir.startsWith("-")) {
    if (step === "lib-probe" && args.length === 2) {
      yield* libFiles(dir);
      return yield* reply("lib");
    }
    const [, , initial, work] = args;
    if (step === "lib-copy" && args.length === 4 && initial && work) {
      return yield* copyLib(src, dir, initial, work).pipe(failAs("error"));
    }
  }

  // Merge descriptors before the child writes, not after reading two pipes.
  // -p ignores BASH_ENV. All paths and the version are positional data.
  const run = (script: string, ...argv: Array<string>) =>
    proc.run("/bin/bash", ["-p", "-c", script, "bercail install compiled", ...argv], {
      stdoutEncoding: "latin1",
      keepOutputOnSignal: true,
    });
  const combined = 'exec "$@" 2>&1';
  if (step === "plan" && args.length === 2) {
    if (yield* isDir(Buffer.from(`${src}/libexec`))) {
      return yield* reply("release");
    }
    if (
      !(yield* isFile(Buffer.from(`${src}/src/main.ts`))) ||
      !(yield* Effect.tryPromise(() => access(`${src}/node_modules/.bin/vp`, constants.X_OK)).pipe(Effect.isSuccess))
    ) {
      return yield* reply("missing");
    }
    const node = yield* run("exec node --version 2>/dev/null");
    if (node.exitCode !== 0) {
      return yield* reply("missing");
    }
    if (dry) {
      return yield* reply("preview");
    }
    // Bash will pass this back as argv. Leave a lossy round trip to bootstrap.
    if (Buffer.from(node.stdout, "latin1").toString().includes("\uFFFD") || node.stdout.includes("\0")) {
      return yield* new Failed();
    }
    const fresh = yield* run(combined, "bash", `${dir}/node_modules_fresh.sh`, src);
    return yield* reply(fresh.exitCode === 0 ? `bundle:${node.stdout}` : `stale:${fresh.stdout}`);
  }

  const version = args[2];
  if (step !== "bundle" || dry || args.length !== 3 || version === undefined) {
    return yield* new Failed();
  }
  const packed = yield* run(
    'exec 2>&1; cd -- "$1" && shift && exec "$@"',
    src,
    "node_modules/.bin/vp",
    "pack",
    "src/main.ts",
    "--no-config",
    "-f",
    "esm",
    "--platform",
    "node",
    "--target",
    `node${version.replace(/^v/, "")}`,
    "-d",
    dir,
  );
  // vp can succeed with unresolved imports. Test the bundle from the caller's cwd.
  const result = packed.exitCode === 0 ? yield* run(combined, "node", `${dir}/main.mjs`, "--version") : packed;
  if (result.exitCode !== 0) {
    yield* write(result.stdout);
    return yield* new Failed();
  }
});
