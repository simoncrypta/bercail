import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

function desk(ctx: TestContext, beforeCut = "") {
  const { run, stub, needCompiled } = isolateCli(ctx);
  needCompiled(ctx);
  function sh(script: string) {
    const { status, output } = run(["bash", "-euc", script]);
    expect(status, output).toBe(0);
    return output;
  }
  sh(`git init -qb main trunk
    git -C trunk config user.name Test
    git -C trunk config user.email test@example.org
    printf 'first\\nmiddle\\nlast\\n' >trunk/file
    echo .bercail/ >trunk/.gitignore
    git -C trunk add file .gitignore
    git -C trunk commit -qm base
    ${beforeCut}
    git -C trunk worktree add -qb topic ../desk
    echo landed >trunk/other
    echo mine >desk/mine`);
  function stage(setup = "") {
    sh(`${setup}
      git -C trunk add -A
      git -C trunk commit -qm landed
      git -C desk add -A`);
  }
  const command = [join(ROOT, "bin/bercail"), "catch-up", "desk"];
  const catchUp = (...env: string[]) => run(["env", ...env, ...command]);
  function refused(reason: string, ...env: string[]) {
    const state = () => sh("cd desk; git rev-parse HEAD; git write-tree; git diff --binary; git status --porcelain");
    const before = state();
    // run merges both streams. Keep stdout separate so a refusal must be on stderr.
    const { status, output } = run(["env", ...env, "bash", "-c", 'exec "$@" >/dev/null', "run", ...command]);
    expect(status, output).toBe(1);
    expect(output).toContain(reason);
    expect(state()).toBe(before);
    return output;
  }
  // What `bercail describe stamp` records at /validate: the diff someone reviewed.
  const describe = () =>
    sh(`cd desk; mkdir -p .bercail
      printf '%s\\n' --- "base: $(git rev-parse HEAD)" "tree: $(git write-tree)" --- >.bercail/description.md`);
  return { sh, stub, stage, catchUp, refused, describe };
}

it("fast-forwards to the last fetched trunk, leaving only the desk's patch staged", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage();
  sh(`cd trunk; git update-ref refs/remotes/origin/main HEAD; git update-ref refs/heads/main HEAD^
    cd ../desk; mkdir .bercail
    printf '%s\\n' --- "base: $(git rev-parse HEAD)" "tree: $(git write-tree)" --- >.bercail/description.md`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(
    sh(
      "cd desk; git diff --quiet; git branch --show-current; git diff --cached --name-status; git show :other; git show :mine",
    ),
  ).toBe("topic\nA\tmine\nlanded\nmine\n");
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse origin/main"));
});

it("replays neighbouring test weights without staging trunk's row again", (ctx) => {
  const file = "tests/weights.tsv";
  const { sh, stage, catchUp } = desk(
    ctx,
    `mkdir trunk/tests
    printf 'tests/a.bats\\t1\\ntests/b.bats\\t2\\n' >trunk/${file}
    git -C trunk add tests; git -C trunk commit -qm weights`,
  );
  stage(`sed -i 's/1$/1.50/' trunk/${file}; sed -i 's/2$/3/' desk/${file}`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(sh(`cd desk; git diff --quiet; git show HEAD:${file}; git show :${file}`)).toBe(
    "tests/a.bats\t1.50\ntests/b.bats\t2\ntests/a.bats\t1.50\ntests/b.bats\t3\n",
  );
});

function replacementDesk(ctx: TestContext, beforeRemoval = "", checkout = "") {
  const fixture = desk(ctx);
  fixture.sh(`sed -i /middle/d desk/file; git -C desk add -A; git -C desk commit -qm cut
    git -C trunk merge -q --ff-only topic
    ${beforeRemoval}
    git -C trunk worktree remove ../desk
    git -C trunk worktree add -q ${checkout} ../desk topic`);
  return fixture;
}

it("carries a fresh patch on a reused branch despite a conflict with the previous worktree's base", (ctx) => {
  const { sh, stage, catchUp } = replacementDesk(ctx);
  stage("sed -i '1a fresh' desk/file; echo extra >desk/extra");
  const tip = sh("git -C trunk rev-parse HEAD");
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk rev-parse HEAD")).toBe(tip);
  expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
});

it("recognizes a reused branch after repeated no-op resets", (ctx) => {
  const { sh, stage, catchUp } = replacementDesk(ctx);
  stage("git -C desk reset -q; git -C desk reset -q; sed -i '1a fresh' desk/file");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk show :file")).toBe("first\nfresh\nlast\n");
});

it("keeps an unrelated binary addition beside a fresh edit on a reused branch", (ctx) => {
  const { sh, stage, catchUp } = replacementDesk(ctx);
  stage("sed -i '1a fresh' desk/file; printf 'new\\0' >desk/blob");
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk diff --cached --binary")).toBe(patch);
});

it("refuses a partial binary revert on a reused branch", (ctx) => {
  const { stage, refused } = replacementDesk(
    ctx,
    `printf 'enabled=1\\0owner=old' >desk/prefs; git -C desk add prefs; git -C desk commit -qm initial
    printf 'enabled=0\\0owner=old' >desk/prefs; git -C desk commit -qam disabled
    git -C trunk merge -q --ff-only topic`,
  );
  stage("printf 'enabled=1\\0owner=new' >desk/prefs");
  expect(refused("revert")).toContain("prefs: binary");
});

it("refuses to restore the parent of the commit a reused branch started this worktree on", (ctx) => {
  const { stage, refused } = replacementDesk(ctx);
  stage("git -C desk restore --source=HEAD^ file");
  refused("revert");
});

it("refuses a line cut in a move before the reused branch changed worktrees", (ctx) => {
  const { stage, refused } = replacementDesk(
    ctx,
    `echo stale >>trunk/file; git -C trunk commit -qam stale
    git -C trunk mv file setting; sed -i '$d' trunk/setting; git -C trunk commit -qam moved
    echo more >>trunk/setting; git -C trunk commit -qam grew
    git -C desk merge -q --ff-only main`,
  );
  stage("echo stale >>desk/setting");
  refused("revert");
});

for (const stamped of [false, true]) {
  it(`refuses a${stamped ? " described" : ""} deletion from an empty index on a reused branch`, (ctx) => {
    const { stage, describe, refused } = replacementDesk(ctx, "", "--no-checkout");
    stage(`git -C desk reset -q --soft HEAD
      git -C desk restore --source=HEAD --worktree .gitignore mine; echo fresh >desk/fresh`);
    if (stamped) describe();
    refused("revert");
  });
}

it("refuses to undo a trunk edit taken after checking out a reused branch", (ctx) => {
  const { sh, stage, describe, refused } = replacementDesk(ctx);
  sh(`echo newer >>trunk/file; git -C trunk commit -qam newer
    git -C desk merge -q --ff-only main`);
  stage("git -C desk restore --source=HEAD^ file");
  describe();
  refused("file: goes back to an earlier version");
});

it("counts a cut from the previous worktree on a reused branch as trunk's, not the desk's", (ctx) => {
  const { sh, stage, describe, refused } = replacementDesk(ctx, "git -C desk reset -q --hard HEAD^");
  sh("git -C desk merge -q --ff-only main");
  stage("sed -i '1a middle' desk/file; echo more >>desk/file");
  describe();
  refused("file: brings back a line trunk cut: middle");
});

function reusedDesk(ctx: TestContext) {
  const fixture = desk(ctx, "echo 'weight 1.1' >trunk/value; git -C trunk add value; git -C trunk commit -qm initial");
  fixture.sh(`echo landed >>desk/mine
    printf 'first\\nmiddle\\n' >desk/file
    echo 'weight 2.2' >desk/value
    git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  return fixture;
}

it("carries only fresh edits to files the reused desk added, shortened and updated", (ctx) => {
  const { sh, stage, catchUp } = reusedDesk(ctx);
  stage("echo fresh >>desk/mine; echo first >desk/file; echo 'weight 3.3' >desk/value");
  const tip = sh("git -C trunk rev-parse HEAD");
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(sh("git -C desk rev-parse HEAD")).toBe(tip);
  expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
});

it("refuses fresh edits that also remove a line the reused desk landed", (ctx) => {
  const { stage, refused } = reusedDesk(ctx);
  stage("printf 'mine\\nfresh\\n' >desk/mine");
  refused("revert");
});

it("refuses a value from two slices ago even alongside a fresh addition", (ctx) => {
  const { sh, stage, refused } = reusedDesk(ctx);
  sh(`echo more >>desk/mine; echo 'weight 3.3' >desk/value
    git -C desk commit -qam next; git -C trunk merge -q --ff-only topic`);
  stage("echo fresh >>desk/mine; echo 'weight 1.1' >desk/value");
  refused("revert");
});

it("refuses a value from a trunk commit the desk fast-forwarded past", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`echo old >trunk/file; git -C trunk commit -qam skipped
    echo newer >trunk/file; git -C trunk commit -qam newer
    git -C desk merge -q --ff-only main
    echo current >desk/file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo fresh >>desk/mine; echo old >desk/file");
  sh("git -C desk merge -q --ff-only HEAD");
  refused("revert");
});

for (const split of [false, true]) {
  it(`refuses a skipped value from before a rename${split ? " split across commits" : ""}`, (ctx) => {
    const { sh, stage, refused } = desk(
      ctx,
      "printf 'first\\nmiddle\\nweight 10\\nlast\\n' >trunk/file; git -C trunk commit -qam initial",
    );
    sh(`printf 'first\\nmiddle\\nweight 20\\nlast\\n' >trunk/file; git -C trunk commit -qam skipped
      printf 'first\\nmiddle\\nweight 25\\nlast\\n' >trunk/setting; git -C trunk add setting
      ${split ? "git -C trunk commit -qm copied" : ""}
      git -C trunk rm -q file; git -C trunk commit -qm rename
      git -C desk merge -q --ff-only main
      printf 'first\\nmiddle\\nweight 30\\nlast\\n' >desk/setting; git -C desk add -A; git -C desk commit -qm slice
      git -C trunk merge -q --ff-only topic`);
    stage("printf 'first\\nmiddle\\nweight 20\\nlast\\n' >desk/setting");
    refused("revert");
  });
}

it("refuses an append that restores the file from its old name", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`echo stale >>trunk/file; git -C trunk commit -qam skipped
    printf 'first\\nmiddle\\n' >trunk/setting; git -C trunk add setting; git -C trunk commit -qm copied
    git -C trunk rm -q file; git -C trunk commit -qm removed
    git -C desk merge -q --ff-only main
    echo last >>desk/setting; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo stale >>desk/setting");
  refused("revert");
});

for (const move of ["rename", "delete then add"]) {
  it(`refuses to restore a line after a ${move} even when the new file grew`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    sh(`echo stale >>trunk/file; git -C trunk commit -qam skipped
      git -C trunk rm -q file
      ${move === "rename" ? "" : "git -C trunk commit -qm removed"}
      printf 'first\\nmiddle\\nlast\\n' >trunk/setting; git -C trunk add setting; git -C trunk commit -qm moved
      printf 'more content %s\\n' {1..10} >>trunk/setting; git -C trunk commit -qam grew
      git -C desk merge -q --ff-only main
      echo recent >>desk/setting; git -C desk add -A; git -C desk commit -qm slice
      git -C trunk merge -q --ff-only topic`);
    stage("echo stale >>desk/setting");
    refused("revert");
  });
}

for (const [name, of] of [
  ["file", ""],
  ["$(printf 'caf\\351')", " whose name is not UTF-8"],
]) {
  it(`refuses to recreate a deleted file${of} even if its final line is a duplicate`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    sh(`echo last >>trunk/file; git -C trunk mv -k file "${name}"; git -C trunk commit -qam skipped
    git -C trunk rm -q "${name}"; git -C trunk commit -qm removed
    printf 'first\\nmiddle\\n' >trunk/setting; git -C trunk add setting; git -C trunk commit -qm moved
    git -C desk merge -q --ff-only main
    echo last >>desk/setting; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
    stage("echo last >>desk/setting");
    expect(refused("revert")).toContain(
      of ? '"caf\\351": cannot check the history' : "setting: recreates a deleted file",
    );
  });
}

