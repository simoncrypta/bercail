import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import type { Fixture } from "./parity_harness.ts";
import { compiledDescribe, sh } from "./parity_harness.ts";
import { checked, expectChange, fixture, posixOnly } from "./describe_parity_fixture.ts";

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
  for (const base of ["", main, "HEAD"]) {
    await expectChange(f.repo, { lines: 2, against: "main" }, base);
  }
  sh(mergeCommitted, f.repo);
  await expectChange(f.repo, { files: 0, lines: 0 });
  await expectChange(f.repo, { lines: 2, against: "main" }, main);
  await expectChange(f.repo, { lines: 2 }, "HEAD^2");
  await expectChange(
    f.repo,
    { files: 3, lines: 4, stakes: "high", high_stakes: [".bercail/policy.toml", "lib/a.sh"], review: "required" },
    "HEAD~1",
  );
});

const prepare = "evidence; plain_body | description 'file: add a line'";

posixOnly("stamp and check count only the feature after the merged origin/main advances", async () => {
  f = fixture();
  sh(
    String.raw`committed_policy 'high_stakes = ["file.txt"]\n'
      git checkout -qb upstream
      printf 'trunk\n' >notes.md && git add notes.md && git commit -qm notes
      git update-ref refs/remotes/origin/main HEAD
      git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
      git checkout -qb feat main
      change && git commit -qm feature
      git merge -q --no-ff -m merge origin/main
      git checkout -q upstream
      printf 'later\n' >>notes.md && git commit -qam later
      git update-ref refs/remotes/origin/main HEAD
      git checkout -q feat
      ${prepare}`,
    f.repo,
  );
  const merged = sh("git rev-parse HEAD^2", f.repo).trim();
  const stamp = await compiledDescribe("stamp", f.repo);
  expect(stamp).toMatchObject({ status: 0, stderr: "" });
  const { change } = await checked(f.repo, 0);
  expect(change).toMatchObject({
    files: 1,
    lines: 1,
    against: `${merged.slice(0, 12)} on origin/main`,
    stakes: "high",
    high_stakes: ["file.txt"],
    review: "required",
  });
  expect(stamp.stdout).toContain("the change: 1 line in 1 file, stakes high: file.txt");
  const description = readFileSync(join(f.repo, ".bercail/description.md"), "utf8");
  expect(description).toContain(`\nbase: ${merged}\n`);
  expect(description).toContain("\nstakes: high\nreview: required\n");
});

posixOnly("an old zero-line stamp cannot hide the change before or after a tree-preserving merge", async () => {
  f = fixture();
  sh(
    `committed_policy 'high_stakes = ["file.txt"]\\n'
    git update-ref refs/remotes/origin/main HEAD
    git checkout -qb feat && change && git commit -qm feature
    ${prepare}; stamp
    sed -i "s/^base: .*/base: $(git rev-parse HEAD)/" .bercail/description.md`,
    f.repo,
  );
  const feature = { lines: 1, stakes: "high", review: "required" };
  expect((await checked(f.repo, 0)).change).toMatchObject(feature);
  sh(
    `git update-ref refs/remotes/origin/main "$(git commit-tree 'main^{tree}' -p main -m later)"
    git merge -q --no-ff -m merge origin/main; stamp`,
    f.repo,
  );
  expect((await checked(f.repo, 0)).change).toMatchObject({ ...feature, against: "origin/main" });
});

const stampedNotes = `committed_policy 'integrate = "direct"\\nhigh_stakes = ["file.txt"]\\n'
  git checkout -qb feat; change; git commit -qm feature
  echo more >notes.md; git add notes.md; ${prepare}; stamp; git commit -qm notes`;

const followUp = (ref = "refs/remotes/origin/main", other = "") => `${stampedNotes}
  git update-ref ${ref} "$(git commit-tree 'main^{tree}' -p main -m later)"
  git merge -q --no-commit --no-ff ${ref} ${other}`;

