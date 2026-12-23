#!/usr/bin/env bats
# Fixtures contain shell code whose variables must expand only when executed.
# Each @test runs in its own process, so its exports are meant to end with it.
# shellcheck disable=SC2016,SC2030,SC2031

setup() {
  load test_helper
  # shellcheck source=tests/handoff_spawn.bash
  source "$BATS_TEST_DIRNAME/handoff_spawn.bash"
  isolate
  set -o pipefail
  # shellcheck disable=SC1091
  source "$ROOT/skills/handoff/scripts/handoff-spawn"
  # _bd_stub logs here, also when a $(...) subshell runs it.
  export BD_COMMENTS="$BATS_TEST_TMPDIR/bd-comments"
  ISSUE="bercail-0s1"
}

# A Pi whose --list-models knows claude-bridge/fable and logs its argv.
_pi_lists_models() {
  local stub="$BATS_TEST_TMPDIR/bin/pi-lists"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
printf '%s\0' "$@" | jq -Rsc 'split("\u0000") | .[:-1]' >>"$PI_LIST_LOG"
[[ " $* " == *" --list-models "* ]] || exit 3
printf 'provider       model         context  max-out  thinking  images\n'
printf 'claude-bridge  fable         1M       128K     yes       yes\n'
printf 'claude-bridge  lead-model    1M       128K     yes       yes\n'
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub" PI_LIST_LOG="$BATS_TEST_TMPDIR/pi-list.log"
  : >"$PI_LIST_LOG"
}

@test "a --branch --model desk runs the lead on that model, labelled and logged" {
  local out lead
  _desk_fixture model-branch
  _pi_lists_models
  out="$(_desk_spawn --model claude-bridge/fable 2>"$BATS_TEST_TMPDIR/model-branch.err")" \
    || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/model-branch.err")"
  lead="$HANDOFF_PI_PROFILE/lead.json"
  jq -e --arg e "$(jq -r '.[6]' "$lead")" '.[0:3] == ["--offline", "--list-models", "--no-extensions"]
    and index(["-e", "npm:pi-claude-bridge@0.12.0"]) and index(["-e", $e]) and (index("--model") | not)' \
    "$PI_LIST_LOG" >/dev/null || fail "Pi lists models with the lead's extensions: $(cat "$PI_LIST_LOG")"
  printf '%s' "$out" | jq -e '.model == "claude-bridge/fable:high" and .agent_started == true' >/dev/null \
    || fail "no thinking level takes the lead's: $out"
  jq -e '.model == "claude-bridge/fable:high"' "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null \
    || fail "handoffs.jsonl: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  jq -e --arg desk "$DESK_HOME/.local/bin/bercail-desk-agent" '
    index("bercail.model=claude-bridge/fable:high")
    and .[index($desk) + 1:] == ["--prompt", .[index($desk) + 2], "--model", "claude-bridge/fable:high"]' \
    "$DESK_ARGV" >/dev/null || fail "the desk gets --model and its label: $(cat "$DESK_ARGV")"
  rm -rf "$DESK_REPO.feat"
  git -C "$DESK_REPO" worktree prune
  git -C "$DESK_REPO" branch -qD feat
  local rc=0
  out="$(_desk_spawn --model claude-bridge/fable:low 2>&1)" || rc=$?
  [[ "$rc" != 0 && "$out" == *"original task already has a handoff"* ]] \
    || fail "deleting a checkout must not authorize replacement of its owner: $out"
}

@test "a --branch spawn without --model runs the lead's and checks nothing" {
  local out
  _desk_fixture lead-branch
  _pi_lists_models
  out="$(_desk_spawn 2>&1)" || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e 'has("model") | not' >/dev/null || fail "no model in the JSON: $out"
  [[ ! -s "$PI_LIST_LOG" ]] || fail "no model, no list: $(cat "$PI_LIST_LOG")"
  jq -e 'any(.[]; test("model")) | not' "$DESK_ARGV" >/dev/null || fail "no --model or label: $(cat "$DESK_ARGV")"
}

