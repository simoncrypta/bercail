// The checkout review-pr makes a stack's worktree beside: the main checkout of
// one on disk, else a clone in ~/Work.
import { rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Cause, Effect, FileSystem } from "effect";
import { isPlatformError } from "effect/PlatformError";
import { die } from "./commands/config.ts";
import { forgeRunner } from "./commands/reviewForge.ts";
import { entryAt, nodeMessage, readText } from "./files.ts";
import { gitOut } from "./git.ts";
import { hasHelper } from "./herdr.ts";
import { at, jsonOf } from "./json.ts";
import { Env, Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { originRemote, originUrl } from "./repo.ts";

export const commonDir = (dir: string, quiet: boolean) =>
  gitOut(["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { quiet });

// DIR's origin names the repo on that forge, or DIR is of a clone made here,
// whose marker does: its origin may be an ssh alias or a path.
export const isRepo = (dir: string, host: string, owner: string, repo: string) =>
  Effect.gen(function* () {
    const url = (yield* originUrl(dir)) ?? "";
    const path = url
      .replace(/\/$/, "")
      .replace(/\.git$/, "")
      .toLowerCase();
    const name = `${owner}/${repo}`.toLowerCase();
    if (
      (path.endsWith(`/${name}`) || path.endsWith(`:${name}`)) &&
      originRemote(url) === (host === "origin.cursor.com")
    ) {
      return true;
    }
    const common = yield* commonDir(dir, true);
    const marker = common.ok
      ? yield* readText(`${common.out}/bercail-review-repo`).pipe(Effect.orElseSucceed(() => ""))
      : "";
    return marker.replace(/\n+$/, "") === `${host}/${owner}/${repo}`;
  });

// The main checkout of DIR's repo. None for a bare repo's worktree.
const mainOf = (dir: string) =>
  Effect.gen(function* () {
    const listed = yield* gitOut(["-C", dir, "worktree", "list", "--porcelain"]);
    const main = listed.out
      .split("\n")
      .find((l) => l.startsWith("worktree "))
      ?.slice("worktree ".length);
    const inside = main && (yield* gitOut(["-C", main, "rev-parse", "--is-inside-work-tree"], { quiet: true })).out;
    return inside === "true" ? main : undefined;
  });

// The folders of the Herdr app's spaces, while bercail's Herdr helper is
// installed and the app runs.
const herdrFolders = Effect.gen(function* () {
  if (!(yield* hasHelper)) {
    return [];
  }
  const proc = yield* Proc;
  const env = yield* (yield* Env).vars;
  const run = (command: string, args: Array<string>, stdin?: Buffer) =>
    proc
      .run(command, args, { env, stdin, keepOutputOnSignal: true })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "" })));
  const app = (yield* variable("HERDR_APP_BIN")) ?? "herdr-app";
  if ((yield* run(app, ["status"])).exitCode !== 0) {
    return [];
  }
  const spaces = at(yield* jsonOf((yield* run(app, ["ls"])).stdout), "spaces");
  const folders = (Array.isArray(spaces) ? spaces : []).map((space) => at(space, "folder"));
  const lines = folders.flatMap((folder) => (typeof folder === "string" ? [`${folder}\n`] : []));
  // In sort(1)'s order, the locale's: with two clones open, it picks the one a
  // stack's worktree is already beside.
  return (yield* run("sort", ["-u"], Buffer.from(lines.join("")))).stdout.split("\n").filter(Boolean);
});

const workDirs = (owner: string, repo: string) =>
  Effect.map(Paths, ({ home }) => [`${home}/Work/${repo}`, `${home}/Work/${owner}-${repo}`]);

// The repo's main checkout, from the caller's folder, a Herdr space's or
// ~/Work; "" when there is none.
export const findSource = (host: string, owner: string, repo: string) =>
  Effect.gen(function* () {
    for (const dirs of [Effect.succeed(["."]), herdrFolders, workDirs(owner, repo)]) {
      for (const dir of yield* dirs) {
        const main = (yield* isRepo(dir, host, owner, repo)) ? yield* mainOf(dir) : undefined;
        if (main !== undefined) {
          return main;
        }
      }
    }
    return "";
  });