posixOnly("merging trunk supersedes a stamp for just the last staged follow-up", async () => {
  f = fixture();
  sh(followUp(), f.repo);
  const whole = { files: 2, lines: 2, stakes: "high", review: "required" };
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  sh("git commit -qm merge", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  sh("git commit --allow-empty -qm metadata", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  sh("stamp", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  const commit = await compiledDescribe("commit", f.repo);
  expect(commit).toMatchObject({ status: 1, stdout: "" });
  expect(commit.stderr).toContain("pass --reviewed-by");
});

posixOnly("a completed multi-head merge cannot hide the incoming trunk behind a follow-up stamp", async () => {
  f = fixture();
  sh(
    `git update-ref refs/heads/other "$(git commit-tree 'main^{tree}' -p main -m other)"
    ${followUp("refs/remotes/origin/main", "other")}; git commit -qm merge; stamp`,
    f.repo,
  );
  expect((await checked(f.repo, 0)).change).toMatchObject({ lines: 2, review: "required" });
  expect((await compiledDescribe("commit", f.repo)).status).toBe(1);
});

posixOnly("a completed merge of local main still supersedes a follow-up stamp without origin", async () => {
  f = fixture();
  sh(followUp("refs/heads/main"), f.repo);
  const whole = { lines: 2, review: "required", against: "main" };
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  sh("git commit -qm merge; stamp", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
});

posixOnly("merging local main ahead of origin invalidates the slice but compares with origin", async () => {
  f = fixture();
  sh(
    `${stampedNotes}
    git update-ref refs/remotes/origin/main main
    ${trunkMoved}; git merge -q --no-ff --no-commit main`,
    f.repo,
  );
  const whole = { lines: 2, review: "required" };
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  expect((await compiledDescribe("commit", f.repo)).status).toBe(1);
  sh("git commit -qm sync", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(whole);
  sh(
    `git checkout -q main; echo local >local.txt; git add local.txt; git commit -qm local
    git checkout -q feat; git merge -q --no-ff -m sync main; evidence; stamp`,
    f.repo,
  );
  expect((await checked(f.repo, 0)).change).toMatchObject({ lines: 3, review: "required" });
  expect((await compiledDescribe("commit", f.repo)).status).toBe(1);
});

posixOnly("a direct origin/HEAD leaves the default branch name to the repo", async () => {
  f = fixture();
  sh(
    `${followUp()}; git update-ref --no-deref refs/remotes/origin/HEAD origin/main
    git commit -qm merge`,
    f.repo,
  );
  const stamp = await compiledDescribe("stamp", f.repo);
  expect(stamp).toMatchObject({ status: 0, stderr: "" });
  expect((await checked(f.repo, 0)).change).toMatchObject({ lines: 2, review: "required", against: "origin/main" });
});

posixOnly("a saved slice cannot break a tie between two trunk merge bases", async () => {
  f = fixture();
  sh(
    `${stampedNotes}
    for side in left right; do git branch "$side" "$(git commit-tree 'main^{tree}' -p main -m "$side")"; done
    git update-ref refs/remotes/origin/main "$(git commit-tree 'main^{tree}' -p left -p right -m both)"`,
    f.repo,
  );
  for (const order of ["left right", "right left"]) {
    sh(`git checkout -q --detach feat; git merge -q --no-ff -m both ${order}`, f.repo);
    for (const verb of ["stamp", "check", "commit"]) {
      const ran = await compiledDescribe(verb, f.repo);
      expect(ran).toMatchObject({ status: 1, stdout: "" });
      expect(ran.stderr).toContain("merge base with origin/main");
    }
  }
});

posixOnly("a pending side merge with an unchanged tree keeps the stamped review requirement", async () => {
  f = fixture();
  sh(
    `committed_policy 'integrate = "direct"\\nhigh_stakes = ["file.txt"]\\n'
    git update-ref refs/remotes/origin/main main
    git checkout -qb feat; change; ${prepare}; stamp; git commit -qm feature
    git branch other "$(git commit-tree 'main^{tree}' -p main -m other)"; ${trunkMoved}`,
    f.repo,
  );
  for (const side of ["other", "main"]) {
    sh(`git merge -q --no-commit --no-ff ${side}`, f.repo);
    expect((await checked(f.repo, 0)).change).toMatchObject({ lines: 1, review: "required" });
    sh("stamp", f.repo);
    expect((await compiledDescribe("commit", f.repo)).status).toBe(1);
    sh("git merge --abort", f.repo);
  }
});

for (const other of ["", "other"]) {
  posixOnly(
    `losing the trunk object during a pending ${other ? "multi-head " : ""}merge cannot make review optional`,
    async () => {
      f = fixture();
      sh(
        `git branch other "$(git commit-tree 'main^{tree}' -p main -m other)"
      ${followUp("refs/remotes/origin/main", other)}; stamp
      side=$(git rev-parse origin/main)
      mv ".git/objects/\${side:0:2}/\${side:2}" "$HOME/missing"`,
        f.repo,
      );
      for (const verb of ["stamp", "check", "commit"]) {
        const ran = await compiledDescribe(verb, f.repo);
        expect(ran.status).toBe(1);
        expect(ran.stderr).toContain("cannot read");
        expect(ran.stdout).toBe("");
      }
    },
  );
}

posixOnly("a staged slice on an unlanded parent keeps that parent after commit and restamp", async () => {
  f = fixture();
  sh(
    `committed_policy 'high_stakes = ["parent.txt"]\\n'
    git update-ref refs/remotes/origin/main HEAD
    git checkout -qb parent && echo parent >parent.txt && git add parent.txt && git commit -qm parent
    git checkout -qb child && change; ${prepare}; stamp`,
    f.repo,
  );
  const staged = { lines: 1, files: 1, stakes: "low" };
  expect((await checked(f.repo, 0)).change).toMatchObject(staged);
  sh("git commit -qm child; stamp", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(staged);
  sh("echo amended >>file.txt; git commit -qa --amend --no-edit; evidence; stamp", f.repo);
  const slice = { ...staged, lines: 2 };
  expect((await checked(f.repo, 0)).change).toMatchObject(slice);
  sh(
    `git checkout -qb side; git commit -q --allow-empty -m side
    git checkout -q child; git merge -q --no-ff -m merge side`,
    f.repo,
  );
  expect((await checked(f.repo, 0)).change).toMatchObject(slice);
  sh("stamp", f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject(slice);
  sh(
    `git update-ref refs/remotes/origin/main "$(git commit-tree 'main^{tree}' -p main -m later)"
    git checkout -q parent; git merge -q --no-ff -m sync origin/main
    git checkout -q child; git merge -q --no-ff -m sync parent; stamp`,
    f.repo,
  );
  expect((await checked(f.repo, 0)).change).toMatchObject(slice);
});

posixOnly("a changed tree after syncing a stack parent needs a new layer base", async () => {
  f = fixture();
  sh(
    `git checkout -qb parent; echo parent >parent.txt; git add parent.txt; git commit -qm parent
    git checkout -qb child; change; ${prepare}; stamp; git commit -qm child
    git checkout -q main; echo trunk >trunk.txt; git add trunk.txt; git commit -qm trunk
    git update-ref refs/remotes/origin/main main
    git checkout -q parent; git merge -q --no-ff -m sync origin/main
    git checkout -q child; git merge -q --no-ff -m sync parent; evidence`,
    f.repo,
  );
  const stamp = await compiledDescribe("stamp", f.repo);
  expect(stamp).toMatchObject({ status: 1, stdout: "" });
  expect(stamp.stderr).toContain("layer");
});

posixOnly("without a trunk ref a staged patch starts at HEAD and a committed one warns", async () => {
  f = fixture();
  sh(`git branch -m topic; change; ${prepare}; stamp`, f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject({ files: 1, lines: 1 });
  sh(`git commit -qm feature; ${prepare}`, f.repo);
  const stamped = await compiledDescribe("stamp", f.repo);
  expect(stamped.status).toBe(0);
  expect(stamped.stderr).toContain("no origin/main");
  const state = await checked(f.repo, 0);
  expect(state.warns).toEqual([expect.stringContaining("only staged changes")]);
  expect(state.change.lines).toBe(0);
});

posixOnly("only an absent branch can use an unborn HEAD as the base", async () => {
  f = fixture();
  sh(`git checkout -q --orphan first; ${prepare}; stamp`, f.repo);
  expect((await checked(f.repo, 0)).change).toMatchObject({ lines: 1, files: 1 });
  sh(
    `committed_policy 'integrate = "direct"\\n'
    git update-ref refs/remotes/origin/main HEAD
    git rm -q .bercail/policy.toml; git commit -qm deletion; ${prepare}
    echo broken >.git/refs/heads/first`,
    f.repo,
  );
  for (const verb of ["stamp", "check", "commit"]) {
    const ran = await compiledDescribe(verb, f.repo);
    expect(ran).toMatchObject({ status: 1, stdout: "" });
    expect(ran.stderr).toContain("cannot read HEAD");
  }
});

posixOnly("stamp and check refuse a stamped base they cannot read", async () => {
  f = fixture();
  sh(
    `git update-ref refs/remotes/origin/main HEAD
    git checkout -qb feat; change; ${prepare}; stamp; git commit -qm feature
    sed -i 's/^base: .*/base: ${"f".repeat(40)}/' .bercail/description.md`,
    f.repo,
  );
  for (const verb of ["stamp", "check"]) {
    const ran = await compiledDescribe(verb, f.repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("cannot read the stamped base");
    expect(ran.stdout).toBe("");
  }
});

posixOnly("stamp and check refuse unrelated histories instead of dropping a committed change", async () => {
  f = fixture();
  sh(
    `git update-ref refs/remotes/origin/main "$(git commit-tree 'HEAD^{tree}' -m unrelated)"
    git checkout -qb feat && change && git commit -qm feature; ${prepare}`,
    f.repo,
  );
  const file = join(f.repo, ".bercail/description.md");
  const before = readFileSync(file, "utf8");
  for (const verb of ["stamp", "check"]) {
    const ran = await compiledDescribe(verb, f.repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("merge base with origin/main");
    expect(ran.stdout).toBe("");
  }
  expect(readFileSync(file, "utf8")).toBe(before);
});

const localEdit = { stakes: "high", high_stakes: ["lib/a.sh"], review: "required" } as const;

posixOnly("parity: a merged trunk that moved on, then a local trunk ahead of origin's merged again", async () => {
  f = fixture();
  sh(`${mergeUnderWay}\n${mergeCommitted}`, f.repo);
  const main = sh("git rev-parse main", f.repo).trim();
  sh(trunkMoved, f.repo);
  await expectChange(f.repo, { files: 0, lines: 0 });
  await expectChange(f.repo, { lines: 2, against: `${main.slice(0, 12)} on main` }, main);
  sh(originBehind(f.dir), f.repo);
  await expectChange(f.repo, localEdit);
  await expectChange(f.repo, { lines: 2 }, sh("git rev-parse main", f.repo).trim());
  sh("git update-ref refs/remotes/origin/main main", f.repo);
  await expectChange(f.repo, { lines: 2, against: "origin/main" });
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
  await expectChange(f.repo, localEdit);
  expect((await checked(f.repo, 1)).warns).toEqual([]);
  // Even if the first head is now the fetched trunk, it isn't the only head.
  sh("git update-ref refs/remotes/origin/main main", f.repo);
  await expectChange(f.repo, localEdit);
});

posixOnly("parity: trunk names from origin/HEAD, init.defaultBranch, master and main", async () => {
  f = fixture();
  sh(
    "git branch -m trunk && git checkout -qb feat && change && evidence && plain_body | description 'x: y' && stamp",
    f.repo,
  );
  await expectChange(f.repo, {});
  sh("git config init.defaultBranch trunk", f.repo);
  expect((await checked(f.repo, 0)).warns).toEqual([]);
  sh(
    "git branch master trunk && git config --unset init.defaultBranch && git update-ref refs/heads/master \"$(git commit-tree 'trunk^{tree}' -p trunk -m m)\"",
    f.repo,
  );
  expect((await checked(f.repo, 0)).warns).toEqual([
    "the base moved: master has 1 commit(s) this change is not on; run bercail catch-up <worktree> for a staged patch (otherwise rebase, restack or merge), then rerun /validate",
  ]);
});
