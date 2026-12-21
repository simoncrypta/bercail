// The checkout's pr-state.sh polls a private gh, on Bash's real clock.
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, env, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct, predicate, localOut } = await source(`{
    set -ET # Bats starts with eET; only capture clears them for the child.
    status=0 # bats-exec-file resets an inherited status before the first run.
    source "$BATS_TEST_DIRNAME/test_helper.bash"
    SCRIPT="$ROOT/skills/autopilot/scripts/pr-state.sh"
    export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
    export GH_BIN="$BATS_TEST_TMPDIR/bin/gh"
    export AUTOPILOT_POLL_SECONDS=0
    printf '#!/bin/sh\\nexit 127\\n' >"$BATS_TEST_TMPDIR/bin/mise"
    chmod +x "$BATS_TEST_TMPDIR/bin/mise"

    # The first pr checks can replace the checks or leave an error for the next poll.
    cat >"$GH_BIN" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
if [[ "\\$1" == "pr" && "\\$2" == "view" ]]; then
  [[ -f "$BATS_TEST_TMPDIR/pr.json" ]] || { echo "no pull requests found" >&2; exit 1; }
  cat "$BATS_TEST_TMPDIR/pr.json"
  exit 0
fi
if [[ "\\$1" == "pr" && "\\$2" == "checks" ]]; then
  echo checks >>"$BATS_TEST_TMPDIR/calls"
  if [[ -f "$BATS_TEST_TMPDIR/checks-error" ]]; then
    cat "$BATS_TEST_TMPDIR/checks-error" >&2
    [[ ! -f "$BATS_TEST_TMPDIR/recover" ]] || rm "$BATS_TEST_TMPDIR/checks-error"
    exit 1
  fi
  cat "$BATS_TEST_TMPDIR/checks.json"
  if [[ -f "$BATS_TEST_TMPDIR/checks-after.json" ]]; then
    mv "$BATS_TEST_TMPDIR/checks-after.json" "$BATS_TEST_TMPDIR/checks.json"
  fi
  if [[ -f "$BATS_TEST_TMPDIR/checks-after-error" ]]; then
    mv "$BATS_TEST_TMPDIR/checks-after-error" "$BATS_TEST_TMPDIR/checks-error"
  fi
  exit "\\$(cat "$BATS_TEST_TMPDIR/checks-exit" 2>/dev/null || echo 8)"
fi
if [[ "\\$1" == "api" && "\\$2" == "graphql" ]]; then
  if [[ -f "$BATS_TEST_TMPDIR/threads-error" ]]; then
    cat "$BATS_TEST_TMPDIR/threads-error" >&2
    exit 1
  fi
  cat "$BATS_TEST_TMPDIR/threads.json"
  exit 0
fi
echo "unexpected gh: \\$*" >&2
exit 1
FAKE
    chmod +x "$GH_BIN"

    pr() {
      printf '{"number":7,"url":"https://github.com/o/r/pull/7","state":"%s","isDraft":false,"headRefName":"fix","headRefOid":"abc","baseRefName":"master","mergeable":"%s","mergeStateStatus":"CLEAN","reviewDecision":""}\\n' \\
        "\${1:-OPEN}" "\${2:-MERGEABLE}" >"$BATS_TEST_TMPDIR/pr.json"
    }
    threads() {
      printf '{"data":{"viewer":{"login":"me"},"repository":{"pullRequest":{"reviewThreads":{"nodes":%s}}}}}\\n' \\
        "\${1:-[]}" >"$BATS_TEST_TMPDIR/threads.json"
    }
    check() { printf '{"name":"%s","bucket":"%s","state":"x","workflow":"ci","link":"https://github.com/o/r/actions/runs/%s/job/1"}' "$1" "$2" "\${3:-1}"; }

    state() { "$SCRIPT" --repo "$BATS_TEST_TMPDIR" "$@"; }

    # Bats run --separate-stderr: a fresh file for each read. A substitution
    # drops trailing newlines on stdout; read trims IFS whitespace on stderr.
    capture() {
      local bats_run_separate_stderr_file
      bats_run_separate_stderr_file="$(mktemp "$BATS_TEST_TMPDIR/separate-stderr-XXXXXX")"
      output="$(set +eET; state "$@" 2>>"$bats_run_separate_stderr_file")" && status=0 || status=$?
      read -d '' -r stderr <"$bats_run_separate_stderr_file" || true
    }
  }`);
  async function check(body: string) {
    expect(await predicate(body), body).toBe(true);
  }
  return { direct, check, localOut };
}

it("no PR exits 2", async () => {
  const { direct, check } = await fixture();
  await direct(`rm -f "$BATS_TEST_TMPDIR/pr.json"
    rc=0
    state >/dev/null 2>&1 || rc=$?`);
  await check('[[ "$rc" -eq 2 ]] || fail "no PR should exit 2, got $rc"');
});

