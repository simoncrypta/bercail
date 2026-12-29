#!/usr/bin/env bats
# Each @test is its own process: a variable one exports does not reach another.
# The libraries read YES, DRY_RUN, and the BSTACK_* locals the cases set.
# shellcheck disable=SC2030,SC2031,SC2034,SC2329

setup() {
  load test_helper
  isolate

  # shellcheck disable=SC1091
  source "$ROOT/lib/common.sh"
  # shellcheck disable=SC1091
  source "$ROOT/lib/detect.sh"
  # shellcheck disable=SC1091
  source "$ROOT/lib/deps.sh"
  # shellcheck disable=SC1091
  source "$ROOT/lib/config.sh"
  # shellcheck disable=SC1091
  source "$ROOT/lib/bstack.sh"

  export INSTALL_SRC="$ROOT"
  YES=1
  DRY_RUN=0

  FAKE_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$FAKE_BIN"
  # A stand-in pi: the logins in $FAKE_PI_READY are ready. Refuses --credentials.
  cat >"$FAKE_BIN/pi" <<'SH'
#!/usr/bin/env bash
if [[ "$*" == *--credentials* ]]; then echo "credentials must never be requested" >&2; exit 9; fi
case "$1" in
  --version) echo "${FAKE_PI_VERSION:-1.5.2}" ;;
  install)
    [[ "$2" == npm:pi-claude-bridge@0.13.4 ]] || exit 2
    [[ -z "${FAKE_PI_INSTALL_FAIL:-}" ]] || exit 1
    mkdir -p "$HOME/.pi"
    touch "$HOME/.pi/bridge-installed"
    mkdir -p "$HOME/.pi/agent"
    [[ -f "$HOME/.pi/agent/settings.json" ]] || printf '{}\n' >"$HOME/.pi/agent/settings.json"
    jq --arg pin "$2" '.packages = ([.packages[]? | select((.source? // .) | startswith("npm:pi-claude-bridge@") | not)] + [$pin])' \
      "$HOME/.pi/agent/settings.json" >"$HOME/.pi/settings.tmp" || exit 1
    mv "$HOME/.pi/settings.tmp" "$HOME/.pi/agent/settings.json"
    printf '%s\n' "$*" >>"$HOME/.pi/install-log"
    ;;
  list)
    [[ -f "$HOME/.pi/bridge-installed" && -z "${FAKE_PI_BRIDGE_MISSING:-}" ]] || exit 0
    printf 'User packages:\n  npm:pi-claude-bridge@0.13.4\n    /fake/bridge\n'
    ;;
  auth)
    for id in ${FAKE_PI_READY:-}; do
      if [[ "$*" == *"--provider $id "* ]]; then printf '{"status":"ready","provider":"%s"}\n' "$id"; exit 0; fi
    done
    printf '{"status":"not_ready"}\n'; exit 1 ;;
  -ne)
    # Fills the -e cache, and lists the models even when that install fails, exiting 0.
    [[ "$*" == '-ne -e npm:pi-claude-bridge@0.13.4 --list-models' ]] || exit 2
    mkdir -p "$HOME/.pi"
    printf '%s\n' "$*" >>"$HOME/.pi/cache-log"
    printf 'claude-bridge claude-opus-5-5 1M 128K yes yes\n'
    [[ -z "${FAKE_PI_CACHE_FAIL:-}" ]] || exit 0
    cache="$HOME/.pi/agent/tmp/extensions/npm/f35b2129/node_modules/pi-claude-bridge"
    mkdir -p "$cache"
    printf '{"version":"0.13.4"}\n' >"$cache/package.json"
    ;;
  --offline)
    # Pi's own catalog, as the cache in a scratch agent dir has it, with a dummy key.
    if [[ "$*" == '--offline --list-models' && -n "${PI_CODING_AGENT_DIR:-}" ]]; then
      [[ -n "${OPENAI_API_KEY:-}" ]] || exit 0
      printf 'provider model context max-out thinking images\n'
      jq -r '.openai.models[] | "openai \(.id) 272K 128K yes yes"' "$PI_CODING_AGENT_DIR/models-store.json" 2>/dev/null
      exit 0
    fi
    if [[ "$*" == '--offline -ne --list-models' ]]; then
      printf 'provider model context max-out thinking images\n'
      for id in ${FAKE_GPT_MODELS-gpt-6.3-astra gpt-6.2-sol}; do
        printf 'openai %s 272K 128K yes yes\n' "$id"
      done
      exit 0
    fi
    # Like real Pi, it lists the bridge's models from any installed version.
    [[ "$*" == '--offline -ne -e npm:pi-claude-bridge@0.13.4 --list-models' ]] || exit 2
    [[ -f "$HOME/.pi/bridge-installed" && -z "${FAKE_PI_BRIDGE_MISSING:-}" ]] || exit 3
    [[ -z "${FAKE_PI_FIRST_ROW:-}" ]] || printf '%s\n' "$FAKE_PI_FIRST_ROW"
    cat <<'EOF'
provider   model                       context  max-out  thinking  images
claude-bridge claude-opus-4-8          1M       128K     yes       yes
claude-bridge claude-opus-4-5-20251101 200K     64K      yes       yes
claude-bridge claude-opus-5            1M       128K     yes       yes
claude-bridge claude-opus-5-5          1M       128K     yes       yes
claude-bridge claude-sonnet-5-5        1M       128K     yes       yes
claude-bridge claude-fable-5-1         1M       128K     yes       yes
claude-bridge claude-fable-5-2         1M       128K     yes       yes
openai     gpt-6-sol                   272K     128K     yes       yes
openai     gpt-6.1-sol                 272K     128K     yes       yes
openai     gpt-6-astra                 272K     128K     yes       yes
openai     gpt-6.1-astra               272K     128K     yes       yes
openai     gpt-6.1-terra               272K     128K     yes       yes
openai-codex gpt-6.1                   272K     128K     yes       yes
xai        grok-4.20-0309-reasoning    2M       30K      yes       yes
xai        grok-4.6                    500K     500K     yes       yes
xai        grok-4.7                    500K     500K     yes       yes
xai        grok-plain                  500K     500K     no        yes
EOF
    # Like real Pi, it adds the models in its models.json.
    jq -r '.providers | to_entries[] | .key as $p | .value.models[]? | "\($p) \(.id) 272K 128K yes yes"' \
      "$HOME/.pi/agent/models.json" 2>/dev/null || true
    for id in ${FAKE_NEW_MODELS:-}; do printf '%s 1M 128K yes yes\n' "${id/\// }"; done
    [[ -z "${FAKE_PI_LAST_ROW:-}" ]] || printf '%s\n' "$FAKE_PI_LAST_ROW"
    ;;
  *)
    [[ -n "${FAKE_PI_LAUNCH_LOG:-}" ]] || exit 2
    printf '%s\n' "$@" >"$FAKE_PI_LAUNCH_LOG"
    env >"$FAKE_PI_LAUNCH_LOG.env"
    ;;
esac
SH
  cat >"$FAKE_BIN/claude" <<'SH'
#!/usr/bin/env bash
[[ "$*" == 'auth status --json' ]] || exit 2
[[ -z "${ANTHROPIC_API_KEY:-}${ANTHROPIC_BASE_URL:-}${ANTHROPIC_AUTH_TOKEN:-}" ]] || exit 4
method="${FAKE_CLAUDE_AUTH_METHOD:-}"
if [[ -z "$method" && " ${FAKE_PI_READY:-} " == *' claude-bridge '* ]]; then
  method=claude.ai
fi
if [[ -z "$method" || "$method" == none ]]; then
  printf '{"loggedIn":false,"authMethod":"none"}\n'
  exit 1
fi
printf '{"loggedIn":true,"authMethod":"%s"}\n' "$method"
SH
  chmod +x "$FAKE_BIN/claude"
  chmod +x "$FAKE_BIN/pi"
  export PATH="$FAKE_BIN:$PATH"
  hash -r
}

assert_eq() {
  local expected="$1" actual="$2" msg="${3:-}"
  [[ "$expected" == "$actual" ]] || fail "${msg}: expected '$expected' got '$actual'"
}

reset_home() {
  rm -rf "$HOME"
  mkdir -p "$HOME"
}

write_config() {
  mkdir -p "$(dirname "$BERCAIL_USER_CONFIG")"
  cat >"$BERCAIL_USER_CONFIG"
}

PI_DIR() { printf '%s' "$HOME/.local/share/bercail/pi"; }
PI_TEMPLATES() { printf '%s' "$XDG_CONFIG_HOME/herdr-core/templates"; }

# Fails unless roles.json starts NAME as hc runs it with no shell: env with no
# Anthropic key and no git editor, BERCAIL_ROLE=ROLE as a lead's sibling, bercail
# scratch run, then Pi on MODEL with the BRIEF's prompt.
role_is() { # name role model brief
  local p
  p="$(PI_DIR)"
  jq -e --arg n "$1" --arg r "BERCAIL_ROLE=$2" --arg m "$3" --arg b "$p/agents/$4.md" '.[$n] as $a
    | $a[0:12] == ["env", "-u", "ANTHROPIC_API_KEY", "-u", "ANTHROPIC_BASE_URL", "-u", "ANTHROPIC_AUTH_TOKEN",
        "GIT_EDITOR=true", "GIT_SEQUENCE_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", $r, "BERCAIL_SIBLING=1"]
    and ($a[12] | endswith("bercail")) and $a[13:19] == ["scratch", "run", "--", "pi", "--model", $m]
    and ($a | index(["--append-system-prompt", $b]) != null and index("--no-extensions") != null)' "$p/roles.json" >/dev/null \
    || fail "$1 is not $2 on $3: $(jq -c --arg n "$1" '.[$n]' "$p/roles.json")"
  if [[ "$2" == builder || "$2" == judge ]]; then
    local ext="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
    cmp "$ROOT/config/pi/extensions/bercail-desk.ts" "$ext" || fail "bstack did not install the model listener"
    jq -e --arg n "$1" --arg ext "$ext" '.[$n] | index(["-e", $ext]) != null' "$p/roles.json" >/dev/null ||
      fail "$1 cannot receive desk model requests"
  fi
}

# Fails when roles.json has any of NAMES.
no_role() {
  jq -e '[has($ARGS.positional[])] | any | not' --args "$@" <"$(PI_DIR)/roles.json" >/dev/null \
    || fail "roles.json has one of $*: $(jq -c keys "$(PI_DIR)/roles.json")"
}

# Whether stdin names xAI or grok outside the run's temp path, whose random name can hold "xai".
names_xai() {
  local text
  text="$(cat)"
  grep -qi 'xai\|grok' <<<"${text//"$BATS_RUN_TMPDIR"/}"
}

write_pi_config() {
  need_compiled
  write_config <<'EOF'
[bstack]
EOF
}

@test "reconfigure refreshes the Pi profile and skills and prepares tuicr even with a custom review command" {
  need node
  reset_home
  write_config <<'EOF'
[layout]
review = "my-review"

[shep]
model = "claude-bridge/claude-opus-5-5:high"

[bstack]
enabled = false
EOF
  mkdir -p "$(PI_DIR)"
  printf '%s\n' '["pi","--model","claude-bridge/claude-opus-5-5:high"]' >"$(PI_DIR)/lead.json"
  export FAKE_PI_READY="claude-bridge openai"
  printf '#!/bin/sh\necho 99.0.0\n' >"$FAKE_BIN/tuicr"
  chmod +x "$FAKE_BIN/tuicr"
  local out
  out="$("$ROOT/bin/bercail" reconfigure 2>&1)" || fail "reconfigure: $out"
  [[ "$out" == *"the desk runs bstack's Pi lead  review=my-review"* ]] || fail "reconfigure: $out"
  export FAKE_PI_LAUNCH_LOG="$HOME/launched"
  "$ROOT/bin/bercail-desk-agent"
  assert_eq "openai/gpt-6.3-astra:high" "$(awk '$0 == "--model" { getline; print }' "$FAKE_PI_LAUNCH_LOG")" "desk without --model"
  jq -e 'index(["--model", "openai/gpt-6.3-astra:high"]) != null and any(.[]; contains("extensions/guard.ts"))' \
    "$(PI_DIR)/lead.json" >/dev/null || fail "the default lead with the guard did not replace the old Claude command"
  [[ -f "$HOME/.agents/skills/bstack/SKILL.md" && -L "$HOME/.pi/agent/skills/bstack" ]] || fail "reconfigure did not refresh the skills"
  grep -qx 'diff_watch_interval_ms = 1000' "$XDG_CONFIG_HOME/tuicr/config.toml" || fail "reconfigure did not prepare tuicr"
}

@test "reconfigure with no bercail tree to deploy from stops before it changes anything, and says how to get one" {
  reset_home
  local out rc=0 before
  before="$(find "$HOME" | sort)"
  out="$(INSTALL_SRC="$BERCAIL_SHARE_DIR/release" "$ROOT/bin/bercail" reconfigure 2>&1)" || rc=$?
  assert_eq 1 "$rc" "reconfigure from a missing tree"
  [[ "$out" == *"no bercail tree at $BERCAIL_SHARE_DIR/release"*"install.sh"*"bercail update"* ]] || fail "no cause and fix: $out"
  [[ "$out" != *"skill source missing"* ]] || fail "it went on to deploy skills: $out"
  assert_eq "$before" "$(find "$HOME" | sort)" "it wrote to HOME"
}

# Set KEY in [bstack], the last section of the config in these cases.
set_bstack() {
  sed -i "/^$1[[:space:]]*=/d" "$BERCAIL_USER_CONFIG"
  printf '%s = %s\n' "$1" "$2" >>"$BERCAIL_USER_CONFIG"
}

@test "the config reader keeps variants, sections, and comments apart" {
  reset_home
  local f="$BATS_TEST_TMPDIR/t.toml"
  cat >"$f" <<'EOF'
[layout]
review = "tuicr"

[bstack]
claude = "claude-bridge/claude-opus-5-5#high"   # keeps the variant

[shep]
rollover = true # bare value
EOF
  assert_eq "claude-bridge/claude-opus-5-5#high" "$(toml_value "$f" bstack claude)" "quoted value keeps #"
  assert_eq "true" "$(toml_value "$f" shep rollover)" "bare value drops comment"
  assert_eq "" "$(toml_value "$f" bstack review)" "keys are per section"
}

@test "a new install's config names the roles and has no switch, desk command, or harness" {
  reset_home
  default_user_config >"$BATS_TEST_TMPDIR/new.toml"
  assert_eq "gpt" "$(toml_value "$BATS_TEST_TMPDIR/new.toml" bstack lead)" "lead role default"
  assert_eq "gpt" "$(toml_value "$BATS_TEST_TMPDIR/new.toml" bstack build)" "build role default"
  assert_eq "gpt" "$(toml_value "$BATS_TEST_TMPDIR/new.toml" bstack judge)" "judge role default"
  if grep -q -e '^grok' -e '^fallback' "$BATS_TEST_TMPDIR/new.toml"; then fail "no xAI and no fallback list"; fi
  if grep -q -e '^\[agent\]' -e '^harness' -e '^enabled' "$BATS_TEST_TMPDIR/new.toml"; then
    fail "no switch, desk command, or harness to pick"
  fi
}

# An empty model is a valid answer. Don't mistake a failed command for one.
resolved() {
  run_compiled bstack resolve-models | jq -er ".$1" || printf 'resolution failed'
}

