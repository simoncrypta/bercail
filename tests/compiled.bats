#!/usr/bin/env bats
# bats file_tags=smoke
# bin/bercail and the libs hand the commands ported to TypeScript (src/main.ts)
# to the compiled bercail (run_compiled in lib/common.sh): a host-specific
# release's binary in libexec/, else a deploy's bundle there, else a clone's
# source. Forwarding tests use a stand-in for the compiled program.

setup() {
  load test_helper
  isolate
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/bin" "$TREE/lib"
  cp "$ROOT/bin/bercail" "$TREE/bin/"
  cp "$ROOT/lib/common.sh" "$TREE/lib/"
  # On PATH as mise and packslip put it: a link into the unpacked tree.
  ln -s "$TREE/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  unset BERCAIL_LIB
}

# A stand-in compiled bercail at $1 that prints what it ran with.
compiled_at() {
  mkdir -p "$(dirname "$1")"
  printf '#!/bin/sh\necho "compiled $*"\n' >"$1"
  chmod +x "$1"
}

# A script for node at $1 that prints its argv and the tree it runs for.
script_at() {
  mkdir -p "$(dirname "$1")"
  printf 'console.log(`%s ${process.argv.slice(2).join(" ")} for ${process.env.BERCAIL_ROOT}`);\n' "$2" >"$1"
}

@test "version runs the release's compiled bercail with its arguments" {
  compiled_at "$TREE/libexec/bercail"
  run bercail version --json x
  [[ "$status" -eq 0 ]] || fail "$output"
  [[ "$output" == "compiled version --json x" ]] || fail "$output"
}

@test "config forwards the caller's options and only an explicit -- for a key that looks like a flag" {
  compiled_at "$TREE/libexec/bercail"
  run bercail config get -- --help ''
  [[ "$status" -eq 0 && "$output" == "compiled config get -- --help " ]] || fail "$output"
  run bercail config set --dry-run shep rollover true
  [[ "$output" == "compiled config set --dry-run shep rollover true" ]] || fail "$output"
  run bercail config unset shep rollover --expect x
  [[ "$output" == "compiled config unset shep rollover --expect x" ]] || fail "$output"
  # Any other word is the compiled config's usage, without the words.
  run bercail config --expect x set a b c
  [[ "$output" == "compiled config" ]] || fail "$output"
}

@test "routine enable and disable pass their options directly to the compiled bercail" {
  compiled_at "$TREE/libexec/bercail"
  run bercail routine enable --dry-run deps --at 08:00
  [[ "$status" -eq 0 && "$output" == "compiled routine enable --dry-run deps --at 08:00" ]] || fail "$output"
  run bercail routine disable --json
  [[ "$output" == "compiled routine disable --json" ]] || fail "$output"
}

@test "routine rejects bad invocations before looking for a missing compiled program" {
  cp -RL "$ROOT/lib/." "$TREE/lib/"
  local args launcher old="$BATS_TEST_TMPDIR/old"
  mkdir "$old"
  git -C "$ROOT" archive v0.22.3 bin/bercail | tar -x -C "$old"
  export BERCAIL_LIB="$TREE/lib"
  for launcher in "$TREE/bin/bercail" "$old/bin/bercail"; do
    for args in '' 'enabled deps' 'restart' 'run' 'run a 123' 'tick extra' 'loop extra' 'start extra'; do
      # shellcheck disable=SC2086 # one invocation per string
      run "$launcher" routine $args
      [[ "$status" == 2 && "$output" == "error: usage: bercail routine list "* ]] || fail "$launcher $args: $status $output"
    done
    run "$launcher" routine tick
    [[ "$status" == 1 && "$output" == *"needs the compiled bercail"* ]] || fail "$output"
  done
}

@test "the scheduler replaces the launcher with the pinned library, with Herdr's token only on loop stdin" {
  cp -RL "$ROOT/lib/." "$TREE/lib/"
  compiled_at "$TREE/libexec/bercail"
  cat >"$TREE/libexec/bercail" <<'EOF'
#!/bin/sh
[ "$$" = "$LAUNCHER" ] && [ "${OSC7577_TOKEN-unset}" = unset ] || exit 3
case "$*" in *test-token*) exit 4 ;; esac
read -r input
case "$verb:$input" in loop:test-token|tick:caller) ;; *) exit 5 ;; esac
printf '%s\n' "$*"
EOF
  local verb
  export verb
  for verb in tick loop; do
    OSC7577_TOKEN=test-token run bash -c 'export LAUNCHER=$$; exec bercail routine "$verb"' <<<caller
    [[ "$status" -eq 0 && "$output" == "routine -- $TREE/lib/routine $verb" ]] || fail "$status: $output"
  done
}