@test "an unknown or malformed --model is refused before a worktree" {
  local out rc=0
  _desk_fixture bad-model
  _pi_lists_models
  out="$(_desk_spawn --model claude-bridge/nope:high 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "an unknown model should exit 1, got $rc ($out)"
  [[ "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "unknown model message: $out"
  [[ ! -e "$DESK_REPO.feat" && ! -s "$DESK_HC_LOG" ]] || fail "nothing starts on an unknown model"
  rc=0
  out="$(_desk_spawn --model fable 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"--model takes PROVIDER/MODEL[:thinking]"* ]] || fail "a bare id is refused: $rc $out"
  printf '#!/bin/sh\nexit 1\n' >"$HANDOFF_PI_BIN"
  rc=0
  out="$(_desk_spawn --model claude-bridge/fable 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"pi --list-models failed"* ]] || fail "a failing Pi is refused: $rc $out"
  [[ ! -e "$DESK_REPO.feat" ]] || fail "no worktree when the model cannot be checked"
}

@test "GPT-only headless handoff blocks a stale mixed lead without a model override" {
  _pi_ready
  mkdir -p "$HOME/.config/bercail"
  printf '[bstack]\ngpt_only = true\n' >"$HOME/.config/bercail/config.toml"
  if handoff_pi_prepare; then fail 'headless handoff accepted the old profile'; fi
  [[ "$HANDOFF_PI_BLOCK" == *GPT-only* ]]
}

@test "GPT-only handoff rejects even a listed Claude override before dispatch" {
  local out
  _pi_ready
  _pi_lists_models
  printf 'gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.2-sol#high\n' >"$HANDOFF_PI_PROFILE/models"
  out="$("$ROOT/skills/handoff/scripts/handoff-spawn" --check-model claude-bridge/fable:low 2>&1)" && fail "accepted Fable"
  [[ "$out" == *GPT-only* ]] || fail "$out"
}

@test "--check-model says whether Pi lists a model, for Shep too, and starts nothing" {
  local out rc=0 spawn="$ROOT/skills/handoff/scripts/handoff-spawn"
  _pi_ready
  _pi_lists_models
  BERCAIL_ROLE=shep "$spawn" --check-model claude-bridge/fable:low || fail "a listed model passes"
  jq -e --arg e "$(jq -r '.[6]' "$HANDOFF_PI_PROFILE/lead.json")" '.[0:3] == ["--offline", "--list-models", "--no-extensions"] and index(["-e", $e])' \
    "$PI_LIST_LOG" >/dev/null || fail "Pi lists models with the lead's extensions: $(cat "$PI_LIST_LOG")"
  out="$(BERCAIL_ROLE=shep "$spawn" --check-model claude-bridge/nope 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "$rc $out"
  [[ "$(wc -l <"$PI_LIST_LOG")" -eq 2 ]] || fail "one list per check: $(cat "$PI_LIST_LOG")"
  _desk_fixture check-empty
  rc=0
  out="$(_desk_spawn --check-model '' 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"--check-model takes PROVIDER/MODEL"* ]] || fail "an empty model is refused: $rc $out"
  [[ ! -e "$DESK_REPO.feat" && ! -s "$DESK_HC_LOG" && ! -e "$DESK_STATE/bercail/handoffs.jsonl" ]] || fail "an empty check started a desk"
}

@test "headless --model swaps only the model; an unknown one starts nothing" {
  local wt="$BATS_TEST_TMPDIR/model-headless" out base rc=0
  _start_fixture "$wt"
  base="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" --dry-run)"
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" \
    --dry-run --model claude-bridge/fable)"
  jq -en --argjson a "$base" --argjson b "$out" '
    $b.model == "claude-bridge/fable:high"
    and ($b.command | index("--model")) == ($a.command | index("--model"))
    and $b.command[($b.command | index("--model")) + 1] == "claude-bridge/fable:high"
    and ($a.command | map(select(. != $a.session_id and . != $a.model)))
      == ($b.command | map(select(. != $b.session_id and . != $b.model)))' >/dev/null \
    || fail "only the model changes: $base vs $out"
  _pi_lists_models
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" \
    --model claude-bridge/nope 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "unknown model: $rc $out"
  jq -e 'all(.[]; index("--list-models"))' -s "$PI_LIST_LOG" >/dev/null || fail "Pi only listed models: $(cat "$PI_LIST_LOG")"
  [[ ! -s "$BD_COMMENTS" && ! -e "$wt/.bercail/handoff-result.json" ]] || fail "an unknown model comments and writes nothing"
}

_pi_profile() {
  local profile="$BATS_TEST_TMPDIR/pi-profile" guard="$BATS_TEST_TMPDIR/pi-profile/extensions/guard.ts"
  mkdir -p "$profile/extensions" "$profile/agents"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$profile/extensions/"
  printf '// guard\n' >"$guard"
  jq -n --arg guard "$guard" --arg model "claude-bridge/lead-model:high" \
    --arg prompts "$profile/prompts" --arg instructions "$profile/instructions.md" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard,"--prompt-template",$prompts,"--append-system-prompt",$instructions]' \
    >"$profile/lead.json"
  printf '%s' "$profile"
}