@test "deployment orders releases with sort -V and keeps the blocked review pin separate from the newest GLM" {
  reset_home
  write_pi_config
  export FAKE_PI_READY='openai openai-codex'
  export FAKE_NEW_MODELS='openai/gpt-7-astra openai/gpt-07-astra openai-codex/gpt-9-astra opencode-go/glm-5.10 opencode-go/glm-5.3'
  _bstack_install_pi >/dev/null
  local result
  result="$(run_compiled bstack resolve-models)" || fail "could not resolve launcher inputs: $result"
  assert_eq 'openai/gpt-7-astra#high' "$(jq -r .lead <<<"$result")"
  assert_eq 'openai/gpt-6.1-sol#high' "$(jq -r .sol <<<"$result")"
  assert_eq $'claude=\nfable=\ngpt=openai/gpt-7-astra#high\nopencode=opencode-go/kimi-k3.1-pro\nblocked_review=opencode-go/glm-5.3\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.10' "$(jq -r .models <<<"$result")"
}

@test "deployment warns when Node cannot pass the Claude login folder intact" {
  reset_home
  write_pi_config
  _bstack_install_pi >/dev/null
  cat >"$FAKE_BIN/claude" <<'SH'
#!/usr/bin/env bash
[[ $CLAUDE_CONFIG_DIR == "$HOME/"$'claude-\xff' ]] || exit 1
printf '%s\n' '{"loggedIn":true,"authMethod":"claude.ai"}'
SH
  local result err="$BATS_TEST_TMPDIR/resolve.err"
  result="$(CLAUDE_CONFIG_DIR="$HOME/"$'claude-\xff' run_compiled bstack resolve-models 2>"$err")"
  jq -e '.lead == "" and .judge == ""' <<<"$result" >/dev/null || fail "unexpected login: $result"
  grep -q 'logins.*may be wrong' "$err" || fail "no warning for an ambiguous login: $(cat "$err")"
}

@test "roles resolve through families or full ids: only the judge falls back from GPT to Fable then Claude" {
  need_compiled
  reset_home
  write_config <<'EOF'
[bstack]
claude = "claude-bridge/claude-opus-5-5#high"
gpt = "openai/gpt-6.1-sol"
lead = "openai/gpt-6.2-astra#fast"
EOF
  assert_eq "openai/gpt-6.1-sol" "$(resolved build)" "build takes the gpt pin"
  assert_eq "openai/gpt-6.1-sol" "$(resolved judge)" "judge defaults to gpt"
  assert_eq "openai/gpt-6.2-astra#fast" "$(resolved lead)" "a full id is used as is"
  set_bstack gpt '""'
  set_bstack lead '"gpt"'
  assert_eq "" "$(resolved lead)" "lead does not fall back to the Claude pin"
  assert_eq "" "$(resolved build)" "build does not fall back to the Claude pin"
  assert_eq "claude-bridge/claude-opus-5-5#high" "$(resolved judge)" "no gpt or fable model: the judge takes claude"
  set_bstack fable '"claude-bridge/claude-fable-5-2#high"'
  assert_eq "claude-bridge/claude-fable-5-2#high" "$(resolved judge)" "no gpt model: the judge takes fable before claude"
  set_bstack build '"fable"'
  assert_eq "claude-bridge/claude-fable-5-2#high" "$(resolved build)" "a role set to fable runs on it"
  set_bstack build '"claude"'
  set_bstack claude '""'
  set_bstack gpt '"openai/gpt-6.1-sol"'
  assert_eq "" "$(resolved build)" "no claude model: build has no other family, so Pi's default model"
}

@test "an old grok or fallback in config is ignored with a warning, not refused" {
  reset_home
  write_pi_config
  set_bstack grok '"xai/grok-4.7"'
  set_bstack fallback '["claude", "gpt", "grok"]'
  set_bstack build '"grok"'
  set_bstack judge '"grok"'
  local err="$BATS_TEST_TMPDIR/deploy.err"
  FAKE_PI_READY="claude-bridge openai xai" deploy_bstack >/dev/null 2>"$err" || fail "deploy refused an old config: $(cat "$err")"
  grep -q 'grok is ignored: bstack no longer uses xAI' "$err" || fail "grok warning: $(cat "$err")"
  grep -q 'fallback is ignored: a limited role now pauses' "$err" || fail "fallback warning: $(cat "$err")"
  grep -q 'build = "grok" is ignored: build uses gpt' "$err" || fail "build warning: $(cat "$err")"
  grep -q 'judge = "grok" is ignored: judge uses gpt' "$err" || fail "judge warning: $(cat "$err")"
  assert_eq "openai/gpt-6.3-astra#high" "$(FAKE_PI_READY="claude-bridge openai xai" resolved build)" "build = grok takes build's default"
  assert_eq "openai/gpt-6.3-astra#high" "$(FAKE_PI_READY="claude-bridge openai xai" resolved judge)" "judge = grok takes judge's default"
  [[ ! -e "$(PI_DIR)/fallback" ]] || fail "no fallback list is deployed"
  local out
  out="$(FAKE_PI_READY="claude-bridge openai xai" bstack_status 2>&1)"
  grep -q 'fallback is ignored' <<<"$out" || fail "status warns too: $out"
  if names_xai <<<"$(cat "$(PI_DIR)/models" "$(PI_TEMPLATES)"/*)"; then fail "a pinned grok reaches no model or seat"; fi
}

@test "handoff stages bstack and autopilot run Pi on the lead and resume by its uuid" {
  need node
  reset_home
  write_config <<'EOF'
[bstack]
claude = "claude-bridge/claude-opus-5-5#high"
gpt = "openai/gpt-6.1-sol#high"
lead = "gpt"
EOF
  FAKE_PI_READY="claude-bridge openai" deploy_bstack >/dev/null 2>&1 || fail "deploy"
  local spawn="$ROOT/skills/handoff/scripts/handoff-spawn" wt="$BATS_TEST_TMPDIR/wt" out uuid=0199aaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee
  mkdir -p "$wt"
  out="$(HANDOFF_BD_BIN=/nonexistent "$spawn" --stage bstack --issue bc-1x --worktree "$wt" --dry-run)"
  jq -e '.binary == "pi" and (.command | index("-p") != null) and (.command | index("openai/gpt-6.1-sol:high") != null)
    and (.command | index("BERCAIL_ROLE=autopilot") | not) and (.command[-1] | startswith("Your job is beads issue bc-1x."))' \
    <<<"$out" >/dev/null || fail "bstack stage runs Pi headless on the lead: $out"
  out="$(HANDOFF_BD_BIN=/nonexistent "$spawn" --stage autopilot --issue bc-1x --worktree "$wt" --dry-run)"
  jq -e '(.command | index("BERCAIL_ROLE=autopilot") != null) and (.command | index("openai/gpt-6.1-sol:high") != null)' \
    <<<"$out" >/dev/null || fail "autopilot stage is the lead with BERCAIL_ROLE=autopilot: $out"
  if HANDOFF_BD_BIN=/nonexistent "$spawn" --stage autopilot --branch x --issue bc-1x >/dev/null 2>&1; then
    fail "autopilot is headless only"
  fi
  out="$(HANDOFF_BD_BIN=/nonexistent "$spawn" --stage bstack --issue bc-1x --worktree "$wt" --resume "$uuid" --dry-run)"
  jq -e --arg u "$uuid" '.resume and (.command | index($u) != null)' <<<"$out" >/dev/null || fail "resume: $out"
  if HANDOFF_BD_BIN=/nonexistent "$spawn" --stage bstack --issue bc-1x --worktree "$wt" --resume ses_9zX --dry-run >/dev/null 2>&1; then
    fail "a session id that is not Pi's uuid must be refused"
  fi
}

@test "auto adds the [bstack] effort variant each model offers" {
  reset_home
  write_pi_config
  export FAKE_PI_READY='claude-bridge openai'
  _bstack_install_pi >/dev/null
  assert_eq 'openai/gpt-6.1-sol#high' "$(resolved sol)" 'high by default'
  set_bstack effort '"max"'
  # Pi only reports yes/no. Exercise a partial offer at the level selector.
  assert_eq xhigh "$(node --input-type=module -e '
    const { bestEffort } = await import(process.argv[1]);
    console.log(bestEffort("low,medium,high,xhigh", "max"));' "$ROOT/src/bstack.ts")" 'no max offered: the next level down'
  assert_eq 'claude-bridge/claude-opus-5-5#max' "$(resolved claude)" 'claude at max'
  set_bstack effort '"none"'
  assert_eq 'openai/gpt-6.1-sol' "$(resolved sol)" 'none: the provider default'
}

# Inspect the model passed to Pi, not the desk model written by deploy_bstack.
shep_launch_model() {
  local log="$BATS_TEST_TMPDIR/shep-argv"
  : >"$log"
  FAKE_PI_LAUNCH_LOG="$log" "$ROOT/bin/bercail" shep run </dev/null >/dev/null 2>&1 || return 1
  awk '$0 == "--model" { getline; print; exit }' "$log"
}

@test "a new release reaches Shep without a bercail change; a pin stays" {
  reset_home
  tool_path "$FAKE_BIN" hc mise
  local tool
  for tool in bd entire gh; do
    printf '#!/bin/sh\nexit 1\n' >"$FAKE_BIN/$tool"
    chmod +x "$FAKE_BIN/$tool"
  done
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  export FAKE_NEW_MODELS="claude-bridge/claude-opus-5-6 claude-bridge/claude-opus-5-7-fast"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq claude-bridge/claude-opus-5-6:high "$(shep_launch_model)" "Shep's default"
  printf '[shep]\nmodel = "sol:low"\n' >>"$BERCAIL_USER_CONFIG"
  assert_eq openai/gpt-6.1-sol:low "$(shep_launch_model)" "[shep] model takes a family too"
  sed -i 's|sol:low|claude-bridge/claude-opus-5-5|' "$BERCAIL_USER_CONFIG"
  assert_eq claude-bridge/claude-opus-5-5 "$(shep_launch_model)" "an exact pin"
}

@test "a new release reaches the judge's chain and the Kimi step at a deploy, never a variant" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  export FAKE_NEW_MODELS="claude-bridge/claude-sonnet-5-6 claude-bridge/claude-sonnet-5-7-fast
    opencode-go/kimi-k3.1-pro opencode-go/kimi-k3.10-pro opencode-go/kimi-k4-free opencode-go/kimi-k4-pro-free
    opencode-go/glm-5.3 opencode-go/glm-5.4 opencode-go/glm-5.10 opencode-go/glm-6-flash"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq $'opencode=opencode-go/kimi-k3.10-pro\nsonnet=claude-bridge/claude-sonnet-5-6\nglm=opencode-go/glm-5.10' \
    "$(grep -E '^(opencode|sonnet|glm)=' "$(PI_DIR)/models")" "the chain steps"
  assert_eq 'blocked_review=opencode-go/glm-5.3' "$(grep '^blocked_review=' "$(PI_DIR)/models")" "blocked review pin"
  export FAKE_NEW_MODELS='opencode-go/glm-5.4 opencode-go/glm-5.3-free opencode/glm-5.3'
  local profile
  profile="$(resolved models)"
  [[ "$profile" == *glm=opencode-go/glm-5.4 ]] || fail "missing chain: $profile"
  [[ "$profile" != *blocked_review=* ]] || fail "missing pin got a substitute: $profile"
}

@test "[bstack] judge takes a family and a level" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai" FAKE_NEW_MODELS="claude-bridge/claude-sonnet-5-6"
  set_bstack judge '"sonnet:medium"'
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq 'claude-bridge/claude-sonnet-5-6#medium' "$(resolved judge)"
}

@test "a deploy that stops after the extensions leaves the judge its fallback steps" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  fail_copy config/pi/extensions/bercail-desk.ts
  if deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1; then fail "the deploy went through"; fi
  [[ -f "$(PI_DIR)/extensions/fallback.ts" ]] || fail "it stopped before the extensions"
  assert_eq $'sonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4' \
    "$(grep -E '^(sonnet|glm)=' "$(PI_DIR)/models")"
}

@test "GPT-only takes the newest Astra and Sol of one login, and needs both" {
  need_compiled
  reset_home
  export FAKE_PI_READY=openai FAKE_GPT_MODELS="gpt-6.3-astra gpt-6.10-astra gpt-7-astra-fast gpt-6.2-sol gpt-6.4-sol"
  write_config <<<$'[bstack]\ngpt_only = true'
  deploy_bstack
  assert_eq $'gpt_only=true\ngpt=openai/gpt-6.10-astra#high\njudge=openai/gpt-6.4-sol#high' "$(<"$(PI_DIR)/models")"
  source "$ROOT/lib/pi-log.sh"
  pi_profile_ready "$(PI_DIR)" || fail "launchers take the pair"
  printf 'gpt_only=true\ngpt=openai/gpt-6.10-astra\njudge=openai-codex/gpt-6.4-sol\n' >"$(PI_DIR)/models"
  if pi_profile_ready "$(PI_DIR)" 2>/dev/null; then fail "a pair across two logins"; fi
  if FAKE_GPT_MODELS=gpt-6.10-astra deploy_bstack >/dev/null 2>&1; then fail "Astra alone"; fi
}

@test "the installed CLI reads files from the tree it was installed from" {
  reset_home
  local clone="$BATS_TEST_TMPDIR/clone"
  mkdir -p "$clone/config" "$(dirname "$BERCAIL_SOURCE_PATH_FILE")"
  touch "$clone/install.sh"
  mkdir -p "$BATS_TEST_TMPDIR/nowhere/lib"
  printf '%s\n' "$clone" >"$BERCAIL_SOURCE_PATH_FILE"
  assert_eq "$clone" "$(script_dir() { printf '%s' "$BATS_TEST_TMPDIR/nowhere/lib"; }; INSTALL_SRC='' install_src_dir)" \
    "the installed CLI uses the recorded clone, not master"
  rm -f "$BERCAIL_SOURCE_PATH_FILE"
  assert_eq "$BERCAIL_SHARE_DIR/release" "$(script_dir() { printf '%s' "$BATS_TEST_TMPDIR/nowhere/lib"; }; INSTALL_SRC='' install_src_dir)" \
    "no recorded source: the release a curl install unpacked"
}

@test "Pi families resolve from the catalog and auth check; variants map to :level" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai xai"
  _bstack_install_pi >/dev/null
  assert_eq "claude-bridge/claude-opus-5-5#high" "$(resolved claude)" "newest plain opus"
  assert_eq "openai/gpt-6.1-astra#high" "$(resolved gpt)" "newest astra, before sol"
  assert_eq "claude-bridge/claude-fable-5-2#high" "$(resolved fable)" "newest fable"
  cp -R "$ROOT/bstack" "$TMPDIR/src"
  run_compiled bstack resolve-models >"$TMPDIR/resolved.json"
  run_compiled bstack publish-profile "$TMPDIR" "$ROOT" >/dev/null
  assert_eq "openai/gpt-6.1-astra:high" "$(jq -r '.[2]' "$(PI_DIR)/lead.json")" "lead defaults to gpt and #high maps to :high"
  assert_eq "openai/gpt-6.1-astra#high" "$(resolved build)" "build defaults to gpt"
  assert_eq "openai/gpt-6.1-astra#high" "$(resolved judge)" "judge defaults to gpt"

  assert_eq "openai-codex/gpt-6.1#high" "$(FAKE_PI_READY="claude-bridge openai-codex" resolved gpt)" "openai-codex stands in for openai"
  assert_eq "claude-bridge/claude-fable-5-2#high" "$(FAKE_PI_READY="claude-bridge" resolved judge)" "no ChatGPT login: the judge resolves to Fable"
  assert_eq "openai/gpt-6.1-astra#high" "$(FAKE_PI_READY="openai" resolved build)" "build needs no Claude login"
  assert_eq "" "$(FAKE_PI_READY="openai" resolved fable)" "no Claude login: no Fable"

  assert_eq "" "$(FAKE_PI_READY="" resolved lead)" "no login at all: Pi's default"

  set_bstack gpt '"openai/gpt-6.1-sol:xhigh"'
  run_compiled bstack resolve-models >"$TMPDIR/resolved.json"
  run_compiled bstack publish-profile "$TMPDIR" "$ROOT" >/dev/null
  assert_eq "openai/gpt-6.1-sol:xhigh" "$(jq -r '.[2]' "$(PI_DIR)/lead.json")" "a pin written :level reaches Pi as written"
  set_bstack gpt '""'

  set_bstack effort '"none"'
  assert_eq "claude-bridge/claude-opus-5-5" "$(FAKE_PI_READY="claude-bridge" resolved claude)" "effort none: no suffix"
  set_bstack effort '"max"'
  assert_eq "claude-bridge/claude-opus-5-5#max" "$(FAKE_PI_READY="claude-bridge" resolved claude)" "effort max"
  assert_eq 'openai/gpt-8-astra' "$(FAKE_PI_LAST_ROW='openai gpt-8-astra 1M 128K no yes' resolved gpt)" 'a model that does not think gets no level'
  unset FAKE_PI_READY
}

