#!/usr/bin/env bats
# config/worktrunk/herdr-layout.sh against a fake Herdr app and a fake hc:
# spaces for checkouts, and the desk agent started under each space's Shell.

setup() {
  load test_helper
  isolate
  FAKE_BIN="$BATS_TEST_TMPDIR/bin"
  CALL_LOG="$BATS_TEST_TMPDIR/calls.log"
  mkdir -p "$FAKE_BIN" "$BATS_TEST_TMPDIR/main" "$BATS_TEST_TMPDIR/main.feature"
  unset WT_HERDR_AGENT_PROMPT WT_HERDR_KEEP_FOCUS WT_HERDR_NO_DESK
  export HERDR_APP_BIN="$FAKE_BIN/herdr-app"
  export HC_BIN="$FAKE_BIN/hc"
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  export CALL_LOG FAKE_STATE="$BATS_TEST_TMPDIR/state"
  mkdir -p "$FAKE_STATE"
  printf '[layout]\nreview = "tuicr"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"

  FEATURE="$(cd "$BATS_TEST_TMPDIR/main.feature" && pwd -P)"
  export FEATURE
  DESK="$HOME/.local/bin/bercail-desk-agent"
  # How every desk starts: a sub-agent of sp-child's Shell (t9), no tab of its own
  # (no herdr.space), found again by the bercail labels.
  RUN="hc run --bg --json --keep --outlive-parent --no-notify --parent t9 --cwd $FEATURE --label bercail.role=agent --label bercail.space=sp-child $DESK"

  # A fake Herdr app: spaces live in $FAKE_STATE/spaces.json, the shown one in $FAKE_STATE/shown.
  cat >"$FAKE_BIN/herdr-app" <<'EOF'
#!/usr/bin/env bash
printf 'herdr-app %s\n' "$*" >>"$CALL_LOG"
[[ -f "$FAKE_STATE/down" ]] && exit 1
spaces="$FAKE_STATE/spaces.json"
[[ -f "$spaces" ]] || printf '[{"id":"sp-parent","name":"Main","folder":"/main","tabs":[{"terminals":[{"terminal":"t1"}]}]}]' >"$spaces"
[[ -f "$FAKE_STATE/shown" ]] || printf 'sp-parent' >"$FAKE_STATE/shown"
case "$1 ${2:-}" in
  "status ") printf '{"space":"%s"}\n' "$(cat "$FAKE_STATE/shown")" ;;
  "ls ") jq '{spaces: .}' "$spaces" ;;
  "do space.new")
    name="$4"; folder="$6"
    jq --arg n "$name" --arg f "$folder" \
      '. + [{id:"sp-child",name:$n,folder:$f,tabs:[{terminals:[{terminal:"t9"}]}]}]' "$spaces" >"$spaces.tmp"
    mv "$spaces.tmp" "$spaces"
    printf 'sp-child' >"$FAKE_STATE/shown"
    printf '{"space":"sp-child","tab":"tb1","terminal":"t9"}\n' ;;
  "do space.select") printf '%s' "$4" >"$FAKE_STATE/shown"; echo '{"ok":true}' ;;
  "do space.close")
    jq --arg id "$4" 'map(select(.id != $id))' "$spaces" >"$spaces.tmp"
    mv "$spaces.tmp" "$spaces"; echo '{"ok":true}' ;;
  *) echo '{"ok":true}' ;;
esac
EOF
  chmod +x "$FAKE_BIN/herdr-app"

  # A fake hc: one live desk (t5) in sp-child when $FAKE_STATE/desk exists.
  cat >"$FAKE_BIN/hc" <<'EOF'
#!/usr/bin/env bash
printf 'hc %s\n' "$*" >>"$CALL_LOG"
[[ "$1" != run ]] || printf 'TERM=%s\n' "$TERM" >>"$CALL_LOG"
case "$1" in
  ls)
    all='[{"address":"t9","state":"live","labels":{}}]'
    [[ ! -f "$FAKE_STATE/desk" ]] \
      || all='[{"address":"t9","state":"live","labels":{}},{"address":"t5","state":"live","labels":{"bercail.role":"agent","bercail.space":"sp-child"}}]'
    # --label K=V filters, as hc's do.
    want='[]'
    while [[ $# -gt 0 ]]; do
      [[ "$1" != --label ]] || want="$(jq -c --arg kv "$2" '. + [$kv]' <<<"$want")"
      shift
    done
    jq -c --argjson w "$want" '{terminals: [.[] | select(. as $t | all($w[]; $t.labels[split("=")[0]] == (split("=")[1:] | join("="))))
      | {address, state}]}' <<<"$all" ;;
  get)
    if [[ "$2" == t5 ]]; then
      echo '{"address":"t5","labels":{"bercail.role":"agent","bercail.space":"sp-child"}}'
    else
      # A terminal's live folder, when $FAKE_STATE/cwd-<address> names one.
      jq -nc --arg a "$2" --arg c "$(cat "$FAKE_STATE/cwd-$2" 2>/dev/null)" \
        '{address: $a, labels: {}} + (if $c == "" then {} else {cwd: $c} end)'
    fi ;;
  run) echo '{"address":"t10"}' ;;
  *) echo '{}' ;;
