# shellcheck shell=bash
# Loaded by every .bats file. `isolate` in setup gives the @test its own HOME,
# with every XDG dir and TMPDIR under it, so nothing it runs reaches real state.

ROOT="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
export ROOT
# Beside this file: a nested fixture loads it from here with ROOT elsewhere.
# shellcheck source=tests/tool_path.sh
source "$(dirname "${BASH_SOURCE[0]}")/tool_path.sh"

isolate() {
  # need node looks for the real node with these: a mise shim reads HOME.
  TEST_REAL_HOME="$HOME" TEST_REAL_PATH="$PATH"
  export HOME="$BATS_TEST_TMPDIR/home"
  export XDG_STATE_HOME="$HOME/.local/state" XDG_CONFIG_HOME="$HOME/.config"
  export XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache"
  export XDG_RUNTIME_DIR="$BATS_TEST_TMPDIR/run" TMPDIR="$BATS_TEST_TMPDIR/tmp"
  # Pi's agent dir follows HOME only when this is unset; set, it is the real one.
  unset PI_CODING_AGENT_DIR
  # What a sweep takes as /tmp: never the real one.
  export BERCAIL_TMP_ROOT="$BATS_TEST_TMPDIR/system-tmp"
  # Entire's plugins (Brain, Graph) and user settings: the test HOME's, never the person's.
  unset ENTIRE_PLUGIN_DIR ENTIRE_CONFIG_DIR
  # Where agents' TMPDIRs go: never the real /var/tmp/bercail-<uid>.
  export BERCAIL_SCRATCH_ROOT="$BATS_TEST_TMPDIR/scratch"
  # Never scan the host's live Pi processes in src/shep/staleCode.ts.
  export BERCAIL_PROC_DIR="$BATS_TEST_TMPDIR/proc"
  mkdir -p "$HOME" "$TMPDIR" "$BERCAIL_TMP_ROOT" "$BERCAIL_PROC_DIR"
  mkdir -m 700 "$XDG_RUNTIME_DIR"
  export DESKTOP_TEST="${BATS_TEST_FILENAME##*/}: $BATS_TEST_DESCRIPTION"
  # bats keeps its BATS_TEST_TIMEOUT watchdog's pid in a local, gone by the time
  # a failed test's exit trap reads it: the watchdog outlives the test, and under
  # set -u (lib/common.sh) the trap dies before it prints the failure.
  [[ -z "${BATS_killer_pid:-}" ]] || declare -g BATS_killer_pid="$BATS_killer_pid"
  # A dev box has node in /usr/bin and the runner does not, so a test that puts
  # its stand-ins before /usr/bin:/bin finds Node here and fails in CI. This
  # stand-in fails it here too, until the test says need node.
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\necho "node: this test did not ask for Node; add need node to it (tests/test_helper.bash)" >&2\nexit 127\n' \
    >"$BATS_TEST_TMPDIR/bin/node"
  chmod +x "$BATS_TEST_TMPDIR/bin/node"
  # No test reaches the real systemd user manager; one that needs systemd-run
  # puts its own stand-in here.
  printf '#!/bin/sh\necho "systemd-run: no user manager in tests" >&2\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/systemd-run"
  chmod +x "$BATS_TEST_TMPDIR/bin/systemd-run"
  # Nor the real 1Password: doctor's op read of the Exa key gets this one.
  printf '#!/bin/sh\necho "op: no 1Password in tests" >&2\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/op"
  chmod +x "$BATS_TEST_TMPDIR/bin/op"
  # The Vitest land fixture also calls isolate, on a closed PATH where gh and
  # pi must be absent. Only Bats runs our teardown.
  if [[ -n "${BATS_TEST_NAME:-}" ]]; then
    local tool guards="$BATS_TEST_TMPDIR/guards"
    mkdir -p "$guards"
    # Keep bin/node off the inherited PATH. Cases can prepend their own fakes.
    for tool in gh gt origin entire pi; do
      # shellcheck disable=SC2016 # record only the name, even with an empty env
      printf '%s\n' '#!/bin/sh' 'echo "${0##*/}" >>"${0%/*}/../unfaked"' 'exit 127' >"$guards/$tool"
    done
    chmod +x "$guards"/*
    export PATH="$guards:$PATH"
  fi
  # Last, once the watchdog's pid is kept: a failure here must not wait it out.
  escaped_to_mise && escaped_to_git || return
  # Nor may git look above the run for a repo (tests/setup_suite.bash).
  export GIT_CEILING_DIRECTORIES="${BATS_RUN_TMPDIR%/*}"
}

# Check even if the caller ignored the exit status and discarded stderr.
check_unfaked() {
  [[ ! -s "$BATS_TEST_TMPDIR/unfaked" ]] || fail "unfaked $(<"$BATS_TEST_TMPDIR/unfaked"); put a stand-in first on PATH"
}

teardown() { check_unfaked; }

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  return 1
}

# A mise shim or command wrapper on PATH runs the real mise, which then reads
# the test's HOME or reaches past a stand-in, and a BASH_ENV can put them back
# in every bash child (bercail-fss). setup_suite drops all three; this fails a
# test whose suite or file setup brought one back.
escaped_to_mise() {
  local dir dirs
  [[ -z "${BASH_ENV:-}" ]] ||
    fail "BASH_ENV is set ($BASH_ENV): a bash child sources it and can put the real mise shims back on PATH; unset it (tests/setup_suite.bash)" || return
  IFS=: read -ra dirs <<<"$PATH"
  for dir in "${dirs[@]}"; do
    case "${dir%/}" in
      */mise/shims | */mise/command-wrappers/bin)
        fail "PATH reaches mise through $dir; drop it (tests/setup_suite.bash), or name the tool's own bin dir" || return
        ;;
    esac
  done
}