@test "deploy renders /validate and removes the /ready an older release installed, with no alias" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge"
  local p
  p="$(PI_DIR)"
  mkdir -p "$p/prompts"
  printf -- '---\ndescription: old\n---\nGet the current work ready.\n' >"$p/prompts/ready.md"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  [[ -f "$p/prompts/validate.md" ]] || fail "validate.md missing"
  [[ ! -e "$p/prompts/ready.md" ]] || fail "the old ready.md stays after an update"
}

@test "a redeploy leaves a Pi file whose content did not change in place, with its time" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge"
  local p
  p="$(PI_DIR)"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  # Stock macOS mv has no GNU -T option.
  printf '%s\n' '#!/bin/sh' 'case "$1" in -*T*) echo "mv: illegal option -- T" >&2; exit 1;; esac' 'exec /bin/mv "$@"' >"$FAKE_BIN/mv"
  chmod +x "$FAKE_BIN/mv"
  touch -d @1500 "$p/extensions/guard.ts" "$p/extensions/fallback.ts" "$p/lead.json"
  printf '// changed\n' >>"$p/extensions/fallback.ts"
  touch -d @1500 "$p/extensions/fallback.ts"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  [[ "$(stat -c %Y "$p/lead.json")" == 1500 ]] || fail "the same lead.json got a new time"
  [[ "$(stat -c %Y "$p/extensions/guard.ts")" == 1500 ]] || fail "the same guard.ts got a new time"
  [[ "$(stat -c %Y "$p/extensions/fallback.ts")" != 1500 ]] || fail "a rewritten fallback.ts kept its old time"
}

