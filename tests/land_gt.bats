#!/usr/bin/env bats
# A Graphite desk based on origin/master, one commit ahead of local master.

setup() {
  load test_helper
  isolate
  load land_card
  land_setup
  local other="$BATS_TEST_TMPDIR/other"
  git clone -q "$ORIGIN" "$other"
  git -C "$other" commit -q --allow-empty -m upstream
  git -C "$other" push -q origin master
  git -C "$MAIN" fetch -q
  git -C "$WT" merge -q --ff-only origin/master
  BASE="$(git -C "$WT" rev-parse origin/master)"
  LOCAL="$(git -C "$WT" rev-parse master)"
  printf 'push = "main"\nintegrate = "pr"\n' >"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  described "$WT" "file: add a line"
  TREE="$(git -C "$WT" write-tree)"
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[git]\n"%s" = "gt"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  printf '{"trunk":"master"}\n' >"$MAIN/.git/.graphite_repo_config"
  cat >"$FAKE/gt" <<'SH'
#!/usr/bin/env bash
printf 'gt %s\n' "$*" >>"$LOG"
if [[ -f "$STATE/gt-rc" ]]; then
  echo 'cannot track branch' >&2
  exit "$(<"$STATE/gt-rc")"
fi
SH
  chmod +x "$FAKE/gt"
  TRACK="gt --cwd $WT track pr1 --parent master --no-interactive"
}

heads() { git -C "$WT" for-each-ref --format='%(refname:short) %(objectname)' refs/heads/; }

# Compare all branches, not just HEAD: neither a stray pr1 nor a moved login is OK.
refused() {
  local before current tree
  before="$(heads)" current="$(git -C "$WT" branch --show-current)" tree="$(git -C "$WT" write-tree)"
  run "$BERCAIL" land "$WT" --new-branch pr1
  [ "$status" -eq 1 ] || fail "$output"
  [[ "$output" == *"bercail land: "*"$1"* ]] || fail "$output"
  [ "$(heads)" = "$before" ] || fail "branches: $(heads)"
  [ "$(git -C "$WT" branch --show-current)" = "$current" ]
  [ "$(grep '^gt ' "$LOG")" = "${2:-}" ] || fail "argv: $(<"$LOG")"
  if [[ -n "${3:-}" ]]; then
    [ "$(git -C "$WT" show :file.txt)" = "$3" ]
  else
    [ "$(git -C "$WT" write-tree)" = "$tree" ]
  fi
  [ ! -s "$STATE/starts" ] || fail 'a wait started'
}

@test "land --new-branch tracks on stale local master without moving the reviewed base or either branch" {
  local sha
  run "$BERCAIL" land "$WT" --new-branch pr1
  [ "$status" -eq 0 ] || fail "$output"
  sha="$(git -C "$WT" rev-parse HEAD)"
  [ "$(git -C "$WT" log -1 --format='%T %P')" = "$TREE $BASE" ]
  [ "$(git -C "$WT" branch --show-current)" = pr1 ]
  [ "$(heads)" = "$(printf 'login %s\nmaster %s\npr1 %s' "$BASE" "$LOCAL" "$sha")" ]
  [ "$(grep '^gt ' "$LOG")" = "$TRACK" ]
  grep -Fq -- "--wait $sha --branch pr1 " "$STATE/starts"
  [[ "$output" == *"committed ${sha:0:12} on new branch pr1, tracked in Graphite on master: file: add a line"* ]] || fail "$output"
  [[ "$output" == *"next: gt submit --no-stack --no-interactive --cwd $WT, so its PR opens and its CI runs"* ]] || fail "$output"
  [[ "$output" == *"the local master is behind origin/master"*"fast-forward it first"* ]] || fail "$output"
}

@test "land --new-branch stacks a second PR on the first PR, not master" {
  local first tree
  printf '{"trunks":[{"name":"master"}]}\n' >"$MAIN/.git/.graphite_repo_config"
  "$BERCAIL" land "$WT" --new-branch pr1
  first="$(git -C "$WT" rev-parse HEAD)"
  printf 'second\n' >>"$WT/file.txt"
  git -C "$WT" add file.txt
  described "$WT" 'file: second line'
  tree="$(git -C "$WT" write-tree)"
  run "$BERCAIL" land "$WT" --new-branch pr2
  [ "$status" -eq 0 ] || fail "$output"
  [ "$(git -C "$WT" log -1 --format='%T %P')" = "$tree $first" ]
  [ "$(git -C "$WT" branch --show-current)" = pr2 ]
  [ "$(git -C "$WT" rev-parse pr1)" = "$first" ]
  [ "$(grep '^gt ' "$LOG")" = "$TRACK"$'\n'"gt --cwd $WT track pr2 --parent pr1 --no-interactive" ]
  grep -Fq -- "--wait $(git -C "$WT" rev-parse HEAD) --branch pr2 " "$STATE/starts"
}

