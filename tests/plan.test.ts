// tests/plan.sh: what CI's shards run, and what a branch's change needs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext, { node = false } = {}) {
  const { dir, bin, env, need, source } = shellChild();
  need(ctx, "git");
  // vp runs with the runner's Node, not a mise shim.
  if (node) {
    writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
    env.PATH = `${bin}:${env.PATH}`;
  }
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash" # git_init and fail

# Bats run merges streams and clears e, E and T in the substitution.
run() { output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?; }

setup() {
  # A tree of its own: the planner, a weights table, and .bats files to deal.
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/tests" "$tree/docs" "$tree/lib"
  cp "$ROOT/tests/plan.sh" "$tree/tests/"
  cp "$ROOT/.gitignore" "$tree/"
  local f
  for f in a b c d desk e layout_config review_pr spaces suite; do
    : >"$tree/tests/$f.bats"
  done
  printf '# seconds\ntests/a.bats\t100\ntests/b.bats\t60\ntests/c.bats\t50\ntests/d.bats\t10\n' >"$tree/tests/weights.tsv"
  printf 'x\n' >"$tree/docs/guide.md"
  printf 'x\n' >"$tree/docs/config.md"
  printf 'x\n' >"$tree/lib/land.sh"
  git_init "$tree"
  git -C "$tree" add -A
  git -C "$tree" commit -qm tree
  git -C "$tree" branch -q base
}

plan() {
  bash "$tree/tests/plan.sh" "$@"
}

# Recordings for the tree, committed into base: a and b opened
# lib/land.sh, b also the npm and CI files, b and d the docs, c copied the
# whole tree, e is heavy, plan the weights, gone is a test file since removed,
# and the others opened only their own files.
traced() {
  local f
  mkdir "$tree/tests/readers"
  for f in desk layout_config review_pr spaces suite; do
    printf 'tests/%s.bats\n' "$f" >"$tree/tests/readers/$f.bats.reads"
  done
  printf 'lib/land.sh tests/a.bats\n' >"$tree/tests/readers/a.bats.reads"
  printf '.github/ci.yml docs/config.md lib/land.sh package-lock.json package.json\n' >"$tree/tests/readers/b.bats.reads"
  printf '*\n' >"$tree/tests/readers/c.bats.reads"
  printf 'docs/config.md\n' >"$tree/tests/readers/d.bats.reads"
  printf 'lib/heavy.sh\n' >"$tree/tests/readers/e.bats.reads"
  printf 'tests/plan.sh tests/weights.tsv\n' >"$tree/tests/readers/plan.bats.reads"
  printf 'lib/land.sh\n' >"$tree/tests/readers/gone.bats.reads"
  for f in a b c d desk layout_config plan review_pr spaces suite; do printf 'tests/%s.bats\t10\n' "$f"; done \
    >"$tree/tests/weights.tsv"
  printf 'tests/e.bats\t2000\n' >>"$tree/tests/weights.tsv"
  printf 'x\n' >"$tree/lib/heavy.sh"
  : >"$tree/tests/plan.bats"
  git -C "$tree" add -A
  git -C "$tree" commit -qm traced
  git -C "$tree" branch -qf base
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`plan_case() {${body}\n}\nplan_case`);
}

it("the shards of the real suite are disjoint, and together are every .bats file and every file vp test runs", async (ctx) => {
  const bash = await fixture(ctx, { node: true });
  await bash(String.raw`
  local n i specs
  (cd "$ROOT" && { printf '%s\n' tests/*.bats; node_modules/.bin/vp test list --filesOnly; } | sort) >"$BATS_TEST_TMPDIR/suite"
  grep -q '\.test\.ts$' "$BATS_TEST_TMPDIR/suite" || fail "vp test listed no files"
  for n in 1 4 8; do
    for ((i = 1; i <= n; i++)); do
      bash "$ROOT/tests/plan.sh" --shard "$i/$n"
    done | sort >"$BATS_TEST_TMPDIR/dealt"
    diff "$BATS_TEST_TMPDIR/suite" "$BATS_TEST_TMPDIR/dealt" || fail "$n shards do not deal each file once"
  done
  # vp test takes a file as a substring filter: what it runs for each of CI's
  # four shards, together, is still each file once.
  for ((i = 1; i <= 4; i++)); do
    mapfile -t specs < <(bash "$ROOT/tests/plan.sh" --shard "$i/4" | grep '\.test\.ts$')
    ((${"${#specs[@]}"} == 0)) || (cd "$ROOT" && node_modules/.bin/vp test list --filesOnly "${"${specs[@]}"}")
  done | sort >"$BATS_TEST_TMPDIR/ran"
  grep '\.test\.ts$' "$BATS_TEST_TMPDIR/suite" | diff - "$BATS_TEST_TMPDIR/ran" || fail "the shards' vp test runs do not run each file once"`);
});