@test "deploy installs the bridge and renders the Pi profile and the roles bercail sibling starts, preserving unrelated settings" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '{"defaultModel":"mine"}\n' >"$HOME/.pi/agent/settings.json"
  printf '{"token":"secret"}\n' >"$HOME/.pi/agent/auth.json"
  export FAKE_PI_READY="claude-bridge openai xai"
  local p rel
  p="$(PI_DIR)"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  # Markdown gets the profile directory and the mixed-plan instructions.
  while IFS= read -r rel; do
    case "$rel" in
      # Kept for the repo only: the record of a vendored copy, and its types.
      */UPSTREAM.md | *.d.mts) continue ;;
      *.md) diff <(sed -E -e "s|@pi_dir@|$p|g" -e '/^@gpt_only@$/,/^@(mixed|end)@$/d; /^@end@$/d' "$ROOT/bstack/pi/$rel") "$p/$rel" || fail "$rel is not its source, rendered" ;;
      *) cmp "$ROOT/bstack/pi/$rel" "$p/$rel" || fail "$rel is not its source" ;;
    esac
  done < <(cd "$ROOT/bstack/pi" && find . -type f | sed 's|^\./||')
  if grep -rq '@[a-z_]*@' "$p"; then fail "unrendered token: $(grep -rl '@[a-z_]*@' "$p")"; fi
  # Pi reads these as prompt templates: no !cmd, no agent key, frontmatter first.
  for rel in "$p"/prompts/*.md; do
    if grep -q '!`' "$rel"; then fail "Pi templates have no !cmd: $rel"; fi
    if grep -q '^agent:' "$rel"; then fail "Pi templates have no agent key: $rel"; fi
    head -1 "$rel" | grep -x -- '---' >/dev/null || fail "frontmatter starts $rel"
  done
  if head -1 "$p/agents/bstack-pr-review.md" | grep -- '^---$' >/dev/null; then
    fail "a brief has no frontmatter"
  fi
  # The guard finds the op shim beside its own folder, and PATH needs it executable.
  [[ -x "$p/op-shim/op" ]] || fail "executable op shim"
  jq -e --arg p "$p" '.[0:3] == ["pi", "--model", "openai/gpt-6.3-astra:high"]
    and (index(["-e", "\($p)/extensions/review.ts"]) != null) and (index(["--tools", "read,grep,find,ls"]) != null)
    and (index(["--append-system-prompt", "\($p)/agents/bstack-pr-review.md"]) != null)
    and (index("--skill") == null) and (index("\($p)/extensions/guard.ts") == null)
    and (index("\($p)/extensions/pi-emphasis/index.ts") == null)
    and (index("--no-approve") != null) and (index("--no-extensions") != null)' "$p/review.json" >/dev/null \
    || fail "review-pr's reviewer: $(cat "$p/review.json")"
  jq -e --arg p "$p" '.[0:3] == ["pi", "--model", "openai/gpt-6.3-astra:low"]
    and (index(["-e", "\($p)/extensions/fallback.ts", "-e", "\($p)/extensions/guard.ts",
      "-e", "\($p)/extensions/web-fetch.ts", "-e", "\($p)/extensions/web-reader.ts",
      "--tools", "web_search,web_fetch,answer"]) != null)
    and (index(["--system-prompt", "\($p)/agents/bstack-web-reader.md", "--append-system-prompt", ""]) != null)
    and (["--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files",
      "--no-approve", "--no-session"] - . == [])' "$p/web-reader.json" >/dev/null || fail "the web reader: $(cat "$p/web-reader.json")"
  [[ -f "$p/agents/bstack-headless.md" ]] || fail "headless lead brief"
  jq -e --arg p "$p" '.[0:3] == ["pi", "--model", "openai/gpt-6.3-astra:high"]
    and (index(["-e", "npm:pi-claude-bridge@0.13.4"]) != null)
    and (index(["-e", "\($p)/extensions/fallback.ts", "-e", "\($p)/extensions/web-search.ts", "-e", "\($p)/extensions/guard.ts"]) != null)
    and (index(["-e", "\($p)/extensions/pi-emphasis/index.ts"]) != null)
    and (index(["--prompt-template", "\($p)/prompts"]) != null)
    and (index(["--append-system-prompt", "\($p)/instructions.md"]) != null)
    and (index("--no-extensions") != null)
    and (index("--skill") != null) and (index("env") == null)' "$p/lead.json" >/dev/null \
    || fail "the desk's lead: $(cat "$p/lead.json")"
  [[ ! -e "$p/fallback" ]] || fail "no runtime fallback list"

  role_is bstack-builder builder openai/gpt-6.3-astra:high bstack-builder
  role_is bstack-judge judge openai/gpt-6.3-astra:high bstack-judge
  role_is bstack-autopilot autopilot openai/gpt-6.3-astra:high bstack-autopilot
  # The trials' builders and judge, on their own models with the role's brief.
  role_is bstack-builder-fable builder claude-bridge/claude-fable-5-2:high bstack-builder
  role_is bstack-builder-gpt builder openai/gpt-6.3-astra:high bstack-builder
  role_is bstack-judge-fable judge claude-bridge/claude-fable-5-2:high bstack-judge
  # The judges bercail sibling takes for a judge on the lead's own model: Sol, then Claude.
  role_is bstack-judge-sol judge openai/gpt-6.1-sol:high bstack-judge
  role_is bstack-judge-claude judge claude-bridge/claude-opus-5-5:high bstack-judge
  [[ ! -e "$(PI_TEMPLATES)" ]] || fail "deploy writes no herdr-core template: $(ls "$(PI_TEMPLATES)")"

  assert_eq 'mine' "$(jq -r .defaultModel "$HOME/.pi/agent/settings.json")" "unrelated settings preserved"
  jq -e '.packages == ["npm:pi-claude-bridge@0.13.4"]' "$HOME/.pi/agent/settings.json" >/dev/null || fail "bridge installed"
  assert_eq '{"token":"secret"}' "$(cat "$HOME/.pi/agent/auth.json")" "auth.json untouched"

  assert_eq "$(printf 'claude=claude-bridge/claude-opus-5-5#high\nfable=claude-bridge/claude-fable-5-2#high\ngpt=openai/gpt-6.3-astra#high\nopencode=opencode-go/kimi-k3.1-pro\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4')" "$(<"$p/models")" "resolved models, no xAI"
  # A family that lost its login: the judge moves to Fable.
  mkdir -p "$p/extensions/bercail-guard"
  printf 'old guard\n' >"$p/extensions/bercail-guard/index.ts"
  FAKE_PI_READY="claude-bridge" deploy_bstack >/dev/null 2>&1
  [[ ! -d "$p/extensions/bercail-guard" ]] || fail "update removes the old managed guard"
  jq -es '[.[0], .[1]["bstack-builder"]] | all(index("--model") == null)' "$p/lead.json" "$p/roles.json" >/dev/null \
    || fail "without GPT, lead and build leave the model to Pi"
  jq -e '.[0:3] == ["pi", "--model", "opencode-go/kimi-k3.1-pro:low"]' "$p/web-reader.json" >/dev/null \
    || fail "without GPT, the web reader takes the opencode line: $(cat "$p/web-reader.json")"
  role_is bstack-judge judge claude-bridge/claude-fable-5-2:high bstack-judge
  jq -e '.[0:3] == ["pi", "--model", "claude-bridge/claude-fable-5-2:high"]' "$p/review.json" >/dev/null \
    || fail "review-pr's reviewer follows the judge: $(cat "$p/review.json")"
  # No GPT login: no Sol stand-in on Pi's default model.
  no_role bstack-judge-sol
  FAKE_PI_READY="openai" deploy_bstack >/dev/null 2>&1
  # No Fable or Claude model: no trial role or Claude stand-in on Pi's default model.
  no_role bstack-builder-fable bstack-judge-fable bstack-judge-claude
  unset FAKE_PI_READY
}

@test "an update removes the herdr-core templates older releases rendered, and keeps the person's bstack templates" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  local t name
  t="$(PI_TEMPLATES)"
  mkdir -p "$t"
  for name in bstack-builder bstack-judge bstack-autopilot bstack-builder-fable bstack-builder-gpt bstack-judge-fable \
    bstack-council-claude bstack-council-gpt bstack-council-grok; do
    printf -- '---\nname: %s\ndescription: x (managed by bercail (bstack))\n---\n' "$name" >"$t/$name.md"
  done
  # A person's own template, whose prompt quotes the marker.
  printf -- '---\nname: bstack-my-review\ndescription: My reviewer\n---\nKeep the managed by bercail (bstack) line.\n' \
    >"$t/bstack-my-review.md"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  [[ "$(ls "$t")" == bstack-my-review.md ]] || fail "an update keeps a template it rendered, or removed the person's: $(ls "$t")"
  if grep -rq council "$(PI_DIR)"; then fail "the Pi profile still names the council: $(grep -rl council "$(PI_DIR)")"; fi
  unset FAKE_PI_READY
}

@test "deploy makes Pi compact each claude-bridge model before Claude Code refuses the prompt" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '%s\n' '{"defaultModel":"mine","compaction":{"enabled":true,"modelOverrides":{
    "claude-bridge/claude-opus-5":{"keepRecentTokens":30000},
    "claude-bridge/claude-opus-5-5":{"reserveTokens":750000},
    "xai/grok-4.7":{"reserveTokens":1000}}}}' >"$HOME/.pi/agent/settings.json"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '.defaultModel == "mine" and .compaction == {enabled: true, modelOverrides: {
      "claude-bridge/claude-opus-4-8": {reserveTokens: 40000},
      "claude-bridge/claude-opus-4-5-20251101": {reserveTokens: 40000},
      "claude-bridge/claude-opus-5": {keepRecentTokens: 30000, reserveTokens: 40000},
      "claude-bridge/claude-opus-5-5": {reserveTokens: 750000},
      "claude-bridge/claude-sonnet-5-5": {reserveTokens: 40000},
      "claude-bridge/claude-fable-5-1": {reserveTokens: 40000},
      "claude-bridge/claude-fable-5-2": {reserveTokens: 40000},
      "xai/grok-4.7": {reserveTokens: 1000}}}' "$HOME/.pi/agent/settings.json" >/dev/null \
    || fail "settings: $(cat "$HOME/.pi/agent/settings.json")"

  # Settings Pi cannot read stay as they are.
  printf '["not", "settings"]\n' >"$HOME/.pi/agent/settings.json"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq '["not", "settings"]' "$(cat "$HOME/.pi/agent/settings.json")" "unreadable settings untouched"
  grep -q 'is not a JSON object; set compaction.modelOverrides reserveTokens to 40000' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says how to fix it: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "deploy leaves a settings.json with two JSON values as it is, and says so" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  # The bridge is in already, so only bercail would write the settings.
  touch "$HOME/.pi/bridge-installed"
  printf '{"packages":["npm:pi-claude-bridge@0.13.4"]} ["more"]\n' | tee "$HOME/mine.json" >"$HOME/.pi/agent/settings.json"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  cmp "$HOME/mine.json" "$HOME/.pi/agent/settings.json" || fail "changed the person's settings"
  grep -q 'is not a JSON object; set compaction.modelOverrides' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says how to fix it: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

PI_MODELS() { printf '%s' "$HOME/.pi/agent/models.json"; }
ASTRA_6_3() { jq -c '.providers.openai.models[] | select(.id == "gpt-6.3-astra")' "$ROOT/bstack/pi-models.json"; }

@test "update adds gpt-6.3-astra to Pi's models.json beside the person's models, so the judge and review-pr take it" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '%s\n' '{"providers":{"ollama":{"baseUrl":"http://localhost:11434/v1","models":[{"id":"qwen"}]},
    "openai":{"modelOverrides":{"gpt-6.2-astra":{"name":"mine"}}}}}' >"$(PI_MODELS)"
  export FAKE_PI_READY="claude-bridge openai"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "second deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e --argjson m "$(ASTRA_6_3)" '. == {providers: {ollama: {baseUrl: "http://localhost:11434/v1", models: [{id: "qwen"}]},
      openai: {modelOverrides: {"gpt-6.2-astra": {name: "mine"}}, models: [$m]}}}' "$(PI_MODELS)" >/dev/null \
    || fail "models.json: $(cat "$(PI_MODELS)")"
  jq -e '.contextWindow == 272000 and .maxTokens == 128000 and .reasoning
      and .thinkingLevelMap == {off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max"}
      and (has("baseUrl") or has("api") | not)' \
    <<<"$(ASTRA_6_3)" >/dev/null || fail "Pi's limits for gpt-6.3-astra, and openai's endpoint, a proxy included: $(ASTRA_6_3)"
  grep -qx 'gpt=openai/gpt-6.3-astra#high' "$(PI_DIR)/models" || fail "pi/models: $(cat "$(PI_DIR)/models")"
  role_is bstack-judge judge openai/gpt-6.3-astra:high bstack-judge
  jq -e '.[0:3] == ["pi", "--model", "openai/gpt-6.3-astra:high"]' "$(PI_DIR)/review.json" >/dev/null \
    || fail "review-pr: $(cat "$(PI_DIR)/review.json")"
  grep -q 'build=openai/gpt-6.3-astra#high' "$BATS_TEST_TMPDIR/pi.log" || fail "build takes Astra: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "the lead trial's low-stakes builder runs on gpt-6.3-astra and its judge on Fable; high-stakes roles stay" {
  reset_home
  write_pi_config
  set_bstack build '"claude"'
  local p
  p="$(PI_DIR)"
  FAKE_PI_READY="claude-bridge openai" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  role_is bstack-builder-gpt builder openai/gpt-6.3-astra:high bstack-builder
  # Its judge, another family.
  role_is bstack-judge-fable judge claude-bridge/claude-fable-5-2:high bstack-judge
  # High-stakes builds keep the explicit Opus choice, and the judge stays on GPT.
  role_is bstack-builder builder claude-bridge/claude-opus-5-5:high bstack-builder
  role_is bstack-judge judge openai/gpt-6.3-astra:high bstack-judge

  # The trial is on gpt-6.3-astra: another gpt model, or one on Fable's provider, gets no pair.
  for pin in openai/gpt-6.1-astra claude-bridge/claude-fable-5-2; do
    set_bstack gpt "\"$pin\""
    FAKE_PI_READY="claude-bridge openai" deploy_bstack >/dev/null 2>&1
    no_role bstack-builder-gpt bstack-judge-fable
  done
  # Its judge is on Fable: a fable pin on another model gets no pair either.
  sed -i '/^gpt[[:space:]]*=/d' "$BERCAIL_USER_CONFIG"
  set_bstack fable '"openai/gpt-6.3-astra"'
  FAKE_PI_READY="claude-bridge openai" deploy_bstack >/dev/null 2>&1
  no_role bstack-builder-gpt bstack-judge-fable
  sed -i '/^fable[[:space:]]*=/d' "$BERCAIL_USER_CONFIG"

  # Without a GPT model there is no trial pair, so no builder on Pi's default model.
  sed -i '/^gpt[[:space:]]*=/d' "$BERCAIL_USER_CONFIG"
  FAKE_PI_READY="claude-bridge openai" deploy_bstack >/dev/null 2>&1
  jq -e 'has("bstack-builder-gpt")' "$p/roles.json" >/dev/null || fail "the pair is back once the pin goes"
  FAKE_PI_READY="claude-bridge" deploy_bstack >/dev/null 2>&1
  # No GPT login: no trial pair.
  no_role bstack-builder-gpt bstack-judge-fable
}

@test "update drops its gpt-6.3-astra once Pi's catalog lists it, and never touches the person's" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  deploy_bstack >/dev/null 2>&1
  jq -e '.providers.openai.models[0].id == "gpt-6.3-astra"' "$(PI_MODELS)" >/dev/null || fail "added to a new models.json"
  printf '%s\n' '{"openai":{"models":[{"id":"gpt-6.2-astra"},{"id":"gpt-6.3-astra"}]}}' >"$HOME/.pi/agent/models-store.json"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  [[ ! -e "$(PI_MODELS)" ]] || fail "the models.json bercail made goes with its last model: $(cat "$(PI_MODELS)")"

  # The person's own entry for that id stays, listed or not.
  local mine='{"providers":{"openai":{"models":[{"id":"gpt-6.3-astra","contextWindow":1050000}]}}}'
  printf '%s\n' "$mine" >"$(PI_MODELS)"
  deploy_bstack >/dev/null 2>&1
  assert_eq "$mine" "$(cat "$(PI_MODELS)")" "theirs, catalog lists it"
  rm "$HOME/.pi/agent/models-store.json"
  deploy_bstack >/dev/null 2>&1
  assert_eq "$mine" "$(cat "$(PI_MODELS)")" "theirs, catalog lacks it"

  # A models.json that links to the person's dotfiles stays a link.
  printf '{}\n' >"$HOME/dotfiles-models.json"
  rm "$(PI_MODELS)"
  ln -s "$HOME/dotfiles-models.json" "$(PI_MODELS)"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  [[ -L "$(PI_MODELS)" ]] || fail "the link was replaced"
  assert_eq '{}' "$(cat "$HOME/dotfiles-models.json")" "the linked file untouched"
  grep -q 'models.json is a link; bstack did not change it' "$BATS_TEST_TMPDIR/pi.log" || fail "says so: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  rm "$(PI_MODELS)"

  # A models.json Pi cannot read stays as it is.
  printf '["not", "models"]\n' >"$(PI_MODELS)"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq '["not", "models"]' "$(cat "$(PI_MODELS)")" "unreadable models.json untouched"
  grep -q 'models.json is not one JSON object' "$BATS_TEST_TMPDIR/pi.log" || fail "says so: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "deploy through a Pi folder alias keeps both files' digits, other keys and mode" {
  reset_home
  write_pi_config
  # Only the link target has a name Node cannot decode.
  local root="$HOME/"$'real\xff' f
  mkdir -p "$root/nested" "$root/agent" "$HOME/.pi"
  ln -s "$root/nested" "$HOME/hop"
  # Leave room for Bash's sibling temp name, but not a full UUID.
  local pad
  printf -v pad '%*s' "$(( (4060 - ${#HOME} - 13) / 2 ))" ''
  export PI_CODING_AGENT_DIR="$HOME/hop/../agent${pad// /\/.}"
  local models="$root/agent/models.json" settings="$root/agent/settings.json"
  printf '{"providers":{"openai":{"apiKey":"mine","cost":1.0,"big":12345678901234567890123}}}\n' >"$models"
  printf '{"cost":1.0,"big":12345678901234567890123,"packages":["npm:pi-claude-bridge@0.13.4"]}\n' >"$settings"
  touch "$HOME/.pi/bridge-installed"
  chmod 600 "$models" "$settings"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '.providers.openai | .apiKey == "mine" and .models[0].id == "gpt-6.3-astra"' "$models" >/dev/null || fail "models: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '.compaction.modelOverrides | length == 7' "$settings" >/dev/null || fail "settings: $(cat "$settings")"
  if compgen -G "$root/agent/.*" | grep -vE '/\.\.?$'; then fail "left a temporary sibling"; fi
  for f in "$models" "$settings"; do
    grep -q '"cost": 1\.0,' "$f" || fail "1.0 became another number: $(cat "$f")"
    grep -q '"big": 12345678901234567890123' "$f" || fail "a big number lost digits: $(cat "$f")"
    assert_eq 600 "$(stat -c %a "$f")" "mode of $f"
  done
}

@test "deploy reserves for a bridge model Pi lists with no columns, on the first line, under a UTF-8 name" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge" FAKE_PI_FIRST_ROW="claude-bridge claude-café"
  deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '.compaction.modelOverrides | .["claude-bridge/claude-café"].reserveTokens == 40000 and length == 8' \
    "$HOME/.pi/agent/settings.json" >/dev/null || fail "settings: $(cat "$HOME/.pi/agent/settings.json")"
}

@test "deploy still writes Pi's models.json when cmp cannot compare it" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '{"mine":true}\n' >"$(PI_MODELS)"
  printf '#!/bin/sh\nexit 2\n' >"$FAKE_BIN/cmp"
  chmod +x "$FAKE_BIN/cmp"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  rm "$FAKE_BIN/cmp"
  jq -e '.mine and .providers.openai.models[0].id == "gpt-6.3-astra"' "$(PI_MODELS)" >/dev/null \
    || fail "models: $(cat "$(PI_MODELS)") $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "deploy writes Pi's files with no TMPDIR and a TMP that names no folder" {
  reset_home
  write_pi_config
  # mktemp reads only TMPDIR. Its default is the real /tmp, so this one stays in the test's.
  printf '#!/bin/sh\nTMPDIR="${TMPDIR:-%s}" exec %s "$@"\n' "$BATS_TEST_TMPDIR/tmp" "$(command -v mktemp)" >"$FAKE_BIN/mktemp"
  chmod +x "$FAKE_BIN/mktemp"
  (
    unset TMPDIR
    export TMP="$BATS_TEST_TMPDIR/missing" FAKE_PI_READY="claude-bridge"
    deploy_bstack
  ) >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e 'any(.providers.openai.models[]; .id == "gpt-6.3-astra")' "$(PI_MODELS)" >/dev/null \
    || fail "no Astra: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '.compaction.modelOverrides | length == 7' "$HOME/.pi/agent/settings.json" >/dev/null \
    || fail "no reserves: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "a dry-run deploy says what Pi's models.json and settings.json would get, and changes neither" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  touch "$HOME/.pi/bridge-installed"
  export FAKE_PI_READY="claude-bridge"
  local out
  out="$(DRY_RUN=1 deploy_bstack 2>&1)" || fail "dry run: $out"
  [[ "$out" == *"→ install: $(PI_MODELS)"*"→ install: $HOME/.pi/agent/settings.json"* ]] || fail "said: $out"
  assert_eq '' "$(ls -A "$HOME/.pi/agent")" "Pi's folder"

  # Once Pi's catalog lists the model, the file bercail made would go.
  cp "$ROOT/bstack/pi-models.json" "$(PI_MODELS)"
  printf '{"openai":{"models":[{"id":"gpt-6.3-astra"}]}}\n' >"$HOME/.pi/agent/models-store.json"
  out="$(DRY_RUN=1 deploy_bstack 2>&1)" || fail "dry run: $out"
  [[ "$out" == *"→ remove: $(PI_MODELS) (Pi's catalog lists its models)
→ [dry-run] rm -f $(PI_MODELS)"* ]] || fail "said: $out"
  cmp "$ROOT/bstack/pi-models.json" "$(PI_MODELS)" || fail "a dry run changed models.json"
}

PI_KEYS() { printf '%s' "$HOME/.pi/agent/keybindings.json"; }

@test "deploy moves the Pi keys the layout's Alt+Up/Down take into a fresh keybindings.json" {
  reset_home
  write_pi_config
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '. == {"app.message.dequeue": "alt+q", "app.models.reorderUp": "shift+up", "app.models.reorderDown": "shift+down"}' "$(PI_KEYS)" >/dev/null || fail "keybindings: $(cat "$(PI_KEYS)")"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "second deploy"
  grep -q "unchanged: $(PI_KEYS)" "$BATS_TEST_TMPDIR/pi.log" || fail "a second deploy changes nothing: $(cat "$BATS_TEST_TMPDIR/pi.log")"
}

@test "deploy adds bercail's Pi keys beside the person's other Pi bindings" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '%s\n' '{"app.session.new": "ctrl+shift+n", "tui.altScreen.pageUp": []}' >"$(PI_KEYS)"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '. == {"app.session.new": "ctrl+shift+n", "tui.altScreen.pageUp": [], "app.message.dequeue": "alt+q", "app.models.reorderUp": "shift+up", "app.models.reorderDown": "shift+down"}' "$(PI_KEYS)" >/dev/null \
    || fail "keybindings: $(cat "$(PI_KEYS)")"

  # A file Pi cannot read stays as it is.
  printf '["not", "keys"]\n' >"$(PI_KEYS)"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  assert_eq '["not", "keys"]' "$(cat "$(PI_KEYS)")" "unreadable keybindings untouched"
  grep -q 'is not one JSON object; set these Pi keys there by hand' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says how to fix it: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  printf '{} []\n' >"$(PI_KEYS)"
  FAKE_PI_READY="claude-bridge" deploy_bstack >/dev/null 2>&1 || fail "deploy"
  assert_eq '{} []' "$(cat "$(PI_KEYS)")" "two JSON values untouched"
}

@test "deploy keeps the Pi keys the person set, says so, and uninstall leaves them" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent"
  printf '%s\n' '{"app.message.dequeue": ["ctrl+shift+u"], "app.models.reorderUp": "ctrl+k"}' >"$(PI_KEYS)"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  jq -e '. == {"app.message.dequeue": ["ctrl+shift+u"], "app.models.reorderUp": "ctrl+k", "app.models.reorderDown": "shift+down"}' \
    "$(PI_KEYS)" >/dev/null || fail "their keys changed: $(cat "$(PI_KEYS)")"
  grep -qF 'keeping your Pi key app.message.dequeue = ["ctrl+shift+u"]' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says it kept theirs: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  grep -qF 'keeping your Pi key app.models.reorderUp = "ctrl+k"' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says it kept their reorder key: $(cat "$BATS_TEST_TMPDIR/pi.log")"

  # Their own alt+q is theirs too: bercail did not add it.
  printf '%s\n' '{"app.message.dequeue": "alt+q", "app.models.reorderUp": "ctrl+k"}' >"$(PI_KEYS)"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy"
  grep -qF 'keeping your Pi key app.message.dequeue = "alt+q"' "$BATS_TEST_TMPDIR/pi.log" \
    || fail "says it kept their alt+q: $(cat "$BATS_TEST_TMPDIR/pi.log")"
  remove_bstack >/dev/null 2>&1
  jq -e '. == {"app.message.dequeue": "alt+q", "app.models.reorderUp": "ctrl+k"}' "$(PI_KEYS)" >/dev/null \
    || fail "uninstall took their keys: $(cat "$(PI_KEYS)" 2>&1)"
}

@test "a Pi keys preview reports the merge but writes neither the keys nor their record" {
  need node
  local out file record
  file="$(PI_KEYS)"
  record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  mkdir -p "$(dirname "$file")"
  printf '%s\n' '{"app.message.dequeue":"alt+q"}' >"$file"
  out="$(run_compiled bstack pi-keys --dry-run)"
  [[ "$out" == *"[dry-run] cp "*" -> $file"* && "$out" != *"$record"* ]]
  [[ "$out" == *'keeping your Pi key app.message.dequeue = "alt+q"'* ]]
  assert_eq '{"app.message.dequeue":"alt+q"}' "$(<"$file")"
  [[ ! -e "$record" ]]
}

@test "Pi keys update only recorded defaults and keep the logical path for uninstall" {
  need node
  local file record
  mkdir -p "$HOME/real/agent" "$XDG_STATE_HOME/bercail"
  ln -s real "$HOME/link"
  file="$HOME/link/agent/keybindings.json"
  record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  printf '%s\n' '{"app.message.dequeue":"alt+d","app.models.reorderUp":[],"app.models.reorderDown":"shift+down"}' >"$file"
  jq -n --arg f "$file" --arg id "$(stat -Lc '%d:%i' "$HOME/link/agent")" \
    '{($f): {created: true, parent:$id, keys: {"app.message.dequeue":"alt+d","app.models.reorderUp":"ctrl+u"}}}' >"$record"
  (cd "$HOME/link" && PI_CODING_AGENT_DIR=agent run_compiled bstack pi-keys)
  jq -e --arg f "$file" --arg id "$(stat -Lc '%d:%i' "$HOME/link/agent")" \
    '. == {($f): {created:true, parent:$id, keys:{"app.message.dequeue":"alt+q"}}}' "$record"
  jq -e '.["app.message.dequeue"] == "alt+q"' "$file"
  remove_bstack >/dev/null
  jq -e '. == {"app.models.reorderUp":[],"app.models.reorderDown":"shift+down"}' "$file"
}

@test "Pi keys still install and report kept bindings when the record folder is a file" {
  need node
  local out
  mkdir -p "$HOME/.pi/agent"
  printf '%s\n' '{"app.message.dequeue":"alt+w"}' >"$(PI_KEYS)"
  printf 'mine' >"$HOME/not-a-folder"
  out="$(XDG_STATE_HOME="$HOME/not-a-folder" run_compiled bstack pi-keys 2>&1)"
  [[ "$out" == *"not-a-folder"* && "$out" == *'keeping your Pi key app.message.dequeue = "alt+w"'* ]]
  jq -e '.["app.message.dequeue"] == "alt+w" and .["app.models.reorderUp"] == "shift+up"' "$(PI_KEYS)"
  assert_eq mine "$(<"$HOME/not-a-folder")"
}

@test "Pi keys tolerate an interrupted record read but not an interrupted bindings read" {
  need node
  local record file out warning rc=0
  file="$(PI_KEYS)"
  record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  mkdir -p "$HOME/.pi/agent" "$XDG_STATE_HOME/bercail"
  printf '%s\n' '{"app.message.dequeue":"alt+w"}' >"$file"
  printf '{}\n' >"$record"
  export REAL_JQ
  REAL_JQ="$(command -v jq)"
  cat >"$FAKE_BIN/jq" <<'SH'
#!/usr/bin/env bash
for arg; do
  if [[ "$arg" == "$INTERRUPT_READ" ]]; then kill -TERM "$$"; fi
done
exec "$REAL_JQ" "$@"
SH
  chmod +x "$FAKE_BIN/jq"
  warning="$(INTERRUPT_READ="$file" run_compiled bstack pi-keys 2>&1)" || rc=$?
  assert_eq 1 "$rc"
  assert_eq '{"app.message.dequeue":"alt+w"}' "$(<"$file")"
  assert_eq '{}' "$(<"$record")"
  out="$(INTERRUPT_READ="$record" run_compiled bstack pi-keys)"
  [[ "$warning" == *'set these Pi keys there by hand'* ]]
  [[ "$out" == *'keeping your Pi key app.message.dequeue = "alt+w"'* ]]
  jq -e '.["app.models.reorderUp"] == "shift+up"' "$file"
}

@test "relative Pi keys refuse a misdecoded logical directory rather than recording its target" {
  need node
  local alias="$HOME/"$'link-\xff' out rc=0
  mkdir -p "$HOME/real"
  ln -s real "$alias"
  cd -L "$alias"
  out="$(PI_CODING_AGENT_DIR=agent run_compiled bstack pi-keys 2>&1)" || rc=$?
  assert_eq 1 "$rc"
  [[ "$out" == *PWD* && ! -e "$HOME/real/agent" && ! -e "$XDG_STATE_HOME/bercail/pi-keybindings.json" ]]
  PI_CODING_AGENT_DIR="$HOME/absolute" run_compiled bstack pi-keys
  [[ -f "$HOME/absolute/keybindings.json" ]]
}

@test "Pi keys refuse an ambiguous state folder before writing keys or ownership" {
  need node
  local out rc=0
  out="$(XDG_STATE_HOME="$HOME/"$'state\xff' run_compiled bstack pi-keys 2>&1)" || rc=$?
  assert_eq 1 "$rc"
  [[ "$out" == *XDG_STATE_HOME* && ! -e "$(PI_KEYS)" && ! -e "$HOME/state�" ]]
}

@test "uninstall takes back only the Pi keys bercail added" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge"
  deploy_bstack >/dev/null 2>&1
  jq -e '.["app.message.dequeue"] == "alt+q"' "$(PI_KEYS)" >/dev/null || fail "deploy adds the key"
  remove_bstack >/dev/null 2>&1
  [[ ! -e "$(PI_KEYS)" ]] || fail "a file left with no binding goes: $(cat "$(PI_KEYS)")"

  printf '%s\n' '{"app.session.new": "ctrl+shift+n"}' >"$(PI_KEYS)"
  deploy_bstack >/dev/null 2>&1
  remove_bstack >/dev/null 2>&1
  jq -e '. == {"app.session.new": "ctrl+shift+n"}' "$(PI_KEYS)" >/dev/null || fail "keybindings: $(cat "$(PI_KEYS)")"

  # Changed after bercail added it: the person's now.
  deploy_bstack >/dev/null 2>&1
  jq '.["app.message.dequeue"] = "alt+w"' "$(PI_KEYS)" >"$BATS_TEST_TMPDIR/k" && mv "$BATS_TEST_TMPDIR/k" "$(PI_KEYS)"
  remove_bstack >/dev/null 2>&1
  jq -e '. == {"app.session.new": "ctrl+shift+n", "app.message.dequeue": "alt+w"}' "$(PI_KEYS)" >/dev/null \
    || fail "uninstall took a changed key: $(cat "$(PI_KEYS)")"

  # An empty file of the person's stays, empty.
  printf '{}\n' >"$(PI_KEYS)"
  deploy_bstack >/dev/null 2>&1
  remove_bstack >/dev/null 2>&1
  jq -e '. == {}' "$(PI_KEYS)" >/dev/null || fail "uninstall removed the person's own file"

  # Uninstall takes the key back from each agent dir it went into, whichever dir
  # Pi is pointed at then, and leaves another dir's own alt+q.
  rm -f "$(PI_KEYS)"
  PI_CODING_AGENT_DIR="$HOME/other-agent" deploy_bstack >/dev/null 2>&1
  printf '%s\n' '{"app.message.dequeue": "alt+q"}' >"$(PI_KEYS)"
  deploy_bstack >/dev/null 2>&1
  PI_CODING_AGENT_DIR="$HOME/third-agent" remove_bstack >/dev/null 2>&1
  [[ ! -e "$HOME/other-agent/keybindings.json" ]] || fail "uninstall left the key in the dir it went into"
  jq -e '. == {"app.message.dequeue": "alt+q"}' "$(PI_KEYS)" >/dev/null || fail "uninstall took another dir's own key"

  # A relative agent dir is the one under the folder deploy ran in.
  mkdir -p "$HOME/a" "$HOME/b/agent"
  (cd "$HOME/a" && PI_CODING_AGENT_DIR=agent deploy_bstack >/dev/null 2>&1)
  printf '%s\n' '{"app.message.dequeue": "alt+q"}' >"$HOME/b/agent/keybindings.json"
  (cd "$HOME/b" && remove_bstack >/dev/null 2>&1)
  [[ ! -e "$HOME/a/agent/keybindings.json" ]] || fail "uninstall left the relative dir's key"
  jq -e '. == {"app.message.dequeue": "alt+q"}' "$HOME/b/agent/keybindings.json" >/dev/null \
    || fail "uninstall from another folder took that folder's own key"

  # A record bercail cannot read stops nothing.
  mkdir -p "$XDG_STATE_HOME/bercail"
  printf '%s\n' "{\"$(PI_KEYS)\": {\"keys\": \"not a map\"}}" >"$XDG_STATE_HOME/bercail/pi-keybindings.json"
  remove_bstack >/dev/null 2>&1 || fail "uninstall stopped on a bad record"
  jq -e '. == {"app.message.dequeue": "alt+q"}' "$(PI_KEYS)" >/dev/null || fail "a bad record changed the file"
  unset FAKE_PI_READY
}

@test "uninstall previews in order, then keeps edits outside the share tree it deletes" {
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  local p="$BSTACK_PI_DIR" t="$BSTACK_PI_TEMPLATES" out saved file record
  file="$(PI_KEYS)"
  record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  mkdir -p "$t"
  printf 'managed by bercail (bstack)\nmy changes\n' >"$t/bstack-judge.md"
  printf 'mine\n' >"$t/personal.md"
  ln -s personal.md "$t/bstack-builder.md"
  ln -s "$t/personal.md" "$t/bstack-autopilot.md"
  printf 'edited\n' >"$p/prompts/how.md"
  printf 'extra\n' >"$p/mine"
  mkdir "$p/my-empty-dir"
  mv "$p/agents" "$HOME/agents"
  ln -s "$HOME/agents" "$p/agents"
  out="$(run_compiled bstack remove-profile --dry-run -- "${BSTACK_PI_RETIRED[@]}")"
  assert_eq "→ remove: bercail's Pi keys from $file
→ [dry-run] rm -f $file
→ [dry-run] rm -f $record
→ remove: $t/bstack-judge.md
→ [dry-run] rm -f $t/bstack-judge.md
→ remove: $p
→ [dry-run] rm -rf $p" "$out"
  [[ -s "$file" && -s "$record" && -s "$p/lead.json" && -s "$t/bstack-judge.md" ]]
  out="$(remove_bstack 2>&1)"
  [[ ! -e "$p" && ! -e "$file" && ! -e "$record" && ! -e "$t/bstack-judge.md" ]]
  assert_eq mine "$(<"$t/bstack-builder.md")"
  grep -qx 'my changes' "$t"/bstack-judge.md.bak.*
  for saved in "$HOME"/.local/share/bercail-pi.*/pi; do
    [[ "$out" == *"$saved"* && -L "$saved/agents" && -s "$HOME/agents/bstack-judge.md" ]]
    [[ ! -e "$saved/lead.json" && ! -e "$saved/extensions/guard.ts" && ! -e "$saved/op-shim/op" ]]
    assert_eq edited "$(<"$saved/prompts/how.md")"
    assert_eq extra "$(<"$saved/mine")"
    [[ -d "$saved/my-empty-dir" ]]
  done
}