for (const move of ["recreated", "copied"]) {
  it(`refuses a line trunk cut while moving a file it ${move}`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    sh(`echo stale >>trunk/file; git -C trunk commit -qam skipped
      ${move === "recreated" ? "git -C trunk mv file setting; sed -i '$d' trunk/setting; echo new >trunk/file" : "cp trunk/file trunk/setting; sed -i '$d' trunk/setting trunk/file"}
      git -C trunk add file setting; git -C trunk commit -qm moved
      git -C desk merge -q --ff-only main
      echo recent >>desk/setting; git -C desk add -A; git -C desk commit -qm slice
      git -C trunk merge -q --ff-only topic`);
    stage("echo stale >>desk/setting");
    refused("revert");
  });
}

it("carries a described first slice on a new path whose name is not UTF-8", (ctx) => {
  const { sh, stage, describe, catchUp } = desk(ctx);
  const name = "$(printf 'caf\\351.ini')";
  sh(`echo '[metrics]' >trunk/${name}; git -C trunk add ${name}; git -C trunk commit -qm added
    echo interval=60 >>trunk/${name}; git -C trunk commit -qam grew
    git -C desk merge -q --ff-only main`);
  stage(`rm -f desk/mine; echo enabled=true >>desk/${name}`);
  describe();
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk diff --cached --binary")).toBe(patch);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
});

const unrelatedSide = `git switch -qc side; echo unrelated >side; git add side; git commit -qm side
  git switch -q main`;

for (const stamped of [false, true]) {
  const slice = stamped ? "a described first slice" : "a first slice";
  for (const [move, remove, merge] of [
    ["rename", "git rm -q file"],
    ["rename before an unrelated merge", "git rm -q file", unrelatedSide],
    [
      "rename beside a retired copy",
      "git rm -q file",
      `${unrelatedSide}
      git switch -q side; echo trial >setting; git add setting; git commit -qm trial
      git rm -q setting; git commit -qm discarded; git switch -q main`,
    ],
    ["delete then add", "git rm -q file; git commit -qm removed"],
    ["copy", "sed -i '$d' file"],
  ] as const) {
    it(`refuses ${slice} that restores a line trunk cut in a ${move}`, (ctx) => {
      const { sh, stage, describe, refused } = desk(ctx);
      sh(`cd trunk; ${merge ?? ""}
        echo stale >>file; git commit -qam skipped
        ${remove}
        printf 'first\\nmiddle\\nlast\\n' >setting; git add setting; git commit -qam moved
        ${merge ? "echo extra >>setting; git commit -qam extra; git merge -qm merge --no-ff side" : ""}
        printf 'more content %s\\n' {1..10} >>setting; git commit -qam grew
        git -C ../desk merge -q --ff-only main`);
      stage("rm -f desk/mine; echo stale >>desk/setting");
      if (stamped) describe();
      const stderr = refused(
        stamped ? "setting: brings back a line trunk cut: stale" : "the index may revert trunk work",
      );
      if (!stamped) expect(stderr).toContain("setting: restores a line");
    });
  }

  it(`carries ${slice} when only an earlier file at the path or a later source matches`, (ctx) => {
    const { sh, stage, describe, catchUp } = desk(ctx);
    sh(`cd trunk
      printf '[alerts]\\nenabled=true\\n' >old.ini; git add old.ini; git commit -qm initial
      git rm -q old.ini; echo '[alerts]' >metrics.ini; echo '[logging]' >logging.ini
      git add metrics.ini logging.ini; git commit -qm moved
      git rm -q metrics.ini; git commit -qm retired
      ${unrelatedSide}
      printf '[logging]\\nenabled=true\\n' >later.ini; git add later.ini; git commit -qm later
      git rm -q later.ini; git commit -qm removed
      git merge -q --no-ff --no-commit side
      echo '[counters]' >metrics.ini; git add metrics.ini; git commit -qm unrelated
      echo interval=60 >>metrics.ini; echo level=info >>logging.ini; git commit -qam grew
      git -C ../desk merge -q --ff-only main`);
    stage("rm -f desk/mine; echo enabled=true >>desk/metrics.ini; echo enabled=true >>desk/logging.ini");
    if (stamped) describe();
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(output).toContain("added and removed lines: unchanged");
  });

  it(`does not mistake an unrelated merge for the creation of a file in ${slice}`, (ctx) => {
    const { sh, stage, describe, catchUp } = desk(ctx);
    sh(`cd trunk; ${unrelatedSide}
      echo '[metrics]' >metrics.ini; git add metrics.ini; git commit -qm metrics
      cp metrics.ini defaults.ini; echo enabled=true >>defaults.ini; git add defaults.ini; git commit -qm defaults
      sed -i '$d' defaults.ini; git commit -qam cut; git merge -qm merge --no-ff side
      echo interval=60 >>metrics.ini; git commit -qam grew
      git -C ../desk merge -q --ff-only main`);
    stage("rm -f desk/mine; echo enabled=true >>desk/metrics.ini");
    if (stamped) describe();
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(output).toContain("added and removed lines: unchanged");
  });

  it(`ignores a cut outside the history of the new file in ${slice}`, (ctx) => {
    const { sh, stage, describe, catchUp } = desk(ctx);
    sh(`cd trunk; git switch -qc side
      echo '[metrics]' >metrics.ini; git add metrics.ini; git commit -qm metrics
      git switch -q main; printf '[metrics]\\nenabled=true\\n' >logging.ini
      git add logging.ini; git commit -qm logging; git rm -q logging.ini; git commit -qm removed
      git merge -qm merge --no-ff side
      echo interval=60 >>metrics.ini; git commit -qam grew
      git -C ../desk merge -q --ff-only main`);
    stage("rm -f desk/mine; echo enabled=true >>desk/metrics.ini");
    if (stamped) describe();
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(output).toContain("added and removed lines: unchanged");
  });

  it(`carries ${slice} that appends lines trunk cut from unrelated files`, (ctx) => {
    const { sh, stage, describe, catchUp } = desk(ctx);
    sh(`cd trunk
      printf '[logging]\\nenabled=true\\n' >logging.ini
      printf 'export const id = 1;\\n\\nfunction old() {\\n  return null;\\n}\\n' >old.ts
      git add logging.ini old.ts; git commit -qm initial
      sed -i '2,$d' logging.ini old.ts; git commit -qam cut
      echo '[metrics]' >metrics.ini; echo 'export const min = 1;' >limits.ts
      git add metrics.ini limits.ts; git commit -qm added
      echo interval=60 >>metrics.ini; echo 'export const max = 10;' >>limits.ts; git commit -qam grew
      git -C ../desk merge -q --ff-only main`);
    // Only the described patch includes a new path, so it needs the description to pass.
    stage(`${stamped ? "" : "rm -f desk/mine"}
      echo enabled=true >>desk/metrics.ini
      printf '\\nexport function limit() {\\n  return null;\\n}\\n' >>desk/limits.ts`);
    if (stamped) describe();
    const patch = sh("git -C desk diff --cached --binary");
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
    expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  });
}

// A desk that took a trunk commit, landed a slice, then staged a fresh line in mine beside EDIT.
function freshSlice(ctx: TestContext, trunk: string, slice: string, edit: string) {
  const fixture = desk(
    ctx,
    `printf 'a\\0' >trunk/blob; printf 'n=1\\ncall();\\nw 1\\nend\\nw 5\\n' >trunk/rows
    printf '%s\\n' c e } { } >trunk/add; printf '%s\\n' e { a d b } { d d >trunk/cut
    git -C trunk add blob rows add cut; git -C trunk commit -qm more`,
  );
  fixture.sh(`(cd trunk; ${trunk || ":"}; git add -A -- ':!other'; git commit -qm newer --allow-empty)
    git -C desk merge -q --ff-only main
    (cd desk; ${slice}; git add -A; git commit -qm slice); git -C trunk merge -q --ff-only topic`);
  fixture.stage(`echo fresh >>desk/mine; (cd desk; ${edit})`);
  return fixture;
}

for (const [what, trunk, slice, edit, cause] of [
  [
    "changes a mode with its added line",
    "",
    "echo a >>file",
    "echo b >>file; chmod +x file",
    "file: changes the file mode",
  ],
  ["changes a binary file", "", "echo a >>file", "printf 'b\\0' >blob", "blob: binary"],
  ["adds to a file that was binary", "cp blob f; git add f; git commit -qm f; echo a >f", "echo b >>f", "echo c >>f"],
  ["changes part of a word again", "", "sed -i s/n=1/n=2/ rows", "sed -i s/n=2/n=3/ rows"],
  ["rewrites a row with no last word again", "", "sed -i s/call/run/ rows", "sed -i s/run/go/ rows"],
  ["adds to a file whose rows it rewrote", "", "sed -i s/call/run/ rows; echo a >>rows", "echo b >>rows"],
  ["changes a number in a row it rewrote", "", "sed -i 's/w 1/v 1/' rows", "sed -i 's/v 1/v 2/' rows"],
  ["changes a number in another row", "", "sed -i 's/w 1/w 2/' rows", "sed -i 's/w 5/w 6/' rows"],
  [
    "changes more than the number",
    "",
    "sed -i 's/w 1/w 2/' rows",
    "sed -i 's/w 2/v 3/' rows",
    "rows: changed more than the last word or number",
  ],
  ["makes two rows of one", "", "sed -i 's/w 1/w 2/' rows", "sed -i 's/w 2/w 3\\nw 4/' rows"],
  ["cuts a line from a file it added to", "", "echo a >>file", "sed -i /first/d file"],
  ["changes a number in a file trunk added", "echo 'w 1' >late", "echo 'w 2' >late", "echo 'w 3' >late"],
  // The person's diff.algorithm finds other lines than the default one does.
  [
    "adds back a line only a histogram diff sees cut",
    "git config diff.algorithm histogram; printf '%s\\n' a d } e a { b >add",
    "printf '%s\\n' a d } e a { b e >add",
    "printf '%s\\n' e a d } e a { b e >add",
  ],
  [
    "cuts a line only a histogram diff sees landed",
    "git config diff.algorithm histogram; printf '%s\\n' c c e d { e >cut",
    "printf '%s\\n' e { a d b } { d d >cut",
    "printf '%s\\n' e { a b } { d d >cut",
  ],
  [
    "follows a commit Git cannot read",
    "echo gone >>file; git commit -qam gone; sed -i s/gone/kept/ file",
    "echo a >>file",
    "echo b >>file; rm -f ../trunk/.git/objects/$(git rev-parse HEAD~2:file | sed 's,..,&/,')",
  ],
] as const) {
  it(`refuses a fresh slice that ${what}`, (ctx) => {
    const stderr = freshSlice(ctx, trunk, slice, edit).refused("revert");
    if (cause) expect(stderr).toContain(cause);
  });
}

for (const [what, trunk, slice, edit] of [
  ["adds to an executable", "echo a >run; chmod +x run", "echo b >>run", "echo c >>run"],
  ["adds a line trunk cut from another file", "sed -i /middle/d file", "echo a >>rows", "echo middle >>rows"],
] as const) {
  it(`carries a fresh slice that ${what}`, (ctx) => {
    const { status, output } = freshSlice(ctx, trunk, slice, edit).catchUp();
    expect(status, output).toBe(0);
    expect(output).toContain("added and removed lines: unchanged");
  });
}

it("refuses a line cut inside a trunk merge", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`echo stale >>trunk/file; git -C trunk commit -qam skipped
    git -C trunk switch -qc side
    printf 'first\\nmiddle\\nlast\\n' >trunk/setting; git -C trunk add setting; git -C trunk commit -qm side
    git -C trunk switch -q main; git -C trunk merge -q --no-ff --no-commit side
    sed -i /stale/d trunk/file; git -C trunk add file; git -C trunk commit -qm merged
    git -C desk merge -q --ff-only main
    echo recent >>desk/setting; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo stale >>desk/setting");
  refused("revert");
});

it("carries a line already in the new file even though trunk cut it elsewhere", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  sh(`sed -i /middle/d trunk/file; git -C trunk commit -qam cut
    git -C desk merge -q --ff-only main
    echo middle >desk/new; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo middle >>desk/new");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --name-only; git show :new")).toBe("new\nmiddle\nmiddle\n");
});

it("refuses an edit to a path the landed commit did not touch", (ctx) => {
  const { stage, refused } = reusedDesk(ctx);
  stage("echo fresh >>desk/mine; echo extra >>desk/.gitignore");
  expect(refused("revert")).toContain(".gitignore: HEAD did not touch this path");
});

