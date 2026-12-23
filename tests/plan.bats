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

@test "a retrace runs the planner's tests and the test files whose rows it added or changed, not the copiers" {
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
  [[ "$(plan --affected base)" == $'tests/desk.bats\ntests/new.bats\ntests/plan.bats\ntests/suite.bats' ]] \
    || fail "$(plan --affected base)"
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
  rm "$tree"/tests/readers/*.reads
  run --separate-stderr plan --affected base
  [[ "$status" -eq 0 && "$output" == "$(plan)" && "$stderr" == *"no tests/readers"* ]] || fail "no table: $output $stderr"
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

@test "with no merge base, the local plan names the missing base and runs only suite checks" {
  run --separate-stderr plan --affected origin/master --local
  [[ "$status" == 0 && "$output" == tests/suite.bats ]] || fail "status $status: $output"
  [[ "$stderr" == *'no merge base with origin/master'*'only tests/suite.bats'* ]] || fail "$stderr"
  [[ "$stderr" != *'running everything'* && "$stderr" == *'full suite on GitHub'* ]] || fail "$stderr"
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
