#!/usr/bin/env bats
# bercail describe: a change's description in .bercail/description.md, checked
# against the staged tree it was stamped for, the repo's PR template, and the
# standard's mechanical rules. Each @test builds its own repo in a temp HOME.
# describe is compiled: its cases are in tests/describe.test.ts, and here a
# smoke of check, stamp and template through bin/bercail, and the documented
# forge commands, which run title and body through it.

setup() {
  load test_helper
  isolate
  need git jq
  need_compiled
  export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1
  git config --global user.name test
  git config --global user.email test@example.com
  git config --global init.defaultBranch main
  unset BERCAIL_CONFIG
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  REPO="$BATS_TEST_TMPDIR/repo"
  git_init "$REPO"
  cd "$REPO" || return 1
}

describe() { "$ROOT/bin/bercail" describe "$@"; }

# Stage a change.
change() {
  printf '%s\n' "${1:-new}" >>file.txt
  git add file.txt
}

# validate.json for the staged tree, with one check that exited $1 (default 0).
evidence() {
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" --argjson rc "${1:-0}" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: $rc, evidence: "all passed"}]}' >.bercail/validate.json
}

# description.md with TITLE and the body on stdin.
description() {
  mkdir -p .bercail
  { printf -- '---\ntitle: %s\n---\n' "$1"; cat; } >.bercail/description.md
}

plain_body() {
  printf 'Adds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n'
}

@test "Shep finds the main checkout without describe when the git reader arrives after startup" {
  local lib="$BATS_TEST_TMPDIR/lib"
  mkdir "$lib"
  cp "$ROOT/lib/shep-context.sh" "$lib/"
  printf 'echo "unexpected describe load" >&2; exit 99\n' >"$lib/describe.sh"
  run bash -euc 'source "$1/shep-context.sh"; cp "$2/lib/"{git-backend,toml}.sh "$1/"; _shep_main_of "$PWD"' _ "$lib" "$ROOT"
  [[ "$status" == 0 && "$output" == "$(pwd -P)" ]] || fail "$status: $output"
}

@test "an unknown describe verb refuses --out before reading the checkout or touching the file" {
  printf 'keep\n' >message
  run describe unknown nowhere --out message
  [[ "$status" == 2 && "$output" == 'bercail describe: --out goes with title, body or commit' && "$(<message)" == keep ]] || fail "$status: $output"
}

unknown_refusal() {
  local code="$1" message="$2"
  shift 2
  run --separate-stderr describe unknown "$@"
  [[ "$status" == "$code" && -z "$output" && "$stderr" == "bercail describe: $message" ]] \
    || fail "$*: $status stdout=$output stderr=$stderr"
}

@test "without a bundle, describe diagnoses options, then the checkout, then the unknown verb" {
  bats_require_minimum_version 1.5.0
  export BERCAIL_LIB="$BATS_TEST_TMPDIR/lib"
  cp -RL "$ROOT/lib" "$BERCAIL_LIB"
  printf 'exit 99\n' >"$BERCAIL_LIB/describe.sh"
  run --separate-stderr describe check
  [[ "$status" == 1 && -z "$output" && "$stderr" == 'error: bercail describe needs the compiled bercail,'* ]] || fail "$status: $output $stderr"

  printf 'keep\n' >message
  unknown_refusal 2 'unknown option: --bad' nowhere --out message --bad
  unknown_refusal 2 "--reviewed-by takes the reviewer's name" nowhere --reviewed-by $'a\nb'
  unknown_refusal 2 '--checkpoints takes the base ref, as in --checkpoints origin/main' nowhere --checkpoints
  unknown_refusal 2 '--out takes the file to write the text to' nowhere --out
  unknown_refusal 2 '--out goes with title, body or commit' nowhere --out message
  [[ "$(<message)" == keep ]] || fail 'changed --out file'
  unknown_refusal 1 'nowhere is not a git checkout' nowhere --json --reviewed-by Simon --checkpoints main
  unknown_refusal 2 'usage: bercail describe template|stamp|check [--json] [dir] | title|body|commit [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]' nowhere .
}