@test "land --new-branch undoes a formatter's commit and leaves its output staged on the desk" {
  printf '#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  refused 'a hook changed it' '' formatted
}

@test "land --new-branch restores the desk when a hook rejects the commit, even with a tag of the same name" {
  git -C "$WT" tag login
  printf '#!/bin/sh\nexit 1\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  refused 'git commit failed'
}

@test "land --new-branch restores the desk when a post-checkout hook rejects the switch" {
  printf '#!/bin/sh\nexit 1\n' >"$MAIN/.git/hooks/post-checkout"
  chmod +x "$MAIN/.git/hooks/post-checkout"
  refused 'git switch failed'
}

@test "land --new-branch shows gt's error and undoes the commit if tracking fails" {
  echo 1 >"$STATE/gt-rc"
  refused 'gt track failed' "$TRACK"
  [[ "$output" == *'cannot track branch'*'land undid the commit'* ]] || fail "$output"
}

@test "land --new-branch refuses a local master outside the reviewed base" {
  git -C "$MAIN" commit -q --allow-empty -m divergent
  refused 'not under HEAD'
}

@test "land --new-branch never guesses the parent if origin's trunk is missing" {
  git -C "$WT" update-ref -d refs/remotes/origin/master
  refused 'cannot read origin/master'
}

@test "land --new-branch refuses a gt override without a configured trunk" {
  rm -f "$MAIN/.git/.graphite_repo_config"
  refused '.graphite_repo_config'
}

@test "land --new-branch after a waiter failure starts only the wait, without a second commit or track" {
  local before sha
  touch "$STATE/run-fails"
  run "$BERCAIL" land "$WT" --new-branch pr1
  [ "$status" -eq 1 ] && [[ "$output" == *'on pr1, but hc could not start'* ]] || fail "$output"
  before="$(heads)" sha="$(git -C "$WT" rev-parse HEAD)"
  rm -f "$STATE/run-fails"
  run "$BERCAIL" land "$WT" --new-branch pr1
  [ "$status" -eq 0 ] && [[ "$output" == *'HEAD is already the described tree; no new commit'* ]] || fail "$output"
  [[ "$output" == *'the local master is behind origin/master'* ]] || fail "$output"
  [ "$(heads)" = "$before" ]
  [ "$(grep '^gt ' "$LOG")" = "$TRACK" ]
  grep -Fq -- "--wait $sha --branch pr1 " "$STATE/starts"
}

@test "land --new-branch refuses to commit again on an existing branch with staged changes" {
  git -C "$WT" switch -q -c pr1
  refused 'pr1 exists; land --new-branch commits only once'
}

@test "land --new-branch refuses a CI branch other than the PR branch gt submit publishes" {
  run "$BERCAIL" land "$WT" --new-branch pr1 --ci-branch other
  [ "$status" -eq 1 ] && [[ "$output" == *'--ci-branch other'*'nothing was committed'* ]] || fail "$output"
  [ "$(git -C "$WT" branch --show-current)" = login ]
  [ "$(git -C "$WT" write-tree)" = "$TREE" ]
  ! grep -q '^gt ' "$LOG" || fail "argv: $(<"$LOG")"
  [ ! -s "$STATE/starts" ]
}

@test "land --new-branch refuses another existing branch" {
  git -C "$WT" branch pr1 master
  refused 'pr1 exists'
}

@test "land --new-branch refuses the gh backend" {
  printf '[git]\n"%s" = "gh"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  refused 'git backend gt'
}

@test "land --new-branch refuses direct integration" {
  git -C "$WT" restore --staged --worktree .bercail/policy.toml
  described "$WT" 'file: add a line'
  refused 'integrate = "direct"'
}

@test "land --new-branch refuses a merge in progress and preserves both parents" {
  git -C "$MAIN" commit -q --allow-empty -m divergent
  git -C "$WT" restore --staged --worktree .
  git -C "$WT" merge -q --no-commit --no-ff master
  printf 'push = "main"\nintegrate = "pr"\n' >"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  described "$WT" 'login: merge master'
  refused 'merge under way'
  [ "$(git -C "$WT" rev-parse MERGE_HEAD)" = "$(git -C "$MAIN" rev-parse HEAD)" ]
}

@test "land --new-branch refuses a new branch when nothing is staged" {
  git -C "$WT" commit -qm 'existing change'
  refused 'nothing is staged'
}