it("carries a line the desk itself moved out of a file it deleted", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  sh(`echo first >desk/new; git -C desk rm -q file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo middle >>desk/new");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --name-only; git show :new")).toBe("new\nfirst\nmiddle\n");
});

it("refuses a mode revert staged beside a fresh append", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`chmod +x trunk/file; git -C trunk commit -qam exec
    git -C desk merge -q --ff-only main
    git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo fresh >>desk/mine; chmod -x desk/file");
  refused("revert");
});

it("refuses an insertion inside a file without continuous history", (ctx) => {
  const { stage, refused } = reusedDesk(ctx);
  stage("printf 'mine\\nfresh\\nlanded\\n' >desk/mine");
  expect(refused("revert")).toContain("mine: only an append");
});

function roundTrip(ctx: TestContext) {
  const fixture = desk(ctx, "echo 'weight 30' >trunk/file; git -C trunk commit -qam initial");
  fixture.sh(`echo 'weight 20' >trunk/file; git -C trunk commit -qam skipped
    echo 'weight 25' >trunk/file; git -C trunk commit -qam newer
    git -C desk merge -q --ff-only main
    echo 'weight 30' >desk/file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  return fixture;
}

it("refuses a skipped value even when the oldest checkout matches HEAD", (ctx) => {
  const { stage, refused } = roundTrip(ctx);
  stage("echo 'weight 20' >desk/file");
  refused("revert");
});

it("carries a new value when the oldest checkout matches HEAD", (ctx) => {
  const { sh, stage, catchUp } = roundTrip(ctx);
  stage("echo 'weight 40' >desk/file");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  expect(sh("cd desk; git diff --quiet; git diff --cached --name-only; git show :file")).toBe("file\nweight 40\n");
});

it("refuses to cut a line trunk restored between desk checkouts", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`printf 'first\\nlast\\n' >trunk/file; git -C trunk commit -qam skipped
    git -C trunk restore --source=HEAD^ file; git -C trunk commit -qam restored
    git -C desk merge -q --ff-only main
    printf 'first\\nmiddle\\n' >desk/file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo fresh >>desk/mine; echo first >desk/file");
  refused("revert");
});

it("refuses an extension of the desk's own rewrite that restores a permission trunk dropped", (ctx) => {
  const { sh, stage, refused } = desk(ctx, "echo 'grant write' >trunk/file; git -C trunk commit -qam initial");
  sh(`echo grant >trunk/file; git -C trunk commit -qam drop
    git -C desk merge -q --ff-only main
    echo 'grant read' >desk/file; git -C desk commit -qam slice
    git -C trunk merge -q --ff-only topic`);
  stage("rm -f desk/mine; echo 'grant read write' >desk/file");
  expect(refused("revert")).toContain("file: HEAD rewrote more than the last word or number");
});

it("refuses a reversal hidden by a fresh change on the same line", (ctx) => {
  const { sh, stage, refused } = desk(
    ctx,
    "echo 'policy enabled quota 10' >trunk/file; git -C trunk commit -qam rules",
  );
  sh(`echo 'policy strict quota 10' >desk/file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("echo fresh >>desk/mine; echo 'policy enabled quota 11' >desk/file");
  refused("revert");
});

it("refuses to cut one of two equal lines, the second from trunk, beside another cut", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`printf 'first\\nmiddle\\nmiddle\\nlast\\nend\\n' >trunk/file; git -C trunk commit -qam doubled
    git -C desk merge -q --ff-only main
    printf 'first\\nmiddle\\nmiddle\\nlast\\n' >desk/file; git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  stage("printf 'middle\\nlast\\n' >desk/file");
  refused("revert");
});

it("refuses to cut a line added before the latest slice shortened the file", (ctx) => {
  const { sh, stage, refused } = reusedDesk(ctx);
  sh(`echo mine >desk/mine; echo 'weight 3.3' >desk/value
    git -C desk commit -qam next; git -C trunk merge -q --ff-only topic`);
  stage("echo 'weight 4.4' >desk/value; : >desk/mine");
  refused("revert");
});

it("does not trust a partial commit that left a stale edit staged across a soft reset", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage("echo older >desk/other");
  sh(`git -C desk reset --soft main
    echo new >desk/file; git -C desk commit -qm partial --only file
    git -C trunk merge -q --ff-only topic; git -C trunk commit -qm later --allow-empty`);
  refused("revert");
});

it("does not infer a new slice from a return to a landed commit", (ctx) => {
  const { sh, stage, refused } = reusedDesk(ctx);
  stage("echo fresh >>desk/mine");
  sh(`git -C desk switch -qc another
    git -C desk switch -q topic`);
  expect(refused("revert")).toContain("mine: the reflogs do not establish the index history");
});

// A desk that took trunk's work, then landed a slice of its own.
function describedDesk(ctx: TestContext, trunk = "") {
  const fixture = desk(ctx);
  fixture.sh(`printf '%s\\n' one two three four >trunk/shared; echo old >>trunk/file
    git -C trunk add shared; git -C trunk commit -qam skipped
    printf '%s\\n' one two three four five >trunk/shared; sed -i /old/d trunk/file
    ${trunk}
    git -C trunk add -A -- ':!other'; git -C trunk commit -qm newer
    git -C desk merge -q --ff-only main
    printf '%s\\n' import type 'walk one' 'walk two' end >desk/mine
    git -C desk add -A; git -C desk commit -qm slice
    git -C trunk merge -q --ff-only topic`);
  return fixture;
}
const rewrite = "printf '%s\\n' import 'import more' 'export type' 'walk one' end >desk/mine";
// Trunk adds text at the end of file in one commit and cuts it in the next.
const cutLater = (text: string) =>
  `cp trunk/file kept; printf '${text}\\n' >>trunk/file; git -C trunk commit -qam longer; mv kept trunk/file`;
const replaceTwice = `printf 'call(\\n  );\\n' >>trunk/file; git -C trunk commit -qam call
  sed -i 's/^  );/  ).catch(log);/' trunk/file; git -C trunk commit -qam caught
  sed -i 's/catch(log)/catch(report)/' trunk/file`;

it("carries a described slice that rewrites inner lines the desk just landed", (ctx) => {
  const { sh, stage, catchUp, describe } = describedDesk(ctx);
  stage(`${rewrite}; echo extra >>desk/.gitignore; sed -i 's/last/final/' desk/file`);
  describe();
  const patch = sh("git -C desk diff --cached --binary");
  const replay = sh('cd desk; git merge-tree --write-tree --merge-base=HEAD main "$(git write-tree)"');
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(sh("git -C desk write-tree")).toBe(replay);
  expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
});

it("refuses a described old version of a file the desk has since committed", (ctx) => {
  const { sh, stage, refused, describe } = describedDesk(ctx);
  sh(`sed -i 's/five/seven/' desk/shared; git -C desk commit -qam next
    git -C trunk merge -q --ff-only topic`);
  stage(`${rewrite}; git -C desk show HEAD~2:shared >desk/shared`);
  describe();
  refused("shared: goes back to an earlier version");
});

it("carries a described slice that deletes a file the desk just landed", (ctx) => {
  const { sh, stage, catchUp, describe } = describedDesk(ctx);
  sh(`echo new >desk/scaffold; sed -i 's/walk one/walk zero/' desk/mine; git -C desk add -A; git -C desk commit -qm next
    git -C trunk merge -q --ff-only topic`);
  stage(`${rewrite}; rm desk/scaffold`);
  describe();
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk ls-files scaffold")).toBe("");
});

for (const [what, trunk, edit, reason] of [
  ["restores a line trunk cut", "", "sed -i 's/middle/old/' desk/file", "file: brings back a line trunk cut: old"],
  [
    "restores a line trunk cut while renaming the file",
    "git -C trunk mv file setting",
    "echo old >>desk/setting",
    "setting: brings back a line trunk cut: old",
  ],
  [
    "undoes trunk's rename",
    "git -C trunk mv file setting",
    "git -C desk mv setting file",
    "file: goes back to an earlier version",
  ],
  ["undoes a mode change", "chmod +x trunk/file", "chmod -x desk/file; echo new >>desk/file", "file: changes a mode"],
  [
    "puts back the punctuation trunk replaced, even twice",
    replaceTwice,
    "sed -i 's/^  ).catch(report);/  );/; s/call(/call(more,/' desk/file",
    "file: brings back a line trunk cut:   );",
  ],
  [
    "restores a line trunk cut with no ASCII letter",
    cutLater("これ"),
    "echo これ >>desk/file; echo new >>desk/file",
    "file: brings back a line trunk cut: これ",
  ],
  [
    "restores the desk's own earlier version",
    "",
    "git -C desk show HEAD^:mine2 >desk/mine2",
    "mine2: goes back to an earlier version",
  ],
] as const) {
  it(`refuses a described slice that ${what}`, (ctx) => {
    const { sh, stage, refused, describe } = describedDesk(ctx, trunk);
    sh(`echo first >desk/mine2; git -C desk add -A; git -C desk commit -qm second
      echo second >desk/mine2; sed -i 's/walk one/walk zero/' desk/mine; git -C desk commit -qam third
      git -C trunk merge -q --ff-only topic`);
    stage(`${rewrite}; ${edit}`);
    describe();
    refused(reason);
  });
}

it("names the file as Git quotes it, and 120 bytes of the reason", (ctx) => {
  const line = `${"x".repeat(89)}é tail`;
  const { stage, refused, describe } = describedDesk(ctx, `${cutLater(line)}; echo kept >'trunk/a é'`);
  stage(`${rewrite}; echo '${line}' >>'desk/a é'`);
  describe();
  // The last byte is the first of é's two.
  refused(`catch-up: "a \\303\\251": brings back a line trunk cut: ${"x".repeat(89)}\ufffd\n`);
});

it("refuses a described slice when Git cannot read trunk's history", (ctx) => {
  const { sh, stage, refused, describe } = describedDesk(ctx);
  stage(rewrite);
  describe();
  sh("rm -f trunk/.git/objects/$(git -C trunk rev-parse HEAD~3:shared | sed 's,..,&/,')");
  refused("the index may revert trunk work");
});

it("refuses any patch when the compiled bercail cannot run", (ctx) => {
  const { stub, stage, refused } = desk(ctx);
  stage();
  stub("node", "echo cannot start >&2; exit 1");
  refused("cannot start");
});

it("refuses a fresh slice that cuts a landed line when GIT_DIFF_OPTS adds context", (ctx) => {
  const { sh, stage, refused } = desk(ctx, "seq 40 >trunk/rows; git -C trunk add rows; git -C trunk commit -qm rows");
  sh(`git -C trunk commit -qm newer --allow-empty
    cd desk; git merge -q --ff-only main
    sed -i '9a x' rows; sed -i '/^35$/d' rows
    git add -A; git commit -qm slice
    git -C ../trunk merge -q --ff-only topic`);
  stage("sed -i '/^5$/d; /^9$/d; /^x$/d' desk/rows");
  refused("may revert", "GIT_DIFF_OPTS=-u3");
});

it("stops at a Ctrl-C during the check for a fresh slice, even with a description", (ctx) => {
  const { sh, stub, stage, catchUp, describe } = describedDesk(ctx);
  stage(rewrite);
  describe();
  const state = () => sh("cd desk; git rev-parse HEAD; git write-tree; git status --porcelain");
  const before = state();
  const git = sh("command -v git").trim();
  stub("git", `case "$*" in *--diff-filter=D*) kill -INT $$ ;; esac; exec ${git} "$@"`);
  const { status, output } = catchUp();
  expect(status, output).toBe(130);
  expect(output).toBe("");
  expect(state()).toBe(before);
});

it("refuses a described slice that restores a line cut inside a trunk merge", (ctx) => {
  const { sh, stage, refused, describe } = describedDesk(ctx);
  sh(`git -C trunk switch -qc side; echo side >trunk/side; git -C trunk add side; git -C trunk commit -qm side
    git -C trunk switch -q main; git -C trunk merge -q --no-ff --no-commit side
    sed -i /middle/d trunk/file; git -C trunk add file; git -C trunk commit -qm merged
    git -C desk merge -q --ff-only main
    echo more >>desk/mine; git -C desk commit -qam next; git -C trunk merge -q --ff-only topic`);
  stage(`${rewrite}; printf 'first\\nmiddle\\nlast\\nnew\\n' >desk/file`);
  describe();
  refused("file: brings back a line trunk cut: middle");
});