esac
EOF
  chmod +x "$FAKE_BIN/hc"

  # shellcheck source=/dev/null
  source "$ROOT/config/worktrunk/herdr-layout.sh"
}

# The checkout's space (sp-child) is open. The log is cleared so the call under
# test is what remains. A desk may already have started; the fake does not
# record it unless $FAKE_STATE/desk exists.
open_space() {
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  : >"$CALL_LOG"
}

@test "linked path main.feature labels Feature_Main" {
  local got
  got="$(_wt_generate_session_name "$BATS_TEST_TMPDIR/main.feature")"
  [[ "$got" == "Feature_Main" ]] || fail "session name: expected Feature_Main got $got"
}

# Slashes become dashes, as worktrunk's sanitize makes the folder (Simon, Q380).
@test "sibling and nested worktree layouts both label Branch_Repo, with a dotted or slashed branch" {
  local w="$BATS_TEST_TMPDIR/work" got
  git_init "$w/app"
  git -C "$w/app" worktree add -q -b feat/x "$w/app.feat-x"
  git -C "$w/app" worktree add -q -b v0.18-fix "$w/app.v0.18-fix"
  git -C "$w/app" worktree add -q -b topic "$w/app.custom-topic"
  git -C "$w/app" worktree add -q --detach "$w/app.review-12"
  git_init "$w/lesentiel/lesentiel"
  git -C "$w/lesentiel/lesentiel" worktree add -q -b explore-kvmd-api "$w/lesentiel/explore-kvmd-api"
  git -C "$w/lesentiel/lesentiel" worktree add -q -b v1.2 "$w/lesentiel/v1.2"
  git -C "$w/lesentiel/lesentiel" worktree add -q -b ui/foldkit "$w/lesentiel/ui-foldkit"
  git -C "$w/lesentiel/lesentiel" worktree add -q --detach "$w/lesentiel/lesentiel.review-7"
  for want in "app.feat-x Feat-x_App" "app.v0.18-fix V0.18-fix_App" "app.review-12 Review-12_App" "app.custom-topic Topic_App" \
    "lesentiel/ui-foldkit Ui-foldkit_Lesentiel" \
    "lesentiel/explore-kvmd-api Explore-kvmd-api_Lesentiel" "lesentiel/v1.2 V1.2_Lesentiel" \
    "lesentiel/lesentiel.review-7 Review-7_Lesentiel"; do
    got="$(_wt_generate_session_name "$w/${want%% *}")"
    [[ "$got" == "${want#* }" ]] || fail "${want%% *}: expected ${want#* } got $got"
  done
}

@test "layout create opens a space for the checkout, keeps the shown space, and starts a desk with no config" {
  : >"$CALL_LOG"
  rm -f "$XDG_CONFIG_HOME/bercail/config.toml"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qF "herdr-app do space.new --name Main_Feature --folder $FEATURE --tab Shell" "$CALL_LOG" \
    || fail "expected space.new on the checkout; log=$(cat "$CALL_LOG")"
  [[ "$(cat "$FAKE_STATE/shown")" == sp-parent ]] || fail "create must keep the user's space shown"
  grep -qx "$RUN" "$CALL_LOG" || fail "post-start starts the desk with no config; log=$(cat "$CALL_LOG")"
}

@test "layout create reuses the space open on that folder" {
  open_space
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  if grep -q 'space.new' "$CALL_LOG"; then
    fail "an open space must be reused; log=$(cat "$CALL_LOG")"
  fi
}

