#!/usr/bin/env bats
# bercail describe: a change's description in .bercail/description.md, checked
# against the staged tree it was stamped for, the repo's PR template, and the
# standard's mechanical rules. Each @test builds its own repo in a temp HOME.
# check, stamp and template are compiled: their cases are in
# tests/describe.test.ts, and here a smoke of each through bin/bercail. title,
# body and commit are still bash's.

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

# What body prints with no desk record and no review: the plain body and the line.
NOBODY=$'\n\nWritten with bercail; not yet reviewed'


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
  [[ "$status" == 1 && "$output" == "bercail describe: unknown option: --bogus" ]] || fail "$status: $output"
}

@test "title: a YAML-quoted title gives the subject a plain one does; a subject still in quotes fails" {
  local plain
  described
  plain="$(describe commit)"
  plain_body | description '"file: add a line"'
  describe stamp >/dev/null
  [[ "$(describe commit)" == "$plain" ]] || fail "double-quoted: $(describe commit 2>&1)"
  plain_body | description "'file: add a line'"
  describe stamp >/dev/null
  [[ "$(describe commit)" == "$plain" ]] || fail "single-quoted: $(describe commit 2>&1)"
  plain_body | description "'file''s line: say \"hi\"'"
  describe stamp >/dev/null
  [[ "$(describe title)" == "file's line: say \"hi\"" ]] || fail "single-quoted escape: $(describe title 2>&1)"
  plain_body | description '"file: say \"hi\""'
  describe stamp >/dev/null
  [[ "$(describe title)" == 'file: say "hi"' ]] || fail "double-quoted escape: $(describe title 2>&1)"
  plain_body | description '"\"file: add a line\""'
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: the title is in quotes' || fail "a quoted subject: $(describe check 2>&1)"
  describe commit >/dev/null 2>&1 && fail "commit printed a quoted subject"
  plain_body | description '"file: one\ntwo"'
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: the title holds a line break' || fail "a two-line subject: $(describe check 2>&1)"
  describe title --out title.txt >/dev/null 2>&1 && fail "title wrote a two-line subject"
  return 0
}

@test "title, body and commit print the text for git and the forges; with no description they say /validate" {
  described
  [[ "$(describe title)" == "file: add a line" ]] || fail "title"
  [[ "$(describe body)" == "$(plain_body)$NOBODY" ]] || fail "body"
  [[ "$(describe commit)" == "file: add a line"$'\n\n'"$(plain_body)$NOBODY" ]] || fail "commit: $(describe commit)"
  rm .bercail/description.md
  describe commit 2>&1 | grep -qF 'run /validate' && ! describe commit >/dev/null 2>&1 || fail "no description"
}

