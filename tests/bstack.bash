# shellcheck shell=bash

bstack_standins() {
  local FAKE_BIN="$1"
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