@test "a key removal failure leaves neither mixed nor GPT-only launchers online" {
  write_pi_config
  local mode rc p="$BSTACK_PI_DIR"
  export REAL_RM
  REAL_RM="$(command -v rm)"
  cat >"$FAKE_BIN/rm" <<'SH'
#!/usr/bin/env bash
[[ "${!#}" != */keybindings.json ]] || exit 1
exec "$REAL_RM" "$@"
SH
  chmod +x "$FAKE_BIN/rm"
  for mode in false true; do
    write_config <<<"[bstack]
  gpt_only = $mode"
    FAKE_PI_READY=openai deploy_bstack >/dev/null
    [[ -s "$p/lead.json" && -s "$p/roles.json" ]]
    rc=0
    remove_bstack || rc=$?
    [[ $rc == 1 && -s "$(PI_KEYS)" && -s "$XDG_STATE_HOME/bercail/pi-keybindings.json" ]]
    [[ ! -e "$p/lead.json" && ! -e "$p/roles.json" && ! -e "$p/review.json" && ! -e "$p/web-reader.json" ]]
  done
}

@test "uninstall without a current compiled CLI still keeps personal files and keys" {
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  local file p="$BSTACK_PI_DIR" t="$BSTACK_PI_TEMPLATES" out saved
  file="$(PI_KEYS)"
  mkdir -p "${t%/*}" "$HOME/templates"
  ln -s "$HOME/templates" "$BERCAIL_SHARE_DIR/alias"
  ln -s "$BERCAIL_SHARE_DIR/alias" "$t"
  printf 'managed by bercail (bstack)\nmy changes\n' >"$t/bstack-judge.md"
  printf 'edited\n' >"$p/instructions.md"
  echo mine >"$p/personal.md"
  (cd "$p" && sha256sum personal.md) >>"$p.sha256"
  jq '."app.message.dequeue" = "alt+w"' "$file" >"$HOME/new"
  mv "$HOME/new" "$file"
  printf '#!/bin/sh\necho "old CLI"\nexit 2\n' >"$FAKE_BIN/node"
  out="$(remove_bstack 2>&1)"
  [[ ! -e "$p" && ! -e "$XDG_STATE_HOME/bercail/pi-keybindings.json" && "$out" != *'old CLI'* ]]
  jq -e '. == {"app.message.dequeue":"alt+w"}' "$file"
  [[ ! -e "$t/bstack-judge.md" && "$out" == *"$HOME/templates/bstack-judge.md.bak."* ]]
  grep -qx 'my changes' "$HOME"/templates/bstack-judge.md.bak.*
  for saved in "$HOME"/.local/share/bercail-pi.*/pi; do
    [[ "$out" == *"$saved"* && ! -e "$saved/models" && ! -e "$saved/lead.json" ]]
    assert_eq mine "$(<"$saved/personal.md")"
    assert_eq edited "$(<"$saved/instructions.md")"
  done
}

@test "uninstall preserves a person's replacement link and ignores malformed ownership paths" {
  need node
  local file record
  file="$(PI_KEYS)"
  record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  run_compiled bstack pi-keys
  mv "$file" "$HOME/dotfiles"
  ln -s "$HOME/dotfiles" "$file"
  printf '{"mine":"v"}\n' >"$HOME/other.json"
  jq --arg path "$HOME/other.json" '.[$path] = {created:true,keys:{mine:"v"}}' "$record" >"$HOME/new"
  mv "$HOME/new" "$record"
  remove_bstack
  [[ -L "$file" && -s "$HOME/other.json" && ! -e "$record" ]]
  jq -e '."app.message.dequeue" == "alt+q"' "$HOME/dotfiles"
}

@test "uninstall keeps an older profile outside share when the compiled program is missing" {
  local root="$BATS_TEST_TMPDIR/old" saved out
  mkdir -p "$root/lib" "$BSTACK_PI_DIR"
  cp "$ROOT/lib/"{common,bstack,toml}.sh "$root/lib/"
  printf '["pi"]\n' >"$BSTACK_PI_DIR/lead.json"
  printf 'mine\n' >"$BSTACK_PI_DIR/local.md"
  out="$(bash -ec 'source "$1/common.sh"; source "$1/bstack.sh"; remove_bstack' _ "$root/lib" 2>&1)"
  [[ ! -e "$BSTACK_PI_DIR" ]]
  for saved in "$HOME"/.local/share/bercail-pi.*/pi; do
    [[ "$out" == *"$saved"* && -s "$saved/lead.json" ]]
    assert_eq mine "$(<"$saved/local.md")"
  done
}

@test "a replacement agent directory does not inherit ownership of matching keys" {
  local mode file
  file="$(PI_KEYS)"
  for mode in compiled recovery; do
    need node
    run_compiled bstack pi-keys
    mv "$HOME/.pi/agent" "$HOME/$mode"
    mkdir "$HOME/.pi/agent"
    printf '{"app.message.dequeue":"alt+q"}\n' >"$file"
    if [[ $mode == recovery ]]; then printf '#!/bin/sh\nexit 127\n' >"$FAKE_BIN/node"; fi
    remove_bstack
    jq -e '. == {"app.message.dequeue":"alt+q"}' "$file"
    rm -f "$file"
  done
}

# Both engines must report the failure and preserve the named file.
assert_removal_refused() {
  local mode rc
  need node
  for mode in compiled recovery; do
    if [[ $mode == recovery ]]; then printf '#!/bin/sh\nexit 127\n' >"$FAKE_BIN/node"; fi
    rc=0
    remove_bstack || rc=$?
    [[ $rc == 1 && -s "$1" ]] || fail "$mode: rc=$rc, expected refusal with $1 intact"
  done
}

@test "unreadable bindings keep their ownership record for a retry" {
  [[ $EUID != 0 ]] || skip 'root can read mode 000'
  local file record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  file="$(PI_KEYS)"
  need node
  run_compiled bstack pi-keys
  chmod 000 "$file"
  assert_removal_refused "$record"
  chmod 600 "$file"
  chmod 000 "$HOME/.pi/agent"
  assert_removal_refused "$record"
  chmod 700 "$HOME/.pi/agent"
  mv "$HOME/.pi/agent" "$HOME/original"
  ln -s agent "$HOME/.pi/agent"
  assert_removal_refused "$record"
  rm -f "$HOME/.pi/agent"
  mv "$HOME/original" "$HOME/.pi/agent"
  remove_bstack
  [[ ! -e "$file" ]]
}

@test "failed recovery scan keeps the receipt and the complete profile" {
  [[ $EUID != 0 ]] || skip 'root can read mode 000'
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  local p="$BSTACK_PI_DIR"
  mkdir -m 000 "$p/locked"
  assert_removal_refused "$p/lead.json"
  chmod 700 "$p/locked"
  [[ -s "$p.sha256" && -s "$p/extensions/guard.ts" ]]
}

@test "the first update cannot transfer unstamped ownership to another agent" {
  need node
  local file record="$XDG_STATE_HOME/bercail/pi-keybindings.json"
  file="$(PI_KEYS)"
  mkdir -p "$HOME/.pi/agent" "$XDG_STATE_HOME/bercail"
  jq -n --arg f "$file" '{($f): {created:true, keys:{"app.message.dequeue":"alt+q"}}}' >"$record"
  printf '{"app.message.dequeue":"alt+q"}\n' >"$file"
  run_compiled bstack pi-keys
  remove_bstack
  jq -e '. == {"app.message.dequeue":"alt+q"}' "$file"
}

@test "unfinished JSON is left alone without aborting removal" {
  local mode file
  file="$(PI_KEYS)"
  for mode in compiled recovery; do
    need node
    run_compiled bstack pi-keys
    printf '{' >"$file"
    if [[ $mode == recovery ]]; then printf '#!/bin/sh\nexit 127\n' >"$FAKE_BIN/node"; fi
    remove_bstack
    assert_eq '{' "$(<"$file")"
    rm -f "$file"
  done
}