for (const [what, commit] of [
  ["without a message", "git -C desk commit -qa --allow-empty-message -m ''"],
  ["it amended", "git -C desk commit -qam cut; git -C desk commit -q --amend -m again"],
] as const) {
  it(`does not take a commit ${what} for the desk's own`, (ctx) => {
    const { sh, stage, refused, describe } = describedDesk(ctx);
    sh(`sed -i /two/d desk/shared; ${commit}
      sed -i 's/walk one/walk zero/' desk/mine; git -C desk commit -qam next; git -C trunk merge -q --ff-only topic`);
    stage(`${rewrite}; printf 'two\\nsix\\n' >>desk/shared`);
    describe();
    refused("shared: brings back a line trunk cut: two");
  });
}

it("carries a described slice that restores a line the desk cut in a commit of several files", (ctx) => {
  const fixture = describedDesk(ctx);
  fixture.sh(`sed -i 's/walk one/walk zero/' desk/mine; sed -i /two/d desk/shared; git -C desk commit -qam next
    git -C trunk merge -q --ff-only topic`);
  fixture.stage(`${rewrite}; printf 'two\\nsix\\n' >>desk/shared`);
  carriesDescribed(fixture);
});

// Landing commits the slice; when trunk moves first, the desk takes the commit back.
const missedLand = `git -C desk commit -qm land; git -C desk reset -q --soft HEAD^
  git -C trunk commit -qm later --allow-empty`;

it("carries a slice put back after its land commit missed the trunk, even twice", (ctx) => {
  const { sh, stage, catchUp, describe } = describedDesk(ctx);
  stage(rewrite);
  sh(`${missedLand}; echo fixed >>desk/mine; git -C desk add mine; ${missedLand}`);
  describe();
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
});

// The desk's rewrite, carried to trunk once already.
function caughtUpDesk(ctx: TestContext) {
  const fixture = describedDesk(ctx);
  fixture.stage(`echo six >>trunk/shared; ${rewrite}`);
  fixture.describe();
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(0);
  return fixture;
}

for (const [when, setup] of [
  ["again when trunk moves after a catch-up", "git -C trunk commit -qm later --allow-empty"],
  ["when its land commit on top of a catch-up missed the trunk", missedLand],
] as const) {
  it(`carries a described slice ${when}`, (ctx) => {
    const { sh, catchUp, describe } = caughtUpDesk(ctx);
    sh(setup);
    describe();
    const patch = sh("git -C desk diff --cached --binary");
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
    expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  });
}

// A line trunk added is the desk's to edit once the desk's index has held it.
function carriesDescribed({ sh, catchUp, describe }: ReturnType<typeof desk>) {
  describe();
  const patch = sh("git -C desk diff --cached --binary");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --binary")).toBe(patch);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
}

const later = "git -C trunk commit -qm later --allow-empty";
// Trunk moves, and the desk brings its patch over by hand.
const handReplay = `echo eight >>trunk/other; git -C trunk add other; git -C trunk commit -qm moved
  git -C desk diff --cached --binary >patch; git -C desk apply -R --index ../patch
  git -C desk merge -q --ff-only main; git -C desk apply --index ../patch`;

for (const [what, edit] of [
  ["changes", "s/six/seven/"],
  ["cuts", "/six/d; 1i zero"],
] as const) {
  it(`carries a described slice that ${what} a line the last catch-up brought in`, (ctx) => {
    const fixture = caughtUpDesk(ctx);
    fixture.sh(`sed -i '${edit}' desk/shared; git -C desk add shared; ${later}`);
    carriesDescribed(fixture);
  });
}

it("carries a described slice that changes a trunk line from before the desk's last commit", (ctx) => {
  const fixture = caughtUpDesk(ctx);
  fixture.sh("git -C desk commit -qm next; git -C trunk merge -q --ff-only topic; echo eight >trunk/later");
  fixture.stage("echo fresh >>desk/mine; sed -i 's/six/seven/' desk/shared");
  carriesDescribed(fixture);
});

it("carries a described edit of a held trunk line after unstaging between a fast-forward and a commit", (ctx) => {
  const fixture = freshSlice(ctx, "echo held >>file", "git add mine; git reset -q", "sed -i s/held/edited/ file");
  carriesDescribed(fixture);
});

it("carries a described edit of a held trunk line after a stash at HEAD", (ctx) => {
  const fixture = describedDesk(ctx);
  fixture.sh("echo draft >>desk/mine; git -C desk stash -q");
  fixture.stage("sed -i s/five/seven/ desk/shared");
  carriesDescribed(fixture);
});

it("refuses a described reversal of a held trunk line after a no-op reset", (ctx) => {
  const { sh, stage, describe, refused } = describedDesk(ctx);
  sh("git -C desk reset -q");
  stage("git -C desk show HEAD~2:shared >desk/shared");
  describe();
  refused("shared: goes back to an earlier version");
});

it("carries a described edit of a line from before a switch that a catch-up followed", (ctx) => {
  const fixture = describedDesk(ctx);
  fixture.sh("git -C desk switch -qc aside; git -C desk switch -q topic");
  fixture.stage("echo new >desk/new");
  carriesDescribed(fixture);
  fixture.sh(`sed -i 's/five/seven/' desk/shared; git -C desk add shared; ${later}`);
  carriesDescribed(fixture);
});

for (const [when, setup] of [
  ["", ""],
  [" once its land commit missed the trunk", `${missedLand}; `],
] as const) {
  it(`carries a described slice after a replay by hand${when}`, (ctx) => {
    const fixture = describedDesk(ctx);
    fixture.stage(rewrite);
    fixture.sh(`${setup}${handReplay}; ${later}`);
    carriesDescribed(fixture);
  });
}

it("pins recovery to trunk after the desk takes back a rebased commit", (ctx) => {
  const { sh, stage, describe, refused } = desk(ctx);
  stage("sed -i '1a inserted' trunk/file; sed -i s/middle/edited/ desk/file");
  sh(`cd desk; git commit -qm temporary
    git rebase main || test "$(git diff --name-only --diff-filter=U)" = file
    printf 'first\\ninserted\\nedited\\nlast\\n' >file
    git add file; GIT_EDITOR=true git rebase --continue
    git reset --soft HEAD^`);
  describe();
  sh(later);
  const tip = sh("git -C trunk rev-parse HEAD").trim();
  const stderr = refused("file: the reflogs do not establish the index history");
  expect(stderr).toContain(`git worktree add -b NEW_BRANCH NEW_DIR ${tip}`);
  expect(stderr).not.toContain("retry catch-up");
});

it("offers recovery by validating the staged subset after a hand fast-forward", (ctx) => {
  const fixture = desk(ctx);
  const { sh, stage, describe, refused } = fixture;
  sh(`sed -i 's/middle/new trunk/' trunk/file; git -C trunk commit -qam changed
    git -C desk merge -q --ff-only main`);
  stage("sed -i 's/new trunk/edited/' desk/file; echo theirs >trunk/mine");
  describe();
  refused("conflict or failed replay");
  sh("cd desk; mv .bercail/description.md ../saved; git restore --staged --worktree mine");
  const stderr = refused("the index may revert trunk work");
  expect(stderr).toContain("/validate");
  expect(stderr).toContain("retry catch-up");
  carriesDescribed(fixture);
});

it("carries a described first slice that changes a line from a fast-forward", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  fixture.sh(`${handReplay}; echo nine >desk/other; git -C desk add other; ${later}`);
  carriesDescribed(fixture);
});

for (const [what, trunk, edit] of [
  ["edits a file whose mode trunk changed", "chmod +x trunk/file", "echo new >>desk/file"],
  ["adds a line trunk cut from another file", cutLater("shared line"), "echo 'shared line' >>desk/.gitignore"],
  ["deletes a file trunk added", "echo row >trunk/sidecar; : >trunk/empty", "rm desk/sidecar desk/empty"],
  [
    "closes a call with punctuation trunk replaced in another hunk",
    replaceTwice,
    "sed -i 's/call(/call(more,/' desk/file; printf 'new(\\n  );\\n' >>desk/file",
  ],
  ["closes a call with the same punctuation trunk cut", cutLater("old(\\n  );"), "printf 'new(\\n  );\\n' >>desk/file"],
] as const) {
  it(`carries a described slice that ${what}`, (ctx) => {
    const fixture = describedDesk(ctx, trunk);
    fixture.stage(`${rewrite}; ${edit}`);
    carriesDescribed(fixture);
  });
}

// The soft reset leaves shared stale, and a commit of another path keeps it so.
function partlyStaleDesk(ctx: TestContext, trunk = "") {
  const fixture = desk(ctx);
  fixture.sh(`printf '%s\\n' one two '  );' >trunk/shared; git -C trunk add shared; git -C trunk commit -qm shared
    git -C desk merge -q --ff-only main
    printf '%s\\n' one two five >trunk/shared; ${trunk}
    git -C trunk add -A -- ':!other'; git -C trunk commit -qm newer
    git -C desk reset -q --soft main
    echo new >desk/file; git -C desk commit -qm partial --only file; git -C trunk merge -q --ff-only topic`);
  return fixture;
}

it("refuses a described edit of a file a partial commit left stale", (ctx) => {
  const { stage, refused, describe } = partlyStaleDesk(ctx);
  stage("printf 'one\\ntwo\\nseven\\n' >desk/shared");
  describe();
  refused("shared: drops a line trunk added: five");
});

it("refuses a stale edit after a no-op reset leaves the worktree behind HEAD", (ctx) => {
  const { stage, refused, describe } = partlyStaleDesk(ctx);
  stage("git -C desk reset -q; echo seven >>desk/shared");
  describe();
  refused("shared: drops a line trunk added: five");
});

it("gives one reason for a described file that became a link", (ctx) => {
  const { stage, catchUp, describe } = partlyStaleDesk(ctx);
  stage("ln -sfn '  );' desk/shared");
  describe();
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output.match(/^catch-up: .*/gm)).toEqual(["catch-up: shared: goes back to an earlier version"]);
});

it("refuses a described punctuation line trunk cut in a commit the index missed", (ctx) => {
  const { stage, refused, describe } = partlyStaleDesk(ctx);
  stage("printf 'one\\ntwo\\nfive\\n  );\\n' >desk/shared");
  describe();
  refused("shared: brings back a line trunk cut:   );");
});

it("refuses a described slice that deletes a file trunk added, when its index never held it", (ctx) => {
  const { sh, stage, refused, describe } = partlyStaleDesk(ctx, ": >trunk/empty");
  sh("git -C desk restore --staged --worktree shared");
  stage();
  describe();
  expect(sh("git -C desk diff --cached --name-status")).toBe("D\tempty\nA\tmine\n");
  refused("empty: goes back to an earlier version");
});

for (const [what, setup, line] of [
  [
    "from before a soft reset in a file the desk committed since",
    "echo end >>desk/shared; git -C desk commit -qam whole",
    "five",
  ],
  ["that a fast-forward brought in after a soft reset", "", "six"],
] as const) {
  it(`carries a described edit of a trunk line ${what}`, (ctx) => {
    const fixture = partlyStaleDesk(ctx);
    fixture.sh(`git -C desk restore --staged --worktree shared
      ${setup || ":"}; git -C trunk merge -q --ff-only topic
      sed -i '1i six' trunk/shared; git -C trunk commit -qam six; git -C desk merge -q --ff-only main`);
    fixture.stage(`echo more >trunk/later; sed -i 's/${line}/seven/' desk/shared`);
    carriesDescribed(fixture);
  });
}

const softForward = "git -C desk reset -q --soft main; git -C desk restore --staged --worktree other";
for (const [what, setup] of [
  ["a soft reset forward and a new branch", `${softForward}; git -C desk switch -qc renewed`],
  ["a soft reset from its land commit to a newer trunk", `git -C desk commit -qm land; ${softForward}`],
] as const) {
  it(`refuses a described slice when a fast-forward follows ${what}`, (ctx) => {
    const { sh, stage, refused, describe } = describedDesk(ctx);
    stage(`${rewrite}; echo six >>trunk/shared; echo seven >>desk/shared`);
    sh(`${setup}
      echo new >trunk/later; git -C trunk add later; git -C trunk commit -qm later
      git -C desk merge -q --ff-only main; ${later}`);
    describe();
    refused("the index may revert trunk work");
  });
}