@test "compiled desk verbs get their arguments directly, including the guard's exact answer order" {
  compiled_at "$TREE/libexec/bercail"
  run bercail desk restart t9
  [[ "$status" -eq 0 && "$output" == "compiled desk restart t9" ]] || fail "$output"
  run bercail desk restart
  [[ "$output" == "compiled desk restart" ]] || fail "$output"
  run bercail desk model --json claude-bridge/x:high
  [[ "$status" -eq 0 && "$output" == "compiled desk model --json claude-bridge/x:high" ]] || fail "$output"
  run bercail desk model
  [[ "$output" == "compiled desk model" ]] || fail "$output"
  run bercail desk prompt t9
  [[ "$status" -eq 0 && "$output" == "compiled desk prompt t9" ]] || fail "$output"
  printf '#!/bin/sh\nprintf "[%%s]" "$@"\n' >"$TREE/libexec/bercail"
  run bercail desk answer t9 no --prompt p-1 --reason "two words" --dry-run
  [[ "$status" -eq 0 && "$output" == "[desk][answer][t9][no][--prompt][p-1][--reason][two words][--dry-run]" ]] || fail "$output"
  cp -RL "$ROOT/lib/." "$TREE/lib/"
  run bercail desk models t9
  [[ "$status" -eq 2 && "$output" == "error: usage: bercail desk restore "* ]] || fail "bash's usage: $output"
}

@test "desk restore forwards --dry-run and unknown flags to the compiled parser" {
  compiled_at "$TREE/libexec/bercail"
  run bercail desk restore
  [[ "$status" -eq 0 && "$output" == "compiled desk restore" ]] || fail "$output"
  run bercail desk restore --dry-run
  [[ "$status" -eq 0 && "$output" == "compiled desk restore --dry-run" ]] || fail "$output"
  run bercail desk restore --dry-run --yes
  [[ "$status" -eq 0 && "$output" == "compiled desk restore --dry-run --yes" ]] || fail "$output"
}

@test "malformed desk commands exit 2 before asking hc, even for --dry-run=false" {
  need_compiled
  local args
  local -a words
  bats_require_minimum_version 1.5.0
  export HC_BIN="$BATS_TEST_TMPDIR/bin/hc" HC_LOG="$BATS_TEST_TMPDIR/hc.log"
  printf '#!/bin/sh\necho called >>"$HC_LOG"\nexit 1\n' >"$HC_BIN"
  chmod +x "$HC_BIN"
  for args in 'model t9 bare' 'prompt --bogus' 'restart --bogus' 'restore --dry-run=false' 'answer t9 yes --prompt p-1 --dry-run=false'; do
    read -ra words <<<"$args"
    run --separate-stderr "$ROOT/bin/bercail" desk "${words[@]}"
    [[ "$status" == 2 && -z "$output" && "$stderr" == "bercail desk ${words[0]}: "* && "$stderr" != *$'\n'* ]] || fail "$args: $status $output $stderr"
    [[ ! -e "$HC_LOG" ]] || fail "asked hc for $args"
  done
}

@test "version without a compiled bercail names the releases that have one" {
  run bercail version
  [[ "$status" -eq 1 ]] || fail "$output"
  [[ "$output" == *"bercail version needs the compiled bercail, and $TREE has none"* ]] || fail "$output"
  [[ "$output" == *"windows-x64 releases have it: mise use -g packslip:github.com/simoncrypta/bercail"* ]] || fail "$output"
}

@test "a land card's worker without a compiled bercail fails, so its terminal never reads as done" {
  run bercail land run Q1@1
  [[ "$status" -eq 1 && "$output" == *"bercail land needs the compiled bercail, and $TREE has none"* ]] || fail "exit $status: $output"
}

# bercail doctor in TREE, from a folder outside any repo, with only the system's
# tools on PATH. Sets status and output.
tree_doctor() {
  cd "$BATS_TEST_TMPDIR" || return
  run env PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin" SHELL=/bin/sh bercail doctor
}

# uname -s says Darwin, as on a Mac.
on_mac() {
  printf '#!/bin/sh
[ "$1" = -s ] && echo Darwin && exit
exec /usr/bin/uname "$@"
' >"$BATS_TEST_TMPDIR/bin/uname"
  chmod +x "$BATS_TEST_TMPDIR/bin/uname"
}

