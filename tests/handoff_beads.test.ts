// Handoff worktrees must write to the main checkout's beads database.
// wt step copy-ignored (worktrunk pre-start) copies the gitignored Dolt store
// into the new worktree; bd then uses that copy. Both spawn paths have to
// point the worktree back at the main store without deleting the copy.
//
// On the real bd: bd follows the redirect bercail writes, which a fake can't
// prove. What bercail hands a fake bd is in handoff_beads.bats.
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  need(ctx, "bd");
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  // The headless comment asks bercail for the repo's policy. Never run the installed one.
  env.BERCAIL_BIN = join(dir, "no-bercail");
  // Nor let the real bd send its usage metrics.
  env.BD_DISABLE_METRICS = "1";
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash"

setup() {
  command -v jq >/dev/null 2>&1 || fail "jq is required"
  main="$BATS_TEST_TMPDIR/main"
  wt="$BATS_TEST_TMPDIR/main.feat"
}

# The real bd and a fresh store in the main checkout.
real_bd() {
  git_init "$main"
  (cd "$main" && bd init --non-interactive --quiet --prefix beadwt >/dev/null 2>&1)
  git -C "$main" add -A
  git -C "$main" diff --cached --quiet || git -C "$main" commit -qm 'beads'
}

beads_dir_of() {
  (cd "$1" && bd context --json 2>/dev/null | jq -r '.beads_dir')
}

# Issue created after the copy, so only the main store has it. On the fake bd
# (fake_bd set BD_CALLS) an issue is a line in the main store's issues file.
new_issue() {
  if [[ -n "${"${BD_CALLS:-}"}" ]]; then
    printf 'beadwt-1\n' | tee -a "$main/.beads/issues"
    return
  fi
  (cd "$main" && bd create "$1" -t task -p 2 --json -q) | jq -r '.id'
}

comment_has() {
  local dir="$1" id="$2" needle="$3" text
  text="$(cd "$dir" && bd comments "$id" --json | jq -r '.[].text')"
  grep -Fq -- "$needle" <<<"$text" \
    || fail "missing comment [$needle] from $dir: $text"
}

# The worktree's bd reads and writes the main store. A headless run's worktree
# keeps the copy it had; a --branch spawn ($3 = branch) drops the copy it made.
assert_shared() {
  local id="$1" marker="$2" got status
  got="$(beads_dir_of "$wt")"
  [[ "$got" == "$main/.beads" ]] || fail "bd context in $wt is $got, want $main/.beads"
  _assert_copy "${"${3:-}"}"
  (cd "$wt" && bd comments add "$id" "$marker" -q >/dev/null)
  (cd "$main" && bd comments "$id") | grep -q "$marker" \
    || fail "comment from $wt did not land in the main store"
  status="$(git -C "$wt" status --porcelain)"
  [[ "$status" != *redirect* ]] || fail "redirect must stay gitignored: $status"
}