it("refuses a described slice after a switch away from a caught-up desk", (ctx) => {
  const { sh, refused, describe } = caughtUpDesk(ctx);
  sh("git -C desk switch -qc aside; git -C desk switch -q topic; git -C trunk commit -qm later --allow-empty");
  describe();
  refused("the index may revert trunk work");
});

for (const [what, setup] of [
  [
    "resets to its land commit and off it again",
    `${missedLand}; git -C desk reset -q --hard HEAD@{1}; git -C desk reset -q --soft HEAD^`,
  ],
  [
    "taking back a cherry-pick, even one titled like a commit",
    `git -C desk commit -qm 'redo commit: land'; git -C desk reset -q --hard HEAD^
      git -C desk cherry-pick HEAD@{1}; git -C desk reset -q --soft HEAD^
      git -C trunk commit -qm later --allow-empty`,
  ],
  ["a soft reset forward, committed and taken back", `git -C desk reset -q --soft main; ${missedLand}`],
  [
    "a soft reset past two commits",
    `git -C desk commit -qm one; echo more >>desk/mine; git -C desk commit -qam two
      git -C desk reset -q --soft HEAD~2; git -C trunk commit -qm later --allow-empty`,
  ],
  [
    "a merge commit of its own",
    `git -C desk commit -qm land; git -C desk merge -q --no-edit main; git -C trunk merge -q --ff-only topic
      sed -i 's/walk one/walk zero/' desk/mine; git -C desk add mine; ${later}`,
  ],
  [
    "taking back a fast-forward",
    `git -C desk merge -q --ff-only main~1; git -C desk merge -q --ff-only main
      git -C desk reset -q --keep HEAD^; git -C desk add -A; ${later}`,
  ],
  ["a fast-forward that is not its own merge", `git -C desk pull -q --ff-only ../trunk main; ${later}`],
  ["edits staged since the land commit was taken back", `${missedLand}; echo more >>desk/mine; git -C desk add mine`],
  [
    "a switch since the land commit was taken back",
    `${missedLand}; git -C desk switch -qc aside; git -C desk switch -q topic`,
  ],
] as const) {
  it(`refuses a described slice after ${what}`, (ctx) => {
    const { sh, stage, refused, describe } = describedDesk(ctx);
    stage(rewrite);
    sh(setup);
    describe();
    refused("the index may revert trunk work");
  });
}

it("uses the named worktree even when CDPATH finds another desk first", (ctx) => {
  const { sh, stage } = desk(ctx);
  stage(`git -C trunk worktree add -qb nearby ../far/desk
    echo separate >far/desk/mine; git -C far/desk add mine`);
  const before = sh("cd far/desk; git rev-parse HEAD; git write-tree");
  sh('CDPATH="$PWD/far" "$ROOT/bin/bercail" catch-up desk');
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  expect(sh("cd far/desk; git rev-parse HEAD; git write-tree")).toBe(before);
});

it("three-way merges a file even when the trunk changed the patch's context", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`printf 'trunk\\nmiddle\\nlast\\n' >trunk/file
    printf 'first\\nmiddle\\ndesk\\n' >desk/file`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(sh("cd desk; git diff --quiet; git show :file")).toBe("trunk\nmiddle\ndesk\n");
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
});

it("reports changed lines when part of the patch has already landed", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage("echo landed >desk/other");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh("git -C desk diff --cached --name-only")).toBe("mine\n");
});

it("reports an absorbed gitlink even when the user's diff hides submodules", (ctx) => {
  const { sh, catchUp } = desk(
    ctx,
    `git -C trunk update-index --add --cacheinfo "160000,$(git -C trunk rev-parse HEAD),sub"
    git -C trunk commit -qm link`,
  );
  sh(`oid=$(git -C trunk rev-parse HEAD)
    git -C trunk update-index --cacheinfo "160000,$oid,sub"; git -C trunk commit -qm moved
    git -C desk update-index --cacheinfo "160000,$oid,sub"; git -C desk add mine
    git -C desk config diff.ignoreSubmodules all`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh("git -C desk diff --cached --ignore-submodules=none --name-only")).toBe("mine\n");
});

const rootAttributes = (rules: string) => `printf '%s\\n' '${rules}build-id export-subst' >trunk/.gitattributes`;
function attributesDesk(ctx: TestContext, rules = "") {
  return desk(ctx, `${rootAttributes(rules)}; git -C trunk add .gitattributes; git -C trunk commit -qm attributes`);
}

const generated = `# Written by the statechart check
tests/statechart/heavy-queue/chart/** linguist-generated=true
tests/statechart/heavy-queue/proof/** linguist-generated=true
`;

it("carries a patch when trunk adds only generated paths and a comment to .gitattributes", (ctx) => {
  const fixture = attributesDesk(ctx);
  fixture.stage(rootAttributes(generated));
  carriesDescribed(fixture);
});

it("accepts a new root .gitattributes that only marks the staged path generated", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage("echo 'mine linguist-generated=true' >trunk/.gitattributes");
  carriesDescribed(fixture);
});

it("refuses a .gitattributes edit when the desk also changed the rules", (ctx) => {
  const { stage, refused } = attributesDesk(ctx);
  stage(`${rootAttributes(generated)}
    echo 'mine -diff' >>desk/.gitattributes`);
  refused(".gitattributes changed; inspect the rules");
});

it("still checks for filters beside a harmless .gitattributes edit", (ctx) => {
  const filter = "other filter=driver\n";
  const { stage, refused } = attributesDesk(ctx, filter);
  stage(rootAttributes(generated + filter));
  refused("other uses filter");
});

const macro = "[attr]linguist-generated -diff\n* linguist-generated\n";
for (const [what, before, after] of [
  ["a filter", "", "other filter=driver\n"],
  ["an encoding", "", "other working-tree-encoding=UTF-8\n"],
  ["line endings", "", "other text eol=lf\n"],
  ["crlf", "", "other -crlf\n"],
  ["a diff driver", "", "other diff=driver\n"],
  ["a merge driver", "", "other merge=union\n"],
  ["export-ignore", "", "other export-ignore\n"],
  ["a removed override", "* filter=driver\nother -filter\n", "* filter=driver\n"],
  ["a mixed rule", "", "other linguist-generated=true -text\n"],
  ["a macro definition", "", "[attr]generated linguist-generated=true\n"],
  ["a macro use", "[attr]linguist-generated -diff\n", "[attr]linguist-generated -diff\nother linguist-generated\n"],
  ["a masked macro", macro, `${macro}other linguist-generated=true\n`],
  ["an unknown attribute", "", "other custom=true\n"],
] as const) {
  it(`refuses ${what} in trunk's .gitattributes`, (ctx) => {
    const { stage, refused } = attributesDesk(ctx, before);
    stage(rootAttributes(after));
    refused(".gitattributes changed; inspect the rules");
  });
}

it("refuses a nested .gitattributes even beside a harmless root change", (ctx) => {
  const { stage, refused } = attributesDesk(ctx);
  stage(`${rootAttributes(generated)}
    mkdir trunk/dir; echo 'chart/** linguist-generated=true' >trunk/dir/.gitattributes`);
  refused("dir/.gitattributes changed; inspect the rules");
});

it("refuses a .gitattributes change that masks a global macro on a staged path", (ctx) => {
  const { sh, stage, refused } = attributesDesk(ctx);
  stage(rootAttributes("mine linguist-generated=true\n"));
  sh(`printf '[attr]linguist-generated -diff\\n* linguist-generated\\n' >global
    git -C desk config core.attributesFile "$PWD/global"`);
  expect(sh("git -C desk check-attr diff -- mine")).toBe("mine: diff: unset\n");
  expect(sh("git -C desk check-attr --source=main diff -- mine")).toBe("mine: diff: unspecified\n");
  refused(".gitattributes changed; inspect the rules");
});

for (const source of ["tracked", "ignored"]) {
  it(`refuses a required checkout filter from ${source} attributes before writing earlier paths`, (ctx) => {
    const { sh, stage, refused } = desk(
      ctx,
      source === "tracked"
        ? `echo 'z filter=required-test' >trunk/.gitattributes
         git -C trunk add .gitattributes; git -C trunk commit -qm attributes`
        : `echo .gitattributes >>trunk/.gitignore; git -C trunk commit -qam ignore`,
    );
    if (source === "ignored") sh("echo 'z filter=required-test' >desk/.gitattributes");
    stage("echo changed >trunk/file; echo new >trunk/z");
    sh("git -C desk config filter.required-test.smudge false; git -C desk config filter.required-test.required true");
    refused("filter");
    expect(sh("head desk/file")).toBe("first\nmiddle\nlast\n");
  });
}

it("stops before removing an attribute override that masks a local filter", (ctx) => {
  const { sh, stage, refused } = desk(
    ctx,
    `echo /.gitattributes >>trunk/.gitignore
    mkdir trunk/dir; echo 'z -filter' >trunk/dir/.gitattributes
    git -C trunk add -A; git -C trunk commit -qm override`,
  );
  stage(`echo 'dir/z filter=required-test' >desk/.gitattributes
    echo changed >trunk/file; echo new >trunk/dir/z; git -C trunk rm -q dir/.gitattributes`);
  sh(`git -C desk config filter.required-test.smudge 'touch ran; exit 1'
    git -C desk config filter.required-test.required true`);
  refused(".gitattributes");
  expect(sh("test ! -e desk/ran; head -q desk/file desk/dir/.gitattributes")).toBe("first\nmiddle\nlast\nz -filter\n");
});

it("refuses to leave a checked-out submodule on its old commit", (ctx) => {
  const { sh, stage, refused } = desk(
    ctx,
    `git clone -q trunk dep
    git -C trunk submodule add -q ../dep sub; git -C trunk commit -qm sub`,
  );
  sh("git -C desk submodule update -q --init");
  const before = sh("git -C desk/sub rev-parse HEAD");
  stage(`echo next >trunk/sub/file
    git -C trunk/sub -c user.name=Test -c user.email=test@example.org commit -qam next`);
  refused("submodule");
  expect(sh("git -C desk/sub rev-parse HEAD")).toBe(before);
});

it("stops on conflict before moving HEAD, the index or files", (ctx) => {
  const { stage, refused } = desk(ctx);
  stage("echo theirs >trunk/file; echo ours >desk/file");
  refused("conflict");
});

it("refuses a soft reset that staged the inverse of trunk, even after trunk moves again", (ctx) => {
  const { stage, sh, refused } = desk(ctx);
  stage();
  sh("git -C desk reset --soft main; git -C trunk commit -qm later --allow-empty");
  expect(sh("git -C desk diff --cached --name-status")).toContain("D\tother");
  refused("revert");
});

for (const renew of [false, true]) {
  it(`refuses a reversal after a no-op merge overwrote ORIG_HEAD${renew ? " and a branch switch" : ""}`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    stage();
    sh(`git -C desk reset --soft main
      git -C desk merge -q --ff-only main
      ${renew ? "git -C desk switch -qc renewed-topic" : ""}
      git -C trunk commit -qm later --allow-empty`);
    expect(sh("git -C desk rev-parse ORIG_HEAD")).toBe(sh("git -C desk rev-parse HEAD"));
    expect(sh("git -C desk diff --cached --name-status")).toContain("D\tother");
    refused("revert");
  });
}

it("refuses a reversal from an older checkout between two visits to the same tip", (ctx) => {
  const { sh, refused } = desk(ctx, "echo landed >trunk/other; git -C trunk add other; git -C trunk commit -qm landed");
  sh(`git -C desk switch -qc older HEAD^; git -C desk add mine
    git -C desk reset --soft main; git -C desk merge -q --ff-only main
    git -C desk switch -qc renewed; git -C trunk commit -qm later --allow-empty`);
  expect(sh("git -C desk diff --cached --name-status")).toContain("D\tother");
  refused("revert");
});

it("stops when the desk branch's starting point has expired", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh("git -C desk reflog expire --expire=all refs/heads/topic");
  refused("reflog");
});

for (const [whose, reflog, reason] of [
  ["HEAD's", "$(git -C desk rev-parse --absolute-git-dir)/logs/HEAD", "the index may revert trunk work"],
  ["the branch's", "trunk/.git/logs/refs/heads/topic", "cannot verify the desk base"],
] as const) {
  it(`refuses a described slice when the start of ${whose} reflog has expired`, (ctx) => {
    const { sh, stage, refused, describe } = desk(ctx);
    stage();
    sh(`${handReplay}; echo nine >desk/other; git -C desk add other; ${later}
      log="${reflog}"; tail -n1 "$log" >kept; mv kept "$log"`);
    describe();
    refused(reason);
  });
}

