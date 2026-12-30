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
  load bstack
  bstack_standins "$FAKE_BIN"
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

write_pi_config() {
  need_compiled
  write_config <<'EOF'
[bstack]
EOF
}

# Set KEY in [bstack], the last section of the config in these cases.
set_bstack() {
  sed -i "/^$1[[:space:]]*=/d" "$BERCAIL_USER_CONFIG"
  printf '%s = %s\n' "$1" "$2" >>"$BERCAIL_USER_CONFIG"
}

# An empty model is a valid answer. Don't mistake a failed command for one.
resolved() {
  run_compiled bstack resolve-models | jq -er ".$1" || printf 'resolution failed'
}

PI_KEYS() { printf '%s' "$HOME/.pi/agent/keybindings.json"; }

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
