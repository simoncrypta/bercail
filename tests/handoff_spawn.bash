# shellcheck shell=bash

# Stub bd: knows $FAKE_BD_KNOWN ids, logs comments, reports $FAKE_BD_BEADS_DIR.
# $FAKE_BD_BUSY counts down the reads refused by the maintenance gate.

_bd_stub() {
  mkdir -p "$BATS_TEST_TMPDIR/bdbin"
  cat >"$BATS_TEST_TMPDIR/bdbin/bd" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${FAKE_BD_CALLS:-/dev/null}"
if [[ -s "${FAKE_BD_BUSY:-}" ]] && (( $(cat "$FAKE_BD_BUSY") > 0 )); then
  [[ "$1" == comment || "${BEADS_GATE_WAIT_TIMEOUT:-}" == 500ms ]] || exit 124
  echo $(( $(cat "$FAKE_BD_BUSY") - 1 )) >"$FAKE_BD_BUSY"
  busy='a maintenance operation is running on this workspace; retry when it completes: workspacegate: held by another bd process: workspace gate busy'
  if [[ -n "${FAKE_BD_BUSY_STDERR:-}" ]]; then echo "Error: $busy" >&2; else jq -nc --arg e "$busy" '{error:$e}'; fi
  exit 1
fi
[[ -z "${FAKE_BD_FAIL:-}" ]] || { echo "$FAKE_BD_FAIL" >&2; exit 1; }
case "$1" in
  show)
    [[ " ${FAKE_BD_KNOWN:-} " == *" $2 "* ]] || { echo '{"error":"no issues found matching the provided IDs"}'; echo "Issue $2 not found" >&2; exit 1; }
    if [[ -n "${FAKE_BD_TITLE:-}" ]]; then
      jq -nc --arg id "$2" --arg title "$FAKE_BD_TITLE" '[{id:$id, title:$title}]'
    else
      jq -nc --arg id "$2" '[{id:$id}]'
    fi
    ;;
  comment)
    [[ "${3:-}" == --stdin ]] || exit 3
    printf '%s\t%s\n' "$2" "$(cat)" >>"${FAKE_BD_COMMENTS:?}"
    ;;
  context)
    printf '{"beads_dir":"%s"}\n' "${FAKE_BD_BEADS_DIR:-$PWD/.beads}"
    ;;
  *) exit 2 ;;
esac
STUB
  chmod +x "$BATS_TEST_TMPDIR/bdbin/bd"
  export HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/bdbin/bd"
  # The handoff comment asks for the repo policy: none here. Never run the
  # installed bercail; this checkout's reads the log of a headless run.
  printf '#!/bin/sh\n[ "$1 $2" = "job log" ] || exit 1\nexec "%s/bin/bercail" "$@"\n' "$ROOT" >"$BATS_TEST_TMPDIR/bdbin/bercail"
  chmod +x "$BATS_TEST_TMPDIR/bdbin/bercail"
  export BERCAIL_BIN="$BATS_TEST_TMPDIR/bdbin/bercail"
  export FAKE_BD_KNOWN="$ISSUE" FAKE_BD_COMMENTS="$BD_COMMENTS"
  : >"$BD_COMMENTS"
}

# Lead profile so a Pi stage can build argv. The binary is missing until a test overrides it.

_pi_ready() {
  local profile="$BATS_TEST_TMPDIR/pi-profile" guard="$BATS_TEST_TMPDIR/pi-profile/extensions/guard.ts"
  mkdir -p "$profile/extensions" "$profile/agents" "$BATS_TEST_TMPDIR/bin"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$profile/extensions/"
  printf '// guard\n' >"$guard"
  jq -n --arg guard "$guard" --arg model "claude-bridge/lead-model:high" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard]' >"$profile/lead.json"
  export HANDOFF_PI_PROFILE="$profile"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/bin/pi-missing"
}

_start_fixture() {
  local wt="$1"
  mkdir -p "$wt"
  _bd_stub
  _pi_ready
  unset FAKE_BD_BEADS_DIR
}

# A headless run whose agent writes $2 as its result.

