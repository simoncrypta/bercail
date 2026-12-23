// What review-pr close reads before it removes a stack: the one run dir it is
// asked for, and the locks of anything still at work in it.
import { dirname, isAbsolute, resolve } from "node:path";
import { Effect, Schema } from "effect";
import { die } from "./commands/config.ts";
import { directoryEntries, readDirectory, realPath } from "./files.ts";
import { variable } from "./platform/env.ts";
import { isDirectory, originUrl } from "./repo.ts";
import { reviewLock, saved } from "./reviewCard.ts";
import { isRepo } from "./reviewSource.ts";

// Bash prints the logical working directory, including a symlink the caller
// came through. PWD inherited from a caller that changed cwd can be stale.
export const logicalCwd = Effect.gen(function* () {
  const pwd = yield* variable("PWD");
  return pwd?.startsWith("/") && (yield* realPath(pwd).pipe(Effect.orElseSucceed(() => ""))) === process.cwd()
    ? pwd
    : process.cwd();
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
