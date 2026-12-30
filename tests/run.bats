#!/usr/bin/env bats
# tests/run.sh without GNU parallel: one bats run per file, side by side.

load test_helper

setup() {
  isolate
  # A copy of the runner in a tree of its own, with the real bats and a vp that
  # passes, so the files it runs are the ones each test writes.
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/tests" "$tree/lib" "$tree/node_modules/.bin"
  cp "$ROOT/tests/run.sh" "$ROOT/tests/plan.sh" "$ROOT/tests/test_helper.bash" "$ROOT/tests/tool_path.sh" "$tree/tests/"
  cp "$ROOT/lib/slots.sh" "$tree/lib/"
  ln -s "$ROOT/tests/slots.ts" "$tree/tests/slots.ts"
  # The queue has its own tests (slots.test.ts): here every run is in it.
  export BERCAIL_TEST_SLOT=none
  ln -s "$ROOT/node_modules/bats/bin/bats" "$tree/node_modules/.bin/bats"
  printf '#!/bin/sh\nexit 0\n' >"$tree/node_modules/.bin/vp"
  chmod +x "$tree/node_modules/.bin/vp"
  # Every command on PATH but GNU parallel, which the CI runner has.
  local dir
  mkdir -p "$BATS_TEST_TMPDIR/path"
  while IFS= read -r -d: dir; do
    [[ -d "$dir" ]] && ln -s "$dir"/* "$BATS_TEST_TMPDIR/path/" 2>/dev/null || true
  done <<<"$PATH:"
  rm -f "$BATS_TEST_TMPDIR/path/parallel"
  export MEET="$BATS_TEST_TMPDIR/meet"
  mkdir -p "$MEET"
}

# The processes a test below leaves, so they do not outlive it.
teardown() {
  local pids
  [[ ! -s "$MEET/pid" ]] || mapfile -t pids <"$MEET/pid"
  [[ -z "${pids[*]:-}" ]] || kill "${pids[@]}" 2>/dev/null || true
  check_unfaked
}

# A file whose one test passes only when the file named OTHER runs alongside it.
# printf, not a heredoc: bats rewrites any line here that starts with @test.
meet_file() {
  local name="$1" other="$2"
  # shellcheck disable=SC2016 # expands when the test runs
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' "@test \"$name meets $other\" {" \
    "  touch \"\$MEET/$name\"" '  for _ in $(seq 300); do' \
    "    [[ -e \"\$MEET/$other\" ]] && return 0" '    sleep 0.1' '  done' '  return 1' '}' \
    >"$tree/tests/$name.bats"
}

@test "run.sh runs the files side by side without GNU parallel" {
  meet_file a b
  meet_file b a
  run env BATS_JOBS=8 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  grep -qx 'ok tests/a.bats' <<<"$output" || fail "no line for a.bats: $output"
  grep -qx '2 tests, 0 failures, 0 skipped' <<<"$output" || fail "no total: $output"
}

@test "run.sh runs a file's tests side by side without GNU parallel" {
  meet_file a b
  meet_file b a
  cat "$tree/tests/b.bats" >>"$tree/tests/a.bats"
  rm "$tree/tests/b.bats"
  meet_file c d
  meet_file d c
  run env BATS_JOBS=8 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  grep -qx '4 tests, 0 failures, 0 skipped' <<<"$output" || fail "no total: $output"
}

@test "run.sh fails the run and shows the failure when one file fails" {
  meet_file a b
  meet_file b a
  printf 'load test_helper\nsetup() { isolate; }\n@test "c fails" {\n  echo the reason\n  false\n}\n' >"$tree/tests/c.bats"
  run env BATS_JOBS=8 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -ne 0 ]] || fail "a failing file passed the run: $output"
  grep -qx 'not ok tests/c.bats' <<<"$output" || fail "no line for c.bats: $output"
  grep -qF 'the reason' <<<"$output" || fail "the failure's output is missing: $output"
  grep -qx '3 tests, 1 failures, 0 skipped' <<<"$output" || fail "no total: $output"
}

@test "run.sh counts a failed teardown_suite as a failed run, not a test" {
  meet_file a b
  meet_file b a
  printf 'setup_suite() { :; }\nteardown_suite() { return 1; }\n' >"$tree/tests/setup_suite.bash"
  run env BATS_JOBS=8 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -ne 0 ]] || fail "a failed teardown_suite passed the run: $output"
  grep -qx '2 tests, 0 failures, 0 skipped' <<<"$output" || fail "wrong total: $output"
}

# bats reads each test file before setup_suite runs, so a GIT_DIR from the
# shell, or a repo above the temp dir, would reach a file's top-level code and
# the git it runs (bercail-m94t).
@test "run.sh starts bats with no GIT_* variable and no repo above it, before any setup runs" {
  local repo="$BATS_TEST_TMPDIR/real"
  git init -q "$repo"
  mkdir "$repo/tmp"
  printf '%s\n' 'load test_helper' 'compgen -e | grep -E "^GIT_" | grep -vx GIT_CEILING_DIRECTORIES >>"$MEET/seen" || true' \
    'git -C "$BATS_RUN_TMPDIR" rev-parse --show-toplevel >>"$MEET/seen" 2>/dev/null || true' \
    'setup() { isolate; }' '@test "top level" { :; }' >"$tree/tests/top.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" TMPDIR="$repo/tmp" GIT_DIR="$repo/.git" GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" \
    bash "$tree/tests/run.sh" tests/top.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ ! -s "$MEET/seen" ]] || fail "the test file saw: $(cat "$MEET/seen")"
}

# Tests once wrote the person's handoff log, herdr-core templates and Shep's
# inbox (bercail-fss). Here the runner's HOME stands for the person's: a test
# reaches it through TEST_REAL_HOME, past its own isolated one.
@test "run.sh fails the run when a test writes the person's state, and names the file" {
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "leaks" {' \
    '  mkdir -p "$TEST_REAL_HOME/.local/state/bercail/shep/inbox"' \
    '  printf "{\"cwd\":\"%s\"}\n" "$HOME" >"$TEST_REAL_HOME/.local/state/bercail/shep/inbox/leak.json"' '}' \
    >"$tree/tests/leak.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/leak.bats
  [[ "$status" -ne 0 ]] || fail "a write to the person's state passed the run: $output"
  grep -qF "$HOME/.local/state/bercail/shep/inbox/leak.json" <<<"$output" || fail "the file is not named: $output"
}

# Shep and other desks write the same folders while the suite runs.
@test "run.sh passes a run while something else writes the person's state" {
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "another desk" {' \
    '  mkdir -p "$TEST_REAL_HOME/.config/herdr-app"' \
    '  printf "{\"cwd\":\"/home/me/Work/a\"}\n" >"$TEST_REAL_HOME/.config/herdr-app/view.json"' '}' \
    >"$tree/tests/other.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/other.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
}

# Another desk's spawn appends to the handoff log during the run; nothing else
# may change it.
@test "run.sh fails the run when a line already in the handoff log changes or the log goes" {
  local log="$HOME/.local/state/bercail/handoffs.jsonl" change
  for change in 'printf "{\"path\":\"/x\"}\n" >"$log"' 'rm "$log"'; do
    mkdir -p "${log%/*}"
    printf '{"path":"/home/me/Work/a"}\n' >"$log"
    printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "rewrites" {' \
      '  log="$TEST_REAL_HOME/.local/state/bercail/handoffs.jsonl"' "  $change" '}' >"$tree/tests/log.bats"
    run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/log.bats
    [[ "$status" -ne 0 ]] || fail "[$change] passed the run: $output"
    grep -qF "$log: lines it had changed or went" <<<"$output" || fail "[$change] the log is not named: $output"
  done
  printf '{"path":"/home/me/Work/a"}\n' >"$log"
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "another spawn" {' \
    '  echo "{\"path\":\"/home/me/Work/b\"}" >>"$TEST_REAL_HOME/.local/state/bercail/handoffs.jsonl"' '}' >"$tree/tests/log.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/log.bats
  [[ "$status" -eq 0 ]] || fail "an appended spawn failed the run: $output"
}

# A proof once overwrote them with its own deploy, which need not name its run.
@test "run.sh fails the run when a herdr-core template changes, whatever it says" {
  mkdir -p "$HOME/.config/herdr-core/templates"
  printf 'old\n' >"$HOME/.config/herdr-core/templates/bstack-judge.md"
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "deploys" {' \
    '  echo new >"$TEST_REAL_HOME/.config/herdr-core/templates/bstack-judge.md"' '}' >"$tree/tests/deploy.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/deploy.bats
  [[ "$status" -ne 0 ]] || fail "an overwritten template passed the run: $output"
  grep -qF "$HOME/.config/herdr-core/templates/bstack-judge.md: changed" <<<"$output" || fail "the template is not named: $output"
}

# A stub a test starts in the background outlives it (trail 111 left 82), and
# one started with no environment still has its working dir in the run.
@test "run.sh fails the run when a test leaves a process running, and names it" {
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "leaves two" {' \
    '  sleep 301 </dev/null >/dev/null 2>&1 3>&- &' '  echo "$!" >>"$MEET/pid"' \
    '  (cd "${BATS_RUN_TMPDIR%/*}" && exec env -i sleep 302 </dev/null >/dev/null 2>&1 3>&-) &' '  echo "$!" >>"$MEET/pid"' '}' \
    >"$tree/tests/stray.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/stray.bats
  local pid pids=()
  mapfile -t pids <"$MEET/pid"
  [[ ${#pids[@]} -eq 2 ]] || fail "the test did not start both: ${pids[*]}"
  [[ "$status" -ne 0 ]] || fail "processes left running passed the run: $output"
  for pid in "${pids[@]}"; do
    grep -qE "^ *$pid sleep( \(stray.bats: leaves two\))?$" <<<"$output" || fail "pid $pid is not named: $output"
  done
}

# A file whose one test leaves its name in $MEET/ran.
ran_file() {
  # shellcheck disable=SC2016 # expands when the test runs
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' "@test \"$1 runs\" {" "  echo $1 >>\"\$MEET/ran\"" '}' \
    >"$tree/tests/$1.bats"
}

# A git tree for --once, which ignores .bercail/ and node_modules/ as the repo does.
git_tree() {
  git -C "$tree" init -q
  printf '.bercail/\nnode_modules/\n' >"$tree/.gitignore"
}

@test "a desk's affected run keeps changed tests local when CI needs the full suite" {
  ran_file suite
  ran_file other
  git_tree
  git -C "$tree" add -A
  git -C "$tree" -c user.name=test -c user.email=test@example.org commit -qm base
  git -C "$tree" update-ref refs/remotes/origin/master HEAD
  ran_file changed
  touch "$tree/tests/new.test.ts" "$tree/package.json"
  printf '#!/bin/sh\necho vp "$@" >>"$MEET/ran"\n' >"$tree/node_modules/.bin/vp"
  local args
  for args in '--affected origin/master' '--once' ''; do
    : >"$MEET/ran"
    # shellcheck disable=SC2086 # the runner's separate arguments
    run env HC_TERMINAL_ID=t1 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" $args
    [[ "$status" -eq 0 && "$output" == *'full suite on GitHub'* ]] || fail "status $status: $output"
    [[ "$(sort "$MEET/ran")" == $'changed\nsuite\nvp test '*" tests/new.test.ts "* ]] || fail "ran: $(cat "$MEET/ran")"
  done
}

@test "run.sh --once skips a tree whose full run passed, and runs once a file changes" {
  ran_file a
  git_tree
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "status $status: $output"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ ! -s "$MEET/ran" ]] || fail "--once ran the suite again on the same tree"
  [[ "$output" == *"already passed on this tree"* ]] || fail "no word on the skip: $output"
  printf '# changed\n' >>"$tree/tests/a.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once skipped a changed tree: $output"
}

@test "run.sh --once runs a tree again after a full run on it failed" {
  ran_file a
  git_tree
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  printf '#!/bin/sh\nexit 1\n' >"$tree/node_modules/.bin/vp"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -ne 0 ]] || fail "a failing vp test passed the run: $output"
  printf '#!/bin/sh\nexit 0\n' >"$tree/node_modules/.bin/vp"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once skipped a tree whose last full run failed: $output"
}

@test "run.sh --once runs a tree that only a partial run passed" {
  ran_file a
  git_tree
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once skipped a tree only tests/a.bats passed on: $output"
}

@test "run.sh --once runs a tree that changed during its full run" {
  ran_file a
  git_tree
  # shellcheck disable=SC2016 # expands when the test runs
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "edits" {' '  echo late >>"$MEET/../tree/late"' '}' \
    >"$tree/tests/edits.bats"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  # Back to the tree the run started on, which it did not test as it was.
  rm "$tree/late"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once skipped a tree that changed during its full run: $output"
}

@test "run.sh --once runs a tree whose tracked file under an ignore pattern changed" {
  ran_file a
  git_tree
  printf '*.db\n' >>"$tree/.gitignore"
  printf 'one\n' >"$tree/kept.db"
  git -C "$tree" add -f kept.db
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  printf 'two\n' >"$tree/kept.db"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once skipped a change to a tracked, ignored file: $output"
}

@test "run.sh --once keeps no record in a tree whose only repo is above it" {
  ran_file a
  local outer="$BATS_TEST_TMPDIR/outer"
  git init -q "$outer"
  printf 'tree/\n' >"$outer/.gitignore"
  mv "$tree" "$outer/tree"
  tree="$outer/tree"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --once
  [[ "$status" -eq 0 && "$(cat "$MEET/ran")" == a ]] || fail "--once took the outer repo's tree for this one: $output"
}

# CI's shards (tests/plan.sh): each runs its own files, and vitest runs alone.
@test "run.sh --shard runs only that shard's files, and --vitest only vp test" {
  ran_file a
  ran_file b
  printf 'tests/a.bats\t10\ntests/b.bats\t1\n' >"$tree/tests/weights.tsv"
  printf '#!/bin/sh\necho vp "$@" >>"$MEET/ran"\n' >"$tree/node_modules/.bin/vp"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --shard 2/2
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$MEET/ran")" == b ]] || fail "shard 2 ran: $(cat "$MEET/ran")"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --vitest
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$MEET/ran")" == "vp test --maxWorkers "* ]] || fail "--vitest ran: $(cat "$MEET/ran")"
}

@test "run.sh --shard runs its .test.ts files with vp test, and a shard with none never calls vp" {
  ran_file a
  ran_file b
  touch "$tree/tests/x.test.ts" "$tree/tests/y.test.ts"
  # Each kind dealt on its own: a to shard 1, b to shard 2, and x and y, at 0,
  # both to shard 1.
  printf 'tests/a.bats\t10\ntests/b.bats\t1\ntests/x.test.ts\t0\ntests/y.test.ts\t0\n' >"$tree/tests/weights.tsv"
  # A vp that logs its arguments.
  printf '#!/bin/sh\necho vp "$@" >>"$MEET/ran"\n' >"$tree/node_modules/.bin/vp"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --shard 2/2
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$MEET/ran")" == b ]] || fail "shard 2 ran: $(cat "$MEET/ran")"
  : >"$MEET/ran"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --shard 1/2
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(head -1 "$MEET/ran")" == a ]] || fail "shard 1 ran: $(cat "$MEET/ran")"
  [[ "$(sed -n 2p "$MEET/ran")" =~ ^vp\ test\ --maxWorkers\ [0-9]+\ tests/x\.test\.ts\ tests/y\.test\.ts\ --reporter ]] ||
    fail "shard 1 ran: $(cat "$MEET/ran")"
}

@test "run.sh --shard weighs a .test.ts file by its cases' times summed, not its wall time" {
  ran_file a
  touch "$tree/tests/x.test.ts" "$tree/tests/y.test.ts"
  # x's three cases ran side by side: 1, 0.5 and 0.25 s in 1.2 s of wall time, one
  # named over two lines. y's one case was skipped.
  cat >"$tree/node_modules/.bin/vp" <<'EOF'
#!/bin/sh
for a; do
  case "$a" in
    --outputFile.junit=*) cat >"${a#*=}" <<'XML' ;;
<testsuites name="vitest tests" tests="4" time="1.3">
    <testsuite name="tests/x.test.ts" tests="3" time="1.23456">
        <testcase classname="tests/x.test.ts" name="one &quot;a&quot;" time="1.0">
        </testcase>
        <testcase classname="tests/x.test.ts" name="two" time="0.5">
        </testcase>
        <testcase classname="tests/x.test.ts" name="three, over
two lines" time="0.25">
        </testcase>
    </testsuite>
    <testsuite name="tests/y.test.ts" tests="1" time="0.01">
        <testcase classname="tests/y.test.ts" name="skipped" time="0">
            <skipped/>
        </testcase>
    </testsuite>
</testsuites>
XML
  esac
done
EOF
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --shard 1/1
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(grep '^weight ' <<<"$output")" == $'weight tests/x.test.ts\t1.750\nweight tests/y.test.ts\t0.000' ]] ||
    fail "weight lines: $(grep '^weight ' <<<"$output")"
}

# Bats sources a file it is named as bash, so a .test.ts file's first import
# ran ImageMagick's on the person's desktop (bercail-qf0r8). Here one logs the call.
import_stand_in() {
  rm -f "$BATS_TEST_TMPDIR/path/import"
  printf '#!/bin/sh\necho import "$@" >>"$MEET/ran"\n' >"$BATS_TEST_TMPDIR/path/import"
  chmod +x "$BATS_TEST_TMPDIR/path/import"
  printf 'import { it } from "vite-plus/test";\n' >"$tree/tests/x.test.ts"
}

@test "run.sh gives a named .test.ts file to vp test and never to bats" {
  import_stand_in
  ran_file a
  printf '#!/bin/sh\necho vp "$@" >>"$MEET/ran"\n' >"$tree/node_modules/.bin/vp"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/x.test.ts
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$MEET/ran")" =~ ^vp\ test\ --maxWorkers\ [0-9]+\ tests/x\.test\.ts\ --reporter[^$'\n']*$ ]] ||
    fail "it ran: $(cat "$MEET/ran")"
}

@test "run.sh runs a .bats and a .test.ts file named together, and weighs both" {
  import_stand_in
  ran_file a
  ran_file b
  cat >"$tree/node_modules/.bin/vp" <<'EOF'
#!/bin/sh
echo vp >>"$MEET/ran"
for a; do
  case "$a" in
    --outputFile.junit=*) printf '%s\n' '<testsuite name="tests/x.test.ts" tests="1" time="1">' \
      '<testcase classname="tests/x.test.ts" name="one" time="0.5">' >"${a#*=}" ;;
  esac
done
EOF
  # Only the run with GNU parallel weighs .bats files; one job never calls it.
  ln -s /bin/false "$BATS_TEST_TMPDIR/path/parallel"
  run env BATS_JOBS=1 PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/x.test.ts tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$MEET/ran")" == $'a\nvp' ]] || fail "it ran: $(cat "$MEET/ran")"
  grep -qE $'^weight tests/a.bats\t[0-9.]+$' <<<"$output" || fail "no weight for a.bats: $output"
  grep -qx $'weight tests/x.test.ts\t0.500' <<<"$output" || fail "no weight for x.test.ts: $output"
}

# Both run outside a job, with no bin/bercail in the tree: one that enters the
# queue exits 127.
@test "run.sh refuses a file that is neither .bats nor .test.ts before it queues" {
  import_stand_in
  ran_file a
  cp "$tree/tests/x.test.ts" "$tree/tests/x_live.ts"
  run env -u BERCAIL_TEST_SLOT PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/a.bats tests/x_live.ts
  [[ "$status" -eq 2 && "$output" == *"tests/x_live.ts is neither"* ]] || fail "status $status: $output"
  [[ ! -e "$MEET/ran" ]] || fail "it ran: $(cat "$MEET/ran")"
}

@test "run.sh refuses a bats option beside a .test.ts file before it queues" {
  import_stand_in
  run env -u BERCAIL_TEST_SLOT PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" -f runs tests/x.test.ts
  [[ "$status" -eq 2 && "$output" == *"-f is not a file"*"vp test -t"* ]] || fail "status $status: $output"
  [[ ! -e "$MEET/ran" ]] || fail "it ran: $(cat "$MEET/ran")"
}

# A vp whose pack writes a bundle where -d says, or fails with VP_PACK_FAILS set.
packing_vp() {
  mkdir -p "$tree/src"
  : >"$tree/src/main.ts"
  cat >"$tree/node_modules/.bin/vp" <<'SH'
#!/bin/sh
[ "$1" = pack ] || exit 0
[ -z "$VP_PACK_FAILS" ] || { echo "pack: no such entry" >&2; exit 1; }
while [ "$1" != -d ]; do shift; done
mkdir -p "$2" && echo bundle >"$2/main.mjs"
SH
}

@test "run.sh packs the checkout's src and gives its tests the bundle and whose it is" {
  packing_vp
  # shellcheck disable=SC2016 # expands when the test runs
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "sees the bundle" {' \
    '  [[ "$(cat "$TESTS_BUNDLE")" == bundle && "$TESTS_BUNDLE_OF" == "$WANT" ]]' '}' >"$tree/tests/a.bats"
  run env WANT="$tree" PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
}

@test "run.sh runs its tests without a bundle of this checkout when vp pack fails, and says so" {
  packing_vp
  # shellcheck disable=SC2016 # expands when the test runs
  printf '%s\n' 'load test_helper' 'setup() { isolate; }' '@test "sees no bundle of this checkout" {' \
    '  [[ "${TESTS_BUNDLE_OF:-}" != "$WANT" ]]' '}' >"$tree/tests/a.bats"
  run env VP_PACK_FAILS=1 WANT="$tree" PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  grep -qF 'vp pack failed, so the tests run src/main.ts' <<<"$output" || fail "no word of the failed pack: $output"
  grep -qF 'pack: no such entry' <<<"$output" || fail "the pack's error is missing: $output"
}

@test "run.sh --shard with nothing to run passes, and still fails a process left running" {
  ran_file a
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --shard 2/2
  [[ "$status" -eq 0 ]] || fail "an empty shard failed: $output"
  [[ "$output" == *"--shard 2/2 runs 0 .bats files"* ]] || fail "no word on what it runs: $output"
  [[ ! -e "$MEET/ran" ]] || fail "an empty shard ran: $(cat "$MEET/ran")"
  # The canary looks at what the run's own processes left, a test or not.
  printf '#!/bin/sh\nsleep 303 </dev/null >/dev/null 2>&1 &\necho $! >>"$MEET/pid"\n' >"$tree/node_modules/.bin/vp"
  run env PATH="$BATS_TEST_TMPDIR/path" bash "$tree/tests/run.sh" --vitest
  [[ "$status" -ne 0 ]] || fail "a process left by vp test passed the run: $output"
  grep -qE "^ *$(cat "$MEET/pid") sleep \(run.bats: run.sh --shard with nothing to run" <<<"$output" \
    || fail "the process and the test that left it are not named: $output"
}