# tests/run.sh and setup_suite drop every GIT_* variable; this fails a test
# whose suite or file setup brought one back. A test sets its own
# (GIT_CONFIG_GLOBAL, ...) after isolate.
escaped_to_git() {
  local vars
  vars="$(compgen -e | grep -E '^GIT_' | grep -vx GIT_CEILING_DIRECTORIES | paste -sd ' ' || true)"
  [[ -z "$vars" ]] ||
    fail "$vars set before isolate: git in a fixture would write to the repo or config it names; unset it (tests/setup_suite.bash)" || return
}

# bercail doctor is the compiled one: Node, and this checkout's npm ci
# for a deploy to bundle it from.
need_compiled() {
  need node || return
  [[ -d "$ROOT/node_modules/effect" && -x "$ROOT/node_modules/.bin/vp" ]] || unavailable "no npm ci in $ROOT"
}

# A repo at DIR with one commit.
git_init() {
  local dir="$1"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.email test@example.com
  git -C "$dir" config user.name test
  printf 'base\n' >"$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -qm base
}

# A stand-in pi that runs the git an agent might where git asks for an
# editor: a commit with no -m, a rebase -i and a merge. Its repo's editors
# fail, and they and a merge message offered for editing leave
# $BATS_TEST_TMPDIR/editor-opened, so a wait on one shows instead of hanging.
# A caller sets GIT_MERGE_AUTOEDIT=yes, as a person's shell may.
pi_runs_git_editors() {
  local repo="$BATS_TEST_TMPDIR/editors" opened
  opened="$(printf %q "$BATS_TEST_TMPDIR/editor-opened")"
  git_init "$repo"
  git -C "$repo" config core.editor "echo editor >>$opened && false"
  git -C "$repo" config sequence.editor "echo sequence editor >>$opened && false"
  git -C "$repo" switch -qc side
  git -C "$repo" commit -q --allow-empty -m side
  git -C "$repo" switch -q -
  cat >"$repo/.git/hooks/prepare-commit-msg" <<HOOK
#!/bin/sh
! grep -q 'why this merge is necessary' "\$1" || echo merge edit >>$opened
HOOK
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<PI
#!/usr/bin/env bash
cd $(printf %q "$repo") || exit 9
git commit --allow-empty 2>&1
git rebase -i --root 2>&1
git merge --no-ff side 2>&1
PI
  chmod +x "$repo/.git/hooks/prepare-commit-msg" "$BATS_TEST_TMPDIR/bin/pi"
}

