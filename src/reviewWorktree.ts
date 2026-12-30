// The checks on a stack's review worktree before review-pr switches or removes
// it. They only read: a worktree passes when review-pr marked it for this stack
// and nothing in it would be lost.
import { Console, Effect, FileSystem, Schema } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith, Failed } from "./commands/failed.ts";
import { readText, realPath } from "./files.ts";
import { git, gitOut } from "./git.ts";
import { quoted } from "./quoted.ts";
import { saved } from "./reviewCard.ts";

// The run dir review-pr wrote in a worktree's git dir, outside the checkout. A
// blank marker is none: as a path it would be the folder close runs in.
export const markedStack = (gitDir: string) =>
  readText(`${gitDir}/bercail-review-stack`).pipe(
    Effect.map((text) => text.replace(/\n+$/, "") || undefined),
    Effect.orElseSucceed(() => undefined),
  );

const isLink = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.readLink(path)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const field = Schema.optional(Schema.Unknown);
const Heads = Schema.Struct({ prs: Schema.Array(Schema.Struct({ head: field, head_sha: field })) });
const listed = (stack: string, key: "head" | "head_sha", value: string) =>
  saved(`${stack}/stack.json`, Heads).pipe(Effect.map((s) => s?.prs.some((pr) => pr[key] === value) ?? false));

const localChanges = (wt: string, refuse: typeof die) =>
  Effect.gen(function* () {
    const status = yield* gitOut(["-C", wt, "status", "--porcelain", "--untracked-files=normal"]);
    if (!status.ok) {
      return yield* refuse("git status failed");
    }
    if (status.out === "") {
      return false;
    }
    yield* Console.error(status.out);
    return true;
  });

// Git's quiet switch won't say how to keep a detached commit. Name it by SHA
// so the command still works after the switch, without moving the worktree.
const warnDetached = (stack: string, wt: string, target: string) =>
  Effect.gen(function* () {
    const { ok, out: sha } = yield* gitOut(["-C", wt, "rev-parse", "HEAD"]);
    if (!ok || sha === target || (yield* listed(stack, "head_sha", sha))) {
      return;
    }
    const branches = yield* gitOut(["-C", wt, "for-each-ref", `--contains=${sha}`, "--count=1", "refs/heads"]);
    if (branches.ok && !branches.out) {
      const keep = `git -C ${quoted(wt)} branch review-save-${sha} ${sha}`;
      yield* Console.error(`warning: detached commit ${sha} is on no local branch. To keep it:\n${keep}`);
    }
  });

// Before a switch: clean, and detached or on a PR's branch, where review-pr
// checkout put it.
export const checkWorktree = (stack: string, wt: string, target: string) =>
  Effect.gen(function* () {
    const refuse = (why: string) => die(`refusing to switch ${wt}: ${why}`);
    const gitDir = yield* gitOut(["-C", wt, "rev-parse", "--absolute-git-dir"]);
    if (!gitDir.ok) {
      return yield* new Failed();
    }
    if ((yield* isLink(wt)) || (yield* markedStack(gitDir.out)) !== stack) {
      return yield* refuse("not this stack's review worktree");
    }
    const head = yield* gitOut(["-C", wt, "symbolic-ref", "-q", "HEAD"]);
    const branch = head.out.replace(/^refs\/heads\//, "");
    if (head.ok && !(yield* listed(stack, "head", branch))) {
      return yield* refuse(`it is on ${branch}, not detached or on a PR's branch`);
    }
    if (yield* localChanges(wt, refuse)) {
      return yield* refuse("it has local changes");
    }
    if (!head.ok) {
      yield* warnDetached(stack, wt, target);
    }
  });

// Before close removes it. FORCE drops what is in it, never another worktree.
export const closeCheck = (stack: string, wt: string, force: boolean) =>
  Effect.gen(function* () {
    const refuse = (why: string) => die(`refusing to remove ${wt}: ${why}`);
    const gitDir = yield* gitOut(["-C", wt, "rev-parse", "--absolute-git-dir"], { quiet: true });
    if (!gitDir.ok) {
      return yield* refuse("not a git worktree; move it away, then close again");
    }
    const common = yield* gitOut(["-C", wt, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (gitDir.out === common.out) {
      return yield* refuse("it is a main checkout");
    }
    const marked = yield* markedStack(gitDir.out);
    const real = marked === undefined ? undefined : yield* realPath(marked).pipe(Effect.orElseSucceed(() => undefined));
    if ((yield* isLink(wt)) || real !== stack) {
      return yield* refuse("not this stack's review worktree");
    }
    if (force) {
      return;
    }
    if (yield* localChanges(wt, refuse)) {
      return yield* refuse("it has local changes; commit or move them, or pass --force to drop them");
    }
    const head = yield* git(["-C", wt, "rev-parse", "HEAD"]);
    if (head.exitCode !== 0) {
      return yield* new ExitWith({ code: head.exitCode });
    }
    // A commit made on the detached worktree is on no branch and would go with it.
    const sha = head.stdout.trimEnd();
    const attached = yield* gitOut(["-C", wt, "symbolic-ref", "-q", "HEAD"]);
    if (!attached.ok && !(yield* listed(stack, "head_sha", sha))) {
      const keep = `put a branch on it (git -C ${wt} switch -c NAME), or pass --force to drop it`;
      return yield* refuse(`its HEAD ${sha} is on no branch and is no PR's head; ${keep}`);
    }
  });
