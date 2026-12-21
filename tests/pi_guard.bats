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
  cp -f "$ROOT"/bstack/pi/extensions/{guard,web-search}.ts "$dir/extensions/"
  cat >"$dir/bin/bercail" <<'EOF'
#!/bin/sh
case $1 in
  config) echo 'op://Example/Search/key' ;;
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