// An interrupted clone can leave .git behind. Keep it out of the next
// gather's search path until the checkout is ready.
export const stageClone = <E, R>(dest: string, clone: (source: string) => Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const parent = dirname(dest);
    yield* fs.makeDirectory(parent, { recursive: true });
    // Claim the name with mkdir: rename alone replaces an empty directory.
    // Only undo a successful mkdir. rmdir leaves files, links and nonempty directories alone.
    const release = Effect.tryPromise(() => rmdir(dest)).pipe(Effect.ignore);
    const reserve = fs.makeDirectory(dest).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "AlreadyExists",
        () => die(`refusing to overwrite ${dest}`),
      ),
    );
    // Scoped temp directories turn a cleanup error into a defect. Keep both
    // failures in the error channel and report them before catchTag takes the first.
    yield* Effect.acquireUseRelease(
      fs.makeTempDirectory({ directory: yield* fs.realPath(parent), prefix: ".review-" }),
      (tmp) => {
        const source = `${tmp}/source`;
        const install = reserve.pipe(
          Effect.andThen(fs.rename(source, dest).pipe(Effect.tapError(() => release))),
          Effect.uninterruptible,
        );
        return clone(source).pipe(Effect.andThen(install));
      },
      (tmp) => fs.remove(tmp, { recursive: true, force: true }),
    ).pipe(
      Effect.catchCause((cause) => {
        if (!cause.reasons.every(Cause.isFailReason)) {
          return Effect.failCause(cause);
        }
        const messages = cause.reasons.flatMap(({ error }) => {
          if (!isPlatformError(error)) {
            return [];
          }
          return error.reason.method === "remove"
            ? [
                `could not clean up the staged clone: ${nodeMessage(error)}. Check directory write permissions and retry`,
              ]
            : [nodeMessage(error)];
        });
        return messages.length ? die(messages.join("; ")) : Effect.failCause(cause);
      }),
    );
  });

// With no checkout: a normal clone in ~/Work, outside the state dir. Never over
// a path that is not this repo.
export const cloneSource = (host: string, owner: string, repo: string, backend: string, seconds: number) =>
  Effect.gen(function* () {
    const slug = `${host}/${owner}/${repo}`;
    const dirs = yield* workDirs(owner, repo);
    for (const dest of dirs) {
      if (yield* entryAt(dest)) {
        if (!(yield* isRepo(dest, host, owner, repo))) {
          continue;
        }
      } else {
        const clone = Effect.fn(function* (source: string) {
          const fs = yield* FileSystem.FileSystem;
          const origin = backend === "origin";
          const run = yield* forgeRunner(origin, seconds, {
            stdoutFd: 2,
            stderrFd: 2,
            killAfter: 1000,
          });
          const args = origin ? [`${owner}/${repo}`, source] : [slug, source, "--", "--quiet"];
          const failed = die(`could not clone ${slug} to ${dest}`);
          if ((yield* run("repo", "clone", ...args)).exitCode !== 0) {
            return yield* failed;
          }
          // Git may have found a surrounding repo instead of the new clone.
          const common = yield* commonDir(source, false);
          if (!common.ok || common.out !== `${source}/.git`) {
            return yield* failed;
          }
          yield* fs.writeFileString(`${common.out}/bercail-review-repo`, `${slug}\n`, {
            flag: "wx",
          });
        });
        yield* stageClone(dest, clone);
      }
      return (yield* mainOf(dest)) ?? (yield* die(`no checkout for ${slug}`));
    }
    return yield* die(`refusing to overwrite ${dirs.join(" or ")}; neither is a checkout of ${slug}`);
  }).pipe(
    Effect.catchTag("FileError", (error) => die(error.message)),
    Effect.catchTag("PlatformError", (error) => die(nodeMessage(error))),
  );