# What pi_runs_git_editors printed: git asked for no editor, so the commit with
# no message stopped at once, and the rebase and the merge went through.
no_git_editor_opened() {
  [[ ! -e "$BATS_TEST_TMPDIR/editor-opened" ]] || fail "git asked for $(<"$BATS_TEST_TMPDIR/editor-opened"): $1" || return
  [[ "$1" == *'Aborting commit due to empty commit message.'* ]] || fail "the commit with no -m: $1" || return
  [[ "$1" == *'Successfully rebased'* ]] || fail "the rebase -i: $1" || return
  [[ "$1" == *'Merge made by'* ]] || fail "the merge: $1"
}

# The tools a test cannot run without. CI installs them all, so there a missing
# one fails the test; anywhere else the test skips and says which.
need() {
  local tool
  for tool in "$@"; do
    if [[ "$tool" == node ]]; then
      need_node || return
    else
      command -v "$tool" >/dev/null 2>&1 || unavailable "$tool not found"
    fi
  done
}

# Swap isolate's node stand-in for one that runs the real node. A wrapper, not
# a symlink: a test that later writes its own bin/node must not write through.
need_node() {
  local node
  node="$(HOME="$TEST_REAL_HOME" PATH="$TEST_REAL_PATH" node -p process.execPath 2>/dev/null || true)"
  [[ -n "$node" ]] || unavailable "node not found" || return
  printf '#!/bin/sh\nexec %q "$@"\n' "$node" >"$BATS_TEST_TMPDIR/bin/node"
}

# The same rule for a need that is not one command on PATH.
unavailable() {
  [[ -z "${CI:-}" ]] || fail "$1; CI must provide it (.github/workflows/ci.yml)" || return
  skip "$1"
}

# Run a command as from the person's terminal, on a pty from util-linux script(1):
# its stdout and stderr together, line ends as the command wrote them, and its status.
on_tty() {
  local rc=0 out
  need script
  out="$(SHELL=/bin/bash script -qec "$(printf '%q ' "$@")" /dev/null </dev/null)" || rc=$?
  printf '%s\n' "${out//$'\r'/}"
  return "$rc"
}

# The OSC 7577 bodies in $1, a line each.
osc_reports() {
  local re=$'\e]7577;([^\a\e]*)\a' rest="$1"
  while [[ "$rest" =~ $re ]]; do
    printf '%s\n' "${BASH_REMATCH[1]}"
    rest="${rest#*"${BASH_REMATCH[0]}"}"
  done
}

# The installed Pi for a live proof, or nothing. Never a mise shim: one
# reinstalls Pi once HOME has moved. Only a test tagged live may run it, so the
# unit run (tests/run.sh) never does.
real_pi() {
  # Look on the PATH from before isolate put the pi guard first.
  local pi="" PATH="$TEST_REAL_PATH"
  [[ " ${BATS_TEST_TAGS[*]} " == *" live "* ]] || fail "real Pi in a test not tagged live: $BATS_TEST_DESCRIPTION" || return
  if command -v mise >/dev/null 2>&1; then
    pi="$(mise which pi 2>/dev/null || true)"
  fi
  if [[ -z "$pi" || ! -x "$pi" || "$pi" == */mise/shims/* ]]; then
    pi="$(command -v pi 2>/dev/null || true)"
    [[ -n "$pi" && "$pi" != */mise/shims/* && -x "$pi" ]] || pi=""
  fi
  printf '%s' "$pi"
}

# Whether Pi version $1 is at least major.minor $2.
pi_at_least() {
  node -e 'const [a, b] = process.argv[1].split(".").map(Number); const [x, y] = process.argv[2].split(".").map(Number);
    process.exit(a > x || (a === x && b >= y) ? 0 : 1)' "$1" "$2"
}