it("a failing check comes first and carries its run id", async () => {
  const { direct, check, localOut } = await fixture();
  await direct(String.raw`pr
    threads '[{"id":"T1","isResolved":false,"isOutdated":false,"path":"a.sh","line":3,"comments":{"nodes":[{"author":{"login":"rev","__typename":"User"},"body":"bug","url":"u"}]}}]'
    printf '[%s,%s]\n' "$(check lint fail 42)" "$(check test pass)" >"$BATS_TEST_TMPDIR/checks.json"`);
  await localOut("child");
  await direct('out="$(state)"');
  await check(
    `jq -e '.next == "fix-ci" and .checks.fail == 1 and .checks.pass == 1' <<<"$out" >/dev/null || fail "fix-ci: $out"`,
  );
  await check(
    `jq -e '.failing[0].run == "42" and .failing[0].name == "lint"' <<<"$out" >/dev/null || fail "run id: $out"`,
  );
  await check(`jq -e '.threads | length == 1' <<<"$out" >/dev/null || fail "threads listed: $out"`);
});

it("resolved threads and threads we answered last are skipped", async () => {
  const { direct, check, localOut } = await fixture();
  await direct(String.raw`pr
    printf '[%s]\n' "$(check test pass)" >"$BATS_TEST_TMPDIR/checks.json"
    threads '[
    {"id":"open","isResolved":false,"isOutdated":false,"path":"a.sh","line":1,"comments":{"nodes":[{"author":{"login":"coderabbitai[bot]","__typename":"Bot"},"body":"nit","url":"u1"}]}},
    {"id":"resolved","isResolved":true,"isOutdated":false,"path":"a.sh","line":2,"comments":{"nodes":[{"author":{"login":"rev","__typename":"User"},"body":"x","url":"u2"}]}},
    {"id":"answered","isResolved":false,"isOutdated":false,"path":"a.sh","line":3,"comments":{"nodes":[{"author":{"login":"rev","__typename":"User"},"body":"why?","url":"u3"},{"author":{"login":"me","__typename":"User"},"body":"because","url":"u4"}]}}
  ]'`);
  await localOut("child");
  await direct('out="$(state)"');
  await check(`jq -e '.next == "answer-threads"' <<<"$out" >/dev/null || fail "answer-threads: $out"`);
  await check(
    `jq -e '[.threads[].id] == ["open"] and .threads[0].bot == true' <<<"$out" >/dev/null || fail "only the unanswered thread, flagged bot: $out"`,
  );
});

it("conflicts come before a failing check", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr OPEN CONFLICTING
    threads
    printf '[%s]\n' "$(check test fail)" >"$BATS_TEST_TMPDIR/checks.json"`);
  await check(`jq -e '.next == "conflicts"' <<<"$(state)" >/dev/null || fail "conflicts before CI"`);
});

it("a merged PR is next merged", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr MERGED
    threads
    printf '[%s]\n' "$(check test fail)" >"$BATS_TEST_TMPDIR/checks.json"`);
  await check(`jq -e '.next == "merged"' <<<"$(state)" >/dev/null || fail "merged"`);
});

it("passing checks and no threads are green", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pass)" >"$BATS_TEST_TMPDIR/checks.json"`);
  await check(`jq -e '.next == "green"' <<<"$(state)" >/dev/null || fail "green"`);
});

it("unreadable checks exit 3 without a snapshot and preserve gh diagnostics", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf 'HTTP 502: checks unavailable\n' >"$BATS_TEST_TMPDIR/checks-error"
    capture`);
  await check('[[ "$status" -eq 3 ]] || fail "expected read failure, got $status: $output"');
  await check('[[ -z "$output" ]] || fail "read failure printed a snapshot: $output"');
  await check(`[[ "$stderr" == *'HTTP 502: checks unavailable'* ]] || fail "missing gh diagnostic: $stderr"`);
});

it("unreadable threads exit 3 without a snapshot and preserve gh diagnostics", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[]\n' >"$BATS_TEST_TMPDIR/checks.json"
    printf 'GraphQL: rate limit exceeded\n' >"$BATS_TEST_TMPDIR/threads-error"
    capture`);
  await check('[[ "$status" -eq 3 && -z "$output" ]] || fail "expected no snapshot and exit 3, got $status: $output"');
  await check(`[[ "$stderr" == *'GraphQL: rate limit exceeded'* ]] || fail "missing gh diagnostic: $stderr"`);
});

it("malformed checks and incomplete GraphQL responses are unreadable", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf 'not JSON\n' >"$BATS_TEST_TMPDIR/checks.json"
    capture`);
  await check(
    '[[ "$status" -eq 3 && -z "$output" && -n "$stderr" ]] || fail "malformed checks: $status $output $stderr"',
  );
  await direct(String.raw`printf '[]\n' >"$BATS_TEST_TMPDIR/checks.json"
    printf '{"data":{}}\n' >"$BATS_TEST_TMPDIR/threads.json"
    capture`);
  await check(
    '[[ "$status" -eq 3 && -z "$output" && -n "$stderr" ]] || fail "incomplete threads: $status $output $stderr"',
  );
});

it("GraphQL errors with partial data are unreadable", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[]\n' >"$BATS_TEST_TMPDIR/checks.json"
    jq '. + {errors:[{message:"thread access denied"}]}' "$BATS_TEST_TMPDIR/threads.json" >"$BATS_TEST_TMPDIR/partial.json"
    mv "$BATS_TEST_TMPDIR/partial.json" "$BATS_TEST_TMPDIR/threads.json"
    capture`);
  await check(
    '[[ "$status" -eq 3 && -z "$output" && -n "$stderr" ]] || fail "partial GraphQL: $status $output $stderr"',
  );
});

