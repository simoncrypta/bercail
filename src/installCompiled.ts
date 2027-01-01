import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { Effect, Stdio, Stream } from "effect";
import { Failed } from "./commands/failed.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { ambiguousEnv } from "./platform/env.ts";
import { exists, firstLineBuildId, isDir, isFile } from "./platform/posix/installSource.ts";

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

export const installCompiled = Effect.fn(function* (step: string, dry: boolean, args: ReadonlyArray<string>) {
  const [src, dir, version] = args;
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
