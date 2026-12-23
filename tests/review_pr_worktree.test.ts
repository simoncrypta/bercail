// The read-only checks before bercail review-pr switches or removes a stack's
// worktree (src/reviewWorktree.ts), and the stack close finds with none given.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { failed, home, ok, pr, run, savedStack, saveStack, silent, stack, tools } from "./review_pr_fixture.ts";

savedStack(() => {
  let main: string;
  let wt: string;
  let head: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(join(tools, "git"), ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd,
      encoding: "utf8",
      env: { HOME: home, PATH: tools, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  const mark = (dir: string) =>
    writeFileSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "bercail-review-stack"), `${dir}\n`);

  // A marked review worktree, detached at #7's head.
  beforeEach(() => {
    main = join(home, "main");
    wt = join(home, "main.review-7");
    git(home, "init", "-qb", "main", main);
    git(main, "commit", "-q", "--allow-empty", "-m", "base");
    head = git(main, "rev-parse", "HEAD");
    git(main, "worktree", "add", "-q", "--detach", wt);
    mark(stack);
    saveStack(7, [{ ...pr, head_sha: head }]);
  });

  describe("check-worktree", () => {
    const check = (path = wt) => run(["check-worktree", stack, path], home);
    const refused = (why: string, path = wt) => failed(`refusing to switch ${path}: ${why}`);

    it("passes this stack's clean worktree, detached or on a PR's branch", () => {
      expect(check()).toEqual(silent(0));
      git(wt, "switch", "-qc", "retry");
      expect(check()).toEqual(silent(0));
    });

    it("refuses a worktree marked for another stack or none, a link to this one, and a path that is no checkout", () => {
      const link = join(home, "link");
      symlinkSync(wt, link);
      expect(check(link)).toEqual(refused("not this stack's review worktree", link));
      mark(`${stack}0`);
      expect(check()).toEqual(refused("not this stack's review worktree"));
      symlinkSync(stack, join(home, "linked"));
      mark(join(home, "linked"));
      expect(check()).toEqual(refused("not this stack's review worktree"));
      expect(check(main)).toEqual(refused("not this stack's review worktree", main));
      const stderr = expect.stringMatching(/^fatal: not a git repository[^\n]*\n$/);
      expect(check(home)).toEqual({ status: 1, stdout: "", stderr });
    });

    it("refuses a branch that is no PR's, and any branch when stack.json cannot be read", () => {
      git(wt, "switch", "-qc", "mine/work");
      expect(check()).toEqual(refused("it is on mine/work, not detached or on a PR's branch"));
      git(wt, "switch", "-qc", "retry");
      writeFileSync(join(stack, "stack.json"), "{");
      expect(check()).toEqual(refused("it is on retry, not detached or on a PR's branch"));
    });

    it("refuses local changes, an untracked file included", () => {
      writeFileSync(join(wt, "note"), "mine");
      expect(check()).toEqual(refused("it has local changes"));
    });
  });

  describe("close-check", () => {
    const check = (force = 0, path = wt) => run(["close-check", stack, path, String(force)], home);
    const refused = (why: string, path = wt) => failed(`refusing to remove ${path}: ${why}`);
    const commit = () => {
      git(wt, "commit", "-q", "--allow-empty", "-m", "mine");
      return git(wt, "rev-parse", "HEAD");
    };

    it("passes a clean worktree at a PR's head, by a marker that reaches the stack through a link", () => {
      symlinkSync(stack, join(home, "linked"));
      mark(join(home, "linked"));
      expect(check()).toEqual(silent(0));
    });

    it("refuses another stack's worktree, a link, the main checkout and a folder of no repo, forced or not", () => {
      const link = join(home, "link");
      symlinkSync(wt, link);
      const plain = join(home, "plain");
      mkdirSync(plain);
      mark(join(home, "gone"));
      for (const force of [0, 1]) {
        expect(check(force)).toEqual(refused("not this stack's review worktree"));
        expect(check(force, main)).toEqual(refused("it is a main checkout", main));
        expect(check(force, plain)).toEqual(refused("not a git worktree; move it away, then close again", plain));
      }
      mark(stack);
      expect(check(1, link)).toEqual(refused("not this stack's review worktree", link));
    });

    it("refuses a blank marker from the run dir, which an empty path would resolve to", () => {
      mark("");
      for (const force of ["0", "1"]) {
        expect(run(["close-check", stack, wt, force], stack)).toEqual(refused("not this stack's review worktree"));
      }
    });

    it("refuses local changes unless forced", () => {
      writeFileSync(join(wt, "note"), "mine");
      expect(check()).toEqual(refused("it has local changes; commit or move them, or pass --force to drop them"));
      expect(check(1)).toEqual(silent(0));
    });

    it("refuses a detached commit that is no PR's head unless forced, and takes one on a branch", () => {
      const mine = commit();
      const way = `put a branch on it (git -C ${wt} switch -c NAME), or pass --force to drop it`;
      expect(check()).toEqual(refused(`its HEAD ${mine} is on no branch and is no PR's head; ${way}`));
      expect(check(1)).toEqual(silent(0));
      git(wt, "switch", "-qc", "mine");
      expect(check()).toEqual(silent(0));
    });

    it("stops with git's status when HEAD has no commit", () => {
      git(wt, "switch", "-q", "--orphan", "empty");
      expect(check()).toEqual({ status: 128, stdout: "", stderr: expect.stringContaining("HEAD") });
    });
  });

  it("local-stack is the folder's own stack, else the one its worktree is marked for, else an empty line", () => {
    expect(run(["local-stack"])).toEqual(ok(stack));
    const sub = join(wt, "sub");
    mkdirSync(sub);
    expect(run(["local-stack"], sub)).toEqual(ok(stack));
    expect(run(["local-stack"], home)).toEqual(ok(""));
    rmSync(join(stack, "stack.json"));
    expect(run(["local-stack"], wt)).toEqual(ok(""));
  });
});
