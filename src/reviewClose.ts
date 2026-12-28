// review-pr close: remove one stack's worktree, desk, run dir and space.
import { dirname, isAbsolute, resolve } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith } from "./commands/failed.ts";
import { directoryEntries, exists, readDirectory, readText, realPath } from "./files.ts";
import { git, gitOk, gitOut, heedSignal } from "./git.ts";
import { focusedSpace, hasHelper, hcQuiet, herdr, herdrQuiet, keepFocus, spaceDesk, spaceOn } from "./herdr.ts";
import { jsonOf, nullable } from "./json.ts";
import { Paths } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { isDirectory, isFile, originUrl } from "./repo.ts";
import { reviewLock, saved } from "./reviewCard.ts";
import { withReviewLock } from "./reviewLock.ts";
import { commonDir, isRepo } from "./reviewSource.ts";
import { closeCheck, markedStack } from "./reviewWorktree.ts";

// Bash prints the logical working directory, including a symlink the caller
// came through. PWD inherited from a caller that changed cwd can be stale.
const logicalCwd = Effect.gen(function* () {
  const pwd = yield* variable("PWD");
  return pwd?.startsWith("/") && (yield* realPath(pwd).pipe(Effect.orElseSucceed(() => ""))) === process.cwd()
    ? pwd
    : process.cwd();
});

export const localStack = Effect.gen(function* () {
  if (yield* isFile("stack.json")) {
    return yield* logicalCwd;
  }
  const ran = yield* git(["rev-parse", "--absolute-git-dir"], { quiet: true }).pipe(Effect.flatMap(heedSignal));
  // A marker can outlive its stack.
  const stack = ran.exitCode === 0 && (yield* markedStack(ran.stdout.replaceAll("\0", "").replace(/\n+$/, "")));
  return stack && (yield* isFile(`${stack}/stack.json`)) ? stack : "";
});

// A folder's names, as a shell's * lists them (Node sorts them); none when it cannot be read.
const names = (dir: string) =>
  readDirectory(dir).pipe(
    Effect.map((all) => all.filter((name) => !name.startsWith("."))),
    Effect.orElseSucceed((): Array<string> => []),
  );

// The reviews under ROOT of the repo the caller's folder is a checkout of. An
// origin that names another host is another repo; an ssh alias or a path names none.
const reviewsHere = (root: string) =>
  Effect.gen(function* () {
    const url = (yield* originUrl(".")) ?? "";
    const from = /^(?:[a-z+]+:\/\/(?:[^@/]+@)?|[^@/]+@)([^/:]+)/.exec(url)?.[1]?.toLowerCase() ?? "";
    const dirs: Array<string> = [];
    for (const host of yield* names(root)) {
      if (host !== "origin.cursor.com" && from.includes(".") && from !== host.toLowerCase()) {
        continue;
      }
      for (const owner of yield* names(`${root}/${host}`)) {
        for (const repo of yield* names(`${root}/${host}/${owner}`)) {
          const dir = `${root}/${host}/${owner}/${repo}`;
          if ((yield* isDirectory(dir)) && (yield* isRepo(".", host, owner, repo))) {
            dirs.push(dir);
          }
        }
      }
    }
    return dirs;
  });

const Listed = Schema.Struct({ prs: Schema.Array(Schema.Struct({ number: Schema.optional(Schema.Unknown) })) });

// The stacks in DIR that hold PR N: stack-N, else those that list it.
const stacksOf = (dir: string, n: string) =>
  Effect.gen(function* () {
    if (yield* isDirectory(`${dir}/stack-${n}`)) {
      return [`${dir}/stack-${n}`];
    }
    const stacks = (yield* names(dir)).filter((name) => name.startsWith("stack-")).map((name) => `${dir}/${name}`);
    return yield* Effect.filter(stacks, (stack) =>
      Effect.map(saved(`${stack}/stack.json`, Listed), (s) => s?.prs.some((pr) => pr.number === Number(n)) ?? false),
    );
  });