@test "a refused managed unlink keeps the hash receipt" {
  [[ $EUID != 0 ]] || skip 'root can write mode 500'
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  local rc=0 p="$BSTACK_PI_DIR"
  chmod 500 "$p/prompts"
  remove_bstack || rc=$?
  chmod 700 "$HOME"/.local/share/bercail-pi.*/pi/prompts
  [[ $rc == 1 && ! -e "$p" && -s "$p.sha256" ]]
}

@test "uninstall refuses a linked profile before share deletion can orphan it" {
  mkdir -p "$BERCAIL_SHARE_DIR/real"
  echo edited >"$BERCAIL_SHARE_DIR/real/instructions.md"
  ln -s real "$BSTACK_PI_DIR"
  assert_removal_refused "$BSTACK_PI_DIR/instructions.md"
  [[ -L "$BSTACK_PI_DIR" ]]
}

@test "uninstall refuses profile links into share, even through an alias" {
  mkdir -p "$BSTACK_PI_DIR"
  echo edited >"$BERCAIL_SHARE_DIR/personal"
  ln -s ../personal "$BSTACK_PI_DIR/instructions.md"
  assert_removal_refused "$BSTACK_PI_DIR/instructions.md"
  mv "$BERCAIL_SHARE_DIR/personal" "$HOME/mine"
  ln -s "$HOME/mine" "$BERCAIL_SHARE_DIR/personal"
  assert_removal_refused "$BSTACK_PI_DIR/instructions.md"
}

@test "uninstall refuses a linked legacy template or a template backup inside share" {
  local t="$BSTACK_PI_TEMPLATES" dest="$BERCAIL_SHARE_DIR/templates"
  mkdir -p "$BSTACK_PI_DIR" "$dest" "$t"
  echo '["pi"]' >"$BSTACK_PI_DIR/lead.json"
  printf 'managed by bercail (bstack)\nedited\n' >"$dest/bstack-judge.md"
  ln -s "$dest/bstack-judge.md" "$t/bstack-judge.md"
  assert_removal_refused "$BSTACK_PI_DIR/lead.json"
  mv "$t" "$HOME/old"
  ln -s "$dest" "$t"
  assert_removal_refused "$BSTACK_PI_DIR/lead.json"
  grep -qx edited "$t/bstack-judge.md"
}

@test "uninstall refuses a recorded key file that resolves into share" {
  need node
  mkdir -p "$BERCAIL_SHARE_DIR" "$HOME/.pi"
  ln -s "$BERCAIL_SHARE_DIR" "$HOME/.pi/agent"
  run_compiled bstack pi-keys
  printf '{"mine":"ctrl+p"}\n' >"$(PI_KEYS)"
  assert_removal_refused "$(PI_KEYS)"
}

@test "uninstall never strands a Pi key link through share" {
  need node
  run_compiled bstack pi-keys
  mkdir -p "$BERCAIL_SHARE_DIR"
  mv "$(PI_KEYS)" "$HOME/mine"
  ln -s "$HOME/mine" "$BERCAIL_SHARE_DIR/alias"
  ln -s "$BERCAIL_SHARE_DIR/alias" "$(PI_KEYS)"
  assert_removal_refused "$(PI_KEYS)"
  mv "$HOME/.pi/agent" "$HOME/keys"
  mv -f "$HOME/mine" "$HOME/keys/keybindings.json"
  ln -s "$HOME/keys" "$BERCAIL_SHARE_DIR/parent-alias"
  ln -s "$BERCAIL_SHARE_DIR/parent-alias" "$HOME/.pi/agent"
  assert_removal_refused "$(PI_KEYS)"
}

@test "uninstall never rewrites a shared inode" {
  local mode file
  file="$(PI_KEYS)"
  printf '{"app.message.dequeue":"alt+q","mine":"ctrl+p"}\n' >"$HOME/mine"
  for mode in compiled recovery; do
    need node
    run_compiled bstack pi-keys
    ln -f "$HOME/mine" "$file"
    if [[ $mode == recovery ]]; then printf '#!/bin/sh\nexit 127\n' >"$FAKE_BIN/node"; fi
    remove_bstack
    jq -e '."app.message.dequeue" == "alt+q"' "$HOME/mine"
    rm -f "$file"
  done
}

@test "uninstall detects an undecodable filename before Effect withdraws the lead" {
  need node
  mkdir -p "$BSTACK_PI_DIR"
  echo '["pi"]' >"$BSTACK_PI_DIR/lead.json"
  touch "$BSTACK_PI_DIR/"$'\377' "$BSTACK_PI_DIR.sha256"
  local rc=0
  remove_bstack || rc=$?
  [[ $rc == 1 && -s "$BSTACK_PI_DIR/lead.json" ]]
}

@test "receipt refusal does not take a working mixed profile offline" {
  [[ $EUID != 0 ]] || skip 'root can write mode 500'
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  chmod 500 "$BERCAIL_SHARE_DIR"
  local rc=0
  FAKE_PI_READY=openai deploy_bstack >/dev/null || rc=$?
  chmod 700 "$BERCAIL_SHARE_DIR"
  [[ $rc == 1 && -s "$BSTACK_PI_DIR/lead.json" && -s "$BSTACK_PI_DIR/extensions/guard.ts" ]]
}

@test "an unreadable old template blocks uninstall but not publication" {
  [[ $EUID != 0 ]] || skip 'root can read mode 000'
  local t="$BSTACK_PI_TEMPLATES"
  mkdir -p "$t"
  printf 'managed by bercail (bstack)\n' >"$t/bstack-builder.md"
  chmod 000 "$t/bstack-builder.md"
  write_pi_config
  FAKE_PI_READY=openai deploy_bstack >/dev/null
  [[ -s "$BSTACK_PI_DIR/lead.json" ]]
  assert_removal_refused "$t/bstack-builder.md"
  chmod 000 "$t"
  local rc=0
  remove_bstack || rc=$?
  chmod 700 "$t"
  [[ $rc == 1 ]]
}

@test "Pi deploy leaves a template without the marker alone" {
  reset_home
  write_pi_config
  mkdir -p "$(PI_TEMPLATES)"
  printf 'my own builder\n' >"$(PI_TEMPLATES)/bstack-builder.md"
  FAKE_PI_READY="claude-bridge" deploy_bstack >"$BATS_TEST_TMPDIR/pi.log" 2>&1 || fail "deploy"
  grep -qx 'my own builder' "$(PI_TEMPLATES)/bstack-builder.md" || fail "their template changed"
}

@test "uninstall removes only the Pi profile; deploy has no switch, whatever enabled or harness say" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge"
  deploy_bstack >/dev/null 2>&1
  mkdir -p "$(PI_TEMPLATES)"
  # One an older release rendered.
  printf -- '---\nname: bstack-judge\ndescription: x (managed by bercail (bstack))\n---\n' >"$(PI_TEMPLATES)/bstack-judge.md"
  printf 'mine\n' >"$(PI_TEMPLATES)/reviewer.md"
  printf 'mine\n' >"$(PI_TEMPLATES)/bstack-mine.md"
  remove_bstack >/dev/null 2>&1
  [[ ! -d "$(PI_DIR)" && ! -e "$(PI_TEMPLATES)/bstack-judge.md" ]] || fail "remove takes the profile and an old release's template"
  [[ -f "$(PI_TEMPLATES)/reviewer.md" && -f "$(PI_TEMPLATES)/bstack-mine.md" ]] || fail "remove keeps the person's templates"

  # Keys left from an older bercail change nothing: bstack is Pi and always deployed.
  write_config <<'EOF'
[bstack]
enabled = false
harness = "old"
EOF
  deploy_bstack >/dev/null 2>&1 || fail "leftover keys deploy"
  [[ -f "$(PI_DIR)/lead.json" ]] && jq -e 'has("bstack-builder")' "$(PI_DIR)/roles.json" >/dev/null || fail "leftover keys still get Pi"
  unset FAKE_PI_READY
}

@test "GPT-only overrides pins for every role and keeps the guard and read-only reviewer" {
  need_compiled
  export FAKE_PI_READY='openai claude-bridge'
  write_config <<'EOF'
[bstack]
gpt_only = true
lead = "claude"
build = "fable"
judge = "openai/gpt-6.3-astra#low"
gpt = "claude-bridge/claude-opus-5"
fable = "claude-bridge/claude-fable-5-2"
opencode = "opencode-go/glm-5.4"
EOF
  deploy_bstack
  local p lead=openai/gpt-6.3-astra:high judge=openai/gpt-6.2-sol:high
  p="$(PI_DIR)"
  role_is bstack-builder builder "$lead" bstack-builder
  role_is bstack-autopilot autopilot "$lead" bstack-autopilot
  role_is bstack-judge judge "$judge" bstack-judge
  no_role bstack-builder-fable bstack-judge-fable bstack-builder-gpt bstack-judge-sol bstack-judge-claude
  jq -es --arg guard "$p/extensions/guard.ts" --arg lead "$lead" '
    .[0][1:3] == ["--model",$lead] and ([.[0], .[1][]] | all(index(["-e",$guard]) != null and all(contains("claude") | not)))' \
    "$p/lead.json" "$p/roles.json" >/dev/null
  jq -e --arg judge "$judge" --arg gate "$p/extensions/review.ts" '
    .[1:3] == ["--model",$judge] and index(["-e",$gate,"--tools","read,grep,find,ls"]) != null' "$p/review.json" >/dev/null
  assert_eq $'gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.2-sol#high' "$(<"$p/models")"
  [[ "$(bstack_status)" == *"judge = $judge"* ]]
}

@test "turning GPT-only off restores mixed dispatch on the next deploy" {
  need_compiled
  export FAKE_PI_READY='openai claude-bridge'
  write_config <<<'[bstack]
gpt_only = true'
  deploy_bstack
  role_is bstack-judge judge openai/gpt-6.2-sol:high bstack-judge
  write_config <<<'[bstack]
gpt_only = false
opencode = "opencode-go/glm-5.4"'
  deploy_bstack
  role_is bstack-builder builder openai/gpt-6.3-astra:high bstack-builder
  role_is bstack-judge judge openai/gpt-6.3-astra:high bstack-judge
  grep -q '^fable=claude-bridge/' "$(PI_DIR)/models"
  grep -qxF 'opencode=opencode-go/glm-5.4' "$(PI_DIR)/models"
}

linked_profile() {
  export FAKE_PI_READY=openai FAKE_PI_LAUNCH_LOG="$HOME/launched"
  deploy_bstack >/dev/null
  local file
  for file; do
    mv "$BSTACK_PI_DIR/$file" "$HOME/${file##*/}"
    ln -s "$HOME/${file##*/}" "$BSTACK_PI_DIR/$file"
  done
  # Refuse one removal, whether a GPT-only unlink or a mixed move aside.
  for file in rm mv; do
    cat >"$FAKE_BIN/$file" <<'SH'
#!/bin/bash
[[ -z $DENIED || $2 != */pi/"$DENIED" ]] || exit 1
exec "/bin/${0##*/}" "$@"
SH
    chmod +x "$FAKE_BIN/$file"
  done
}

@test "GPT-only blocks the ready pair before unlinking launchers, even if the second unlink fails" {
  write_pi_config
  set_bstack gpt_only true
  local p="$BSTACK_PI_DIR"
  linked_profile roles.json review.json
  if DENIED=review.json deploy_bstack; then fail 'ignored a failed unlink'; fi
  if "$ROOT/bin/bercail-desk-agent"; then fail 'started a partially disabled lead'; fi
  [[ ! -e "$FAKE_PI_LAUNCH_LOG" && ! -L "$p/roles.json" && -L "$p/review.json" ]]
  jq -es 'all(length > 0)' "$HOME/roles.json" "$HOME/review.json" >/dev/null
}

@test "GPT-only refuses the old mixed desk even when the first invalidation write fails" {
  export FAKE_PI_READY='openai claude-bridge' FAKE_PI_LAUNCH_LOG="$HOME/launched"
  write_pi_config
  deploy_bstack
  write_config <<<'[bstack]
gpt_only = true'
  fail_copy disabled
  if deploy_bstack; then fail 'replaced an unwritable profile'; fi
  [[ -f "$HOME/failed" ]]
  grep -q '^claude=claude-bridge/' "$(PI_DIR)/models"
  if "$ROOT/bin/bercail-desk-agent"; then fail 'started the old mixed lead'; fi
  [[ ! -e "$FAKE_PI_LAUNCH_LOG" ]]
}

# Fail a publish copy and, optionally, every copy during rollback too.
fail_copy() {
  export FAIL_SOURCE="$1" FAIL_AGAIN="${2:-}"
  cat >"$FAKE_BIN/cp" <<'SH'
#!/usr/bin/env bash
[[ $1 != -- ]] || shift
[[ $1 == */"$FAIL_SOURCE" || ( -n $FAIL_AGAIN && -f $HOME/failed ) ]] || exec /bin/cp "$@"
touch "$HOME/failed"
exit 1
SH
  chmod +x "$FAKE_BIN/cp"
}

@test "a linked mixed lead or reviewer that cannot be removed keeps the old roles and extensions" {
  write_pi_config
  local file p="$BSTACK_PI_DIR"
  linked_profile extensions/fallback.ts lead.json review.json
  for file in lead.json review.json; do
    if DENIED="$file" deploy_bstack >/dev/null; then fail "ignored a failed unlink of $file"; fi
    [[ -L "$p/lead.json" && -L "$p/review.json" && -s "$p/roles.json" && -s "$p/web-reader.json" && -s "$p/extensions/fallback.ts" ]]
  done
}

@test "a read-only mixed profile keeps the extensions its regular launchers need" {
  [[ $EUID != 0 ]] || skip 'root can write to a 0555 directory'
  write_pi_config
  local p="$BSTACK_PI_DIR" rc=0
  linked_profile extensions/fallback.ts
  set_bstack gpt '"openai/gpt-6.1-sol"'
  chmod 0555 "$p"
  deploy_bstack >/dev/null || rc=$?
  chmod 0755 "$p"
  [[ $rc == 1 && -s "$p/lead.json" && -s "$p/roles.json" && -s "$p/extensions/fallback.ts" ]]
}

@test "a failed mixed launcher update cannot start a new lead with yesterday's roles" {
  export FAKE_PI_READY=openai FAKE_PI_LAUNCH_LOG="$HOME/launched"
  write_pi_config
  deploy_bstack >/dev/null
  set_bstack gpt '"openai/gpt-6.1-sol"'
  fail_copy roles.json again
  if deploy_bstack >/dev/null; then fail 'published an incomplete profile'; fi
  [[ -f "$HOME/failed" ]]
  if "$ROOT/bin/bercail-desk-agent"; then fail 'started an incomplete profile'; fi
  [[ ! -e "$FAKE_PI_LAUNCH_LOG" ]]
}

@test "GPT-only publishes readiness last even when rollback cannot clear the new lead" {
  need_compiled
  export FAKE_PI_READY=openai FAKE_PI_LAUNCH_LOG="$HOME/launched"
  write_config <<<'[bstack]
gpt_only = true'
  local p
  p="$(PI_DIR)"
  fail_copy roles.json again
  if deploy_bstack; then fail 'published an incomplete profile'; fi
  [[ -f "$HOME/failed" ]]
  jq -e '.[0] == "pi"' "$p/lead.json" >/dev/null
  [[ "$(<"$p/models")" == 'gpt_only=true' ]]
  if "$ROOT/bin/bercail-desk-agent"; then fail 'started an incomplete profile'; fi
  [[ ! -e "$FAKE_PI_LAUNCH_LOG" ]]
}