@test "git in a headless run's Pi opens no editor: a commit with no -m returns at once" {
  local lead stage
  lead="$(_pi_profile)/lead.json"
  for stage in bstack autopilot; do
    rm -rf "$BATS_TEST_TMPDIR/editors" "$BATS_TEST_TMPDIR/editor-opened"
    pi_runs_git_editors
    handoff_build_pi_argv "$BATS_TEST_TMPDIR/bin/pi" aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee "Your job" "$stage" "$lead" "" "$BATS_TEST_TMPDIR"
    no_git_editor_opened "$(export GIT_MERGE_AUTOEDIT=yes; "${HANDOFF_START_ARGV[@]}")" || return
  done
}

@test "headless bstack and autopilot run Pi" {
  local saved_profile="${HANDOFF_PI_PROFILE-}"
  local profile wt out err rc=0 sid stub
  profile="$(_pi_profile)"
  export HANDOFF_PI_PROFILE="$profile"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/bin/pi-missing"
  wt="$BATS_TEST_TMPDIR/pi-dry"
  mkdir -p "$wt"
  _bd_stub

  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e --arg bin "$HANDOFF_PI_BIN" --arg profile "$profile" --arg model "claude-bridge/lead-model:high" --arg id "$ISSUE" '
    .dry_run == true and .binary == "pi" and .model == $model and .stage == "bstack"
    and .command[0:16] == ["env","-u","ANTHROPIC_API_KEY","-u","ANTHROPIC_BASE_URL","-u","ANTHROPIC_AUTH_TOKEN","-u","BERCAIL_ROLE","-u","HC_TERMINAL_ID","-u","ENTIRE_PI_NESTED","GIT_EDITOR=true","GIT_SEQUENCE_EDITOR=true","GIT_MERGE_AUTOEDIT=no"]
    and (any(.command[]; . == "BERCAIL_ROLE=autopilot") | not)
    and .command[16] == $bin
    and .command[17:21] == ["-p","--mode","json","--session-id"]
    and (.command[21] | test("^[0-9a-fA-F-]{36}$"))
    and .session_id == .command[21]
    and .command[(.command | index("--model")) + 1] == $model
    and any(.command[]; . == ($profile + "/extensions/guard.ts"))
    and any(.command[]; . == ($profile + "/agents/bstack-headless.md"))
    and (any(.command[]; . == ($profile + "/agents/bstack-autopilot.md")) | not)
    and (any(.command[]; . == "--add-dir") | not)
    and .command[-2] == "--"
    and (.command[-1] | startswith("Your job is beads issue " + $id))
  ' >/dev/null || fail "bstack pi argv: $out"

  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e --arg bin "$HANDOFF_PI_BIN" --arg profile "$profile" '
    .binary == "pi" and .stage == "autopilot"
    and .command[0:16] == ["env","-u","ANTHROPIC_API_KEY","-u","ANTHROPIC_BASE_URL","-u","ANTHROPIC_AUTH_TOKEN","-u","BERCAIL_ROLE","-u","HC_TERMINAL_ID","-u","ENTIRE_PI_NESTED","GIT_EDITOR=true","GIT_SEQUENCE_EDITOR=true","GIT_MERGE_AUTOEDIT=no"]
    and .command[16] == "BERCAIL_ROLE=autopilot"
    and .command[17] == $bin
    and .command[18:22] == ["-p","--mode","json","--session-id"]
    and any(.command[]; . == ($profile + "/agents/bstack-headless.md"))
    and any(.command[]; . == ($profile + "/agents/bstack-autopilot.md"))
    and .command[-2] == "--"
  ' >/dev/null || fail "autopilot pi argv: $out"

  sid=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume "$sid" --dry-run)"
  printf '%s' "$out" | jq -e --arg sid "$sid" '.resume == true and .session_id == $sid and .command[(.command | index("--session-id")) + 1] == $sid and (any(.command[]; . == "--resume") | not)' >/dev/null \
    || fail "pi resume reuses the uuid: $out"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume ses_abc --dry-run 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "ses_ resume should fail"
  grep -q 'must be a uuid' <<<"$err" || fail "non-uuid resume message: $err"

  export HANDOFF_PI_PROFILE="$BATS_TEST_TMPDIR/no-pi-profile"
  mkdir -p "$HANDOFF_PI_PROFILE"
  rm -f "$wt/.bercail/handoff-result.json"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing lead.json should fail a dry run"
  grep -q 'bercail update' <<<"$err" || fail "missing lead.json dry-run message: $err"
  [[ ! -e "$wt/.bercail/handoff-result.json" ]] || fail "a dry run writes no result file"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing lead.json should block"
  jq -e '.status == "blocked" and (.summary | test("bercail update"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing lead.json result: $(cat "$wt/.bercail/handoff-result.json") $err"
  rm -f "$wt/.bercail/handoff-result.json"
  jq -n --arg model "claude-bridge/lead-model:high" '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0"]' >"$HANDOFF_PI_PROFILE/lead.json"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing guard should block"
  jq -e '.status == "blocked" and (.summary | test("guard")) and (.summary | test("bercail update"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing guard result: $(cat "$wt/.bercail/handoff-result.json")"
  export HANDOFF_PI_PROFILE="$profile"

  stub="$BATS_TEST_TMPDIR/bin/pi"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${PI_STUB_MODE:-}" == error ]]; then
  printf '%s\n' '{"type":"session","version":3,"id":"bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"}'
  printf '%s\n' '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"provider exploded"}}'
  exit 0
