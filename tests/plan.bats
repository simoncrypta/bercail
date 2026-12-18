#!/usr/bin/env bats
# tests/plan.sh: what CI's shards run, and what a branch's change needs.

setup() {
  load test_helper
  bats_require_minimum_version 1.5.0
  isolate
  need git
  # A tree of its own: the planner, a weights table, and .bats files to deal.
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/tests" "$tree/docs" "$tree/lib"
  cp "$ROOT/tests/plan.sh" "$tree/tests/"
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

@test "the shards of the real suite are disjoint, and together are every .bats file and every file vp test runs" {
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
    ((${#specs[@]} == 0)) || (cd "$ROOT" && node_modules/.bin/vp test list --filesOnly "${specs[@]}")
  done | sort >"$BATS_TEST_TMPDIR/ran"
  grep '\.test\.ts$' "$BATS_TEST_TMPDIR/suite" | diff - "$BATS_TEST_TMPDIR/ran" || fail "the shards' vp test runs do not run each file once"
}

@test "a shard takes the longest file left while it has the least, and a file the table lacks counts as its mean" {
  # Longest first: a 100, b 60, the six the table lacks at their mean 55 each
  # by name, c 50, d 10. Each shard lists its files in the order it took them.
  [[ "$(plan --shard 1/2 | paste -sd ' ')" == "tests/a.bats tests/e.bats tests/review_pr.bats tests/suite.bats tests/d.bats" ]] \
    || fail "shard 1: $(plan --shard 1/2 | paste -sd ' ')"
  [[ "$(plan --shard 2/2 | paste -sd ' ')" == "tests/b.bats tests/desk.bats tests/layout_config.bats tests/spaces.bats tests/c.bats" ]] \
    || fail "shard 2: $(plan --shard 2/2 | paste -sd ' ')"
  rm "$tree/tests/weights.tsv"
  [[ "$( (plan --shard 1/2; plan --shard 2/2) | wc -l)" == 10 ]] || fail "without a table the files were not all dealt"
}

@test "a shard deals the .test.ts files in place of vitest, apart from the .bats files, so each shard gets its share of both" {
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
  plan | grep -qx vitest || fail "the whole suite has no vitest"
}

@test "a shard out of range, or a shard with --vitest, is refused" {
  local bad
  for bad in 0/8 9/8 1 a/b; do
    run plan --shard "$bad"
    [[ "$status" -eq 2 && "$output" == *"--shard takes I/N"* ]] || fail "$bad: $status $output"
  done
  run plan --shard 1/2 --vitest
  [[ "$status" -eq 2 ]] || fail "--shard with --vitest: $status $output"
}

# A recorded table for the tree, committed into base: a and b opened
# lib/land.sh, b also the npm and CI files, b and d the docs, c copied the
# whole tree, e is heavy, plan the weights, gone is a test file since removed,
# and the others opened only their own files.
traced() {
  printf '%s\n' $'tests/a.bats\tlib/land.sh tests/a.bats' $'tests/b.bats\t.github/ci.yml docs/config.md lib/land.sh package-lock.json package.json' \
    $'tests/c.bats\t*' $'tests/d.bats\tdocs/config.md' $'tests/desk.bats\ttests/desk.bats' \
    $'tests/e.bats\tlib/heavy.sh' $'tests/layout_config.bats\ttests/layout_config.bats' \
    $'tests/plan.bats\ttests/plan.sh tests/weights.tsv' $'tests/review_pr.bats\ttests/review_pr.bats' \
    $'tests/gone.bats\tlib/land.sh' \
    $'tests/spaces.bats\ttests/spaces.bats' $'tests/suite.bats\ttests/suite.bats' >"$tree/tests/readers.tsv"
  local f
  for f in a b c d desk layout_config plan review_pr spaces suite; do printf 'tests/%s.bats\t10\n' "$f"; done \
    >"$tree/tests/weights.tsv"
  printf 'tests/e.bats\t2000\n' >>"$tree/tests/weights.tsv"
  printf 'x\n' >"$tree/lib/heavy.sh"
  : >"$tree/tests/plan.bats"
  git -C "$tree" add -A
  git -C "$tree" commit -qm traced
  git -C "$tree" branch -qf base
}

@test "a changed path runs the test files that opened it, the whole-tree copiers and the smoke file" {
  traced
  printf 'more\n' >>"$tree/lib/land.sh"
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"
}

@test "a doc runs only the test files that opened it, not the copiers, and one no test opened only the smoke file" {
  traced
  printf 'more\n' >>"$tree/docs/config.md"
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base)" == $'tests/b.bats\ntests/d.bats\ntests/suite.bats' ]] || fail "docs: $(plan --affected base)"
  git -C "$tree" checkout -q -- docs/config.md
  [[ "$(plan --affected base)" == tests/suite.bats ]] || fail "guide only: $(plan --affected base)"
}

@test "changed test files run themselves, and one the table has no row for runs on every change" {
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
    || fail "untraced: $(plan --affected base)"
}

@test "a change to the shard weights runs the tests that read them" {
  traced
  printf 'tests/desk.bats\t5\n' >>"$tree/tests/weights.tsv"
  [[ "$(plan --affected base)" == $'tests/c.bats\ntests/plan.bats\ntests/suite.bats' ]] || fail "$(plan --affected base)"
}

# A desk that adds or moves a test file retraces it, as docs/development.md asks.
@test "a retrace runs the planner's tests and the test files whose rows it added or changed, not the copiers" {
  traced
  # new.bats is in the base with no row yet; the retrace gives it one, and a
  # new row for desk.bats, in a commit of their own, as CI plans them.
  : >"$tree/tests/new.bats"
  git -C "$tree" add -A
  git -C "$tree" commit -qm new
  git -C "$tree" branch -qf base
  sed -i 's|^tests/desk.bats\t.*|tests/desk.bats\ttests/desk.bats lib/land.sh|' "$tree/tests/readers.tsv"
  printf 'tests/new.bats\ttests/new.bats\n' >>"$tree/tests/readers.tsv"
  git -C "$tree" commit -qam retrace
  [[ "$(plan --affected base)" == $'tests/desk.bats\ntests/new.bats\ntests/plan.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"
}

@test "--smoke adds the smoke files to a selection, and is only for --affected" {
  traced
  printf '# bats file_tags=smoke\n' >"$tree/tests/spaces.bats"
  git -C "$tree" commit -qam smoke
  git -C "$tree" branch -qf base
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base --smoke)" == $'tests/spaces.bats\ntests/suite.bats' ]] || fail "$(plan --affected base --smoke)"
  printf 'more\n' >>"$tree/lib/help.sh"
  [[ "$(plan --affected base --smoke)" == "$(plan)" ]] || fail "everything: $(plan --affected base --smoke)"
  run plan --smoke
  [[ "$status" -eq 2 ]] || fail "--smoke alone: status $status: $output"
}

@test "a selection heavier than a quarter of the weights runs everything, a file they lack weighing their mean" {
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
  [[ "$(plan --affected base)" == "$(plan)" ]] || fail "unweighed: $(plan --affected base)"
}

@test "a path no row lists, a removed test, the npm packages, CI's files or no table runs everything" {
  local path
  traced
  # vp test runs no .test.ts file below tests/.
  mkdir -p "$tree/tests/sub" "$tree/.github"
  for path in lib/help.sh tests/test_helper.bash tests/sub/x.test.ts package.json package-lock.json .github/ci.yml; do
    printf 'more\n' >>"$tree/$path"
    run --separate-stderr plan --affected base
    [[ "$output" == "$(plan)" ]] || fail "$path did not run everything"
    # The CI log says why.
    [[ "$stderr" == "tests/plan.sh: running everything: $path "* ]] || fail "$path: no reason: $stderr"
    rm "$tree/$path"
    git -C "$tree" restore .
  done
  rm "$tree/tests/a.bats"
  run --separate-stderr plan --affected base
  [[ "$output" == "$(plan)" && "$stderr" == *"tests/a.bats is gone"* ]] || fail "a removed test: $stderr"
  git -C "$tree" restore .
  rm "$tree/tests/readers.tsv"
  run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" && "$stderr" == *"no tests/readers.tsv"* ]] || fail "no table: $output $stderr"
  git -C "$tree" restore .
  rm "$tree/tests/weights.tsv"
  run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" && "$stderr" == *"tests/weights.tsv"* ]] || fail "no weights: $output $stderr"
}

@test "a committed change counts, and so do both sides of a rename" {
  traced
  git -C "$tree" mv lib/land.sh docs/land.md
  git -C "$tree" commit -qm moved
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/b.bats\ntests/c.bats\ntests/suite.bats' ]] \
    || fail "a rename out of lib: $(plan --affected base | paste -sd ' ')"
  git -C "$tree" reset -q --hard base
  printf 'more\n' >>"$tree/docs/guide.md"
  git -C "$tree" commit -qam guide
  [[ "$(plan --affected base)" == tests/suite.bats ]] || fail "a committed doc: $(plan --affected base)"
}

@test "with no merge base, the plan is everything and says why" {
  run --separate-stderr plan --affected no-such-ref
  [[ "$status" -eq 0 && "$output" == "$(plan)" ]] || fail "status $status: $output"
  [[ -n "$stderr" ]] || fail "the fallback said nothing"
}

@test "a git that cannot list the change runs everything and says why" {
  printf 'more\n' >>"$tree/docs/guide.md"
  printf 'broken\n' >"$BATS_TEST_TMPDIR/index"
  GIT_INDEX_FILE="$BATS_TEST_TMPDIR/index" run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" ]] || fail "status $status: $output"
  [[ -n "$stderr" ]] || fail "the fallback said nothing"
}