it("a shard takes the longest file left while it has the least, and a file the table lacks counts as its mean", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  # Longest first: a 100, b 60, the six the table lacks at their mean 55 each
  # by name, c 50, d 10. Each shard lists its files in the order it took them.
  [[ "$(plan --shard 1/2 | paste -sd ' ')" == "tests/a.bats tests/e.bats tests/review_pr.bats tests/suite.bats tests/d.bats" ]] \
    || fail "shard 1: $(plan --shard 1/2 | paste -sd ' ')"
  [[ "$(plan --shard 2/2 | paste -sd ' ')" == "tests/b.bats tests/desk.bats tests/layout_config.bats tests/spaces.bats tests/c.bats" ]] \
    || fail "shard 2: $(plan --shard 2/2 | paste -sd ' ')"
  rm "$tree/tests/weights.tsv"
  [[ "$( (plan --shard 1/2; plan --shard 2/2) | wc -l)" == 10 ]] || fail "without a table the files were not all dealt"`);
});

it("a shard deals the .test.ts files in place of vitest, apart from the .bats files, so each shard gets its share of both", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  rm "$tree"/tests/*.bats
  touch "$tree"/tests/{a,b}.bats "$tree"/tests/{x,y,z}.test.ts
  printf 'tests/a.bats\t120\ntests/b.bats\t100\ntests/x.test.ts\t40\ntests/y.test.ts\t40\ntests/z.test.ts\t20\n' >"$tree/tests/weights.tsv"
  # Each kind goes longest first to the shard with the least of it so far:
  # a to 1, b to 2; x to 1, y to 2, z to 1.
  [[ "$(plan --shard 1/2 | paste -sd ' ')" == "tests/a.bats tests/x.test.ts tests/z.test.ts" ]] \
    || fail "shard 1: $(plan --shard 1/2 | paste -sd ' ')"
  [[ "$(plan --shard 2/2 | paste -sd ' ')" == "tests/b.bats tests/y.test.ts" ]] \
    || fail "shard 2: $(plan --shard 2/2 | paste -sd ' ')"
  [[ "$(plan --vitest)" == vitest ]] || fail "--vitest: $(plan --vitest)"
  plan | grep -qx vitest || fail "the whole suite has no vitest"`);
});

it("a shard out of range, or a shard with --vitest, is refused", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  local bad
  for bad in 0/8 9/8 1 a/b; do
    run plan --shard "$bad"
    [[ "$status" -eq 2 && "$output" == *"--shard takes I/N"* ]] || fail "$bad: $status $output"
  done
  run plan --shard 1/2 --vitest
  [[ "$status" -eq 2 ]] || fail "--shard with --vitest: $status $output"`);
});

it("a changed path runs the test files that opened it, the whole-tree copiers and the smoke file", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/lib/land.sh"
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"`);
});

it("a doc runs only the test files that opened it, not the copiers, and one no test opened only the smoke file", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/docs/config.md"
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base)" == $'tests/b.bats\ntests/d.bats\ntests/suite.bats' ]] || fail "docs: $(plan --affected base)"
  git -C "$tree" checkout -q -- docs/config.md
  [[ "$(plan --affected base)" == tests/suite.bats ]] || fail "guide only: $(plan --affected base)"`);
});

it("changed test files run themselves, and one the table has no row for runs on every change", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/tests/a.bats"
  touch "$tree/tests/new.bats" "$tree/tests/foo.test.ts"
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/foo.test.ts\ntests/new.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"
  [[ "$(plan --affected base --vitest)" == tests/foo.test.ts ]] || fail "--vitest: $(plan --affected base --vitest)"
  git -C "$tree" add -A
  git -C "$tree" commit -qm new
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base)" == $'tests/foo.test.ts\ntests/new.bats\ntests/suite.bats' ]] \
    || fail "untraced: $(plan --affected base)"`);
});

it("a change to the shard weights runs the tests that read them", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'tests/desk.bats\t5\n' >>"$tree/tests/weights.tsv"
  [[ "$(plan --affected base)" == $'tests/c.bats\ntests/plan.bats\ntests/suite.bats' ]] || fail "$(plan --affected base)"`);
});