it("refuses a described slice when the reflogs lost a reset the desk committed over", (ctx) => {
  const { sh, refused, describe } = desk(ctx);
  sh(`git -C desk add -A; git -C desk commit -qm one
    echo new >trunk/n; git -C trunk add n; git -C trunk commit -qm newer
    git -C desk reset -q --soft main; echo x >>desk/mine; git -C desk commit -qm two --only mine
    git -C desk reflog delete 'topic@{1}'; git -C desk reflog delete 'HEAD@{1}'
    git -C trunk merge -q --ff-only topic; git -C trunk commit -qm later --allow-empty`);
  describe();
  refused("the index may revert trunk work");
});

it("does not take merge attributes from the staged patch when it replays older checkouts", (ctx) => {
  const { sh, refused } = desk(ctx);
  sh(`sed -i /middle/d trunk/file; git -C trunk commit -qam cut; git -C desk merge -q --ff-only main; ${later}
    printf 'first\\nmiddle two\\nlast\\n' >desk/file; echo 'file merge=union' >desk/.gitattributes
    git -C desk add -A`);
  refused("the index may revert trunk work");
});

it("stops at an earlier checkout that shares no history with HEAD", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  sh(`git -C desk switch -q --detach "$(git -C desk commit-tree -m alone 'HEAD^{tree}')"
    git -C desk switch -q topic`);
  stage();
  refused("cannot verify an earlier checkout");
});

it("refuses an old tree staged over a fast-forward, even without a reset in the reflog", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh(`git -C desk merge -q --ff-only main
    git -C desk rm -q other
    git -C trunk commit -qm later --allow-empty`);
  expect(refused("revert")).toContain("other: replay from an earlier checkout differs from the index");
});

it("points to the clean replay that restored a file even when another checkout conflicts", (ctx) => {
  // Fix the commit ids so Git's first checkout sorts before the conflicting one.
  const dates = "export GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z";
  const { sh, stage, refused } = desk(ctx, `${dates}; git -C trunk commit -q --amend --reset-author --no-edit`);
  const base = sh("git -C desk rev-parse HEAD").slice(0, 12);
  sh(`${dates}; echo changed >trunk/file; git -C trunk add other; git -C trunk commit -qam add
    git -C desk merge -q --ff-only main
    git -C trunk restore --source=HEAD^ file; git -C trunk commit -qam restore
    git -C desk merge -q --ff-only main`);
  stage("echo staged >desk/file; git -C desk rm -q other; echo later >trunk/later");
  const stderr = refused("the index may revert trunk work");
  expect(stderr).toContain("other: replay from an earlier checkout differs from the index");
  expect(stderr).toContain(`inspect the patch against ${base}`);
});

it("refuses extra staged work since the desk's description", (ctx) => {
  const { stage, sh, refused } = desk(ctx);
  stage();
  sh(`cd desk; mkdir .bercail
    printf '%s\\n' --- "base: $(git rev-parse HEAD)" "tree: $(git write-tree)" --- >.bercail/description.md
    echo extra >extra; git add extra`);
  refused("description");
});

for (const [what, setup, reason] of [
  ["a folder inside a desk", "mv desk whole; mkdir whole/sub; ln -s whole/sub desk", "name the root of a desk"],
  ["a detached HEAD", "git -C desk switch -q --detach", "switch to a desk branch"],
  ["the trunk's own branch", "mv desk aside; ln -s trunk desk", "use a desk branch, not main"],
  ["a repo with no trunk", "git -C trunk branch -qm main elsewhere", "fetch main first"],
  ["a desk on trunk's tip", "git -C desk merge -q --ff-only main", "already on main's tip"],
  ["a merge under way", 'touch "$(git -C desk rev-parse --absolute-git-dir)/MERGE_HEAD"', "(MERGE_HEAD)"],
  ["an untracked file", "touch desk/new", "unstaged or untracked work"],
  ["a desk with nothing staged", "git -C desk reset -q --hard", "stage the desk change first"],
  ["a merge driver", "git -C desk config merge.x.driver true", "cannot verify a plain Git merge"],
  ["a patch that landed", "echo mine >trunk/mine; git -C trunk add mine; git -C trunk commit -qm same", "already has"],
] as const) {
  it(`refuses ${what}`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    stage();
    sh(setup);
    refused(reason);
  });
}

it("refuses a description of the same index on another base", (ctx) => {
  const { sh, stage, refused, describe } = desk(ctx);
  stage();
  describe();
  sh('sed -i "s/^base: .*/base: $(git -C trunk rev-parse HEAD)/" desk/.bercail/description.md');
  refused("the description does not match");
});

it("does not take merge attributes from the staged patch when it replays it on trunk", (ctx) => {
  const { stage, refused } = desk(ctx);
  stage("echo 'file merge=union' >desk/.gitattributes; echo theirs >trunk/file; echo ours >desk/file");
  refused("conflict");
});

it("checks out what trunk committed, not an object that replaces it", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage();
  sh("cd trunk; git replace HEAD:other HEAD:file");
  expect(catchUp()).toMatchObject({ status: 0 });
  expect(sh("cat desk/other")).toBe("landed\n");
});

it("replays a patch in a repo with reftable refs, whose reflogs are no files", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx, "git -C trunk refs migrate --ref-format=reftable");
  stage();
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("git -C desk diff --cached --name-only; cat desk/other")).toBe("mine\nlanded\n");
});

for (const args of ["", "''", "--force", "desk desk"]) {
  it(`names its usage for the arguments '${args}'`, (ctx) => {
    const { sh, stage } = desk(ctx);
    stage();
    const before = sh("git -C desk rev-parse HEAD");
    expect(sh(`"${join(ROOT, "bin/bercail")}" catch-up ${args} 2>&1 || echo $?`)).toMatch(/catch-up --help\n2\n$/);
    expect(sh("git -C desk rev-parse HEAD")).toBe(before);
  });
}

it("refuses unstaged edits and a branch with its own commits", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh("echo edit >>desk/mine");
  refused("unstaged");
  sh("cd desk; git commit -qm local; git add mine");
  refused("fast-forward");
});

it("does not move the index if Git cannot advance the branch", (ctx) => {
  const fixture = desk(ctx);
  const { sh, stage, refused } = fixture;
  stage();
  sh("touch trunk/.git/refs/heads/topic.lock");
  meddle(fixture, "read-tree", "touch ../checked-out");
  refused("could not fast-forward the branch");
  sh("test ! -e checked-out");
  expect(sh("cd desk; git diff --quiet; git show :mine; test ! -e other")).toBe("mine\n");
});

// Git runs ACTION before its command that matches PATTERN, as somebody else at work would.
const meddle = ({ sh, stub }: ReturnType<typeof desk>, pattern: string, action: string) => {
  const git = sh("command -v git").trim();
  stub("git", `case "$*" in *"${pattern}"*) PATH=\${PATH#*:}; ${action} ;; esac; exec ${git} "$@"`);
};

for (const [what, change] of [
  ["cannot be read", "chmod 000"],
  ["cannot be written", "chmod 400"],
  ["is missing", "rm"],
] as const) {
  it(`refuses before the checkout when HEAD's reflog ${what}`, (ctx) => {
    const { sh, stage, refused } = desk(ctx);
    stage();
    sh(`${change} "$(git -C desk rev-parse --absolute-git-dir)/logs/HEAD"`);
    refused("cannot verify the desk base");
  });
}

for (const [who, action, kept] of [
  ["stages a file", "echo more >more; git add more", "git show :more"],
  ["switches branch", "git switch -qc elsewhere", "echo more"],
  ["moves trunk", "git -C ../trunk commit -qm newer --allow-empty", "echo more"],
] as const) {
  it(`does not check out when somebody ${who} after the guards`, (ctx) => {
    const fixture = desk(ctx);
    fixture.stage();
    meddle(fixture, "check-attr --cached", action);
    const { status, output } = fixture.catchUp();
    expect(status, output).toBe(1);
    expect(output).toContain("the branch, index or trunk changed");
    expect(fixture.sh(`cd desk; ${kept}; git show :mine; test ! -e other`)).toBe("more\nmine\n");
  });
}

it("keeps the branch and a file staged during the checkout", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  const head = fixture.sh("git -C desk rev-parse HEAD");
  meddle(fixture, "read-tree", "echo more >more; git add more");
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("index changed during checkout");
  expect(fixture.sh("cd desk; git show :more; git show :mine; git show :other")).toBe("more\nmine\nlanded\n");
  expect(fixture.sh("git -C desk rev-parse HEAD")).toBe(head);
});

it("leaves an edit saved during the checkout, and the index, as they are", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage("echo theirs >>trunk/file");
  meddle(fixture, "read-tree", "echo edit >>file");
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("checkout failed");
  expect(fixture.sh("cd desk; tail -n1 file; git diff --cached --name-only; test ! -e other")).toBe("edit\nmine\n");
});

it("keeps an edit with the same size and timestamp as the tracked file when trunk also adds a file", (ctx) => {
  const fixture = desk(ctx);
  const { sh, stage, catchUp } = fixture;
  stage("git -C desk config core.trustctime false; touch -t 202001010000 desk/file; echo landed >trunk/file");
  const state = () => sh("cd desk; git rev-parse HEAD; git write-tree");
  const before = state();
  // Force Git's racy-clean case: the index and the cached file have the same mtime.
  meddle(
    fixture,
    "read-tree",
    `if [ ! -f ../mtime ]; then
      touch -r file ../mtime; printf 'saved\\nmiddle\\nlast\\n' >file; touch -r ../mtime file
      touch -r file "$(git rev-parse --git-path index)"
    fi`,
  );
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(sh("cat desk/file")).toBe("saved\nmiddle\nlast\n");
  expect(state()).toBe(before);
});

it("does not move the branch over a commit made during the checkout", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  meddle(fixture, "update-ref", "git commit -qm meanwhile");
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("check git status; original staged tree");
  expect(fixture.sh("cd desk; git log -1 --format=%s; git show HEAD:mine")).toBe("meanwhile\nmine\n");
});

it("keeps the index in sync with a commit that holds the branch lock until catch-up exits", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  meddle(
    fixture,
    "update-ref",
    'git commit-tree -p HEAD -m meanwhile "$(git write-tree)" >../trunk/.git/refs/heads/topic.lock',
  );
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(1);
  fixture.sh("mv trunk/.git/refs/heads/topic.lock trunk/.git/refs/heads/topic");
  expect(fixture.sh("cd desk; git show HEAD:mine; git diff --cached --name-status")).toBe("mine\n");
});

for (const [writer, run] of [
  ["a second catch-up", 'PATH="${0%/*}:$PATH" "$ROOT/bin/bercail" catch-up .'],
  ["a commit", "git commit -qm meanwhile"],
] as const) {
  it(`keeps ${writer} out during checkout and leaves only the desk patch staged`, (ctx) => {
    const fixture = desk(ctx);
    fixture.stage();
    meddle(fixture, "read-tree", `if [ ! -e ../second ]; then ${run} >../second 2>&1; echo $? >../status; fi`);
    const { status, output } = fixture.catchUp();
    expect(fixture.sh("cat status"), fixture.sh("cat second")).not.toBe("0\n");
    expect(status, output).toBe(0);
    expect(fixture.sh("git -C desk rev-parse HEAD")).toBe(fixture.sh("git -C trunk rev-parse HEAD"));
    expect(fixture.sh("git -C desk diff --cached --name-status")).toBe("A\tmine\n");
  });
}

for (const [what, action] of [
  ["the index loses a trunk file", "git update-index --force-remove other"],
  ["another commit moves HEAD", "git commit -qm meanwhile"],
] as const) {
  it(`does not report success when ${what} just after the fast-forward`, (ctx) => {
    const fixture = desk(ctx);
    const { sh, stage, catchUp } = fixture;
    stage();
    const original = sh("cd desk; echo $(git rev-parse HEAD) $(git write-tree)").trim();
    meddle(fixture, "update-ref", `git "$@" && ${action}; exit $?`);
    const { status, output } = catchUp();
    expect(status, output).toBe(1);
    expect(output.match(/git diff --binary .*$/m)?.[0]).toContain(original);
    expect(sh("git -C desk show :mine")).toBe("mine\n");
  });
}