fi
printf '%s\n' '{"type":"session","version":3,"id":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}'
printf '%s\n' '{"type":"agent_settled"}'
jq -nc '{status:"ready", summary:"wrote the fix"}' >"$BERCAIL_RESULT_PATH"
exit 0
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  local runwt="$BATS_TEST_TMPDIR/pi-run" errf="$BATS_TEST_TMPDIR/pi-header.err"
  mkdir -p "$runwt"
  out="$(cd "$runwt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$runwt" 2>"$errf")"
  grep -q 'using the header' "$errf" || fail "header mismatch should be said: $(cat "$errf")"
  jq -e '.status == "ready" and .session_id == "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"' "$runwt/.bercail/handoff-result.json" >/dev/null \
    || fail "header session: $(cat "$runwt/.bercail/handoff-result.json")"
  grep -q "stage bstack, headless pi, worktree $runwt" "$BD_COMMENTS" \
    || fail "handoff should comment the worktree on the issue: $(cat "$BD_COMMENTS")"

  export PI_STUB_MODE=error
  local failwt="$BATS_TEST_TMPDIR/pi-fail"
  mkdir -p "$failwt"
  rc=0
  out="$(cd "$failwt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$failwt" 2>"$BATS_TEST_TMPDIR/pi-fail.err")" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "pi exit 0 with an error message_end should fail"
  jq -e '.status == "failed" and .session_id == "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff" and (has("reason") | not)' \
    "$failwt/.bercail/handoff-result.json" >/dev/null \
    || fail "pi provider error result: $(cat "$failwt/.bercail/handoff-result.json")"
  unset PI_STUB_MODE

  if [[ -n "$saved_profile" ]]; then export HANDOFF_PI_PROFILE="$saved_profile"; else unset HANDOFF_PI_PROFILE; fi
  unset HANDOFF_PI_BIN
}

@test "an aborted Pi turn fails the handoff" {
  local profile wt rc=0 err stub
  profile="$(_pi_profile)"
  export HANDOFF_PI_PROFILE="$profile"
  _bd_stub
  stub="$BATS_TEST_TMPDIR/bin/pi"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' '{"type":"session","version":3,"id":"cccccccc-dddd-4eee-8fff-000000000000"}'
printf '%s\n' '{"type":"message_end","message":{"role":"assistant","stopReason":"aborted","errorMessage":"turn aborted"}}'
jq -nc '{status:"ready", summary:"wrote the fix"}' >"$BERCAIL_RESULT_PATH"
exit 0
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  wt="$BATS_TEST_TMPDIR/pi-abort"
  mkdir -p "$wt"
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "an aborted turn must not succeed: $err $(cat "$wt/.bercail/handoff-result.json" 2>/dev/null)"
  jq -e '.status == "failed" and .session_id == "cccccccc-dddd-4eee-8fff-000000000000" and (has("reason") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "aborted turn result: $(cat "$wt/.bercail/handoff-result.json" 2>/dev/null) $err"
  unset HANDOFF_PI_BIN HANDOFF_PI_PROFILE
}
