// tests/plan.sh: what CI's shards run, and what a branch's change needs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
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
run() { ${BATS_RUN}; }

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
  printf 'tests/plan.sh tests/weights.tsv\n' >"$tree/tests/readers/plan.test.ts.reads"
  printf 'lib/land.sh\n' >"$tree/tests/readers/gone.bats.reads"
  for f in {a,b,c,d,desk,layout_config}.bats plan.test.ts {review_pr,spaces,suite}.bats; do printf 'tests/%s\t10\n' "$f"; done \
    >"$tree/tests/weights.tsv"
  printf 'tests/e.bats\t2000\n' >>"$tree/tests/weights.tsv"
  printf 'x\n' >"$tree/lib/heavy.sh"
  : >"$tree/tests/plan.test.ts"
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
  plan | grep -qx vitest || fail "the whole suite has no vitest"`);
});

it("a shard out of range is refused", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  local bad
  for bad in 0/8 9/8 1 a/b; do
    run plan --shard "$bad"
    [[ "$status" -eq 2 && "$output" == *"--shard takes I/N"* ]] || fail "$bad: $status $output"
  done`);
});

it("only the nightly plan warns above 200 tracked non-doc paths with no recorded reader", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir "$tree/tests/readers"
  git -C "$tree" ls-files | paste -sd' ' >"$tree/tests/readers/a.bats.reads"
  printf '*\n' >"$tree/tests/readers/c.bats.reads"
  printf 'lib/last.sh\n' >"$tree/tests/readers/gone.bats.reads"
  touch "$tree"/{AGENTS.md,LICENSE,docs/new.md} "$tree"/lib/{1..200}.sh
  git -C "$tree" add -A
  touch "$tree/lib/last.sh"
  local full
  full="$(plan)"
  GITHUB_EVENT_NAME=schedule run --separate-stderr plan
  [[ "$status" == 0 && "$output" == "$full" && -z "$stderr" ]] || fail "at limit: $output $stderr"
  git -C "$tree" add lib/last.sh
  GITHUB_EVENT_NAME=push run --separate-stderr plan
  [[ "$status" == 0 && -z "$stderr" ]] || fail "push: $stderr"
  GITHUB_EVENT_NAME=schedule run --separate-stderr plan --shard 1/4
  [[ "$status" == 0 && -z "$stderr" ]] || fail "shard: $stderr"
  GITHUB_EVENT_NAME=schedule run --separate-stderr plan
  [[ "$status" == 0 && "$output" == "$full" && "$stderr" == *'::warning::201 '*'bash tests/trace.sh'* ]] || fail "above limit: $output $stderr"`);
});

it("a changed path runs the test files that opened it, the whole-tree copiers and the smoke file", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/lib/land.sh"
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"`);
});

