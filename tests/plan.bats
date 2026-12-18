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

@test "a docs change runs its readers and the smoke file; a doc no test reads runs only the smoke file" {
  printf 'more\n' >>"$tree/docs/config.md"
  printf 'more\n' >>"$tree/docs/guide.md"
  [[ "$(plan --affected base)" == $'tests/layout_config.bats\ntests/suite.bats\nvitest' ]] \
    || fail "docs: $(plan --affected base)"
  git -C "$tree" checkout -q -- docs/config.md
  [[ "$(plan --affected base)" == tests/suite.bats ]] || fail "guide only: $(plan --affected base)"
}

@test "changed unit tests run themselves alongside the smoke test" {
  printf 'more\n' >>"$tree/tests/a.bats"
  touch "$tree/tests/new.bats" "$tree/tests/foo.test.ts"
  [[ "$(plan --affected base)" == $'tests/a.bats\ntests/new.bats\ntests/suite.bats\nvitest' ]]
}

@test "production changes include indirect readers, even when none of their tests changed" {
  mkdir -p "$tree/skills/handoff/scripts"
  touch "$tree/skills/handoff/scripts/handoff-spawn"
  [[ "$(plan --affected base)" == $'tests/bstack.bats\ntests/handoff_beads.bats\ntests/handoff_spawn.bats\ntests/skills_deploy.bats\ntests/suite.bats\ntests/usage_limit_reason.bats\ntests/worktrunk_live.bats' ]]
}

@test "an unmapped change, a shared fixture, or a removed test runs everything" {
  local path
  # help.sh also supplies installation and upgrade summaries, not just help.
  for path in lib/land.sh lib/help.sh tests/test_helper.bash; do
    printf 'more\n' >>"$tree/$path"
    [[ "$(plan --affected base)" == "$(plan)" ]] || fail "$path did not run everything"
    rm "$tree/$path"
    git -C "$tree" restore .
  done
  rm "$tree/tests/a.bats"
  [[ "$(plan --affected base)" == "$(plan)" ]]
}

@test "a committed change counts, and so do both sides of a rename" {
  git -C "$tree" mv lib/land.sh docs/land.md
  git -C "$tree" commit -qm moved
  [[ "$(plan --affected base)" == "$(plan)" ]] || fail "a rename out of lib: $(plan --affected base | paste -sd ' ')"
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
