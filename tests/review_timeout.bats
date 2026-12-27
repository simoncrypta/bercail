#!/usr/bin/env bats
# Review's remote reads and transfers are bounded, against a fake gh only.

setup() {
  load test_helper
  isolate
  bats_require_minimum_version 1.5.0
  need timeout
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export GH_LOG="$BATS_TEST_TMPDIR/gh.log" GH_PID="$BATS_TEST_TMPDIR/gh.pid"
  export GH_EXPIRED="$BATS_TEST_TMPDIR/gh.expired"
  export REVIEW_RESULT="$BATS_TEST_TMPDIR/result"
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
# Discovery's trunk lookup answers, so its walk reaches pr list.
[[ "$1 ${2:-}" != "repo view" ]] || { printf '{"defaultBranchRef":{"name":"main"}}\n'; exit 0; }
if [[ "${GH_HANG:-}" == 1 ]]; then
  printf '%s\n' "$$" >"$GH_PID"
  sleep 8 &
  wait "$!" && : >"$GH_EXPIRED"
fi
printf 'stdout\n'
printf 'stderr\n' >&2
exit "${GH_EXIT:-0}"
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

# Allow for slow Node startup without counting it against the hung gh's 8s bound.
# The result file distinguishes the inner deadline from the emergency timeout.
review_call() {
  timeout 30 bash -c '
    source "$1/lib/common.sh"
    source "$1/lib/git-backend.sh"
    shift
    rc=0
    "$@" || rc=$?
    if [[ -e "$GH_EXPIRED" ]]; then
      echo "gh ran for 8s without being stopped" >&2
      exit 125
    fi
    printf "%s\n" "$rc" >"$REVIEW_RESULT"
    exit "$rc"
  ' _ "$ROOT" "$@"
}

@test "a hung review PR read fails at its own deadline and kills gh" {
  need_compiled
  export GH_HANG=1
  run review_call node "$ROOT/tests/review_source_probe.ts" view github.com/acme/repo "$BATS_TEST_TMPDIR" 1 7
  [[ "$status" == 124 ]] || fail "review PR read: $status $output"
  [[ "$(cat "$REVIEW_RESULT")" == 124 ]] || fail "only the emergency timeout ended the read"
  grep -qx 'pr view 7 -R github.com/acme/repo --json .*' "$GH_LOG" || fail "the fake gh was not called"
  if kill -0 "$(cat "$GH_PID")" 2>/dev/null; then fail "gh survived its deadline"; fi
}

@test "a hung stack discovery read or clone ends at its own deadline, before the emergency timeout" {
  need_compiled
  export GH_HANG=1
  local call want entry="$BATS_TEST_TMPDIR/pr.json"
  printf '{"number":7,"baseRefName":"feature","headRefName":"next"}\n' >"$entry"
  for call in discover clone; do
    rm -f "$REVIEW_RESULT"
    want=1
    if [[ "$call" == discover ]]; then
      # The walk gives up on the stack (1) when its pr list times out.
      run review_call node "$ROOT/tests/review_source_probe.ts" discover github.com/acme/repo "$entry" "" "" gh 1 1
      grep -q '^pr list --head feature ' "$GH_LOG" || fail "the walk's pr list was not the hung read"
    else
      run review_call node "$ROOT/tests/review_source_probe.ts" clone-source github.com acme repo gh 1
      grep -qF "repo clone github.com/acme/repo $HOME/Work/repo -- --quiet" "$GH_LOG" || fail "the clone was not the hung call"
    fi
    [[ "$status" == "$want" ]] || fail "$call: $status $output"
    [[ "$(cat "$REVIEW_RESULT")" == "$want" ]] || fail "only the emergency timeout ended $call"
    if kill -0 "$(cat "$GH_PID")" 2>/dev/null; then fail "gh survived $call's deadline"; fi
  done
}

@test "a branch lookup stops a hung gh and reports which branch failed" {
  need_compiled
  git init -q "$BATS_TEST_TMPDIR/repo"
  cd "$BATS_TEST_TMPDIR/repo"
  export GH_HANG=1
  run review_call run_compiled review-pr gather -- '' '' "$BATS_TEST_TMPDIR" '' 1 1 --no-run topic
  [[ "$status" == 1 && "$output" == 'error: gh pr list --head topic failed' ]] || fail "$status $output"
  grep -qx 'pr list --head topic --state open --limit 20 --json number,url' "$GH_LOG" || fail "wrong lookup"
  [[ "$(cat "$REVIEW_RESULT")" == 1 ]] || fail "only the emergency timeout ended the read"
  if kill -0 "$(cat "$GH_PID")" 2>/dev/null; then fail "gh survived its deadline"; fi
}

@test "bounded gh keeps stdout, stderr, and a nonzero command status" {
  export GH_EXIT=17
  run --separate-stderr review_call _git_backend_bounded 1 gh pr view 7
  [[ "$status" == 17 && "$output" == stdout && "$stderr" == stderr ]] \
    || fail "bounded gh changed its result: $status / $output / $stderr"
  [[ "$(cat "$REVIEW_RESULT")" == 17 ]] || fail "the command did not finish normally"
}
