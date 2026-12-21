import { join } from "node:path";
import { it, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function handoff(body: string) {
  const { dir, env, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
    set -ET -o pipefail
    status=0
    source "$BATS_TEST_DIRNAME/test_helper.bash"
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
    export BD_COMMENTS="$BATS_TEST_TMPDIR/bd-comments"
    ISSUE="bercail-0s1"
  }`);
  // A bare function call keeps errexit and Bash's local variables, including inherited export flags.
  await direct(`handoff_case() {${body}\n}\nhandoff_case`);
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