it("moves the branch HEAD is on when somebody switches during the checkout", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  meddle(fixture, "update-ref", "git switch -qc elsewhere");
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("catch-up: elsewhere on main");
  expect(fixture.sh("git -C desk rev-parse HEAD")).toBe(fixture.sh("git -C trunk rev-parse HEAD"));
  expect(fixture.sh("git -C desk diff --cached --name-only")).toBe("mine\n");
});

it("lets the checkout finish when told to stop, and carries on from there the next time", (ctx) => {
  const fixture = desk(ctx);
  fixture.stage();
  const head = fixture.sh("git -C desk rev-parse HEAD");
  meddle(fixture, "read-tree", "kill -TERM $(cat ../pid); sleep 0.3");
  // The pid its caller started, as a timeout or the desk's harness would stop.
  const stopped = `"${join(ROOT, "bin/bercail")}" catch-up desk >log 2>&1 & echo $! >pid; wait $! || echo $?`;
  expect(fixture.sh(stopped)).toBe("130\n");
  expect(fixture.sh("cd desk; git diff --quiet; git rev-parse HEAD; git show :mine; cat other")).toBe(
    `${head}mine\nlanded\n`,
  );
  fixture.sh('rm "$(command -v git)"');
  expect(fixture.catchUp()).toMatchObject({ status: 0 });
  expect(fixture.sh("cd desk; git diff --cached --name-only")).toBe("mine\n");
});

// Trunk takes one of the desk's additions, so the replay changes the patch.
const overlap = "cp trunk/other desk/other";

it("keeps the patch on the new tip when the retrace fails", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`git -C trunk remote add origin git@github.com:simoncrypta/bercail.git
    mkdir -p trunk/tests/readers desk/tests
    ${overlap}
    echo 'exit 3' >trunk/tests/trace.sh; touch trunk/tests/readers/other.bats.reads desk/tests/new.bats`);
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("retracing failed after the fast-forward");
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  expect(sh("git -C desk diff --cached --name-only")).toBe("mine\ntests/new.bats\n");
});

it("gives an applicable patch despite diff settings when a commit interrupts retracing", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/tests/readers desk/tests
    ${overlap}
    printf '%s\\n' 'git commit -qm meanwhile' 'exit 1' >trunk/tests/trace.sh
    touch trunk/tests/readers/other.bats.reads desk/tests/new.bats`);
  sh(`git -C desk config diff.external false
    git -C desk config diff.noprefix true
    git -C desk config color.ui always
    git -C desk worktree add -q --detach ../base HEAD`);
  const original = sh("git -C desk write-tree");
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(sh("git -C desk log -1 --format=%s")).toBe("meanwhile\n");
  const diff = output.match(/git diff --binary [a-zA-Z0-9 =-]+$/m)?.[0];
  expect(diff, output).toBeDefined();
  expect(sh(`cd base; ${diff} >../patch; git apply --index ../patch; git write-tree`)).toBe(original);
});

it("does not run another repo's tests/trace.sh", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`git -C trunk remote add origin https://github.com/somebody/else.git
    mkdir -p trunk/tests/readers desk/tests
    ${overlap}
    echo 'touch ran' >trunk/tests/trace.sh; touch trunk/tests/readers/other.bats.reads desk/tests/new.bats`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh("cd desk; test ! -e ran; git diff --cached --name-only")).toBe("mine\ntests/new.bats\n");
});

it("refuses a new file whose name is not UTF-8, as it cannot look for one in the way", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage(`touch trunk/$'n\\xff'; echo 'n*' >>desk/.gitignore; echo private >desk/$'n\\xff'`);
  refused("not UTF-8");
  expect(sh("head desk/n*")).toBe("private\n");
});

// Like trace.sh, write in place unless catch-up asks for a private tree.
const recorder = (body: string) => `set -e
desk=$PWD
if [[ -n $BERCAIL_CATCH_UP_TREE ]]; then
  export GIT_DIR="$(git rev-parse --absolute-git-dir)" GIT_INDEX_FILE="$TMPDIR/index"
  cp "$GIT_DIR/index" "$GIT_INDEX_FILE"
  mkdir -p "$TMPDIR/copy/tests"
  cp -R tests/readers "$TMPDIR/copy/tests/"
  cd "$TMPDIR/copy"
  export GIT_WORK_TREE=$PWD
fi
${body}
if [[ -n $BERCAIL_CATCH_UP_TREE ]]; then
  git add -- tests/readers
  git write-tree >"$BERCAIL_CATCH_UP_TREE"
fi`;

it("retraces a test when trunk already took one of its edits", (ctx) => {
  const { sh, stage, catchUp } = desk(
    ctx,
    `mkdir trunk/tests; cp trunk/file trunk/tests/new.test.ts
    git -C trunk add tests; git -C trunk commit -qm test`,
  );
  stage(`git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/tests/readers
    sed -i s/first/both/ trunk/tests/new.test.ts desk/tests/new.test.ts
    sed -i s/last/mine/ desk/tests/new.test.ts
    cat >trunk/tests/trace.sh <<'TRACE'
test -f other || exit 1
${recorder('echo "$@" >tests/readers/new.test.ts.reads')}
TRACE
    touch trunk/tests/readers/other.bats.reads`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh("cd desk; git diff --quiet; git show :tests/readers/new.test.ts.reads")).toBe("tests/new.test.ts\n");
});

const untouched = "tests/readers/install.test.ts.reads";
const patched = "tests/readers/policy.bats.reads";

function readerDesk(ctx: TestContext, trace: string) {
  const fixture = desk(
    ctx,
    `git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/lib trunk/tests/readers
    touch trunk/lib/pi-code.sh trunk/lib/retired.sh trunk/tests/install.test.ts trunk/tests/policy.bats
    echo file lib/pi-code.sh >trunk/${untouched}
    echo file lib/pi-code.sh lib/retired.sh >trunk/${patched}
    git -C trunk add -A; git -C trunk commit -qm readers`,
  );
  const { sh, stage, describe } = fixture;
  stage(`git -C trunk rm -q lib/pi-code.sh lib/retired.sh
    echo edit >>desk/tests/install.test.ts; echo edit >>desk/tests/policy.bats
    echo file lib/pi-code.sh lib/retired.sh mine >desk/${patched}
    cat >trunk/tests/trace.sh <<'TRACE'
[[ "$*" == 'tests/install.test.ts tests/policy.bats' ]] || exit 1
${recorder(trace)}
TRACE`);
  describe();
  const stamp = sh("cat desk/.bercail/description.md");
  const base = sh("git -C desk rev-parse HEAD").trim();
  const tree = sh("git -C desk write-tree").trim();
  function replay() {
    return sh(`git -C desk merge-tree --write-tree --merge-base=${base} main ${tree}`);
  }
  function checkReplay() {
    expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
    expect.soft(sh("cd desk; git diff --name-only; git ls-files --others --exclude-standard")).toBe("");
    expect.soft(sh("git -C desk write-tree")).toBe(replay());
    expect(sh("cat desk/.bercail/description.md")).toBe(stamp);
  }
  return { ...fixture, replay, checkReplay };
}

function readerConflict(ctx: TestContext, setup: string, trace: string) {
  const fixture = desk(
    ctx,
    `git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/tests/readers
    cp trunk/file trunk/tests/install.test.ts; touch trunk/tests/policy.bats
    echo base >trunk/${untouched}; echo base >trunk/${patched}
    git -C trunk add -A; git -C trunk commit -qm readers`,
  );
  fixture.stage(`echo trunk >trunk/${patched}; echo desk >desk/${patched}
    echo edit >desk/tests/c.bats
    ${setup}
    cat >trunk/tests/trace.sh <<'TRACE'
${recorder(`echo "$*" >>"$HOME/traces"\n${trace}`)}
TRACE`);
  fixture.describe();
  return fixture;
}

it("reader conflict retraces just the conflicting rows once on the merged tree", (ctx) => {
  const { sh, catchUp } = readerConflict(
    ctx,
    `echo trunk >trunk/${untouched}; echo desk >desk/${untouched}
    echo trunk >>trunk/tests/install.test.ts; sed -i '1i desk' desk/tests/install.test.ts`,
    `[[ $(cat ${patched}) == trunk && $(cat ${untouched}) == trunk ]] || exit 1
    cat "$desk/tests/install.test.ts" >${untouched}`,
  );
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain(`regenerated ${patched}`);
  expect(output).toContain(`regenerated ${untouched}`);
  expect(output).toContain("added and removed lines: rebuilt reader rows only");
  expect(sh('cat "$HOME/traces"').trim().split(" ").sort()).toEqual(["tests/install.test.ts", "tests/policy.bats"]);
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  expect(sh(`cd desk; git diff --quiet; git show :${patched}; git show :${untouched}`)).toBe(
    "trunk\ndesk\nfirst\nmiddle\nlast\ntrunk\n",
  );
});

it("reader conflict still traces other staged tests once when trunk took part of the patch", (ctx) => {
  const { sh, catchUp } = readerConflict(ctx, `cp desk/mine trunk; echo edit >desk/tests/policy.bats`, ":");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain(`regenerated ${patched}`);
  expect(output).toContain("added and removed lines: changed");
  expect(sh('cat "$HOME/traces"').trim().split(" ").sort()).toEqual(["tests/c.bats", "tests/policy.bats"]);
});

it("reader conflict counts a second row taken by trunk unless catch-up rebuilt it", (ctx) => {
  const { sh, catchUp } = readerConflict(
    ctx,
    `echo both >trunk/${untouched}; echo both >desk/${untouched}`,
    `echo traced >${patched}`,
  );
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh(`cd desk; git show :${untouched}; git show :${patched}`)).toBe("both\ntraced\n");
});

it("reader conflict alongside a real conflict refuses unchanged without tracing", (ctx) => {
  const { sh, refused } = readerConflict(ctx, "echo trunk >trunk/file; echo desk >desk/file", ":");
  refused("conflict or failed replay");
  expect(sh('test ! -e "$HOME/traces"')).toBe("");
});

it("reader conflict refuses before moving when the sparse checkout excludes the test and recorder", (ctx) => {
  const { sh, refused } = readerConflict(ctx, "", ":");
  sh("git -C desk sparse-checkout set --no-cone '/*' '!/tests/*' '/tests/readers/'");
  expect(sh(`cd desk; test -f ${patched}; test ! -e tests/policy.bats; git ls-files -t tests/policy.bats`)).toBe(
    "S tests/policy.bats\n",
  );
  refused("conflict or failed replay");
});

it("reader conflict leaves trunk's row and reports the original tree when tracing fails", (ctx) => {
  const { sh, catchUp } = readerConflict(ctx, "", "exit 3");
  const staged = sh("git -C desk write-tree").trim();
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("retracing failed after the fast-forward");
  expect(output).toContain(`original staged tree: ${staged}`);
  expect(output).not.toContain("regenerated");
  expect(sh("git -C desk rev-parse HEAD")).toBe(sh("git -C trunk rev-parse HEAD"));
  expect(sh(`cd desk; git diff --quiet; git show :${patched}`)).toBe("trunk\n");
  expect(sh('cat "$HOME/traces"')).toBe("tests/policy.bats\n");
});

const dropsDeleted = `echo file >${untouched}
echo file mine >${patched}`;
const moveTrunk = "cd trunk; echo later >later; git add later; git commit -qm later";

const takeMine = "cd trunk; cp ../desk/mine .; git add mine; git commit -qm overlap";

it("reader replay preserves both rows and the original stamp across unchanged moves", (ctx) => {
  const { sh, catchUp, checkReplay } = readerDesk(ctx, "exit 3");
  const first = catchUp();
  expect(first.status, first.output).toBe(0);
  checkReplay();
  expect(first.output).toContain("added and removed lines: unchanged");
  sh(moveTrunk);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  checkReplay();
  expect(output).toContain("added and removed lines: unchanged");
});

for (const [change, install, policy] of [
  ["gains mine", "file mine", "file mine"],
  ["loses file", "file", "mine"],
] as const) {
  it(`reader replay stages both a row that ${change} and a deletion-only row`, (ctx) => {
    const { sh, catchUp, replay } = readerDesk(ctx, `echo ${install} >${untouched}\necho ${policy} >${patched}`);
    sh(takeMine);
    const { status, output } = catchUp();
    expect(status, output).toBe(0);
    expect(sh(`cd desk; git diff --quiet; git diff --cached --name-only ${replay().trim()}`)).toBe(
      `${untouched}\n${patched}\n`,
    );
    expect(sh(`cd desk; git show :${untouched}; git show :${patched}`)).toBe(`${install}\n${policy}\n`);
    expect(output).toContain("added and removed lines: changed");
    expect(output).toContain(`catch-up: staged ${untouched}`);
    expect(output).toContain(`catch-up: staged ${patched}`);
    expect(output).not.toContain("catch-up: kept");
  });
}

it("reader replay leaves a concurrent row edit alone when tracing refuses to write", (ctx) => {
  const { sh, catchUp } = readerDesk(ctx, `echo file >"$desk/${untouched}"; exit 1`);
  sh(takeMine);
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("retracing failed after the fast-forward");
  expect(sh(`cd desk; git show :${untouched}; cat ${untouched}`)).toBe("file lib/pi-code.sh\nfile\n");
});

function recorderDesk(ctx: TestContext) {
  const row = "tests/readers/a.bats.reads";
  const fixture = desk(
    ctx,
    `
    git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/bin trunk/lib trunk/tests/readers
    cp "$ROOT/tests/trace.sh" trunk/tests/
    cp "$ROOT/lib/slots.sh" trunk/lib/
    ln -s "$ROOT/tests/slots.ts" trunk/tests/slots.ts
    ln -s "$ROOT/bin/bercail" trunk/bin/bercail
    touch trunk/lib/dead.sh trunk/tests/{b,c}.bats
    cp trunk/file trunk/tests/a.bats
    echo lib/dead.sh tests/c.bats >trunk/tests/readers/c.bats.reads
    echo lib/dead.sh tests/a.bats >trunk/${row}
    echo file tests/b.bats >trunk/tests/readers/b.bats.reads
    printf '%s\\n' '[[ -v BERCAIL_TEST_SLOT && ! -v BERCAIL_CATCH_UP_TREE ]] || exit 1' \\
      'echo "$PWD/$1" >>"$(cat "$HOME/opens")"' 'echo "$PWD/file" >>"$(cat "$HOME/opens")"' \\
      '[[ $1 == tests/a.bats || -f later ]]' >trunk/tests/run.sh
    git -C trunk add -A; git -C trunk commit -qm recorder`,
  );
  fixture.stub(
    "inotifywait",
    `while [ "$1" != -o ]; do shift; done
    echo "$2" >"$HOME/opens"
    echo 'Watches established.' >&2
    exec sleep 300`,
  );
  return { ...fixture, row };
}

it("reader replay skips trace.sh when trunk only shifts the desk's edit in the same test", (ctx) => {
  const { sh, stage, catchUp, row } = recorderDesk(ctx);
  stage(`sed -i '2i touch "$HOME/traced"' trunk/tests/trace.sh
    sed -i '1i trunk' trunk/tests/a.bats; echo edit >>desk/tests/a.bats`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: unchanged");
  expect(sh('test ! -e "$HOME/traced"')).toBe("");
  expect(sh(`cd desk; git diff --quiet; git show :tests/a.bats; git show :${row}`)).toBe(
    "trunk\nfirst\nmiddle\nlast\nedit\nlib/dead.sh tests/a.bats\n",
  );
});

it("reader replay gets the private tree both when entering the queue and when already in a slot", (ctx) => {
  const { sh, stage, catchUp, row } = recorderDesk(ctx);
  stage(`${overlap}; echo edit >desk/tests/a.bats`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain(`catch-up: staged ${row}`);
  expect(sh(`cd desk; git diff --quiet; git show :${row}`)).toBe("file tests/a.bats\n");
  stage("cp desk/mine trunk; touch trunk/later; echo edit >desk/tests/c.bats");
  sh('"$ROOT/bin/bercail" heavy -- "$ROOT/bin/bercail" catch-up desk');
  expect(sh(`cd desk; git diff --quiet; git show :${row}; git show :tests/readers/c.bats.reads`)).toBe(
    "file tests/a.bats\nfile tests/c.bats\n",
  );
});

it("reader replay leaves a concurrent edit outside a successful recording unstaged", (ctx) => {
  const { sh, stage, stub, catchUp, row } = recorderDesk(ctx);
  const other = "tests/readers/c.bats.reads";
  stage(`${overlap}; git -C trunk rm -q lib/dead.sh; echo edit >desk/tests/a.bats; echo "$PWD/desk" >"$HOME/desk"`);
  stub(
    "mv",
    `PATH=\${PATH#*:} mv "$@" || exit 1
    case "$*" in *a.bats.reads*) echo tests/c.bats >"$(cat "$HOME/desk")/${other}" ;; esac`,
  );
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain(`catch-up: staged ${row}`);
  expect(sh(`cd desk; git show :${other}; cat ${other}`)).toBe("lib/dead.sh tests/c.bats\ntests/c.bats\n");
});

it("reader replay refuses a different row staged during application without undoing it", (ctx) => {
  const fixture = readerDesk(ctx, `echo file mine >${untouched}`);
  fixture.sh(takeMine);
  meddle(fixture, "apply --index", `echo concurrent >${patched}; git add ${patched}`);
  const { status, output } = fixture.catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("HEAD or index changed");
  expect(output).not.toContain(`staged ${patched}`);
  expect(fixture.sh(`git -C desk show :${patched}`)).toBe("concurrent\n");
});

it("reader replay publishes a new dependency only after the whole trace succeeds", (ctx) => {
  const { sh, stage, describe, catchUp, row } = recorderDesk(ctx);
  stage(`${overlap}; git -C trunk rm -q lib/dead.sh; echo edit >desk/tests/a.bats; echo edit >desk/tests/b.bats`);
  describe();
  const first = catchUp();
  expect(first.status, first.output).toBe(1);
  expect(first.output).toContain("tests/b.bats failed");
  expect(sh(`cd desk; git diff --quiet; git show :${row}`)).toBe("lib/dead.sh tests/a.bats\n");
  stage("cp desk/mine trunk; touch trunk/later");
  describe();
  const second = catchUp();
  expect(second.status, second.output).toBe(0);
  expect(second.output).toContain(`catch-up: staged ${row}`);
  expect(sh(`cd desk; git diff --quiet; git show :${row}`)).toBe("file tests/a.bats\n");
});

it("reader replay stages the retrace when trunk already took part of the patch", (ctx) => {
  const { sh, catchUp } = readerDesk(ctx, dropsDeleted);
  sh(takeMine);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh(`cd desk; git diff --quiet; git show :${untouched}; git show :${patched}`)).toBe("file\nfile mine\n");
  expect(output).toContain("added and removed lines: changed");
  expect(output).toContain(`catch-up: staged ${patched}`);
});

it("reader replay refuses a manual index edit after a catch-up with the original stamp", (ctx) => {
  const { sh, catchUp, checkReplay, refused } = readerDesk(ctx, dropsDeleted);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  checkReplay();
  sh(`echo file lib/pi-code.sh mine >desk/${patched}; git -C desk add ${patched}; ${moveTrunk}`);
  refused("the description does not match HEAD and the index");
});

it("refuses a staged trunk deletion during a successful retrace", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/tests/readers desk/tests
    ${overlap}
    echo 'git update-index --force-remove other' >trunk/tests/trace.sh
    touch trunk/tests/readers/other.bats.reads desk/tests/new.test.ts`);
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("HEAD or index changed");
  expect(sh("git -C desk show :mine")).toBe("mine\n");
});