@test "title, body, commit and check take no index lock: body | gh --title \"\$(title)\" runs two at once" {
  change
  evidence 1
  plain_body | description "file: add a line"
  describe stamp >/dev/null || fail "stamp"
  local sum out what
  touch -t 202001010000 file.txt
  sum="$(cksum <.git/index)"
  out="$(describe check 2>&1)" || fail "check: $out"
  grep -qF 'warn: the check' <<<"$out" || fail "no warning to test with: $out"
  [[ "$(cksum <.git/index)" == "$sum" ]] || fail "check rewrote the index"
  : >.git/index.lock
  for what in title body commit; do
    describe "$what" >"$BATS_TEST_TMPDIR/$what.out" 2>"$BATS_TEST_TMPDIR/$what.err" \
      || fail "$what under a held lock: $(cat "$BATS_TEST_TMPDIR/$what.err")"
    grep -qF 'warn: the check' "$BATS_TEST_TMPDIR/$what.err" || fail "$what: no warning on stderr"
  done
  [[ "$(<"$BATS_TEST_TMPDIR/title.out")" == "file: add a line" ]] || fail "title stdout: $(<"$BATS_TEST_TMPDIR/title.out")"
  [[ "$(<"$BATS_TEST_TMPDIR/body.out")" == "$(plain_body)$NOBODY" ]] || fail "body stdout: $(<"$BATS_TEST_TMPDIR/body.out")"
  [[ "$(<"$BATS_TEST_TMPDIR/commit.out")" == "file: add a line"$'\n\n'"$(plain_body)$NOBODY" ]] || fail "commit stdout"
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

@test "--out writes the text describe prints, and a refusal removes the file" {
  described
  describe body --out body.md || fail "body --out"
  cmp -s body.md <(describe body) || fail "body.md differs from what body prints: $(<body.md)"
  describe commit --out "$BATS_TEST_TMPDIR/msg" || fail "commit --out"
  cmp -s "$BATS_TEST_TMPDIR/msg" <(describe commit) || fail "the message differs from what commit prints"
  change other
  run describe body --out body.md
  ((status != 0)) || fail "a stale description wrote: $output"
  [[ ! -e body.md ]] || fail "a refusal left the older text: $(<body.md)"
  printf 'older\n' >body.md
  run describe body --out body.md "$BATS_TEST_TMPDIR/no-repo"
  ((status != 0)) && [[ ! -e body.md ]] || fail "a refusal outside a checkout left the older text"
  run describe template --out body.md
  ((status != 0)) || fail "--out took a command that prints no text"
}

@test "provenance: the desk's recorded model, the reviewer only when given, the policy's form, never by hand" {
  local sessions="$XDG_STATE_HOME/bercail/desk-sessions"
  mkdir -p "$sessions"
  jq -n --arg c "$REPO" '{address: "t1", cwd: $c, harness: "pi", args: ["--model", "old/model-1:low"]}' >"$sessions/t1.json"
  touch -d '1 hour ago' "$sessions/t1.json"
  jq -n --arg c "$REPO" '{address: "t2", cwd: $c, harness: "pi", args: ["--model", "claude-bridge/claude-opus-5-5:high", "-e", "x"]}' >"$sessions/t2.json"
  jq -n '{address: "t3", cwd: "/elsewhere", harness: "pi", args: ["--model", "other/model"]}' >"$sessions/t3.json"
  described
  grep -qx 'agent: Pi, claude-opus-5-5' .bercail/description.md || fail "the newest record for this folder: $(cat .bercail/description.md)"
  [[ "$(describe body | tail -1)" == "Written with bercail (Pi, claude-opus-5-5); not yet reviewed" ]] || fail "line: $(describe body)"
  [[ "$(describe commit --reviewed-by Simon | tail -1)" == "Written with bercail (Pi, claude-opus-5-5); reviewed by Simon" ]] || fail "reviewed"
  printf 'provenance = "trailer"\n' >.bercail/policy.toml
  [[ "$(describe commit --reviewed-by Simon | tail -3)" == $'\nAssisted-by: bercail (Pi, claude-opus-5-5)\nReviewed-by: Simon' ]] \
    || fail "trailer: $(describe commit --reviewed-by Simon)"
  git commit -qF <(describe commit --reviewed-by Simon) || fail "commit"
  [[ "$(git log -1 --format='%(trailers:key=Assisted-by,valueonly)')" == "bercail (Pi, claude-opus-5-5)" ]] || fail "git reads the trailer"
  printf 'provenance = "none"\n' >.bercail/policy.toml
  [[ "$(describe body)" == "$(plain_body)" ]] || fail "none: $(describe body)"
  describe body --reviewed-by "" 2>&1 | grep -qF -- "--reviewed-by takes the reviewer's name" || fail "an empty reviewer"
  printf 'provenance = "always"\n' >.bercail/policy.toml
  "$ROOT/bin/bercail" policy show . 2>&1 | grep -qF 'provenance = "always" is not allowed' || fail "the policy says why"

  { plain_body; printf '\nWritten with bercail (Pi, gpt-6); reviewed by Simon\n'; } | description "file: add a line"
  change again
  evidence
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: a provenance line is written by hand' || fail "by hand: $(describe check 2>&1)"
}

# The policy in $1, committed, so it is no edit of its own.
committed_policy() {
  mkdir -p .bercail
  printf '%b' "$1" >.bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
}

@test "commit: a change the person reviews first needs --reviewed-by where the repo commits straight to main" {
  local out
  committed_policy 'integrate = "direct"\nhigh_stakes = ["file.txt"]\n'
  described
  out="$(describe commit 2>&1)" && fail "commit printed a message for an unreviewed high-stakes change: $out"
  [[ "$out" == *'stakes high: file.txt; the person reviews it before it is committed or merged, and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by "<their name>"' ]] \
    || fail "the refusal: $out"
  [[ "$(describe commit --reviewed-by Simon | tail -1)" == "Written with bercail; reviewed by Simon" ]] || fail "with the reviewer: $(describe commit --reviewed-by Simon 2>&1)"
  describe body >/dev/null || fail "body is not gated"
}

@test "commit: a PR repo's commit and a low-stakes change need no reviewer" {
  committed_policy 'integrate = "pr"\nhigh_stakes = ["file.txt"]\n'
  described
  describe commit >/dev/null || fail "a PR repo's commit is gated: the person reviews the PR"
  committed_policy 'integrate = "direct"\n'
  described
  describe commit >/dev/null || fail "a low-stakes change is gated: $(describe commit 2>&1)"
}

@test "--checkpoints: the branch's Entire-Checkpoint trailers survive a squash and a reworded amend, once each" {
  git commit -qm base --allow-empty
  local base
  base="$(git rev-parse HEAD)"
  git commit -q --allow-empty -m $'one\n\nEntire-Checkpoint: 01AAA'
  git commit -q --allow-empty -m $'two\n\nEntire-Checkpoint: 01BBB\nEntire-Checkpoint: 01AAA'
  git commit -q --allow-empty -m 'three, no agent'
  described
  [[ "$(describe body --checkpoints "$base")" == "$(plain_body)$NOBODY"$'\n\nEntire-Checkpoint: 01AAA\nEntire-Checkpoint: 01BBB' ]] \
    || fail "line form: $(describe body --checkpoints "$base")"
  [[ "$(describe body --checkpoints HEAD)" == "$(plain_body)$NOBODY" ]] || fail "nothing since HEAD"
  printf 'provenance = "trailer"\n' >.bercail/policy.toml
  git commit -qF <(describe commit --reviewed-by Simon --checkpoints "$base") || fail "commit"
  [[ "$(git log -1 --format='%(trailers:key=Entire-Checkpoint,valueonly,separator=%x20)')" == "01AAA 01BBB" ]] \
    || fail "git reads them in the provenance's block: $(git log -1 --format=%B)"
  [[ "$(git log -1 --format='%(trailers:key=Assisted-by,valueonly)')" == "bercail" ]] || fail "provenance kept"
  printf 'provenance = "none"\n' >.bercail/policy.toml
  [[ "$(describe body --checkpoints "$base")" == "$(plain_body)"$'\n\nEntire-Checkpoint: 01AAA\nEntire-Checkpoint: 01BBB' ]] \
    || fail "none: $(describe body --checkpoints "$base")"
  describe body --checkpoints nope 2>&1 | grep -qF -- '--checkpoints nope names no commit' || fail "a bad base"
  describe body --checkpoints 2>&1 | grep -qF -- '--checkpoints takes the base ref' || fail "no base"
}
