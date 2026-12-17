#!/usr/bin/env bats
# bercail job merge retires the complete trail's desk itself where the repo's
# trusted policy lists cleanup in shep_may_run, so Shep has no separate cleanup
# to send. Real git, guard decision and bercail cleanup; stand-ins for entire,
# gh, hc and the Herdr app from tests/land_card.bash, at the process boundary.

setup() {
  load test_helper
  isolate
  load land_card
  need git jq node flock
  set -o pipefail
  unset BERCAIL_CONFIG HC_TERMINAL_ID BERCAIL_BIN ENTIRE_BIN
  export FAKE="$BATS_TEST_TMPDIR/bin" STATE="$BATS_TEST_TMPDIR/fake" LOG="$BATS_TEST_TMPDIR/argv"
  export HERDR_APP_BIN="$FAKE/herdr-app" HC_BIN="$FAKE/hc" BERCAIL_HERDR_LAYOUT="$ROOT/config/worktrunk/herdr-layout.sh"
  export PATH="$FAKE:$PATH" BERCAIL_ROLE=shep
  mkdir -p "$STATE" "$XDG_STATE_HOME/bercail/desk-sessions"
  : >"$LOG"
  git config --global user.name Simon
  git config --global user.email simon@example.com
  git config --global init.defaultBranch master
  BERCAIL="$ROOT/bin/bercail"
  GH="$BATS_TEST_TMPDIR/github"
  mkdir -p "$GH/o"
  stand_ins
  # gh: the repo is private. entire: trail N in $STATE/trail-N.json; trail 3's
  # change app/9 merges and its phase reads complete once all are merged, and a
  # trail with changes refuses a status, as Entire keeps them.
  cat >"$FAKE/gh" <<'SH'
#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$LOG"
[[ "$1 $2" == "repo view" ]] && printf '{"visibility":"PRIVATE","id":"R_app"}\n' || exit 2
SH
  cat >"$FAKE/entire" <<'SH'
#!/usr/bin/env bash
printf 'entire %s\n' "$*" >>"$LOG"
t="$STATE/trail-3.json"
case "$1 $2" in
  "trail show") cat "$STATE/trail-$3.json" ;;
  "repo view") printf '{"id":"R-app"}\n' ;;
  "trail merge") jq --arg c "$3" '.changes |= map(if "\(.repository)/\(.number)" == $c then .status = "merged" else . end)
    | if all(.changes[]; .status == "merged") then .phase = "complete" else . end' "$t" >"$t.tmp" && mv "$t.tmp" "$t" ;;
  "trail update") printf 'Error: HTTP 409: only trails without changes can be opened or closed\n' >&2; exit 1 ;;
  *) exit 2 ;;
esac
SH
  chmod +x "$FAKE/gh" "$FAKE/entire"
  # The bercail job merge runs for the guard and the cleanup: the one on PATH, as in an install.
  ln -s "$BERCAIL" "$FAKE/bercail"
  git init -q --bare -b master "$GH/o/app.git"
  MAIN="$HOME/Work/app"
  git_init "$MAIN"
  git -C "$MAIN" branch -M master
  printf '.bercail/\n' >>"$MAIN/.git/info/exclude"
  git -C "$MAIN" remote add origin git@github.com:o/app.git
  git -C "$MAIN" config core.sshCommand "$FAKE/ssh"
  git -C "$MAIN" config ssh.variant simple
  MAIN="$(cd "$MAIN" && pwd -P)" WT="$(cd "$HOME/Work" && pwd -P)/app.export"
}

# The repo's policy, SHEP_MAY_RUN its list, trusted, on master; then the desk t9
# on trail 3, its branch pushed, and the trail's one open change app/9 at its head.
repo_with() {
  mkdir -p "$MAIN/.bercail"
  printf 'shep_may_run = %s\n' "$1" >"$MAIN/.bercail/policy.toml"
  git -C "$MAIN" add -f .bercail/policy.toml
  git -C "$MAIN" commit -qm policy
  git -C "$MAIN" push -q -u origin master
  "$BERCAIL" policy trust "$MAIN" >/dev/null
  desk "$WT" export trail:3 t9 sp1
  printf 'export\n' >"$WT/export.txt"
  git -C "$WT" add export.txt
  git -C "$WT" commit -qm export
  git -C "$WT" push -q origin export
  jq -nc --arg head "$(git -C "$WT" rev-parse HEAD)" '{number: 3, id: "T3", title: "Ship the export", status: "open",
    phase: "building", body: "", repoIds: ["R-app"], url: "https://entire.example/gh/o/-/trails/3",
    changes: [{repository: "app", repositoryId: "R-app", number: 9, branch: "export", base: "master",
      status: "open", mergeability: {head_sha: $head}}]}' >"$STATE/trail-3.json"
  local jobs
  jobs="$XDG_STATE_HOME/bercail/jobs/app-$(printf '%s' "$MAIN" | sha256sum | cut -c1-12)"
  mkdir -p "$jobs"
  jq -nc --arg m "$MAIN" --arg wt "$WT" '{v: 2, repo: $m, target: "trail:3", branch: "export",
    owner: {desk: "t9", space: "sp1", cwd: $wt, branch: "export"}}' >"$jobs/3.json"
}