_run_with_agent_result() {
  local wt="$1" result="$2" stub="$BATS_TEST_TMPDIR/bin/pi-verify"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  _start_fixture "$wt"
  cat >"$stub" <<STUB
#!/usr/bin/env bash
printf '%s\n' '$result' >"\$BERCAIL_RESULT_PATH"
STUB
  chmod +x "$stub"
  HANDOFF_PI_BIN="$stub" "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" >/dev/null
}

# shellcheck disable=SC2016 # $1 expands when the fake sleep runs.
# A sleep that returns at once and logs its argument, so ten busy tries take no time.
_fast_sleep() {
  mkdir -p "$BATS_TEST_TMPDIR/fast-sleep"
  printf '#!/bin/sh\necho "$1" >>"%s/sleeps"\n' "$BATS_TEST_TMPDIR" >"$BATS_TEST_TMPDIR/fast-sleep/sleep"
  chmod +x "$BATS_TEST_TMPDIR/fast-sleep/sleep"
  export PATH="$BATS_TEST_TMPDIR/fast-sleep:$PATH"
}

# Poll until $1 is true, or $2 seconds pass. The sleep is the poll, not a guess.
wait_for() {
  local cond="$1" secs="${2:-30}" i
  for ((i = 0; i < secs * 10; i++)); do
    # shellcheck disable=SC2294 # the condition is the signal the caller names
    if eval "$cond"; then
      return 0
    fi
    sleep 0.1
  done
  return 1
}

# A failed test must not leave the hung gt this file backgrounds.
teardown() {
  local reap="$BATS_TEST_TMPDIR/reap" pid
  [[ -f "$reap" ]] || return 0
  while IFS= read -r pid; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done <"$reap"
}

# A zombie still answers kill -0. Gone means exited, reaped or not.
_gone() {
  local stat
  stat="$(ps -p "$1" -o stat= 2>/dev/null || true)"
  stat="${stat// /}"
  [[ -z "$stat" || "$stat" == Z* ]]
}

# Left side of a foreground `writer | script` pipe. A background script does not
# turn this byte into SIGINT. Send it only after gt's pid file exists (the INT
# trap is installed by then), and hold the pipe until the spawn shell is gone
# or it carried on, so EOF is not what stops the session.
_ctrlc_writer() {
  # shellcheck disable=SC2034 # wait_for evals $pids
  local pids="$1" sent="$2" shellpid="$3" carried="$4" sp cq
  if ! wait_for '[[ -s "$pids" ]]'; then
    return 0
  fi
  sp="$(<"$shellpid")"
  printf '\003'
  : >"$sent"
  printf -v cq '%q' "$carried"
  wait_for "_gone $sp || [[ -e $cq ]]" || true
}

# A --branch spawn through the real herdr-layout.sh, with fake wt, Herdr app and
# hc. hc run's argv lands in $DESK_ARGV, its calls in $DESK_HC_LOG. wt and the
# app log to $DESK_HERDR_LOG; the shown space is in $DESK_SHOWN (sp-keep first),
# and space.new shows the new space, as the app does.
_desk_fixture() {
  local name="$1"
  DESK_REPO="$BATS_TEST_TMPDIR/$name"
  DESK_BIN="$BATS_TEST_TMPDIR/$name-bin"
  DESK_HOME="$BATS_TEST_TMPDIR/$name-home"
  DESK_STATE="$BATS_TEST_TMPDIR/$name-state"
  git_init "$DESK_REPO"
  mkdir -p "$DESK_BIN" "$DESK_HOME/.config/worktrunk"
  cp "$ROOT/config/worktrunk/herdr-layout.sh" "$DESK_HOME/.config/worktrunk/herdr-layout.sh"
  cat >"$DESK_BIN/wt" <<'WT'
#!/usr/bin/env bash
printf 'wt %s\n' "$*" >>"$DESK_HERDR_LOG"
# The spawn's setup calls, in a checkout: the approvals list ($DESK_APPROVALS,
# else none), the copy (main's ignored folders, as a config without excludes
# copies them), the default branch and the project's hooks, which fail, as wt
# 0.82's do, when the approvals list no project pre-start hook.
# $DESK_WT_FAIL=copy|hook fails one.
if [[ "$1" == -C ]]; then
  dir="$2"
  shift 2
  case "$*" in
    "config approvals list --format=json")
      if [[ -n ${DESK_APPROVALS:-} ]]; then cat "$DESK_APPROVALS"; else printf '{"state":"no_commands","commands":[]}\n'; fi ;;
    "step copy-ignored")
      [[ ${DESK_WT_FAIL:-} != copy ]] || exit 1
      main="$(git -C "$dir" worktree list --porcelain | awk '/^worktree / { print substr($0, 10); exit }')"
      (cd "$main" && git ls-files -z --others --ignored --exclude-standard | xargs -0 -r cp --parents -t "$dir") ;;
    "step eval {{ default_branch }}") git -C "$dir" symbolic-ref --short HEAD ;;
    "hook pre-start --foreground project:" | "hook pre-start --foreground project: --var base="*)
      [[ -n ${DESK_APPROVALS:-} ]] && jq -e 'any(.commands[]; .phase == "pre-start")' "$DESK_APPROVALS" >/dev/null \
        || { echo "✗ No project pre-start hooks configured" >&2; exit 1; }
      [[ ${DESK_WT_FAIL:-} != hook ]] || { echo "deps: npm ci exited 1" >&2; exit 1; } ;;
    *) echo "fake wt: unexpected wt -C $dir $*" >&2; exit 99 ;;
  esac
  exit 0