it("Pi extension and profile changes run the offline install and launch checks even over the local limit", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  mkdir -p "$tree"/{bstack,config}/pi/extensions "$tree/src"/{desk,commands} "$tree/bin"
  local file path offline
  set -- bstack.bats {bstack_profile,bstack_setup,desk_agent,fallback,model_pin,pi_entire,review_pi,review_pr_desk}.test.ts
  offline="$(printf 'tests/%s\n' "$@")"
  for file in "$@" pi_fallback.bats review_pi.bats; do
    touch "$tree/tests/$file"
    printf 'tests/%s\n' "$file" >"$tree/tests/readers/$file.reads"
    printf 'tests/%s\t10\n' "$file" >>"$tree/tests/weights.tsv"
  done
  # Only fallback reads the extension and profile files directly.
  set -- bstack/pi/extensions/fallback.ts config/pi/extensions/bercail-desk.ts src/{bstack,bstackProfile,entireExtension}.ts \
    src/desk/resume.ts src/commands/bstack.ts lib/bstack.sh lib/bstack-profile.json lib/config.sh bin/bercail bin/bercail-desk-agent
  printf '%s\n' "$*" >"$tree/tests/readers/fallback.test.ts.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm pi
  for path; do
    touch "$tree/$path"
    run plan --affected HEAD
    [[ "$status" == 0 && "$output" == "$(printf '%s\n' "$offline" tests/c.bats tests/suite.bats | sort)" ]] || fail "$path: $output"
    rm "$tree/$path"
  done
  printf 'more\n' >>"$tree/lib/land.sh"
  [[ "$(plan --affected HEAD)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] || fail "unrelated change"
  printf 'tests/bstack.bats\t3000\n' >"$tree/tests/weights.tsv"
  touch "$tree/lib/config.sh"
  run --separate-stderr plan --affected HEAD --local
  [[ "$status" == 0 && "$output" == "$offline" && "$stderr" == *'over a quarter'* && "$stderr" == *'run the full suite on GitHub'* ]] || fail "$output $stderr"
  rm "$tree/tests/weights.tsv"
  run --separate-stderr plan --affected HEAD --local
  [[ "$status" == 0 && "$output" == "$offline" && "$stderr" == *'run the full suite on GitHub'* ]] || fail "without weights: $output $stderr"`);
});

it.for([
  ["routineEntireDispatch", "routine_entire_dispatch"],
  ["routineMistakes", "routine_mistakes"],
  ["routineNight", "routine_night"],
  ["routineReady", "routine_issues", "routine_night", "shep_queue_cli"],
  ["routineDeps", "routine_deps"],
] as const)(
  "changing src/%s.ts selects its command tests instead of all Vitest files",
  async ([source, ...readers], ctx) => {
    const bash = await fixture(ctx);
    await bash(String.raw`
  traced
  mkdir "$tree/src"
  touch "$tree/src/${source}.ts"
  local file
  set -- ${readers.join(" ")}
  for file; do
    touch "$tree/tests/$file.test.ts"
    cp "$ROOT/tests/readers/$file.test.ts.reads" "$tree/tests/readers/"
    printf 'tests/%s.test.ts\t10\n' "$file" >>"$tree/tests/weights.tsv"
  done
  git -C "$tree" add -A
  git -C "$tree" commit -qm routines
  printf 'more\n' >>"$tree/src/${source}.ts"
  run plan --affected HEAD
  [[ "$status" == 0 && "$output" == $'tests/c.bats\n'"$(printf 'tests/%s.test.ts\n' "$@")"$'\ntests/suite.bats' ]] || fail "$output"`);
  },
);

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
  [[ "$(plan --affected base)" == $'tests/c.bats\ntests/plan.test.ts\ntests/suite.bats' ]] || fail "$(plan --affected base)"`);
});

it("branches adding tests merge without a shared map and the merged plan picks both readers", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  local file
  traced
  for file in left.bats right.test.ts; do
    git -C "$tree" checkout -qb "$file" base
    touch "$tree/tests/$file"
    printf 'docs/config.md tests/%s\n' "$file" >"$tree/tests/readers/$file.reads"
    plan --affected base >/dev/null
    git -C "$tree" add -A
    git -C "$tree" commit -qm "$file"
  done
  git -C "$tree" merge -q --no-edit left.bats
  run plan --affected base
  [[ "$status" == 0 && "$output" == $'tests/left.bats\ntests/plan.test.ts\ntests/right.test.ts\ntests/suite.bats' ]] || fail "$output"
  printf 'changed\n' >>"$tree/docs/config.md"
  run plan --affected HEAD
  [[ "$status" == 0 && "$output" == $'tests/b.bats\ntests/d.bats\ntests/left.bats\ntests/right.test.ts\ntests/suite.bats' ]] || fail "$output"
  [[ -f "$tree/tests/readers.tsv" && -z "$(git -C "$tree" ls-files tests/readers.tsv)" ]] || fail "expected an untracked cache"`);
});

it("the cache survives a second plan but not an unstaged change to a recording", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  plan --affected base >/dev/null
  ln "$tree/tests/readers.tsv" "$BATS_TEST_TMPDIR/first"
  plan --affected base >/dev/null
  [[ "$tree/tests/readers.tsv" -ef "$BATS_TEST_TMPDIR/first" ]] || fail "rebuilt the same table"
  printf 'tests/desk.bats docs/guide.md\n' >"$tree/tests/readers/desk.bats.reads"
  plan --affected base >/dev/null
  grep -Fxq $'tests/desk.bats\ttests/desk.bats docs/guide.md' "$tree/tests/readers.tsv" || fail "cached the old recording"
  git -C "$tree" commit -qam retrace
  printf 'more\n' >>"$tree/docs/guide.md"
  run plan --affected HEAD
  [[ "$status" == 0 && "$output" == $'tests/desk.bats\ntests/suite.bats' ]] || fail "$output"`);
});

