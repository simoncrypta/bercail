// review-pr's gather, select and checkout: make a stack's review worktree, or move
// it to one of its PRs. The source checkout is not switched, and no branch of the
// person's moves.
import { Console, Effect } from "effect";
import { die } from "./commands/config.ts";
import { exists, readText, realPath, writeText } from "./files.ts";
import { gitOk, gitOut } from "./git.ts";
import { at, isJsonObject, pretty, savedJson } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { withReviewLock } from "./reviewLock.ts";
import { commonDir } from "./reviewSource.ts";
import { checkWorktree } from "./reviewWorktree.ts";

const physical = (path: string) => realPath(path).pipe(Effect.orElseSucceed(() => ""));
const json = (path: string) =>
  readText(path).pipe(
    Effect.flatMap(savedJson),
    Effect.orElseSucceed(() => undefined),
  );

// A git told to stop halfway leaves the worktree between two PRs, and the next
// move would refuse that as local changes. A stop of bercail waits for it, but
// not for what a hook leaves running: that would hold a pipe open, not a file.
const toStderr = { stdoutFd: 2, stderrFd: 2 };
const move = (wt: string, ...args: ReadonlyArray<string>) =>
  Effect.uninterruptible(gitOk(["-C", wt, "switch", "--quiet", ...args], toStderr));

// A new worktree WT of MAIN at SHA, then its marker, in the per-worktree git dir:
// not git config, and not a file in the worktree. Both or neither when bercail is
// stopped. One that git left without its marker is refused from then on.
const make = (stack: string, main: string, wt: string, sha: string) =>
  Effect.gen(function* () {
    if (!(yield* gitOk(["-C", main, "worktree", "add", "--quiet", "--detach", wt, sha], toStderr))) {
      return false;
    }
    const gitDir = yield* gitOut(["-C", wt, "rev-parse", "--absolute-git-dir"]);
    const marked =
      gitDir.ok && (yield* writeText(`${gitDir.out}/bercail-review-stack`, `${stack}\n`).pipe(Effect.isSuccess));
    return marked || (yield* die(`could not mark ${wt} as this stack's; git worktree remove it, then try again`));
  }).pipe(Effect.uninterruptible);

// The gather's worktree WT, beside MAIN, at SHA: made, or moved when it is this
// stack's and has nothing to lose. Bash holds the stack's lock.
export const placeWorktree = (stack: string, main: string, wt: string, sha: string) =>
  Effect.gen(function* () {
    const there = yield* exists(wt);
    if (there) {
      const theirs = yield* commonDir(wt, true);
      if (!(yield* exists(`${wt}/.git`)) || !theirs.ok) {
        return yield* die(`refusing to overwrite ${wt}`);
      }
      if ((yield* commonDir(main, false)).out !== theirs.out) {
        return yield* die(`refusing to overwrite ${wt}: not a worktree of ${main}`);
      }
      yield* checkWorktree(stack, wt);
    }
    if (!(yield* there ? move(wt, "--detach", sha) : make(stack, main, wt, sha))) {
      return yield* die(`could not put the review worktree ${wt} at ${sha}`);
    }
  });

// The worktree git lists BRANCH checked out in.
const holder = (wt: string, branch: string) =>
  Effect.map(gitOut(["-C", wt, "worktree", "list", "--porcelain"]), ({ out }) => {
    const lines = out.split("\n");
    const above = lines.slice(0, lines.indexOf(`branch refs/heads/${branch}`) + 1);
    return above.findLast((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? "";
  });

const off = (note: string) => ({ on: false, note });

// Puts WT on BRANCH where that moves no branch: one at SHA is used, a missing one
// is made there, but not for a fork's PR. When it did not, the note says why.
const toBranch = (wt: string, branch: string, sha: string, dir: string) =>
  Effect.gen(function* () {
    const fork = at(yield* json(`${dir}/pr.json`), "isCrossRepository");
    if (fork === true || fork === "true") {
      return off(`${branch} is a fork's branch; no local branch is made for it`);
    }
    if (!(yield* gitOk(["check-ref-format", "--branch", branch], { quiet: true }))) {
      return off(`${branch} is not a branch name git takes`);
    }
    const where = yield* holder(wt, branch);
    if (where && (yield* physical(where)) !== (yield* physical(wt))) {
      return off(`${branch} is checked out in ${where}`);
    }
    const tip = yield* gitOut(["-C", wt, "rev-parse", "-q", "--verify", `refs/heads/${branch}^{commit}`]);
    if (tip.ok && tip.out !== sha) {
      return off(`your ${branch} is at ${tip.out.slice(0, 7)}, not the PR head ${sha.slice(0, 7)}; it is left alone`);
    }
    return { on: yield* tip.ok ? move(wt, branch) : move(wt, "--create", branch, sha), note: "" };
  });

// Moves WT to PR N at its head: detached, or with a run dir DIR on the PR's
// branch when it can be. A shell in it then prints {worktree, branch, note}.
export const moveWorktree = (stack: string, n: number, wt: string, dir?: string) =>
  // checkout runs under the Stack tab's 30 s, so a busy stack says so.
  withReviewLock(
    `${stack}/context`,
    dir === undefined ? 30 : 10,
    "the review stack is busy gathering; try again",
    Effect.gen(function* () {
      const file = `${stack}/stack.json`;
      const saved = yield* json(file);
      if (!isJsonObject(saved)) {
        return yield* die(`cannot read review stack at ${file}`);
      }
      const prs: ReadonlyArray<unknown> = Array.isArray(saved.prs) ? saved.prs : [];
      const rows = prs.filter((row) => at(row, "number") === n);
      const pr = rows.length === 1 ? rows[0] : undefined;
      const [sha = "", branch = ""] = [at(pr, "head_sha"), at(pr, "head")].map((v) => (typeof v === "string" ? v : ""));
      if (!wt) {
        return yield* die(`no review worktree in ${file}; run review-pr <url> again`);
      }
      yield* checkWorktree(stack, wt);
      const { on, note } = dir === undefined ? { on: false, note: "" } : yield* toBranch(wt, branch, sha, dir);
      if (!on && !(yield* move(wt, "--detach", sha))) {
        return yield* die(`could not detach ${wt} at ${sha}`);
      }
      // A bigint: a number would keep the text the old one was saved with.
      const next = pretty(Object.assign(saved, { current: BigInt(n) }));
      yield* writeWhole(stack, "stack.json.", file, `${next}\n`).pipe(Effect.catch(() => die(`cannot write ${file}`)));
      if (dir !== undefined) {
        yield* Console.log(pretty({ worktree: wt, branch: on ? branch : null, note: note || null }));
      }
    }),
  );
