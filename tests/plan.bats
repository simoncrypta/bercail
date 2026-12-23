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

@test "branches adding tests merge without a shared map and the merged plan picks both readers" {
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
  [[ "$status" == 0 && "$output" == $'tests/left.bats\ntests/plan.bats\ntests/right.test.ts\ntests/suite.bats' ]] || fail "$output"
  printf 'changed\n' >>"$tree/docs/config.md"
  run plan --affected HEAD
  [[ "$status" == 0 && "$output" == $'tests/b.bats\ntests/d.bats\ntests/left.bats\ntests/right.test.ts\ntests/suite.bats' ]] || fail "$output"
  [[ -f "$tree/tests/readers.tsv" && -z "$(git -C "$tree" ls-files tests/readers.tsv)" ]] || fail "expected an untracked cache"
}

@test "the cache survives a second plan but not an unstaged change to a recording" {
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
  [[ "$status" == 0 && "$output" == $'tests/desk.bats\ntests/suite.bats' ]] || fail "$output"
}

@test "a retrace during planning cannot cache another recording under the original key" {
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
  [[ "$status" == 0 && "$output" == $'tests/desk.bats\ntests/suite.bats' ]] || fail "$output"
}

@test "a second planner cannot replace the first planner's readers before selection" {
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
    [[ "$(<"$TMPDIR/second")" == $'tests/b.bats\ntests/d.bats\ntests/plan.bats\ntests/suite.bats' ]] || fail "second plan did not run"
    [[ "$status" == 0 && "$output" == "$expected" ]] || fail "cache $cache: $output"
  done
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
