// A real question ledger and worktree, but no device: the probe only records labels.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  need(ctx, "git", "jq", "node");
  // As in test_helper's need_node, replace the stub with a wrapper, not a symlink.
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  const { direct, predicate } = await source(`{
    source "$BATS_TEST_DIRNAME/test_helper.bash"
    set -o pipefail
    status=0 # bats-exec-file resets even an inherited status before the first plan.
    # Plan runs before the case installs its bd.
    for tool in curl mise gh bd; do
      command -v "$tool" >/dev/null 2>&1 || continue
      printf '#!/bin/sh\\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\\nexit 127\\n' "$tool" >"$BATS_TEST_TMPDIR/bin/$tool"
      chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
    done
    export PATH="$BATS_TEST_TMPDIR/bin:$ROOT/bin:$PATH"
    scope="$ROOT/skills/bstack/scripts/device-scope"
    plan="$("$scope" plan dev-box login logout)"
    cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/bin/sh
[ "$*" = 'show app-1 --json' ] || exit 2
printf '%s\\n' '[{"id":"app-1"}]'
SH
    chmod +x "$BATS_TEST_TMPDIR/bin/bd"
    git_init "$HOME/app"
    cd "$HOME/app"

    ask() {
      token="$(jq -nc --arg repo "$PWD" --arg brief "$1" --argjson extra "\${2:-null}" '
        {requestId: "ask", kind: "planning", prompt: "Run the probe?", brief: $brief,
         options: ["Run once", "Stop"], origin: {event: "probe", session: "shep-1", entry: null},
         repo: $repo, issue: "app-1", topic: "probe", desk: null, base: null, action: null} + $extra' \\
        | bercail shep question create | jq -er '"\\(.id)@\\(.revision)"')"
    }
    pick() {
      jq -nc --arg token "$token" --arg choice "$1" \\
        '{requestId: "pick", token: $token, choice: $choice, source: "panel picker"}' \\
        | bercail shep question answer | jq -e .accepted >/dev/null
    }
    probe() {
      local action
      "$scope" check "$token" app-1 dev-box "$@" || return 1
      for action in "$@"; do printf '%s\\n' "$action" >>"$HOME/actions"; done
    }
    # Bats run merges streams and clears e, E and T in the substitution.
    capture() { output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?; }
    refused() {
      capture "$scope" check "$token" "$@"
      [[ "$status" -ne 0 && "$output" == *'ask Shep for a new scope card'* ]] || fail "check $*: $status $output"
    }
  }`);
  async function check(body: string) {
    expect(await predicate(body), body).toBe(true);
  }
  return { direct, check };
}

it("plan groups and sorts repeated action labels", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct('capture "$scope" plan dev-box read_2 login logout login file.write read_2');
  await check(`[[ "$status" -eq 0 && "$output" == 'Device scope: dev-box file.write=1 login=2 logout=1 read_2=2' ]]`);
});

it("counts must fit the card's 240-character preview before a run can be picked", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(`printf -v label 'write.%0210d' 1
    capture "$scope" plan dev-box "$label"`);
  await check('[[ "$status" -eq 0 && "${#output}" -eq 240 ]]');
  await direct('capture "$scope" plan dev-box "${label}x"');
  await check(`[[ "$status" -ne 0 && "$output" == *'split the run'* ]]`);
});

it("plan needs a device and actions, all simple labels", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct('capture "$scope" plan dev-box');
  await check('[[ "$status" -ne 0 ]]');
  await direct(String.raw`for bad in '' '-flag' 'login=2' 'run this' $'a\nb' 'é'; do
      capture "$scope" plan "$bad" login
      [[ "$status" -ne 0 ]]
      capture "$scope" plan dev-box "$bad"
      [[ "$status" -ne 0 ]]
    done`);
});

it("a helper's second login stops the probe for a new card before any action", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(`ask "$plan"
    pick 'Run once'
    capture probe login login logout logout`);
  await check('[[ ! -e "$HOME/actions" ]] || fail "ran: $(<"$HOME/actions")"');
  await check(`[[ "$status" -ne 0 && "$output" == *'ask Shep for a new scope card'* ]]`);
  await check(`[[ "$output" == *'Device scope: dev-box login=2 logout=2' ]]`);
});

it("a write missing from the card stops the probe before login", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(`ask "$plan"
    pick 'Run once'
    capture probe login write.config logout`);
  await check('[[ ! -e "$HOME/actions" && "$status" -ne 0 ]]');
  await check(`[[ "$output" == *'ask Shep for a new scope card'* && "$output" == *'write.config=1'* ]]`);
});

it("a fresh pick for the counted plan lets the probe run from a worktree subdirectory", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(String.raw`ask "$plan"$'\nOne session, no retries.'
    pick 'Run once'
    mkdir sub
    cd sub
    capture probe login logout`);
  await check('[[ "$status" -eq 0 && -z "$output" ]] || fail "$output"');
  await check(String.raw`[[ "$(<"$HOME/actions")" == $'login\nlogout' ]]`);
});

it("the whole first line must match, even if the right line appears later", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`ask "$plan extra=1"$'\n'"$plan"
    pick 'Run once'`);
  await direct("refused app-1 dev-box login logout");
});

it("neither a pending card nor Stop permits a run", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct('ask "$plan"');
  await direct("refused app-1 dev-box login logout");
  await direct("pick Stop");
  await direct("refused app-1 dev-box login logout");
});

it("Run once on a review card is not a device plan", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(`ask "$plan" '{"kind":"review","base":"HEAD","action":"commit"}'
    pick 'Run once'`);
  await direct("refused app-1 dev-box login logout");
});

it("even a person's Run once on a reversible card cannot start a probe", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(`ask "$plan" '{"reversible":true,"recommendation":{"choice":"Run once","why":"Test"}}'
    pick 'Run once'`);
  await direct("refused app-1 dev-box login logout");
});

it("a pick for another job, device or worktree does not transfer", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(`ask "$plan"
    pick 'Run once'`);
  await direct("refused app-2 dev-box login logout");
  await direct("refused app-1 other login logout");
  await direct(`git worktree add -q -b sibling "$HOME/sibling"
    cd "$HOME/sibling"`);
  await direct("refused app-1 dev-box login logout");
});

it("an answered card is not enough when the live job check fails", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`ask "$plan"
    pick 'Run once'
    printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/bd"`);
  await direct("refused app-1 dev-box login logout");
});