# A linked worktree whose .beads holds a copied Dolt store, then a headless spawn.
spawn_headless() {
  local stub="$BATS_TEST_TMPDIR/bin/pi" profile="$BATS_TEST_TMPDIR/pi-profile"
  git -C "$main" worktree add -q -b feat "$wt"
  cp -a "$main/.beads/embeddeddolt" "$wt/.beads/embeddeddolt"
  id="$(new_issue "headless job")"
  [[ "$(beads_dir_of "$wt")" == "$wt/.beads" ]] \
    || fail "precondition: copied store should shadow the main beads dir"
  mkdir -p "${"${stub%/*}"}" "$profile/extensions" "$profile/agents"
  printf '// guard\n' >"$profile/extensions/guard.ts"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$profile/extensions/"
  jq -n --arg guard "$profile/extensions/guard.ts" --arg model "claude-bridge/lead-model:high" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard]' >"$profile/lead.json"
  cat >"$stub" <<'STUB'
#!/usr/bin/env bash
jq -nc --arg sid "${"${BERCAIL_SESSION_ID:-none}"}" \
  '{status:"ready", summary:"ok", session_id:$sid}' >"$BERCAIL_RESULT_PATH"
STUB
  chmod +x "$stub"
  (cd "$main" && HANDOFF_PI_BIN="$stub" HANDOFF_PI_PROFILE="$profile" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" \
    --stage bstack --issue "$id" --worktree "$wt" >/dev/null)
}

# A --branch spawn whose wt step copy-ignored copies the Dolt store, as a config
# without bercail's excludes does.
spawn_branch() {
  local bin="$BATS_TEST_TMPDIR/desk-bin"
  mkdir -p "$HOME/.config/worktrunk" "$bin"
  id="$(new_issue "desk job")"
  cat >"$bin/wt" <<'WT'
#!/usr/bin/env bash
set -euo pipefail
main="$(git worktree list --porcelain | awk '/^worktree / { print substr($0, 10); exit }')"
case "$*" in
  "-C "*" step copy-ignored") cp -a "$main/.beads/embeddeddolt" "$2/.beads/embeddeddolt"; exit 0 ;;
  *" switch "* | switch*) ;;
  *) printf '{"commands":[]}\n'; exit 0 ;;
esac
branch=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --create) branch="$2"; shift 2 ;;
    *) shift ;;
  esac
done
[[ -n "$branch" ]] || exit 1
git -C "$main" worktree add -q -b "$branch" "${"${main}"}.${"${branch}"}"
WT
  cat >"$bin/herdr-app" <<'HERDR'
#!/bin/sh
printf '%s\n' '{"space":"sp1"}'
HERDR
  chmod +x "$bin/wt" "$bin/herdr-app"
  cat >"$HOME/.config/worktrunk/herdr-layout.sh" <<'HELPER'
_wt_herdr_keep_user_focus() { :; }
_wt_generate_session_name() { printf 'Feat_Repo'; }
wt_herdr_handoff_agent() { printf '{"space":"sp1","desk":"desk1"}\n'; }
_wt_herdr_space_by_folder() { printf 'sp1'; }
_wt_herdr_space_desk() { printf 'desk1'; }
wt_herdr_main_space() { :; }
HELPER
  mkdir -p "$HOME/.local/share/bercail/pi/extensions"
  printf '// guard\n' >"$HOME/.local/share/bercail/pi/extensions/guard.ts"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$HOME/.local/share/bercail/pi/extensions/"
  jq -n --arg guard "$HOME/.local/share/bercail/pi/extensions/guard.ts" --arg model "claude-bridge/lead-model:high" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard]' \
    >"$HOME/.local/share/bercail/pi/lead.json"
  (cd "$main" && PATH="$bin:$PATH" HERDR_APP_BIN="$bin/herdr-app" BERCAIL_BIN="$ROOT/bin/bercail" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" \
    --branch feat --stage bstack --issue "$id" --clean >/dev/null) \
    || fail "a --branch spawn needs a lead profile, not [bstack] enabled"
  [[ -d "$wt" ]] || fail "spawn did not create $wt"
}

# A headless run's worktree keeps its copied store; a --branch spawn's has none.
_assert_copy() {
  if [[ "$1" == branch ]]; then
    [[ ! -e "$wt/.beads/embeddeddolt" ]] || fail "a --branch spawn drops the copied store: $wt"
  else
    [[ -d "$wt/.beads/embeddeddolt" ]] || fail "copied database should be left in place: $wt"
  fi
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`beads_case() {${body}\n}\nbeads_case`);
}

it("headless spawn: the worktree writes to the main checkout's beads store", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  real_bd
  spawn_headless
  assert_shared "$id" headless-marker
  comment_has "$main" "$id" "headless pi"`);
});

it("--branch spawn: the worktree writes to the main checkout's beads store", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  real_bd
  spawn_branch
  assert_shared "$id" desk-marker branch
  comment_has "$main" "$id" "desk agent pi"`);
});
