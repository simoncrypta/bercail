import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const names = ["café.txt", "tab\tname.txt", 'quote"name.txt', "slash\\name.txt", "[part].txt", "new name.txt"];
const probe = ["node", `${ROOT}/tests/review_source_probe.ts`];

function ok({ status, output }: { status: number | null; output: string }) {
  expect(status, output).toBe(0);
  return output;
}

function setup(ctx: TestContext) {
  const { dir, env, run, need, needCompiled } = isolate();
  need(ctx, "git");
  needCompiled(ctx);
  Object.assign(env, {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    GIT_ALLOW_PROTOCOL: "file",
  });
  const git = (cwd: string, ...args: string[]) => ok(run(["git", "-C", cwd, ...args]));
  const tip = (repo: string) => git(repo, "rev-parse", "HEAD").trimEnd();
  const main = `${dir}/repo`;
  git(dir, "init", "-qb", "main", main);
  writeFileSync(`${main}/old.txt`, "base\n");
  git(main, "add", ".");
  git(main, "commit", "-qm", "base");
  const base = tip(main);
  for (const name of names) writeFileSync(`${main}/${name}`, `context: ${name}\n`);
  git(main, "mv", "old.txt", "renamed.txt");
  git(main, "add", ".");
  mkdirSync(`${main}/libs/dep`, { recursive: true });
  git(main, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},libs/dep`);
  git(main, "commit", "-qm", "paths");
  const head = tip(main);

  function place(worktree: string, sha: string) {
    const stack = `${dir}/stack-5`;
    mkdirSync(stack, { recursive: true });
    return run([...probe, "place-worktree", stack, main, worktree, sha]);
  }
  function gather(repo: string, headRefOid: string, baseRefOid = base, trunk = "main") {
    const path = `${dir}/${headRefOid}`;
    mkdirSync(path);
    const pr = { number: 99, title: "paths", baseRefOid, headRefOid };
    writeFileSync(`${path}/order.json`, JSON.stringify({ via: "gh", trunk, numbers: [99] }) + "\n");
    writeFileSync(`${path}/pr-99.json`, JSON.stringify(pr) + "\n");
    return run([...probe, "gather-git", repo, path, "gh"]);
  }
  return { dir, main, base, head, git, tip, run, place, gather };
}

it("snapshots preserve special filenames and renames, and skip submodule pointers", (ctx) => {
  const { dir, main, head, gather } = setup(ctx);
  ok(gather(main, head));
  const source = `${dir}/${head}/snapshot-99/source`;
  for (const name of [...names, "renamed.txt"]) {
    expect(readFileSync(`${source}/${name}`), name).toEqual(readFileSync(`${main}/${name}`));
  }
  expect(existsSync(`${source}/libs/dep`)).toBe(false);
});

it("a legacy private bare review clone is not taken for the main checkout", (ctx) => {
  const { dir, main, base, git, run } = setup(ctx);
  const bare = `${dir}/legacy.git`;
  const legacy = `${dir}/legacy-review`;
  const url = "https://github.com/acme/repo";
  git(main, "remote", "add", "origin", url);
  git(dir, "clone", "-q", "--bare", main, bare);
  git(bare, "worktree", "add", "-q", "--detach", legacy, base);
  git(bare, "remote", "set-url", "origin", url);
  const find = (cwd: string) => ok(run([...probe, "find-source", "github.com", "acme", "repo"], { cwd }));
  expect(find(legacy)).toBe("\n");
  expect(find(main)).toBe(`${main}\n`);
});

it("an existing unmarked user sibling stays untouched", (ctx) => {
  const { main, base, head, git, tip, place } = setup(ctx);
  const sibling = `${main}.review-5`;
  git(main, "worktree", "add", "-qb", "user-work", sibling, base);
  appendFileSync(`${sibling}/old.txt`, "user edit\n");
  git(sibling, "add", ".");
  const before = git(sibling, "status", "--porcelain");
  const { status, output } = place(sibling, head);
  expect(status, output).toBe(1);
  expect(output).toContain("not this stack's review worktree");
  expect(git(sibling, "branch", "--show-current")).toBe("user-work\n");
  expect(tip(sibling)).toBe(base);
  expect(git(sibling, "status", "--porcelain")).toBe(before);
});

function dirtyReview(ctx: TestContext) {
  const { main, base, head, git, tip, place } = setup(ctx);
  const owned = `${main}.review-6`;
  ok(place(owned, base));
  ok(place(owned, head));
  appendFileSync(`${owned}/renamed.txt`, "user edit\n");
  return { owned, base, head, git, tip, place };
}

it("a dirty review worktree stays untouched", (ctx) => {
  const { owned, base, head, tip, place } = dirtyReview(ctx);
  const { status, output } = place(owned, base);
  expect(status, output).toBe(1);
  expect(output).toContain("it has local changes");
  expect(tip(owned)).toBe(head);
});

it("a user branch attached in the review worktree stays untouched", (ctx) => {
  const { owned, base, git, place } = dirtyReview(ctx);
  git(owned, "switch", "-qc", "user-review");
  const { status, output } = place(owned, base);
  expect(status, output).toBe(1);
  expect(output).toContain("it is on user-review");
  expect(git(owned, "branch", "--show-current")).toBe("user-review\n");
});

it("a missing base cannot turn a trunk name into a fetch destination", (ctx) => {
  const { dir, main, head, git, tip, run, gather } = setup(ctx);
  const clone = `${dir}/fetch`;
  git(dir, "clone", "-q", "--no-local", main, clone);
  git(main, "commit", "-q", "--allow-empty", "-m", "next");
  const { status, output } = gather(clone, head, tip(main), "main:refs/heads/unwanted");
  expect(run(["git", "-C", clone, "show-ref", "--verify", "--quiet", "refs/heads/unwanted"]).status).toBe(1);
  expect(status, output).toBe(1);
  expect(output).toContain("invalid review trunk");
});

it("repeated pull-head fetches add objects without changing refs, config or FETCH_HEAD", (ctx) => {
  const { dir, main, git, tip, gather } = setup(ctx);
  const clone = `${dir}/fetch`;
  git(dir, "clone", "-q", "--no-local", main, clone);
  const refs = git(clone, "for-each-ref");
  const config = readFileSync(`${clone}/.git/config`);
  writeFileSync(`${clone}/.git/FETCH_HEAD`, "existing fetch state\n");
  for (const version of ["one", "two"]) {
    appendFileSync(`${main}/renamed.txt`, `${version}\n`);
    git(main, "commit", "-qam", version);
    const sha = tip(main);
    git(main, "update-ref", "refs/pull/99/head", sha);
    ok(gather(clone, sha));
    git(clone, "cat-file", "-e", `${sha}^{commit}`);
  }
  expect(git(clone, "for-each-ref")).toBe(refs);
  expect(readFileSync(`${clone}/.git/config`)).toEqual(config);
  expect(readFileSync(`${clone}/.git/FETCH_HEAD`, "utf8")).toBe("existing fetch state\n");
});
