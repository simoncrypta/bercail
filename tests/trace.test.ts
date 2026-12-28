// tests/trace.sh: the sidecars of what each test file opened. An inotifywait
// stand-in names its output file, and the tree's tests/run.sh stand-in "opens"
// what tests/<name>.reads lists by writing those paths there.
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  need(ctx, "git");
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash" # git_init and fail

# Bats run --separate-stderr: a fresh file for each read. A substitution
# drops trailing newlines on stdout; read trims IFS whitespace on stderr.
run() {
  shift # --separate-stderr, trace's only flag
  local bats_run_separate_stderr_file
  bats_run_separate_stderr_file="$(mktemp "$BATS_TEST_TMPDIR/separate-stderr-XXXXXX")"
  output="$(set +eET; "$@" 2>>"$bats_run_separate_stderr_file")" && status=0 || status=$?
  read -d '' -r stderr <"$bats_run_separate_stderr_file" || true
}

setup() {
  tree="$BATS_TEST_TMPDIR/tree"
  readers="$tree/tests/readers"
  git_init "$tree"
  mkdir -p "$tree/tests" "$tree/lib" "$tree/docs"
  cp "$ROOT/tests/trace.sh" "$tree/tests/"
  cp "$ROOT/lib/slots.sh" "$tree/lib/"
  printf 'x\n' >"$tree/lib/a.sh"
  printf 'x\n' >"$tree/lib/b.sh"
  printf 'x\n' >"$tree/docs/x.md"
  : >"$tree/tests/a.bats"
  : >"$tree/tests/b.bats"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'name="${"${1#tests/}"}"' 'name="${"${name%.bats}"}"' \
    'while IFS= read -r p; do printf "%s/%s\n" "$PWD" "$p"; done <"tests/$name.reads" >>"$(cat "$MEET/opens")"' \
    '[[ ! -e "$MEET/other" ]] || grep -F "$(cat "$MEET/watched")/" "$MEET/other" >>"$(cat "$MEET/opens")" || true' \
    'if [[ -e "$MEET/short" ]]; then' \
    '  read -r watcher <"$MEET/watcher" && kill "$watcher" || exit 1' \
    '  timeout 10 tail --pid="$watcher" -f -s 0.01 /dev/null || exit 1' \
    '  touch "$MEET/stopped"' \
    'fi' \
    '[[ ! -e "$MEET/fail.$name" ]] || exit 1' '[[ ! -e "$MEET/touch.$name" ]] || touch new-file' >"$tree/tests/run.sh"
  printf 'tests/a.bats\n' >"$tree/tests/a.reads"
  printf 'tests/b.bats\n' >"$tree/tests/b.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm tree
  export MEET="$BATS_TEST_TMPDIR/meet"
  mkdir -p "$MEET"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' '[[ ! -e "$MEET/dead" ]] || exit 1' \
    'printf "%s\n" "${"${!#}"}" >"$MEET/watched"' \
    'while (($#)); do [[ "$1" != -o ]] || printf "%s\n" "$2" >"$MEET/opens"; shift; done' \
    'echo $$ >"$MEET/watcher"' 'echo "Watches established." >&2' 'exec sleep 300' \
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
    name="${"${sidecar##*/}"}"
    printf 'tests/%s\t' "${"${name%.reads}"}"
    cat "$sidecar"
  done)"
  [[ "$actual" == "$1" ]] || fail "sidecars: $actual"
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`trace_case() {${body}\n}\ntrace_case`);
}