it("allows tracked file and directory replacements on trunk", (ctx) => {
  const { sh, stage, catchUp } = desk(
    ctx,
    `mkdir trunk/folder; echo base >trunk/folder/child
    git -C trunk add folder; git -C trunk commit -qm folder`,
  );
  stage(`git -C trunk rm -qr file folder
    mkdir trunk/file; echo nested >trunk/file/child; echo flat >trunk/folder`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --name-only; head -q file/child folder")).toBe(
    "mine\nnested\nflat\n",
  );
});

it("keeps the sparse flags when Git removes a restored file outside the cone", (ctx) => {
  const { sh, stage, catchUp } = desk(
    ctx,
    `mkdir trunk/inside trunk/outside; echo base >trunk/outside/keep; echo old >trunk/inside/file
    git -C trunk add inside outside; git -C trunk commit -qm base`,
  );
  stage(`git -C desk sparse-checkout set inside; git -C desk checkout --ignore-skip-worktree-bits -- outside/keep
    mv desk/mine desk/inside/file`);
  expect(sh("git -C desk ls-files -t outside")).toBe("H outside/keep\n");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git diff --cached --name-only; git ls-files -t outside")).toBe(
    "inside/file\nS outside/keep\n",
  );
});

it("keeps new files outside the sparse checkout in the index only", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage("mkdir trunk/outside; echo hidden >trunk/outside/new");
  sh("git -C desk sparse-checkout set inside");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --quiet; git show :outside/new; cat other; test ! -e outside")).toBe("hidden\nlanded\n");
});

it("does not publish the replay if Git cannot set sparse flags", (ctx) => {
  const fixture = desk(ctx);
  const { sh, stage, catchUp } = fixture;
  stage("mkdir trunk/outside; echo hidden >trunk/outside/new");
  sh("git -C desk sparse-checkout set inside");
  const state = () => sh("cd desk; git rev-parse HEAD; git ls-files --stage -t");
  const before = state();
  meddle(fixture, "update-index --skip-worktree", 'set -C; : >"$(git rev-parse --git-path index).lock"');
  const { status, output } = catchUp();
  expect(status, output).toBe(1);
  expect(output).toContain("index.lock");
  expect(state()).toBe(before);
});

it("checks out additions when sparse checkout has no patterns file", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage();
  sh("cd desk; git config extensions.worktreeConfig true; git config --worktree core.sparseCheckout true");
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(sh("cd desk; git diff --cached --name-only; cat other")).toBe("mine\nlanded\n");
});

for (const [when, path, setup, base] of [
  ["read-tree", "other", ""],
  ["read-tree", "folder", "mkdir trunk/folder; mv trunk/other trunk/folder/child"],
  [
    "read-tree",
    "folder/keep",
    "git -C trunk rm -qr folder; mv trunk/other trunk/folder",
    "mkdir trunk/folder; echo base >trunk/folder/child; git -C trunk add folder; git -C trunk commit -qm folder",
  ],
  ["checkout-index", "other", ""],
] as const) {
  it(`refuses and keeps an ignored save to ${path} just before ${when}`, (ctx) => {
    const fixture = desk(ctx, base);
    const { sh, stage, catchUp } = fixture;
    stage(`echo ${path} >>desk/.gitignore; echo private >save; ${setup}`);
    const state = () => sh("cd desk; git rev-parse HEAD; git write-tree");
    const before = state();
    const save = `if [ -f ../save ]; then mv ../save ${path}; fi`;
    if (when === "read-tree") {
      meddle(fixture, when, save);
    } else {
      // Race the writer of the addition, including a read-tree that checks out the full replay.
      const merged = sh('cd desk; git merge-tree --write-tree --merge-base=HEAD main "$(git write-tree)"').trim();
      meddle(fixture, "", `case "$*" in *checkout-index*|*"read-tree -m -u "*" ${merged}") ${save} ;; esac`);
    }
    const { status, output } = catchUp();
    const bytes = sh(`test ! -e save; if [ -f desk/${path} ]; then head desk/${path}; fi`);
    expect({ status, bytes, state: state() }, output).toEqual({ status: 1, bytes: "private\n", state: before });
  });
}

it("protects ignored contents when trunk replaces a directory with a file", (ctx) => {
  const { sh, stage, refused } = desk(
    ctx,
    `mkdir trunk/folder; echo base >trunk/folder/child
    git -C trunk add folder; git -C trunk commit -qm folder`,
  );
  stage(`git -C trunk rm -qr folder; echo flat >trunk/folder
    echo keep >>desk/.gitignore; echo private >desk/folder/keep`);
  refused("folder");
  expect(sh("head desk/folder/keep")).toBe("private\n");
});

it("protects an ignored file where trunk needs a directory", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage(`mkdir trunk/folder; echo child >trunk/folder/file
    echo folder >>desk/.gitignore; echo private >desk/folder`);
  refused("folder");
  expect(sh("head desk/folder")).toBe("private\n");
});

it("does not overwrite an ignored file in the way of the fast-forward", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage("echo other >desk/.gitignore; echo keep >desk/other");
  refused("other");
  expect(sh("head desk/other")).toBe("keep\n");
});