// The physical run dir to close, "" when it is gone already. SLUG is a PR
// url's host/owner/repo. N alone is looked for beside STACK, else in the
// reviews of the caller's repo. Only a run dir under ROOT passes: close deletes it.
export const closeTarget = (root: string, slug: string, n: string, stack: string) =>
  Effect.gen(function* () {
    let target = stack;
    if (n) {
      const dirs = slug ? [`${root}/${slug}`] : stack ? [dirname(stack)] : yield* reviewsHere(root);
      if (!dirs.length) {
        return yield* die(
          `no review of this checkout's repo; run close ${n} in a checkout of the repo, or pass the PR url`,
        );
      }
      const hits = (yield* Effect.forEach(dirs, (dir) => stacksOf(dir, n))).flat();
      if (hits.length > 1) {
        return yield* die(`PR #${n} is in ${hits.length} review stacks (${hits.join(" ")}); pass --stack DIR`);
      }
      target = hits[0] ?? "";
    }
    if (!target || !(yield* isDirectory(target))) {
      return "";
    }
    // As cd did: a .. goes back along the path as written, not from where a link leads.
    const path = resolve(isAbsolute(target) ? "/" : yield* logicalCwd, target);
    const real = yield* realPath(path).pipe(Effect.catch((error) => die(error.message)));
    const under = yield* realPath(root).pipe(Effect.orElseSucceed(() => ""));
    // <root>/<host>/<owner>/<repo>/stack-<n>, and no other depth.
    if (resolve(real, "../../../..") !== under || !/\/stack-[0-9]+$/.test(real)) {
      return yield* die(`${real} is not a review run dir under ${root}`);
    }
    return real;
  });

// Dies while a pass, the desk's summary or start, or an open seeding tuicr
// holds a lock in STACK. context.lock is close's own.
export const closeLocks = (stack: string) =>
  Effect.gen(function* () {
    let dirs = [""];
    for (let depth = 0; depth < 3; depth++) {
      const below: Array<string> = [];
      for (const dir of dirs) {
        const entries = yield* directoryEntries(`${stack}/${dir}`).pipe(Effect.orElseSucceed(() => []));
        for (const { name, type } of entries) {
          const path = `${dir}${name}`;
          const lock = name.endsWith(".lock") && path !== "context.lock";
          if (name.endsWith(".lock.reap") || (lock && (yield* reviewLock(`${stack}/${path}`)) === "live")) {
            return yield* die(`the review stack is in use (${path}); let it end, then close`);
          }
          if (type === "Directory") {
            below.push(`${path}/`);
          }
        }
      }
      dirs = below;
    }
  });

const Location = Schema.Struct({
  worktree: nullable(Schema.String),
  source: nullable(Schema.String),
  space: nullable(Schema.String),
});
const location = (file: string) =>
  Effect.gen(function* () {
    const raw = (yield* isFile(file)) ? yield* readText(file).pipe(Effect.catch((error) => die(error.message))) : "";
    const value = /^\uFEFF?[ \t\r\n]*$/.test(raw) ? null : yield* jsonOf(raw);
    if (value !== null && !Schema.is(Location)(value)) {
      yield* Console.error(`error: cannot read review stack at ${file}`);
      return yield* new ExitWith({ code: 5 });
    }
    return value ?? {};
  });

