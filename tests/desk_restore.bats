#!/usr/bin/env bats
# Desks come back after a reboot: a live restore through bin/bercail, and what
# an update removes. The restore's cases, compiled, are tests/desk_restore.test.ts's.
# Nothing here reaches a real hc core or the real home.
# The libraries read YES, DRY_RUN and DESK_*, and call the overrides.
# shellcheck disable=SC2034,SC2329

setup() {
  load test_helper
  isolate
  # Pipeline assertions (sort | sed, and the libraries' own pipes) must still fail the test.
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin" "$XDG_RUNTIME_DIR" "$HOME"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" HC_BIN="$BATS_TEST_TMPDIR/bin/hc"
  export DESK_RESTORE_POLL=0 INSTALL_SRC="$ROOT"
  YES=1
  DRY_RUN=0
  hash -r

  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/detect.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/desk.sh"

  # This machine may really be Omarchy. The test HOME says which one it is.
  is_omarchy() { [[ -d "$HOME/.local/share/omarchy" ]]; }

  mkdir -p "$BERCAIL_SHARE_DIR/pi"
  printf '["pi"]\n' >"$BERCAIL_SHARE_DIR/pi/lead.json"
  RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  SENT="$BATS_TEST_TMPDIR/sent"
  TERMS="$BATS_TEST_TMPDIR/terms"
  mkdir -p "$TERMS"
  date +%s >"$BATS_TEST_TMPDIR/shutdown"
  install_hc
  install_journalctl
  install_ps
  # The pi a desk ran, new enough for the lead.
  DESK_PI_BIN="$BATS_TEST_TMPDIR/desk-pi/pi"
  mkdir -p "$BATS_TEST_TMPDIR/desk-pi"
  printf '#!/bin/sh\n[ "$1" != --version ] || echo 99.0.0\n' >"$DESK_PI_BIN"
  chmod +x "$DESK_PI_BIN"

  bare='{"state":"live","reason":null,"reported":false,"pid":7,"argv":["/usr/bin/bash"],
    "foreground":{"name":"bash","pid":7,"argv":["/usr/bin/bash"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
  running='{"state":"live","reason":null,"reported":true,"pid":9,"argv":["bercail-desk-agent"],
    "foreground":{"name":"pi","pid":9,"argv":["pi"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
}

install_hc() {
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<EOF
#!/usr/bin/env bash
case "\$1" in
  ls) jq -cs '{terminals: [.[] | {address, name, state}]}' "$TERMS"/*.json ;;
  get)
    [[ -f "$TERMS/\$2.json" ]] || exit 3
    cat "$TERMS/\$2.json"
    ;;
  send) printf '%s %s\n' "\$2" "\$3" >>"$SENT" ;;
esac
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
}

install_journalctl() {
  cat >"$BATS_TEST_TMPDIR/bin/journalctl" <<EOF
#!/usr/bin/env bash
printf '%s.612821 omarchy systemd[1]: Unmounted.\n' "\$(cat "$BATS_TEST_TMPDIR/shutdown")"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/journalctl"
}

# The gather asks ps whether a process names a session. The real one lists the
# whole machine, where another run of this file names the same sessions (bercail-alnd).
# This one lists none.
install_ps() {
  cat >"$BATS_TEST_TMPDIR/bin/ps" <<EOF
#!/usr/bin/env bash
[[ "\$*" == "-eo args=" ]] || { echo "ps stand-in: unexpected \$*" >&2; exit 2; }
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/ps"
}

terminal() { # address json
  jq -c --arg a "$1" '. + {address: $a}' <<<"$2" >"$TERMS/$1.json"
}

put_record() { # address session age-before-shutdown
  mkdir -p "$RECORDS"
  jq -n --arg a "$1" --arg s "$2" --arg cwd "$BATS_TEST_TMPDIR" --arg pi "$DESK_PI_BIN" \
    '{address: $a, session: $s, harness: "pi", pi: $pi, cwd: $cwd, issue: "x-1", space: "sp1", args: []}' >"$RECORDS/$1.json"
  touch -d "@$(($(cat "$BATS_TEST_TMPDIR/shutdown") - $3))" "$RECORDS/$1.json"
}

install_systemctl() {
  cat >"$BATS_TEST_TMPDIR/bin/systemctl" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/systemctl-calls"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/systemctl"
  hash -r
}

@test "bercail desk restore types into the fresh desk only, and drops the record of a terminal that ended" {
  local out
  need node
  terminal t1 "$bare"; put_record t1 ses_fresh 60
  terminal t2 "$bare"; put_record t2 ses_stale 7200
  terminal t3 "$running"; put_record t3 ses_up 30
  terminal t4 "$bare"
  put_record t5 ses_removed 60
  out="$("$ROOT/bin/bercail" desk restore)" || fail "restore: $out"
  [[ "$out" == "t1     resumed  x-1  ses_fresh  $BATS_TEST_TMPDIR
t2     skip: closed before the shutdown  (x-1)
t3     skip: already running  (x-1)
t4     skip: no record: see the desk-restore skill
1 came back" ]] || fail "output: $out"
  [[ "$(cat "$SENT")" == "t1 cd $BATS_TEST_TMPDIR && TERM=xterm-256color COLORTERM=truecolor exec bercail-desk-agent $DESK_PI_BIN --session-id ses_fresh" ]] \
    || fail "typed: $(cat "$SENT")"
  [[ ! -e "$RECORDS/t5.json" ]] || fail "the record of a terminal that ended stays"
  [[ -f "$RECORDS/t2.json" ]] || fail "a stale record of a live terminal went"
}

@test "an update removes the boot restore an older bercail installed" {
  local staged="$BERCAIL_SHARE_DIR/omarchy/bercail-desk-restore.hook"
  install_systemctl
  # Omarchy, with omarchy-hook-install: the host that used to get the hook.
  mkdir -p "$HOME/.local/share/omarchy"
  printf '#!/bin/sh\necho "$*" >>"%s"\n' "$BATS_TEST_TMPDIR/hook-installs" \
    >"$BATS_TEST_TMPDIR/bin/omarchy-hook-install"
  chmod +x "$BATS_TEST_TMPDIR/bin/omarchy-hook-install"
  hash -r
  mkdir -p "${OMARCHY_POST_BOOT_HOOK%/*}" "${staged%/*}" "${DESK_RESTORE_UNIT%/*}"
  touch "$OMARCHY_POST_BOOT_HOOK" "$staged" "$DESK_RESTORE_UNIT"
  deploy_finalize_permissions >/dev/null
  [[ ! -e "$OMARCHY_POST_BOOT_HOOK" ]] || fail "the post-boot hook stays"
  [[ ! -e "$staged" ]] || fail "the hook's staged copy stays"
  [[ ! -e "$DESK_RESTORE_UNIT" ]] || fail "the systemd unit stays"
  grep -qx -- '--user disable bercail-desk-restore.service' "$BATS_TEST_TMPDIR/systemctl-calls" \
    || fail "the unit is not disabled: $(cat "$BATS_TEST_TMPDIR/systemctl-calls")"
  [[ ! -e "$BATS_TEST_TMPDIR/hook-installs" ]] || fail "an update installs a hook: $(cat "$BATS_TEST_TMPDIR/hook-installs")"
  # Nothing left: a second update has nothing to remove.
  rm -f "$BATS_TEST_TMPDIR/systemctl-calls"
  deploy_finalize_permissions >/dev/null
  [[ ! -e "$BATS_TEST_TMPDIR/systemctl-calls" ]] || fail "a second update called systemctl"
}

@test "uninstall removes the desk restore hook" {
  mkdir -p "$(dirname "$OMARCHY_POST_BOOT_HOOK")"
  touch "$OMARCHY_POST_BOOT_HOOK"
  remove_desk_restore >/dev/null
  [[ ! -e "$OMARCHY_POST_BOOT_HOOK" ]] || fail "uninstall removes the hook"
}
