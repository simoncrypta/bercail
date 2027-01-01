import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

// A body that may skip itself, through test_helper's need or unavailable, needs [ctx].
type Options = { node?: boolean; needs?: [ctx: TestContext, ...tools: string[]] };

async function handoff(body: string, { node = false, needs }: Options = {}) {
  const { dir, bin, env, need, source } = shellChild();
  if (needs) need(...needs);
  // The Pi profile runs provider-error.ts with the runner's Node, not a mise shim.
  if (node) writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
    set -ET -o pipefail
    status=0
    source "$BATS_TEST_DIRNAME/test_helper.bash"
    source "$BATS_TEST_DIRNAME/handoff_spawn.bash"
    # Bats' skip: the case ends, and reports skipped with this reason.
    skip() {
      printf '%s' "$1" >"$BATS_TEST_TMPDIR/skipped"
      exit 0
    }
    # --info detects bd on PATH. Shadow installed tools without making absent ones appear.
    (
      for tool in gt gh origin entire sqlite3 bd pi mise curl; do
        command -v "$tool" >/dev/null 2>&1 || continue
        printf '#!/bin/sh\nexit 127\n' >"$BATS_TEST_TMPDIR/bin/$tool"
        chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
      done
    )
    export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
    source "$ROOT/skills/handoff/scripts/handoff-spawn"
    unset "${"${!FAKE_BD_@}"}"
    BD_COMMENTS="$BATS_TEST_TMPDIR/bd-comments"
    ISSUE="bercail-0s1"

# A Pi whose --list-models knows claude-bridge/fable and logs its argv.
_pi_lists_models() {
  local stub="$BATS_TEST_TMPDIR/bin/pi-lists"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
printf '%s\0' "$@" | jq -Rsc 'split("\u0000") | .[:-1]' >>"$PI_LIST_LOG"
[[ " $* " == *" --list-models "* ]] || exit 3
printf 'provider       model         context  max-out  thinking  images\n'
printf 'claude-bridge  fable         1M       128K     yes       yes\n'
printf 'claude-bridge  lead-model    1M       128K     yes       yes\n'
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub" PI_LIST_LOG="$BATS_TEST_TMPDIR/pi-list.log"
  : >"$PI_LIST_LOG"
}

_pi_profile() {
  local profile="$BATS_TEST_TMPDIR/pi-profile" guard="$BATS_TEST_TMPDIR/pi-profile/extensions/guard.ts"
  mkdir -p "$profile/extensions" "$profile/agents"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$profile/extensions/"
  printf '// guard\n' >"$guard"
  jq -n --arg guard "$guard" --arg model "claude-bridge/lead-model:high" \
    --arg prompts "$profile/prompts" --arg instructions "$profile/instructions.md" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard,"--prompt-template",$prompts,"--append-system-prompt",$instructions]' \
    >"$profile/lead.json"
  printf '%s' "$profile"
}
  }`);
  // setsid children escape the case's process group. Read the pid file even if
  // the case shell died, before shellChild removes the folder.
  onTestFinished(() => {
    execFileSync("bash", ["-ec", 'source "$BATS_TEST_DIRNAME/handoff_spawn.bash"; teardown'], {
      cwd: dir,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    });
  });
  // A bare function call keeps errexit and Bash's local variables, including inherited export flags.
  try {
    await direct(`handoff_case() {${body}\n}\nhandoff_case`);
  } catch (error) {
    const skipped = join(dir, "skipped");
    if (needs && existsSync(skipped)) needs[0].skip(readFileSync(skipped, "utf8"));
    throw error;
  }
}

it("dirty copy is working tree only (no git add)", async () => {
  await handoff(String.raw`
  local main="$BATS_TEST_TMPDIR/main" sibling="$BATS_TEST_TMPDIR/sibling"
  git_init "$main"
  git -C "$main" worktree add --detach -q "$sibling"

  printf 'base\nstaged\n' >"$main/file.txt"
  git -C "$main" add file.txt
  printf 'base\nstaged\nunstaged\n' >"$main/file.txt"
  printf 'loose\n' >"$main/untracked.txt"

  handoff_copy_dirty "$main" "$sibling"

  grep -qx 'loose' "$sibling/untracked.txt" || fail "untracked file should be copied"
  git -C "$sibling" diff --cached --quiet \
    || fail "sibling index must stay at HEAD (no git add)"
  git -C "$sibling" diff --quiet HEAD \
    && fail "sibling working tree should include tracked dirty files"
  grep -q unstaged "$sibling/file.txt" || fail "unstaged edit missing in sibling"
  if git -C "$sibling" ls-files --error-unmatch untracked.txt >/dev/null 2>&1; then
    fail "untracked copy must not be git-added"
  fi`);
});

it("handoff accepts a child beads id but not a flag, path or shell words", async () => {
  await handoff(String.raw`
  handoff_issue_id_ok bercail-0s1 || fail "plain beads id"
  handoff_issue_id_ok bercail-0s1.2 || fail "child beads id"
  handoff_issue_id_ok --help && fail "flag is not an id"
  handoff_issue_id_ok ../x && fail "path is not an id"
  if handoff_issue_id_ok 'bercail-0s1 rm'; then fail "space is not an id"; fi`);
});

it("a new branch in a linked worktree is gt tracked on trunk", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/gt-linked" sibling="$BATS_TEST_TMPDIR/gt-linked.feat" bin="$BATS_TEST_TMPDIR/gt-bin"
  git_init "$repo"
  git -C "$repo" worktree add -q -b feat "$sibling"
  printf '{"trunk":"master"}\n' >"$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.graphite_repo_config"
  mkdir -p "$bin"
  # A fake gt: a new branch has no parent yet.
  cat >"$bin/gt" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/gt.log"
case "\$*" in *" parent "*) exit 1 ;; esac
EOF
  chmod +x "$bin/gt"
  : >"$BATS_TEST_TMPDIR/gt.log"
  PATH="$bin:$PATH" handoff_track_graphite "$sibling"
  grep -qxF -- "--cwd $sibling track --parent master --no-interactive" "$BATS_TEST_TMPDIR/gt.log" \
    || fail "new branch should be tracked on trunk; log=$(cat "$BATS_TEST_TMPDIR/gt.log")"`);
});