fi
branch="" create=0 base=HEAD hooks=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --create) branch="$2" create=1; shift 2 ;;
    --no-hooks) hooks=0; shift ;;
    --base) base="$2"; shift 2 ;;
    switch | --*) shift ;;
    *) branch="$1"; shift ;;
  esac
done
main="$(git worktree list --porcelain | awk '/^worktree / { print substr($0, 10); exit }')"
# Without --create, as wt does: the local branch, else a tracking branch from origin's.
if [[ "$create" -eq 1 ]]; then
  git -C "$main" worktree add -q -b "$branch" "$main.$branch" "$base"
else
  git -C "$main" worktree add -q "$main.$branch" "$branch"
fi
# Its post-start hook's space, as the app lists it; --no-hooks makes none.
[[ "$hooks" -eq 0 ]] || printf '%s' "$(cd "$main.$branch" && pwd -P)" >"$DESK_FOLDER"
WT
  cat >"$DESK_BIN/herdr-app" <<'HERDR'
#!/usr/bin/env bash
printf 'herdr-app %s\n' "$*" >>"$DESK_HERDR_LOG"
[[ -f "$DESK_SHOWN" ]] || printf 'sp-keep' >"$DESK_SHOWN"
case "$1 ${2:-}" in
  "status ") printf '{"space":"%s"}\n' "$(cat "$DESK_SHOWN")" ;;
  "ls ")
    f=""
    [[ -f "$DESK_FOLDER" ]] && f="$(cat "$DESK_FOLDER")"
    # $DESK_APP_SPACES: more open spaces, a JSON array.
    jq -nc --arg f "$f" --argjson more "${DESK_APP_SPACES:-[]}" \
      '{spaces: ((if $f == "" then [] else [{id:"sp1",name:"Lbl",folder:$f,tabs:[{terminals:[{terminal:"t9"}]}]}] end) + $more)}'
    ;;
  "do space.new")
    printf '%s' "$6" >"$DESK_FOLDER"
    printf 'sp1' >"$DESK_SHOWN"
    printf '{"space":"sp1"}\n'
    ;;
  "do space.select") printf '%s' "$4" >"$DESK_SHOWN"; printf '{"ok":true}\n' ;;
  *) printf '{"ok":true}\n' ;;
esac
HERDR
  cat >"$DESK_BIN/hc" <<'HC'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DESK_HC_LOG"
if [[ "$1" == run ]]; then
  printf '%s\0' "$@" | jq -Rs 'split("\u0000") | .[:-1]' >"$DESK_ARGV"