// A worktree gone from disk can still be registered with the source checkout.
const registration = (stack: string, wt: string, source: string, force: boolean) =>
  Effect.gen(function* () {
    if (wt && (yield* exists(wt))) {
      yield* closeCheck(stack, wt, force);
      const path = yield* realPath(wt).pipe(Effect.catch((error) => die(error.message)));
      const common = yield* git(["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
      if (common.exitCode !== 0) {
        return yield* new ExitWith({ code: common.exitCode });
      }
      const branch = yield* gitOut(["-C", path, "symbolic-ref", "-q", "--short", "HEAD"]);
      return { path, common: common.stdout.replace(/\n+$/, ""), branch: branch.out };
    }
    const common = wt && source ? (yield* commonDir(source, true)).out : "";
    if (common) {
      const listed = yield* gitOut([`--git-dir=${common}`, "worktree", "list", "--porcelain"]);
      if (listed.ok && listed.out.split("\n").includes(`worktree ${wt}`)) {
        return { path: wt, common, branch: "" };
      }
    }
    return { path: wt, common: "", branch: "" };
  });

// Never close a saved space id: the window must still show it on this folder.
const spaceToClose = (wt: string, savedSpace: string) =>
  Effect.gen(function* () {
    if (wt && (yield* hasHelper) && (yield* herdrQuiet(["status"])).exitCode === 0) {
      const { id, ok } = yield* spaceOn(wt);
      if (ok) {
        return id;
      }
      yield* Console.error(
        "warning: herdr-app could not list its spaces; close the review space and its desk there by hand",
      );
    } else if (savedSpace) {
      yield* Console.error("warning: the Herdr app is not running; close the review space there by hand");
    }
    return "";
  });

const removeStack = (stack: string, force: boolean) =>
  Effect.gen(function* () {
    yield* closeLocks(stack);
    const data = yield* location(`${stack}/stack.json`);
    const { path, common, branch } = yield* registration(stack, data.worktree ?? "", data.source ?? "", force);
    const space = yield* spaceToClose(path, data.space ?? "");

    // Close can run inside the worktree. Keep the lock until git has finished even on a stop.
    process.chdir("/");
    if (common) {
      const args = [`--git-dir=${common}`, "worktree", "remove", ...(force ? ["--force"] : []), path];
      if (!(yield* gitOk(args, { inheritOutput: true }).pipe(Effect.uninterruptible))) {
        return yield* die(`could not remove the review worktree ${path}`);
      }
      yield* Console.log(`→ removed worktree ${path}`);
      if (branch) {
        yield* Console.log(
          `→ branch ${branch} stays in ${data.source || "the source checkout"}; delete it with git branch -d when done`,
        );
      }
    }
    // The desk runs in the run dir, which also holds our lock.
    const desk = space && (yield* spaceDesk(space));
    if (desk) {
      yield* hcQuiet(["kill", desk]).pipe(Effect.uninterruptible);
      yield* hcQuiet(["rm", desk]).pipe(Effect.uninterruptible);
    }
    yield* FileSystem.FileSystem.use((fs) => fs.remove(stack, { recursive: true, force: true })).pipe(
      Effect.uninterruptible,
      Effect.catch((error) => die(error.message)),
    );
    yield* Console.log(`→ removed run dir ${stack}`);
    // The calling terminal may go with the space.
    if (space) {
      const keep = yield* focusedSpace;
      const args = ["do", "space.close", "--id", space, "--confirmed", "true"];
      const closed = yield* herdr(args).pipe(Effect.uninterruptible);
      if (closed.exitCode !== 0) {
        return yield* die(`herdr-app did not close space ${space}; close it by hand`);
      }
      yield* Console.log(`→ closed Herdr space ${space}`);
      if (keep !== space) {
        yield* keepFocus(keep);
      }
    }
  });

export const closeReview = (slug: string, n: string, given: string, force: boolean) =>
  Effect.gen(function* () {
    const from = slug || given ? given : yield* localStack;
    if (!n && !from) {
      return yield* die("no review stack here; usage: bercail review-pr close [<PR url> | N] [--stack DIR] [--force]");
    }
    const paths = yield* Paths;
    const stack = yield* closeTarget(`${paths.bstackState ?? paths.state}/reviews`, slug, n, from);
    if (!stack) {
      return yield* Console.log(`→ nothing to close${n ? ` for PR #${n}` : ""}`);
    }
    return yield* withReviewLock(
      `${stack}/context`,
      0,
      "the review stack is busy gathering; try again when it ends",
      removeStack(stack, force),
    );
  });