@test "post-start starts a desk even when enabled is false, leaves a live desk, and skips when handoff asks not to" {
  open_space
  printf '[bstack]\nenabled = false\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qx "$RUN" "$CALL_LOG" || fail "enabled = false does not stop the desk; log=$(cat "$CALL_LOG")"
  [[ "$(cat "$FAKE_STATE/shown")" == sp-parent ]] || fail "the auto-started desk must keep the user's space shown"
  touch "$FAKE_STATE/desk"
  : >"$CALL_LOG"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  if grep -q '^hc \(run\|kill\)' "$CALL_LOG"; then
    fail "post-start must leave a live desk alone; log=$(cat "$CALL_LOG")"
  fi
  rm -f "$FAKE_STATE/desk"
  : >"$CALL_LOG"
  WT_HERDR_NO_DESK=1 wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  if grep -q '^hc run' "$CALL_LOG"; then
    fail "WT_HERDR_NO_DESK (handoff) must skip the desk; log=$(cat "$CALL_LOG")"
  fi
}

@test "handoff starts the desk agent under the Shell, no tab of its own, with its prompt (real TERM)" {
  open_space
  TERM=dumb WT_HERDR_AGENT_PROMPT=bercail-0s1 \
    wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qx "$RUN --prompt bercail-0s1" "$CALL_LOG" \
    || fail "handoff should start the desk under the space's Shell with no command after it; log=$(cat "$CALL_LOG")"
  grep -qx 'TERM=xterm-256color' "$CALL_LOG" || fail "a headless caller's TERM=dumb must not reach the desk; log=$(cat "$CALL_LOG")"
}

@test "handoff refuses to replace a live desk agent" {
  open_space
  touch "$FAKE_STATE/desk"
  local out
  out="$(WT_HERDR_AGENT_PROMPT=bercail-0s2 wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>&1)" && fail "$out"
  [[ "$out" == *"already has desk t5"* ]]
  ! grep -Eq '^hc (kill|rm|run) ' "$CALL_LOG"
}

@test "handoff requires a prompt" {
  open_space
  if wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>/dev/null; then
    fail "handoff without WT_HERDR_AGENT_PROMPT must fail"
  fi
}

@test "default agent is bercail-desk-agent with no prompt; issue labels only when set" {
  open_space
  WT_HERDR_AGENT_PROMPT='Your job is beads issue bercail-0s1: Fix login.' \
    WT_HERDR_ISSUE=bercail-0s1 WT_HERDR_ISSUE_TITLE='Fix login' \
    wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -q -- '--label bercail.issue=bercail-0s1' "$CALL_LOG" || fail "issue label missing: $(cat "$CALL_LOG")"
  grep -q -- '--label bercail.issue_title=Fix login' "$CALL_LOG" || fail "title label missing: $(cat "$CALL_LOG")"
  : >"$CALL_LOG"
  WT_HERDR_AGENT_PROMPT=x \
    wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  if grep -q 'bercail.issue' "$CALL_LOG"; then
    fail "no issue env, no issue label: $(cat "$CALL_LOG")"
  fi
  : >"$CALL_LOG"
  WT_HERDR_AGENT_PROMPT=ignored wt_herdr_start_default_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qx "$RUN" "$CALL_LOG" \
    || fail "default agent is bercail-desk-agent's pick, without a prompt; log=$(cat "$CALL_LOG")"
  : >"$CALL_LOG"
  WT_HERDR_ISSUE=bercail-0s1 WT_HERDR_ISSUE_TITLE='Fix login' WT_HERDR_AGENT_PROMPT=ignored \
    wt_herdr_start_default_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  if grep -q 'bercail.issue' "$CALL_LOG"; then
    fail "default agent must not inherit issue labels: $(cat "$CALL_LOG")"
  fi
  grep -qx "$RUN" "$CALL_LOG" || fail "default agent argv unchanged: $(cat "$CALL_LOG")"
}

@test "a handoff --model reaches the desk agent and its label; a default start drops it" {
  local model=claude-bridge/fable:high
  open_space
  WT_HERDR_AGENT_PROMPT=bercail-0s1 WT_HERDR_MODEL="$model" \
    wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qx "hc run --bg --json --keep --outlive-parent --no-notify --parent t9 --cwd $FEATURE --label bercail.role=agent --label bercail.space=sp-child --label bercail.model=$model $DESK --prompt bercail-0s1 --model $model" "$CALL_LOG" \
    || fail "the desk runs bercail-desk-agent --model, labelled with it; log=$(cat "$CALL_LOG")"
  : >"$CALL_LOG"
  WT_HERDR_MODEL="$model" wt_herdr_start_default_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"
  grep -qx "$RUN" "$CALL_LOG" || fail "a default start runs the lead's model; log=$(cat "$CALL_LOG")"
}