it("a PR with no checks is green", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf "no checks reported on the 'fix' branch\n" >"$BATS_TEST_TMPDIR/checks-error"
    capture`);
  await check('[[ "$status" -eq 0 ]] || fail "no checks is readable: $status $stderr"');
  await direct(`jq -e '.next == "green" and .checks == {pass:0,fail:0,pending:0,skipping:0}' <<<"$output" >/dev/null`);
});

it("valid failing check JSON is readable when gh exits 1", async () => {
  const { direct } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test fail)" >"$BATS_TEST_TMPDIR/checks.json"
    printf '1\n' >"$BATS_TEST_TMPDIR/checks-exit"`);
  await direct(`jq -e '.next == "fix-ci" and .checks.fail == 1' <<<"$(state)" >/dev/null`);
});

// --wait 1 can expire at the next clock tick. Give a second pass at least one full second.
it("--wait retries an initial read failure and recovers", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pass)" >"$BATS_TEST_TMPDIR/checks.json"
    printf 'HTTP 502\n' >"$BATS_TEST_TMPDIR/checks-error"
    touch "$BATS_TEST_TMPDIR/recover"
    capture --wait 2`);
  await check('[[ "$status" -eq 0 ]] || fail "recovery: $status $output $stderr"');
  await direct(`jq -e '.next == "green"' <<<"$output" >/dev/null`);
  await check('[[ "$(wc -l <"$BATS_TEST_TMPDIR/calls")" -ge 2 ]] || fail "failed read was not retried"');
});

it("--wait exits 3 without stdout when reads keep failing", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf 'HTTP 502\n' >"$BATS_TEST_TMPDIR/checks-error"
    capture --wait 2`);
  await check('[[ "$status" -eq 3 && -z "$output" ]] || fail "unreadable timeout: $status $output"');
  await check(`[[ "$stderr" == *'HTTP 502'* ]] || fail "missing diagnostic: $stderr"`);
  await check('[[ "$(wc -l <"$BATS_TEST_TMPDIR/calls")" -ge 2 ]] || fail "failed read was not retried"');
});

it("--wait does not print a stale pending snapshot after the latest read fails", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pending)" >"$BATS_TEST_TMPDIR/checks.json"
    printf 'HTTP 502\n' >"$BATS_TEST_TMPDIR/checks-after-error"
    capture --wait 2`);
  await check('[[ "$status" -eq 3 && -z "$output" ]] || fail "stale timeout: $status $output"');
  await check(`[[ "$stderr" == *'HTTP 502'* ]] || fail "missing diagnostic: $stderr"`);
});

it("--wait returns when a pending check finishes", async () => {
  const { direct, check, localOut } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pending)" >"$BATS_TEST_TMPDIR/checks.json"
    printf '[%s]\n' "$(check test pass)" >"$BATS_TEST_TMPDIR/checks-after.json"`);
  await localOut("child");
  await direct('out="$(state --wait 30)"');
  await check(`jq -e '.next == "green"' <<<"$out" >/dev/null || fail "wait should return the new state: $out"`);
});

it("--wait caps the poll sleep at its remaining deadline", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pending)" >"$BATS_TEST_TMPDIR/checks.json"
    export AUTOPILOT_POLL_SECONDS=30
    cat >"$BATS_TEST_TMPDIR/bin/sleep" <<FAKE
#!/usr/bin/env bash
printf '%s\\n' "\$@" >>"$BATS_TEST_TMPDIR/sleeps"
FAKE
    chmod +x "$BATS_TEST_TMPDIR/bin/sleep"
    capture --wait 2`);
  await check('[[ "$status" -eq 124 ]] || fail "pending timeout: $status $output $stderr"');
  await check('[[ -s "$BATS_TEST_TMPDIR/sleeps" ]] || fail "poll did not sleep"');
  await check(`awk '$1 > 2 || $1 <= 0 {exit 1}' "$BATS_TEST_TMPDIR/sleeps" || fail "sleep exceeded deadline"`);
});

it("--wait times out with exit 124", async () => {
  const { direct, check, localOut } = await fixture();
  await direct(String.raw`pr
    threads
    printf '[%s]\n' "$(check test pending)" >"$BATS_TEST_TMPDIR/checks.json"
    rc=0`);
  await localOut("child");
  await direct('out="$(state --wait 1)" || rc=$?');
  await check('[[ "$rc" -eq 124 ]] || fail "wait timeout should exit 124, got $rc"');
  await check(`jq -e '.next == "wait-ci"' <<<"$out" >/dev/null || fail "timeout prints the snapshot: $out"`);
});