it("--info reports dirty, git, and herdr without agent inspection", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/info-repo" out
  git_init "$repo"
  printf 'dirty\n' >>"$repo/file.txt"
  printf 'loose\n' >"$repo/untracked.txt"
  # git -C prints the path relative to $repo, not to the cwd.
  printed="$(git -C "$repo" rev-parse --git-path .graphite_repo_config)"
  [[ "$printed" == /* ]] || printed="$repo/$printed"
  mkdir -p "$(dirname "$printed")"
  printf '{}\n' >"$printed"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/no-herdr"
  chmod +x "$BATS_TEST_TMPDIR/no-herdr"
  unset HC_TERMINAL_ID HANDOFF_SPACE
  out="$(cd "$repo" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  printf '%s' "$out" | jq -e '.git == "gh"' >/dev/null || fail "info with only an auto-created config: $out"
  git -C "$repo" update-ref refs/branch-metadata/feat HEAD
  out="$(cd "$repo" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  printf '%s' "$out" | jq -e '.dirty == true' >/dev/null || fail "info dirty: $out"
  printf '%s' "$out" | jq -e '.git == "gt"' >/dev/null || fail "info git: $out"
  printf '%s' "$out" | jq -e '.default_copy == "dirty"' >/dev/null || fail "info default_copy: $out"
  printf '%s' "$out" | jq -e '.herdr == false' >/dev/null || fail "info herdr: $out"
  printf '%s' "$out" | jq -e '.herdr_env == false' >/dev/null || fail "info herdr_env: $out"
  printf '%s' "$out" | jq -e '[has("graphite", "socket", "workspace")] | any | not' >/dev/null \
    || fail "--info still prints a second name for git, herdr or space: $out"
  printf '%s' "$out" | jq -e '.main_checkout == true' >/dev/null || fail "info main_checkout: $out"
  printf '%s' "$out" | jq -e '.entire == false' >/dev/null || fail "info entire, none: $out"
  mkdir -p "$repo/.entire" "$repo/sub"
  printf '{"enabled": true}\n' >"$repo/.entire/settings.json"
  git -C "$repo" remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets
  git -C "$repo" update-ref -d refs/branch-metadata/feat
  out="$(cd "$repo/sub" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  printf '%s' "$out" | jq -e '.entire == true and .git == "entire"' >/dev/null || fail "info entire, from a subfolder: $out"`);
});

it("--info treats a live Herdr app as herdr outside an hc terminal", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/info-app" out
  git_init "$repo"
  cat >"$BATS_TEST_TMPDIR/fake-herdr-app" <<'EOF'
#!/bin/sh
echo '{"space":"sp26"}'
EOF
  chmod +x "$BATS_TEST_TMPDIR/fake-herdr-app"
  unset HC_TERMINAL_ID HANDOFF_SPACE
  out="$(cd "$repo" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/fake-herdr-app" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  printf '%s' "$out" | jq -e '.herdr == true' >/dev/null || fail "herdr: $out"
  printf '%s' "$out" | jq -e '.herdr_env == false' >/dev/null || fail "herdr_env: $out"
  printf '%s' "$out" | jq -e '.space == "sp26"' >/dev/null || fail "space: $out"`);
});

it("result JSON is emitted when agent start is unconfirmed", async () => {
  await handoff(String.raw`
  local got
  got="$(handoff_result_json "Lbl" "/tmp/wt" "br" "bercail-0s1" 0 0 gt)"
  printf '%s' "$got" | jq -e '.issue == "bercail-0s1"' >/dev/null || fail "issue: $got"
  printf '%s' "$got" | jq -e '.ok == true' >/dev/null || fail "ok: $got"
  printf '%s' "$got" | jq -e '.agent_started == false' >/dev/null || fail "started: $got"
  printf '%s' "$got" | jq -e '.git == "gt" and (has("graphite")|not)' >/dev/null || fail "git: $got"
  printf '%s' "$got" | jq -e '.path == "/tmp/wt"' >/dev/null || fail "path: $got"
  printf '%s' "$got" | jq -e '(has("stage")|not) and (has("harness")|not) and (has("issue_title")|not)' >/dev/null || fail "no stage: $got"
  got="$(handoff_result_json "Lbl" "/tmp/wt" "br" "bercail-0s1" 1 0 gh bstack pi "" "" "Show the title")"
  printf '%s' "$got" | jq -e '.issue_title == "Show the title" and .stage == "bstack" and .harness == "pi" and (has("space")|not)' >/dev/null \
    || fail "issue_title: $got"
  got="$(handoff_result_json "Lbl" "/tmp/wt" "br" "bercail-0s1" 1 0 gh bstack pi)"
  printf '%s' "$got" | jq -e '.stage == "bstack" and .harness == "pi"' >/dev/null || fail "stage/harness: $got"
  got="$(handoff_result_json L /p b i 1 0 gt bstack pi sp9 t28)"
  printf '%s' "$got" | jq -e '.space == "sp9" and .desk == "t28" and .ok and .stage == "bstack" and .harness == "pi"' >/dev/null \
    || fail "spawn JSON names the space and desk: $got"`);
});

it("the space kept shown comes from --space or the shown space", async () => {
  await handoff(String.raw`
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/no-herdr"
  chmod +x "$BATS_TEST_TMPDIR/no-herdr"
  cat >"$BATS_TEST_TMPDIR/fake-herdr-app" <<'EOF'
#!/bin/sh
echo '{"space":"sp26"}'
EOF
  chmod +x "$BATS_TEST_TMPDIR/fake-herdr-app"
  unset HANDOFF_SPACE
  HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" handoff_shown_space && fail "parent workspace must be empty"
  HANDOFF_SPACE=sp26
  [[ "$(HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" handoff_shown_space)" == sp26 ]] || fail "--space should win"
  unset HANDOFF_SPACE
  [[ "$(HERDR_APP_BIN="$BATS_TEST_TMPDIR/fake-herdr-app" handoff_shown_space)" == sp26 ]] || fail "shown space fallback"`);
});

it("--issue is required and validated; --info reports missing beads", async () => {
  await handoff(String.raw`
  local rc=0 err out
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --branch foo --stage bstack 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "missing --issue should exit 1, got $rc ($err)"
  grep -q -- '--issue' <<<"$err" || fail "missing --issue message: $err"
  rc=0
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue '../etc' --dry-run 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "bad issue id should exit 1, got $rc ($err)"
  grep -q 'not a beads issue id' <<<"$err" || fail "bad id message: $err"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/no-herdr"
  chmod +x "$BATS_TEST_TMPDIR/no-herdr"
  # --info inspects the current checkout, including its remote and dirty files.
  if command -v git >/dev/null 2>&1; then git_init "$BATS_TEST_TMPDIR/repo"; else mkdir "$BATS_TEST_TMPDIR/repo"; fi
  out="$(cd "$BATS_TEST_TMPDIR/repo" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-bd" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  printf '%s' "$out" | jq -e '.beads == false' >/dev/null \
    || fail "--info should report missing beads: $out"`);
});

it("argv after -- is rejected so Auto-review does not bind a payload", async () => {
  await handoff(String.raw`
  local rc=0 err
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --branch foo --stage bstack --issue bercail-0s1 --clean -- 'QA cedar-pg' 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "-- prompt should exit 1, got $rc ($err)"
  grep -q 'there is no prompt argument' <<<"$err" \
    || fail "double-dash message: $err"`);
});

it("with --base, gt tracks the new branch on that base", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/gt-base" sibling="$BATS_TEST_TMPDIR/gt-base.feat" bin="$BATS_TEST_TMPDIR/gt-base-bin"
  git_init "$repo"
  git -C "$repo" branch parent-branch
  git -C "$repo" worktree add -q -b feat "$sibling" parent-branch
  printf '{"trunk":"master"}\n' >"$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.graphite_repo_config"
  mkdir -p "$bin"
  cat >"$bin/gt" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/gt-base.log"
case "\$*" in *" parent "*) exit 1 ;; esac
EOF
  chmod +x "$bin/gt"
  : >"$BATS_TEST_TMPDIR/gt-base.log"
  PATH="$bin:$PATH" handoff_track_graphite "$sibling" parent-branch
  grep -qxF -- "--cwd $sibling track --parent parent-branch --no-interactive" "$BATS_TEST_TMPDIR/gt-base.log" \
    || fail "--base branch should be the gt parent; log=$(cat "$BATS_TEST_TMPDIR/gt-base.log")"`);
});

it("--base needs --branch and is in --help", async () => {
  await handoff(String.raw`
  local rc=0 err
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue bercail-0s1 --base foo --dry-run 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "--base without --branch should exit 1, got $rc ($err)"
  grep -q -- '--base needs --branch' <<<"$err" || fail "--base message: $err"
  output="$(set +eET; "$ROOT/skills/handoff/scripts/handoff-spawn" --help 2>&1)" && status=0 || status=$?
  [[ "$status" -eq 2 ]] || fail "usage should exit 2, got $status"
  grep -q -- '--base BRANCH' <<<"$output" || fail "--help should document --base"`);
});

it("the handoff text follows the repo git policy", async () => {
  await handoff(String.raw`
  local bin="$BATS_TEST_TMPDIR/policy-bin" line
  mkdir -p "$bin"
  cat >"$bin/bercail" <<'EOF'
#!/bin/sh
[ "$1 $2 $3 $4" = "policy show --json /repo" ] && printf '{"brief":"commit allow, push main"}\n'
EOF
  chmod +x "$bin/bercail"
  line="$(handoff_policy_line "$(BERCAIL_BIN="$bin/bercail" handoff_policy_json /repo)")"
  [[ "$line" == "Commit, push, or release only when asked, and then the way this repo's git policy says (bercail policy show: commit allow, push main)." ]] \
    || fail "policy line: $line"
  line="$(handoff_policy_line "$(BERCAIL_BIN="$BATS_TEST_TMPDIR/no-bercail" handoff_policy_json /repo)")"
  [[ "$line" == *"(bercail policy show)." ]] || fail "policy line without bercail: $line"
  [[ "$(BERCAIL_BIN="$BATS_TEST_TMPDIR/no-bercail" handoff_headless_comment_text bstack pi /w /w/r.json s1 0)" == *"git policy says"* ]] \
    || fail "the headless comment does not name the policy"`);
});

it("--info reports bstack and autopilot stages", async () => {
  await handoff(String.raw`
  local out
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/no-herdr"
  chmod +x "$BATS_TEST_TMPDIR/no-herdr"
  out="$(cd "$BATS_TEST_TMPDIR" && HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr" \
    HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-bd" "$ROOT/skills/handoff/scripts/handoff-spawn" --info)"
  jq -e '.stages == ["bstack","autopilot"]' <<<"$out" >/dev/null || fail "stages: $out"`);
});

it("an unknown stage fails before starting a handoff", async () => {
  await handoff(String.raw`
  local rc=0 err
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --stage unknown --issue "$ISSUE" --dry-run 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$err" == *'unknown stage: unknown'* ]] || fail "invalid stage: $rc $err"`);
});

it("handoff_result_ok takes an optional, well-formed verification array", async () => {
  await handoff(String.raw`
  local f="$BATS_TEST_TMPDIR/verification.json"
  local base='{"status":"ready","summary":"done","session_id":"s1"}' good bad
  ok_with() { jq -c --argjson v "$1" '. + {verification: $v}' <<<"$base" >"$f"; handoff_result_ok "$f"; }
  printf '%s\n' "$base" >"$f"
  handoff_result_ok "$f" || fail "a result without verification still passes"
  for good in '[]' \
    '[{"kind":"test","command":"bash t.sh","exit_code":0,"evidence":"t.log"}]' \
    '[{"kind":"verify-skill","command":"run.sh","exit_code":1,"evidence":".bercail/verify/x"}]'; do
    ok_with "$good" || fail "should pass: $good"
  done
  for bad in '"passed"' 'false' '[1]' \
    '[{"kind":"vibes","command":"x","exit_code":0,"evidence":"e"}]' \
    '[{"kind":"test","command":"x","exit_code":"0","evidence":"e"}]' \
    '[{"kind":"test","exit_code":0,"evidence":"e"}]' \
    '[{"kind":"test","command":"x","exit_code":0}]'; do
    if ok_with "$bad"; then fail "should fail: $bad"; fi
  done
  jq -nc '{status:"ready", summary:"done"}' >"$f"
  if handoff_result_ok "$f"; then fail "session_id stays required"; fi`);
});

it("the runner keeps a good verification list and drops only a malformed one", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/verify-keep" got
  _run_with_agent_result "$wt" '{"status":"ready","summary":"proved","verification":[{"kind":"test","command":"bash t.sh","exit_code":0,"evidence":"t.log"}]}' \
    || fail "run with verification"
  got="$wt/.bercail/handoff-result.json"
  jq -e '.status == "ready" and .summary == "proved" and (.session_id | length > 0)
    and .verification == [{kind:"test",command:"bash t.sh",exit_code:0,evidence:"t.log"}]' "$got" >/dev/null \
    || fail "verification must survive the run: $(cat "$got")"

  wt="$BATS_TEST_TMPDIR/verify-drop"
  _run_with_agent_result "$wt" '{"status":"ready","summary":"proved","verification":"all good"}' \
    || fail "a malformed verification list must not fail the run"
  got="$wt/.bercail/handoff-result.json"
  jq -e '.status == "ready" and (.summary | startswith("proved")) and (.summary | contains("malformed verification"))
    and (has("verification") | not)' "$got" >/dev/null \
    || fail "a malformed list is dropped and the result stands: $(cat "$got")"`,
    { node: true },
  );
});

it("each headless prompt points at the issue; Pi has no --add-dir", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/prompt-id" stage out
  _start_fixture "$wt"
  for stage in bstack autopilot; do
    out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage "$stage" --issue "$ISSUE" --worktree "$wt" --dry-run)"
    printf '%s' "$out" | jq -e --arg id "$ISSUE" '(.command[-1] | startswith("Your job is beads issue \($id).")) and .command[-2] == "--" and .bd_present == true' >/dev/null \
      || fail "$stage prompt must point at the issue: $out"
    printf '%s' "$out" | jq -e 'any(.command[]; . == "--add-dir")|not' >/dev/null \
      || fail "$stage argv must not pass --add-dir: $out"
  done
  export FAKE_BD_BEADS_DIR="$BATS_TEST_TMPDIR/main-checkout/.beads"
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e 'any(.command[]; . == "--add-dir")|not' >/dev/null \
    || fail "an outside .beads still gets no --add-dir: $out"
  unset FAKE_BD_BEADS_DIR`,
    { node: true },
  );
});

it("missing pi writes a blocked result and does not fall through", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/missing-pi" rc=0 err
  _start_fixture "$wt"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/no-such-pi"
  err="$(cd "$wt" && \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>"$BATS_TEST_TMPDIR/missing.err")" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing pi should exit nonzero, got 0 ($err)"
  grep -q 'not on PATH' "$BATS_TEST_TMPDIR/missing.err" || fail "stderr should say not on PATH: $(cat "$BATS_TEST_TMPDIR/missing.err")"
  jq -e '.status=="blocked" and (.summary|test("pi")) and (.session_id | test("^[0-9a-fA-F-]{36}$"))' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "blocked result: $(cat "$wt/.bercail/handoff-result.json")"
  printf '%s' "$err" | jq -e '.status=="blocked" and (has("command")|not)' >/dev/null \
    || fail "stdout should be the blocked result, not a start command: $err"`,
    { node: true },
  );
});

it("dry-run prints argv for bstack and autopilot; missing pi blocks", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/all-dry" out stage rc=0 err
  _start_fixture "$wt"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/gone-pi"
  export HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/gone-bd"
  for stage in bstack autopilot; do
    out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" \
      --stage "$stage" --issue "$ISSUE" --worktree "$wt" --dry-run)"
    printf '%s' "$out" | jq -e --arg want "$HANDOFF_PI_BIN" --arg stage "$stage" \
      '.dry_run == true and .present == false and .bd_present == false
       and .stage == $stage and .mode == "headless" and .binary == "pi"
       and .model == "claude-bridge/lead-model:high"
       and any(.command[]; . == $want) and (.command | length) > 2' >/dev/null \
      || fail "$stage dry-run should print its argv even when pi is missing: $out"
  done
  [[ ! -f "$wt/.bercail/handoff-result.json" ]] || fail "dry-run must not write a result"
  _bd_stub
  _pi_ready
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/gone-pi"
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" \
    --stage bstack --issue "$ISSUE" --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing pi should exit nonzero"
  jq -e '.status=="blocked" and (.summary|test("pi is not on PATH"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing pi should block: $(cat "$wt/.bercail/handoff-result.json")"`,
    { node: true },
  );
});

it("missing bd or an unknown issue writes a blocked result and starts nothing", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/bd-block" rc=0 out stub="$BATS_TEST_TMPDIR/bin/pi-ran"
  _start_fixture "$wt"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\necho ran >"%s/pi-ran"\n' "$BATS_TEST_TMPDIR" >"$stub"
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  export HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-such-bd"
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing bd should exit nonzero"
  jq -e '.status=="blocked" and (.summary|test("bd \\(beads\\) is not on PATH"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing bd should block: $(cat "$wt/.bercail/handoff-result.json")"
  _bd_stub
  rc=0
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue bercail-nope --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "unknown issue should exit nonzero"
  jq -e '.status=="blocked" and (.summary|test("bercail-nope not found"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "unknown issue should block: $(cat "$wt/.bercail/handoff-result.json")"
  [[ ! -f "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "pi must not start without a real issue"
  [[ ! -s "$BD_COMMENTS" ]] || fail "blocked handoff must not comment: $(cat "$BD_COMMENTS")"`,
    { node: true },
  );
});

it("handoff drops inherited BD_* for direct bd calls, keeping the desk actor", async () => {
  await handoff(String.raw`
  local wt="$BATS_TEST_TMPDIR/bd-env"
  mkdir -p "$wt"
  export HANDOFF_BD_BIN="$wt/bd" BEADS_ACTOR=desk NOT_BD_TEST=kept
  export BD_ALLOW_MIGRATE=1 BD_ALLOW_REMOTE_MIGRATE=1 BD_OTHER=sentinel
  cat >"$HANDOFF_BD_BIN" <<'STUB'
#!/usr/bin/env bash
printf '%s %s %s\n' "$1" "$BEADS_ACTOR" "$NOT_BD_TEST" >>"$0.calls"
compgen -A variable BD_ >>"$0.calls"
echo '{"beads_dir":".beads"}'
STUB
  chmod +x "$HANDOFF_BD_BIN"
  handoff_issue_exists "$wt" "$ISSUE"
  [[ "$(handoff_beads_dir "$wt")" == .beads ]] || fail "missing context"
  handoff_issue_comment "$wt" "$ISSUE" "hello"
  [[ "$(cat "$HANDOFF_BD_BIN.calls")" == $'show desk kept\ncontext desk kept\ncomment desk kept' ]] || fail "$(cat "$HANDOFF_BD_BIN.calls")"
  [[ "$BD_ALLOW_MIGRATE $BD_ALLOW_REMOTE_MIGRATE $BD_OTHER" == "1 1 sentinel" ]] || fail "changed the caller's environment"`);
});

it("headless Pi drops inherited BD_* for its first bd show, keeping the desk actor", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/pi-bd-env"
  cd "$BATS_TEST_TMPDIR"
  _start_fixture "$wt"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/bin/pi" BEADS_ACTOR=desk
  export BD_ALLOW_MIGRATE=1 BD_ALLOW_REMOTE_MIGRATE=1 BD_OTHER=sentinel
  cat >"$HANDOFF_PI_BIN" <<'STUB'
#!/usr/bin/env bash
bd show "$BERCAIL_ISSUE" >pi-read || exit 1
echo '{"status":"ready","summary":"read the issue"}' >"$BERCAIL_RESULT_PATH"
echo '{"type":"agent_settled"}'
STUB
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$* $BEADS_ACTOR $HANDOFF_BD_BIN" "${"${!BD_@}"}"
STUB
  chmod +x "$HANDOFF_PI_BIN" "$BATS_TEST_TMPDIR/bin/bd"
  handoff_run_headless bstack "$wt" "$ISSUE" "" 0 >/dev/null
  [[ "$(cat "$wt/pi-read")" == "show $ISSUE desk $HANDOFF_BD_BIN" ]] || fail "$(cat "$wt/pi-read")"
  [[ "$BD_ALLOW_MIGRATE $BD_ALLOW_REMOTE_MIGRATE $BD_OTHER" == "1 1 sentinel" ]] || fail "changed the caller's environment"`,
    { node: true },
  );
});

it("a narrow terminal cannot clip the Dolt process name during a handoff's bd read or comment", async () => {
  await handoff(String.raw`
  local wt="$BATS_TEST_TMPDIR/narrow"
  mkdir -p "$wt"
  export COLUMNS=80 HANDOFF_BD_BIN="$wt/bd"
  printf '%s\n' '#!/bin/sh' 'echo "$1 $COLUMNS" >>"$0.calls"' >"$HANDOFF_BD_BIN"
  chmod +x "$HANDOFF_BD_BIN"
  handoff_issue_exists "$wt" "$ISSUE"
  handoff_issue_comment "$wt" "$ISSUE" "hello"
  [[ "$(cat "$HANDOFF_BD_BIN.calls")" == $'show 32768\ncomment 32768' && "$COLUMNS" == 80 ]] || fail "$(cat "$HANDOFF_BD_BIN.calls")"`);
});

it("bd reads wait out a busy workspace gate, ten tries half a second apart; a comment is not retried", async () => {
  await handoff(String.raw`
  local wt="$BATS_TEST_TMPDIR/busy-wt" rc=0 err
  mkdir -p "$wt"
  _bd_stub
  _fast_sleep
  export FAKE_BD_CALLS="$BATS_TEST_TMPDIR/bd-calls" FAKE_BD_BUSY="$BATS_TEST_TMPDIR/bd-busy" FAKE_BD_TITLE="Busy job"

  echo 3 >"$FAKE_BD_BUSY"
  handoff_issue_exists "$wt" "$ISSUE" || fail "an issue behind a busy gate read as missing"
  [[ "$(grep -c '^show ' "$FAKE_BD_CALLS")" -eq 4 ]] || fail "three busy shows, then one that answers: $(cat "$FAKE_BD_CALLS")"
  [[ "$(cat "$BATS_TEST_TMPDIR/sleeps")" == $'0.5\n0.5\n0.5' ]] || fail "sleeps: $(cat "$BATS_TEST_TMPDIR/sleeps")"

  echo 1 >"$FAKE_BD_BUSY"
  [[ "$(FAKE_BD_BUSY_STDERR=1 handoff_issue_title "$wt" "$ISSUE")" == "Busy job" ]] || fail "busy on stderr should be retried for the title"

  : >"$FAKE_BD_CALLS"
  echo 99 >"$FAKE_BD_BUSY"
  err="$(handoff_issue_exists "$wt" "$ISSUE" 2>&1)" || rc=$?
  [[ "$rc" -eq 2 && "$err" == *"workspace gate busy"* ]] || fail "busy gate read as missing: $rc [$err]"
  [[ "$(grep -c '' "$FAKE_BD_CALLS")" -eq 10 ]] || fail "ten tries at most: $(grep -c '' "$FAKE_BD_CALLS")"

  : >"$FAKE_BD_CALLS"
  err="$(handoff_issue_comment "$wt" "$ISSUE" "hello" 2>&1)"
  [[ "$(grep -c '' "$FAKE_BD_CALLS")" -eq 1 && "$err" == *"could not add the handoff comment"* ]] \
    || fail "a write is tried once: $(cat "$FAKE_BD_CALLS") [$err]"`);
});

it("a bd that fails for another reason is reported with its error, once, not as an unknown issue", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/bd-broken" rc=0 out stub="$BATS_TEST_TMPDIR/bin/pi-ran"
  _start_fixture "$wt"
  _bd_stub
  _pi_ready
  export FAKE_BD_CALLS="$BATS_TEST_TMPDIR/bd-calls" FAKE_BD_FAIL="Error: database disk image is malformed"

  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\necho ran >"%s/pi-ran"\n' "$BATS_TEST_TMPDIR" >"$stub"
  chmod +x "$stub"
  rc=0
  out="$(cd "$wt" && HANDOFF_PI_BIN="$stub" "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "an unreadable issue should exit nonzero"
  jq -e --arg e "$FAKE_BD_FAIL" '.status=="blocked" and (.summary | contains($e)) and (.summary | contains("not found") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null || fail "headless block: $(cat "$wt/.bercail/handoff-result.json")"
  [[ ! -f "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "pi must not start on an unreadable issue"

  _desk_fixture bd-broken-desk
  : >"$FAKE_BD_CALLS"
  out="$(_desk_spawn 2>&1)" && fail "a desk started on an unreadable issue: $out"
  [[ "$out" == *"$FAKE_BD_FAIL"* && "$out" != *"not found"* ]] || fail "--branch: $out"
  [[ "$(grep -c '^show ' "$FAKE_BD_CALLS")" -eq 1 ]] || fail "only a busy gate is retried: $(cat "$FAKE_BD_CALLS")"`,
    { node: true },
  );
});

it("--stage is required; a Pi desk needs a lead profile, not [bstack] enabled", async () => {
  await handoff(String.raw`
  local rc=0 err
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --branch foo --issue "$ISSUE" 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "missing --stage should exit 1, got $rc ($err)"
  grep -q 'does not pick a stage' <<<"$err" || fail "missing --stage message: $err"
  rc=0
  err="$("$ROOT/skills/handoff/scripts/handoff-spawn" --issue "$ISSUE" --dry-run 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "headless without --stage should exit 1, got $rc ($err)"
  # No config, and enabled = false, both fail on the lead profile only.
  rc=0
  err="$(BERCAIL_CONFIG="$BATS_TEST_TMPDIR/no-config.toml" HANDOFF_PI_PROFILE="$BATS_TEST_TMPDIR/no-pi-profile" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --branch feat --stage bstack --issue "$ISSUE" --clean --space w1 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "missing lead profile should exit 1, got $rc ($err)"
  grep -q 'lead profile is missing' <<<"$err" || fail "missing profile message: $err"
  if grep -q 'needs bstack on' <<<"$err"; then fail "config enabled is not required: $err"; fi
  if grep -q 'wt ' <<<"$err"; then fail "must fail before wt: $err"; fi
  rc=0
  printf '[bstack]\nenabled = false\n' >"$BATS_TEST_TMPDIR/bstack-off.toml"
  err="$(BERCAIL_CONFIG="$BATS_TEST_TMPDIR/bstack-off.toml" HANDOFF_PI_PROFILE="$BATS_TEST_TMPDIR/no-pi-profile" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --branch feat --stage bstack --issue "$ISSUE" --clean 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "enabled = false should still exit 1 on the lead profile, got $rc ($err)"
  grep -q 'lead profile is missing' <<<"$err" || fail "enabled = false message: $err"
  if grep -q 'needs bstack on' <<<"$err"; then fail "enabled = false is not a gate: $err"; fi
  if grep -q 'wt ' <<<"$err"; then fail "must fail before wt: $err"; fi
  rc=0
  err="$(HANDOFF_PI_PROFILE="$BATS_TEST_TMPDIR/no-pi-profile" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --branch feat --stage autopilot --issue "$ISSUE" --clean 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "autopilot --branch should exit 1, got $rc ($err)"
  grep -q 'headless' <<<"$err" || fail "autopilot --branch message: $err"`);
});

it("Pi keeps the minted uuid; --resume refuses anything that is not a uuid", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/resume-uuid" rc=0 err stub="$BATS_TEST_TMPDIR/bin/pi-quiet"
  _start_fixture "$wt"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  # A Pi run whose log has no session header keeps the minted uuid.
  printf '#!/usr/bin/env bash\njq -nc %s >"$BERCAIL_RESULT_PATH"\n' \
    "'{status:\"ready\", summary:\"planned the fix\"}'" >"$stub"
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  (cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" >/dev/null) || rc=$?
  [[ "$rc" -eq 0 ]] || fail "a ready result without a session header should still exit 0, got $rc"
  jq -e '.status == "ready" and (.session_id | test("^[0-9a-fA-F-]{36}$")) and (.summary | startswith("planned the fix")) and (.summary | test("cannot be resumed") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "minted uuid stays when the log has no header: $(cat "$wt/.bercail/handoff-result.json")"
  rc=0
  (cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume none --dry-run >/dev/null 2>&1) || rc=$?
  [[ "$rc" -eq 1 ]] || fail "--resume none must be refused, got $rc"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume ses_abc --dry-run 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "non-uuid resume should exit 1, got $rc"
  grep -q 'must be a uuid' <<<"$err" || fail "resume message: $err"
  unset HANDOFF_PI_BIN`,
    { node: true },
  );
});

it("a branch gt already knows is left alone", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-done" bin="$BATS_TEST_TMPDIR/tr-done-bin" log="$BATS_TEST_TMPDIR/tr-done.log"
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" 'exit 0'
  PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch
  if grep -q ' track ' "$log"; then
    fail "a branch with a parent is not tracked again: $(cat "$log")"
  fi`);
});

it("an untracked --base is tracked on trunk first, then the branch on it", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-parent" bin="$BATS_TEST_TMPDIR/tr-parent-bin" log="$BATS_TEST_TMPDIR/tr-parent.log" order tracked
  _track_fixture "$repo"
  printf -v tracked '%q' "$BATS_TEST_TMPDIR/tr-parent-tracked"
  # Like gt: the new branch can't sit on a parent until that parent is tracked.
  _fake_gt "$bin" "$log" "
case \"\$args\" in
  *' parent --no-interactive '*) exit 1 ;;
  *' track parent-branch --parent master '*) : >$tracked; exit 0 ;;
  *' track --parent parent-branch '*) [[ -f $tracked ]] ;;
  *' branch info '*) echo 'ERROR: Cannot perform this operation on untracked branch parent-branch.' >&2; exit 1 ;;
  *) exit 7 ;;
esac"
  PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch
  order="$(grep -c . "$log")"
  [[ "$order" -eq 5 ]] || fail "parent check, try, is parent tracked, track parent, retry; log=$(cat "$log")"
  [[ "$(sed -n 5p "$log")" == "--cwd $repo.feat track --parent parent-branch --no-interactive" ]] \
    || fail "the branch should end up on its real parent; log=$(cat "$log")"
  if grep -q -- '--force' "$log"; then
    fail "--force must never run: $(cat "$log")"
  fi`);
});

it("when the parent cannot be tracked the branch goes on trunk, with a warning", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-trunk" bin="$BATS_TEST_TMPDIR/tr-trunk-bin" log="$BATS_TEST_TMPDIR/tr-trunk.log" err
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" "
case \"\$args\" in
  *' track --parent master '*) exit 0 ;;
  *' branch info '*) echo 'ERROR: Could not find branch parent-branch.' >&2; exit 1 ;;
  *) exit 1 ;;
esac"
  err="$(PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch 2>&1)" \
    || fail "fallback must not fail: $err"
  [[ "$(tail -1 "$log")" == "--cwd $repo.feat track --parent master --no-interactive" ]] \
    || fail "should end on trunk; log=$(cat "$log")"
  grep -q 'parent-branch' <<<"$err" || fail "warn that the parent was not used: $err"
  grep -qE '\[[0-9]+\]' <<<"$err" && fail "job notices on stderr: $err"
  if grep -q -- '--force' "$log"; then
    fail "--force must never run: $(cat "$log")"
  fi`);
});

it("a gt failure never re-parents a tracked --base or moves the branch to trunk", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-stack" bin="$BATS_TEST_TMPDIR/tr-stack-bin" log="$BATS_TEST_TMPDIR/tr-stack.log" err
  _track_fixture "$repo"
  # The parent is tracked, so this failure is about something else.
  _fake_gt "$bin" "$log" "
case \"\$args\" in
  *' branch info --branch parent-branch '*) exit 0 ;;
  *) exit 1 ;;
esac"
  err="$(PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch 2>&1)" || fail "must not fail: $err"
  grep -q ' track parent-branch ' "$log" && fail "re-tracking a tracked parent cuts it out of its stack: $(cat "$log")"
  grep -q ' track --parent master ' "$log" && fail "a stacked branch must not silently move to trunk: $(cat "$log")"
  grep -q 'gt track --parent parent-branch' <<<"$err" || fail "warn with the real parent: $err"`);
});

// A locked store fails every gt call, then clears: the repair must not run on that.
it("only an untracked or unknown --base is repaired; a locked store changes nothing", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-lock" bin="$BATS_TEST_TMPDIR/tr-lock-bin" log="$BATS_TEST_TMPDIR/tr-lock.log" err
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" "
case \"\$args\" in
  *' track parent-branch '*) exit 0 ;;
  *' track --parent master '*) exit 0 ;;
  *) echo 'database is locked' >&2; exit 1 ;;
esac"
  err="$(PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch 2>&1)" || fail "must not fail: $err"
  grep -q ' track parent-branch ' "$log" && fail "a failure that is not 'untracked' re-parented the base: $(cat "$log")"
  grep -q ' track --parent master ' "$log" && fail "a failure that is not 'untracked' moved the branch to trunk: $(cat "$log")"
  grep -q 'gt track --parent parent-branch' <<<"$err" || fail "warn with the real parent: $err"`);
});

it("a child gt leaves behind cannot hold the pipes of the caller", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-left" bin="$BATS_TEST_TMPDIR/tr-left-bin" log="$BATS_TEST_TMPDIR/tr-left.log" err start
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" "
case \"\$args\" in
  *' parent --no-interactive '*) exit 1 ;;
  *' track '*) sleep 300 & exit 1 ;;
  *) exit 0 ;;
esac"
  start=$SECONDS
  err="$(PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch 2>&1)" || fail "must not fail: $err"
  [[ $((SECONDS - start)) -lt 15 ]] || fail "a child gt left behind held the capture for $((SECONDS - start))s"`);
});

it("a bad HANDOFF_GT_TIMEOUT falls back to the default", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-badt" bin="$BATS_TEST_TMPDIR/tr-badt-bin" log="$BATS_TEST_TMPDIR/tr-badt.log" value err
  _track_fixture "$repo"
  for value in abc 1.5 30s 0 ''; do
    _fake_gt "$bin" "$log" "case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
    err="$( (set -e; PATH="$bin:$PATH" HANDOFF_GT_TIMEOUT="$value" handoff_track_graphite "$repo.feat"; printf 'still-here\n') 2>&1)" \
      || fail "HANDOFF_GT_TIMEOUT=$value aborted: $err"
    grep -q 'still-here' <<<"$err" || fail "HANDOFF_GT_TIMEOUT=$value: $err"
    grep -q ' track --parent master ' "$log" || fail "HANDOFF_GT_TIMEOUT=$value skipped gt: $(cat "$log")"
  done`);
});

it("gt track failing warns and returns", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-fail" bin="$BATS_TEST_TMPDIR/tr-fail-bin" log="$BATS_TEST_TMPDIR/tr-fail.log" err rc=0
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" 'exit 1'
  err="$( (set -e; PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" parent-branch; printf 'still-here\n') 2>&1)" || rc=$?
  [[ "$rc" -eq 0 ]] || fail "a failed gt must not abort: rc=$rc $err"
  grep -q 'still-here' <<<"$err" || fail "must keep going: $err"
  grep -q 'gt track' <<<"$err" || fail "must warn with what to run: $err"
  if grep -q -- '--force' "$log"; then
    fail "--force must never run: $(cat "$log")"
  fi`);
});

it("a hung gt is killed with its children, warned about, and not retried", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-hang" bin="$BATS_TEST_TMPDIR/tr-hang-bin" log="$BATS_TEST_TMPDIR/tr-hang.log" err start body
  _track_fixture "$repo"
  # The sleep is a grandchild holding stderr: $(...) below only returns once it is dead.
  for body in \
    'sleep 300 & wait' \
    'trap "" TERM; sleep 300 & wait; sleep 300' \
    'case "$args" in *" parent "*) exit 1 ;; esac; sleep 300 & wait'; do
    _fake_gt "$bin" "$log" "$body"
    start=$SECONDS
    err="$(PATH="$bin:$PATH" HANDOFF_GT_TIMEOUT=1 handoff_track_graphite "$repo.feat" parent-branch 2>&1)" \
      || fail "a hung gt must not abort: $err"
    [[ $((SECONDS - start)) -lt 15 ]] || fail "hung gt held the spawn for $((SECONDS - start))s: $body"
    grep -q 'did not finish' <<<"$err" || fail "must warn that gt hung: $err"
    grep -qE '\[[0-9]+\]' <<<"$err" && fail "job notices on stderr: $err"
    [[ "$(grep -c ' track ' "$log")" -le 1 ]] || fail "no more gt once one has hung: $(cat "$log")"
  done`);
});

it("gt output never reaches the JSON on stdout", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-out" bin="$BATS_TEST_TMPDIR/tr-out-bin" log="$BATS_TEST_TMPDIR/tr-out.log" out
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" "echo chatter; case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
  out="$(PATH="$bin:$PATH" handoff_track_graphite "$repo.feat" 2>/dev/null)"
  [[ -z "$out" ]] || fail "spawn's stdout is the JSON result, got: $out"`);
});

it("trunk is read from trunks[] when trunk is absent", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-list" bin="$BATS_TEST_TMPDIR/tr-list-bin" log="$BATS_TEST_TMPDIR/tr-list.log"
  _track_fixture "$repo"
  printf '{"trunks":[{"name":"develop"}]}\n' >"$(git_dir "$repo")/.graphite_repo_config"
  _fake_gt "$bin" "$log" "case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
  PATH="$bin:$PATH" handoff_track_graphite "$repo.feat"
  grep -qxF -- "--cwd $repo.feat track --parent develop --no-interactive" "$log" \
    || fail "a config with only trunks[] names trunk; log=$(cat "$log")"`);
});

it("Graphite forced on with no gt config warns instead of letting gt auto-init", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/tr-nocfg" bin="$BATS_TEST_TMPDIR/tr-nocfg-bin" log="$BATS_TEST_TMPDIR/tr-nocfg.log" err
  git_init "$repo"
  _fake_gt "$bin" "$log" 'exit 0'
  err="$(PATH="$bin:$PATH" handoff_track_graphite "$repo" 2>&1)" || fail "must not fail: $err"
  [[ ! -s "$log" ]] || fail "gt auto-inits on any command; never run it here: $(cat "$log")"
  grep -q 'gt init' <<<"$err" || fail "should say to run gt init: $err"`);
});

it("a plain repo with a stray config spawns with no gt and no gt intro", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-stray" bin="$BATS_TEST_TMPDIR/sp-stray-bin" log="$BATS_TEST_TMPDIR/sp-stray.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  _fake_gt "$bin" "$log" 'exit 1'
  out="$(_spawn_branch sp-stray "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-stray-home")" || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e '.git == "gh" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  [[ ! -s "$log" ]] || fail "gt must not run in a plain repo: $(cat "$log")"
  grep -q 'Use gt' "$BD_COMMENTS" && fail "no gt intro in a plain repo: $(cat "$BD_COMMENTS")"
  grep -q 'bercail handoff: stage bstack' "$BD_COMMENTS" || fail "intro missing: $(cat "$BD_COMMENTS")"
  grep -q "git policy says (bercail policy show)" "$BD_COMMENTS" || fail "intro does not name the policy: $(cat "$BD_COMMENTS")"
  grep -q 'when the desk agent finishes, Review opens itself in this space' "$BD_COMMENTS" \
    || fail "handoff intro should say Review opens itself"
  grep -q 'post your final report on this issue with bd comment' "$BD_COMMENTS" \
    || fail "a desk reports on the issue, where headless runs and Shep read it"
  grep -q 'leave them uncommitted for human review' "$BD_COMMENTS" \
    || fail "handoff intro should tell the child to keep changes staged, not committed"`);
});

it("a hung gt warns and the desk still starts", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-hang" bin="$BATS_TEST_TMPDIR/sp-hang-bin" log="$BATS_TEST_TMPDIR/sp-hang.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  git -C "$repo" update-ref refs/branch-metadata/other HEAD
  _fake_gt "$bin" "$log" 'sleep 300 & wait'
  out="$(_spawn_branch sp-hang "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-hang-home" 2>"$BATS_TEST_TMPDIR/sp-hang.err")" \
    || fail "a hung gt must not abort the spawn: $out $(cat "$BATS_TEST_TMPDIR/sp-hang.err")"
  printf '%s' "$out" | jq -e '.git == "gt" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  [[ -f "$BATS_TEST_TMPDIR/sp-hang-desk-started" ]] || fail "the desk must still start"
  grep -q 'did not finish' "$BATS_TEST_TMPDIR/sp-hang.err" || fail "warn: $(cat "$BATS_TEST_TMPDIR/sp-hang.err")"
  grep -q 'Use gt' "$BD_COMMENTS" || fail "a real Graphite repo keeps the gt intro: $(cat "$BD_COMMENTS")"`);
});

it("missing sqlite3 cannot turn a plain repo into Graphite or block the desk", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-nosql" bin="$BATS_TEST_TMPDIR/sp-nosql-bin" log="$BATS_TEST_TMPDIR/sp-nosql.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  : >"$(git_dir "$repo")/.graphite_metadata.db"
  _fake_gt "$bin" "$log" 'exit 1'
  out="$(HANDOFF_SQLITE3_BIN="$BATS_TEST_TMPDIR/no-sqlite3" \
    _spawn_branch sp-nosql "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-nosql-home" 2>"$BATS_TEST_TMPDIR/sp-nosql.err")" \
    || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e '.git == "gh" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  [[ ! -s "$log" ]] || fail "gt must not run when detection is inconclusive: $(cat "$log")"
  grep -q 'Use gt' "$BD_COMMENTS" && fail "no gt intro without evidence of Graphite"
  grep -q 'cannot read' "$BATS_TEST_TMPDIR/sp-nosql.err" || fail "warn about sqlite3: $(cat "$BATS_TEST_TMPDIR/sp-nosql.err")"`);
});

it("a failed gt warns and the desk still starts", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-fail" bin="$BATS_TEST_TMPDIR/sp-fail-bin" log="$BATS_TEST_TMPDIR/sp-fail.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  git -C "$repo" update-ref refs/branch-metadata/other HEAD
  _fake_gt "$bin" "$log" 'exit 1'
  out="$(_spawn_branch sp-fail "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-fail-home" 2>"$BATS_TEST_TMPDIR/sp-fail.err")" \
    || fail "a failed gt must not abort the spawn: $out"
  printf '%s' "$out" | jq -e '.git == "gt" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  [[ -f "$BATS_TEST_TMPDIR/sp-fail-desk-started" ]] || fail "the desk must still start"
  grep -q 'gt failed' "$BATS_TEST_TMPDIR/sp-fail.err" || fail "warn: $(cat "$BATS_TEST_TMPDIR/sp-fail.err")"`);
});

it("a real Graphite repo spawns with gt track and the gt intro, as before", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-real" bin="$BATS_TEST_TMPDIR/sp-real-bin" log="$BATS_TEST_TMPDIR/sp-real.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  git -C "$repo" update-ref refs/branch-metadata/other HEAD
  _fake_gt "$bin" "$log" "case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
  out="$(_spawn_branch sp-real "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-real-home" 2>/dev/null)" || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e '.git == "gt" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  grep -qxF -- "--cwd $repo.feat track --parent master --no-interactive" "$log" \
    || fail "a real stack still gets gt track on trunk; log=$(cat "$log")"
  grep -c ' track ' "$log" | grep -x 1 >/dev/null || fail "one track call is enough: $(cat "$log")"
  grep -q 'Use gt' "$BD_COMMENTS" || fail "a real Graphite repo keeps the gt intro: $(cat "$BD_COMMENTS")"`);
});

it("a real stack spawned with --base is tracked on that base, as before", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-stack" bin="$BATS_TEST_TMPDIR/sp-stack-bin" log="$BATS_TEST_TMPDIR/sp-stack.log" out
  git_init "$repo"
  graphite_auto_init "$repo"
  git -C "$repo" branch stack-one
  git -C "$repo" update-ref refs/branch-metadata/stack-one HEAD
  _fake_gt "$bin" "$log" "case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
  out="$(_spawn_branch sp-stack "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-stack-home" stack-one 2>/dev/null)" || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e '.git == "gt" and .agent_started == true and .base == "stack-one"' >/dev/null || fail "spawn json: $out"
  [[ "$(grep ' track ' "$log")" == "--cwd $repo.feat track --parent stack-one --no-interactive" ]] \
    || fail "a stack gets exactly one gt track, on its base; log=$(cat "$log")"
  grep -q 'Use gt' "$BD_COMMENTS" || fail "a real Graphite repo keeps the gt intro: $(cat "$BD_COMMENTS")"`);
});

it("gh --base inits a stack, and a middle parent is not attached", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/gh-init" bin="$BATS_TEST_TMPDIR/gh-init-bin" log="$BATS_TEST_TMPDIR/gh-init.log" trunk
  git_init "$repo"
  trunk="$(git -C "$repo" branch --show-current)"
  git -C "$repo" branch parent-branch
  git -C "$repo" worktree add -q -b feat "$repo.feat" parent-branch
  _fake_logger "$bin" gh "$log"
  _fake_logger "$bin" gt "$BATS_TEST_TMPDIR/gh-init-gt.log"
  PATH="$bin:$PATH" handoff_track_gh "$repo.feat" feat parent-branch
  grep -q "stack init --base $trunk parent-branch feat" "$log" \
    || fail "a new dependent is gh stack init; log=$(cat "$log")"
  cwd="$repo.feat" awk 'NR == 1 { ok = index($0, ENVIRON["cwd"] " ") == 1; next } NF { ok = 0 } END { exit !ok }' "$log" \
    || fail "init runs in the child worktree: $(cat "$log")"
  [[ ! -s "$BATS_TEST_TMPDIR/gh-init-gt.log" ]] || fail "gt must not run for gh: $(cat "$BATS_TEST_TMPDIR/gh-init-gt.log")"
  local catalog
  catalog="$(git_dir "$repo")/gh-stack"
  jq -n --arg p parent-branch '{stacks:[{trunk:{branch:"main"},branches:[{branch:"bottom"},{branch:$p},{branch:"tip"}]}]}' >"$catalog"
  : >"$log"
  local err
  err="$(PATH="$bin:$PATH" handoff_track_gh "$repo.feat" feat parent-branch 2>&1)" || fail "a middle parent must not fail the spawn: $err"
  [[ ! -s "$log" ]] || fail "a middle parent must not call gh stack: $(cat "$log")"
  grep -q 'not the top' <<<"$err" || fail "say why it was not attached: $err"`);
});

it("gh stack add uses the parent worktree and does not switch main", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/gh-add" bin="$BATS_TEST_TMPDIR/gh-add-bin" log="$BATS_TEST_TMPDIR/gh-add.log"
  git_init "$repo"
  git -C "$repo" branch parent-branch
  git -C "$repo" worktree add -q "$repo.parent" parent-branch
  git -C "$repo" worktree add -q -b feat "$repo.feat" parent-branch
  jq -n '{stacks:[{trunk:{branch:"main"},branches:[{branch:"parent-branch"}]}]}' >"$(git_dir "$repo")/gh-stack"
  _fake_logger "$bin" gh "$log"
  PATH="$bin:$PATH" handoff_track_gh "$repo.feat" feat parent-branch
  [[ "$(cat "$log")" == "$repo.parent stack add feat" ]] \
    || fail "add runs in the worktree that has the top checked out; log=$(cat "$log")"`);
});

it("origin --base is origin stack track, local, not gt", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/ori-track" bin="$BATS_TEST_TMPDIR/ori-track-bin" log="$BATS_TEST_TMPDIR/ori-track.log"
  git_init "$repo"
  git -C "$repo" branch parent-branch
  git -C "$repo" worktree add -q -b feat "$repo.feat" parent-branch
  _fake_logger "$bin" origin "$log"
  _fake_logger "$bin" gt "$BATS_TEST_TMPDIR/ori-track-gt.log"
  PATH="$bin:$PATH" handoff_track_origin "$repo.feat" feat parent-branch
  [[ "$(cat "$log")" == "$repo.feat stack track feat --onto parent-branch --json" ]] \
    || fail "origin stack track --onto; log=$(cat "$log")"
  [[ ! -s "$BATS_TEST_TMPDIR/ori-track-gt.log" ]] || fail "gt must not run for origin"`);
});

it("a gh --base spawn uses gh stack, not gt", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-gh" bin="$BATS_TEST_TMPDIR/sp-gh-bin" log="$BATS_TEST_TMPDIR/sp-gh.log" gtlog="$BATS_TEST_TMPDIR/sp-gh-gt.log" out
  git_init "$repo"
  git -C "$repo" branch parent-branch
  _fake_logger "$bin" gh "$log"
  _fake_logger "$bin" gt "$gtlog"
  out="$(_spawn_branch sp-gh "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-gh-home" parent-branch 2>"$BATS_TEST_TMPDIR/sp-gh.err")" \
    || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/sp-gh.err")"
  printf '%s' "$out" | jq -e --arg cut "$(git -C "$repo" rev-parse parent-branch)" '.git == "gh" and .agent_started == true
    and .base == "parent-branch" and .parent == "parent-branch" and .cut == $cut' >/dev/null \
    || fail "spawn json: $out"
  grep -q 'stack init' "$log" || fail "spawn --base on gh records a stack; log=$(cat "$log")"
  [[ ! -s "$gtlog" ]] || fail "gt must not run: $(cat "$gtlog")"
  grep -q 'Use gt' "$BD_COMMENTS" && fail "no gt intro on gh: $(cat "$BD_COMMENTS")"
  grep -q 'gh stack' "$BD_COMMENTS" || fail "the desk is told to use gh stack: $(cat "$BD_COMMENTS")"`);
});

for (const [backend, publish] of [
  ["gh", "gh stack init or gh stack add, then gh stack submit"],
  ["origin", "origin stack track --onto and origin pr create --stack-on"],
]) {
  it.each(["direct", "pr", "missing", "failed"])(`${backend} stack hint with %s policy`, async (policy) => {
    await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/repo" bin="$BATS_TEST_TMPDIR/tools" comment
  git_init "$repo"
  git -C "$repo" branch parent-branch
  export BERCAIL_CONFIG="$BATS_TEST_TMPDIR/config.toml"
  printf '[git]\n"%s" = "%s"\n' "$repo" "${backend}" >"$BERCAIL_CONFIG"
  _fake_logger "$bin" "${backend}" "$BATS_TEST_TMPDIR/stack.log"
  if [[ "${policy}" != missing ]]; then
    cat >"$bin/bercail" <<'STUB'
#!/bin/sh
[ "$1 $2 $3" = "policy show --json" ] && [ "$4" -ef "$BATS_TEST_TMPDIR/repo.feat" ] || exit 2
# Even a valid PR policy on stdout must not count if the command failed.
printf '%s\n' '{"brief":"push main","policy":{"integrate":"${policy === "failed" ? "pr" : policy}"}}'
[ "${policy}" != failed ]
STUB
    chmod +x "$bin/bercail"
  fi

  _spawn_branch stack "$repo" "$bin" "$BATS_TEST_TMPDIR/stack-home" parent-branch
  comment="$(cat "$BD_COMMENTS")"
  [[ "$comment" == *"Git backend is ${backend}."* ]] || fail "$comment"
  case "${policy}" in
    pr)
      [[ "$comment" == *"Stack feat on parent-branch with ${publish}. Do not open a PR that only targets parent-branch."* ]] || fail "$comment" ;;
    *)
      [[ ! "$comment" =~ " submit"|" pr create"|" PR" ]] || fail "unexpected publication hint: $comment"
      if [[ "${policy}" == direct ]]; then
        [[ "$comment" == *"feat is stacked on parent-branch and lands after it."* ]] || fail "$comment"
      else
        [[ "$comment" == *"${backend} stack"* ]] || fail "$comment"
      fi ;;
  esac`);
  });
}

it("a gh --base that is a commit, a remote branch or a tag is a plain base, not a stack parent", async () => {
  await handoff(String.raw`
  local bin="$BATS_TEST_TMPDIR/sp-ghsha-bin" log="$BATS_TEST_TMPDIR/sp-ghsha.log" repo base start out i=0
  _fake_logger "$bin" gh "$log"
  for base in sha origin/master feat; do
    i=$((i + 1))
    repo="$BATS_TEST_TMPDIR/sp-ghsha$i"
    git_init "$repo"
    start="$(git -C "$repo" rev-parse HEAD)"
    git -C "$repo" update-ref refs/remotes/origin/master "$start"
    git -C "$repo" tag feat "$start"
    git -C "$repo" commit -q --allow-empty -m later
    [[ "$base" != sha ]] || base="$start"
    out="$(_spawn_branch "sp-ghsha$i" "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-ghsha$i-home" "$base" 2>"$BATS_TEST_TMPDIR/sp-ghsha.err")" \
      || fail "spawn --base $base failed: $out $(cat "$BATS_TEST_TMPDIR/sp-ghsha.err")"
    printf '%s' "$out" | jq -e --arg b "$base" --arg cut "$start" '.git == "gh" and .agent_started == true and .base == $b
      and .cut == $cut and (has("parent") | not)' >/dev/null \
      || fail "spawn json: $out"
    [[ "$(git -C "$repo.feat" rev-parse HEAD)" == "$start" ]] || fail "--base $base is where feat starts"
    ! grep -q ' stack ' "$log" || fail "--base $base must not call gh stack: $(cat "$log")"
    ! grep -q 'gh stack' "$BD_COMMENTS" || fail "--base $base tells the desk to stack: $(cat "$BD_COMMENTS")"
  done`);
});

it("a gh --base given as refs/heads/x stacks on x", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-ghref" bin="$BATS_TEST_TMPDIR/sp-ghref-bin" log="$BATS_TEST_TMPDIR/sp-ghref.log" out
  git_init "$repo"
  git -C "$repo" branch layer
  _fake_logger "$bin" gh "$log"
  out="$(_spawn_branch sp-ghref "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-ghref-home" refs/heads/layer 2>/dev/null)" || fail "spawn failed: $out"
  grep -q 'stack init --base master layer feat$' "$log" || fail "the parent is the short name; log=$(cat "$log")"
  grep -q 'Stack feat on layer ' "$BD_COMMENTS" || fail "the desk hears the short name: $(cat "$BD_COMMENTS")"`);
});

it("a gt --base that is a commit tracks the branch on trunk, as with no --base", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-gtsha" bin="$BATS_TEST_TMPDIR/sp-gtsha-bin" log="$BATS_TEST_TMPDIR/sp-gtsha.log" sha out
  git_init "$repo"
  graphite_auto_init "$repo"
  git -C "$repo" update-ref refs/branch-metadata/other HEAD
  sha="$(git -C "$repo" rev-parse HEAD)"
  _fake_gt "$bin" "$log" "case \"\$args\" in *' parent --no-interactive '*) exit 1 ;; esac"
  out="$(_spawn_branch sp-gtsha "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-gtsha-home" "$sha" 2>/dev/null)" || fail "spawn failed: $out"
  [[ "$(grep ' track ' "$log")" == "--cwd $repo.feat track --parent master --no-interactive" ]] \
    || fail "a commit base is tracked on trunk, never as a parent; log=$(cat "$log")"`);
});

it("an entire --base spawn tracks no stack and tells the desk to name the base on the trail", async () => {
  await handoff(String.raw`
  local repo="$BATS_TEST_TMPDIR/sp-et" bin="$BATS_TEST_TMPDIR/sp-et-bin" log="$BATS_TEST_TMPDIR/sp-et.log" out
  git_init "$repo"
  git -C "$repo" branch parent-branch
  git -C "$repo" remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets
  _fake_logger "$bin" gh "$log"
  _fake_logger "$bin" gt "$log"
  _fake_logger "$bin" entire "$log"
  out="$(_spawn_branch sp-et "$repo" "$bin" "$BATS_TEST_TMPDIR/sp-et-home" parent-branch 2>"$BATS_TEST_TMPDIR/sp-et.err")" \
    || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/sp-et.err")"
  printf '%s' "$out" | jq -e '.git == "entire" and .agent_started == true' >/dev/null || fail "spawn json: $out"
  [[ ! -s "$log" ]] || fail "no gh, gt or entire call at spawn: $(cat "$log")"
  grep -q 'Git backend is entire' "$BD_COMMENTS" || fail "the desk hears its backend: $(cat "$BD_COMMENTS")"
  grep -q 'entire trail create --no-auto-merge --base parent-branch' "$BD_COMMENTS" || fail "the desk names the base: $(cat "$BD_COMMENTS")"`);
});

it("a title is truncated, one line, and a missing bd or issue is a bare id", async () => {
  await handoff(String.raw`
  local wt="$BATS_TEST_TMPDIR/title-norm" got err long want messy
  mkdir -p "$wt"
  _bd_stub
  long="$(printf '%70s' '' | tr ' ' 'x')"
  want="${"${long:0:59}"}"$'…'
  got="$(FAKE_BD_TITLE="$long" handoff_issue_title "$wt" "$ISSUE")" || fail "title lookup failed"
  [[ "$got" == "$want" ]] || fail "70-char title should be 60 with an ellipsis: ${"${#got}"} [$got]"
  [[ "$(handoff_issue_prompt "$ISSUE" "$got")" == "Your job is beads issue $ISSUE: $want Run ${"\\`bd show $ISSUE\\`"} (read its comments too) and do the work it describes." ]] \
    || fail "truncated title in the prompt: $(handoff_issue_prompt "$ISSUE" "$got")"

  messy="$(printf 'say "hi" \\ path\n\tand')"
  got="$(FAKE_BD_TITLE="$messy" handoff_issue_title "$wt" "$ISSUE")" || fail "messy title lookup failed"
  [[ "$got" == 'say "hi" \ path and' ]] || fail "normalised title: [$got]"
  if grep -q '[[:cntrl:]]' <<<"$got"; then fail "title must be one line: [$got]"; fi

  err="$(HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-such-bd" handoff_issue_title "$wt" "$ISSUE" 2>&1)" || fail "missing bd must not fail the lookup"
  [[ -z "$err" ]] || fail "missing bd should print nothing: $err"
  err="$(FAKE_BD_KNOWN=other handoff_issue_title "$wt" "$ISSUE" 2>&1)" || fail "unknown issue must not fail the lookup"
  [[ -z "$err" ]] || fail "unknown issue should print nothing: $err"`);
});

it("headless JSON and the result file carry the title, or the bare id", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/title-head" out stub="$BATS_TEST_TMPDIR/bin/title-pi" rc=0
  local title='Show the title' messy long want
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  _start_fixture "$wt"
  messy="$(printf 'say "hi" \\ path\n\tand')"
  out="$(cd "$wt" && FAKE_BD_TITLE="$messy" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run 2>"$BATS_TEST_TMPDIR/title-dry.err")" \
    || fail "dry-run with a title failed: $out $(cat "$BATS_TEST_TMPDIR/title-dry.err")"
  [[ ! -s "$BATS_TEST_TMPDIR/title-dry.err" ]] || fail "title lookup must not write stderr: $(cat "$BATS_TEST_TMPDIR/title-dry.err")"
  printf '%s' "$out" | jq -e --arg id "$ISSUE" --arg t 'say "hi" \ path and' '
    .issue_title == $t
    and (.command[-1] | test("\n|\t") | not)
    and .command[-1] == ("Your job is beads issue " + $id + ": " + $t + ". Run ${"`"}bd show " + $id + "${"`"} (read its comments too) and do the work it describes.")
  ' >/dev/null || fail "dry-run prompt/json: $out"
  [[ ! -f "$wt/.bercail/handoff-result.json" ]] || fail "dry-run must not write a result"

  long="$(printf '%70s' '' | tr ' ' 'x')"
  want="${"${long:0:59}"}"$'\u2026'
  out="$(cd "$wt" && FAKE_BD_TITLE="$long" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e --arg t "$want" '.issue_title == $t and (.command[-1] | contains($t))' >/dev/null \
    || fail "dry-run should carry the truncated title: $out"

  out="$(cd "$wt" && FAKE_BD_KNOWN=other \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run 2>"$BATS_TEST_TMPDIR/title-unk.err")" \
    || fail "unknown issue dry-run must not fail: $(cat "$BATS_TEST_TMPDIR/title-unk.err")"
  printf '%s' "$out" | jq -e --arg id "$ISSUE" '(has("issue_title") | not) and (.command[-1] | startswith("Your job is beads issue " + $id + "."))' >/dev/null \
    || fail "unknown issue stays a bare id: $out"
  [[ ! -s "$BATS_TEST_TMPDIR/title-unk.err" ]] || fail "unknown issue dry-run stderr: $(cat "$BATS_TEST_TMPDIR/title-unk.err")"

  cat >"$stub" <<'STUB'
#!/bin/sh
jq -nc '{status:"ready", summary:"done the work"}' >"$BERCAIL_RESULT_PATH"
STUB
  chmod +x "$stub"
  out="$(cd "$wt" && FAKE_BD_TITLE="$title" HANDOFF_PI_BIN="$stub" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt")" \
    || fail "titled run failed: $out"
  printf '%s' "$out" | jq -e --arg t "$title" --arg id "$ISSUE" '.issue == $id and .issue_title == $t' >/dev/null \
    || fail "out json: $out"
  jq -e --arg t "$title" --arg id "$ISSUE" \
    '.status == "ready" and .issue == $id and .issue_title == $t' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "result file: $(cat "$wt/.bercail/handoff-result.json")"
  handoff_result_ok "$wt/.bercail/handoff-result.json" || fail "stamped result must still pass handoff_result_ok"

  rm -f "$wt/.bercail/handoff-result.json"
  rc=0
  out="$(cd "$wt" && FAKE_BD_TITLE="$title" HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/no-such-pi" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing harness should still block"
  jq -e --arg t "$title" --arg id "$ISSUE" \
    '.status == "blocked" and .issue == $id and .issue_title == $t' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "blocked result should carry the title: $(cat "$wt/.bercail/handoff-result.json")"

  rc=0
  out="$(cd "$wt" && HANDOFF_PI_BIN="$stub" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue bercail-nope --worktree "$wt" 2>/dev/null)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "unknown issue should block"
  jq -e '.status == "blocked" and .issue == "bercail-nope" and (has("issue_title") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "unknown issue is a bare id: $(cat "$wt/.bercail/handoff-result.json")"

  rc=0
  out="$(cd "$wt" && HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-such-bd" HANDOFF_PI_BIN="$stub" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>"$BATS_TEST_TMPDIR/title-bd.err")" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing bd should block"
  jq -e --arg id "$ISSUE" '.status == "blocked" and .issue == $id and (has("issue_title") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing bd is a bare id: $(cat "$wt/.bercail/handoff-result.json")"
  grep -q 'jq:' "$BATS_TEST_TMPDIR/title-bd.err" && fail "missing bd must not surface a title error: $(cat "$BATS_TEST_TMPDIR/title-bd.err")"

  out="$(cd "$wt" && HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/no-such-bd" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run 2>"$BATS_TEST_TMPDIR/title-bd-dry.err")" \
    || fail "dry-run with missing bd failed: $(cat "$BATS_TEST_TMPDIR/title-bd-dry.err")"
  printf '%s' "$out" | jq -e --arg id "$ISSUE" '(has("issue_title") | not) and (.command[-1] | startswith("Your job is beads issue " + $id + "."))' >/dev/null \
    || fail "missing bd dry-run should keep the bare prompt: $out"
  [[ ! -s "$BATS_TEST_TMPDIR/title-bd-dry.err" ]] || fail "missing bd dry-run stderr: $(cat "$BATS_TEST_TMPDIR/title-bd-dry.err")"
  unset HANDOFF_PI_BIN`,
    { node: true },
  );
});

it("a --branch spawn puts the title in JSON, handoffs.jsonl, and the desk labels", async () => {
  await handoff(String.raw`
  local out title='Say "hi"'
  _desk_fixture title-branch
  out="$(FAKE_BD_TITLE="$title" _desk_spawn 2>"$BATS_TEST_TMPDIR/title-branch.err")" \
    || fail "branch spawn failed: $out $(cat "$BATS_TEST_TMPDIR/title-branch.err")"
  printf '%s' "$out" | jq -e --arg t "$title" --arg id "$ISSUE" \
    '.issue == $id and .issue_title == $t and .agent_started == true' >/dev/null \
    || fail "branch json: $out $(cat "$BATS_TEST_TMPDIR/title-branch.err")"
  jq -e --arg t "$title" --arg id "$ISSUE" '.issue == $id and .issue_title == $t' \
    "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null \
    || fail "handoffs.jsonl: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  jq -e --arg issue "bercail.issue=$ISSUE" --arg titled "bercail.issue_title=$title" \
    'index($issue) and index($titled)' "$DESK_ARGV" >/dev/null \
    || fail "hc run labels: $(cat "$DESK_ARGV" 2>/dev/null) log=$(cat "$DESK_HC_LOG")"`);
});

it("create-only visible dispatch refuses an occupied desk without kill or replacement", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture occupied
  cat >"$DESK_BIN/hc" <<'EOF'
#!/bin/sh
echo "$*" >>"$DESK_HC_LOG"
case "$1" in
ls) echo '{"terminals":[{"address":"old","state":"live"}]}' ;;
get) echo '{"address":"old","state":"live","labels":{"bercail.role":"agent","bercail.space":"sp1"}}' ;;
*) exit 3 ;;
esac
EOF
  out="$(_desk_spawn 2>&1)" && fail "$out"
  [[ "$out" == *"already has desk old"* ]]
  ! grep -Eq '^(run|kill|rm|send|keys) ' "$DESK_HC_LOG"`);
});

it("create-only visible dispatch fails UNKNOWN when native owner lookup fails", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture unavailable
  cat >"$DESK_BIN/hc" <<'EOF'
#!/bin/sh
echo "$*" >>"$DESK_HC_LOG"
exit 3
EOF
  out="$(_desk_spawn 2>&1)" && fail "$out"
  [[ "$out" == *"ownership UNKNOWN"* ]]
  ! grep -Eq '^(run|kill|rm|send|keys) ' "$DESK_HC_LOG"`);
});

it("a trail spawn reads and comments through bercail job, never bd, and refuses a beads issue on a trail target or a closed trail", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture trail-spawn
  mkdir -p "$DESK_REPO/.beads"
  # bercail job knows trail 8 (open) and 9 (closed); comments go to a log.
  cat >"$BATS_TEST_TMPDIR/no-bercail" <<'EOF'
#!/usr/bin/env bash
case "$1 $2 $3" in
  "job show trail:8") echo '{"id":"trail:8","title":"Measure the cold start","status":"open"}' ;;
  "job show trail:9") echo '{"id":"trail:9","title":"Done","status":"closed"}' ;;
  "job comment trail:8") printf '%s\t%s\n' "$3" "$(cat)" >>"$JOB_COMMENTS" ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$BATS_TEST_TMPDIR/no-bercail"
  export JOB_COMMENTS="$BATS_TEST_TMPDIR/job-comments"
  out="$(ISSUE=trail:8 _desk_spawn 2>"$BATS_TEST_TMPDIR/trail.err")" || fail "trail spawn: $out $(cat "$BATS_TEST_TMPDIR/trail.err")"
  jq -e '.issue == "trail:8" and .target == "trail:8" and .issue_title == "Measure the cold start"' <<<"$out" >/dev/null || fail "json: $out"
  jq -e 'index("bercail.issue=trail:8") and any(.[]; startswith("Your job is trail:8: Measure the cold start. Run ${"`bercail job show trail:8`"}"))' \
    "$DESK_ARGV" >/dev/null || fail "hc run: $(cat "$DESK_ARGV")"
  grep -q $'^trail:8\tbercail handoff: .*post your final report on this trail with bercail job comment trail:8 (the report on stdin)' "$JOB_COMMENTS" \
    || fail "handoff comment: $(cat "$JOB_COMMENTS")"
  [[ ! -s "$BD_COMMENTS" && ! -e "$DESK_REPO.feat/.beads/redirect" ]] || fail "bd was used for a trail"
  out="$(_desk_spawn --branch other --target trail:8 2>&1)" && fail "a beads issue took a trail target: $out"
  [[ "$out" == *"--target trail:8 is a trail: pass --issue trail:8"* ]] || fail "mixed: $out"
  out="$(ISSUE=trail:9 _desk_spawn --branch closed-trail 2>&1)" && fail "a closed trail took a desk: $out"
  [[ "$out" == *"job trail:9 not found or closed (bercail job show trail:9)"* ]] || fail "closed: $out"
  out="$(handoff_run_headless bstack "$DESK_REPO" trail:8 "" 1 "" 2>&1)" && fail "headless took a trail: $out"
  [[ "$out" == *"headless stages take a beads issue; start a desk for trail:8 with --branch"* ]] || fail "headless: $out"`);
});

it("an adoption starts a fresh desk in the existing worktree and records its reason", async () => {
  await handoff(String.raw`
  local out existing session
  _desk_fixture adopt
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat"
  existing="$(cd "$DESK_REPO.feat" && pwd -P)"
  mkdir -p "$DESK_STATE/bercail"
  jq -nc --arg p "$existing" --arg i "$ISSUE" '{path:$p,branch:"feat",issue:$i,desk:"t130",space:"sp-old"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  out="$(_desk_spawn --adopt-reason 'desk t130 exited; Simon asked to update the PR' 2>&1)" && fail "$out"
  [[ "$out" == *"shep task dispatch"* ]] || fail "raw adoption must go through dispatch: $out"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn 2>&1)" && fail "$out"
  [[ "$out" == *"already has a handoff"* ]] || fail "no reason, no adoption: $out"
  echo draft >"$existing/draft.txt"
  git -C "$existing" add draft.txt
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --adopt-reason 'desk t130 exited; Simon asked to update the PR' 2>"$BATS_TEST_TMPDIR/adopt.err")" \
    || fail "adoption failed: $out $(cat "$BATS_TEST_TMPDIR/adopt.err")"
  ! grep -q '^wt ' "$DESK_HERDR_LOG" || fail "adoption must not create a worktree: $(cat "$DESK_HERDR_LOG")"
  session="$(jq -r .session <<<"$out")"
  jq -e --arg p "$existing" '.ok and .path == $p and .branch == "feat" and .desk == "t9" and (.adoptReason | contains("t130 exited"))' <<<"$out" >/dev/null \
    || fail "adoption json: $out"
  [[ "$session" =~ ^[0-9a-f-]{36}$ ]] || fail "adoption needs its own new session: $session"
  tail -1 "$DESK_STATE/bercail/handoffs.jsonl" | jq -e '.adoptReason | contains("t130 exited")' >/dev/null \
    || fail "handoffs.jsonl: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  grep -q 'Adopted: desk t130 exited; Simon asked to update the PR' "$BD_COMMENTS" \
    || fail "the reason must be on the issue: $(cat "$BD_COMMENTS")"
  staged='The checkout holds a staged change the person has not reviewed. Name it in your first report, and leave those files staged as they are unless the person asks.'
  grep -qF "$staged" "$BD_COMMENTS" || fail "the staged change must be named on the issue: $(cat "$BD_COMMENTS")"
  # The comment is best effort, so the desk's first prompt says it too.
  jq -e --arg s "$staged" '.[-1] | startswith("Your job is beads issue") and endswith($s)' "$DESK_ARGV" >/dev/null \
    || fail "the staged change must be in the desk's prompt: $(cat "$DESK_ARGV")"
  [[ "$(git -C "$existing" diff --cached --name-only)" == draft.txt ]] || fail "the staged change must stay staged"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --adopt-reason x --branch nope 2>&1)" && fail "$out"
  [[ "$out" == *"no existing worktree"* ]] || fail "adoption needs an existing checkout: $out"`);
});

it("an adoption's first prompt names the gone desk's session file to read, while it is readable", async () => {
  await handoff(String.raw`
  local out existing file read
  _desk_fixture adopt-session
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat"
  existing="$(cd "$DESK_REPO.feat" && pwd -P)"
  mkdir -p "$DESK_STATE/bercail"
  jq -nc --arg p "$existing" --arg i "$ISSUE" '{path:$p,branch:"feat",issue:$i,desk:"t130",space:"sp-old"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  file="$BATS_TEST_TMPDIR/t130.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --adopt-session "$file" 2>&1)" && fail "$out"
  [[ "$out" == *"--adopt-session comes with --adopt-reason"* ]] || fail "no adoption, no gone desk's session: $out"
  # The recorded file is gone: the prompt names nothing to read.
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --adopt-session "$file" --adopt-reason 'desk t130 is gone' 2>"$BATS_TEST_TMPDIR/adopt.err")" \
    || fail "adoption failed: $out $(cat "$BATS_TEST_TMPDIR/adopt.err")"
  jq -e --arg f "$file" '.[-1] | startswith("Your job is beads issue") and (contains($f) | not)' "$DESK_ARGV" >/dev/null \
    || fail "a gone session file must not be in the prompt: $(cat "$DESK_ARGV")"
  echo '{"type":"session"}' >"$file"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --adopt-session "$file" --adopt-reason 'desk t130 is gone' 2>"$BATS_TEST_TMPDIR/adopt.err")" \
    || fail "adoption failed: $out $(cat "$BATS_TEST_TMPDIR/adopt.err")"
  read="The gone desk's Pi session is $file. Read its tail first (its last turns, and any step it said it would take next), and say in your first report what you found there."
  jq -e --arg r "$read" '.[-1] | startswith("Your job is beads issue") and endswith($r)' "$DESK_ARGV" >/dev/null \
    || fail "the session file must be in the desk's prompt: $(cat "$DESK_ARGV")"`);
});

it("a new desk branch starts on origin's trunk when the base moved, with no upstream", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture moved
  _desk_moved_origin moved
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/moved.err")" || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/moved.err")"
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$MOVED" ]] \
    || fail "the desk must start on the fetched base $MOVED: $(cat "$DESK_HERDR_LOG")"
  jq -e --arg h "$MOVED" '.base == $h and .cut == $h and (has("parent") | not)' "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null \
    || fail "missing default cut at origin: $out"
  [[ -z "$(git -C "$DESK_REPO" config --get branch.feat.merge)" ]] || fail "the desk branch must not track the trunk"`);
});

it("a new desk branch stays on a local trunk that has commits origin lacks", async () => {
  await handoff(String.raw`
  local out mine trunk
  _desk_fixture moved-local
  _desk_moved_origin moved-local
  trunk="$(git -C "$DESK_REPO" symbolic-ref --short HEAD)"
  git -C "$DESK_REPO" commit -q --allow-empty -m 'merged here, not pushed'
  mine="$(git -C "$DESK_REPO" rev-parse "$trunk")"
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/moved-local.err")" || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/moved-local.err")"
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$mine" ]] || fail "the desk must keep the local trunk's unpushed work"
  jq -e --arg h "$mine" '.base == $h and .cut == $h and (has("parent") | not)' <<<"$out" >/dev/null \
    || fail "missing local default cut: $out"`);
});

it("--existing-branch checks out a PR branch at origin's head and fast-forwards a stale local branch", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture existing
  _desk_origin existing
  _desk_project_hook
  out="$(_desk_spawn --existing-branch 2>"$BATS_TEST_TMPDIR/existing.err")" \
    || fail "existing-branch spawn failed: $out $(cat "$BATS_TEST_TMPDIR/existing.err")"
  grep -q '^wt switch feat --no-cd --no-hooks$' "$DESK_HERDR_LOG" || fail "wt switch, never --create: $(cat "$DESK_HERDR_LOG")"
  grep -qxF "wt -C $(cd "$DESK_REPO.feat" && pwd -P) step copy-ignored" "$DESK_HERDR_LOG" \
    || fail "a PR's new checkout gets the copy too: $(cat "$DESK_HERDR_LOG")"
  grep -qxF "wt -C $(cd "$DESK_REPO.feat" && pwd -P) hook pre-start --foreground project:" "$DESK_HERDR_LOG" \
    || fail "and the project's hooks, with no base, as wt switch gives none: $(cat "$DESK_HERDR_LOG")"
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$PR_HEAD" ]] || fail "the desk starts at origin's head $PR_HEAD"
  jq -e '.ok and .branch == "feat" and .desk == "t9" and ([has("base", "parent", "cut")] | any | not)' <<<"$out" >/dev/null || fail "$out"`);
});

it("a --branch spawn skips wt's hooks, then copies, runs the project's pre-start and opens the space, in order", async () => {
  await handoff(String.raw`
  local out sib copy hook space trunk
  _desk_fixture setup-order
  _desk_project_hook
  trunk="$(git -C "$DESK_REPO" symbolic-ref --short HEAD)"
  printf 'node_modules/\n.bercail/\n.beads/store/\n' >"$DESK_REPO/.gitignore"
  git -C "$DESK_REPO" add .gitignore
  git -C "$DESK_REPO" commit -qm ignores
  mkdir -p "$DESK_REPO/node_modules" "$DESK_REPO/.bercail" "$DESK_REPO/.beads/store"
  echo dep >"$DESK_REPO/node_modules/dep"
  echo report >"$DESK_REPO/.bercail/report.md"
  echo db >"$DESK_REPO/.beads/store/db"
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/setup-order.err")" || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/setup-order.err")"
  sib="$(cd "$DESK_REPO.feat" && pwd -P)"
  grep -qx 'wt switch --create feat --no-cd --no-hooks' "$DESK_HERDR_LOG" \
    || fail "the switch runs no hook, so no background space: $(cat "$DESK_HERDR_LOG")"
  copy="$(grep -nxF "wt -C $sib step copy-ignored" "$DESK_HERDR_LOG" | cut -d: -f1 || true)"
  hook="$(grep -nxF "wt -C $sib hook pre-start --foreground project: --var base=$trunk --var base_worktree_path=$DESK_REPO" "$DESK_HERDR_LOG" | cut -d: -f1 || true)"
  space="$(grep -nF -- "herdr-app do space.new --name Feat_Setup-order --folder $sib" "$DESK_HERDR_LOG" | cut -d: -f1 || true)"
  [[ -n "$copy" && -n "$hook" && -n "$space" && "$copy" -lt "$hook" && "$hook" -lt "$space" ]] \
    || fail "copy, then the project's hooks with wt switch's base, then the space: $(cat "$DESK_HERDR_LOG")"
  [[ -f "$sib/node_modules/dep" ]] || fail "the copy brings node_modules"
  [[ ! -e "$sib/.bercail/report.md" && ! -e "$sib/.beads/store" ]] || fail "the main checkout's state stays out of the desk's checkout"
  jq -e '.ok and .desk == "t9"' <<<"$out" >/dev/null || fail "$out"`);
});

it("a --branch spawn in a repo with no project pre-start hooks starts the desk and runs none", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture no-project-hooks
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/no-project-hooks.err")" \
    || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/no-project-hooks.err")"
  ! grep -q 'hook pre-start' "$DESK_HERDR_LOG" || fail "no project hook to run: $(cat "$DESK_HERDR_LOG")"
  jq -e '.ok and .agent_started and .desk == "t9"' <<<"$out" >/dev/null || fail "$out"`);
});

it("a --branch spawn refuses unapproved project pre-start hooks and keeps no worktree, branch or space", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture unapproved
  export DESK_APPROVALS="$BATS_TEST_TMPDIR/unapproved.json"
  printf '%s\n' '{"state":"approval_required","commands":[{"phase":"pre-start","name":"deps","template":"npm ci","approved":false}]}' >"$DESK_APPROVALS"
  out="$(_desk_spawn 2>&1)" && fail "an unapproved hook must stop the spawn: $out"
  [[ "$out" == *"wt config approvals add"* ]] || fail "name the fix: $out"
  [[ ! -d "$DESK_REPO.feat" ]] || fail "no worktree"
  ! git -C "$DESK_REPO" show-ref --verify --quiet refs/heads/feat || fail "no branch"
  ! grep -q 'space.new' "$DESK_HERDR_LOG" || fail "no space: $(cat "$DESK_HERDR_LOG")"
  ! grep -q '^run ' "$DESK_HC_LOG" || fail "no desk: $(cat "$DESK_HC_LOG")"`);
});

it("a failed copy or project hook stops a --branch spawn before any space or desk", async () => {
  await handoff(String.raw`
  local out how
  for how in copy hook; do
    _desk_fixture "setup-fails-$how"
    _desk_project_hook
    out="$(DESK_WT_FAIL="$how" _desk_spawn 2>&1)" && fail "a failed $how must stop the spawn: $out"
    ! grep -q 'space.new' "$DESK_HERDR_LOG" || fail "$how: no space: $(cat "$DESK_HERDR_LOG")"
    ! grep -q '^run ' "$DESK_HC_LOG" || fail "$how: no desk: $(cat "$DESK_HC_LOG")"
  done`);
});

it("a failed copy or project hook shows its error and the exact command that reruns it", async () => {
  await handoff(String.raw`
  local out sib trunk
  _desk_fixture rerun-copy
  out="$(DESK_WT_FAIL=copy _desk_spawn 2>&1)" && fail "a failed copy must stop the spawn: $out"
  sib="$(cd "$DESK_REPO.feat" && pwd -P)"
  local want
  printf -v want '%q ' wt -C "$sib" step copy-ignored
  [[ "$out" == *"Rerun it: ${"${want% }"}"* ]] || fail "name the copy's rerun: $out"
  _desk_fixture rerun-hook
  _desk_project_hook
  trunk="$(git -C "$DESK_REPO" symbolic-ref --short HEAD)"
  out="$(DESK_WT_FAIL=hook _desk_spawn 2>&1)" && fail "a failed hook must stop the spawn: $out"
  sib="$(cd "$DESK_REPO.feat" && pwd -P)"
  [[ "$out" == *"deps: npm ci exited 1"* ]] || fail "the hook's own error shows: $out"
  printf -v want '%q ' wt -C "$sib" hook pre-start --foreground project: --var "base=$trunk" --var "base_worktree_path=$DESK_REPO"
  [[ "$out" == *"Rerun them: ${"${want% }"}"* ]] \
    || fail "name the project hooks' rerun, with wt switch's vars: $out"`);
});

it("--existing-branch refuses a local branch with commits origin lacks, or one already checked out", async () => {
  await handoff(String.raw`
  local out mine
  _desk_fixture existing-refused
  _desk_origin existing-refused
  mine="$(git -C "$DESK_REPO" commit-tree 'HEAD^{tree}' -p feat -m 'local only')"
  git -C "$DESK_REPO" update-ref refs/heads/feat "$mine"
  out="$(_desk_spawn --existing-branch 2>&1)" && fail "$out"
  [[ "$out" == *"has commits origin/feat"*"lacks"* ]] || fail "$out"
  [[ "$(git -C "$DESK_REPO" rev-parse feat)" == "$mine" ]] || fail "the local commits must stay"
  git -C "$DESK_REPO" update-ref refs/heads/feat "$PR_HEAD"
  git -C "$DESK_REPO" worktree add -q "$DESK_REPO.elsewhere" feat
  out="$(_desk_spawn --existing-branch 2>&1)" && fail "$out"
  [[ "$out" == *"already checked out at"* ]] || fail "$out"
  out="$(_desk_spawn --existing-branch --base master 2>&1)" && fail "$out"
  [[ "$out" == *"no --base"* ]] || fail "$out"
  ! grep -q '^wt switch' "$DESK_HERDR_LOG" || fail "no worktree after a refusal: $(cat "$DESK_HERDR_LOG")"`);
});

it("--existing-branch from dispatch on a job's own target checks out its local branch as it is, never origin's", async () => {
  await handoff(String.raw`
  local out mine
  _desk_fixture existing-local
  _desk_origin existing-local
  mine="$(git -C "$DESK_REPO" rev-parse feat)"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --existing-branch 2>"$BATS_TEST_TMPDIR/existing-local.err")" \
    || fail "existing-branch spawn failed: $out $(cat "$BATS_TEST_TMPDIR/existing-local.err")"
  grep -q '^wt switch feat --no-cd --no-hooks$' "$DESK_HERDR_LOG" || fail "wt switch, never --create: $(cat "$DESK_HERDR_LOG")"
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$mine" ]] || fail "the desk starts where the local branch is, not at origin's $PR_HEAD"
  [[ "$(git -C "$DESK_REPO" rev-parse feat)" == "$mine" ]] || fail "the local branch is not moved"`);
});

it("for dispatch, a handoff whose checkout bercail cleanup retired after it no longer holds the job", async () => {
  await handoff(String.raw`
  local out old
  _desk_fixture retired
  mkdir -p "$DESK_STATE/bercail"
  old="$BATS_TEST_TMPDIR/retired.old"
  jq -nc --arg p "$old" --arg i "$ISSUE" --arg r "$(cd "$DESK_REPO" && pwd -P)" \
    '{at:"2026-11-20T10:00:00Z",path:$p,branch:"old",issue:$i,desk:"t130",target:"task:\($i)",repo:$r}' \
    >"$DESK_STATE/bercail/handoffs.jsonl"
  # One before the handoff is of an earlier checkout; one in its second cannot say which came first.
  jq -nc --arg p "$old" '{v:1,at:"2026-11-19T10:00:00Z",path:$p,branch:"old"}, {v:1,at:"2026-11-20T10:00:00Z",path:$p,branch:"old"}' \
    >"$DESK_STATE/bercail/retired.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn 2>&1)" && fail "a retirement before the handoff let it go: $out"
  [[ "$out" == *"original task already has a handoff"* ]] || fail "$out"
  printf '{"path":\n' >>"$DESK_STATE/bercail/retired.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn 2>&1)" && fail "a malformed retired.jsonl let it go: $out"
  [[ "$out" == *"retired.jsonl has a malformed line"* ]] || fail "$out"
  sed -i '$d' "$DESK_STATE/bercail/retired.jsonl"
  jq -nc --arg p "$old" '{v:1,at:"2026-11-21T10:00:00Z",path:$p,branch:"old"}' >>"$DESK_STATE/bercail/retired.jsonl"
  # Only dispatch has checked that the retired handoff's desk is not still live.
  out="$(_desk_spawn 2>&1)" && fail "a spawn outside dispatch went past a retired handoff: $out"
  [[ "$out" == *"original task already has a handoff"* ]] || fail "$out"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn 2>"$BATS_TEST_TMPDIR/retired.err")" || fail "retired spawn failed: $out $(cat "$BATS_TEST_TMPDIR/retired.err")"
  jq -e '.ok and .branch == "feat"' <<<"$out" >/dev/null || fail "$out"`);
});

it("stage autopilot --branch starts an autopilot desk, only on an existing PR branch", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture autopilot-desk
  _desk_origin autopilot-desk
  out="$(_desk_spawn --stage autopilot 2>&1)" && fail "$out"
  [[ "$out" == *"--target pr:N and --existing-branch"* ]] || fail "$out"
  out="$(_desk_spawn --stage autopilot --target pr:5 --existing-branch 2>"$BATS_TEST_TMPDIR/autopilot.err")" \
    || fail "autopilot desk failed: $out $(cat "$BATS_TEST_TMPDIR/autopilot.err")"
  jq -e '.ok and .stage == "autopilot" and .target == "pr:5"' <<<"$out" >/dev/null || fail "$out"
  jq -e 'index("--role") as $i | $i != null and .[$i + 1] == "autopilot"' "$DESK_ARGV" >/dev/null \
    || fail "the desk runs as autopilot: $(cat "$DESK_ARGV")"
  grep -q 'Drive the PR to green with the autopilot skill' "$BD_COMMENTS" || fail "$(cat "$BD_COMMENTS")"`);
});

it("--reuse-worktree finishes a partial creation in its clean worktree, only from dispatch, in a space closed or holding only an idle shell", async () => {
  await handoff(String.raw`
  local out existing
  _desk_fixture reuse
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat"
  existing="$(cd "$DESK_REPO.feat" && pwd -P)"
  out="$(_desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  [[ "$out" == *"shep task dispatch"* ]] || fail "raw reuse must go through dispatch: $out"
  echo edit >"$DESK_REPO.feat/new.txt"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  [[ "$out" == *"has changes"* ]] || fail "$out"
  rm "$DESK_REPO.feat/new.txt"
  mkdir -p "$DESK_STATE/bercail"
  jq -nc --arg p "$existing" --arg i "$ISSUE" '{ok:false,agent_started:true,path:$p,branch:"feat",issue:$i,desk:"t130",space:"sp-old"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  [[ "$out" == *"already has a handoff"* ]] || fail "a spawn that started a desk is not finished again: $out"
  # The line of a spawn that ended partial names no desk and says no agent started.
  jq -nc --arg p "$existing" --arg i "$ISSUE" '{ok:false,agent_started:false,path:$p,branch:"feat",issue:$i,space:"sp-old",session:"s-pinned"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --branch other 2>&1)" && fail "$out"
  [[ "$out" == *"already has a handoff"* ]] || fail "only a finish in the partial line's worktree goes past it: $out"
  export DESK_HC_LS="$BATS_TEST_TMPDIR/live.json"
  # The space holds a desk, or a Shell running something: either may be a desk to come.
  printf '{"terminals":[{"address":"t130","state":"live","labels":{"bercail.role":"agent","bercail.space":"sp-old"}}]}\n' >"$DESK_HC_LS"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  [[ "$out" == *"already has a handoff"* ]] || fail "a desk may still come up in the open space: $out"
  local shell foreground line
  shell='{"address":"t131","state":"live","pid":4100,"labels":{"herdr.space":"sp-old"},"foreground":{"name":"bash","pid":4100,"argv":["/usr/bin/bash"]}}'
  for foreground in '{"name":"vim","pid":4101,"argv":["vim"]}' '{"name":"bash","pid":4100,"argv":["bash","-c","sleep 10; exec pi"]}' '{"name":"bash","argv":["bash"]}'; do
    jq -nc --argjson t "$shell" --argjson f "$foreground" '{terminals: [$t | .foreground = $f | if $f.pid then . else del(.pid) end]}' >"$DESK_HC_LS"
    out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
    [[ "$out" == *"already has a handoff"* ]] || fail "a Shell running $foreground keeps the space open: $out"
  done
  # Two partial lines whose spaces each hold only a Shell: one desk cannot fill both.
  line="$(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  jq -c '.space = "sp-other"' <<<"$line" >>"$DESK_STATE/bercail/handoffs.jsonl"
  jq -nc --argjson t "$shell" '{terminals: [$t, ($t | .address = "t132" | .labels["herdr.space"] = "sp-other")]}' >"$DESK_HC_LS"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  [[ "$out" == *"already has a handoff"* ]] || fail "two open spaces, one desk: $out"
  sed -i '$d' "$DESK_STATE/bercail/handoffs.jsonl"
  # Only its Shell at the prompt, which moved to another folder: the desk starts
  # there, under it, in no other space. One that fails there leaves that space on its line.
  jq -nc --argjson t "$shell" '{terminals: [$t]}' >"$DESK_HC_LS"
  export DESK_APP_SPACES='[{"id":"sp-old","name":"Lbl","folder":"/moved","tabs":[{"terminals":[{"terminal":"t131"}]}]}]'
  out="$(DESK_HC_RUN_FAIL=1 BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>&1)" && fail "$out"
  tail -n1 "$DESK_STATE/bercail/handoffs.jsonl" | jq -e '.ok == false and .agent_started == false and .space == "sp-old"' >/dev/null \
    || fail "the next retry needs the space: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>"$BATS_TEST_TMPDIR/reuse.err")" \
    || fail "reuse failed: $out $(cat "$BATS_TEST_TMPDIR/reuse.err")"
  jq -e --arg p "$existing" '.ok and .path == $p and .space == "sp-old" and .desk == "t9"' <<<"$out" >/dev/null || fail "$out"
  jq -e 'index("--parent") as $i | .[$i + 1] == "t131" and index("bercail.space=sp-old")' "$DESK_ARGV" >/dev/null \
    || fail "the desk starts under the space's Shell: $(cat "$DESK_ARGV")"
  ! grep -qF -- "--folder $existing " "$DESK_HERDR_LOG" || fail "a finish in an open space opens no other: $(cat "$DESK_HERDR_LOG")"
  unset DESK_APP_SPACES
  # Its space closed: the desk starts in the checkout's space.
  jq -nc --arg p "$existing" --arg i "$ISSUE" '{ok:false,agent_started:false,path:$p,branch:"feat",issue:$i,space:"sp-old",session:"s-pinned"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  printf '{"terminals":[]}\n' >"$DESK_HC_LS"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree 2>"$BATS_TEST_TMPDIR/reuse.err")" \
    || fail "reuse failed: $out $(cat "$BATS_TEST_TMPDIR/reuse.err")"
  jq -e --arg p "$existing" '.ok and .path == $p and .space == "sp1" and .desk == "t9"' <<<"$out" >/dev/null || fail "$out"
  ! grep -q '^wt ' "$DESK_HERDR_LOG" || fail "a finish makes no worktree: $(cat "$DESK_HERDR_LOG")"`);
});

const stackedRetry = String.raw`
  local pin out log="$BATS_TEST_TMPDIR/track.log" trunk
  _desk_fixture stacked
  trunk="$(git -C "$DESK_REPO" branch --show-current)"
  git -C "$DESK_REPO" switch -qc fix
  echo fix >>"$DESK_REPO/file.txt"
  git -C "$DESK_REPO" commit -qam parent
  pin="$(git -C "$DESK_REPO" rev-parse HEAD)"
  git -C "$DESK_REPO" switch -q "$trunk"
  export BERCAIL_TASK_RESERVED=1 BERCAIL_CONFIG="$BATS_TEST_TMPDIR/config.toml"
  graphite_auto_init "$DESK_REPO"
  export FAKE_BD_KNOWN="$ISSUE app-1"
  retry() { _desk_spawn --reuse-worktree --base fix --base-head "$pin" --base-task app-1; }
`;

it("stacked retry with no creation record does not invent a cut from the pin", async () => {
  await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "origin"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  _fake_logger "$DESK_BIN" origin "$log"
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" fix
  git -C "$DESK_REPO" reflog expire --expire=all refs/heads/feat
  out="$(retry)" || fail "retry: $out"
  jq -e '.ok and .parent == "fix" and (has("cut") | not)' <<<"$out" >/dev/null || fail "invented cut: $out"`);
});

it.each(["desk", "copy", "moved"])("stacked retry keeps the partial checkout's actual cut: %s", async (failure) => {
  await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "origin"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  _fake_logger "$DESK_BIN" origin "$log"
  git -C "$DESK_REPO" switch -q fix
  echo more >>"$DESK_REPO/file.txt"
  git -C "$DESK_REPO" commit -qam more
  local actual
  actual="$(git -C "$DESK_REPO" rev-parse HEAD)"
  git -C "$DESK_REPO" switch -q "$trunk"
  ${failure === "desk" ? "DESK_HC_RUN_FAIL=1" : "DESK_WT_FAIL=copy"} _desk_spawn --base fix && fail "expected partial creation"
  if [[ ${failure} != moved ]]; then git -C "$DESK_REPO" branch -f fix "$pin"; fi
  out="$(retry)" || fail "retry: $out"
  jq -es --arg h "$actual" '.[-1].ok and all(.[]; .cut == $h and .parent == "fix")' \
    "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null || fail "retry changed the cut: $out"
  if [[ ${failure} == moved ]]; then
    jq -e '.warning | contains("fix")' <<<"$out" >/dev/null || fail "no tracking warning: $out"
  fi
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$actual" ]] || fail "moved the child"`);
});

for (const backend of ["gt", "origin"]) {
  it.each([false, true])(`stacked retry restores only missing ${backend} tracking (tracked: %s)`, async (tracked) => {
    await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "${backend}"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  local want tip
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" fix
  git -C "$DESK_REPO.feat" commit -qm child --allow-empty
  tip="$(git -C "$DESK_REPO.feat" rev-parse HEAD)"
  if [[ ${backend} == gt ]]; then
    _fake_gt "$DESK_BIN" "$log" 'case "$args" in *" parent "*) exit ${tracked ? 0 : 1} ;; esac'
    want="--cwd $DESK_REPO.feat track --parent fix --no-interactive"
  else
    _fake_logger "$DESK_BIN" origin "$log"
    if ${tracked}; then git -C "$DESK_REPO" config branch.feat.origin-parent fix; fi
    want="$DESK_REPO.feat stack track feat --onto fix --json"
  fi
  out="$(retry)" || fail "stacked retry failed: $out"
  jq -e --arg pin "$pin" '.ok and .base == "fix" and .parent == "fix" and .cut == $pin' \
    "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null || fail "$out"
  [[ "$(git -C "$DESK_REPO.feat" rev-parse HEAD)" == "$tip" ]] || fail "moved the child"
  if ${tracked}; then want=""; fi
  [[ "$(grep ' track ' "$log")" == "$want" ]] || fail "unexpected ${backend} tracking: $(cat "$log")"`);
  });
}

it.each(["deleted", "landed", "on origin", "on Graphite trunk", "squashed", "not held"])(
  "stacked retry warns without tracking on trunk: parent %s",
  async (state) => {
    await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "gt"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  _fake_gt "$DESK_BIN" "$log" 'exit 1'
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" ${state === "not held" ? "HEAD" : "fix"}
  case "${state}" in
    deleted) git -C "$DESK_REPO" update-ref -d refs/heads/fix ;;
    squashed)
      git -C "$DESK_REPO" merge -q --squash fix
      echo extra >"$DESK_REPO/other"
      git -C "$DESK_REPO" add other
      git -C "$DESK_REPO" commit -qm squashed ;;
    landed) git -C "$DESK_REPO" merge -q --ff-only fix ;;
    "on origin") git -C "$DESK_REPO" update-ref "refs/remotes/origin/$trunk" "$pin" ;;
    "on Graphite trunk")
      git -C "$DESK_REPO" update-ref "refs/remotes/origin/$trunk" HEAD
      git -C "$DESK_REPO" symbolic-ref refs/remotes/origin/HEAD "refs/remotes/origin/$trunk"
      git -C "$DESK_REPO" branch develop "$pin"
      printf '{"trunk":"develop"}\n' >"$(git_dir "$DESK_REPO")/.graphite_repo_config" ;;
  esac
  out="$(retry)" || fail "stacked retry failed: $out"
  jq -e '.ok and (.warning | contains("fix")) and ([has("base", "parent", "cut")] | any | not)' <<<"$out" >/dev/null || fail "$out"
  [[ ! -s "$log" ]] || fail "gt must not track on a stale parent or trunk: $(cat "$log")"`);
  },
);

it("stacked retry honors a recorded squash landing after a later edit on trunk", async () => {
  await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "gh"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  _fake_logger "$DESK_BIN" gh "$log"
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" fix
  git -C "$DESK_REPO" merge -q --squash fix
  git -C "$DESK_REPO" commit -qm squashed
  export LANDING="Landed on $trunk as $(git -C "$DESK_REPO" rev-parse --short HEAD)"
  echo changed >"$DESK_REPO/file.txt"
  git -C "$DESK_REPO" commit -qam changed
  mv "$HANDOFF_BD_BIN" "$HANDOFF_BD_BIN.orig"
  cat >"$HANDOFF_BD_BIN" <<'BD'
#!/usr/bin/env bash
[[ "$1 $2" == 'show app-1' ]] || exec "$0.orig" "$@"
jq -nc --arg reason "$LANDING" '[{id:"app-1",status:"closed",close_reason:$reason}]'
BD
  chmod +x "$HANDOFF_BD_BIN"
  out="$(retry)" || fail "stacked retry failed: $out"
  jq -e '.ok and (.warning | contains("fix")) and ([has("base", "parent", "cut")] | any | not)' <<<"$out" >/dev/null || fail "$out"
  [[ ! -s "$log" ]] || fail "gh tracked a landed parent: $(cat "$log")"`);
});

it("--reuse-worktree leaves a PR branch's stack alone, and still tracks a task branch", async () => {
  await handoff(String.raw`
  local log="$BATS_TEST_TMPDIR/reuse-gt.log" config="$BATS_TEST_TMPDIR/reuse-gt.toml"
  _desk_fixture reuse-gt
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat"
  graphite_auto_init "$DESK_REPO"
  printf '[git]\n"%s" = "gt"\n' "$(cd "$DESK_REPO" && pwd -P)" >"$config"
  _fake_gt "$DESK_BIN" "$log" 'exit 0'
  BERCAIL_CONFIG="$config" BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree --target pr:5 >/dev/null 2>&1 \
    || fail "reuse on a PR branch failed"
  [[ ! -s "$log" ]] || fail "bercail never tracks a PR's branch: $(cat "$log")"
  rm "$DESK_STATE/bercail/handoffs.jsonl"
  BERCAIL_CONFIG="$config" BERCAIL_TASK_RESERVED=1 _desk_spawn --reuse-worktree >/dev/null 2>&1 \
    || fail "reuse on a task branch failed"
  grep -q ' parent ' "$log" || fail "a task branch the first spawn may not have tracked is checked: $(cat "$log")"`);
});

it("stacked retry warns instead of tracking on trunk when gt cannot repair the parent", async () => {
  await handoff(String.raw`${stackedRetry}
  printf '[git]\n"%s" = "gt"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" fix
  _fake_gt "$DESK_BIN" "$log" 'case "$args" in
    *" track --parent master "*) exit 0 ;;
    *" branch info "*) echo "untracked branch fix" >&2; exit 1 ;;
    *) exit 1 ;;
  esac'
  out="$(retry)" || fail "stacked retry failed: $out"
  grep -q ' track fix --parent master ' "$log" || fail "expected a repair attempt: $(cat "$log")"
  ! grep -q ' track --parent master ' "$log" || fail "gt moved feat to trunk: $(cat "$log")"
  jq -e '.ok and (.warning | contains("gt") and contains("fix"))' <<<"$out" >/dev/null || fail "$out"`);
});

const ghRetry = String.raw`${stackedRetry}
  printf '[git]\n"%s" = "gh"\n' "$DESK_REPO" >"$BERCAIL_CONFIG"
  git -C "$DESK_REPO" worktree add -qb feat "$DESK_REPO.feat" fix
  _fake_logger "$DESK_BIN" gh "$log"
`;

it.each([
  "",
  "{",
  '{"stacks":[]} {"stacks":[]}',
  '{"stacks":{}}',
  '{"stacks":[{"branches":{}}]}',
  '{"stacks":[{"branches":[{"name":"fix"},{"name":"feat"}]}]}',
  '{"stacks":[{"branches":[{"branch":1}]}]}',
  '{"stacks":[{"branches":[{"branch":""}]}]}',
  '{"stacks":[{"branches":[{"branch":"feat"},{"branch":" "}]}]}',
])("stacked retry warns without writing an unreadable gh catalog: %j", async (catalog) => {
  await handoff(String.raw`${ghRetry}
  printf '%s' '${catalog}' >"$(git_dir "$DESK_REPO")/gh-stack"
  out="$(retry)" || fail "stacked retry failed: $out"
  jq -e '.ok and (.warning | contains("gh") and contains("catalog"))' <<<"$out" >/dev/null || fail "$out"
  [[ ! -s "$log" ]] || fail "gh must not write on an unknown stack: $(cat "$log")"`);
});

it("stacked retry initializes an empty gh catalog once", async () => {
  await handoff(String.raw`${ghRetry}
  printf '%s' '{"stacks":[]}' >"$(git_dir "$DESK_REPO")/gh-stack"
  out="$(retry)" || fail "stacked retry failed: $out"
  jq -e '.ok and (.warning == null)' <<<"$out" >/dev/null || fail "$out"
  [[ "$(cat "$log")" == "$DESK_REPO.feat stack init --base $trunk fix feat" ]] || fail "unexpected gh calls: $(cat "$log")"`);
});

it("--released lets a target go from an issue dispatch saw superseded", async () => {
  await handoff(String.raw`
  local out old
  _desk_fixture released
  _desk_origin released
  git -C "$DESK_REPO" worktree add -qb old "$DESK_REPO.old"
  old="$(cd "$DESK_REPO.old" && pwd -P)"
  mkdir -p "$DESK_STATE/bercail"
  jq -nc --arg p "$old" '{path:$p,branch:"old",issue:"app-old",desk:"t130",target:"pr:5"}' >"$DESK_STATE/bercail/handoffs.jsonl"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --target pr:5 --existing-branch 2>&1)" && fail "$out"
  [[ "$out" == *"logical target already has a handoff"* ]] || fail "$out"
  out="$(_desk_spawn --target pr:5 --existing-branch --released app-old 2>&1)" && fail "$out"
  [[ "$out" == *"shep task dispatch"* ]] || fail "raw --released must go through dispatch: $out"
  out="$(BERCAIL_TASK_RESERVED=1 _desk_spawn --target pr:5 --existing-branch --released app-old 2>"$BATS_TEST_TMPDIR/released.err")" \
    || fail "released spawn failed: $out $(cat "$BATS_TEST_TMPDIR/released.err")"
  jq -e '.ok and .target == "pr:5"' <<<"$out" >/dev/null || fail "$out"`);
});

it("a --branch spawn first opens a plain space on a main checkout with none, and keeps the shown space", async () => {
  await handoff(String.raw`
  local out main first
  _desk_fixture mainspace
  git -C "$DESK_REPO" branch -M trunk
  main="$(cd "$DESK_REPO" && pwd -P)"
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/mainspace.err")" \
    || fail "branch spawn failed: $out $(cat "$BATS_TEST_TMPDIR/mainspace.err")"
  first="$(grep -m1 '^herdr-app do space.new' "$DESK_HERDR_LOG")"
  [[ "$first" == "herdr-app do space.new --name Trunk_Mainspace --folder $main --tab Shell" ]] \
    || fail "the main checkout's space comes before the desk's: $(cat "$DESK_HERDR_LOG")"
  [[ "$(grep -c '^run ' "$DESK_HC_LOG")" -eq 1 ]] && grep -q "^run .*--cwd $main.feat " "$DESK_HC_LOG" \
    || fail "one desk, in the worktree, none on main: $(cat "$DESK_HC_LOG")"
  [[ "$(cat "$DESK_SHOWN")" == sp-keep ]] || fail "the shown space changed to $(cat "$DESK_SHOWN")"`);
});

it("with no window, a --branch spawn makes the main checkout's space, then the desk's, through hc", async () => {
  await handoff(String.raw`
  local out main shells desk
  _desk_headless headless
  git -C "$DESK_REPO" branch -M trunk
  main="$(cd "$DESK_REPO" && pwd -P)"
  out="$(_desk_spawn 2>"$BATS_TEST_TMPDIR/headless.err")" \
    || fail "headless spawn failed: $out $(cat "$BATS_TEST_TMPDIR/headless.err")"
  shells="$(jq -c '[.[] | select(.labels["herdr.space"] != null)]' "$HC_STATE")"
  jq -e --arg m "$main" 'length == 2
    and .[0].cwd == $m and .[0].labels["bercail.space_name"] == "Trunk_Headless"
    and .[1].cwd == ($m + ".feat") and .[1].labels["bercail.space_name"] == "Feat_Headless"' <<<"$shells" >/dev/null \
    || fail "the main checkout's Shell first, then the desk's, each named: $shells"
  desk="$(jq -c '[.[] | select(.labels["bercail.role"] == "agent")]' "$HC_STATE")"
  jq -e --argjson sh "$shells" --arg id "$ISSUE" 'length == 1 and .[0].parent == $sh[1].address
    and .[0].labels["bercail.space"] == $sh[1].labels["herdr.space"] and .[0].labels["bercail.issue"] == $id' <<<"$desk" >/dev/null \
    || fail "one desk, under the worktree's Shell, labelled with its space and issue: $desk"
  jq -e --argjson sh "$shells" --argjson d "$desk" \
    '.agent_started and .space == $sh[1].labels["herdr.space"] and .desk == $d[0].address' <<<"$out" >/dev/null \
    || fail "the spawn JSON names the space and desk: $out"
  if grep -q '^herdr-app do' "$DESK_HERDR_LOG"; then
    fail "no window: no app commands, so no focus change; log=$(cat "$DESK_HERDR_LOG")"
  fi`);
});

it("with no window, a duplicate branch request during a spawn is refused by the lock, whatever mkdir returns", async (ctx) => {
  await handoff(
    String.raw`
  _desk_headless twice
  local a out rc=0 gate="$BATS_TEST_TMPDIR/gate" gq
  # uutils' mkdir (Ubuntu 26.04's) returns 0 when the folder appears during its
  # call. This one always does, so the race CI lost once is every run here.
  printf '#!/usr/bin/env bash\ncommand -p mkdir "$@" 2>/dev/null || [[ -d "${"${!#}"}" ]]\n' >"$DESK_BIN/mkdir"
  # The first spawn's desk waits for $gate (30s at most), lock held; any later desk goes on.
  mv "$DESK_BIN/hc" "$DESK_BIN/hc-core"
  cat >"$DESK_BIN/hc" <<'HC'
#!/usr/bin/env bash
if [[ "$1" == run && " $* " == *" bercail.role=agent "* ]] && (set -C && : >"$GATE.in") 2>/dev/null; then
  for ((i = 0; i < 600; i++)); do [[ ! -e "$GATE" ]] || break; sleep 0.05; done
fi
exec "${"${0%/*}"}/hc-core" "$@"
HC
  chmod +x "$DESK_BIN/mkdir" "$DESK_BIN/hc"
  export GATE="$gate"
  _desk_spawn >"$BATS_TEST_TMPDIR/twice-1.out" 2>&1 &
  a=$!
  printf -v gq '%q' "$gate.in"
  wait_for "[[ -e $gq ]]" || fail "the first spawn never reached its desk: $(cat "$BATS_TEST_TMPDIR/twice-1.out")"
  out="$(_desk_spawn --branch other 2>&1)" || rc=$?
  : >"$gate"
  # Not a bare wait: with BATS_TEST_TIMEOUT set, bats's watchdog is a child too.
  wait "$a" || fail "the first spawn failed: $(cat "$BATS_TEST_TMPDIR/twice-1.out")"
  [[ "$rc" -ne 0 && "$out" == *"visible dispatch lock held"* ]] || fail "the lock did not stop the duplicate: $out"
  jq -e --arg m "$(cd "$DESK_REPO" && pwd -P)" '[.[] | select(.labels["herdr.space"] != null and .cwd == $m)] | length == 1' \
    "$HC_STATE" >/dev/null || fail "one Shell space on the main checkout: $(cat "$HC_STATE")"
  [[ "$(jq '[.[] | select(.labels["bercail.role"] == "agent")] | length' "$HC_STATE")" -eq 1 ]] \
    || fail "one task, one owner: $(cat "$HC_STATE")"
  [[ "$(wc -l <"$DESK_STATE/bercail/handoffs.jsonl")" -eq 1 ]] || fail "one handoff line: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  [[ ! -e "$DESK_REPO/.git/bercail-task.lock" ]] || fail "the first spawn kept its lock"`,
    { needs: [ctx, "flock"] },
  );
});

it("a spawn that set -e stops after it took the lock still releases it", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture stale
  # A helper that fails as it is sourced: an exit by set -e, not handoff_die.
  echo false >>"$DESK_HOME/.config/worktrunk/herdr-layout.sh"
  out="$(_desk_spawn 2>&1)" && fail "the spawn went on: $out"
  [[ ! -e "$DESK_REPO/.git/bercail-task.lock" ]] || fail "the lock stayed, so every later spawn is refused: $out"
  [[ "$out" != *"unbound variable"* ]] || fail "$out"`);
});

it("a raw spawn is refused while dispatch holds the repo's lock folder, and leaves it", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture dispatching
  mkdir "$DESK_REPO/.git/bercail-task.lock"
  out="$(_desk_spawn 2>&1)" && fail "the spawn went on: $out"
  [[ "$out" == *"visible dispatch lock held"* ]] || fail "$out"
  [[ -d "$DESK_REPO/.git/bercail-task.lock" ]] || fail "the spawn removed dispatch's lock"`);
});

// Spawns usually run from a terminal, where job control has a foreground to manage.

it("a hung gt is bounded under a controlling terminal, with no job notices", async (ctx) => {
  await handoff(
    String.raw`
  script -qec true /dev/null >/dev/null 2>&1 || unavailable "no util-linux script for a pty"
  local repo="$BATS_TEST_TMPDIR/tr-pty" bin="$BATS_TEST_TMPDIR/tr-pty-bin" log="$BATS_TEST_TMPDIR/tr-pty.log" run="$BATS_TEST_TMPDIR/tr-pty.sh" out rc=0 q
  _track_fixture "$repo"
  _fake_gt "$bin" "$log" 'sleep 300 & wait'
  cat >"$run" <<EOF
source "$ROOT/skills/handoff/scripts/handoff-spawn"
PATH="$bin:\$PATH" HANDOFF_GT_TIMEOUT=1 handoff_track_graphite "$repo.feat" parent-branch
echo "returned rc=\$?"
EOF
  printf -v q '%q' "$run"
  # A regression here is a hang, so the suite must not wait on it.
  out="$(_git_backend_bounded 20 script -qec "bash $q" /dev/null </dev/null)" || rc=$?
  [[ "$rc" -eq 0 ]] || fail "a hung gt under a terminal held the spawn: rc=$rc $out"
  grep -q 'returned rc=0' <<<"$out" || fail "should return 0: $out"
  grep -q 'did not finish' <<<"$out" || fail "should warn: $out"
  if grep -qE '\[[0-9]+\]\+?[[:space:]]+(Done|Exit|Terminated|Killed)' <<<"$out"; then
    fail "job notices on stderr: $out"
  fi`,
    { needs: [ctx] },
  );
});

it("Ctrl-C during a hung gt kills it and stops the spawn", async (ctx) => {
  await handoff(
    String.raw`
  script -qec true /dev/null >/dev/null 2>&1 || unavailable "no util-linux script for a pty"
  env --default-signal=INT true 2>/dev/null || unavailable "env has no --default-signal (coreutils 8.31+)"
  local repo="$BATS_TEST_TMPDIR/tr-int" bin="$BATS_TEST_TMPDIR/tr-int-bin"
  local log="$BATS_TEST_TMPDIR/tr-int.log" run="$BATS_TEST_TMPDIR/tr-int.sh"
  local pids="$BATS_TEST_TMPDIR/tr-int.pid" carried="$BATS_TEST_TMPDIR/tr-int-carried-on"
  local shellpid="$BATS_TEST_TMPDIR/tr-int.shell" out="$BATS_TEST_TMPDIR/tr-int.out"
  local sent="$BATS_TEST_TMPDIR/tr-int.sent" pid q pq
  _track_fixture "$repo"
  printf -v pq '%q' "$pids"
  _fake_gt "$bin" "$log" "sleep 300 & echo \$! >$pq; wait"
  cat >"$run" <<EOF
echo \$\$ >"$shellpid"
source "$ROOT/skills/handoff/scripts/handoff-spawn"
PATH="$bin:\$PATH" handoff_track_graphite "$repo.feat"
: >"$carried"
EOF
  printf -v q '%q' "$run"
  # Foreground pipe: script only delivers Ctrl-C from a foreground pty.
  # timeout is the hang bound, not the signal. The writer waits on gt's pid.
  # A run started in the background inherits SIGINT ignored, and bash cannot
  # trap a signal ignored on entry: give the spawn SIGINT back.
  _ctrlc_writer "$pids" "$sent" "$shellpid" "$carried" \
    | timeout 90 env --default-signal=INT script -qec "bash $q" /dev/null >"$out" 2>&1 || true
  [[ -s "$pids" ]] || fail "the fake gt never ran: $(cat "$log" 2>/dev/null)"
  pid="$(<"$pids")"
  printf '%s\n' "$pid" >>"$BATS_TEST_TMPDIR/reap"
  if ! _gone "$pid"; then
    kill -KILL "$pid" 2>/dev/null || true
    fail "Ctrl-C left gt running with nothing to bound it"
  fi
  [[ "$(grep -c . "$log")" -eq 1 ]] || fail "Ctrl-C must stop the gt calls: $(cat "$log")"
  [[ ! -e "$carried" ]] || fail "Ctrl-C must stop the spawn"`,
    { needs: [ctx] },
  );
});

it("SIGTERM to the spawn process group also kills gt", async (ctx) => {
  await handoff(
    String.raw`
  need setsid
  local repo="$BATS_TEST_TMPDIR/tr-term" bin="$BATS_TEST_TMPDIR/tr-term-bin" log="$BATS_TEST_TMPDIR/tr-term.log"
  local run="$BATS_TEST_TMPDIR/tr-term.sh" ready="$BATS_TEST_TMPDIR/tr-term.ready" pidfile="$BATS_TEST_TMPDIR/tr-term.pid"
  local runner group pid pq
  _track_fixture "$repo"
  printf -v pq '%q' "$pidfile"
  _fake_gt "$bin" "$log" "echo \$\$ >$pq; exec sleep 300"
  cat >"$run" <<EOF
source "$ROOT/skills/handoff/scripts/handoff-spawn"
echo \$\$ >"$ready"
PATH="$bin:\$PATH" HANDOFF_GT_TIMEOUT=1 handoff_track_graphite "$repo.feat"
EOF
  # The caller and watchdog share this new group; gt has its own.
  setsid bash "$run" >"$BATS_TEST_TMPDIR/tr-term.out" 2>&1 &
  runner=$!
  printf '%s\n' "$runner" >>"$BATS_TEST_TMPDIR/reap"
  # The ready file and gt's pid are the signal. A short poll flakes when the machine is busy.
  if ! wait_for '[[ -s "$ready" && -s "$pidfile" ]]'; then
    kill -TERM "$runner" 2>/dev/null || true
    wait "$runner" 2>/dev/null || true
    fail "the SIGTERM fixture did not start: $(cat "$BATS_TEST_TMPDIR/tr-term.out")"
  fi
  group="$(<"$ready")"
  pid="$(<"$pidfile")"
  printf '%s\n' "$pid" >>"$BATS_TEST_TMPDIR/reap"
  kill -TERM -- "-$group"
  wait "$runner" 2>/dev/null || true
  if ! wait_for '_gone "$pid"'; then
    kill -KILL -- "-$pid" 2>/dev/null || true
    fail "SIGTERM killed the watchdog but left gt running"
  fi`,
    { needs: [ctx] },
  );
});

it("a --branch --model desk runs the lead on that model, labelled and logged", async () => {
  await handoff(String.raw`
  local out lead
  _desk_fixture model-branch
  _pi_lists_models
  out="$(_desk_spawn --model claude-bridge/fable 2>"$BATS_TEST_TMPDIR/model-branch.err")" \
    || fail "spawn failed: $out $(cat "$BATS_TEST_TMPDIR/model-branch.err")"
  lead="$HANDOFF_PI_PROFILE/lead.json"
  jq -e --arg e "$(jq -r '.[6]' "$lead")" '.[0:3] == ["--offline", "--list-models", "--no-extensions"]
    and index(["-e", "npm:pi-claude-bridge@0.12.0"]) and index(["-e", $e]) and (index("--model") | not)' \
    "$PI_LIST_LOG" >/dev/null || fail "Pi lists models with the lead's extensions: $(cat "$PI_LIST_LOG")"
  printf '%s' "$out" | jq -e '.model == "claude-bridge/fable:high" and .agent_started == true' >/dev/null \
    || fail "no thinking level takes the lead's: $out"
  jq -e '.model == "claude-bridge/fable:high"' "$DESK_STATE/bercail/handoffs.jsonl" >/dev/null \
    || fail "handoffs.jsonl: $(cat "$DESK_STATE/bercail/handoffs.jsonl")"
  jq -e --arg desk "$DESK_HOME/.local/bin/bercail-desk-agent" '
    index("bercail.model=claude-bridge/fable:high")
    and .[index($desk) + 1:] == ["--prompt", .[index($desk) + 2], "--model", "claude-bridge/fable:high"]' \
    "$DESK_ARGV" >/dev/null || fail "the desk gets --model and its label: $(cat "$DESK_ARGV")"
  rm -rf "$DESK_REPO.feat"
  git -C "$DESK_REPO" worktree prune
  git -C "$DESK_REPO" branch -qD feat
  local rc=0
  out="$(_desk_spawn --model claude-bridge/fable:low 2>&1)" || rc=$?
  [[ "$rc" != 0 && "$out" == *"original task already has a handoff"* ]] \
    || fail "deleting a checkout must not authorize replacement of its owner: $out"`);
});

it("a --branch spawn without --model runs the lead's and checks nothing", async () => {
  await handoff(String.raw`
  local out
  _desk_fixture lead-branch
  _pi_lists_models
  out="$(_desk_spawn 2>&1)" || fail "spawn failed: $out"
  printf '%s' "$out" | jq -e 'has("model") | not' >/dev/null || fail "no model in the JSON: $out"
  [[ ! -s "$PI_LIST_LOG" ]] || fail "no model, no list: $(cat "$PI_LIST_LOG")"
  jq -e 'any(.[]; test("model")) | not' "$DESK_ARGV" >/dev/null || fail "no --model or label: $(cat "$DESK_ARGV")"`);
});

it("an unknown or malformed --model is refused before a worktree", async () => {
  await handoff(String.raw`
  local out rc=0
  _desk_fixture bad-model
  _pi_lists_models
  out="$(_desk_spawn --model claude-bridge/nope:high 2>&1)" || rc=$?
  [[ "$rc" -eq 1 ]] || fail "an unknown model should exit 1, got $rc ($out)"
  [[ "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "unknown model message: $out"
  [[ ! -e "$DESK_REPO.feat" && ! -s "$DESK_HC_LOG" ]] || fail "nothing starts on an unknown model"
  rc=0
  out="$(_desk_spawn --model fable 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"--model takes PROVIDER/MODEL[:thinking]"* ]] || fail "a bare id is refused: $rc $out"
  printf '#!/bin/sh\nexit 1\n' >"$HANDOFF_PI_BIN"
  rc=0
  out="$(_desk_spawn --model claude-bridge/fable 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"pi --list-models failed"* ]] || fail "a failing Pi is refused: $rc $out"
  [[ ! -e "$DESK_REPO.feat" ]] || fail "no worktree when the model cannot be checked"`);
});

it("--check-model says whether Pi lists a model, for Shep too, and starts nothing", async () => {
  await handoff(String.raw`
  local out rc=0 spawn="$ROOT/skills/handoff/scripts/handoff-spawn"
  _pi_ready
  _pi_lists_models
  BERCAIL_ROLE=shep "$spawn" --check-model claude-bridge/fable:low || fail "a listed model passes"
  jq -e --arg e "$(jq -r '.[6]' "$HANDOFF_PI_PROFILE/lead.json")" '.[0:3] == ["--offline", "--list-models", "--no-extensions"] and index(["-e", $e])' \
    "$PI_LIST_LOG" >/dev/null || fail "Pi lists models with the lead's extensions: $(cat "$PI_LIST_LOG")"
  out="$(BERCAIL_ROLE=shep "$spawn" --check-model claude-bridge/nope 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "$rc $out"
  [[ "$(wc -l <"$PI_LIST_LOG")" -eq 2 ]] || fail "one list per check: $(cat "$PI_LIST_LOG")"
  _desk_fixture check-empty
  rc=0
  out="$(_desk_spawn --check-model '' 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"--check-model takes PROVIDER/MODEL"* ]] || fail "an empty model is refused: $rc $out"
  [[ ! -e "$DESK_REPO.feat" && ! -s "$DESK_HC_LOG" && ! -e "$DESK_STATE/bercail/handoffs.jsonl" ]] || fail "an empty check started a desk"`);
});

it("headless --model swaps only the model; an unknown one starts nothing", async () => {
  await handoff(
    String.raw`
  local wt="$BATS_TEST_TMPDIR/model-headless" out base rc=0
  _start_fixture "$wt"
  base="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" --dry-run)"
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" \
    --dry-run --model claude-bridge/fable)"
  jq -en --argjson a "$base" --argjson b "$out" '
    $b.model == "claude-bridge/fable:high"
    and ($b.command | index("--model")) == ($a.command | index("--model"))
    and $b.command[($b.command | index("--model")) + 1] == "claude-bridge/fable:high"
    and ($a.command | map(select(. != $a.session_id and . != $a.model)))
      == ($b.command | map(select(. != $b.session_id and . != $b.model)))' >/dev/null \
    || fail "only the model changes: $base vs $out"
  _pi_lists_models
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" \
    --model claude-bridge/nope 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"Pi has no model claude-bridge/nope."* ]] || fail "unknown model: $rc $out"
  jq -e 'all(.[]; index("--list-models"))' -s "$PI_LIST_LOG" >/dev/null || fail "Pi only listed models: $(cat "$PI_LIST_LOG")"
  [[ ! -s "$BD_COMMENTS" && ! -e "$wt/.bercail/handoff-result.json" ]] || fail "an unknown model comments and writes nothing"`,
    { node: true },
  );
});

it("git in a headless run's Pi opens no editor: a commit with no -m returns at once", async () => {
  await handoff(String.raw`
  local lead stage
  lead="$(_pi_profile)/lead.json"
  for stage in bstack autopilot; do
    rm -rf "$BATS_TEST_TMPDIR/editors" "$BATS_TEST_TMPDIR/editor-opened"
    pi_runs_git_editors
    handoff_build_pi_argv "$BATS_TEST_TMPDIR/bin/pi" aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee "Your job" "$stage" "$lead" "" "$BATS_TEST_TMPDIR"
    no_git_editor_opened "$(export GIT_MERGE_AUTOEDIT=yes; "${"${HANDOFF_START_ARGV[@]}"}")" || return
  done`);
});

it("headless bstack and autopilot run Pi", async () => {
  await handoff(
    String.raw`
  local saved_profile="${"${HANDOFF_PI_PROFILE-}"}"
  local profile wt out err rc=0 sid stub
  profile="$(_pi_profile)"
  export HANDOFF_PI_PROFILE="$profile"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/bin/pi-missing"
  wt="$BATS_TEST_TMPDIR/pi-dry"
  mkdir -p "$wt"
  _bd_stub

  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e --arg bin "$HANDOFF_PI_BIN" --arg profile "$profile" --arg model "claude-bridge/lead-model:high" --arg id "$ISSUE" '
    .dry_run == true and .binary == "pi" and .model == $model and .stage == "bstack"
    and .command[0:16] == ["env","-u","ANTHROPIC_API_KEY","-u","ANTHROPIC_BASE_URL","-u","ANTHROPIC_AUTH_TOKEN","-u","BERCAIL_ROLE","-u","HC_TERMINAL_ID","-u","ENTIRE_PI_NESTED","GIT_EDITOR=true","GIT_SEQUENCE_EDITOR=true","GIT_MERGE_AUTOEDIT=no"]
    and (any(.command[]; . == "BERCAIL_ROLE=autopilot") | not)
    and .command[16] == $bin
    and .command[17:21] == ["-p","--mode","json","--session-id"]
    and (.command[21] | test("^[0-9a-fA-F-]{36}$"))
    and .session_id == .command[21]
    and .command[(.command | index("--model")) + 1] == $model
    and any(.command[]; . == ($profile + "/extensions/guard.ts"))
    and any(.command[]; . == ($profile + "/agents/bstack-headless.md"))
    and (any(.command[]; . == ($profile + "/agents/bstack-autopilot.md")) | not)
    and (any(.command[]; . == "--add-dir") | not)
    and .command[-2] == "--"
    and (.command[-1] | startswith("Your job is beads issue " + $id))
  ' >/dev/null || fail "bstack pi argv: $out"

  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage autopilot --issue "$ISSUE" --worktree "$wt" --dry-run)"
  printf '%s' "$out" | jq -e --arg bin "$HANDOFF_PI_BIN" --arg profile "$profile" '
    .binary == "pi" and .stage == "autopilot"
    and .command[0:16] == ["env","-u","ANTHROPIC_API_KEY","-u","ANTHROPIC_BASE_URL","-u","ANTHROPIC_AUTH_TOKEN","-u","BERCAIL_ROLE","-u","HC_TERMINAL_ID","-u","ENTIRE_PI_NESTED","GIT_EDITOR=true","GIT_SEQUENCE_EDITOR=true","GIT_MERGE_AUTOEDIT=no"]
    and .command[16] == "BERCAIL_ROLE=autopilot"
    and .command[17] == $bin
    and .command[18:22] == ["-p","--mode","json","--session-id"]
    and any(.command[]; . == ($profile + "/agents/bstack-headless.md"))
    and any(.command[]; . == ($profile + "/agents/bstack-autopilot.md"))
    and .command[-2] == "--"
  ' >/dev/null || fail "autopilot pi argv: $out"

  sid=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee
  out="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume "$sid" --dry-run)"
  printf '%s' "$out" | jq -e --arg sid "$sid" '.resume == true and .session_id == $sid and .command[(.command | index("--session-id")) + 1] == $sid and (any(.command[]; . == "--resume") | not)' >/dev/null \
    || fail "pi resume reuses the uuid: $out"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --resume ses_abc --dry-run 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "ses_ resume should fail"
  grep -q 'must be a uuid' <<<"$err" || fail "non-uuid resume message: $err"

  export HANDOFF_PI_PROFILE="$BATS_TEST_TMPDIR/no-pi-profile"
  mkdir -p "$HANDOFF_PI_PROFILE"
  rm -f "$wt/.bercail/handoff-result.json"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" --dry-run 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing lead.json should fail a dry run"
  grep -q 'bercail update' <<<"$err" || fail "missing lead.json dry-run message: $err"
  [[ ! -e "$wt/.bercail/handoff-result.json" ]] || fail "a dry run writes no result file"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing lead.json should block"
  jq -e '.status == "blocked" and (.summary | test("bercail update"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing lead.json result: $(cat "$wt/.bercail/handoff-result.json") $err"
  rm -f "$wt/.bercail/handoff-result.json"
  jq -n --arg model "claude-bridge/lead-model:high" '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0"]' >"$HANDOFF_PI_PROFILE/lead.json"
  rc=0
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "missing guard should block"
  jq -e '.status == "blocked" and (.summary | test("guard")) and (.summary | test("bercail update"))' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "missing guard result: $(cat "$wt/.bercail/handoff-result.json")"
  export HANDOFF_PI_PROFILE="$profile"

  stub="$BATS_TEST_TMPDIR/bin/pi"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
jq -nc '{status:"ready", summary:"wrote the fix"}' >"$BERCAIL_RESULT_PATH"
if [[ "${"${PI_STUB_MODE:-}"}" == error ]]; then
  printf '%s\n' '{"type":"session","version":3,"id":"bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"}'
  printf '%s\n' '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"provider exploded"}}'
  exit 0
fi
printf '%s\n' '{"type":"session","version":3,"id":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}'
printf '%s\n' '{"type":"agent_settled"}'
exit 0
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  local runwt="$BATS_TEST_TMPDIR/pi-run" errf="$BATS_TEST_TMPDIR/pi-header.err"
  mkdir -p "$runwt"
  out="$(cd "$runwt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$runwt" 2>"$errf")"
  grep -q 'using the header' "$errf" || fail "header mismatch should be said: $(cat "$errf")"
  jq -e '.status == "ready" and .session_id == "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"' "$runwt/.bercail/handoff-result.json" >/dev/null \
    || fail "header session: $(cat "$runwt/.bercail/handoff-result.json")"
  grep -q "stage bstack, headless pi, worktree $runwt" "$BD_COMMENTS" \
    || fail "handoff should comment the worktree on the issue: $(cat "$BD_COMMENTS")"

  export PI_STUB_MODE=error
  local failwt="$BATS_TEST_TMPDIR/pi-fail"
  mkdir -p "$failwt"
  rc=0
  out="$(cd "$failwt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$failwt" 2>"$BATS_TEST_TMPDIR/pi-fail.err")" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "pi exit 0 with an error message_end should fail"
  jq -e '.status == "failed" and .summary == "wrote the fix" and .session_id == "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff" and (has("reason") | not)' \
    "$failwt/.bercail/handoff-result.json" >/dev/null \
    || fail "pi provider error result: $(cat "$failwt/.bercail/handoff-result.json")"
  unset PI_STUB_MODE

  if [[ -n "$saved_profile" ]]; then export HANDOFF_PI_PROFILE="$saved_profile"; else unset HANDOFF_PI_PROFILE; fi
  unset HANDOFF_PI_BIN`,
    { node: true },
  );
});

it("an aborted Pi turn fails the handoff", async () => {
  await handoff(
    String.raw`
  local profile wt rc=0 err stub
  profile="$(_pi_profile)"
  export HANDOFF_PI_PROFILE="$profile"
  _bd_stub
  stub="$BATS_TEST_TMPDIR/bin/pi"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' '{"type":"session","version":3,"id":"cccccccc-dddd-4eee-8fff-000000000000"}'
printf '%s\n' '{"type":"message_end","message":{"role":"assistant","stopReason":"aborted","errorMessage":"turn aborted"}}'
jq -nc '{status:"ready", summary:"wrote the fix"}' >"$BERCAIL_RESULT_PATH"
exit 0
STUB
  chmod +x "$stub"
  export HANDOFF_PI_BIN="$stub"
  wt="$BATS_TEST_TMPDIR/pi-abort"
  mkdir -p "$wt"
  err="$(cd "$wt" && "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "an aborted turn must not succeed: $err $(cat "$wt/.bercail/handoff-result.json" 2>/dev/null)"
  jq -e '.status == "failed" and .session_id == "cccccccc-dddd-4eee-8fff-000000000000" and (has("reason") | not)' \
    "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "aborted turn result: $(cat "$wt/.bercail/handoff-result.json" 2>/dev/null) $err"
  unset HANDOFF_PI_BIN HANDOFF_PI_PROFILE`,
    { node: true },
  );
});