@test "a space with no Shell terminal gets no desk" {
  open_space
  cp "$FAKE_STATE/spaces.json" "$FAKE_STATE/spaces.bak"
  jq 'map(if .id == "sp-child" then .tabs = [] else . end)' "$FAKE_STATE/spaces.bak" >"$FAKE_STATE/spaces.json"
  if wt_herdr_start_default_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>/dev/null; then
    fail "a space with no Shell terminal must not get a desk"
  fi
  if grep -q '^hc run' "$CALL_LOG"; then
    fail "no Shell, no hc run; log=$(cat "$CALL_LOG")"
  fi
}

@test "layout close closes only the named space" {
  open_space
  wt_herdr_layout_close "Main_Feature"
  grep -qF 'herdr-app do space.close --id sp-child --confirmed true' "$CALL_LOG" \
    || fail "close should close the space by name; log=$(cat "$CALL_LOG")"
  : >"$CALL_LOG"
  wt_herdr_layout_close "Nope_Main"
  if grep -q 'space.close' "$CALL_LOG"; then
    fail "close must ignore unknown names"
  fi
}

@test "layout close finds the space by worktree path after the checkout's branch changed" {
  # post-remove expands S from the new branch, so only the path still finds it.
  local wt="$BATS_TEST_TMPDIR/main.renamed" dir id
  git init -q -b branch-a "$wt"
  dir="$(cd "$wt" && pwd -P)"
  wt_herdr_layout_create "Branch-a_Main" "$wt"
  id="$(jq -r --arg f "$dir" '.[] | select(.folder == $f) | .id' "$FAKE_STATE/spaces.json")"
  [[ -n "$id" ]] || fail "expected a space on $dir; spaces=$(cat "$FAKE_STATE/spaces.json")"
  git -C "$wt" checkout -q -b branch-b
  rm -rf "$wt"
  : >"$CALL_LOG"
  wt_herdr_layout_close "Branch-b_Main" "$wt"
  grep -qxF "herdr-app do space.close --id $id --confirmed true" "$CALL_LOG" \
    || fail "close should find the space by the removed worktree's path; log=$(cat "$CALL_LOG")"
  [[ "$(cat "$FAKE_STATE/shown")" == sp-parent ]] || fail "close must keep the user's space shown"
}

@test "with neither a window nor hc, post-start skips the space and a handoff fails" {
  touch "$FAKE_STATE/down"
  printf '#!/bin/sh\nexit 1\n' >"$FAKE_BIN/hc"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>/dev/null \
    || fail "post-start must not fail wt when nothing answers"
  if WT_HERDR_AGENT_PROMPT=x wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>/dev/null; then
    fail "handoff must fail when nothing answers"
  fi
  if grep -q '^herdr-app do\|^hc run' "$CALL_LOG"; then
    fail "nothing answers, nothing is made; log=$(cat "$CALL_LOG")"
  fi
}

# No window on this machine: the app answers nothing, and hc is a stand-in core
# whose terminals are in $HC_STATE (tests/fixtures/hc-core).
headless() {
  touch "$FAKE_STATE/down"
  cp "$ROOT/tests/fixtures/hc-core" "$FAKE_BIN/hc"
  export HC_STATE="$FAKE_STATE/hc.json" HC_LOG="$CALL_LOG"
}

# The live terminals of the stand-in core carrying label $1 (=$2 when given).
live_with() {
  jq -c --arg k "$1" --arg v "${2:-}" \
    '[.[] | select(.state == "live" and .labels[$k] != null and ($v == "" or .labels[$k] == $v))]' "$HC_STATE"
}

@test "with no window, post-start makes the space a kept labelled Shell and starts the desk under it" {
  local shells shell space desks
  headless
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" \
    || fail "headless post-start failed; log=$(cat "$CALL_LOG")"
  shells="$(live_with herdr.space)"
  [[ "$(jq length <<<"$shells")" -eq 1 ]] || fail "one Shell for the space: $(cat "$HC_STATE")"
  shell="$(jq -r '.[0].address' <<<"$shells")"
  space="$(jq -r '.[0].labels["herdr.space"]' <<<"$shells")"
  [[ "$space" =~ ^sp[0-9a-f]{32}$ ]] || fail "the space id looks like the app's: $space"
  jq -e --arg f "$FEATURE" '.[0] | .cwd == $f and .parent == null
    and (.labels["herdr.tab"] | test("^tb[0-9a-f]{32}$")) and .labels["bercail.space_name"] == "Main_Feature"' \
    <<<"$shells" >/dev/null || fail "the Shell: in the checkout, no parent, a tab, the space's name: $shells"
  grep -q "^run --bg --keep --no-parent --no-notify --cwd $FEATURE --label herdr.space=$space " "$CALL_LOG" \
    || fail "the Shell is kept and outlives the caller; log=$(cat "$CALL_LOG")"
  desks="$(live_with bercail.role agent)"
  jq -e --arg p "$shell" --arg s "$space" --arg f "$FEATURE" \
    'length == 1 and .[0].parent == $p and .[0].labels["bercail.space"] == $s and .[0].cwd == $f' <<<"$desks" >/dev/null \
    || fail "one desk, a sub-agent of the Shell, labelled with the raw space id: $desks"
  if grep -q '^herdr-app do' "$CALL_LOG"; then
    fail "no window, no app commands, no focus change; log=$(cat "$CALL_LOG")"
  fi
}