it("a retrace during planning cannot cache another recording under the original key", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  local row="$tree/tests/readers/desk.bats.reads"
  printf 'tests/desk.bats docs/guide.md\n' >"$row"
  git -C "$tree" commit -qam reader
  # Replace the recording just after Git hashes the planner's input.
  REAL_GIT="$(command -v git)"
  export REAL_GIT RECORDING="$row"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'EOF'
#!/usr/bin/env bash
"$REAL_GIT" "$@" || exit $?
if [[ "$1" == hash-object ]]; then printf 'tests/desk.bats\n' >"$RECORDING"; fi
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" plan --affected HEAD >/dev/null
  [[ "$(<"$row")" == tests/desk.bats ]] || fail "the recording did not change"
  git -C "$tree" restore tests/readers/desk.bats.reads
  printf 'more\n' >>"$tree/docs/guide.md"
  run plan --affected HEAD
  [[ "$status" == 0 && "$output" == $'tests/desk.bats\ntests/suite.bats' ]] || fail "$output"`);
});

it("a second planner cannot replace the first planner's readers before selection", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/docs/config.md"
  export ORIGINAL_PATH="$PATH"
  # A second plan publishes different readers just before the first selects.
  cat >"$BATS_TEST_TMPDIR/bin/awk" <<'EOF'
#!/usr/bin/env bash
set -e
export PATH="$ORIGINAL_PATH"
if [[ " $* " == *' tests/weights.tsv '* ]]; then
  printf 'tests/d.bats\n' >tests/readers/d.bats.reads
  bash tests/plan.sh --affected base >"$TMPDIR/second"
  git restore tests/readers/d.bats.reads
fi
exec awk "$@"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/awk"
  local expected=$'tests/b.bats\ntests/d.bats\ntests/suite.bats'
  run plan --affected base
  [[ "$status" == 0 && "$output" == "$expected" ]] || fail "control: $output"
  # The interloper leaves its table in place, so the next run misses.
  local cache
  for cache in hit miss; do
    : >"$TMPDIR/second"
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" run plan --affected base
    [[ "$(<"$TMPDIR/second")" == $'tests/b.bats\ntests/d.bats\ntests/plan.test.ts\ntests/suite.bats' ]] || fail "second plan did not run"
    [[ "$status" == 0 && "$output" == "$expected" ]] || fail "cache $cache: $output"
  done`);
});

it("--smoke adds the smoke files to a selection, and is only for --affected", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf '# bats file_tags=smoke\n' >"$tree/tests/spaces.bats"
  git -C "$tree" commit -qam smoke
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base --smoke)" == $'tests/spaces.bats\ntests/suite.bats' ]] || fail "$(plan --affected base --smoke)"
  printf 'more\n' >>"$tree/lib/help.sh"
  [[ "$(plan --affected base --smoke)" == "$(plan)" ]] || fail "everything: $(plan --affected base --smoke)"
  run plan --smoke
  [[ "$status" -eq 2 ]] || fail "--smoke alone: status $status: $output"`);
});

it("a selection heavier than a quarter of the weights runs everything, a file they lack weighing their mean", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/lib/heavy.sh"
  run --separate-stderr plan --affected base
  [[ "$output" == "$(plan)" && "$stderr" == *"over a quarter"* ]] || fail "$output $stderr"
  git -C "$tree" checkout -q -- lib/heavy.sh
  # a, b and c weigh the mean of suite's 10 and e's 30: 70 of 40.
  printf '%s\n' $'tests/suite.bats\t10' $'tests/e.bats\t30' >"$tree/tests/weights.tsv"
  git -C "$tree" commit -qam weights
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/lib/land.sh"
  [[ "$(plan --affected base)" == "$(plan)" ]] || fail "unweighed: $(plan --affected base)"`);
});

