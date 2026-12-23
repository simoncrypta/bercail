// The checkout review-pr makes a stack's worktree beside: the main checkout of
// one on disk, else a clone in ~/Work.
import { Console, Effect, Option } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { forgeRunner } from "./commands/reviewForge.ts";
import { exists, makeDirectory, readText, writeText } from "./files.ts";
import { gitOut } from "./git.ts";
import { at, jsonOf } from "./json.ts";
import { Env, Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { isFile, originRemote, originUrl } from "./repo.ts";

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
  const helper = (yield* variable("BERCAIL_HERDR_LAYOUT")) ?? (yield* Paths).worktrunkHelper;
  if (helper === undefined || !(yield* isFile(helper))) {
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

// With no checkout: a normal clone in ~/Work, outside the state dir. Never over
// a path that is not this repo.
export const cloneSource = (host: string, owner: string, repo: string, backend: string, seconds: number) =>
  Effect.gen(function* () {
    const slug = `${host}/${owner}/${repo}`;
    const dirs = yield* workDirs(owner, repo);
    const free = yield* Effect.findFirst(dirs, (dir) =>
      Effect.zipWith(isRepo(dir, host, owner, repo), exists(dir), (ours, taken) => ours || !taken),
    );
    if (Option.isNone(free)) {
      return yield* die(`refusing to overwrite ${dirs.join(" or ")}; neither is a checkout of ${slug}`);
    }
    const dest = free.value;
    if (!(yield* exists(`${dest}/.git`))) {
      const said = Effect.catch((error: { readonly message: string }) => Console.error(error.message));
      yield* makeDirectory(`${(yield* Paths).home}/Work`, { recursive: true }).pipe(said);
      const origin = backend === "origin";
      // A stopped git clone removes what it fetched. Cut short, the rest would
      // pass for a checkout next time.
      const run = yield* forgeRunner(origin, seconds, { stdoutFd: 2, stderrFd: 2, killAfter: 1000 });
      const args = origin ? [`${owner}/${repo}`, dest] : [slug, dest, "--", "--quiet"];
      if ((yield* run("repo", "clone", ...args)).exitCode !== 0) {
        return yield* die(`could not clone ${slug} to ${dest}`);
      }
      const common = yield* commonDir(dest, false);
      if (common.ok) {
        // Only in a clone made here, never in a repo of the person's.
        yield* writeText(`${common.out}/bercail-review-repo`, `${slug}\n`).pipe(said);
      }
    }
    return (yield* mainOf(dest)) ?? (yield* new Failed());
  });
