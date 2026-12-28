// Handoff worktrees must write to the main checkout's beads database.
// wt step copy-ignored (worktrunk pre-start) copies the gitignored Dolt store
// into the new worktree; bd then uses that copy. Both spawn paths have to
// point the worktree back at the main store without deleting the copy.
//
// Two kinds of test. On the real bd: bd follows the redirect bercail writes,
// which a fake can't prove. On a fake bd: what bercail hands bd from the
// worktree (the redirect, cwd, argv, env) and the handoff log, everywhere.
import { join } from "node:path";
import { it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext, ...tools: string[]) {
  const { dir, env, need, source } = shellChild();
  need(ctx, ...tools);
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  // The headless comment asks bercail for the repo's policy. Never run the installed one.
  env.BERCAIL_BIN = join(dir, "no-bercail");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash"

setup() {
  command -v jq >/dev/null 2>&1 || fail "jq is required"
  main="$BATS_TEST_TMPDIR/main"
  wt="$BATS_TEST_TMPDIR/main.feat"
}

# The real bd and a fresh store in the main checkout.
real_bd() {
  # Disable metrics for direct calls and again after handoff drops inherited BD_*.
  export BD_DISABLE_METRICS=1 HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/offline-bd"
  printf '%s\n' '#!/bin/sh' 'BD_DISABLE_METRICS=1 exec bd "$@"' >"$HANDOFF_BD_BIN"
  chmod +x "$HANDOFF_BD_BIN"
  git_init "$main"
  (cd "$main" && bd init --non-interactive --quiet --prefix beadwt >/dev/null 2>&1)
  git -C "$main" add -A
  git -C "$main" diff --cached --quiet || git -C "$main" commit -qm 'beads'
}

# A bd that resolves its store as bd does for these cases: .beads/redirect,
# else a copied store in this checkout, else the main checkout's. Issue ids
# live in <store>/issues, comments in <store>/comments. Each call logs
# cwd, argv and BEADS_DIR to $BD_CALLS.
fake_bd() {
  local bin="$BATS_TEST_TMPDIR/fake-bd"
  mkdir -p "$bin"
  cat >"$bin/bd" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
jq -nc --arg cwd "$PWD" --arg beads_dir "${"${BEADS_DIR:-}"}" '{cwd:$cwd, beads_dir:$beads_dir, argv:$ARGS.positional}' \
  --args -- "$@" >>"$0.calls"
if [[ -f .beads/redirect ]]; then
  store="$(cat .beads/redirect)"
elif [[ -d .beads/embeddeddolt ]]; then
  store="$PWD/.beads"
else
  store="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.beads"
fi
case "$1" in
  context) jq -nc --arg d "$store" '{beads_dir:$d}' ;;
  show) grep -qxF "$2" "$store/issues" 2>/dev/null && jq -nc --arg id "$2" '[{id:$id, title:"a job"}]' ;;
  comment) [[ "${"${3:-}"}" == --stdin ]] && printf '%s\t%s\n' "$2" "$(cat)" >>"$store/comments" ;;
  *) exit 2 ;;