@test "with no window, post-start reuses its space and desk, and a handoff refuses replacement" {
  local space desk
  headless
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" || fail "first post-start"
  space="$(live_with herdr.space | jq -r '.[0].labels["herdr.space"]')"
  desk="$(live_with bercail.role agent | jq -r '.[0].address')"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" || fail "second post-start"
  [[ "$(live_with herdr.space | jq length)" -eq 1 && "$(live_with bercail.role agent | jq -r '.[].address')" == "$desk" ]] \
    || fail "the second post-start must reuse both: $(cat "$HC_STATE")"
  : >"$CALL_LOG"
  if WT_HERDR_AGENT_PROMPT=bercail-0s1 wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature"; then
    fail "headless handoff must refuse replacement"
  fi
  [[ "$(live_with herdr.space | jq length)" -eq 1 ]]
  live_with bercail.role agent | jq -e --arg d "$desk" --arg s "$space" \
    'length == 1 and .[0].address == $d and .[0].labels["bercail.space"] == $s' >/dev/null
  ! grep -Eq '^(kill|rm|run) ' "$CALL_LOG"
}

@test "a terminal that ends between hc ls and hc get leaves the desk's ownership known, and the desk starts" {
  headless
  # Another folder's terminal, listed live, is gone once read: hc get says not_found.
  mv "$FAKE_BIN/hc" "$FAKE_BIN/hc-core"
  cat >"$FAKE_BIN/hc" <<'EOF'
#!/usr/bin/env bash
[[ "$1 ${2:-}" != "get t-gone" ]] || { printf '{"error":{"kind":"not_found"}}\n'; exit 3; }
exec "${0%/*}/hc-core" "$@"
EOF
  chmod +x "$FAKE_BIN/hc"
  jq -n '[{address:"t-gone",cwd:"/elsewhere",parent:null,labels:{},state:"live"}]' >"$HC_STATE"
  local out
  out="$(WT_HERDR_AGENT_PROMPT=bercail-0s1 wt_herdr_handoff_agent "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" 2>&1)" \
    || fail "the handoff failed: $out"
  [[ "$out" != *UNKNOWN* ]] || fail "$out"
  [[ "$(live_with bercail.role agent | jq length)" -eq 1 ]] || fail "one desk: $(cat "$HC_STATE")"
}

@test "a space's desk with no address in hc's answer leaves ownership UNKNOWN, not deskless" {
  printf '#!/bin/sh\necho %s\n' "'{\"terminals\":[{\"state\":\"live\"}]}'" >"$FAKE_BIN/hc"
  if _wt_herdr_space_desk sp-child; then
    fail "a matching terminal hc gives no address for must not read as no desk"
  fi
}

@test "with no window, two post-starts at once on one checkout make one space and one desk" {
  need flock
  headless
  export HC_RUN_DELAY=0.5
  local a b
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" &
  a=$!
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" &
  b=$!
  # Not a bare wait: with BATS_TEST_TIMEOUT set, bats's watchdog is a child too.
  wait "$a" "$b"
  [[ "$(live_with herdr.space | jq length)" -eq 1 ]] || fail "one Shell: $(cat "$HC_STATE")"
  [[ "$(live_with bercail.role agent | jq length)" -eq 1 ]] || fail "one desk: $(cat "$HC_STATE")"
}