@test "job merge retires the complete trail's desk where the trusted policy lists cleanup in shep_may_run" {
  local out
  repo_with '["cleanup", "trail merge"]'
  out="$("$BERCAIL" job merge trail:3 --repo "$MAIN" 2>&1)" || fail "job merge: $out"
  [[ "$(jq -r '"\(.status) \(.phase)"' "$STATE/trail-3.json")" == "open complete" ]] || fail "the trail: $(cat "$STATE/trail-3.json")"
  ! grep -q '^entire trail update' "$LOG" || fail "job merge tried to close it: $(grep '^entire' "$LOG")"
  [[ "$out" == "merged app/9; trail:3 is complete"$'\n'"retired its desk's worktree $WT, with no card: the repo's trusted policy lists cleanup in shep_may_run"* ]] \
    || fail "job merge said: $out"
  [[ ! -e "$WT" ]] || fail "the worktree stays"
  grep -qx 'hc kill t9' "$LOG" || fail "the desk was not ended: $(grep '^hc' "$LOG")"
  git -C "$MAIN" show-ref --verify --quiet refs/heads/export || fail "the branch went with it"
}

@test "job merge leaves the desk where shep_may_run does not list cleanup, and names the cleanup to send alone" {
  local out
  repo_with '["trail merge"]'
  out="$("$BERCAIL" job merge trail:3 --repo "$MAIN" 2>&1)" || fail "job merge: $out"
  [[ "$(jq -r .phase "$STATE/trail-3.json")" == complete ]] || fail "the trail is not complete"
  [[ "$out" == "merged app/9; trail:3 is complete"$'\n'"its desk's worktree $WT stays: the trusted policy that $WT reads does not list \"cleanup\" in shep_may_run. Retire it with this command alone in its message: bercail cleanup $WT" ]] \
    || fail "job merge said: $out"
  [[ -d "$WT" ]] || fail "the worktree went"
  ! grep -q '^hc kill' "$LOG" || fail "a terminal was ended: $(grep '^hc' "$LOG")"
}

@test "job merge keeps the merge, and the worktree, when cleanup refuses work nobody reviewed" {
  local out
  repo_with '["cleanup", "trail merge"]'
  printf 'more\n' >>"$WT/export.txt"
  out="$("$BERCAIL" job merge trail:3 --repo "$MAIN" 2>&1)" || fail "job merge: $out"
  [[ "$(jq -r .phase "$STATE/trail-3.json")" == complete ]] || fail "the trail is not complete"
  [[ "$out" == "merged app/9; trail:3 is complete"$'\n'"bercail cleanup of its desk's worktree $WT did not finish:"$'\n'"error: refusing to clean up $WT: it holds work nobody reviewed (1 changed files"* ]] \
    || fail "job merge said: $out"
  [[ "$(cat "$WT/export.txt")" == $'export\nmore' ]] || fail "the work is gone"
  ! grep -q '^hc kill' "$LOG" || fail "a terminal was ended: $(grep '^hc' "$LOG")"
}

@test "job merge leaves a worktree whose latest handoff is another job's, and runs no cleanup" {
  local out
  repo_with '["cleanup", "trail merge"]'
  # The desk's worktree went on to trail 4, still open.
  jq '.number = 4 | .id = "T4" | .changes = []' "$STATE/trail-3.json" >"$STATE/trail-4.json"
  jq -nc --arg p "$WT" '{path: $p, issue: "trail:4", branch: "export", stage: "bstack"}' >>"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  out="$("$BERCAIL" job merge trail:3 --repo "$MAIN" 2>&1)" || fail "job merge: $out"
  [[ "$out" == "merged app/9; trail:3 is complete"$'\n'"its desk's worktree $WT stays: the guard does not read it as the worktree of trail:3, closed or complete (its latest handoff names trail:4)" ]] \
    || fail "job merge said: $out"
  [[ -d "$WT" ]] || fail "the worktree went"
  ! grep -q '^hc kill' "$LOG" || fail "a terminal was ended: $(grep '^hc' "$LOG")"
}
