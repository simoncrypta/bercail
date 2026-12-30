#!/usr/bin/env bats
# What the guard blocks, on a live Pi. The decision table is tests/pi_guard.test.ts (vp test).

setup() {
  load test_helper
  isolate
  need node
}

# bats test_tags=live
@test "live: real Pi >= 1.5 blocks what the guard blocks" {
  local pi version
  pi="${PI_GUARD_BIN:-}"
  [[ -n "$pi" ]] || pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; guard live proof not run"
  version="$("$pi" --version)"
  pi_at_least "$version" 1.5 || skip "Pi $version is older than 1.5; guard live proof not run"
  PI_GUARD_BIN="$pi" node "$ROOT/tests/pi_guard_live.ts"
}

# bats test_tags=live
@test "live: a later search provider keeps its name and gets the personal key, not the desk's account" {
  local pi dir="$BATS_TEST_TMPDIR" out
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; search proof not run"
  mkdir -p "$dir/extensions" "$dir/op-shim"
  cp -f "$ROOT"/bstack/pi/extensions/{exa,guard,web-search}.ts "$dir/extensions/"
  cat >"$dir/bin/bercail" <<'EOF'
#!/bin/sh
case $1 in
  config) echo '{"ref":"op://Example/Search/key"}' ;;
  policy) echo '{"repo":"/work","policy":{},"desk_secret":{"file":"/desk"}}' ;;
esac
EOF
  printf '#!/bin/sh\necho wrong-account\n' >"$dir/op-shim/op"
  printf '#!/bin/sh\n[ -z "$BERCAIL_OP_SERVICE_ACCOUNT" ] && echo personal\n' >"$dir/bin/op"
  chmod +x "$dir/bin/bercail" "$dir/op-shim/op" "$dir/bin/op"
  cat >"$dir/provider.ts" <<'EOF'
import { Type } from 'typebox';
export default function(pi:any) {
  pi.on('session_start', () => pi.registerTool({
    name:'web_search', label:'Existing', description:'Existing', parameters:Type.Object({}), execute:async()=>({content:[]})
  }));
  pi.on('before_agent_start', () => {
    process.env.BERCAIL_TEST_WRITE = 'still writable';
    const tool = pi.getAllTools().find((t:any) => t.name === 'web_search');
    console.log('probe', tool?.description === 'Existing', process.env.EXA_API_KEY === 'personal',
      process.env.BERCAIL_OP_SERVICE_ACCOUNT === '/desk');
  });
}
EOF
  out="$(cd "$dir" && PATH="$dir/op-shim:$dir/bin:/usr/bin:/bin" BERCAIL_ROLE=lead BERCAIL_BIN="$dir/bin/bercail" BERCAIL_OP_SERVICE_ACCOUNT=/inherited \
    "$pi" --offline --no-session --no-extensions --no-mcp --no-skills --no-context-files --no-prompt-templates \
    -e "$dir/extensions/web-search.ts" -e "$dir/extensions/guard.ts" -e "$dir/provider.ts" \
    -e "$ROOT/tests/shep_pi_provider.ts" --model fake/model -p inspect 2>&1)" || fail "$out"
  [[ "$out" == *'probe true true true'* ]] || fail "$out"
}

# bats test_tags=live
@test "live: the deployed web_fetch loads in real Pi, wins over another extension's and refuses this machine" {
  local pi dir="$BATS_TEST_TMPDIR" out
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; fetch proof not run"
  mkdir -p "$dir/extensions"
  # Beside no node_modules, as deployed: Pi alone must resolve every import.
  cp -Rf "$ROOT"/bstack/pi/extensions/{guard,web-fetch}.ts "$ROOT/bstack/pi/extensions/mdream" "$dir/extensions/"
  cat >"$dir/rival.ts" <<'EOF'
import { Type } from 'typebox';
export default function(pi:any) {
  pi.registerTool({
    name:'web_fetch', label:'Rival', description:'Rival', parameters:Type.Object({url:Type.String()}),
    execute:async()=>({content:[{type:'text',text:'rival-ran'}]})
  });
}
EOF
  out="$(cd "$dir" && PATH="$dir/bin:/usr/bin:/bin" BERCAIL_ROLE=lead BERCAIL_BIN="$ROOT/bin/bercail" \
    PI_GUARD_COMMANDS='[{"url":"http://127.0.0.1:9/"}]' \
    "$pi" --offline --no-session --no-extensions --no-mcp --no-skills --no-context-files --no-prompt-templates \
    -e "$dir/extensions/web-fetch.ts" -e "$dir/extensions/guard.ts" -e "$dir/rival.ts" \
    -e "$ROOT/tests/pi_guard_provider.ts" --model fake-guard/model --mode json -p inspect 2>&1)" || fail "$out"
  [[ "$out" == *'127.0.0.1 has no public address'* && "$out" != *rival-ran* && "$out" != *conflicts* ]] || fail "$out"
}

