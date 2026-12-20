#!/usr/bin/env bats
# tests/trace.sh: the sidecars of what each test file opened. An inotifywait
# stand-in names its output file, and the tree's tests/run.sh stand-in "opens"
# what tests/<name>.reads lists by writing those paths there.

setup() {
  load test_helper
  bats_require_minimum_version 1.5.0
  isolate
  need git
  tree="$BATS_TEST_TMPDIR/tree"
  readers="$tree/tests/readers"
  git_init "$tree"
  mkdir -p "$tree/tests" "$tree/lib" "$tree/docs"
  cp "$ROOT/tests/trace.sh" "$tree/tests/"
  cp "$ROOT/lib/slots.sh" "$ROOT/lib/toml.sh" "$tree/lib/"
  printf 'x\n' >"$tree/lib/a.sh"
  printf 'x\n' >"$tree/lib/b.sh"
  printf 'x\n' >"$tree/docs/x.md"
  : >"$tree/tests/a.bats"
  : >"$tree/tests/b.bats"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'name="${1#tests/}"' 'name="${name%.bats}"' \
    'while IFS= read -r p; do printf "%s/%s\n" "$PWD" "$p"; done <"tests/$name.reads" >>"$(cat "$MEET/opens")"' \
    '[[ ! -e "$MEET/fail.$name" ]] || exit 1' '[[ ! -e "$MEET/touch.$name" ]] || touch new-file' >"$tree/tests/run.sh"
  printf 'tests/a.bats\n' >"$tree/tests/a.reads"
  printf 'tests/b.bats\n' >"$tree/tests/b.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm tree
  export MEET="$BATS_TEST_TMPDIR/meet"
  mkdir -p "$MEET"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' '[[ ! -e "$MEET/dead" ]] || exit 1' \
    'while (($#)); do [[ "$1" != -o ]] || printf "%s\n" "$2" >"$MEET/opens"; shift; done' \
    'echo "Watches established." >&2' '[[ ! -e "$MEET/short" ]] || exit 0' 'exec sleep 300' \
    >"$BATS_TEST_TMPDIR/bin/inotifywait"
  chmod +x "$BATS_TEST_TMPDIR/bin/inotifywait"
  export BERCAIL_TEST_SLOT=none PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

trace() {
  run --separate-stderr bash "$tree/tests/trace.sh" "$@"
}

# Compare every sidecar, including any that should have been dropped.
assert_readers() {
  local sidecar name actual
  actual="$(for sidecar in "$readers"/*.reads; do
    [[ -f "$sidecar" ]] || continue
    name="${sidecar##*/}"
    printf 'tests/%s\t' "${name%.reads}"
    cat "$sidecar"
  done)"
  [[ "$actual" == "$1" ]] || fail "sidecars: $actual"
}

@test "trace.sh writes the tracked paths each test file opened, and * for one that opened most of the tree" {
  mkdir -p "$tree/node_modules/.bin"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'exec bash tests/run.sh "$3"' >"$tree/node_modules/.bin/vp"
  chmod +x "$tree/node_modules/.bin/vp"
  : >"$tree/tests/a.test.ts"
  printf '%s\n' tests/a.test.ts lib/b.sh >"$tree/tests/a.test.ts.reads"
  git -C "$tree" add tests/a.test.ts tests/a.test.ts.reads
  mkdir "$readers"
  printf 'old\n' >"$readers/b.bats.reads"
  git -C "$tree" add tests/readers
  printf '%s\n' lib/a.sh untracked.txt tests/readers/b.bats.reads lib/a.sh >>"$tree/tests/a.reads"
  git -C "$tree" ls-files >"$tree/tests/b.reads"
  git -C "$tree" commit -qam reads
  trace
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  assert_readers $'tests/a.bats\tlib/a.sh tests/a.bats\ntests/a.test.ts\tlib/b.sh tests/a.test.ts\ntests/b.bats\t*'
  [[ ! -e "$tree/tests/readers.tsv" ]] || fail "wrote the planner cache"
}

@test "trace.sh replaces the sidecars it traced, once each, keeps the others, and drops those of test files that are gone" {
  mkdir "$readers"
  printf 'old\n' >"$readers/a.bats.reads"
  printf 'lib/b.sh\n' >"$readers/b.bats.reads"
  printf 'lib/a.sh\n' >"$readers/gone.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  trace tests/a.bats tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  [[ "$(grep -c '^tests/a\.bats' <<<"$output")" -eq 1 ]] || fail "traced more than once: $output"
  assert_readers $'tests/a.bats\ttests/a.bats\ntests/b.bats\tlib/b.sh'
}

@test "a test file that fails keeps its old sidecar, and trace.sh names it and fails" {
  mkdir "$readers"
  printf 'old\n' >"$readers/a.bats.reads"
  printf 'old\n' >"$readers/b.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  touch "$MEET/fail.a"
  trace tests/a.bats tests/b.bats
  [[ "$status" -eq 1 ]] || fail "status $status: $output $stderr"
  [[ "$stderr" == *"bash tests/trace.sh tests/a.bats"* ]] || fail "not named: $stderr"
  assert_readers $'tests/a.bats\told\ntests/b.bats\ttests/b.bats'
}

@test "a trace whose watcher died before or during the test, or that lacks the test file itself, fails and keeps the old sidecar" {
  mkdir "$readers"
  printf 'old\n' >"$readers/a.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  touch "$MEET/dead"
  trace tests/a.bats
  [[ "$status" -eq 1 && "$stderr" == *"bash tests/trace.sh tests/a.bats"* ]] || fail "dead: status $status: $stderr"
  rm "$MEET/dead"
  touch "$MEET/short"
  trace tests/a.bats
  [[ "$status" -eq 1 ]] || fail "stopped during the test: status $status: $stderr"
  rm "$MEET/short"
  : >"$tree/tests/a.reads"
  git -C "$tree" commit -qam empty
  trace tests/a.bats
  [[ "$status" -eq 1 ]] || fail "no self: status $status: $stderr"
  assert_readers $'tests/a.bats\told'
}

@test "trace.sh accepts only test files in tests/ and requires sidecars for a partial trace, even with a planner cache" {
  mkdir "$readers"
  printf 'tests/a.bats\tlib/b.sh\n' >"$tree/tests/readers.tsv"
  trace ./tests/a.bats
  [[ "$status" -eq 2 && "$stderr" == *"not a test file"* ]] || fail "status $status: $stderr"
  trace tests/a.bats
  [[ "$status" -eq 2 && "$stderr" == *"record every file first"* ]] || fail "no sidecars: status $status: $stderr"
}

@test "a retrace lists paths known from other sidecars but leaves new paths out" {
  mkdir "$readers"
  printf 'lib/a.sh tests/a.bats\n' >"$readers/a.bats.reads"
  printf 'tests/b.bats\n' >"$readers/b.bats.reads"
  printf '%s\n' lib/a.sh lib/b.sh >>"$tree/tests/b.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  trace tests/b.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  assert_readers $'tests/a.bats\tlib/a.sh tests/a.bats\ntests/b.bats\tlib/a.sh tests/b.bats'
}

@test "trace.sh writes nothing when the checkout changed during the recording" {
  touch "$MEET/touch.a"
  trace
  [[ "$status" -eq 1 && "$stderr" == *"checkout changed"* ]] || fail "status $status: $output $stderr"
  [[ ! -e "$readers" ]] || fail "wrote sidecars"
  [[ ! -e "$tree/tests/readers.tsv" ]] || fail "wrote the planner cache"
}