esac
STUB
  chmod +x "$bin/bd"
  export PATH="$bin:$PATH"
  BD_CALLS="$bin/bd.calls"
  git_init "$main"
  mkdir -p "$main/.beads/embeddeddolt"
  printf '*\n!.gitignore\n' >"$main/.beads/.gitignore"
  git -C "$main" add -A
  git -C "$main" commit -qm 'beads'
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
  # Only the log of the run is the real bercail's to read.
  printf '#!/bin/sh\n[ "$1 $2" = "job log" ] || exit 1\nexec "%s/bin/bercail" "$@"\n' "$ROOT" >"$BATS_TEST_TMPDIR/bin/bercail"
  chmod +x "$stub" "$BATS_TEST_TMPDIR/bin/bercail"
  (cd "$main" && BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail" HANDOFF_PI_BIN="$stub" HANDOFF_PI_PROFILE="$profile" \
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

# What bercail hands bd from the worktree, on the fake: the store it resolves
# there is the main one (through a redirect beside a copied store), and it
# calls bd in the worktree with no BEADS_DIR override. $1 as for assert_shared.
assert_handed_main_store() {
  local store calls
  store="$(cd "$main" && pwd -P)/.beads"
  [[ "$1" == branch ]] || [[ "$(cat "$wt/.beads/redirect" 2>/dev/null)" == "$store" ]] \
    || fail "redirect in $wt/.beads should hold $store: $(cat "$wt/.beads/redirect" 2>&1)"
  [[ "$(beads_dir_of "$wt")" == "$store" ]] || fail "bd in $wt resolves $(beads_dir_of "$wt"), want $store"
  _assert_copy "${"${1:-}"}"
  calls="$(jq -c --arg wt "$(cd "$wt" && pwd -P)" 'select(.cwd == $wt)' "$BD_CALLS")"
  [[ -n "$calls" ]] || fail "no bd call ran in $wt: $(cat "$BD_CALLS")"
  jq -se 'all(.beads_dir == "")' <<<"$calls" >/dev/null || fail "BEADS_DIR passed to bd: $calls"
  jq -se --arg id "$id" 'any(.argv == ["comment", $id, "--stdin"])' <<<"$calls" >/dev/null \
    || fail "the handoff comment was not bd comment $id --stdin in $wt: $calls"
  [[ ! -e "$wt/.beads/comments" ]] || fail "a comment went to the copied store: $(cat "$wt/.beads/comments")"
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`beads_case() {${body}\n}\nbeads_case`);
}

it("headless spawn: the worktree writes to the main checkout's beads store", async (ctx) => {
  const bash = await fixture(ctx, "bd");
  await bash(String.raw`
  real_bd
  spawn_headless
  assert_shared "$id" headless-marker
  comment_has "$main" "$id" "headless pi"`);
});

it("--branch spawn: the worktree writes to the main checkout's beads store", async (ctx) => {
  const bash = await fixture(ctx, "bd");
  await bash(String.raw`
  real_bd
  spawn_branch
  assert_shared "$id" desk-marker branch
  comment_has "$main" "$id" "desk agent pi"`);
});

it("headless spawn: bd in the worktree gets the main store, the issue, and the comment", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  fake_bd
  spawn_headless
  assert_handed_main_store headless
  jq -e '.status == "ready"' "$wt/.bercail/handoff-result.json" >/dev/null \
    || fail "the issue should be found through the main store: $(cat "$wt/.bercail/handoff-result.json")"
  jq -se --arg id "$id" --arg wt "$(cd "$wt" && pwd -P)" 'any(.cwd == $wt and .argv == ["show", $id, "--json"])' "$BD_CALLS" >/dev/null \
    || fail "no bd show $id --json in $wt: $(cat "$BD_CALLS")"
  grep -F "$id" "$main/.beads/comments" | grep -q 'headless pi' \
    || fail "the headless comment should land in the main store: $(cat "$main/.beads/comments" 2>&1)"`);
});

it("--branch spawn: the handoff comment goes from the worktree to the main store", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  fake_bd
  spawn_branch
  assert_handed_main_store branch
  grep -F "$id" "$main/.beads/comments" | grep -q 'desk agent pi' \
    || fail "the handoff comment should land in the main store: $(cat "$main/.beads/comments" 2>&1)"`);
});

it("--branch spawn: logs a v1 record with the issue and the time in bercail's state dir", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  fake_bd
  spawn_branch
  jq -e --arg id "$id" '.issue == $id and .v == 1 and (.at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$"))' \
    "$XDG_STATE_HOME/bercail/handoffs.jsonl" >/dev/null \
    || fail "record: $(cat "$XDG_STATE_HOME/bercail/handoffs.jsonl" 2>&1)"`);
});