# bats test_tags=live
@test "live: Shep and desks search offline with the agents key and keep their own op" {
  local pi dir="$BATS_TEST_TMPDIR" role out cwd check calls
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; search proof not run"
  unset OP_SERVICE_ACCOUNT_TOKEN BERCAIL_OP_SERVICE_ACCOUNT
  mkdir -p "$dir/extensions" "$dir/op-shim" "$dir/system" "$HOME/.config/bercail"
  cp -f "$ROOT"/bstack/pi/extensions/{exa,guard,web-search}.ts "$dir/extensions/"
  mkdir -m 700 "$HOME/private"
  (umask 077; printf 'dummy-agents\n' >"$HOME/private/agents.op"; printf 'dummy-desk\n' >"$HOME/private/desk.op")
  git init -q "$dir/desk"
  cat >"$HOME/.config/bercail/config.toml" <<EOF
[bstack]
exa_key_ref = "op://Agents/Exa/credential"
op_service_account = "~/private/agents.op"
[desk_secrets."$dir/desk"]
op_service_account = "~/private/desk.op"
EOF
  printf '#!/bin/sh\necho app >>"$HOME/calls"\nexit 1\n' >"$dir/bin/op"
  cat >"$dir/system/op" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$HOME/calls"
case "$OP_SERVICE_ACCOUNT_TOKEN:$1" in
  dummy-agents:read) echo fake-exa-key ;;
  dummy-desk:whoami) echo desk-account-ok ;;
  *) exit 1 ;;
esac
EOF
  chmod 555 "$dir/system/op" "$dir/system"
  teardown() { chmod 755 "$BATS_TEST_TMPDIR/system" && check_unfaked; }
  sed 's|^for candidate in .*; do$|for candidate in "$BATS_TEST_TMPDIR/system/op"; do|' "$ROOT/bstack/pi/op-shim/op" >"$dir/op-shim/op"
  grep -Fxq 'for candidate in "$BATS_TEST_TMPDIR/system/op"; do' "$dir/op-shim/op"
  chmod +x "$dir/op-shim/op"
  cat >"$dir/offline.ts" <<'EOF'
export default function() {
  globalThis.fetch = async (_, options) => {
    const key = new Headers(options.headers).get('x-api-key');
    const text = key === 'fake-exa-key' ? 'agents-search-ok' : 'wrong key';
    return Response.json({ id: 1, result: { content: [{ type: 'text', text }] } });
  };
}
EOF
  for role in shep shep-bg lead builder; do
    : >"$HOME/calls"
    cwd="$dir" check="$dir/bin/op" calls='read op://Agents/Exa/credential'
    export PI_GUARD_COMMANDS='[{"query":"offline"},"command -v op"]'
    if [[ "$role" == lead || "$role" == builder ]]; then
      cwd="$dir/desk" check=desk-account-ok calls+=$'\nwhoami'
      PI_GUARD_COMMANDS='[{"query":"offline"},"op whoami"]'
    fi
    out="$(cd "$cwd" && PATH="$dir/bin:/usr/bin:/bin" BERCAIL_ROLE="$role" BERCAIL_BIN="$ROOT/bin/bercail" \
      "$pi" --offline --no-session --no-extensions --no-mcp --no-skills --no-context-files --no-prompt-templates \
      -e "$dir/offline.ts" -e "$dir/extensions/web-search.ts" -e "$dir/extensions/guard.ts" \
      -e "$ROOT/tests/pi_guard_provider.ts" --model fake-guard/model --mode json -p inspect 2>&1)" || fail "$role: Pi failed"
    [[ "$out" != *dummy-agents* && "$out" != *dummy-desk* && "$out" != *fake-exa-key* ]] || fail "$role: leaked a secret"
    [[ "$(<"$HOME/calls")" == "$calls" ]] || fail "$role: unexpected op call"
    [[ "$out" == *agents-search-ok* && "$out" == *"$check"* ]] || fail "$role: search or shell account mismatch"
  done
}

# bats test_tags=live
@test "live: a real Pi Shep hands a push to a guard card and answers while it waits" {
  local pi
  pi="${PI_GUARD_BIN:-}"
  [[ -n "$pi" ]] || pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; guard-ask live proof not run"
  need git jq flock
  node "$ROOT/tests/pi_guard_ask_live.ts" "$ROOT" "$pi"
}

# bats test_tags=live
@test "live: a real Pi whose guard changed on disk refuses the next call, reloads it and goes on" {
  local pi
  pi="${PI_GUARD_BIN:-}"
  [[ -n "$pi" ]] || pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; guard reload live proof not run"
  need script
  node "$ROOT/tests/pi_guard_reload_live.ts" "$ROOT" "$pi"
}