@test "doctor without a compiled bercail says what to install and exits 1, on Linux and macOS" {
  local os
  for os in linux macos; do
    [[ "$os" == linux ]] || on_mac
    tree_doctor
    [[ "$status" -eq 1 ]] || fail "$os: $output"
    [[ "$output" == *"bercail doctor needs the compiled bercail, and $TREE has none"* ]] || fail "$os: $output"
    [[ "$output" == *"mise use -g packslip:github.com/simoncrypta/bercail"* ]] || fail "$os: $output"
  done
}

@test "on macOS too, doctor is the compiled one" {
  compiled_at "$TREE/libexec/bercail"
  on_mac
  tree_doctor
  [[ "$output" == *"compiled doctor"* ]] || fail "$output"
}

@test "job and shep task reach the compiled bercail with their arguments and stdin" {
  need node
  cp -RL "$ROOT/lib/." "$TREE/lib/"
  mkdir -p "$TREE/libexec" "$XDG_CONFIG_HOME/bercail"
  printf '[shep]\nspawn_timeout = 42\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  cat >"$TREE/libexec/bercail.mjs" <<'EOF'
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
console.log(`bundle ${args.join(' ')} for ${process.env.BERCAIL_ROOT}`);
if (args[0] === 'shep') console.log(`${process.env.BERCAIL_SPAWN_TIMEOUT}: ${readFileSync(0, 'utf8').trimEnd()}`);
EOF
  run bercail job list --json
  [[ "$status" -eq 0 && "$output" == "bundle job list --json for $TREE" ]] || fail "$output"
  run bercail shep task dispatch --dry-run <<<'{"requestId":"r1"}'
  [[ "$status" -eq 0 && "$output" == "bundle shep task dispatch --dry-run for $TREE"$'\n42: {"requestId":"r1"}' ]] || fail "$output"
  compiled_at "$TREE/libexec/bercail"
  run bercail job list
  [[ "$status" -eq 0 && "$output" == "compiled job list" ]] || fail "binary first: $output"
}

@test "shep outcomes reaches the compiled bercail with its arguments" {
  need node
  cp -RL "$ROOT/lib/." "$TREE/lib/"
  mkdir -p "$TREE/libexec"
  printf 'console.log(`bundle ${process.argv.slice(2).join(" ")}`);\n' >"$TREE/libexec/bercail.mjs"
  run bercail shep outcomes --repo /r --limit 5 --json
  [[ "$status" -eq 0 && "$output" == "bundle shep outcomes --repo /r --limit 5 --json" ]] || fail "$output"
}

@test "a clone runs src/main.ts once npm ci has run, and says to run it before" {
  need node
  script_at "$TREE/src/main.ts" source
  run bercail job show trail:1
  [[ "$status" -eq 1 ]] || fail "$output"
  [[ "$output" == *"a clone builds it: npm ci in the clone"* ]] || fail "$output"
  mkdir -p "$TREE/node_modules/effect"
  run bercail job show trail:1
  [[ "$status" -eq 0 ]] || fail "$output"
  [[ "$output" == "source job show trail:1 for $TREE" ]] || fail "$output"
}

@test "a clone runs a test run's bundle of its own src, and src when the bundle is another checkout's" {
  need node
  script_at "$TREE/src/main.ts" source
  mkdir -p "$TREE/node_modules/effect"
  script_at "$BATS_TEST_TMPDIR/bundle.mjs" bundle
  TESTS_BUNDLE="$BATS_TEST_TMPDIR/bundle.mjs" TESTS_BUNDLE_OF="$TREE" run bercail job show trail:1
  [[ "$status" -eq 0 && "$output" == "bundle job show trail:1 for $TREE" ]] || fail "$output"
  TESTS_BUNDLE="$BATS_TEST_TMPDIR/bundle.mjs" TESTS_BUNDLE_OF="$BATS_TEST_TMPDIR/other" run bercail job show trail:1
  [[ "$status" -eq 0 && "$output" == "source job show trail:1 for $TREE" ]] || fail "$output"
}

@test "a failing compiled command's exit status is bercail's" {
  mkdir -p "$TREE/libexec"
  printf '#!/bin/sh\necho "no such trail" >&2\nexit 3\n' >"$TREE/libexec/bercail"
  chmod +x "$TREE/libexec/bercail"
  run bercail job show trail:9
  [[ "$status" -eq 3 ]] || fail "$status: $output"
  [[ "$output" == "no such trail" ]] || fail "$output"
}
