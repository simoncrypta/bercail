#!/usr/bin/env bats
# A scratch HOME must not share the account's runtime dir, where herdr-core's
# socket is (bercail-epeh): lib/common.sh refuses it, and bercail sandbox moves
# HOME, the XDG dirs and the runtime dir into one folder. A stand-in hc logs
# each call with the paths it would reach.

setup() {
  load test_helper
  isolate
  need getent
  ACCOUNT_HOME="$(getent passwd "$(id -u)" | cut -d: -f6)"
  [[ -n "$ACCOUNT_HOME" && "$ACCOUNT_HOME" != "$HOME" ]] || unavailable "no passwd home for uid $(id -u)"
  ACCOUNT_RUN="/run/user/$(id -u)"
  export CALLS="$BATS_TEST_TMPDIR/hc.log"
  # shellcheck disable=SC2016 # expands when the stand-in runs
  printf '#!/bin/sh\nprintf "%%s|%%s|%%s|%%s|%%s\\n" "$*" "$HOME" "$XDG_RUNTIME_DIR" "${HC_SOCKET-unset}" "${DBUS_SESSION_BUS_ADDRESS-unset}" >>"$CALLS"\nexit 3\n' \
    >"$BATS_TEST_TMPDIR/bin/hc"
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

@test "a bercail command in a scratch HOME with the account's runtime dir stops before its first hc call" {
  XDG_RUNTIME_DIR="$ACCOUNT_RUN" run "$ROOT/bin/bercail" desk prompt t1
  [[ "$status" -eq 1 && "$output" == *"XDG_RUNTIME_DIR is still your account's $ACCOUNT_RUN"*"bercail sandbox <dir> -- <command>"* ]] \
    || fail "not refused ($status): $output"
  [[ ! -e "$CALLS" ]] || fail "hc ran: $(cat "$CALLS")"
}

# --help: install.sh loads lib/common.sh before it reads its options, and a
# regression must not install anything.
@test "install.sh in a scratch HOME with the account's runtime dir stops as it loads, before it reads its options" {
  XDG_RUNTIME_DIR="$ACCOUNT_RUN" run bash "$ROOT/install.sh" --help
  [[ "$status" -eq 1 && "$output" == *"bercail sandbox <dir> -- <command>"* ]] || fail "not refused ($status): $output"
}

@test "bercail sandbox gives a command its own HOME and 0700 runtime dir, so its hc calls reach only the box's socket" {
  local box="$BATS_TEST_TMPDIR/box"
  need_compiled # desk prompt is the compiled bercail's
  XDG_RUNTIME_DIR="$ACCOUNT_RUN" HC_SOCKET="$ACCOUNT_RUN/herdr-core/default.sock" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$ACCOUNT_RUN/bus" \
    run "$ROOT/bin/bercail" sandbox "$box" -- "$ROOT/bin/bercail" desk prompt t1
  [[ "$output" == *"no live terminal t1"* ]] || fail "bercail did not reach hc in the sandbox ($status): $output"
  [[ "$(cat "$CALLS")" == "get t1 --json|$box/home|$box/run|unset|unset" ]] || fail "hc saw: $(cat "$CALLS")"
  [[ "$(stat -c %a "$box" "$box/run")" == $'700\n700' ]] || fail "not private: $(stat -c '%a %n' "$box" "$box/run")"
}

@test "bercail sandbox refuses a box that is a link, and makes nothing where it points" {
  mkdir "$BATS_TEST_TMPDIR/elsewhere"
  ln -s "$BATS_TEST_TMPDIR/elsewhere" "$BATS_TEST_TMPDIR/box"
  run "$ROOT/bin/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- true
  [[ "$status" -eq 1 && "$output" == *"not a folder of yours"* ]] || fail "not refused ($status): $output"
  [[ -z "$(find "$BATS_TEST_TMPDIR/elsewhere" -mindepth 1 -print -quit)" ]] || fail "it wrote through the link"
}

@test "bercail sandbox refuses a reused box whose run is a link, before it changes anything or runs the command" {
  local box="$BATS_TEST_TMPDIR/box"
  mkdir -m 0700 "$box" && mkdir -m 0755 "$BATS_TEST_TMPDIR/elsewhere"
  ln -s "$BATS_TEST_TMPDIR/elsewhere" "$box/run"
  run "$ROOT/bin/bercail" sandbox "$box" -- touch "$BATS_TEST_TMPDIR/ran"
  [[ "$status" -eq 1 && "$output" == *"$box/run: not a folder of yours"* ]] || fail "not refused ($status): $output"
  [[ "$(stat -c %a "$BATS_TEST_TMPDIR/elsewhere")" == 755 ]] || fail "it changed the mode where run points"
  [[ ! -e "$BATS_TEST_TMPDIR/ran" && ! -e "$box/home" ]] || fail "it went on"
}

@test "bercail sandbox refuses a box others can write to" {
  mkdir -m 0777 "$BATS_TEST_TMPDIR/box"
  chmod 0777 "$BATS_TEST_TMPDIR/box"
  run "$ROOT/bin/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- true
  [[ "$status" -eq 1 && "$output" == *"others can write to it"* ]] || fail "not refused ($status): $output"
}

@test "a deployed bercail, whose libs are not beside it or under the scratch HOME, still runs a sandbox" {
  mkdir "$BATS_TEST_TMPDIR/deployed"
  cp "$ROOT/bin/bercail" "$BATS_TEST_TMPDIR/deployed/bercail"
  XDG_RUNTIME_DIR="$ACCOUNT_RUN" run "$BATS_TEST_TMPDIR/deployed/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- hc ls
  [[ "$(cat "$CALLS")" == "ls|$BATS_TEST_TMPDIR/box/home|$BATS_TEST_TMPDIR/box/run|unset|unset" ]] \
    || fail "the command did not run in the box ($status): $output"
}

@test "bercail sandbox takes a relative DIR as the folder under the working dir, whatever CDPATH says" {
  cd "$BATS_TEST_TMPDIR"
  CDPATH=. run "$ROOT/bin/bercail" sandbox box -- hc ls
  [[ "$(cat "$CALLS")" == "ls|$BATS_TEST_TMPDIR/box/home|$BATS_TEST_TMPDIR/box/run|unset|unset" ]] \
    || fail "hc saw ($status): $(cat "$CALLS")"
}