it("a retrace runs the planner's tests and the test files whose rows it added or changed, not the copiers", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  # new.bats is in the base with no row yet; the retrace gives it one, and a
  # new row for desk.bats, in a commit of their own, as CI plans them.
  : >"$tree/tests/new.bats"
  git -C "$tree" add -A
  git -C "$tree" commit -qm new
  git -C "$tree" branch -qf base
  printf 'tests/desk.bats lib/land.sh\n' >"$tree/tests/readers/desk.bats.reads"
  printf 'tests/new.bats\n' >"$tree/tests/readers/new.bats.reads"
  git -C "$tree" add tests/readers
  git -C "$tree" commit -qm retrace
  [[ "$(plan --affected base)" == $'tests/desk.bats\ntests/new.bats\ntests/plan.test.ts\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"`);
});

it("a path no row lists, the npm packages, CI's files or no table runs everything", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  local path
  traced
  # vp test runs no .test.ts file below tests/.
  mkdir -p "$tree/tests/sub" "$tree/tests/fixtures" "$tree/.github"
  # A test that names a fixture may not be its only reader: others list the folder.
  printf '# fixtures/x.sh\n' >"$tree/tests/d.bats"
  git -C "$tree" commit -qam names
  git -C "$tree" branch -qf base
  for path in lib/help.sh tests/test_helper.bash tests/fixtures/x.sh tests/sub/x.test.ts package.json package-lock.json .github/ci.yml; do
    printf 'more\n' >>"$tree/$path"
    run --separate-stderr plan --affected base
    [[ "$output" == "$(plan)" ]] || fail "$path did not run everything"
    # The CI log says why.
    [[ "$stderr" == "tests/plan.sh: running everything: $path "* ]] || fail "$path: no reason: $stderr"
    rm "$tree/$path"
    git -C "$tree" restore .
  done
  rm "$tree"/tests/readers/*.reads
  run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" && "$stderr" == *"no tests/readers"* ]] || fail "no table: $output $stderr"
  git -C "$tree" restore .
  rm "$tree/tests/weights.tsv"
  run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" && "$stderr" == *"tests/weights.tsv"* ]] || fail "no weights: $output $stderr"`);
});

it("a new file lists the readers of the files that name it for GitHub", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  # Both name lib/new.json before it exists; compiled.bats copies lib, and
  # compiled.test.ts imports src.
  mkdir "$tree/src"
  printf '. lib/new.json\n' >"$tree/lib/skills.sh"
  printf 'import x from "../lib/new.json";\n' >"$tree/src/skills.ts"
  touch "$tree/tests/compiled.bats" "$tree/tests/compiled.test.ts"
  printf 'lib/skills.sh tests/compiled.bats\n' >"$tree/tests/readers/compiled.bats.reads"
  printf 'src/skills.ts tests/compiled.test.ts\n' >"$tree/tests/readers/compiled.test.ts.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm compiled
  git -C "$tree" branch -qf base
  printf '{}\n' >"$tree/lib/new.json"
  # Git would color the names it finds.
  git -C "$tree" config color.ui always
  local left='tests/c.bats tests/compiled.bats tests/compiled.test.ts tests/suite.bats'
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && -z "$output" && "$stderr" == *'full CI plan: lib/new.json'*'full suite on GitHub'* ]] || fail "$output $stderr"
  grep -Fxq "tests/plan.sh: affected tests left to GitHub: $left" <<<"$stderr" || fail "left: $stderr"
  [[ "$(plan --affected base)" == "$(plan)" ]] || fail "CI: $(plan --affected base)"`);
});

it("a changed file that shares its name with another still lists the readers of its relative imports", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  # list.ts imports src/todo.ts, not its namesake; one test gives its full path.
  mkdir -p "$tree/src/commands"
  touch "$tree/src/todo.ts" "$tree/src/commands/todo.ts"
  printf 'import "./todo.ts";\n' >"$tree/src/list.ts"
  printf '// src/todo.ts\n' >"$tree/tests/a.bats"
  printf 'src/list.ts\n' >"$tree/tests/readers/b.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm todo
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/src/todo.ts"
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && -z "$output" ]] || fail "$output $stderr"
  grep -Fxq 'tests/plan.sh: affected tests left to GitHub: tests/a.bats tests/b.bats tests/c.bats tests/suite.bats' <<<"$stderr" || fail "$stderr"`);
});

it("locally, a new file that nothing but a doc names leaves the readers of its folder to GitHub", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'See new.sh.\n' >"$tree/docs/config.md"
  git -C "$tree" commit -qam docs
  git -C "$tree" branch -qf base
  printf 'x\n' >"$tree/lib/new.sh"
  local left='tests/a.bats tests/b.bats tests/c.bats tests/e.bats tests/suite.bats'
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && -z "$output" && "$stderr" == *'run the full suite on GitHub'* ]] || fail "$output $stderr"
  grep -Fxq "tests/plan.sh: affected tests left to GitHub: $left" <<<"$stderr" || fail "left: $stderr"`);
});

it("a changed test helper no row lists runs the tests that name it, through another helper too, here and in CI", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  # The two helpers name each other, as a comment may; Bats loads cases.bash
  # without its extension.
  printf '// for outer.ts\n' >"$tree/tests/inner.ts"
  printf 'import "./inner.ts";\n' >"$tree/tests/outer.ts"
  printf 'import "./outer.ts";\n' >"$tree/tests/helped.test.ts"
  printf 'tests/helped.test.ts\n' >"$tree/tests/readers/helped.test.ts.reads"
  printf 'x\n' >"$tree/tests/cases.bash"
  printf '  load cases\n' >"$tree/tests/desk.bats"
  printf '  load "cases"\n' >"$tree/tests/spaces.bats"
  printf '  load "$(dirname "$BATS_TEST_FILENAME")/cases"\n' >"$tree/tests/review_pr.bats"
  git -C "$tree" add -A
  git -C "$tree" commit -qm helpers
  git -C "$tree" branch -qf base
  local where
  for where in "" --local; do
    printf 'more\n' >>"$tree/tests/inner.ts"
    run plan --affected base $where
    [[ "$output" == $'tests/c.bats\ntests/helped.test.ts\ntests/suite.bats' ]] || fail "changed $where: $output"
    rm "$tree/tests/inner.ts"
    run plan --affected base $where
    [[ "$output" == $'tests/c.bats\ntests/helped.test.ts\ntests/suite.bats' ]] || fail "removed $where: $output"
    git -C "$tree" restore .
    # Each walk of the names passes the other changed helper.
    printf 'more\n' | tee -a "$tree/tests/inner.ts" >>"$tree/tests/outer.ts"
    run plan --affected base $where
    [[ "$output" == $'tests/c.bats\ntests/helped.test.ts\ntests/suite.bats' ]] || fail "both $where: $output"
    git -C "$tree" restore .
    printf 'more\n' >>"$tree/tests/cases.bash"
    run plan --affected base $where
    [[ "$output" == $'tests/c.bats\ntests/desk.bats\ntests/review_pr.bats\ntests/spaces.bats\ntests/suite.bats' ]] || fail "loaded $where: $output"
    git -C "$tree" restore .
  done`);
});

it("a change to shell_child.ts runs its recorded reader and an importer whose recording missed it", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  git -C "$tree" config grep.lineNumber true
  git -C "$tree" config grep.column true
  touch "$tree/tests/shell_child.ts" "$tree/tests/setup.ts"
  mkdir "$tree/tests/fixtures"
  printf 'import "../../tests/shell_child.ts";\n' >"$tree/tests/fixtures/via.ts"
  printf 'import "./fixtures/via.ts";\n' >"$tree/tests/indirect.test.ts"
  printf 'tests/fixtures/via.ts tests/indirect.test.ts\n' >"$tree/tests/readers/indirect.test.ts.reads"
  printf 'import "./shell_child.ts";\n' | tee "$tree/tests/plan.test.ts" >"$tree/tests/shell_child.test.ts"
  git -C "$tree" add -A
  printf 'export {}\n' >"$tree/tests/shell_child.ts"
  local extra
  for extra in '' ' tests/shell_child.ts'; do
    printf 'tests/shell_child.test.ts%s\n' "$extra" >"$tree/tests/readers/shell_child.test.ts.reads"
    # A mention in setup's comments must not add all its readers on a retrace.
    if [[ -n "$extra" ]]; then
      printf '// tests/shell_child.ts\n' >"$tree/tests/setup.ts"
      printf 'lib/heavy.sh tests/setup.ts\n' >"$tree/tests/readers/e.bats.reads"
    fi
    git -C "$tree" add tests/readers tests/setup.ts
    git -C "$tree" commit -qm readers
    run plan --affected HEAD
    [[ "$status" == 0 && "$output" == $'tests/c.bats\ntests/indirect.test.ts\ntests/plan.test.ts\ntests/shell_child.test.ts\ntests/suite.bats' ]] \
      || fail "recorded$extra: $output"
  done`);
});

it("a test helper whose readers a search by name cannot settle runs everything", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  # one.ts and two.ts name only each other. A test names mixed.ts, and so does
  # a script no row lists, whose readers nobody knows.
  printf '// two.ts\n' >"$tree/tests/one.ts"
  printf '// one.ts\n' >"$tree/tests/two.ts"
  printf 'x\n' >"$tree/tests/mixed.ts"
  printf '# mixed.ts\n' | tee "$tree/tests/d.bats" >"$tree/lib/unlisted.sh"
  git -C "$tree" add -A
  git -C "$tree" commit -qm helpers
  git -C "$tree" branch -qf base
  local path why
  while read -r path why; do
    printf 'more\n' >>"$tree/$path"
    run --separate-stderr plan --affected base
    [[ "$output" == "$(plan)" && "$stderr" == *": $why "* ]] || fail "$path: $output $stderr"
    run --separate-stderr plan --affected base --local
    [[ "$stderr" == *"full CI plan: $why "* ]] || fail "$path locally: $output $stderr"
    git -C "$tree" restore .
  done <<<$'tests/one.ts tests/one.ts\ntests/mixed.ts lib/unlisted.sh'
  # Beside paths that do have readers, whichever is walked first.
  for path in lib/land.sh docs/config.md tests/plan.sh tests/weights.tsv tests/one.ts; do printf '# more\n' >>"$tree/$path"; done
  run --separate-stderr plan --affected base
  [[ "$output" == "$(plan)" ]] || fail "hidden by the others: $output"`);
});

it("a removed test runs the tests that opened it, and what was removed with it still runs its readers", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'x\n' >"$tree/tests/helper.bash"
  printf 'tests/a.bats tests/helper.bash\n' >"$tree/tests/readers/a.bats.reads"
  printf 'tests/desk.bats tests/helper.bash\n' >"$tree/tests/readers/desk.bats.reads"
  printf 'tests/a.bats tests/d.bats\n' >"$tree/tests/readers/d.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm helper
  git -C "$tree" branch -qf base
  rm "$tree/tests/b.bats" "$tree/tests/readers/b.bats.reads"
  [[ "$(plan --affected base)" == $'tests/plan.test.ts\ntests/suite.bats' ]] || fail "nobody opened b: $(plan --affected base)"
  rm "$tree/tests/a.bats" "$tree/tests/readers/a.bats.reads"
  [[ "$(plan --affected base)" == $'tests/d.bats\ntests/plan.test.ts\ntests/suite.bats' ]] || fail "d opened a: $(plan --affected base)"
  rm "$tree/tests/helper.bash"
  [[ "$(plan --affected base)" == $'tests/c.bats\ntests/d.bats\ntests/desk.bats\ntests/plan.test.ts\ntests/suite.bats' ]] \
    || fail "desk read the helper: $(plan --affected base)"
  # Only the removed test read heavy.sh: nobody can say who else does.
  git -C "$tree" restore .
  rm "$tree/tests/e.bats" "$tree/tests/readers/e.bats.reads" "$tree/lib/heavy.sh"
  [[ "$(plan --affected base)" == "$(plan)" ]] || fail "a removed source: $(plan --affected base)"`);
});

it("a selection over a quarter of the weights runs only changed tests locally", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'tests/%s.bats\t%s\n' suite 10 c 20 b 30 a 100 e 240 >"$tree/tests/weights.tsv"
  git -C "$tree" commit -qam weights
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/lib/land.sh"
  printf 'more\n' >>"$tree/lib/heavy.sh"
  local left='tests/a.bats tests/b.bats tests/c.bats tests/e.bats tests/suite.bats'
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && -z "$output" && "$stderr" == *'run the full suite on GitHub'* ]] || fail "$output $stderr"
  grep -Fxq "tests/plan.sh: affected tests left to GitHub: $left" <<<"$stderr" || fail "left: $stderr"
  # A changed test runs whatever it weighs.
  printf 'more\n' >>"$tree/tests/e.bats"
  left='tests/a.bats tests/b.bats tests/c.bats tests/suite.bats'
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && "$output" == tests/e.bats && "$stderr" == *'run the full suite on GitHub'* ]] || fail "changed: $output $stderr"
  grep -Fxq "tests/plan.sh: affected tests left to GitHub: $left" <<<"$stderr" || fail "changed left: $stderr"`);
});

it("locally, a package.json change leaves affected tests, retrace-only and unrecorded ones to GitHub", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  : >"$tree/tests/unrecorded.bats"
  git -C "$tree" add tests/unrecorded.bats
  git -C "$tree" commit -qm unrecorded
  git -C "$tree" branch -qf base
  printf 'lib/land.sh\n' >>"$tree/tests/readers/d.bats.reads"
  printf 'more\n' >>"$tree/docs/config.md"
  printf 'more\n' >>"$tree/package.json"
  local left='tests/b.bats tests/c.bats tests/d.bats tests/plan.test.ts tests/suite.bats tests/unrecorded.bats'
  run --separate-stderr plan --affected base --local
  [[ "$status" == 0 && -z "$output" && "$stderr" == *'run the full suite on GitHub'* ]] || fail "package.json: $output $stderr"
  grep -Fxq "tests/plan.sh: affected tests left to GitHub: $left" <<<"$stderr" || fail "left: $stderr"`);
});

it("a committed change counts, and so do both sides of a rename", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  git -C "$tree" mv lib/land.sh docs/land.md
  git -C "$tree" commit -qm moved
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] \
    || fail "a rename out of lib: $(plan --affected base | paste -sd ' ')"
  git -C "$tree" reset -q --hard base
  printf 'more\n' >>"$tree/docs/guide.md"
  git -C "$tree" commit -qam guide
  [[ "$(plan --affected base)" == tests/suite.bats ]] || fail "a committed doc: $(plan --affected base)"`);
});

it("with no merge base, the local plan names the missing base and runs only suite checks", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  run --separate-stderr plan --affected origin/master --local
  [[ "$status" == 0 && "$output" == tests/suite.bats ]] || fail "status $status: $output"
  [[ "$stderr" == *'no merge base with origin/master'*'only tests/suite.bats'* ]] || fail "$stderr"
  [[ "$stderr" != *'running everything'* && "$stderr" == *'full suite on GitHub'* ]] || fail "$stderr"`);
});

it("with no merge base, the plan is everything and says why", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  run --separate-stderr plan --affected no-such-ref
  [[ "$status" -eq 0 && "$output" == "$(plan)" ]] || fail "status $status: $output"
  [[ -n "$stderr" ]] || fail "the fallback said nothing"`);
});

it("a git that cannot list the change runs everything and says why", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  traced
  printf 'more\n' >>"$tree/docs/guide.md"
  printf 'broken\n' >"$BATS_TEST_TMPDIR/index"
  GIT_INDEX_FILE="$BATS_TEST_TMPDIR/index" run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" ]] || fail "status $status: $output"
  [[ "$stderr" == *"tests/plan.sh: git could not list the change since base"* ]] || fail "wrong fallback: $stderr"`);
});
