#!/usr/bin/env bats

setup() {
  load test_helper
  isolate
  set -o pipefail
  need git jq node
  export PATH="$BATS_TEST_TMPDIR/bin:$ROOT/bin:$PATH"
  scope="$ROOT/skills/bstack/scripts/device-scope"
  plan="$("$scope" plan dev-box login logout)"
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/bin/sh
[ "$*" = 'show app-1 --json' ] || exit 2
printf '%s\n' '[{"id":"app-1"}]'
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  git_init "$HOME/app"
  cd "$HOME/app"
}

# Ask and pick through this checkout's question CLI, in the test's own ledger.
ask() {
  token="$(jq -nc --arg repo "$PWD" --arg brief "$1" --argjson extra "${2:-null}" '
    {requestId: "ask", kind: "planning", prompt: "Run the probe?", brief: $brief,
     options: ["Run once", "Stop"], origin: {event: "probe", session: "shep-1", entry: null},
     repo: $repo, issue: "app-1", topic: "probe", desk: null, base: null, action: null} + $extra' \
    | bercail shep question create | jq -er '"\(.id)@\(.revision)"')"
}

pick() {
  jq -nc --arg token "$token" --arg choice "$1" \
    '{requestId: "pick", token: $token, choice: $choice, source: "panel picker"}' \
    | bercail shep question answer | jq -e .accepted >/dev/null
}

probe() {
  local action
  "$scope" check "$token" app-1 dev-box "$@" || return 1
  for action in "$@"; do printf '%s\n' "$action" >>"$HOME/actions"; done
}

refused() {
  run "$scope" check "$token" "$@"
  [[ "$status" -ne 0 && "$output" == *'ask Shep for a new scope card'* ]] || fail "check $*: $status $output"
}

@test "plan groups and sorts repeated action labels" {
  run "$scope" plan dev-box read_2 login logout login file.write read_2
  [[ "$status" -eq 0 && "$output" == 'Device scope: dev-box file.write=1 login=2 logout=1 read_2=2' ]]
}

@test "counts must fit the card's 240-character preview before a run can be picked" {
  printf -v label 'write.%0210d' 1
  run "$scope" plan dev-box "$label"
  [[ "$status" -eq 0 && "${#output}" -eq 240 ]]
  run "$scope" plan dev-box "${label}x"
  [[ "$status" -ne 0 && "$output" == *'split the run'* ]]
}

@test "plan needs a device and actions, all simple labels" {
  run "$scope" plan dev-box
  [[ "$status" -ne 0 ]]
  for bad in '' '-flag' 'login=2' 'run this' $'a\nb' 'é'; do
    run "$scope" plan "$bad" login
    [[ "$status" -ne 0 ]]
    run "$scope" plan dev-box "$bad"
    [[ "$status" -ne 0 ]]
  done
}

@test "a helper's second login stops the probe for a new card before any action" {
  ask "$plan"
  pick 'Run once'
  run probe login login logout logout
  [[ ! -e "$HOME/actions" ]] || fail "ran: $(<"$HOME/actions")"
  [[ "$status" -ne 0 && "$output" == *'ask Shep for a new scope card'* ]]
  [[ "$output" == *'Device scope: dev-box login=2 logout=2' ]]
}

@test "a write missing from the card stops the probe before login" {
  ask "$plan"
  pick 'Run once'
  run probe login write.config logout
  [[ ! -e "$HOME/actions" && "$status" -ne 0 ]]
  [[ "$output" == *'ask Shep for a new scope card'* && "$output" == *'write.config=1'* ]]
}

@test "a fresh pick for the counted plan lets the probe run from a worktree subdirectory" {
  ask "$plan"$'\nOne session, no retries.'
  pick 'Run once'
  mkdir sub
  cd sub
  run probe login logout
  [[ "$status" -eq 0 && -z "$output" ]] || fail "$output"
  [[ "$(<"$HOME/actions")" == $'login\nlogout' ]]
}

@test "the whole first line must match, even if the right line appears later" {
  ask "$plan extra=1"$'\n'"$plan"
  pick 'Run once'
  refused app-1 dev-box login logout
}

@test "neither a pending card nor Stop permits a run" {
  ask "$plan"
  refused app-1 dev-box login logout
  pick Stop
  refused app-1 dev-box login logout
}

@test "Run once on a review card is not a device plan" {
  ask "$plan" '{"kind":"review","base":"HEAD","action":"commit"}'
  pick 'Run once'
  refused app-1 dev-box login logout
}

@test "even a person's Run once on a reversible card cannot start a probe" {
  ask "$plan" '{"reversible":true,"recommendation":{"choice":"Run once","why":"Test"}}'
  pick 'Run once'
  refused app-1 dev-box login logout
}

@test "a pick for another job, device or worktree does not transfer" {
  ask "$plan"
  pick 'Run once'
  refused app-2 dev-box login logout
  refused app-1 other login logout
  git worktree add -q -b sibling "$HOME/sibling"
  cd "$HOME/sibling"
  refused app-1 dev-box login logout
}

@test "an answered card is not enough when the live job check fails" {
  ask "$plan"
  pick 'Run once'
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/bd"
  refused app-1 dev-box login logout
}