# A change with evidence and a stamped plain description.
described() {
  change
  evidence
  plain_body | description "file: add a line"
  describe stamp >/dev/null || fail "stamp"
}

@test "check and stamp run through bin/bercail: stamp records the tree, check passes it and fails it once stale" {
  change
  evidence
  plain_body | description "file: add a line"
  local tree out
  tree="$(git write-tree)"
  out="$(describe stamp)" || fail "stamp: $out"
  [[ "$out" == "stamped .bercail/description.md: pr style, tree ${tree:0:12}"$'\n''the change: 1 line in 1 file, stakes low' ]] \
    || fail "stamp says: $out"
  [[ "$(sed -n 2,3p .bercail/description.md)" == "title: file: add a line"$'\n'"tree: $tree" ]] || fail "frontmatter: $(cat .bercail/description.md)"
  out="$(describe 2>&1)" || fail "check is the default: $out"
  [[ "$out" == "ok .bercail/description.md: pr style, tree ${tree:0:12}"$'\n''the change: 1 line in 1 file, stakes low' ]] \
    || fail "check says: $out"
  change again
  run describe check --json
  ((status == 1)) && jq -e '.stale == true' <<<"$output" >/dev/null || fail "stale: $output"
}

@test "template runs through bin/bercail, and a refusal names the option" {
  [[ "$(describe template)" == none ]] || fail "template: $(describe template)"
  run describe check --bogus
  [[ "$status" == 2 && "$output" == "bercail describe check: unknown option --bogus; run bercail describe check --help" ]] || fail "$status: $output"
}

@test "describe title accepts --out=FILE after the checkout and rejects a second checkout before touching FILE" {
  described
  local file="$BATS_TEST_TMPDIR/title text"
  run describe title "$REPO" --out="$file"
  [[ "$status" == 0 && -z "$output" && "$(<"$file")" == 'file: add a line' ]] || fail "$status: $output"
  run describe title "$REPO" --out "$file" nowhere
  [[ "$status" == 2 && "$output" == *'unexpected argument "nowhere"'* && "$(<"$file")" == 'file: add a line' ]] || fail "$status: $output"
}

# The documented forge commands, which take the title and body from files
# `bercail describe ... --out` wrote, one a line, ready to run: \| unescaped,
# <n> filled, and origin/<base> as BASE (default main).
forge_commands() {
  grep -ho '`[^`]*bercail describe [^`]*--out [^`]*`' "$ROOT"/skills/describe/SKILL.md "$ROOT"/skills/autopilot/SKILL.md "$ROOT"/docs/entire.md \
    | grep -E '(gh|origin|entire) (pr|trail) ' \
    | sed -e 's/^`//' -e 's/`$//' -e 's/\\|/|/g' -e 's/<n>/7/g' -e "s#origin/<base>#${1:-main}#g"
}

# Each command in forge.cmds exits non-zero and never starts the forge.
forge_never_runs() {
  local cmd
  while IFS= read -r cmd; do
    : >"$BATS_TEST_TMPDIR/forge.log"
    bash -c "$cmd" </dev/null >/dev/null 2>&1 && fail "$1 exited 0: $cmd"
    [[ ! -s "$BATS_TEST_TMPDIR/forge.log" ]] || fail "the forge ran on $1 with: $(<"$BATS_TEST_TMPDIR/forge.log"), from: $cmd"
  done <"$BATS_TEST_TMPDIR/forge.cmds"
}

