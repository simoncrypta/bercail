// review-pr close (src/reviewClose.ts): the run dir, its locks and the removal.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { failed, home, ok, run, savedStack, silent, tools } from "./review_pr_fixture.ts";

savedStack(() => {
  let root: string;
  let calls: string;
  beforeEach(() => {
    root = join(home, "state/bercail/reviews");
    calls = join(home, "calls");
    // PATH is TOOLS alone: no case reaches a real one, whichever branch it takes.
    for (const cli of ["gh", "origin", "gt"]) {
      writeFileSync(join(tools, cli), `#!/bin/sh\necho "${cli} $*" >>"${calls}"\nexit 1\n`, { mode: 0o755 });
    }
  });
  afterEach(() => expect(existsSync(calls)).toBe(false));

  // A run dir ROOT/PATH whose stack.json lists PRS, or holds that text.
  const review = (path: string, prs: ReadonlyArray<number> | string) => {
    const dir = join(root, path);
    mkdirSync(dir, { recursive: true });
    const text = typeof prs === "string" ? prs : JSON.stringify({ prs: prs.map((number) => ({ number })) });
    writeFileSync(join(dir, "stack.json"), text);
    return dir;
  };

  describe("close", () => {
    const close = (dir: string) => run(["close", "--stack", dir], home);

    it("a URL beats the number and stack, keeping the exact digits of the requested run", () => {
      const plain = review("origin.cursor.com/acme/widgets/stack-7", [7]);
      const padded = review("origin.cursor.com/acme/widgets/stack-007", [7]);
      const other = review("github.com/acme/widgets/stack-8", [8]);
      const url = "https://review.cursor.com/pr/acme/widgets/007?tab=files";
      expect(run(["close", url, "--stack", other, "8"], home)).toEqual(ok(`→ removed run dir ${padded}`));
      expect([plain, padded, other].map(existsSync)).toEqual([true, false, true]);
    });

    it("uses --stack before the environment and the environment before the checkout's marker", () => {
      const local = review("github.com/acme/widgets/stack-7", [7]);
      const env = review("github.com/acme/widgets/stack-8", [8]);
      const named = review("github.com/acme/widgets/stack-9", [9]);
      execFileSync(join(tools, "git"), ["init", "-q", home]);
      writeFileSync(join(home, ".git/bercail-review-stack"), `${local}\n`);
      expect(run(["close", "--stack", named], home, env)).toEqual(ok(`→ removed run dir ${named}`));
      expect(run(["close"], home, env)).toEqual(ok(`→ removed run dir ${env}`));
      expect(run(["close"], home)).toEqual(ok(`→ removed run dir ${local}`));
    });

    it("checks for live work before reading stack.json and releases its lock on either refusal", () => {
      const dir = review("github.com/acme/widgets/stack-7", "{");
      writeFileSync(join(dir, "stack.md"), "saved review");
      symlinkSync(String(process.pid), join(dir, "summary.lock"));
      expect(close(dir)).toEqual(failed("the review stack is in use (summary.lock); let it end, then close"));
      expect(readdirSync(dir).sort()).toEqual(["stack.json", "stack.md", "summary.lock"]);
      rmSync(join(dir, "summary.lock"));
      for (const invalid of ["{", "\u00a0", "\v"]) {
        writeFileSync(join(dir, "stack.json"), invalid);
        expect(close(dir).status).toBe(5);
        expect(readdirSync(dir).sort()).toEqual(["stack.json", "stack.md"]);
      }
    });

    it("ends only the desk on the worktree, before the run dir, then closes its space and restores focus", () => {
      const wt = join(home, "gone");
      const dir = review("github.com/acme/widgets/stack-7", JSON.stringify({ worktree: wt, space: "old" }));
      mkdirSync(join(home, ".config/worktrunk"), { recursive: true });
      writeFileSync(join(home, ".config/worktrunk/herdr-layout.sh"), "");
      const log = join(home, "actions");
      const script = `#!/bin/sh
        case "\${0##*/} $*" in
          'hc ls --json --label bercail.role=agent --label bercail.space=s7')
            echo '{"terminals":[{"state":"live","address":"t7"}]}' ;;
          'hc kill'*|'hc rm'*) [ -L '${dir}/context.lock' ] || echo unlocked >>'${log}'
            echo "$*" >>'${log}'; exit 1 ;;
          'herdr-app status') [ -e '${log}.closed' ] || echo '{"space":"mine"}' ;;
          'herdr-app ls') echo '{"spaces":[{"folder":"${wt}","id":"s7"}]}' ;;
          'herdr-app do '*) [ ! -d '${dir}' ] || echo early >>'${log}'
            echo "$*" >>'${log}'; : >'${log}.closed' ;;
          *) echo unexpected >>'${log}'; exit 1 ;;
        esac`;
      for (const name of ["hc", "herdr-app"]) writeFileSync(join(tools, name), script, { mode: 0o755 });
      expect(close(dir)).toEqual(ok(`→ removed run dir ${dir}\n→ closed Herdr space s7`));
      expect(existsSync(dir)).toBe(false);
      expect(readFileSync(log, "utf8")).toBe(
        "kill t7\nrm t7\ndo space.close --id s7 --confirmed true\ndo space.select --id mine\n",
      );
    });
  });

  describe("close-target", () => {
    const target = (args: { slug?: string; n?: string; stack?: string; cwd?: string; root?: string }) =>
      run(["close-target", args.root ?? root, args.slug ?? "", args.n ?? "", args.stack ?? ""], args.cwd ?? home);
    const slug = "github.com/acme/widgets";
    // PR N from a checkout whose origin is URL.
    const from = (url: string, n: string, stack = "") => {
      const cwd = join(home, "checkout");
      execFileSync(join(tools, "git"), ["init", "-q", cwd]);
      execFileSync(join(tools, "git"), ["-C", cwd, "config", "remote.origin.url", url]);
      return target({ n, stack, cwd });
    };

    it("a url's PR is the stack named after it, else the one that lists it, else nothing", () => {
      const seven = review(`${slug}/stack-7`, [7, 8]);
      const five = review(`${slug}/stack-5`, [5, 6, 7]);
      review(`${slug}/stack-3`, "{");
      review(`${slug}/stack-4`, '{"prs":[5,{"number":6}]}');
      review("github.com/acme/other/stack-9", [9]);
      review(`${slug}/gt-sync`, [9]);
      expect(target({ slug, n: "7" })).toEqual(ok(seven));
      expect(target({ slug, n: "6" })).toEqual(ok(five));
      expect(target({ slug, n: "9" })).toEqual(ok(""));
      expect(target({ slug: "github.com/acme/none", n: "7" })).toEqual(ok(""));
    });

    it("refuses a PR that two stacks list", () => {
      const hits = [review(`${slug}/stack-5`, [5, 6]), review(`${slug}/stack-1`, [1, 6])].sort();
      expect(target({ slug, n: "6" })).toEqual(
        failed(`PR #6 is in 2 review stacks (${hits.join(" ")}); pass --stack DIR`),
      );
    });

    it("N with a stack is looked for beside that stack, not in the caller's repo", () => {
      const ours = review(`${slug}/stack-7`, [7]);
      const other = review("github.com/acme/other/stack-7", [7]);
      const stack = review("github.com/acme/other/stack-2", [2]);
      expect(from("https://github.com/acme/widgets", "7", stack)).toEqual(ok(other));
      // Never the stack itself when N is in none.
      expect(target({ n: "1", stack })).toEqual(ok(""));
      // A url wins over the stack the Review desk's environment names.
      expect(target({ slug, n: "7", stack })).toEqual(ok(ours));
    });

    it("N alone is looked for in the reviews of the caller's repo, on its origin's host", () => {
      const ours = review(`${slug}/stack-7`, [7]);
      const ghe = review("GHE.example.com/acme/widgets/stack-7", [7]);
      review("github.com/acme/other/stack-7", [7]);
      expect(from("https://me@GitHub.com/acme/widgets.git", "7")).toEqual(ok(ours));
      expect(from("https://ghe.example.com/acme/widgets", "7")).toEqual(ok(ghe));
      const cursor = review("origin.cursor.com/acme/widgets/stack-7", [7]);
      expect(from("https://origin-staging.cursor.com/acme/widgets", "7")).toEqual(ok(cursor));
      // An ssh alias names no host, so both are this repo's.
      expect(from("git@work:acme/widgets.git", "7").stderr).toContain(`in 2 review stacks (${ghe} ${ours})`);
      const none = "no review of this checkout's repo; run close 7 in a checkout of the repo, or pass the PR url";
      expect(target({ n: "7" })).toEqual(failed(none));
      rmSync(join(root, "github.com"), { recursive: true });
      mkdirSync(join(root, "github.com/acme"), { recursive: true });
      writeFileSync(join(root, slug), "a file, not a repo's reviews");
      expect(from("git@github.com:acme/widgets.git", "7")).toEqual(failed(none));
    });

    it("a stack is its physical run dir, or nothing once it is gone", () => {
      const seven = review(`${slug}/stack-7`, [7]);
      symlinkSync(root, join(home, "link"));
      expect(target({ stack: join(home, "link", slug, "stack-7/") })).toEqual(ok(seven));
      expect(target({ stack: ".", cwd: seven, root: join(home, "link") })).toEqual(ok(seven));
      expect(target({ stack: join(root, slug, "stack-8") })).toEqual(ok(""));
      expect(target({ cwd: seven })).toEqual(ok(""));
    });

    it("a .. in a stack goes back along the path as written, not from where a link leads", () => {
      review(`${slug}/stack-7/pr-7`, []);
      const five = review(`${slug}/stack-5`, [5]);
      const link = join(five, "short");
      symlinkSync(join(root, slug, "stack-7/pr-7"), link);
      expect(target({ stack: `${link}/..` })).toEqual(ok(five));
      expect(run(["close-target", root, "", "", ".."], link, "", link)).toEqual(ok(five));
    });

    it("refuses any folder but a run dir under the reviews root", () => {
      const inner = review(`${slug}/stack-7/pr-7`, [7]);
      mkdirSync(join(root, slug, "stack-7b"));
      const [stray, near] = [join(home, "stray/a/b/c/stack-7"), `${root}-old/a/b/c/stack-7`];
      for (const dir of [stray, near]) mkdirSync(dir, { recursive: true });
      symlinkSync(stray, join(root, slug, "stack-9"));
      const deep = review(`${slug}/deep/stack-7`, [7]);
      const inside = [inner, join(root, slug), join(root, slug, "stack-7b"), root, deep];
      for (const dir of [...inside, stray, near]) {
        expect(target({ stack: dir })).toEqual(failed(`${dir} is not a review run dir under ${root}`));
      }
      expect(target({ slug, n: "9" })).toEqual(failed(`${stray} is not a review run dir under ${root}`));
      rmSync(root, { recursive: true });
      expect(target({ stack: stray })).toEqual(failed(`${stray} is not a review run dir under ${root}`));
    });
  });

  it("close-locks refuses a live lock or a reap at any depth of the run dir, but not close's own or a dead one", () => {
    const dir = review("github.com/acme/widgets/stack-7", [7]);
    mkdirSync(join(dir, "pr-7/sha/source"), { recursive: true });
    const lock = (path: string, pid: number | string) => symlinkSync(String(pid), join(dir, path));
    const check = () => run(["close-locks", dir], home);
    lock("context.lock", process.pid);
    lock("summary.lock", 2 ** 22 + 1);
    lock("pr-7/sha/source/yarn.lock", process.pid);
    writeFileSync(join(dir, "pr-7/sha/open.lock"), "");
    expect(check()).toEqual(silent(0));
    for (const path of ["desk-init.lock", "pr-7/context.lock", "pr-7/sha/pass.lock", "pr-7/sha/pass.lock.reap"]) {
      lock(path, path.endsWith("reap") ? "gone" : process.pid);
      expect(check()).toEqual(failed(`the review stack is in use (${path}); let it end, then close`));
      rmSync(join(dir, path));
    }
    expect(check()).toEqual(silent(0));
  });
});