fi
case "$1" in
  # $DESK_HC_LS: the terminals, labels and foreground included; ls takes
  # --label K=V filters, as hc's does, and get prints one.
  ls)
    want='[]'
    while [[ $# -gt 0 ]]; do
      [[ "$1" != --label ]] || want="$(jq -c --arg kv "$2" '. + [$kv]' <<<"$want")"
      shift
    done
    jq -c --argjson w "$want" '{terminals: [.terminals[] | select(. as $t | all($w[]; ($t.labels // {})[split("=")[0]] == (split("=")[1:] | join("="))))]}' \
      "${DESK_HC_LS:-$DESK_HC_NONE}" ;;
  get) jq -ce --arg a "$2" '.terminals[] | select(.address == $a)' "${DESK_HC_LS:-$DESK_HC_NONE}" || printf '{}\n' ;;
  run) [[ -z ${DESK_HC_RUN_FAIL:-} ]] || exit 1; printf '{"address":"t9"}\n' ;;
  *) printf '{}\n' ;;
esac
HC
  chmod +x "$DESK_BIN/wt" "$DESK_BIN/herdr-app" "$DESK_BIN/hc"
  _bd_stub
  _pi_ready
  export DESK_FOLDER="$BATS_TEST_TMPDIR/$name-folder" DESK_HC_LOG="$BATS_TEST_TMPDIR/$name-hc.log"
  export DESK_ARGV="$BATS_TEST_TMPDIR/$name-hc.argv"
  export DESK_HERDR_LOG="$BATS_TEST_TMPDIR/$name-herdr.log" DESK_SHOWN="$BATS_TEST_TMPDIR/$name-shown"
  : >"$DESK_HC_LOG"
  export DESK_HC_NONE="$BATS_TEST_TMPDIR/$name-hc-none.json"
  printf '{"terminals":[]}\n' >"$DESK_HC_NONE"
}

# _desk_fixture with no window on this machine: the app answers nothing (each
# call still logged), and hc is a stand-in core (tests/fixtures/hc-core).
_desk_headless() {
  _desk_fixture "$1"
  printf '#!/bin/sh\nprintf "herdr-app %%s\\n" "$*" >>"$DESK_HERDR_LOG"\nexit 1\n' >"$DESK_BIN/herdr-app"
  cp "$ROOT/tests/fixtures/hc-core" "$DESK_BIN/hc"
  export HC_STATE="$BATS_TEST_TMPDIR/$1-hc.json" HC_LOG="$DESK_HC_LOG"
}

# The repo has one approved project pre-start hook, as wt's approvals list it.
_desk_project_hook() {
  export DESK_APPROVALS="$BATS_TEST_TMPDIR/approved.json"
  printf '%s\n' '{"state":"approved","commands":[{"phase":"pre-start","name":"deps","template":"npm ci","approved":true}]}' >"$DESK_APPROVALS"
}

# origin has feat at $PR_HEAD, one commit past the local feat: a stale local branch.
_desk_origin() {
  local origin="$BATS_TEST_TMPDIR/$1-origin.git"
  git init -q --bare "$origin"
  git -C "$DESK_REPO" remote add origin "$origin"
  git -C "$DESK_REPO" branch feat
  PR_HEAD="$(git -C "$DESK_REPO" commit-tree 'HEAD^{tree}' -p feat -m 'pushed by the PR author')"
  git -C "$DESK_REPO" push -q origin "$PR_HEAD:refs/heads/feat"
}

# origin has the trunk one commit past the local trunk, at $MOVED: the base moved
# after the main checkout last pulled.
_desk_moved_origin() {
  local origin="$BATS_TEST_TMPDIR/$1-origin.git" trunk
  trunk="$(git -C "$DESK_REPO" symbolic-ref --short HEAD)"
  git init -q --bare "$origin"
  git -C "$DESK_REPO" remote add origin "$origin"
  git -C "$DESK_REPO" push -q origin "$trunk"
  MOVED="$(git -C "$DESK_REPO" commit-tree 'HEAD^{tree}' -p "$trunk" -m 'landed after the last pull')"
  git -C "$DESK_REPO" push -q origin "$MOVED:refs/heads/$trunk"
}