@test "the documented forge commands hand the forge the exact text, and never run it when describe refuses" {
  local cmd stub n=0 calls i args tree
  # bercail as installed; with late.flag, a second describe in one command first
  # stages another change, as a person staging in tuicr meanwhile would.
  printf '#!/usr/bin/env bash\nif [[ -e "%s/late.flag" ]] && { echo >>"%s/late.flag"; (($(wc -l <"%s/late.flag") == 2)); }; then printf "late\\n" >>file.txt; git add file.txt; fi\nexec "%s/bin/bercail" "$@"\n' \
    "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR" "$ROOT" >"$BATS_TEST_TMPDIR/bin/bercail"
  # A forge stand-in logs that it ran, and keeps its argv and a --body-file's bytes.
  for stub in gh origin entire; do
    printf '#!/usr/bin/env bash\necho "$0" >>"%s/forge.log"\nprintf "%%s\\0" "$@" >"%s/forge.args"\nwhile (($#)); do [[ "$1" != --body-file ]] || cp -- "$2" "%s/forge.body"; shift; done\n' \
      "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR" >"$BATS_TEST_TMPDIR/bin/$stub"
  done
  chmod +x "$BATS_TEST_TMPDIR"/bin/*
  described
  describe body >"$BATS_TEST_TMPDIR/want.body"
  forge_commands >"$BATS_TEST_TMPDIR/forge.cmds"
  while IFS= read -r cmd; do
    n=$((n + 1))
    : >"$BATS_TEST_TMPDIR/forge.log"
    rm -f "$BATS_TEST_TMPDIR/forge.body"
    bash -c "$cmd" </dev/null >/dev/null 2>&1 || fail "a passing description: $cmd"
    calls="$(wc -l <"$BATS_TEST_TMPDIR/forge.log")"
    ((calls == 1)) || fail "the forge ran $calls times: $cmd"
    mapfile -d '' args <"$BATS_TEST_TMPDIR/forge.args"
    for ((i = 0; i < ${#args[@]}; i++)); do
      case "${args[i]}" in
        --title | --subject) [[ "${args[i + 1]}" == "file: add a line" ]] || fail "the forge got the title ${args[i + 1]}: $cmd" ;;
        # entire takes the body as an argument; a command substitution drops its last newline.
        --body) [[ "${args[i + 1]}" == "$(<"$BATS_TEST_TMPDIR/want.body")" ]] || fail "the forge got another body: $cmd" ;;
        --body-file) cmp -s "$BATS_TEST_TMPDIR/forge.body" "$BATS_TEST_TMPDIR/want.body" || fail "the body file differs: $cmd" ;;
      esac
    done
    [[ "${args[*]}" == *--body* ]] || fail "the forge got no body: $cmd"
    [[ "$cmd" != *"describe title"* || " ${args[*]} " == *" --title "* || " ${args[*]} " == *" --subject "* ]] \
      || fail "the forge got no title: $cmd"
  done <"$BATS_TEST_TMPDIR/forge.cmds"
  ((n == 11)) || fail "the docs hold 11 such commands, found $n: update this count when you add or remove one"
  forge_commands no-such-base | grep -F -- '--checkpoints no-such-base' >"$BATS_TEST_TMPDIR/forge.cmds" || fail "no --checkpoints command"
  forge_never_runs "a body whose --checkpoints names no commit"
  # Back to the described tree before each, so only the late change makes it stale.
  tree="$(git write-tree)"
  forge_commands | grep -F 'describe title' >"$BATS_TEST_TMPDIR/late.cmds" || fail "no command reads the title"
  while IFS= read -r cmd; do
    git read-tree "$tree" && git checkout-index -f -a || fail "restore"
    : >"$BATS_TEST_TMPDIR/late.flag"
    printf '%s\n' "$cmd" >"$BATS_TEST_TMPDIR/forge.cmds"
    forge_never_runs "a change staged between its two reads"
  done <"$BATS_TEST_TMPDIR/late.cmds"
  rm "$BATS_TEST_TMPDIR/late.flag"
  change other
  forge_commands >"$BATS_TEST_TMPDIR/forge.cmds"
  forge_never_runs "a stale description"
}