it("trace.sh writes the tracked paths each test file opened, and * for one that opened most of the tree", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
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
  [[ ! -e "$tree/tests/readers.tsv" ]] || fail "wrote the planner cache"`);
});

it("trace.sh skips packing for the traced Bats run but not a runner started by a test", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir -p "$readers" "$tree/src" "$tree/node_modules/.bin"
  touch "$readers/a.bats.reads" "$tree/src/main.ts"
  cp "$ROOT/tests/run.sh" "$tree/tests/"
  printf '%s\n' '#!/bin/sh' 'echo 1' >"$BATS_TEST_TMPDIR/bin/node" # slots.ts count
  printf '%s\n' '#!/bin/sh' 'echo "$1" >>"$MEET/ran"' >"$tree/node_modules/.bin/vp"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "$PWD/tests/a.bats" >>"$(cat "$MEET/opens")"' \
    'echo bats >>"$MEET/ran"' '[[ "$*" != *tests/a.bats* ]] || bash tests/run.sh tests/b.bats' >"$tree/node_modules/.bin/bats"
  chmod +x "$tree/node_modules/.bin/"*
  trace tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  [[ "$(cat "$MEET/ran")" == $'bats\npack\nbats' ]] || fail "ran: $(cat "$MEET/ran")"`);
});

it("trace.sh replaces the sidecars it traced, once each, keeps the others, and drops those of test files that are gone", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir "$readers"
  printf 'old\n' >"$readers/a.bats.reads"
  printf 'lib/b.sh\n' >"$readers/b.bats.reads"
  printf 'lib/a.sh\n' >"$readers/gone.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  trace tests/a.bats tests/a.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  [[ "$(grep -c '^tests/a\.bats' <<<"$output")" -eq 1 ]] || fail "traced more than once: $output"
  assert_readers $'tests/a.bats\ttests/a.bats\ntests/b.bats\tlib/b.sh'`);
});

it("a test file that fails keeps its old sidecar, and trace.sh names it and fails", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir "$readers"
  printf 'old\n' >"$readers/a.bats.reads"
  printf 'old\n' >"$readers/b.bats.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  touch "$MEET/fail.a"
  trace tests/a.bats tests/b.bats
  [[ "$status" -eq 1 ]] || fail "status $status: $output $stderr"
  [[ "$stderr" == *"bash tests/trace.sh tests/a.bats"* ]] || fail "not named: $stderr"
  assert_readers $'tests/a.bats\told\ntests/b.bats\ttests/b.bats'`);
});

it("a trace whose watcher died before or during the test, or that lacks the test file itself, fails and keeps the old sidecar", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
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
  [[ -e "$MEET/stopped" ]] || fail "runner did not stop the watcher: $stderr"
  [[ "$status" -eq 1 ]] || fail "stopped during the test: status $status: $stderr"
  rm "$MEET/short"
  : >"$tree/tests/a.reads"
  git -C "$tree" commit -qam empty
  trace tests/a.bats
  [[ "$status" -eq 1 ]] || fail "no self: status $status: $stderr"
  assert_readers $'tests/a.bats\told'`);
});

it("trace.sh accepts only test files in tests/ and requires sidecars for a partial trace, even with a planner cache", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir "$readers"
  printf 'tests/a.bats\tlib/b.sh\n' >"$tree/tests/readers.tsv"
  trace ./tests/a.bats
  [[ "$status" -eq 2 && "$stderr" == *"not a test file"* ]] || fail "status $status: $stderr"
  trace tests/a.bats
  [[ "$status" -eq 2 && "$stderr" == *"record every file first"* ]] || fail "no sidecars: status $status: $stderr"`);
});

it("a retrace lists paths known from other sidecars but leaves new paths out", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir "$readers"
  printf 'lib/a.sh tests/a.bats\n' >"$readers/a.bats.reads"
  printf 'tests/b.bats\n' >"$readers/b.bats.reads"
  printf '%s\n' lib/a.sh lib/b.sh >>"$tree/tests/b.reads"
  git -C "$tree" add -A
  git -C "$tree" commit -qm table
  trace tests/b.bats
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  assert_readers $'tests/a.bats\tlib/a.sh tests/a.bats\ntests/b.bats\tlib/a.sh tests/b.bats'`);
});

it("a retrace records a new TypeScript helper beside the tests but not a nested fixture", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  mkdir -p "$readers" "$tree/tests/fixtures" "$tree/node_modules/.bin"
  printf '%s\n' '#!/usr/bin/env bash' 'exec bash tests/run.sh "$3"' >"$tree/node_modules/.bin/vp"
  chmod +x "$tree/node_modules/.bin/vp"
  printf 'tests/a.test.ts\n' >"$readers/a.test.ts.reads"
  printf 'import "./helper.ts"; import "./fixtures/input.ts";\n' >"$tree/tests/a.test.ts"
  touch "$tree/tests/helper.ts" "$tree/tests/setup.ts" "$tree/tests/fixtures/input.ts"
  printf '%s\n' tests/a.test.ts tests/helper.ts tests/setup.ts tests/fixtures/input.ts >"$tree/tests/a.test.ts.reads"
  git -C "$tree" add -A
  trace tests/a.test.ts
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  assert_readers $'tests/a.test.ts\ttests/a.test.ts tests/helper.ts'`);
});

