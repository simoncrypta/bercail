#!/usr/bin/env bats
# bercail describe: a change's description in .bercail/description.md, checked
# against the staged tree it was stamped for, the repo's PR template, and the
# standard's mechanical rules. Each @test builds its own repo in a temp HOME.

setup() {
  load test_helper
  isolate
  need git jq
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

leftlane_template() {
  mkdir -p .github
  printf '# Summary\n\nLoom:\n\n# Changes\n\n# How to test\n\n# Notes for the reviewer\n' >.github/pull_request_template.md
  git add .github && git commit -qm template
}

@test "template: .github/ wins over the root and docs/, in any case; a template dir is a choice, never a pick" {
  mkdir -p .github docs
  printf '# Root\n' >PULL_REQUEST_TEMPLATE.md
  printf '# Docs\n' >docs/pull_request_template.md
  git add . && git commit -qm templates
  [[ "$(describe template)" == PULL_REQUEST_TEMPLATE.md ]] || fail "the root beats docs/: $(describe template)"
  printf '# Hidden\n' >.github/pull_request_template.md
  [[ "$(describe template)" == .github/pull_request_template.md ]] || fail ".github/ first: $(describe template)"

  git rm -q PULL_REQUEST_TEMPLATE.md docs/pull_request_template.md && rm .github/pull_request_template.md
  mkdir -p .github/PULL_REQUEST_TEMPLATE
  printf '# Bug\n' >.github/PULL_REQUEST_TEMPLATE/bug.md
  printf '# Feature\n' >.github/PULL_REQUEST_TEMPLATE/feature.md
  describe template --json | jq -e '.template == null and .choices == [".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/PULL_REQUEST_TEMPLATE/feature.md"]' >/dev/null \
    || fail "a dir: $(describe template --json)"
  [[ "$(describe template)" == "pick one: .github/PULL_REQUEST_TEMPLATE/bug.md, .github/PULL_REQUEST_TEMPLATE/feature.md" ]] \
    || fail "$(describe template)"
}

@test "template: the policy's pr_template pins one or says none; a path outside the repo is ignored" {
  leftlane_template
  mkdir -p .bercail docs
  printf '# Ours\n' >docs/pr.md
  printf 'pr_template = "docs/pr.md"\n' >.bercail/policy.toml
  [[ "$(describe template)" == docs/pr.md ]] || fail "pinned: $(describe template)"
  printf 'pr_template = "none"\n' >.bercail/policy.toml
  [[ "$(describe template)" == none ]] || fail "none: $(describe template)"
  printf 'pr_template = "../elsewhere.md"\n' >.bercail/policy.toml
  [[ "$(describe template 2>/dev/null)" == .github/pull_request_template.md ]] || fail "a .. path must not count"
  "$ROOT/bin/bercail" policy show . 2>&1 | grep -q 'pr_template = "../elsewhere.md" is not allowed' || fail "the policy says why"
}

@test "stamp: needs the description, its title, and checks recorded for the staged tree; then records the tree" {
  change
  describe stamp 2>&1 | grep -q 'write the description first' || fail "no description"
  printf 'body\n' | description ""
  describe stamp 2>&1 | grep -q 'has no title' || fail "no title"
  plain_body | description "file: add a line"
  describe stamp 2>&1 | grep -q 'must record the checks for the staged tree' || fail "no evidence"
  evidence
  change more
  describe stamp 2>&1 | grep -q 'must record the checks for the staged tree' || fail "evidence for an older tree"
  evidence
  describe stamp >/dev/null || fail "stamp"
  [[ "$(sed -n 2,3p .bercail/description.md)" == "title: file: add a line"$'\n'"tree: $(git write-tree)" ]] \
    || fail "frontmatter: $(cat .bercail/description.md)"
  [[ "$(describe body)" == "$(plain_body)$NOBODY" ]] || fail "the body is kept: $(describe body)"
}

@test "stamp keeps .bercail/ out of git once, through info/exclude, and leaves a repo that ignores it alone" {
  described
  [[ "$(grep -c '^\.bercail/\*$' .git/info/exclude)" == 1 ]] || fail "excluded once: $(cat .git/info/exclude)"
  describe stamp >/dev/null
  [[ "$(grep -c '^\.bercail/\*$' .git/info/exclude)" == 1 ]] || fail "not twice"
  [[ -z "$(git status --porcelain -- .bercail)" ]] || fail "status shows .bercail"

  local other="$BATS_TEST_TMPDIR/other"
  git_init "$other"
  printf '.bercail/\n' >"$other/.gitignore"
  git -C "$other" add .gitignore && git -C "$other" commit -qm ignore
  cd "$other" || return 1
  described
  if grep -q bercail .git/info/exclude; then fail "the repo already ignores it"; fi
}

@test "check: a fresh description passes, an edit after the stamp makes it stale, and the commit keeps it fresh" {
  described
  describe check >/dev/null 2>&1 || fail "fresh: $(describe check 2>&1)"
  change again
  describe check 2>&1 | grep -q '^fail: stale: it describes tree' || fail "stale: $(describe check 2>&1)"
  describe body >/dev/null 2>&1 && fail "body refuses a stale description"
  git reset -q file.txt && git checkout -q file.txt
  change
  git commit -qF <(describe commit) || fail "commit"
  describe check >/dev/null 2>&1 || fail "after the commit, HEAD's tree is the one described: $(describe check 2>&1)"
  [[ "$(git log -1 --format=%B)" == "file: add a line"$'\n\n'"$(plain_body)$NOBODY" ]] || fail "the commit message is the description: $(git log -1 --format=%B)"
}

@test "check: the template's sections, in order and filled; an empty label line fails, a dropped one warns; no template comment" {
  leftlane_template
  change
  evidence
  printf '# Summary\n\nAdds a line.\n\nLoom:\n\n# Changes\n\n# Notes for the reviewer\n\nNone: small.\n\n<!-- Describe how to test -->\n' \
    | description "file: add a line"
  describe stamp >/dev/null
  local out
  out="$(describe check 2>&1)" && fail "must fail: $out"
  grep -qF 'fail: the template section "How to test" is missing' <<<"$out" || fail "missing section: $out"
  grep -qF 'fail: the section "Changes" is empty' <<<"$out" || fail "empty section: $out"
  grep -qF 'fail: the line "Loom:" is empty' <<<"$out" || fail "empty label: $out"
  grep -qF 'fail: a template comment' <<<"$out" || fail "comment: $out"

  printf '# Changes\n\nOne line.\n\n# Summary\n\nAdds a line.\n\n# How to test\n\nRan the suite.\n\n# Notes for the reviewer\n\nNone: small.\n' \
    | description "file: add a line"
  describe stamp >/dev/null
  out="$(describe check 2>&1)" && fail "out of order must fail: $out"
  grep -qF 'not in the template order' <<<"$out" || fail "order: $out"

  printf '# Summary\n\nAdds a line.\n\n# Changes\n\nOne line.\n\n# How to test\n\nRan the suite.\n\n# Notes for the reviewer\n\nNone: small.\n' \
    | description "file: add a line"
  describe stamp >/dev/null
  out="$(describe check 2>&1)" || fail "complete: $out"
  grep -qF 'warn: the template line "Loom:" was dropped' <<<"$out" || fail "dropped label warns: $out"
}

@test "check: a beads id in the title or body fails; a hyphenated word that is not one passes" {
  mkdir -p .beads
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/usr/bin/env bash
[[ "$*" == "list --all --json --limit 0" ]] && echo '[{"id": "repo-tj2"}, {"id": "repo-abc"}]'
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  change
  evidence
  printf 'Adds a line, as repo-tj2 asks.\n\nThe repo-desk mod is unchanged.\n' | description "file: add a line"
  describe stamp >/dev/null
  local out
  out="$(describe check 2>&1)" && fail "a beads id must fail: $out"
  grep -qF 'fail: repo-tj2 is a beads id' <<<"$out" || fail "names it: $out"
  if grep -q 'repo-desk' <<<"$out"; then fail "repo-desk is not an id: $out"; fi
  plain_body | description "repo-abc: add a line"
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: repo-abc is a beads id' || fail "in the title too"
}

@test "check: a title over 72 characters fails; with commitlint the title must read type(scope): subject" {
  change
  evidence
  plain_body | description "$(printf 'x%.0s' {1..73})"
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: the title is 73 characters' || fail "long title"
  printf '{"extends": ["@commitlint/config-conventional"]}\n' >.commitlintrc.json
  git add .commitlintrc.json
  evidence
  plain_body | description "Add a line"
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'Conventional Commits' || fail "conventional"
  plain_body | description "feat(file): add a line"
  describe stamp >/dev/null
  describe check >/dev/null 2>&1 || fail "a conventional title passes: $(describe check 2>&1)"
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

@test "check: a direct-commit repo uses commit style and no template" {
  leftlane_template
  described
  describe check 2>&1 | grep -qF 'the template section "Summary" is missing' || fail "pr style follows the template"
  printf 'integrate = "direct"\n' >.bercail/policy.toml
  describe check --json | jq -e '.style == "commit" and .template == null' >/dev/null || fail "commit style: $(describe check --json)"
  describe check >/dev/null 2>&1 || fail "a plain commit message passes: $(describe check 2>&1)"
  describe stamp >/dev/null
  if grep -q '^template:' .bercail/description.md; then fail "commit style records no template"; fi
}

@test "check: staged .bercail runtime files fail; a failing check and changes outside the index warn" {
  change
  evidence 1
  plain_body | description "file: add a line"
  describe stamp >/dev/null
  local out
  out="$(describe check 2>&1)" || fail "warnings do not fail: $out"
  grep -qF 'warn: the check `bash tests/run.sh` exited 1' <<<"$out" || fail "failing check: $out"
  printf 'scratch\n' >scratch.txt
  describe check 2>&1 | grep -qF 'warn: changes outside the index' || fail "untracked file"
  rm scratch.txt
  git add -f .bercail/description.md
  evidence 1
  describe stamp >/dev/null
  describe check 2>&1 | grep -qF 'fail: .bercail/ runtime files are staged' || fail "staged runtime file"
}

@test "check: a nonzero check marked expect: fail does not warn; an unmarked one beside it still does" {
  change
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [
    {kind: "test", command: "bats red-first.bats", exit_code: 1, expect: "fail", evidence: "fails on HEAD, as it should"},
    {kind: "test", command: "bash tests/run.sh", exit_code: 2, evidence: "one failure"}]}' >.bercail/validate.json
  plain_body | description "file: add a line"
  describe stamp >/dev/null
  local out
  out="$(describe check 2>&1)" || fail "warnings do not fail: $out"
  ! grep -qF 'bats red-first.bats' <<<"$out" || fail "an expected failure warns: $out"
  grep -qF 'warn: the check `bash tests/run.sh` exited 2' <<<"$out" || fail "an unexpected failure is silent: $out"
}

@test "check: evidence that starts with a missing file fails; an existing file, a {a,b} group and prose pass" {
  described
  mkdir -p .bercail/verify "$BATS_TEST_TMPDIR/out"
  : >.bercail/verify/tests.out
  : >"$BATS_TEST_TMPDIR/out/a.log"
  : >"$BATS_TEST_TMPDIR/out/b.log"
  : >"$HOME/home.log"
  local tree out
  tree="$(git write-tree)"
  # with_evidence E...: validate.json with one passing check per evidence string.
  with_evidence() {
    jq -n --arg t "$tree" '{tree: $t, checks: [$ARGS.positional[] | {kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: .}]}' \
      --args -- "$@" >.bercail/validate.json
  }
  # shellcheck disable=SC2088 # a literal ~/ is the evidence under test
  with_evidence ".bercail/verify/tests.out: 3 passed" "$BATS_TEST_TMPDIR/out/{a,b}.log; both passed" \
    "~/home.log: ok" "inline/same-script: 26 ms" "all passed"
  out="$(describe check 2>&1)" || fail "files that exist and prose pass: $out"
  with_evidence "$BATS_TEST_TMPDIR/out/gone.log: 9 passed"
  out="$(describe check 2>&1)" && fail "a missing absolute file passed: $out"
  grep -qF "fail: the evidence file $BATS_TEST_TMPDIR/out/gone.log of \`bash tests/run.sh\` does not exist" <<<"$out" || fail "absolute: $out"
  with_evidence ".bercail/verify/gone.out (expected failure)"
  describe check 2>&1 | grep -qF "fail: the evidence file .bercail/verify/gone.out of" || fail "relative: $(describe check 2>&1)"
  with_evidence "$BATS_TEST_TMPDIR/out/{a,c}.log: both passed"
  describe check 2>&1 | grep -qF "fail: the evidence file $BATS_TEST_TMPDIR/out/c.log of" || fail "brace group: $(describe check 2>&1)"
  # A live run's scratch folder: the file is missing, not the folder.
  with_evidence "$("$ROOT/bin/bercail" scratch dir $$)/gone.log: ok"
  out="$(describe check 2>&1)" && fail "a missing file in a live scratch passed: $out"
  grep -qF "gone.log of \`bash tests/run.sh\` does not exist: rerun the check and point its evidence at the output" <<<"$out" || fail "live scratch: $out"
}

@test "check: a trunk with commits the branch is not on warns that the base moved, and never fails" {
  local out moved
  git checkout -qb feat
  described
  out="$(describe check 2>&1)" || fail "$out"
  ! grep -q 'base moved' <<<"$out" || fail "a fresh base must not warn: $out"
  git init -q --bare "$BATS_TEST_TMPDIR/origin.git"
  git remote add origin "$BATS_TEST_TMPDIR/origin.git"
  moved="$(git commit-tree 'main^{tree}' -p main -m 'landed elsewhere')"
  git push -q origin "$moved:refs/heads/main"
  out="$(describe check 2>&1)" || fail "a moved base warns, it does not fail: $out"
  grep -qF 'warn: the base moved: origin/main has 1 commit(s) this change is not on' <<<"$out" || fail "origin moved: $out"
  git remote remove origin
  git update-ref refs/heads/main "$moved"
  describe check 2>&1 | grep -qF 'warn: the base moved: main has 1 commit(s)' || fail "local trunk moved"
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

@test "the staged tree comes from the index git uses, and an index it cannot read fails" {
  described
  local tree
  tree="$(git write-tree)"
  cp .git/index alternate
  git rm -q --cached file.txt
  (cd .. && GIT_INDEX_FILE=alternate "$ROOT/bin/bercail" describe check repo >/dev/null 2>&1) \
    || fail "a relative GIT_INDEX_FILE is read from the repo: $(cd .. && GIT_INDEX_FILE=alternate "$ROOT/bin/bercail" describe check repo 2>&1)"
  git read-tree "$tree"
  chmod 000 .git/index
  [[ -r .git/index ]] && skip "running as root: every file is readable"
  describe check 2>&1 | grep -qF "cannot write the index's tree" || fail "an unreadable index: $(describe check 2>&1)"
  chmod 600 .git/index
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

@test "stakes: a staged path the policy's high_stakes names makes the change high-stakes, and stamp records it" {
  committed_policy 'high_stakes = """\nlib/\ninstall.sh\n"""\n'
  described
  grep -qx 'stakes: low' .bercail/description.md && grep -qx 'review: optional' .bercail/description.md \
    || fail "a path no glob names is low stakes: $(cat .bercail/description.md)"
  mkdir -p lib && printf 'x\n' >lib/policy.sh
  git add lib/policy.sh
  evidence
  describe stamp | grep -qx 'the change: 2 lines in 2 files, stakes high: lib/policy.sh; the person reviews it before it is committed or merged' \
    || fail "stamp says: $(describe stamp)"
  grep -qx 'stakes: high' .bercail/description.md && grep -qx 'review: required' .bercail/description.md \
    || fail "frontmatter: $(cat .bercail/description.md)"
}

@test "stakes: under bercail's own policy, a change to CI's composite setup action is high-stakes, like a workflow" {
  local path
  mkdir -p .bercail && cp "$ROOT/.bercail/policy.toml" .bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
  for path in .github/actions/setup/action.yml .github/workflows/ci.yml; do
    git reset -q
    mkdir -p "${path%/*}" && printf 'x\n' >>"$path"
    git add "$path"
    describe check --json | jq -e --arg p "$path" '.change | .stakes == "high" and .high_stakes == [$p]' >/dev/null \
      || fail "$path: $(describe check --json | jq -c .change)"
  done
}

@test "stakes: an edit to the policy file, staged or not, makes the change high-stakes" {
  committed_policy 'high_stakes = ["lib/"]\n'
  mkdir -p lib && printf 'x\n' >lib/a.sh
  git add lib/a.sh
  printf 'high_stakes = []\n' >.bercail/policy.toml
  describe check --json | jq -e '.change | .stakes == "high" and .high_stakes == [".bercail/policy.toml"] and .review == "required"' >/dev/null \
    || fail "an unstaged edit lowered the stakes: $(describe check --json | jq -c .change)"
  git add -f .bercail/policy.toml
  describe check --json | jq -e '.change.high_stakes == [".bercail/policy.toml"]' >/dev/null \
    || fail "a staged edit: $(describe check --json | jq -c .change)"
}

@test "stakes: once the change is committed, check measures it from the commit the stamp saw, never a made-up one" {
  local before after
  committed_policy 'integrate = "direct"\nhigh_stakes = ["file.txt"]\n'
  described
  before="$(describe check --json | jq -c .change)"
  # A base: that is no ancestor of HEAD, here a commit of the index itself, is ignored.
  sed -i "s/^base: .*/base: $(git commit-tree "$(git write-tree)" -p HEAD -m forged)/" .bercail/description.md
  [[ "$(describe check --json | jq -c .change)" == "$before" ]] || fail "a forged base lowered the stakes: $(describe check --json | jq -c .change)"
  describe stamp >/dev/null
  git commit -qF <(describe commit --reviewed-by Simon) || fail "commit"
  after="$(describe check --json | jq -c .change)"
  [[ "$after" == "$before" ]] || fail "the committed change: $after, staged it was $before"
  jq -e '.files == 1 and .lines == 1 and .stakes == "high"' <<<"$after" >/dev/null || fail "measured: $after"
  describe commit 2>&1 | grep -qF 'pass --reviewed-by' || fail "the gate holds after the commit: $(describe commit 2>&1)"

  printf 'integrate = "direct"\n' >.bercail/policy.toml
  git add -f .bercail/policy.toml
  change again
  evidence
  plain_body | description "file: add another line"
  describe stamp >/dev/null
  git commit -qF <(describe commit --reviewed-by Simon) || fail "commit the policy edit"
  describe check --json | jq -e '.change.high_stakes == [".bercail/policy.toml"]' >/dev/null \
    || fail "a committed policy edit lowered the stakes: $(describe check --json | jq -c .change)"
}

@test "stakes: a staged merge of the trunk is measured against the trunk, not as the trunk's own files, before and after its commit" {
  local out staged later side
  committed_policy 'high_stakes = ["lib/"]\n'
  git checkout -qb feat
  printf 'doc\n' >notes.md && git add notes.md && git commit -qm notes
  # The trunk adds a high-stakes file and edits the policy, which the branch then merges.
  git checkout -q main
  mkdir -p lib && printf 'a\nb\n' >lib/a.sh
  printf 'high_stakes = ["lib/"]\ndiff_budget = 500\n' >.bercail/policy.toml
  git add lib && git add -f .bercail/policy.toml && git commit -qm 'trunk: lib'
  git checkout -q feat
  git merge -q --no-commit --no-ff main
  printf 'more\n' >>notes.md && git add notes.md
  evidence
  plain_body | description "notes: add a line"
  out="$(describe stamp)" || fail "stamp: $out"
  [[ "$out" == *"the change: 2 lines in 1 file, stakes low, measured against main, the trunk side of this merge"* ]] || fail "stamp says: $out"
  grep -qx "base: $(git rev-parse main)" .bercail/description.md || fail "the stamp's base: $(cat .bercail/description.md)"
  staged="$(describe check --json | jq -c .change)"
  jq -e '.files == 1 and .lines == 2 and .stakes == "low" and .high_stakes == [] and .against == "main"' <<<"$staged" >/dev/null \
    || fail "the staged merge: $staged"
  out="$(describe check 2>&1)" || fail "$out"
  ! grep -q 'base moved' <<<"$out" || fail "the trunk's tip is merged in: $out"
  # A stamp naming the branch's HEAD does not choose the range of a merge under way.
  sed -i "s/^base: .*/base: $(git rev-parse HEAD)/" .bercail/description.md
  [[ "$(describe check --json | jq -c .change)" == "$staged" ]] || fail "the stamp's base won: $(describe check --json | jq -c .change)"
  describe stamp >/dev/null
  git commit -qF <(describe commit) || fail "commit"
  [[ "$(describe check --json | jq -c .change)" == "$staged" ]] || fail "the committed merge: $(describe check --json | jq -c .change)"
  side="$(git rev-parse main)"
  later="$(git commit-tree 'main^{tree}' -p main -m later)"
  git update-ref refs/heads/main "$later"
  out="$(describe check 2>&1)"
  [[ "$out" == *'warn: the base moved: main has 1 commit(s)'* ]] || fail "the trunk moved past the merge: $out"
  [[ "$out" == *"measured against ${side:0:12} on main,"* ]] || fail "the side is no longer main's tip: $out"
}

@test "stakes: against the trunk's side, the policy file still counts: one on disk the trunk lacks, ignored or not, and a mode change" {
  git checkout -qb feat
  git checkout -q main
  printf 'x\n' >trunk.txt && git add trunk.txt && git commit -qm trunk
  git checkout -q feat
  git merge -q --no-commit --no-ff main
  describe check --json | jq -e '.change | .against == "main" and .stakes == "low"' >/dev/null || fail "$(describe check --json | jq -c .change)"
  mkdir -p .bercail && printf 'high_stakes = []\n' >.bercail/policy.toml
  printf '.bercail/policy.toml\n' >>.git/info/exclude
  describe check --json | jq -e '.change.high_stakes == [".bercail/policy.toml"]' >/dev/null \
    || fail "an ignored policy on disk: $(describe check --json | jq -c .change)"
  rm .bercail/policy.toml
  git merge --abort
  git checkout -q main
  committed_policy 'high_stakes = []\n'
  git checkout -q feat
  git merge -q --no-commit --no-ff main
  chmod +x .bercail/policy.toml && git add -f .bercail/policy.toml
  describe check --json | jq -e '.change.high_stakes == [".bercail/policy.toml"]' >/dev/null \
    || fail "a mode change: $(describe check --json | jq -c .change)"
}

@test "stakes: a merge of a local trunk ahead of origin's is measured from HEAD, so its unpushed commits count" {
  committed_policy 'high_stakes = ["lib/"]\n'
  git init -q --bare "$BATS_TEST_TMPDIR/origin.git"
  git remote add origin "$BATS_TEST_TMPDIR/origin.git"
  git push -q origin main
  git fetch -q origin
  git checkout -qb feat
  git checkout -q main
  mkdir -p lib && printf 'a\n' >lib/a.sh && git add lib && git commit -qm 'local only'
  git checkout -q feat
  git merge -q --no-commit --no-ff main
  describe check --json | jq -e '.change | .against == null and .stakes == "high" and .high_stakes == ["lib/a.sh"]' >/dev/null \
    || fail "the local trunk's commit was left out: $(describe check --json | jq -c .change)"
}

@test "stakes: review = always makes a low-stakes change wait for the person" {
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[policy."%s"]\nreview = "always"\n' "$(pwd -P)" >"$XDG_CONFIG_HOME/bercail/config.toml"
  change
  describe check --json | jq -e '.change | .stakes == "low" and .review == "required"' >/dev/null \
    || fail "review always: $(describe check --json | jq -c .change)"
}

@test "size: a change over the diff budget warns and never fails; lockfiles, generated and binary files are left out" {
  local out
  mkdir -p .bercail
  printf 'diff_budget = 5\n' >.bercail/policy.toml
  printf 'gen.js linguist-generated\n' >.gitattributes
  seq 1 3 >notes.txt
  seq 1 90 >package-lock.json
  seq 1 90 >gen.js
  printf '\0\1\2' >logo.bin
  git add .gitattributes notes.txt package-lock.json gen.js logo.bin
  evidence
  plain_body | description "notes: add lines"
  describe stamp >/dev/null
  describe check --json | jq -e '.change | .lines == 4 and .files == 5 and .left_out == {files: 3, lines: 180} and .over_budget == false' >/dev/null \
    || fail "counted: $(describe check --json | jq -c .change)"
  [[ "$(describe check 2>&1)" != *"diff budget"* ]] || fail "4 lines warned: $(describe check 2>&1)"
  seq 4 5 >>notes.txt
  git add notes.txt
  evidence
  describe stamp >/dev/null
  out="$(describe check 2>&1)" || fail "over the budget failed the check: $out"
  grep -qx 'warn: the change is 6 lines added and removed, over the diff budget of 5 (lockfiles and generated files left out): split it, or say in the description why it is one change' <<<"$out" \
    || fail "no size warning: $out"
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