@test "GPT-only reconfigure fails with commands disabled if a stale extension cannot be replaced" {
  export FAKE_PI_READY='openai claude-bridge'
  write_pi_config
  deploy_bstack
  local p out
  p="$(PI_DIR)"
  echo stale >"$p/extensions/fallback.ts"
  write_config <<<'[bstack]
gpt_only = true'
  printf '#!/bin/sh\necho 99.0.0\n' >"$FAKE_BIN/tuicr"
  cat >"$FAKE_BIN/cp" <<'SH'
#!/usr/bin/env bash
if [[ " $* " == *'/src/pi/extensions/fallback.ts '* ]]; then echo 'cannot copy fallback.ts' >&2; exit 1; fi
exec /bin/cp "$@"
SH
  chmod +x "$FAKE_BIN/tuicr" "$FAKE_BIN/cp"
  if out="$("$ROOT/bin/bercail" reconfigure 2>&1)"; then fail "reported success with stale fallback.ts"; fi
  [[ "$out" == *'cannot copy fallback.ts'* ]] || fail "$out"
  jq -e '. == {}' "$p/roles.json" >/dev/null
  jq -es 'all(. == [])' "$p/lead.json" "$p/review.json" "$p/web-reader.json" >/dev/null
  assert_eq 'gpt_only=true' "$(<"$p/models")"
}

@test "GPT-only keeps roles disabled when the sibling model listener cannot be installed" {
  need_compiled
  export FAKE_PI_READY=openai
  write_config <<<'[bstack]
gpt_only = true'
  fail_copy config/pi/extensions/bercail-desk.ts
  if deploy_bstack; then fail 'published roles without their listener'; fi
  jq -e '. == {}' "$(PI_DIR)/roles.json" >/dev/null
  assert_eq 'gpt_only=true' "$(<"$(PI_DIR)/models")"
}

@test "GPT-only refuses a missing login, Astra or Sol without leaving old commands runnable" {
  export FAKE_PI_READY='openai claude-bridge'
  local p models out
  p="$(PI_DIR)"
  for models in gpt-6.3-astra gpt-6.2-sol both; do
    write_pi_config
    deploy_bstack
    write_config <<<'[bstack]
gpt_only = true'
    export FAKE_GPT_MODELS="$models"
    if [[ "$models" == both ]]; then
      export FAKE_PI_READY=claude-bridge FAKE_GPT_MODELS='gpt-6.3-astra gpt-6.2-sol'
    fi
    if out="$(deploy_bstack 2>&1)"; then fail "accepted $models: $out"; fi
    [[ "$out" == *GPT-only* ]] || fail "$models: $out"
    jq -e '. == {}' "$p/roles.json" >/dev/null
    jq -es 'all(. == [])' "$p/lead.json" "$p/review.json" "$p/web-reader.json" >/dev/null
    [[ "$(<"$p/models")" == 'gpt_only=true' ]]
  done
}

@test "status reports roles, missing logins and a pin Pi cannot run" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge xai"
  deploy_bstack >/dev/null 2>&1
  local out
  out="$(bstack_status)"
  grep -q 'lead = (the default model in Pi)' <<<"$out" || fail "lead: $out"
  grep -q 'build = (the default model in Pi)' <<<"$out" || fail "build: $out"
  grep -q 'judge = claude-bridge/claude-fable-5-2:high' <<<"$out" || fail "judge on Fable until ChatGPT is connected: $out"
  grep -q 'fable  claude-bridge/claude-fable-5-2:high (auto)' <<<"$out" || fail "status names the Fable model: $out"
  grep -q 'gpt.*/login openai' <<<"$out" || fail "missing login hint: $out"
  if names_xai <<<"$out"; then fail "status lists no xAI, even with an xai login: $out"; fi
  out="$(FAKE_PI_READY="claude-bridge openai" bstack_status)"
  grep -q 'judge = openai/gpt-6.3-astra:high' <<<"$out" || fail "judge on GPT: $out"
  grep -q 'on a plan limit: desks Astra > Opus, Shep and Discuss Opus only,' <<<"$out" || fail "status says what a limit does: $out"
  set_bstack lead '"claude"'
  set_bstack claude '"anthropic/claude-opus-9#high"'
  grep -q 'not in pi --list-models' <<<"$(bstack_status)" || fail "status flags the pin"
  set_bstack claude '"claude-bridge/claude-opus-5-5:high"'
  deploy_bstack >/dev/null 2>&1
  if grep -q 'not in pi --list-models' <<<"$(bstack_status)"; then
    fail "status knows a :level pin"
  fi
  unset FAKE_PI_READY
}

@test "setup on Pi deploys and prints the logins to run; on and off are not commands" {
  reset_home
  write_pi_config
  FAKE_PI_READY="claude-bridge" bstack_setup >"$BATS_TEST_TMPDIR/setup.log" 2>&1 || fail "setup: $(cat "$BATS_TEST_TMPDIR/setup.log")"
  [[ -f "$(PI_DIR)/instructions.md" ]] || fail "setup deploys"
  grep -q '/login openai' "$BATS_TEST_TMPDIR/setup.log" || fail "setup hints: $(cat "$BATS_TEST_TMPDIR/setup.log")"
  if names_xai <"$BATS_TEST_TMPDIR/setup.log"; then fail "setup names no xAI: $(cat "$BATS_TEST_TMPDIR/setup.log")"; fi
  # Under set -e, a failed status still leaves the next step. Preparation is required.
  (bstack_status() { return 1; }; export FAKE_PI_READY="claude-bridge"; bstack_setup) >"$BATS_TEST_TMPDIR/setup.log" 2>&1
  grep -q '^next: ' "$BATS_TEST_TMPDIR/setup.log" || fail "setup without status: $(cat "$BATS_TEST_TMPDIR/setup.log")"
  if (run_compiled() { return 1; }; bstack_setup); then fail "setup without Pi preparation"; fi
  local sub out
  for sub in on off; do
    if out="$(cmd_bstack "$sub" 2>&1)"; then fail "bstack $sub ran: $out"; fi
    [[ "$out" == 'error: usage: bercail bstack status|setup' ]] || fail "bstack $sub: $out"
  done
  [[ -f "$(PI_DIR)/lead.json" ]] || fail "off removed nothing"
}

@test "every bstack role and the empty-role lead runs on a scratch TMPDIR, loads bridge, fallback, search then guard, pi-emphasis, the beads actor, the prompts, instructions and skill, and unsets Anthropic env" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  deploy_bstack >/dev/null 2>&1
  export ANTHROPIC_API_KEY=secret ANTHROPIC_BASE_URL=https://wrong ANTHROPIC_AUTH_TOKEN=secret
  export FAKE_PI_LAUNCH_LOG="$BATS_TEST_TMPDIR/pi-launch"
  # The roles start Pi through this checkout's bercail scratch run, whose end
  # asks the compiled bercail whether the folder may go.
  need node
  ln -s "$ROOT/bin/bercail" "$FAKE_BIN/bercail"
  local name p args scratch
  local -a names argv
  p="$(PI_DIR)"
  # The fake logs one argument a line: WHAT... must be whole arguments, in order.
  has_run() { # who what...
    local who="$1" run
    shift
    run="$(printf '%s\n' "$@")"
    [[ "$args" == *$'\n'"$run"$'\n'* ]] || fail "$who starts pi without '$*': $args"
  }
  launched() { # who argv...
    rm -f "$FAKE_PI_LAUNCH_LOG" "$FAKE_PI_LAUNCH_LOG.env"
    "${@:2}"
    scratch="$(sed -n 's/^TMPDIR=//p' "$FAKE_PI_LAUNCH_LOG.env")"
    [[ "$scratch" == "$BERCAIL_SCRATCH_ROOT/"* && ! -e "$scratch" ]] \
      || fail "$1 runs Pi on a scratch TMPDIR it removes after: $scratch"
    args=$'\n'"$(<"$FAKE_PI_LAUNCH_LOG")"$'\n'
    has_run "$1" -e npm:pi-claude-bridge@0.13.4
    has_run "$1" -e "$p/extensions/fallback.ts" -e "$p/extensions/web-search.ts" -e "$p/extensions/guard.ts"
    has_run "$1" -e "$p/extensions/pi-emphasis/index.ts"
    has_run "$1" -e "$p/extensions/actor.ts"
    has_run "$1" -e "$p/extensions/web-fetch.ts"
    has_run "$1" --prompt-template "$p/prompts"
    has_run "$1" --append-system-prompt "$p/instructions.md"
    has_run "$1" --skill "$(skill_canonical_dir bstack)"
    if grep -q '^ANTHROPIC_' "$FAKE_PI_LAUNCH_LOG.env"; then fail "Anthropic env leaked from $1"; fi
  }
  mapfile -t names < <(jq -r 'keys[]' "$p/roles.json")
  ((${#names[@]} == 8)) || fail "roles: ${names[*]}"
  for name in "${names[@]}"; do
    mapfile -t argv < <(jq -r --arg n "$name" '.[$n][]' "$p/roles.json")
    launched "$name" "${argv[@]}"
  done
  launched lead bercail scratch run -- "$ROOT/bin/bercail-desk-agent"
  assert_eq 'claude-bridge/claude-opus-5-5#high' "$(resolved claude)" 'Claude auth probe also sanitizes env'
  unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN FAKE_PI_LAUNCH_LOG FAKE_PI_READY
}

# On PATH, the real Pi at $1 on a role's argv with the flags after it, one prompt
# long, its bridge and model swapped for a fake provider. Roles discover no
# extension, so the provider comes with -e.
offline_role_pi() {
  local real="$1"
  shift
  cat >"$FAKE_BIN/pi" <<PI
#!/usr/bin/env bash
args=()
while ((\$#)); do
  case "\$1" in
    -e) [[ "\$2" == npm:* ]] || args+=("\$1" "\$2"); shift 2 ;;
    --model) shift 2 ;;
    *) args+=("\$1"); shift ;;
  esac
done
exec $(printf %q "$real") --offline --no-mcp -e $(printf %q "$ROOT/tests/desk_session_pi_provider.ts") --session-dir "\$SESSIONS" "\${args[@]}" $* -p ping
PI
  chmod +x "$FAKE_BIN/pi"
}

# bats test_tags=live
@test "live: a deployed role loads bercail's extensions and a trusted repo's Entire one, never the person's" {
  local pi out name agent="$HOME/.pi/agent" project="$BATS_TEST_TMPDIR/project" probe="$BATS_TEST_TMPDIR/probe.ts" review want web
  local -a argv
  pi="$(HOME="$TEST_REAL_HOME" PATH="$TEST_REAL_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai" SESSIONS="$BATS_TEST_TMPDIR/sessions" LOADED="$BATS_TEST_TMPDIR/loaded"
  deploy_bstack >/dev/null 2>&1 || fail "deploy"
  ln -s "$ROOT/bin/bercail" "$FAKE_BIN/bercail"
  # Each extension says it loaded; the probe names the file behind each web tool.
  printf '%s\n' 'import { appendFileSync } from "node:fs";' \
    'export default (pi) => pi.on("resources_discover", () => {' \
    '  for (const tool of pi.getAllTools().filter((t) => t.name.startsWith("web_")))' \
    '    appendFileSync(process.env.LOADED, `${tool.name}=${tool.sourceInfo.path}\n`);' \
    '});' >"$probe"
  says_loaded() { printf 'import { appendFileSync } from "node:fs";\nexport default () => appendFileSync(process.env.LOADED, "%s\\n");\n' "$1"; }
  mkdir -p "$agent/extensions" "$project/.entire" "$project/.pi/extensions/entire"
  says_loaded settings >"$BATS_TEST_TMPDIR/third.ts"
  says_loaded global >"$agent/extensions/third.ts"
  says_loaded project >"$project/.pi/extensions/other.ts"
  says_loaded entire >"$project/.pi/extensions/entire/index.ts"
  jq -n --arg third "$BATS_TEST_TMPDIR/third.ts" '{defaultProvider: "fake", defaultModel: "model", extensions: [$third]}' >"$agent/settings.json"
  jq -n --arg dir "$BATS_TEST_TMPDIR" '{($dir): true}' >"$agent/trust.json"
  printf '{"enabled":true}\n' >"$project/.entire/settings.json"
  git -C "$project" init -q
  git -C "$project" add .
  git -C "$project" -c user.name=t -c user.email=t@example.com commit -qm entire
  offline_role_pi "$pi" -e "$probe"
  loads() { # folder argv...: what the run loaded, sorted, on one line
    : >"$LOADED"
    out="$(cd "$1" && env -u HC_TERMINAL_ID "${@:2}" </dev/null 2>&1)" || fail "${*:2}: $out"
    [[ "$out" == *OK* ]] || fail "${*:2} on the fake model: $out"
    LC_ALL=C sort "$LOADED" | paste -sd ' '
  }
  assert_eq "entire global project settings" "$(loads "$project" pi)" "a plain pi loads them all"
  # The web tools are for the lead and the builder (webRoles in guard.ts).
  web="web_ask=$(PI_DIR)/extensions/web-search.ts web_fetch=$(PI_DIR)/extensions/web-fetch.ts web_search=$(PI_DIR)/extensions/web-search.ts"
  assert_eq "entire $web" \
    "$(loads "$project" "$ROOT/bin/bercail-desk-agent")" "the desk's lead"
  assert_eq "entire" "$(loads "$project" "$ROOT/bin/bercail-desk-agent" pi)" "a desk's own Pi command"
  for name in bstack-builder bstack-judge bstack-autopilot; do
    mapfile -t argv < <(jq -r --arg n "$name" '.[$n][]' "$(PI_DIR)/roles.json")
    want=""
    [[ "$name" != bstack-builder ]] || want="$web"
    assert_eq "$want" "$(loads "$project" "${argv[@]}")" "$name as deployed"
  done
  mapfile -t argv < <(jq -r '.[]' "$(PI_DIR)/review.json")
  assert_eq "" "$(loads "$project" "${argv[@]}")" "review-pr's reviewer"
  review="$BATS_TEST_TMPDIR/project.review-3"
  mv "$project" "$review"
  assert_eq "$web" \
    "$(loads "$review" "$ROOT/bin/bercail-desk-agent")" "a desk in a review worktree"
}

# The deployed profile, and a pi on PATH that runs the web reader's argv on real Pi. Its calls are
# PI_GUARD_COMMANDS or, behind the holder's short environment, the file $HOME/calls.
reader_pi() {
  local pi
  pi="$(HOME="$TEST_REAL_HOME" PATH="$TEST_REAL_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  need node
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  deploy_bstack >/dev/null 2>&1 || fail "deploy"
  ln -s "$ROOT/bin/bercail" "$FAKE_BIN/bercail"
  # The deployed argv, its bridge and model swapped for the fake provider.
  cat >"$FAKE_BIN/pi" <<PI
#!/usr/bin/env bash
args=()
while ((\$#)); do
  case "\$1" in
    -e) [[ "\$2" == npm:* ]] || args+=("\$1" "\$2"); shift 2 ;;
    --model) args+=(--model fake-guard/model); shift 2 ;;
    *) args+=("\$1"); shift ;;
  esac
done
echo "\$\$" >>"\$HOME/pids"
export PI_GUARD_COMMANDS="\${PI_GUARD_COMMANDS:-\$(<"\$HOME/calls")}"
exec $(printf %q "$pi") --offline --mode json -e $(printf %q "$ROOT/tests/pi_guard_provider.ts") "\${args[@]}"
PI
}

