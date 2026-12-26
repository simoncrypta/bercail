// src/describe.ts against lib/describe.sh (tests/describe_parity_fixture.ts): a feature
// branch merging the trunk, step by step, and the trunk's name.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import type { Fixture } from "./parity_harness.ts";
import { sh } from "./parity_harness.ts";
import { checked, compare, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

// One history of a feature branch merging the trunk, step by step. Each case
// below replays the steps before its own, so none runs past the time limit.
const mergeUnderWay = `committed_policy 'high_stakes = ["lib/"]\\n'
  git checkout -qb feat
  printf 'doc\\n' >notes.md && git add notes.md && git commit -qm notes
  git checkout -q main
  mkdir -p lib && printf 'a\\nb\\n' >lib/a.sh
  printf 'high_stakes = ["lib/"]\\ndiff_budget = 500\\n' >.bercail/policy.toml
  git add lib && git add -f .bercail/policy.toml && git commit -qm 'trunk: lib'
  git checkout -q feat
  git merge -q --no-commit --no-ff main
  printf 'more\\n' >>notes.md && git add notes.md
  evidence; plain_body | description 'notes: add a line'; stamp`;
const mergeCommitted = "git commit -qm merge";
const trunkMoved = "git update-ref refs/heads/main \"$(git commit-tree 'main^{tree}' -p main -m later)\"";
// origin as last fetched, its HEAD naming the trunk, and a local trunk ahead of it.
const originBehind = (dir: string) =>
  [
    `git init -q --bare "${dir}/origin.git" && git remote add origin "${dir}/origin.git"`,
    "git push -q origin main && git fetch -q origin && git remote set-head origin main",
    "git checkout -q main && printf 'c\\n' >>lib/a.sh && git commit -qam 'local only'",
    "git checkout -q feat && git merge -q --no-commit --no-ff main",
  ].join("\n");

posixOnly("parity: a merge of the trunk under way and after its commit", async () => {
  f = fixture();
  sh(mergeUnderWay, f.repo);
  const main = sh("git rev-parse main", f.repo).trim();
  await compare(f.repo, [main, "HEAD"]);
  sh(mergeCommitted, f.repo);
  await compare(f.repo, [main, "HEAD^2", "HEAD~1"]);
});

posixOnly("parity: a merged trunk that moved on, then a local trunk ahead of origin's merged again", async () => {
  f = fixture();
  sh(`${mergeUnderWay}\n${mergeCommitted}`, f.repo);
  const main = sh("git rev-parse main", f.repo).trim();
  sh(trunkMoved, f.repo);
  await compare(f.repo, [main]);
  sh(originBehind(f.dir), f.repo);
  await compare(f.repo, [sh("git rev-parse main", f.repo).trim()]);
});

posixOnly("parity: a merge of two heads at once is no merge of the trunk", async () => {
  f = fixture();
  sh([mergeUnderWay, mergeCommitted, trunkMoved, originBehind(f.dir)].join("\n"), f.repo);
  sh(
    `git merge --abort && git checkout -qb other HEAD~1 && git commit -q --allow-empty -m other
    git checkout -q feat && git merge -q --no-commit --no-ff main other`,
    f.repo,
  );
  expect(readFileSync(join(f.repo, ".git/MERGE_HEAD"), "utf8").trim().split("\n"), "heads merged").toHaveLength(2);
  await compare(f.repo);
  expect((await checked(f.repo, 1)).warns).toEqual([]);
});

posixOnly("parity: trunk names from origin/HEAD, init.defaultBranch, master and main", async () => {
  f = fixture();
  sh(
    "git branch -m trunk && git checkout -qb feat && change && evidence && plain_body | description 'x: y' && stamp",
    f.repo,
  );
  await compare(f.repo);
  sh("git config init.defaultBranch trunk", f.repo);
  await compare(f.repo);
  expect((await checked(f.repo, 0)).warns).toEqual([]);
  sh(
    "git branch master trunk && git config --unset init.defaultBranch && git update-ref refs/heads/master \"$(git commit-tree 'trunk^{tree}' -p trunk -m m)\"",
    f.repo,
  );
  await compare(f.repo);
  expect((await checked(f.repo, 0)).warns).toEqual([
    "the base moved: master has 1 commit(s) this change is not on; run bercail catch-up <worktree> for a staged patch (otherwise rebase, restack or merge), then rerun /validate",
  ]);
});
