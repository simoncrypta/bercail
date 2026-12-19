#!/usr/bin/env bats
# Real 1Password CLI; the policy, doctor and fake-op cases are in desk_secret.test.ts.

setup() {
  load test_helper
  isolate
  export PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin"
  TOKEN="ops_dummy-$RANDOM$RANDOM"
  mkdir -m 700 "$BATS_TEST_TMPDIR/secrets"
  SECRET="$BATS_TEST_TMPDIR/secrets/repo-agents.op"
  printf '%s\n' "$TOKEN" >"$SECRET"
  chmod 600 "$SECRET"
}

# bats test_tags=live
@test "live: the real op hands op run's child the token, and the shim takes it back out" {
  [[ -x /usr/bin/op ]] || skip "no /usr/bin/op"
  # No network and a scratch HOME: a dummy token, never a real account or app.
  # A pid namespace of its own: op may start an op daemon, which outlives op
  # run, and the kernel stops it once op ends.
  unshare -rnpf true 2>/dev/null || skip "unshare -rnpf is not allowed here"
  local raw shimmed
  raw="$(OP_SERVICE_ACCOUNT_TOKEN="$TOKEN" unshare -rnpf /usr/bin/op run -- printenv OP_SERVICE_ACCOUNT_TOKEN || true)"
  shimmed="$(unshare -rnpf env BERCAIL_OP_SERVICE_ACCOUNT="$SECRET" "$ROOT/bstack/pi/op-shim/op" \
    run -- sh -c 'echo ran; printenv OP_SERVICE_ACCOUNT_TOKEN' || true)"
  [[ "$raw" == "$TOKEN" ]] || fail "real op no longer passes the token on; the shim's strip may be moot"
  [[ "$shimmed" == ran ]] || fail "through the shim, op run's child did not run, or saw a token"
}