it("trace.sh writes nothing when the checkout changed during the recording", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  touch "$MEET/touch.a"
  trace
  [[ "$status" -eq 1 && "$stderr" == *"checkout changed"* ]] || fail "status $status: $output $stderr"
  [[ ! -e "$readers" ]] || fail "wrote sidecars"
  [[ ! -e "$tree/tests/readers.tsv" ]] || fail "wrote the planner cache"`);
});

it("trace.sh leaves out what another process opens in the checkout during the recording", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  printf '%s\n' lib/a.sh >>"$tree/tests/a.reads"
  git -C "$tree" commit -qam reads
  # The stand-in reports these opens only when it watches the folder they are in.
  printf '%s\n' "$tree/lib/b.sh" "$tree/docs/x.md" >"$MEET/other"
  trace
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  assert_readers $'tests/a.bats\tlib/a.sh tests/a.bats\ntests/b.bats\ttests/b.bats'`);
});

it("trace.sh gives the test the checkout as it is: its branch, tags, and staged, unstaged, new and ignored files", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  git -C "$tree" tag v1
  git -C "$tree" worktree add -q -b desk "$BATS_TEST_TMPDIR/desk"
  tree="$BATS_TEST_TMPDIR/desk" readers="$BATS_TEST_TMPDIR/desk/tests/readers"
  printf 'ignored\n' >"$tree/.gitignore"
  printf 'staged\n' >"$tree/lib/a.sh"
  git -C "$tree" add .gitignore lib/a.sh
  printf 'unstaged\n' >"$tree/lib/b.sh"
  printf 'new\n' >"$tree/new"
  printf 'kept\n' >"$tree/ignored"
  mkdir -p "$tree/read-only/folder" "$BATS_TEST_TMPDIR/copies"
  chmod a-w "$tree/read-only"
  export TMPDIR="$BATS_TEST_TMPDIR/copies"
  seen='git symbolic-ref HEAD; git tag; git status --porcelain; cat lib/a.sh lib/b.sh new ignored'
  printf '%s\n' "{ $seen; } >\"\$MEET/seen\"" >>"$tree/tests/run.sh"
  want="$(cd "$tree" && eval "$seen")"
  trace
  chmod u+w "$tree/read-only"
  [[ "$status" -eq 0 ]] || fail "status $status: $output $stderr"
  [[ "$(cat "$MEET/seen")" == "$want" ]] || fail "saw: $(cat "$MEET/seen")"
  [[ "$(git -C "$tree" worktree list | wc -l)" -eq 2 ]] || fail "registered the copy"
  [[ -z "$(ls -A "$TMPDIR")" ]] || fail "left the copy"
  assert_readers $'tests/a.bats\ttests/a.bats\ntests/b.bats\ttests/b.bats'`);
});

it("trace.sh writes nothing when the person's checkout changed during the recording", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  printf '%s\n' "touch '$tree/new-file'" >>"$tree/tests/run.sh"
  git -C "$tree" commit -qam touch
  trace
  [[ "$status" -eq 1 && "$stderr" == *"checkout changed"* ]] || fail "status $status: $output $stderr"
  [[ ! -e "$readers" ]] || fail "wrote sidecars"`);
});