# bats test_tags=live
@test "live: the deployed web reader searches through its parent, under the guard, and sends one answer" {
  local out empty="$BATS_TEST_TMPDIR/empty"
  local -a argv
  reader_pi
  # Pi adds these to the prompt of a run that names none of its own.
  mkdir -p "$HOME/.pi/agent"
  printf 'person-only words\n' | tee "$HOME/.pi/agent/APPEND_SYSTEM.md" "$HOME/.pi/agent/SYSTEM.md" "$HOME/.pi/agent/AGENTS.md" >/dev/null
  mapfile -t argv < <(jq -r '.[]' "$(PI_DIR)/web-reader.json")
  mkdir "$empty"
  reads() { # calls argv...
    out="$(node "$ROOT/tests/web_reader_live.ts" "$empty" "$@")" || fail "$out"
  }
  reads '[{"query":"limits"},{"url":"http://127.0.0.1:9/private"},{"tool":"answer","input":{"answer":"Zero.","quotes":[{"text":"made up","url":"https://docs.example/"}],"unsure":"nothing"}},{"query":"never"}]' "${argv[@]}"
  jq -e '.code == 0 and (.sent | map(.type)) == ["search", "answer"] and .sent[0].query == "limits"
    and (.sent[1].text | startswith("Quotes, each checked against its page: 0. Dropped, not on the page they name: 1."))
    and (.output | contains("found for limits") and contains("127.0.0.1 has no public address")
      and contains("You read the public web") and (contains("person-only words") | not))' <<<"$out" >/dev/null || fail "$out"
  # Roles start with --no-extensions, so its own log shows the guard was there.
  assert_eq $'web-reader web_search \nweb-reader web_fetch 127.0.0.1:9' \
    "$(jq -r '"\(.role) \(.tool) \(.command)"' "$HOME/.local/state/bercail/guard-web.jsonl")" "the guard's log"
  reads '[{"tool":"read","input":{"path":"/etc/hosts"}},null]' "${argv[@]}"
  jq -e '(.output | contains("Tool read not found")) and .sent == [{type: "failed", why: "the reader ended without an answer"}]' \
    <<<"$out" >/dev/null || fail "$out"
  # The second layer: the guard refuses the tool that a wider --tools would give it.
  reads '[{"tool":"read","input":{"path":"/etc/hosts"}},"true",null]' "${argv[@]/#web_search,web_fetch,answer/read,bash}"
  jq -e '[.output | scan("The web reader has only web_search, web_fetch and answer")] | length >= 2' <<<"$out" >/dev/null || fail "$out"
}

# bats test_tags=live
@test "live: the deployed web holder answers with real Pi as its reader, which ends when the holder is killed" {
  reader_pi
  # As deployed, beside no node_modules: plain Node must resolve every import.
  # A socket's path is at most 107 bytes, and HOME here takes most of them.
  XDG_STATE_HOME="$BATS_TEST_TMPDIR/s" node "$ROOT/tests/web_holder_live.ts" "$(PI_DIR)/web-holder.ts"
}

# bats test_tags=live
@test "live: a deployed builder's and judge's first Pi prompt keep the project's AGENTS.md but not the person's own Pi" {
  local pi name out prompt profile="$BATS_TEST_TMPDIR/personal pi" project="$BATS_TEST_TMPDIR/project" sessions="$BATS_TEST_TMPDIR/sessions"
  local -a argv
  pi="$(HOME="$TEST_REAL_HOME" PATH="$TEST_REAL_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  deploy_bstack >/dev/null 2>&1 || fail "deploy"
  ln -s "$ROOT/bin/bercail" "$FAKE_BIN/bercail"
  # The installed Pi on the role's argv, offline on a fake provider: no bridge to
  # install and no model to reach.
  offline_role_pi "$pi" --no-tools
  mkdir -p "$profile" "$project"
  printf '%s\n' '{"defaultProvider":"fake","defaultModel":"model"}' >"$profile/settings.json"
  printf '%s\n' 'PERSONAL_AGENTS_SENTINEL' >"$profile/AGENTS.md"
  printf '%s\n' 'PERSONAL_APPEND_SENTINEL' >"$profile/APPEND_SYSTEM.md"
  printf '%s\n' 'PROJECT_AGENTS_SENTINEL' >"$project/AGENTS.md"
  cd "$project" || fail "no project folder"
  for name in bstack-builder bstack-judge; do
    mapfile -t argv < <(jq -r --arg n "$name" '.[$n][]' "$(PI_DIR)/roles.json")
    out="$(env -u HC_TERMINAL_ID PI_CODING_AGENT_DIR="$profile" SESSIONS="$sessions/$name" "${argv[@]}" </dev/null 2>&1)" ||
      fail "$name on the fake model: $out"
    [[ "$out" == OK ]] || fail "$name on the fake model: $out"
    prompt="$(jq -nc 'first(inputs | select(.message.role == "system") | .message)' "$sessions/$name/"*.jsonl)"
    [[ "$prompt" == *PROJECT_AGENTS_SENTINEL* ]] || fail "$name's first prompt lost the project's AGENTS.md"
    [[ "$prompt" != *PERSONAL_AGENTS_SENTINEL* && "$prompt" != *PERSONAL_APPEND_SENTINEL* ]] ||
      fail "$name's first prompt holds the person's own Pi instructions"
  done
}

@test "git in a role's Pi opens no editor: a commit with no -m returns at once" {
  need_compiled
  ln -s "$ROOT/bin/bercail" "$FAKE_BIN/bercail"
  deploy_bstack >/dev/null
  local -a argv
  mapfile -t argv < <(jq -r '.["bstack-builder"][]' "$(PI_DIR)/roles.json")
  pi_runs_git_editors
  no_git_editor_opened "$(GIT_MERGE_AUTOEDIT=yes "${argv[@]}")"
}

@test "Pi preparation previews only the missing installs in the selected agent folder" {
  need_compiled
  export PI_CODING_AGENT_DIR="$HOME/other agent"
  local out cache="$PI_CODING_AGENT_DIR/tmp/extensions/npm/f35b2129/node_modules/pi-claude-bridge"
  mkdir -p "$cache"
  out="$(run_compiled bstack prepare-pi 1.5.1 --dry-run)" || fail "preview: $out"
  assert_eq $'→ [dry-run] pi install npm:pi-claude-bridge@0.13.4\n→ [dry-run] pi -ne -e npm:pi-claude-bridge@0.13.4 --list-models' "$out"
  printf '{"packages":[{"source":"npm:pi-claude-bridge@0.13.4"}]}\n' >"$PI_CODING_AGENT_DIR/settings.json"
  out="$(run_compiled bstack prepare-pi 1.5.1 --dry-run)" || fail "preview: $out"
  assert_eq '→ [dry-run] pi -ne -e npm:pi-claude-bridge@0.13.4 --list-models' "$out"
  printf '{"version":"0.13.4"}\n' >"$cache/package.json"
  out="$(run_compiled bstack prepare-pi 1.5.1 --dry-run)" || fail "preview: $out"
  assert_eq '' "$out"
  [[ ! -e "$HOME/.pi" ]] || fail "preview ran Pi's installer or filled the cache"
}

@test "Pi preparation refuses a folder whose name Node cannot pass to Pi intact" {
  need_compiled
  local out rc=0
  out="$(PI_CODING_AGENT_DIR="$HOME/"$'agent\xff' run_compiled bstack prepare-pi 1.5.1 2>&1)" || rc=$?
  assert_eq 1 "$rc"
  [[ "$out" == *'PI_CODING_AGENT_DIR'* ]] || fail "no folder warning: $out"
  [[ ! -e "$HOME/.pi" ]] || fail "installed in the wrong folder"
}

@test "deploy stops before it writes Pi's files when Node cannot read the scratch folder's name" {
  reset_home
  write_pi_config
  mkdir -p "$HOME/.pi/agent" "$BATS_TEST_TMPDIR/"$'scratch\xff'
  printf '{"mine":true}\n' | tee "$HOME/mine.json" >"$(PI_MODELS)"
  local out rc=0
  out="$(TMPDIR="$BATS_TEST_TMPDIR/"$'scratch\xff' FAKE_PI_READY="claude-bridge" deploy_bstack 2>&1)" || rc=$?
  assert_eq 1 "$rc" "$out"
  [[ "$out" == *'TMPDIR'* ]] || fail "names no TMPDIR: $out"
  cmp "$HOME/mine.json" "$(PI_MODELS)" || fail "changed the person's models"
  [[ ! -e "$HOME/.pi/install-log" ]] || fail "installed the bridge"
}

@test "Pi preparation accepts a version line followed by non-UTF-8 output" {
  need_compiled
  cat >"$FAKE_BIN/pi" <<'SH'
#!/bin/sh
[ "$1" = --version ] || exit 2
printf 'Pi 1.5.2\n\377\n'
SH
  local out
  out="$(run_compiled bstack prepare-pi 1.5.1 --gpt-only 2>&1)" || fail "version check: $out"
  assert_eq '' "$out"
}

@test "GPT-only preparation checks the first version in Pi's banner but never installs the bridge" {
  need_compiled
  local out rc=0
  FAKE_PI_VERSION='Pi 1.5.1 (node 22.1)' run_compiled bstack prepare-pi 1.5.1 --gpt-only
  out="$(FAKE_PI_VERSION='Pi 1.5.0 (node 22.1)' run_compiled bstack prepare-pi 1.5.1 --gpt-only 2>&1)" || rc=$?
  assert_eq 1 "$rc"
  assert_eq 'warning: bstack needs Pi >=1.5.1' "$out"
  [[ ! -e "$HOME/.pi" ]] || fail "GPT-only installed the bridge or filled the cache"
}

@test "deploy installs the pinned bridge in Pi's -e cache, and only warns when it cannot" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  local err="$BATS_TEST_TMPDIR/err"
  local cache="$HOME/.pi/agent/tmp/extensions/npm/f35b2129/node_modules/pi-claude-bridge"
  mkdir -p "$cache" "$HOME/.pi/agent/tmp/extensions/npm/0ld0ld00/node_modules/pi-claude-bridge"
  printf '{"version":"0.12.0"}\n' >"$cache/package.json"
  printf '{"version":"0.13.4"}\n' >"$HOME/.pi/agent/tmp/extensions/npm/0ld0ld00/node_modules/pi-claude-bridge/package.json"
  deploy_bstack >/dev/null 2>"$err" || fail "deploy: $(cat "$err")"
  ! grep -q 'could not install' "$err" || fail "warned after a good install: $(cat "$err")"
  deploy_bstack >/dev/null 2>"$err" || fail "second deploy: $(cat "$err")"
  assert_eq '-ne -e npm:pi-claude-bridge@0.13.4 --list-models' "$(cat "$HOME/.pi/cache-log")" "the old version in Pi's folder is replaced, once; another folder's pin does not count"
  rm -rf "$HOME/.pi/agent/tmp"
  FAKE_PI_CACHE_FAIL=1 deploy_bstack >/dev/null 2>"$err" || fail "a failed cache install stops deploy: $(cat "$err")"
  grep -qF 'could not install npm:pi-claude-bridge@0.13.4 for -e' "$err" || fail "no warning: $(cat "$err")"
}

@test "deploy upgrades an older installed bridge to the pin, once, keeping other settings" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  mkdir -p "$HOME/.pi/agent"
  touch "$HOME/.pi/bridge-installed"
  printf '{"defaultModel":"mine","packages":["npm:pi-claude-bridge@0.13.1",{"source":"npm:other@1.0.0","skills":[]}]}\n' >"$HOME/.pi/agent/settings.json"
  local out
  out="$(bstack_status)"
  grep -q 'bridge: missing' <<<"$out" || fail "status counts an older bridge as the pin: $out"
  deploy_bstack >/dev/null 2>&1 || fail "deploy"
  deploy_bstack >/dev/null 2>&1 || fail "second deploy"
  assert_eq 'install npm:pi-claude-bridge@0.13.4' "$(cat "$HOME/.pi/install-log" 2>/dev/null)" "the pin installed once"
  jq -e '.defaultModel == "mine" and (.packages | sort) == ["npm:pi-claude-bridge@0.13.4", {source:"npm:other@1.0.0", skills:[]}]' \
    "$HOME/.pi/agent/settings.json" >/dev/null || fail "settings: $(cat "$HOME/.pi/agent/settings.json")"
  grep -q 'bridge: present' <<<"$(bstack_status)" || fail "status after the upgrade"
}

@test "Pi bridge install is required and idempotent; status verifies the actual bridge and Claude Code auth, and deploy the minimum Pi version" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai"
  local out
  out="$(bstack_status)"
  grep -q 'bridge: missing' <<<"$out" || fail "status missing bridge: $out"
  [[ ! -e "$HOME/.pi/bridge-installed" ]] || fail "status installed bridge"
  if FAKE_PI_INSTALL_FAIL=1 deploy_bstack >/dev/null 2>&1; then
    fail "deploy must fail without required bridge"
  fi
  deploy_bstack >/dev/null 2>&1
  assert_eq 1 "$(wc -l <"$HOME/.pi/install-log")" "bridge installed once"
  deploy_bstack >/dev/null 2>&1
  assert_eq 1 "$(wc -l <"$HOME/.pi/install-log")" "bridge install idempotent"
  FAKE_PI_BRIDGE_MISSING=1 FAKE_PI_INSTALL_FAIL=1 deploy_bstack >/dev/null 2>&1 \
    || fail "a pinned bridge the -e cache lacks needs no second pi install"
  out="$(bstack_status)"
  grep -q 'bridge: present' <<<"$out" || fail "status bridge: $out"
  grep -q 'Claude auth: ready' <<<"$out" || fail "status Claude auth: $out"
  out="$(FAKE_PI_BRIDGE_MISSING=1 bstack_status)"
  grep -q 'bridge: missing' <<<"$out" || fail "status broken bridge: $out"
  local method
  for method in api_key api_key_helper third_party; do
    assert_eq '' "$(FAKE_CLAUDE_AUTH_METHOD="$method" resolved claude)" "$method is not a Claude plan"
    out="$(FAKE_CLAUDE_AUTH_METHOD="$method" bstack_status)"
    grep -q 'Claude auth: no subscription login' <<<"$out" || fail "status rejects $method: $out"
  done
  assert_eq 'claude-bridge/claude-opus-5-5#high' "$(FAKE_CLAUDE_AUTH_METHOD=oauth_token resolved claude)" 'oauth_token is a Claude plan'
  grep -q 'Claude auth: ready' <<<"$(FAKE_CLAUDE_AUTH_METHOD=oauth_token bstack_status)" || fail "status accepts oauth_token"
  unset FAKE_CLAUDE_AUTH_METHOD
  assert_eq '' "$(FAKE_PI_READY=anthropic resolved claude)" 'Pi anthropic login must not imply Claude Code login'
  if FAKE_PI_VERSION=1.5.0 deploy_bstack >/dev/null 2>&1; then fail "deploy old Pi"; fi
  unset FAKE_PI_READY
}

@test "bstack paths default when BERCAIL_SHARE_DIR is unset" {
  local dir
  dir="$(
    env -u BERCAIL_SHARE_DIR HOME="$HOME" bash --noprofile --norc -c \
      'source "$1"; printf "%s" "$BSTACK_PI_DIR"' _ "$ROOT/lib/bstack.sh"
  )"
  assert_eq "$HOME/.local/share/bercail/pi" "$dir" "unset share dir is ~/.local/share/bercail/pi"
}

@test "a role starts through ~/.local/bin/bercail, or the bercail on PATH when bercail is packaged" {
  need_compiled
  mkdir -p "$LOCAL_BIN"
  printf '#!/bin/sh\n' >"$LOCAL_BIN/bercail"
  chmod +x "$LOCAL_BIN/bercail"
  local argv
  deploy_bstack >/dev/null
  argv="$(jq -r '.["bstack-judge"] | join(" ")' "$(PI_DIR)/roles.json")"
  [[ "$argv" == *"BERCAIL_ROLE=judge BERCAIL_SIBLING=1 $LOCAL_BIN/bercail scratch run -- pi "* ]] || fail "installed: $argv"
  BERCAIL_PACKAGED=1 deploy_bstack >/dev/null
  argv="$(jq -r '.["bstack-judge"] | join(" ")' "$(PI_DIR)/roles.json")"
  [[ "$argv" == *"BERCAIL_ROLE=judge BERCAIL_SIBLING=1 bercail scratch run -- pi "* ]] || fail "packaged: $argv"
}
