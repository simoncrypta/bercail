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

write_pi_config() {
  need_compiled
  write_config <<'EOF'
[bstack]
EOF
}

# An empty model is a valid answer. Don't mistake a failed command for one.
resolved() {
  run_compiled bstack resolve-models | jq -er ".$1" || printf 'resolution failed'
}

@test "every bstack role and the empty-role lead runs on a scratch TMPDIR, loads bridge, fallback, search then guard, pi-emphasis, the beads actor, the prompts, instructions and skill, and unsets Anthropic env" {
  reset_home
  write_pi_config
  export FAKE_PI_READY="claude-bridge openai opencode-go" FAKE_NEW_MODELS="opencode-go/deepseek-v4.1-flash"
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
    local root="$BERCAIL_SCRATCH_ROOT" tmp="$BERCAIL_TMP_ROOT"
    rm -f "$FAKE_PI_LAUNCH_LOG" "$FAKE_PI_LAUNCH_LOG.env"
    "${@:2}"
    scratch="$(sed -n 's/^TMPDIR=//p' "$FAKE_PI_LAUNCH_LOG.env")"
    [[ "$scratch" == "$BERCAIL_SCRATCH_ROOT/"* && ! -e "$scratch" ]] \
      || fail "$1 runs Pi on a scratch TMPDIR it removes after: $scratch"
    case "$1" in
      bstack-builder* | bstack-judge*) root="$scratch" tmp="$scratch/tmp" ;;
    esac
    assert_eq "$root" "$(sed -n 's/^BERCAIL_SCRATCH_ROOT=//p' "$FAKE_PI_LAUNCH_LOG.env")" "$1 scratch root"
    assert_eq "$tmp" "$(sed -n 's/^BERCAIL_TMP_ROOT=//p' "$FAKE_PI_LAUNCH_LOG.env")" "$1 temp sweep root"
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
  assert_eq 'bstack-autopilot bstack-builder bstack-builder-deepseek bstack-judge bstack-judge-claude bstack-judge-sol' "${names[*]}" 'roles'
  for name in "${names[@]}"; do
    mapfile -t argv < <(jq -r --arg n "$name" '.[$n][]' "$p/roles.json")
    launched "$name" "${argv[@]}"
    if [[ $name == bstack-builder-deepseek ]]; then has_run "$name" --model "$FAKE_NEW_MODELS:high"; fi
  done
  launched lead bercail scratch run -- "$ROOT/bin/bercail-desk-agent"
  assert_eq 'claude-bridge/claude-opus-5-5#high' "$(resolved claude)" 'Claude auth probe also sanitizes env'
  # Without a lease neither proof role may start Pi on the inherited roots.
  printf '#!/bin/sh\nexit 1\n' >"$FAKE_BIN/flock"
  chmod +x "$FAKE_BIN/flock"
  rm -f "$FAKE_PI_LAUNCH_LOG"
  for name in builder judge; do
    if BERCAIL_ROLE="$name" bercail scratch run -- pi; then fail "$name accepted a failed lease"; fi
    [[ ! -e "$FAKE_PI_LAUNCH_LOG" ]] || fail "$name ran Pi without a lease"
  done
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