@test "with no window, a terminal of any space or a desk on the main checkout keeps it from another; a helper there does not" {
  local folder t
  headless
  folder="$(cd "$BATS_TEST_TMPDIR/main" && pwd -P)"
  for t in '{"labels":{"herdr.space":"sp1","herdr.tab":"tb1"}}' '{"labels":{"bercail.role":"agent","bercail.space":"sp2"}}'; do
    jq -n --arg f "$folder" --argjson t "$t" '[{address:"t1",cwd:$f,parent:null,state:"live"} + $t]' >"$HC_STATE"
    : >"$CALL_LOG"
    wt_herdr_main_space "$folder" || fail "main space failed for $t"
    if grep -q '^run ' "$CALL_LOG"; then
      fail "a space already sits on the main checkout ($t); log=$(cat "$CALL_LOG")"
    fi
  done
  jq -n --arg f "$folder" '[{address:"t1",cwd:$f,parent:"t0",labels:{"bercail.role":"bstack-builder"},state:"live"}]' >"$HC_STATE"
  wt_herdr_main_space "$folder" || fail "main space failed"
  live_with herdr.space | jq -e 'length == 1 and .[0].labels["bercail.space_name"] == "_Main"' >/dev/null \
    || fail "a helper in the folder does not stop the main checkout's Shell space: $(cat "$HC_STATE")"
}

@test "with no window, a window's Shell someone cd'd into the checkout does not get its desk" {
  headless
  jq -n --arg f "$FEATURE" '[{address:"t1",cwd:$f,parent:null,state:"live",labels:{"herdr.space":"sp-main","herdr.tab":"tb1"}}]' >"$HC_STATE"
  wt_herdr_layout_create "Main_Feature" "$BATS_TEST_TMPDIR/main.feature" || fail "post-start failed; log=$(cat "$CALL_LOG")"
  live_with bercail.role agent | jq -e 'length == 1 and .[0].labels["bercail.space"] != "sp-main" and .[0].parent != "t1"' >/dev/null \
    || fail "the desk goes to a space of its own, not the cd'd Shell's: $(cat "$HC_STATE")"
}

# A main checkout on branch trunk, which bercail labels Trunk_Repo.
main_repo() {
  REPO="$BATS_TEST_TMPDIR/repo"
  git init -q -b trunk "$REPO"
  REPO="$(cd "$REPO" && pwd -P)"
}

@test "a main checkout with no space gets a plain shell space, and the shown space stays" {
  main_repo
  : >"$CALL_LOG"
  # From inside the checkout: a terminal hc knows no folder for is not on it.
  (cd "$REPO" && wt_herdr_main_space "$REPO") || fail "main space failed; log=$(cat "$CALL_LOG")"
  grep -qxF "herdr-app do space.new --name Trunk_Repo --folder $REPO --tab Shell" "$CALL_LOG" \
    || fail "expected space.new on the main checkout; log=$(cat "$CALL_LOG")"
  if grep -q '^hc run' "$CALL_LOG"; then
    fail "the main checkout's space is a plain shell, no desk; log=$(cat "$CALL_LOG")"
  fi
  [[ "$(cat "$FAKE_STATE/shown")" == sp-parent ]] || fail "the shown space must stay sp-parent"
}

@test "a space made on the main checkout, on any machine, or whose shell is there now, is kept" {
  main_repo
  local layout
  for layout in \
    '[{"id":"sp-r","name":"Repo","folder":"'"$REPO"'","machine":"box","tabs":[{"terminals":[{"terminal":"t1"}]}]}]' \
    '[{"id":"sp-h","name":"repo","folder":"/home","machine":null,"tabs":[{"terminals":[{"terminal":"t1"}]}]}]'; do
    printf '%s' "$layout" >"$FAKE_STATE/spaces.json"
    printf '%s' "$REPO" >"$FAKE_STATE/cwd-t1"
    : >"$CALL_LOG"
    wt_herdr_main_space "$REPO" || fail "main space failed for $layout"
    if grep -q 'space.new' "$CALL_LOG"; then
      fail "a space already sits on the main checkout ($layout); log=$(cat "$CALL_LOG")"
    fi
  done
}

@test "with no window, a main checkout with no space gets a plain Shell space through hc" {
  main_repo
  headless
  wt_herdr_main_space "$REPO" || fail "headless main space failed; log=$(cat "$CALL_LOG")"
  live_with herdr.space | jq -e --arg r "$REPO" 'length == 1 and .[0].cwd == $r and .[0].labels["bercail.space_name"] == "Trunk_Repo"' >/dev/null \
    || fail "one Shell space on the main checkout, named Trunk_Repo: $(cat "$HC_STATE")"
  [[ "$(live_with bercail.role agent | jq length)" -eq 0 ]] || fail "the main checkout's space has no desk: $(cat "$HC_STATE")"
}
