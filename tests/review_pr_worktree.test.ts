// The checks before bercail review-pr switches or removes a stack's worktree
// (src/reviewWorktree.ts), the stack close finds with none given, and what makes
// and moves the worktree: the gather, select and checkout (src/reviewMove.ts).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
    }).trimEnd();
  const withStatus = (porcelain: string, refusal: ReturnType<typeof failed>) => ({
    ...refusal,
    stderr: `${porcelain}\n${refusal.stderr}`,
  });
  const mark = (dir: string) =>
    writeFileSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "bercail-review-stack"), `${dir}\n`);
  const commit = () => {
    git(wt, "commit", "-q", "--allow-empty", "-m", "mine");
    return git(wt, "rev-parse", "HEAD");
  };

  // A marked review worktree, detached at #7's head.
  beforeEach(() => {
    for (const cli of ["gh", "origin", "gt"]) writeFileSync(join(tools, cli), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    main = join(home, "main");
    wt = join(home, "main.review-7");
    git(home, "init", "-qb", "main", main);
    git(main, "commit", "-q", "--allow-empty", "-m", "base");
    head = git(main, "rev-parse", "HEAD");
    git(main, "worktree", "add", "-q", "--detach", wt);
    mark(stack);
    saveStack(7, [{ ...pr, head_sha: head }]);
  });

  describe("place-worktree on a worktree that is there", () => {
    const check = (path = wt) => run(["place-worktree", stack, main, path, head], home);
    const refused = (why: string, path = wt) => failed(`refusing to switch ${path}: ${why}`);

    it("passes this stack's clean worktree, detached or on a PR's branch", () => {
      expect(check()).toEqual(silent(0));
      git(wt, "switch", "-qc", "retry");
      commit();
      expect(check()).toEqual(silent(0));
    });

    it("refuses a worktree marked for another stack or none, a link to this one, and a folder that is no checkout", () => {
      const link = join(home, "link");
      symlinkSync(wt, link);
      expect(check(link)).toEqual(refused("not this stack's review worktree", link));
      mark(`${stack}0`);
      expect(check()).toEqual(refused("not this stack's review worktree"));
      symlinkSync(stack, join(home, "linked"));
      mark(join(home, "linked"));
      expect(check()).toEqual(refused("not this stack's review worktree"));
      expect(check(main)).toEqual(refused("not this stack's review worktree", main));
      expect(check(home)).toEqual(failed(`refusing to overwrite ${home}`));
    });

    it("refuses a branch that is no PR's, and any branch when stack.json cannot be read", () => {
      git(wt, "switch", "-qc", "mine/work");
      expect(check()).toEqual(refused("it is on mine/work, not detached or on a PR's branch"));
      git(wt, "switch", "-qc", "retry");
      writeFileSync(join(stack, "stack.json"), "{");
      expect(check()).toEqual(refused("it is on retry, not detached or on a PR's branch"));
    });

    it("refuses local changes, an untracked file included, before checking the detached commit", () => {
      commit();
      writeFileSync(join(wt, "note"), "mine");
      expect(check()).toEqual(withStatus("?? note", refused("it has local changes")));
    });
  });

  describe("moves", () => {
    let next: string;
    const row = (number: number, branch: string, sha: string) => ({ ...pr, number, head: branch, head_sha: sha });
    // As jq wrote it: 5.0 keeps its zero.
    const text = (current: number, branch = "docs") => {
      const prs = [row(7, "retry", head), row(8, branch, next)];
      return `${JSON.stringify({ worktree: wt, current, prs, gather_s: 5.5 }, null, 2)}\n`.replace("5.5", "5.0");
    };
    const save = (saved: string) => writeFileSync(join(stack, "stack.json"), saved);
    const put = (name: string, content: string) => writeFileSync(join(wt, name), content);
    const move = (sub: string, n = "8") => run([sub, n, "--stack", stack], home);
    const place = (path: string, sha = next) => run(["place-worktree", stack, main, path, sha], home);
    const say = (dir: string, ...commands: Array<string>) => commands.map((args) => git(dir, ...args.split(" ")));
    const now = () => say(wt, "rev-parse HEAD", "branch --show-current", "status --porcelain");
    // The person's checkout, edit and branches; the worktree and its files; the stack.
    const all = () => ({
      person: say(main, "status -b --porcelain", "diff", "for-each-ref"),
      wt: [...now(), ...readdirSync(wt).map((name) => name === ".git" || readFileSync(join(wt, name), "utf8"))],
      stack: [readFileSync(join(stack, "stack.json"), "utf8"), readdirSync(stack).sort()],
    });
    const ends = (why: string) => expect.stringMatching(new RegExp(`${why}[^\\n]*\\n$`));
    const hook = (body: string) => {
      mkdirSync(join(main, ".git/hooks"), { recursive: true });
      const start = `#!/bin/sh\nPATH=/usr/bin:/bin; lock="${stack}/context.lock"; said="${home}/hook"\n`;
      writeFileSync(join(main, ".git/hooks/post-checkout"), start + body, { mode: 0o755 });
    };

    // #8 one commit on, and an edit of the person's in the main checkout.
    beforeEach(() => {
      writeFileSync(join(main, "file"), "base");
      say(main, "add .", "commit -qm seven");
      head = git(main, "rev-parse", "HEAD");
      git(wt, "checkout", "-q", head);
      for (const name of ["file", "added"]) writeFileSync(join(main, name), "eight");
      say(main, "add .", "commit -qm eight");
      next = git(main, "rev-parse", "HEAD");
      writeFileSync(join(main, "file"), "mine");
      for (const dir of [`pr-7/${head}`, `pr-8/${next}`]) mkdirSync(join(stack, dir), { recursive: true });
      save(text(7));
    });

    it("select detaches the worktree at the PR's head and records it, and touches nothing of the person's", () => {
      const before = all();
      save(text(7).replace('"current": 7', '"current": 7.0'));
      expect(move("select")).toEqual(silent(0));
      expect(now()).toEqual([next, "", ""]);
      expect(all()).toMatchObject({ person: before.person, stack: [text(8), before.stack[1]] });
      const usage = "bercail review-pr: unknown option --version; run bercail review-pr --help\n";
      expect(run(["select", "--version"])).toEqual({ status: 2, stdout: "", stderr: usage });
    });

    it("checkout makes a missing branch at the head, then uses it, and prints where it is", () => {
      const out = `${JSON.stringify({ worktree: wt, branch: "docs", note: null }, null, 2)}\n`;
      for (const again of ["made", "used", "there already"]) {
        if (again === "used") expect(move("select", "7")).toEqual(silent(0));
        expect(move("checkout"), again).toEqual({ status: 0, stdout: out, stderr: "" });
        expect(now()).toEqual([next, "docs", ""]);
      }
      expect(git(main, "rev-parse", "docs")).toBe(next);
    });

    const fork = (flag: unknown) =>
      writeFileSync(join(stack, "pr-8", next, "pr.json"), JSON.stringify({ isCrossRepository: flag }));
    it.each([
      ["at another commit", "your docs is at", () => say(main, `branch docs ${head}`)],
      ["checked out elsewhere", "docs is checked out in", () => say(main, "switch -qc docs")],
      ["git would not take", "a..b is not a branch name git takes", () => save(text(7, "a..b"))],
      ["of a fork", "docs is a fork's branch", () => fork(true)],
      ["of a fork, as text", "docs is a fork's branch", () => fork("true")],
    ])("checkout of a branch %s detaches at the head, says why, and moves no branch", (_, why, arrange) => {
      arrange();
      const { person } = all();
      const { status, stdout } = move("checkout");
      const note = expect.stringContaining(why);
      expect({ status, ...JSON.parse(stdout) }).toEqual({ status: 0, worktree: wt, branch: null, note });
      expect([now(), all().person]).toEqual([[next, "", ""], person]);
    });

    it.each(["place-worktree", "select", "checkout"])("%s warns but moves off a detached commit", (sub) => {
      const path = join(home, "main with spaces.review-7");
      git(main, "worktree", "move", wt, path);
      wt = path;
      save(text(7));
      const mine = commit();
      const branch = sub === "checkout" ? "docs" : "";
      const stdout = branch ? `${JSON.stringify({ worktree: wt, branch, note: null }, null, 2)}\n` : "";
      const command = `git -C ${wt.replaceAll(" ", "\\ ")} branch review-save-${mine} ${mine}`;
      const stderr = `warning: detached commit ${mine} is on no local branch. To keep it:\n${command}\n`;
      expect(sub === "place-worktree" ? place(wt) : move(sub)).toEqual({ status: 0, stdout, stderr });
      expect(now()).toEqual([next, branch, ""]);
      expect(move("select", "7")).toEqual(silent(0));
      expect(now()).toEqual([head, "", ""]);
    });

    it("gather stays quiet at the same target and when leaving an earlier saved PR head", () => {
      const old = commit();
      expect(place(wt, old)).toEqual(silent(0));
      saveStack(7, [row(7, "retry", old)]);
      expect(place(wt)).toEqual(silent(0));
      expect(now()).toEqual([next, "", ""]);
    });

    it("stays quiet when a local branch contains the detached commit below its tip", () => {
      const mine = commit();
      git(wt, "branch", "saved", commit());
      git(wt, "switch", "-q", "--detach", mine);
      expect(move("select")).toEqual(silent(0));
    });

    const inTheWay = "refusing to switch .*: it would replace your added; move it out of the worktree, then try again";
    const refusals: ReadonlyArray<[string, string, () => unknown]> = [
      ["an edited file", "it has local changes", () => put("file", "my edit")],
      ["a new file", "it has local changes", () => put("note", "my note")],
      [
        "a new file git status hides",
        "it has local changes",
        () => [say(main, "config status.showUntrackedFiles no"), put("added", "mine")],
      ],
      [
        "a file git ignores where the PR has its own",
        inTheWay,
        () => [writeFileSync(join(main, ".git/info/exclude"), "added\n"), put("added", "mine")],
      ],
      [
        "an ignored file in a sparse checkout",
        inTheWay,
        () => [
          say(wt, "sparse-checkout set --no-cone /file /added"),
          writeFileSync(join(main, ".git/info/exclude"), "added\n"),
          put("added", "mine"),
        ],
      ],
      ["another stack's marker", "not this stack's review worktree", () => mark(`${stack}0`)],
      ["a branch of the person's", "it is on mine", () => say(wt, "switch -qc mine")],
      [
        "an index git holds",
        "could not detach",
        () => writeFileSync(join(main, ".git/worktrees/main.review-7/index.lock"), ""),
      ],
      ["a worktree that is gone", "cannot change to", () => save(text(7).replace(wt, `${wt}-gone`))],
      ["no worktree in the stack", "no review worktree in", () => save(text(7).replace(wt, ""))],
      [
        "two rows for the PR",
        "could not detach",
        () => save(text(7).replace("[", `[${JSON.stringify(row(8, "docs", next))},`)),
      ],
    ];
    it.each(
      refusals.flatMap(([name, why, arrange]) =>
        ["select", "checkout"].map((sub) => [sub, name, why, arrange] as const),
      ),
    )("%s refuses %s, and leaves the worktree, the branches and the stack as they were", (sub, _, why, arrange) => {
      arrange();
      const before = all();
      expect(move(sub)).toEqual({ status: 1, stdout: "", stderr: ends(why) });
      expect(all()).toEqual(before);
    });

    // The gather gets its worktree and target from the new PR data, not the saved stack.
    it.each(refusals.slice(0, -3))("place-worktree refuses %s, and leaves everything as it was", (_, why, arrange) => {
      arrange();
      const before = all();
      const stderr = ends(why.replace("detach", "put the review worktree"));
      expect(place(wt)).toEqual({ status: 1, stdout: "", stderr });
      expect(all()).toEqual(before);
    });

    it("names one of several files in the way, and git's words above name them all", () => {
      writeFileSync(join(main, ".git/info/exclude"), "*.log\n");
      for (const name of ["a.log", "b.log", "c d.log"]) writeFileSync(join(main, name), "eight");
      say(main, "add -f .", "commit -qm logs");
      next = git(main, "rev-parse", "HEAD");
      for (const name of ["a.log", "b.log", "c d.log"]) put(name, "mine");
      const { stderr } = place(wt);
      expect(stderr).toContain("\ta.log\n\tb.log\n\tc d.log\n");
      expect(stderr).toEqual(
        ends("it would replace your a.log and 2 more; move them out of the worktree, then try again"),
      );
    });

    it("does not take what a failed hook lists for files in the way", () => {
      hook("printf 'ran:\\n\\tlint\\n' >&2; exit 1");
      expect(move("select")).toEqual({
        status: 1,
        stdout: "",
        stderr: `ran:\n\tlint\nerror: could not detach ${wt} at ${next}\n`,
      });
    });

    describe("place-worktree on a free path", () => {
      let path: string;
      const marker = () => join(main, ".git/worktrees/main.review-8/bercail-review-stack");
      beforeEach(() => {
        path = join(home, "main.review-8");
      });

      it("makes it detached at the head and marks it, moves it the next time, and touches nothing else", () => {
        const before = all();
        for (const sha of [head, next]) {
          expect(place(path, sha)).toEqual(silent(0));
          expect(say(path, "rev-parse HEAD", "branch --show-current", "status --porcelain")).toEqual([sha, "", ""]);
        }
        expect(readFileSync(marker(), "utf8")).toBe(`${stack}\n`);
        expect(all()).toEqual(before);
      });

      // Git writes FILE through a filter that fails, so it stops halfway.
      const unwritable = (file: string) => {
        mkdirSync(join(main, ".git/info"), { recursive: true });
        writeFileSync(join(main, ".git/info/attributes"), `${file} filter=bad\n`);
        say(main, "config filter.bad.clean /bin/cat", "config filter.bad.required true");
        git(main, "config", "filter.bad.smudge", "exit 1");
      };

      it.each([
        ["has no such commit", "1".repeat(40), () => undefined],
        ["cannot write a file", "", () => unwritable("file")],
      ])("leaves no folder, registration or ref when git %s", (_, bad, arrange) => {
        arrange();
        const list = () => [say(main, "worktree list --porcelain"), readdirSync(home), all()];
        const [before, sha] = [list(), bad || next];
        const stderr = ends(`could not put the review worktree ${path} at ${sha}`);
        expect(place(path, sha)).toEqual({ status: 1, stdout: "", stderr });
        expect(list()).toEqual(before);
      });

      it("a move git cannot finish touches nothing of the person's or the stack, and is refused the next time", () => {
        const { person, stack: saved } = all();
        unwritable("file");
        expect(place(wt)).toMatchObject({ status: 1, stderr: ends("could not put the review worktree") });
        const refusal = failed(`refusing to switch ${wt}: it has local changes`);
        expect(place(wt)).toEqual(withStatus(git(wt, "status", "--porcelain"), refusal));
        expect(all()).toMatchObject({ person, stack: saved });
      });

      it("does not make one again that was deleted by hand while git still lists it", () => {
        expect(place(path)).toEqual(silent(0));
        rmSync(path, { recursive: true });
        const before = all();
        const stderr = expect.stringContaining(`could not put the review worktree ${path} at ${next}`);
        expect([place(path), existsSync(path), all()]).toEqual([{ status: 1, stdout: "", stderr }, false, before]);
      });

      it("does not wait for a job a hook leaves running", () => {
        // It gives bercail, the parent of the hook's git, ten seconds to end.
        hook(`p=$(ps -o ppid= -p $PPID) && [ -n "$p" ] || exit 1
(i=0; while kill -0 $p && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done 2>/dev/null; [ $i = 200 ] || echo free >"$said") &`);
        expect(place(path)).toEqual(silent(0));
        expect(readFileSync(join(home, "hook"), "utf8")).toBe("free\n");
      });

      it.each([
        ["a file", () => writeFileSync(path, "mine"), ""],
        ["an empty folder", () => mkdirSync(path), ""],
        ["another repo's checkout", () => git(home, "init", "-q", path), ": not a worktree of "],
        ["a folder in another repo", () => [git(home, "init", "-q"), mkdirSync(path)], ""],
        ["a broken checkout", () => [mkdirSync(path), writeFileSync(join(path, ".git"), "junk")], ""],
      ])("refuses %s of the person's there, and leaves it", (_, arrange, why) => {
        arrange();
        const seen = () => [
          all(),
          new Set(readdirSync(home, { recursive: true, encoding: "utf8" })),
          statSync(path).mtimeMs,
        ];
        const before = seen();
        expect(place(path)).toEqual(failed(`refusing to overwrite ${path}${why}${why && main}`));
        expect(seen()).toEqual(before);
      });

      it.each([
        [
          "git was stopped before its files",
          () => git(main, "worktree", "add", "-q", "--no-checkout", "--detach", path, next),
          "",
        ],
        ["a hook failed", () => (hook("exit 3"), place(path)), `could not put the review worktree`],
        ["the marker could not be written", () => (hook(`mkdir "${marker()}"`), place(path)), "could not mark"],
      ])("a half-made worktree is never taken for a good one: %s", (_, arrange, why) => {
        const first = arrange();
        if (why) expect(first).toMatchObject({ status: 1, stderr: expect.stringContaining(why) });
        rmSync(join(main, ".git/hooks"), { recursive: true, force: true });
        const before = all();
        expect(place(path)).toEqual(failed(`refusing to switch ${path}: not this stack's review worktree`));
        expect(all()).toEqual(before);
      });

      it("a TERM while git makes it still marks it, so the next gather can use it", () => {
        // The hook's parent is git, and git's is bercail.
        hook('[ -e "$said" ] || { echo >"$said"; kill -TERM $(ps -o ppid= -p $PPID); sleep 0.5; }');
        expect(place(path).status).toBe(130);
        expect(readFileSync(marker(), "utf8")).toBe(`${stack}\n`);
        expect(place(path)).toEqual(silent(0));
      });
    });

    it("a TERM during the switch lets git finish and keeps the lock until it has", () => {
      hook(
        'owner=$(readlink "$lock"); kill -TERM "$owner"; sleep 0.5; [ "$(readlink "$lock")" = "$owner" ] && echo held >"$said"',
      );
      expect(move("select").status).toBe(130);
      expect(readFileSync(join(home, "hook"), "utf8")).toBe("held\n");
      expect([now(), readdirSync(stack).filter((name) => name.includes("lock"))]).toEqual([[next, "", ""], []]);
    });

    it("a job a hook leaves running does not keep the lock", async () => {
      // It gives the lock ten seconds to go, and bercail must not wait for it.
      hook(
        '(i=0; while [ -L "$lock" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done; [ -L "$lock" ] || echo free >"$said") &',
      );
      expect(move("select")).toEqual(silent(0));
      const said = () => existsSync(join(home, "hook")) && readFileSync(join(home, "hook"), "utf8");
      await expect.poll(said, { timeout: 10_000 }).toBe("free\n");
    });
  });

  describe("close-check", () => {
    const check = (force = 0, path = wt) => run(["close-check", stack, path, String(force)], home);
    const refused = (why: string, path = wt) => failed(`refusing to remove ${path}: ${why}`);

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

    it.each(["normal", "no"])("refuses an untracked file unless forced with status.showUntrackedFiles=%s", (mode) => {
      git(main, "config", "status.showUntrackedFiles", mode);
      writeFileSync(join(wt, "note"), "mine");
      const refusal = refused("it has local changes; commit or move them, or pass --force to drop them");
      expect(check()).toEqual(withStatus("?? note", refusal));
      expect(check(1)).toEqual(silent(0));
    });

    it("refuses when git status fails unless forced, and shows git's error", () => {
      git(main, "config", "status.renames", "bogus");
      const result = check();
      expect(result).toMatchObject({ status: 1, stdout: "" });
      expect(result.stderr).toContain("status.renames");
      expect(result.stderr).toContain(refused("git status failed").stderr);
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
