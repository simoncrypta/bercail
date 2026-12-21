import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

function desk(ctx: TestContext, beforeCut = "") {
  const { run } = isolateCli(ctx);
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
  const catchUp = () => run([join(ROOT, "bin/bercail"), "catch-up", "desk"]);
  function refused(reason: string) {
    const state = () => sh("cd desk; git rev-parse HEAD; git write-tree; git diff --binary; git status --porcelain");
    const before = state();
    const { status, output } = catchUp();
    expect(status, output).toBe(1);
    expect(output).toContain(reason);
    expect(state()).toBe(before);
  }
  return { sh, stage, catchUp, refused };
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

it("refuses an old tree staged over a fast-forward, even without a reset in the reflog", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh(`git -C desk merge -q --ff-only main
    git -C desk rm -q other
    git -C trunk commit -qm later --allow-empty`);
  refused("revert");
});

it("refuses extra staged work since the desk's description", (ctx) => {
  const { stage, sh, refused } = desk(ctx);
  stage();
  sh(`cd desk; mkdir .bercail
    printf '%s\\n' --- "base: $(git rev-parse HEAD)" "tree: $(git write-tree)" --- >.bercail/description.md
    echo extra >extra; git add extra`);
  refused("description");
});

it("refuses unstaged edits and a branch with its own commits", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh("echo edit >>desk/mine");
  refused("unstaged");
  sh("cd desk; git commit -qm local; git add mine");
  refused("fast-forward");
});

it("does not move the index if Git cannot advance the branch", (ctx) => {
  const { sh, stage, refused } = desk(ctx);
  stage();
  sh("touch trunk/.git/refs/heads/topic.lock");
  refused("restored the original patch");
  expect(sh("cd desk; git diff --quiet; git show :mine; test ! -e other")).toBe("mine\n");
});

it("retraces changed bercail tests before reporting whether the patch changed", (ctx) => {
  const { sh, stage, catchUp } = desk(ctx);
  stage(`git -C trunk remote add origin https://github.com/simoncrypta/bercail.git
    mkdir -p trunk/tests/readers desk/tests
    printf '%s\\n' 'test -f other || exit 1' 'echo "$@" >tests/readers/new.test.ts.reads' >trunk/tests/trace.sh
    touch trunk/tests/readers/other.bats.reads desk/tests/new.test.ts`);
  const { status, output } = catchUp();
  expect(status, output).toBe(0);
  expect(output).toContain("added and removed lines: changed");
  expect(sh("cd desk; git diff --quiet; git show :tests/readers/new.test.ts.reads")).toBe("tests/new.test.ts\n");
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
