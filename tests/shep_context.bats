#!/usr/bin/env bats
# The installed Pi with a scripted offline model.

setup() {
  load test_helper
  isolate
  need_compiled
  OLD_PATH="$PATH"
  export PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin"
}

# bats test_tags=live
@test "live: Pi loads Shep's workspace settings only when the folder is trusted, context files or not" {
  local pi ws="$HOME/.local/state/bercail/shep/workspace" flags out
  pi="$(PATH="$OLD_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  mkdir -p "$ws/.pi"
  printf '{"compaction":{"keepRecentTokens":4242}}\n' >"$ws/.pi/settings.json"
  cat >"$BATS_TEST_TMPDIR/probe.ts" <<'EOF'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { appendFileSync } from "node:fs"
export default function (pi: ExtensionAPI) {
  pi.on("session_start", () => {
    appendFileSync(process.env.PROBE_OUT!, `${process.env.PROBE_FLAGS} ${(pi.getSettings() as any).compaction?.keepRecentTokens ?? "none"}\n`)
  })
}
EOF
  for flags in "--no-context-files" "--no-context-files --approve" "--approve" ""; do
    # shellcheck disable=SC2086
    (cd "$ws" && PI_OFFLINE=1 PROBE_OUT="$BATS_TEST_TMPDIR/probe.out" PROBE_FLAGS="[$flags]" \
      "$pi" --model fake/model -e "$ROOT/tests/shep_pi_provider.ts" -e "$BATS_TEST_TMPDIR/probe.ts" $flags --no-session -p hi \
      </dev/null >/dev/null 2>&1) || fail "pi $flags failed"
  done
  out="$(cat "$BATS_TEST_TMPDIR/probe.out")"
  [[ "$out" == "[--no-context-files] none
[--no-context-files --approve] 4242
[--approve] 4242
[] none" ]] || fail "project settings: $out"
}

# bats test_tags=live
@test "live: Shep compacts with the board, a new rule and its decisions, at compact_at, and rolls over" {
  local pi
  pi="$(PATH="$OLD_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  command -v script >/dev/null 2>&1 || fail "script (util-linux) is required for the live proof"
  "$(PATH="$OLD_PATH" command -v node)" "$ROOT/tests/shep_context_live.ts" "$ROOT" "$pi"
}