# handoff-spawn --branch feat --stage bstack --issue $ISSUE --clean, plus $@.
_desk_spawn() {
  (cd "$DESK_REPO" && HOME="$DESK_HOME" PATH="$DESK_BIN:$PATH" \
    HERDR_APP_BIN="$DESK_BIN/herdr-app" HC_BIN="$DESK_BIN/hc" \
    XDG_STATE_HOME="$DESK_STATE" BERCAIL_BIN="$BATS_TEST_TMPDIR/no-bercail" \
    HANDOFF_PI_PROFILE="$HANDOFF_PI_PROFILE" \
    "$ROOT/skills/handoff/scripts/handoff-spawn" --branch feat --stage bstack --issue "$ISSUE" --clean "$@")
}

git_dir() { git -C "$1" rev-parse --path-format=absolute --git-common-dir; }

# What any gt command leaves behind in a repo: the config, nothing tracked.
graphite_auto_init() {
  printf '{"trunk":"master","trunks":[{"name":"master"}]}\n' >"$(git_dir "$1")/.graphite_repo_config"
}

_fake_logger() {
  local bin="$1" name="$2" log="$3"
  mkdir -p "$bin"
  : >"$log"
  cat >"$bin/$name" <<EOF
#!/bin/sh
printf '%s\n' "\$(pwd) \$*" >>"$log"
exit 0
EOF
  chmod +x "$bin/$name"
}

_fake_gt() {
  local bin="$1" log="$2" body="$3"
  mkdir -p "$bin"
  : >"$log"
  cat >"$bin/gt" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$log"
args=" \$* "
$body
EOF
  chmod +x "$bin/gt"
}

_track_fixture() {
  local repo="$1" sibling="$1.feat"
  git_init "$repo"
  git -C "$repo" branch parent-branch
  git -C "$repo" worktree add -q -b feat "$sibling" parent-branch
  graphite_auto_init "$repo"
}

# A whole --branch spawn with stubs for everything but git and the gt under test.

_spawn_branch() {
  local name="$1" repo="$2" bin="$3" home="$4" base="${5:-}"
  mkdir -p "$home/.config/worktrunk"
  cat >"$bin/wt" <<'WT'
#!/usr/bin/env bash
[[ " $* " == *" switch "* ]] || { printf '{"commands":[]}\n'; exit 0; }
branch="" base=HEAD
while [[ $# -gt 0 ]]; do
  case "$1" in
    --create) branch="$2"; shift 2 ;;
    --base) base="$2"; shift 2 ;;
    *) shift ;;
  esac
done
main="$(git worktree list --porcelain | awk '/^worktree / { print substr($0, 10); exit }')"
git -C "$main" worktree add -q -b "$branch" "$main.$branch" "$base"
WT
  cat >"$bin/herdr-app" <<'HERDR'
#!/bin/sh
printf '%s\n' '{"space":"sp1"}'
HERDR
  chmod +x "$bin/wt" "$bin/herdr-app"
  _pi_ready
  cat >"$home/.config/worktrunk/herdr-layout.sh" <<HELPER
_wt_herdr_keep_user_focus() { :; }
_wt_generate_session_name() { printf 'Lbl'; }
wt_herdr_handoff_agent() { : >"$BATS_TEST_TMPDIR/$name-desk-started"; printf '{"space":"sp1","desk":"desk1"}'; }
_wt_herdr_space_by_folder() { printf 'sp1'; }
_wt_herdr_space_desk() { printf 'desk1'; }
wt_herdr_main_space() { :; }
HELPER
  _bd_stub
  : >"$BD_COMMENTS"
  (
    cd "$repo"
    HOME="$home" PATH="$bin:$PATH" HERDR_APP_BIN="$bin/herdr-app" HANDOFF_GT_TIMEOUT=1 \
      XDG_STATE_HOME="$BATS_TEST_TMPDIR/$name-state" BERCAIL_BIN="$BATS_TEST_TMPDIR/no-bercail" \
      HANDOFF_PI_PROFILE="$HANDOFF_PI_PROFILE" \
      "$ROOT/skills/handoff/scripts/handoff-spawn" \
      --branch feat --stage bstack --issue "$ISSUE" --clean ${base:+--base "$base"}
  )
}
