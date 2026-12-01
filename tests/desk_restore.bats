#!/usr/bin/env bats
# Desks come back after a reboot: which records get resumed, what gets typed, and
# how it is wired. Nothing here reaches a real hc core or the real home.
# The libraries read YES, DRY_RUN, DESK_* and BERCAIL_PACKAGED, and call the overrides.
# shellcheck disable=SC2034,SC2329

setup() {
  load test_helper
  isolate
  # Pipeline assertions (sort | sed, and the libraries' own pipes) must still fail the test.
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin" "$XDG_RUNTIME_DIR/herdr-core" "$HOME"
  # A mise shim reads $HOME, which the test replaces: take the real node now.
  NODE="$(type -ap node | grep -v '/mise/shims/' | head -1 || true)"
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

  # Most cases exercise restore planning, not profile composition.
  mkdir -p "$BERCAIL_SHARE_DIR/pi"
  printf '["pi"]\n' >"$BERCAIL_SHARE_DIR/pi/lead.json"
  RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  SENT="$BATS_TEST_TMPDIR/sent"
  TERMS="$BATS_TEST_TMPDIR/terms"
  MARKER="$XDG_RUNTIME_DIR/bercail-desk-restore.done"
  SOCK="$XDG_RUNTIME_DIR/herdr-core/default.sock"
  mkdir -p "$TERMS"
  install_hc
  install_journalctl
  install_notify_send
  install_ps
  # The pi a desk ran, new enough for the lead.
  DESK_PI_BIN="$BATS_TEST_TMPDIR/desk-pi/pi"
  mkdir -p "$BATS_TEST_TMPDIR/desk-pi"
  fake_pi "$DESK_PI_BIN" 99.0.0

  SHUTDOWN=1000000
  fresh=$((SHUTDOWN - 60))
  bare='{"state":"live","reason":null,"reported":false,"pid":7,"argv":["/usr/bin/bash"],
    "foreground":{"name":"bash","pid":7,"argv":["/usr/bin/bash"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
  running='{"state":"live","reason":null,"reported":true,"pid":9,"argv":["bercail-desk-agent"],
    "foreground":{"name":"pi","pid":9,"argv":["pi"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
  busy="$(jq -c '.foreground = {name: "vim", pid: 11}' <<<"$bare")"
  inner="$(jq -c '.reported = true' <<<"$bare")"
  parked="$(jq -c '.reason = "stopped_by_restart" | .foreground = null | .pid = null' <<<"$bare")"
  starting="$(jq -c '.foreground = null' <<<"$bare")"
  finished="$(jq -c '.state = "finished" | .reason = "exited"' <<<"$bare")"
  plain="$(jq -c '.labels = {}' <<<"$bare")"
  sibling="$(jq -c '.labels = {"bercail.role": "bstack-builder", "bercail.space": "sp1"}' <<<"$bare")"
  working="$(jq -c '.labels = {"bercail.role": "bstack-judge", "bercail.space": "sp1"}
    | .foreground = {name: "pi", pid: 12} | .records = {"0199-judge": {"app": "pi", "state": "working"}}' <<<"$running")"
}

expect() { [[ "$1" == "$2" ]] || fail "$3: got '$1', want '$2'"; }

# Polls a signal. The hook backgrounds its restore; a fixed sleep would race it.
wait_for() {
  local _
  for _ in $(seq 1 100); do
    if eval "$1"; then return 0; fi
    sleep 0.1
  done
  fail "timed out: $1"
}

record() { # session [harness] [space]
  jq -cn --arg s "$1" --arg h "${2:-pi}" --arg sp "${3:-sp1}" \
    '{session: $s, harness: $h, space: $sp, cwd: "/w", issue: "x-1", args: []}'
}

fact() {
  jq -cn --arg a "$1" --argjson r "$2" --argjson m "$3" --argjson t "$4" \
    --argjson c "${5:-true}" --argjson p "${6:-false}" \
    --argjson o "${7:-[]}" \
    '{address: $a, record: $r, mtime: $m, terminal: $t, cwd_exists: $c, in_ps: $p, open_sessions: $o}'
}

verdict() {
  printf '%s\n' "$@" | jq -s . | desk_restore_plan "$SHUTDOWN" | jq -r '.[] | "\(.address) \(.action) \(.why)"'
}

one() { verdict "$(fact t1 "$@")"; }

install_hc() {
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<EOF
#!/usr/bin/env bash
case "\$1" in
  ls)
    [[ ! -f "$BATS_TEST_TMPDIR/hc-down" ]] || exit 1
    if [[ -f "$BATS_TEST_TMPDIR/hc-fails" ]]; then
      n="\$(cat "$BATS_TEST_TMPDIR/hc-fails")"
      if [[ "\$n" != 0 ]]; then
        printf '%s' "\$((n - 1))" >"$BATS_TEST_TMPDIR/hc-fails"
        exit 1
      fi
    fi
    shift
    label=""
    while ((\$#)); do
      if [[ "\$1" == --label ]]; then
        label="\${2:-}"
        shift 2
      elif [[ "\$1" == --label=* ]]; then
        label="\${1#--label=}"
        shift
      else
        shift
      fi
    done
    if [[ -n "\$label" ]]; then
      key="\${label%%=*}"
      val="\${label#*=}"
      jq -cs --arg k "\$key" --arg v "\$val" \
        '{terminals: [.[] | select(.labels[\$k] == \$v) | {address, state}]}' "$TERMS"/*.json
    else
      jq -cs '{terminals: [.[] | {address, name, state}]}' "$TERMS"/*.json
    fi
    ;;
  run)
    if [[ -f "$BATS_TEST_TMPDIR/hc-run-fails" ]]; then
      n="\$(cat "$BATS_TEST_TMPDIR/hc-run-fails")"
      if [[ "\$n" != 0 ]]; then
        printf '%s' "\$((n - 1))" >"$BATS_TEST_TMPDIR/hc-run-fails"
        exit 1
      fi
    fi
    printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/hc-runs"
    ;;
  get)
    [[ ! -f "$BATS_TEST_TMPDIR/hc-down" ]] || exit 1
    [[ -f "$TERMS/\$2.json" ]] || exit 3
    nfile="$BATS_TEST_TMPDIR/gets-\$2"
    n=0
    [[ -f "\$nfile" ]] && n="\$(cat "\$nfile")"
    printf '%s' "\$((n + 1))" >"\$nfile"
    if [[ -f "$BATS_TEST_TMPDIR/busy-on-refetch" && "\$n" -ge 1 ]]; then
      jq -c '.foreground = {name: "vim", pid: 11}' "$TERMS/\$2.json"
    else
      cat "$TERMS/\$2.json"
    fi
    ;;
  send)
    [[ ! -f "$BATS_TEST_TMPDIR/hc-send-fail" ]] || exit 1
    printf '%s %s\n' "\$2" "\$3" >>"$SENT"
    ;;
  server)
    # The running core's version: by default one from before Herdr's own resume.
    [[ "\$*" == "server status --json" ]] || exit 2
    if [[ -f "$BATS_TEST_TMPDIR/core-fails" ]]; then
      n="\$(cat "$BATS_TEST_TMPDIR/core-fails")"
      if [[ "\$n" != 0 ]]; then
        printf '%s' "\$((n - 1))" >"$BATS_TEST_TMPDIR/core-fails"
        exit 1
      fi
    fi
    printf '{"pid":4,"version":"%s"}\n' "\$(cat "$BATS_TEST_TMPDIR/core-version" 2>/dev/null || echo 0.1.22)"
    ;;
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
# This one lists $PS_ARGS, a line per process.
install_ps() {
  PS_ARGS="$BATS_TEST_TMPDIR/ps-args"
  cat >"$BATS_TEST_TMPDIR/bin/ps" <<EOF
#!/usr/bin/env bash
[[ "\$*" == "-eo args=" ]] || { echo "ps stand-in: unexpected \$*" >&2; exit 2; }
cat "$PS_ARGS" 2>/dev/null || true
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/ps"
}

# Captures boot notifications so a passing restore never calls the real notify-send.
install_notify_send() {
  cat >"$BATS_TEST_TMPDIR/bin/notify-send" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/notified"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/notify-send"
}

terminal() { # address json
  jq -c --arg a "$1" '. + {address: $a}' <<<"$2" >"$TERMS/$1.json"
}

put_record() { # address session age-before-shutdown [harness] [pi, a fit one by default; "" for none]
  mkdir -p "$RECORDS"
  jq -n --arg a "$1" --arg s "$2" --arg cwd "$BATS_TEST_TMPDIR" --arg h "${4:-pi}" --arg pi "${5-$DESK_PI_BIN}" \
    '{address: $a, session: $s, harness: $h, pi: $pi, cwd: $cwd, issue: "x-1", space: "sp1", args: []}' >"$RECORDS/$1.json"
  touch -d "@$(($(cat "$BATS_TEST_TMPDIR/shutdown") - $3))" "$RECORDS/$1.json"
}

fake_pi() { # path version: a pi that answers --version
  printf '#!/bin/sh\n[ "$1" != --version ] || echo %s\n' "$2" >"$1"
  chmod +x "$1"
}

reset_pass() {
  rm -rf "$RECORDS" "$SENT" "$XDG_RUNTIME_DIR/bercail/open-sessions"
  rm -f "$TERMS"/*.json "$BATS_TEST_TMPDIR"/gets-* "$BATS_TEST_TMPDIR/hc-fails" \
    "$BATS_TEST_TMPDIR/busy-on-refetch" "$BATS_TEST_TMPDIR/hc-send-fail"
  date +%s >"$BATS_TEST_TMPDIR/shutdown"
  DESK_TYPED=()
}

# A unix socket file at $1, as the core's would be: node binds it and exits.
# Bound from its folder: a path is at most 107 bytes, and an agent's TMPDIR
# under ~/.cache makes the full one longer.
BIND_JS='require("node:net").createServer().listen(process.argv[1], () => process.exit(0))'
make_socket() {
  [[ -n "$NODE" ]] || unavailable "node (not a mise shim) not found" || return
  (cd "$(dirname "$1")" && "$NODE" -e "$BIND_JS" "./$(basename "$1")")
}

# --boot waits forever without the core socket. Tests that are not about that wait create it.
ensure_core_socket() {
  mkdir -p "$(dirname "$SOCK")"
  [[ -S "$SOCK" ]] || make_socket "$SOCK"
}

claim_file() { # pid ticks session
  mkdir -p "$XDG_RUNTIME_DIR/bercail/open-sessions"
  jq -n --argjson pid "$1" --arg ticks "$2" --arg s "$3" \
    '{pid: $pid, start_ticks: $ticks, sessions: [$s]}' \
    >"$XDG_RUNTIME_DIR/bercail/open-sessions/$1.json"
}

start_ticks() {
  local stat
  stat="$(<"/proc/$1/stat")"
  awk '{ print $20 }' <<<"${stat##*)}"
}

install_systemctl() {
  cat >"$BATS_TEST_TMPDIR/bin/systemctl" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/systemctl-calls"
[[ "\$*" != "--user show-environment" ]] || printf 'HOME=%s\n' "\$HOME"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/systemctl"
  hash -r
}

fake_omarchy() {
  cat >"$BATS_TEST_TMPDIR/bin/omarchy-hook-install" <<'EOF'
#!/bin/bash
set -e
mkdir -p "$HOME/.config/omarchy/hooks/$1.d"
cp -- "$2" "$HOME/.config/omarchy/hooks/$1.d/$(basename -- "$2")"
chmod 755 "$HOME/.config/omarchy/hooks/$1.d/$(basename -- "$2")"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/omarchy-hook-install"
  hash -r
}

# The five desks the dry-run and the real restore both start from.
arrange_five() {
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_fresh 60
  terminal t2 "$bare"; put_record t2 ses_stale 7200
  terminal t3 "$running"; put_record t3 ses_up 30
  terminal t4 "$bare"
  put_record t5 ses_removed 60
}

@test "only a record written in the ten minutes before the shutdown comes back" {
  expect "$(one "$(record ses_a)" "$fresh" "$bare")" "t1 resume " "written just before the shutdown"
  expect "$(one "$(record ses_a)" $((SHUTDOWN - 600)) "$bare")" "t1 resume " "exactly at the window's edge"
  expect "$(one "$(record ses_a)" $((SHUTDOWN - 601)) "$bare")" "t1 skip closed before the shutdown" "stale by a second"
  expect "$(one "$(record ses_a)" $((SHUTDOWN - 86400)) "$bare")" "t1 skip closed before the shutdown" "stale by a day"
  expect "$(one "$(record ses_a)" $((SHUTDOWN + 5000)) "$bare")" "t1 resume " "this boot, after a core restart"
}

@test "nothing is typed unless the desk sits at a bare shell" {
  expect "$(one "$(record ses_a)" "$fresh" "$running")" "t1 skip already running" "an agent is up"
  expect "$(one "$(record ses_a)" "$fresh" "$busy")" "t1 skip already running" "the shell is running something"
  expect "$(one "$(record ses_a)" "$fresh" "$inner")" "t1 skip already running" "something reports status"
  expect "$(one "$(record ses_a)" "$fresh" "$parked")" "t1 wait hc is recovering it" "parked by a core stop"
  expect "$(one "$(record ses_a)" "$fresh" "$starting")" "t1 wait hc is recovering it" "shell not up yet"
  expect "$(one "$(record ses_a)" "$fresh" null)" "t1 gone terminal ended" "terminal removed"
  expect "$(one "$(record ses_a)" "$fresh" "$finished")" "t1 gone terminal ended" "a quit desk stays quit"
  expect "$(one "$(record ses_a)" "$fresh" "$plain")" "t1 skip not a desk" "unlabelled terminal"
}

@test "a shell is bare only when hc shows it runs no command: Herdr's resume launcher, a script or no argv are running" {
  local argv
  for argv in '["/usr/bin/bash","-ic","exec \"$1\" __resume \"$2\" --first","/usr/bin/bash","/h","/f"]' \
    '["bash","-c","x"]' '["-bash","-lic","x"]' '["bash","/s/script.sh"]' '[]' null; do
    expect "$(one "$(record ses_a)" "$fresh" "$(jq -c --argjson a "$argv" '.foreground.argv = $a' <<<"$bare")")" \
      "t1 skip already running" "a shell at $argv"
  done
  for argv in '["-bash"]' '["/usr/bin/zsh","-l"]' '["bash","-i"]'; do
    expect "$(one "$(record ses_a)" "$fresh" "$(jq -c --argjson a "$argv" '.foreground.argv = $a' <<<"$bare")")" \
      "t1 resume " "a shell at $argv"
  done
}

@test "a desk without a session, folder or free session stays a shell" {
  local got held
  expect "$(one null 0 "$bare")" "t1 skip no record: see the desk-restore skill" "no record"
  expect "$(one "$(record '')" "$fresh" "$bare")" "t1 skip no session yet" "never reached a turn"
  expect "$(one "$(record ses_a pi sp2)" "$fresh" "$bare")" "t1 skip record is for another space" "wrong space"
  expect "$(one "$(record ses_a other)" $((SHUTDOWN - 86400)) "$bare")" \
    "t1 skip closed before the shutdown" "a pre-Pi record is stale"
  expect "$(one "$(record ses_a)" "$fresh" "$bare" false)" "t1 skip folder is gone: /w" "worktree removed"
  expect "$(one "$(record ses_a)" "$fresh" "$bare" true true)" "t1 skip session is open elsewhere" "a process has it"
  got="$(verdict "$(fact t1 "$(record ses_a)" "$fresh" "$bare")" "$(fact t2 "$(record ses_a)" "$fresh" "$running")")"
  expect "$got" $'t1 skip session is open elsewhere\nt2 skip already running' "another desk runs it"
  got="$(verdict "$(fact t1 "$(record ses_a)" "$fresh" "$bare")" "$(fact t2 "$(record ses_a)" "$fresh" "$bare")")"
  expect "$got" $'t1 resume \nt2 skip session is open elsewhere' "two records, one session: one desk"
  held="$(jq -c '.labels = {} | .records = {"ses_a": {"app": "pi", "state": "idle"}}' <<<"$running")"
  got="$(verdict "$(fact t1 "$(record ses_a)" "$fresh" "$bare")" "$(fact t9 null 0 "$held")")"
  expect "$got" "t1 skip session is open elsewhere" "ordinary terminal records hold the session"
  expect "$(one "$(record ses_a)" "$fresh" "$bare" true false '["ses_a"]')" \
    "t1 skip session is open elsewhere" "a live claim holds the session"
}

@test "a Pi desk resumes" {
  expect "$(one "$(record 0199-pi pi)" "$fresh" "$bare")" "t1 resume " "pi resumes"
}

@test "hc siblings are left alone and do not block their desk" {
  local got
  got="$(verdict "$(fact t1 "$(record 0199-pi pi)" "$fresh" "$bare")" "$(fact t2 null 0 "$sibling")" \
    "$(fact t3 null 0 "$(jq -c '.reason = "stopped_by_restart" | .foreground = null' <<<"$sibling")")" \
    "$(fact t4 null 0 "$working")")"
  expect "$got" "t1 resume " "siblings are not resumed and do not hold the desk back"
}

restore_profile() {
  jq -n '["pi", "--model", "lead/model:high", "-e", "/profile/guard.ts", "-e", "/profile/bridge.ts", "--append-system-prompt", "/profile/instructions.md"]' \
    >"$BERCAIL_SHARE_DIR/pi/lead.json"
  mkdir -p "$LOCAL_BIN"
  ln -s "$ROOT/bin/bercail-desk-agent" "$LOCAL_BIN/bercail-desk-agent"
  printf '#!/bin/bash\njq -nc --args '\''$ARGS.positional'\'' -- "$@"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
}

@test "restoring an old plain Pi record loads the current guarded lead and keeps its session" {
  restore_profile
  local rec cmd out
  rec="$(jq -nc --arg cwd "$BATS_TEST_TMPDIR" '{session:"0199-old", cwd:$cwd, args:[]}')"
  cmd="$(desk_resume_command "$rec" pi)"
  out="$(bash -c "$cmd")" || fail "restore: $out"
  [[ "$out" == '["--append-system-prompt","","--session-id","0199-old","--model","lead/model:high","-e","/profile/guard.ts","-e","/profile/bridge.ts","--append-system-prompt","/profile/instructions.md"]' ]] \
    || fail "the old plain desk did not resume on the guarded lead: $out"
}

@test "restoring an old plain Pi record keeps its model and tool flags without duplicating the default model" {
  restore_profile
  local args rec cmd out
  for args in '["--model","saved/model:low","--tools","read,grep"]' '["--model=saved/model:low","--tools","read,grep"]'; do
    rec="$(jq -nc --arg cwd "$BATS_TEST_TMPDIR" --argjson args "$args" '{session:"0199-old", cwd:$cwd, args:$args}')"
    cmd="$(desk_resume_command "$rec" pi)"
    out="$(bash -c "$cmd")" || fail "restore: $out"
    jq -e --argjson saved "$args" '. == (["--append-system-prompt","","--session-id","0199-old","-e","/profile/guard.ts","-e","/profile/bridge.ts","--append-system-prompt","/profile/instructions.md"] + $saved)' \
      <<<"$out" >/dev/null || fail "restore changed the saved model or flags: $out"
  done
}

@test "restoring a guarded lead or read-only reviewer replays only its recorded profile" {
  restore_profile
  local extension rec cmd out
  for extension in guard review; do
    rec="$(jq -nc --arg cwd "$BATS_TEST_TMPDIR" --arg ext "/saved/$extension.ts" \
      '{session:"0199-managed", cwd:$cwd, args:["-e",$ext,"--tools","read,grep,find,ls"]}')"
    cmd="$(desk_resume_command "$rec" pi)"
    out="$(bash -c "$cmd")" || fail "restore: $out"
    jq -e --arg ext "/saved/$extension.ts" '. == ["--append-system-prompt","","--session-id","0199-managed","-e",$ext,"--tools","read,grep,find,ls"]' \
      <<<"$out" >/dev/null || fail "restore mixed the lead into a managed profile: $out"
  done
}

@test "restoring a guarded lead swaps its recorded bridge pin for the deployed lead's" {
  restore_profile
  jq -n '["pi", "-e", "npm:pi-claude-bridge@0.13.0", "-e", "/profile/guard.ts"]' >"$BERCAIL_SHARE_DIR/pi/lead.json"
  local rec cmd out
  rec="$(jq -nc --arg cwd "$BATS_TEST_TMPDIR" \
    '{session:"0199-managed", cwd:$cwd, args:["--model","saved/m:high","-e","npm:pi-claude-bridge@0.12.0","-e","/saved/guard.ts","--name","npm:pi-claude-bridge@0.12.0"]}')"
  cmd="$(desk_resume_command "$rec" pi)"
  out="$(bash -c "$cmd")" || fail "restore: $out"
  jq -e '. == ["--append-system-prompt","","--session-id","0199-managed","--model","saved/m:high","-e","npm:pi-claude-bridge@0.13.0","-e","/saved/guard.ts","--name","npm:pi-claude-bridge@0.12.0"]' \
    <<<"$out" >/dev/null || fail "restore kept the bridge the desk started on: $out"
}

@test "restoring an old plain Pi record without a deployed lead fails with the update command" {
  rm "$BERCAIL_SHARE_DIR/pi/lead.json"
  local out
  if out="$(desk_resume_command "$(record 0199-old)" pi 2>&1)"; then fail "restored without a profile: $out"; fi
  [[ "$out" == *"lead.json is missing; run bercail update"* ]] || fail "restore: $out"
}

@test "restore sends nothing and fails when an old plain desk has no deployed lead" {
  reset_pass
  terminal t1 "$bare"
  put_record t1 0199-old 60
  rm "$BERCAIL_SHARE_DIR/pi/lead.json"
  local out
  if out="$(_desk_restore_pass 0 2>&1)"; then fail "restore reported success without a profile: $out"; fi
  [[ "$out" == *"lead.json is missing; run bercail update"* ]] || fail "restore: $out"
  [[ ! -e "$SENT" ]] || fail "restore sent an empty command: $(cat "$SENT")"
}

@test "restore starts the pi the desk ran, not the first pi on the shell's PATH" {
  restore_profile
  local out cmd
  mkdir -p "$BATS_TEST_TMPDIR/desk-bin"
  printf '#!/bin/bash\n[[ "$1" != --version ]] || { echo 99.0.0; exit; }\necho "desk pi $*"\n' >"$BATS_TEST_TMPDIR/desk-bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/desk-bin/pi"
  reset_pass
  terminal t1 "$bare"
  put_record t1 0199-ran 60 pi "$BATS_TEST_TMPDIR/desk-bin/pi"
  out="$(cmd_desk restore)" || fail "restore: $out"
  cmd="$(sed -n 's/^t1 //p' "$SENT")"
  # The shell's PATH finds restore_profile's pi first, as .bashrc found an older Pi.
  out="$(bash -c "$cmd")" || fail "resume line: $out"
  [[ "$out" == "desk pi --append-system-prompt  --session-id 0199-ran "* ]] || fail "the resume line started another pi: $out"
}

@test "a desk whose recorded pi is gone, a folder, or too old resumes on bercail's pi, and says so" {
  local out min
  min="$(jq -r '.[] | select(.name == "pi") | .min' "$ROOT/lib/deps.json")"
  reset_pass
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 99.0.0
  fake_pi "$BATS_TEST_TMPDIR/old-pi" 0.75.5
  mkdir -p "$BATS_TEST_TMPDIR/replaced/pi"
  terminal t1 "$bare"
  put_record t1 0199-gone 60 pi "$BATS_TEST_TMPDIR/gone/pi"
  terminal t2 "$bare"
  put_record t2 0199-dir 60 pi "$BATS_TEST_TMPDIR/replaced/pi"
  terminal t3 "$bare"
  put_record t3 0199-old 60 pi "$BATS_TEST_TMPDIR/old-pi"
  out="$(cmd_desk restore)" || fail "restore: $out"
  [[ "$out" == *"t1     its pi $BATS_TEST_TMPDIR/gone/pi is gone; starting $BATS_TEST_TMPDIR/bin/pi instead"* ]] || fail "gone: $out"
  [[ "$out" == *"t2     its pi $BATS_TEST_TMPDIR/replaced/pi is gone; starting $BATS_TEST_TMPDIR/bin/pi instead"* ]] || fail "a folder is no pi: $out"
  [[ "$out" == *"t3     its pi $BATS_TEST_TMPDIR/old-pi is Pi 0.75.5, older than the $min bercail needs; starting $BATS_TEST_TMPDIR/bin/pi instead"* ]] \
    || fail "too old: $out"
  [[ "$(grep -c " exec bercail-desk-agent $BATS_TEST_TMPDIR/bin/pi --session-id 0199-" "$SENT")" == 3 ]] || fail "typed: $(cat "$SENT")"
}

@test "a desk whose recorded pi and bercail's are too old stays a shell" {
  local out min
  min="$(jq -r '.[] | select(.name == "pi") | .min' "$ROOT/lib/deps.json")"
  reset_pass
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  fake_pi "$BATS_TEST_TMPDIR/old-pi" 0.75.5
  terminal t1 "$bare"
  put_record t1 0199-old 60 pi "$BATS_TEST_TMPDIR/old-pi"
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "typed a resume line for a pi that cannot run: $(cat "$SENT")"
  [[ "$out" == *"t1     skip: its pi $BATS_TEST_TMPDIR/old-pi is Pi 0.75.5, older than the $min bercail needs, and bercail's pi $BATS_TEST_TMPDIR/bin/pi is Pi 0.75.5, older than the $min bercail needs; put Pi $min or newer first on PATH (bercail bstack setup installs it)  (x-1)"* ]] \
    || fail "restore says why: $out"
  out="$(cmd_desk restore --dry-run)"
  [[ "$out" == *"t1     skip: its pi $BATS_TEST_TMPDIR/old-pi is Pi 0.75.5"* && "$out" == *"0 would come back"* ]] || fail "dry run: $out"
}

@test "a record that names no pi resumes on bercail's pi, absolute, or stays a shell when that will not do" {
  local out
  reset_pass
  mkdir -p "$BATS_TEST_TMPDIR/relbin"
  fake_pi "$BATS_TEST_TMPDIR/relbin/pi" 99.0.0
  terminal t1 "$bare"
  put_record t1 0199-legacy 60 pi ""
  # The resume line runs from the desk's folder, so a pi found through a relative PATH entry is made absolute.
  out="$(cd "$BATS_TEST_TMPDIR" && PATH="relbin:$PATH" cmd_desk restore)" || fail "restore: $out"
  [[ "$out" == *"t1     its record names no pi; starting $BATS_TEST_TMPDIR/relbin/pi instead"* ]] || fail "says so: $out"
  [[ "$(cat "$SENT")" == *" exec bercail-desk-agent $BATS_TEST_TMPDIR/relbin/pi --session-id 0199-legacy" ]] || fail "typed: $(cat "$SENT")"
  reset_pass
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  terminal t1 "$bare"
  put_record t1 0199-legacy 60 pi ""
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "typed a resume line for a pi that cannot run: $(cat "$SENT")"
  [[ "$out" == *"t1     skip: its record names no pi, and bercail's pi $BATS_TEST_TMPDIR/bin/pi is Pi 0.75.5"* ]] || fail "says why: $out"
}

@test "a desk skipped for its pi leaves its session to another desk that names it" {
  local out
  reset_pass
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  terminal t1 "$bare"
  put_record t1 0199-shared 60 pi "$BATS_TEST_TMPDIR/gone/pi"
  terminal t2 "$bare"
  put_record t2 0199-shared 60
  out="$(cmd_desk restore)" || fail "restore: $out"
  [[ "$out" == *"t1     skip: its pi $BATS_TEST_TMPDIR/gone/pi is gone"* && "$out" == *"1 came back"* ]] || fail "output: $out"
  [[ "$(cut -d' ' -f1 "$SENT")" == t2 ]] || fail "typed: $(cat "$SENT")"
}

@test "a pi that answers by folder is asked in each desk's folder" {
  local out
  reset_pass
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  # A shim, as mise's: the folder picks the Pi. t1's folder pins an old one.
  printf '#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n' >"$BATS_TEST_TMPDIR/shim"
  chmod +x "$BATS_TEST_TMPDIR/shim"
  mkdir -p "$BATS_TEST_TMPDIR/old" "$BATS_TEST_TMPDIR/new"
  : >"$BATS_TEST_TMPDIR/old/.old-pi"
  terminal t1 "$bare"
  put_record t1 0199-old 60 pi "$BATS_TEST_TMPDIR/shim"
  terminal t2 "$bare"
  put_record t2 0199-new 60 pi "$BATS_TEST_TMPDIR/shim"
  jq --arg cwd "$BATS_TEST_TMPDIR/old" '.cwd = $cwd' "$RECORDS/t1.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t1.json"
  jq --arg cwd "$BATS_TEST_TMPDIR/new" '.cwd = $cwd' "$RECORDS/t2.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t2.json"
  touch -d "@$(($(cat "$BATS_TEST_TMPDIR/shutdown") - 60))" "$RECORDS/t1.json" "$RECORDS/t2.json"
  out="$(cmd_desk restore)" || fail "restore: $out"
  [[ "$out" == *"t1     skip: its pi $BATS_TEST_TMPDIR/shim is Pi 0.75.5"* && "$out" == *"1 came back"* ]] || fail "output: $out"
  [[ "$(cat "$SENT")" == "t2 cd $BATS_TEST_TMPDIR/new && "*" exec bercail-desk-agent $BATS_TEST_TMPDIR/shim --session-id 0199-new" ]] || fail "typed: $(cat "$SENT")"
}

@test "the resume line quotes its parts and leaves the prompt out" {
  local rec cmd nl
  rec="$(jq -cn '{session: "ses_a", harness: "pi", cwd: "/w/a b", args: ["/w/stack dir"], issue: "x-1"}')"
  cmd="$(desk_resume_command "$rec" pi)"
  [[ "$cmd" == "cd /w/a\\ b && TERM=xterm-256color COLORTERM=truecolor exec "* ]] || fail "resume runs in the folder, replacing the shell: $cmd"
  [[ "$cmd" == *"bercail-desk-agent pi --session-id ses_a /w/stack\\ dir" ]] || fail "resume keeps the flags, session first: $cmd"
  [[ "$cmd" != *--prompt* && "$cmd" != *x-1* ]] || fail "the issue prompt is not resent: $cmd"
  cmd="$(desk_resume_command "$(jq -c '.session = "0199-a" | .args = ["--model", "m:high"]' <<<"$rec")" pi)"
  [[ "$cmd" == *"bercail-desk-agent pi --session-id 0199-a --model m:high" ]] \
    || fail "pi resumes with --session-id, which also opens a session never written: $cmd"
  nl="$(printf 'line1\nline2')"
  cmd="$(desk_resume_command "$(jq -cn --arg a "$nl" '{session: "ses_a", harness: "pi", cwd: "/w", args: [$a]}')" pi)"
  [[ "$cmd" == *"\$'line1\\nline2'" ]] || fail "a newline in a flag stays one argument: $cmd"
  [[ "$cmd" != *$'\n'* ]] || fail "a newline in a flag was not quoted: $cmd"
}

@test "the resume line reopens a written transcript by its absolute path, else by session id" {
  local rec cmd file
  file="$BATS_TEST_TMPDIR/a b/s 1.jsonl"
  mkdir -p "${file%/*}"
  printf '%s\n' '{"type":"session","id":"ses_a"}' >"$file"
  rec="$(jq -cn --arg f "$file" '{session: "ses_a", harness: "pi", cwd: "/w", args: ["--model", "m"], session_file: $f}')"
  cmd="$(desk_resume_command "$rec" pi)"
  [[ "$cmd" == *"bercail-desk-agent pi --session $(printf %q "$file") --model m" ]] || fail "not the file: $cmd"
  # Relative to bercail's folder, a file of that name would be another one.
  cmd="$(cd "${file%/*}" && desk_resume_command "$(jq -c '.session_file = "s 1.jsonl"' <<<"$rec")" pi)"
  [[ "$cmd" == *"bercail-desk-agent pi --session-id ses_a --model m" ]] || fail "a relative file: $cmd"
  rm "$file"
  cmd="$(desk_resume_command "$rec" pi)"
  [[ "$cmd" == *"bercail-desk-agent pi --session-id ses_a --model m" ]] || fail "a file gone: $cmd"
}

@test "no resume line types an API key, and restore leaves that desk alone" {
  local flag out
  for flag in '"--api-key", "sk-canary"' '"--api-key=sk-canary"'; do
    if out="$(desk_resume_command "$(jq -c --argjson a "[$flag]" '.args = $a' <<<"$(record 0199-k)")" pi 2>&1)"; then
      fail "rendered: $out"
    fi
    [[ "$out" == *"its flags hold an API key"* && "$out" != *sk-canary* ]] || fail "$flag: $out"
    expect "$(one "$(jq -c --argjson a "[$flag]" '.args = $a' <<<"$(record 0199-k pi)")" "$fresh" "$bare")" \
      "t1 skip its flags hold an API key; start it by hand" "restore skips it"
  done
}

@test "--dry-run lists the right desks and changes nothing" {
  local out
  arrange_five
  out="$(cmd_desk restore --dry-run)"
  [[ ! -e "$SENT" ]] || fail "dry-run typed: $(cat "$SENT")"
  [[ -f "$RECORDS/t5.json" ]] || fail "dry-run removed a record"
  [[ "$out" == *"t1     would resume  x-1  ses_fresh  $BATS_TEST_TMPDIR"* ]] || fail "dry-run lists the fresh desk: $out"
  [[ "$out" == *"t2     skip: closed before the shutdown"* ]] || fail "dry-run says why stale: $out"
  [[ "$out" == *"t3     skip: already running"* ]] || fail "dry-run says running: $out"
  [[ "$out" == *"t4     skip: no record"* ]] || fail "dry-run names a desk with no record: $out"
  [[ "$out" == *"1 would come back"* ]] || fail "dry-run counts: $out"
}

@test "restore types into the fresh desk only and drops dead records" {
  local out
  arrange_five
  out="$(cmd_desk restore)"
  expect "$(wc -l <"$SENT" | tr -d ' ')" 1 "only the fresh desk is typed into"
  [[ "$(cat "$SENT")" == "t1 cd "*"pi --session-id ses_fresh" ]] || fail "typed: $(cat "$SENT")"
  [[ ! -e "$RECORDS/t5.json" ]] || fail "a record whose terminal ended is cleaned up"
  [[ -f "$RECORDS/t2.json" ]] || fail "a stale record of a live terminal stays"
  [[ "$out" == *"1 came back"* ]] || fail "restore counts: $out"
}

@test "a fresh Pi desk comes back while a pre-Pi record stays stale" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 0199-pi 60 pi
  terminal t2 "$bare"; put_record t2 ses_old 86400 other
  terminal t3 "$(jq -c '.reason = "stopped_by_restart" | .foreground = null' <<<"$sibling")"
  out="$(cmd_desk restore)"
  expect "$(sed 's/^\(t[0-9]*\) .*exec [^ ]* /\1 /' "$SENT")" "t1 $DESK_PI_BIN --session-id 0199-pi" \
    "only the Pi desk is typed into"
  [[ "$out" == *"1 came back"* && "$out" == *"t2     skip: closed before the shutdown"* && ! "$out" =~ (^|$'\n')t3[[:blank:]] ]] \
    || fail "the old record stays stale and siblings are not counted: $out"
}

@test "a desk is listed as id: title, resumed or skipped" {
  local out
  reset_pass
  terminal t1 "$bare"
  put_record t1 ses_titled 60
  jq '.issue_title = "Fix login"' "$RECORDS/t1.json" >"$RECORDS/t1.json.new"
  mv "$RECORDS/t1.json.new" "$RECORDS/t1.json"
  out="$(cmd_desk restore --dry-run)"
  [[ "$out" == *"t1     would resume  x-1: Fix login  ses_titled  $BATS_TEST_TMPDIR"* ]] \
    || fail "resume line should name the title: $out"
  terminal t1 "$(jq -c '.foreground = {name: "pi", pid: 99}' <<<"$bare")"
  out="$(cmd_desk restore --dry-run)"
  [[ "$out" == *"t1     skip: already running  (x-1: Fix login)"* ]] \
    || fail "skip line should name the issue: $out"
}

@test "hc down leaves the records alone" {
  local out
  reset_pass
  terminal t1 "$bare"
  put_record t1 ses_titled 60
  touch "$BATS_TEST_TMPDIR/hc-down"
  if out="$(cmd_desk restore 2>&1)"; then fail "hc down should fail: $out"; fi
  [[ -f "$RECORDS/t1.json" ]] || fail "hc down must not read as terminals gone"
}

@test "a session in an ordinary terminal's records is not resumed" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_held 60
  terminal t9 "$(jq -c '.labels = {} | .records = {"ses_held": {"app": "pi", "state": "idle"}}' <<<"$running")"
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "resumed a session an ordinary terminal already holds: $(cat "$SENT")"
  [[ "$out" == *"t1     skip: session is open elsewhere"* ]] || fail "records duplicate: $out"
  [[ "$out" != *"t9"* ]] || fail "acted on a non-desk terminal: $out"
}

@test "a process that names the session keeps its desk from being resumed" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_ps 60
  printf 'bash\npi --session-id ses_ps\n' >"$PS_ARGS"
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "resumed a session a process has open: $(cat "$SENT")"
  [[ "$out" == *"t1     skip: session is open elsewhere"* ]] || fail "in ps: $out"
}

@test "a live claim blocks restore; a dead pid does not" {
  local out claim_pid
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_claim 60
  sleep 60 &
  claim_pid=$!
  claim_file "$claim_pid" "$(start_ticks "$claim_pid")" ses_claim
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "live claim was resumed: $(cat "$SENT")"
  [[ "$out" == *"session is open elsewhere"* ]] || fail "live claim: $out"
  kill "$claim_pid"
  wait "$claim_pid" 2>/dev/null || true
  rm -f "$SENT"
  DESK_TYPED=()
  out="$(cmd_desk restore)"
  [[ -e "$SENT" ]] || fail "a dead pid's claim blocked restore: $out"
}

@test "a claim whose start time does not match is ignored" {
  local out claim_pid
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_stale_claim 60
  sleep 60 &
  claim_pid=$!
  claim_file "$claim_pid" 1 ses_stale_claim
  out="$(cmd_desk restore)"
  kill "$claim_pid"
  wait "$claim_pid" 2>/dev/null || true
  [[ -e "$SENT" ]] || fail "a mismatched start time blocked restore: $out"
}

@test "a terminal that is busy by send time is not typed into" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_flip 60
  touch "$BATS_TEST_TMPDIR/busy-on-refetch"
  out="$(cmd_desk restore)"
  [[ ! -e "$SENT" ]] || fail "typed into a terminal that became busy: $(cat "$SENT")"
  [[ "$out" == *"t1     skip: already running"* ]] || fail "refetch skip: $out"
}

@test "hc send failure fails the restore" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_send 60
  touch "$BATS_TEST_TMPDIR/hc-send-fail"
  if out="$(cmd_desk restore 2>&1)"; then fail "send failure should fail: $out"; fi
  [[ "$out" == *"could not type"* ]] || fail "send failure message: $out"
  [[ ! -e "$SENT" ]] || fail "a failed send was recorded: $(cat "$SENT")"
}

@test "restore waits out hc recovery and types once per desk" {
  local out
  reset_pass
  terminal t1 "$parked"; put_record t1 ses_slow 60
  terminal t2 "$bare"; put_record t2 ses_quick 60
  cat >"$BATS_TEST_TMPDIR/bin/sleep" <<EOF
#!/usr/bin/env bash
cp "$BATS_TEST_TMPDIR/t1-recovered.json" "$TERMS/t1.json"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/sleep"
  hash -r
  jq -c '. + {address: "t1"}' <<<"$bare" >"$BATS_TEST_TMPDIR/t1-recovered.json"
  out="$(cmd_desk restore)"
  rm -f "$BATS_TEST_TMPDIR/bin/sleep"; hash -r
  expect "$(sort "$SENT" | cut -d' ' -f1 | tr '\n' ' ')" "t1 t2 " "each desk typed into once"
  [[ "$out" == *"2 came back"* ]] || fail "both counted: $out"
}

@test "the fake core's socket binds under a TMPDIR deeper than a socket path allows" {
  local sock
  sock="$BATS_TEST_TMPDIR/$(printf '%0100d' 0)/run/herdr-core/default.sock"
  mkdir -p "${sock%/*}"
  ((${#sock} > 107)) || fail "the path is too short to prove anything: $sock"
  make_socket "$sock"
  [[ -S "$sock" ]] || fail "no socket at $sock"
}

@test "--boot waits for the core, runs once, notifies with the count" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_boot 60
  # The wait stays in the loop until the core's socket shows up.
  cat >"$BATS_TEST_TMPDIR/bin/sleep" <<EOF
#!/usr/bin/env bash
[[ -S "$SOCK" ]] || (cd "${SOCK%/*}" && "$NODE" -e '$BIND_JS' "./${SOCK##*/}")
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/sleep"
  hash -r
  (cmd_desk restore --boot) >/dev/null
  rm -f "$BATS_TEST_TMPDIR/bin/sleep"; hash -r
  [[ -S "$SOCK" ]] || fail "boot run should have waited for the core"
  [[ -e "$MARKER" ]] || fail "boot run leaves its marker"
  expect "$(cut -d' ' -f1 "$SENT")" t1 "boot run restores"
  expect "$(cat "$BATS_TEST_TMPDIR/notified")" "Bercail 1 desk came back" "boot run says how many"
  rm -f "$SENT"
  (cmd_desk restore --boot) >/dev/null
  [[ ! -e "$SENT" ]] || fail "second run in one boot typed: $(cat "$SENT")"
}

@test "--boot on a core with Herdr's own resume types nothing, and still starts the routine loop and marks the boot" {
  reset_pass
  ensure_core_socket
  terminal t1 "$bare"; put_record t1 ses_herdr 60
  printf '0.1.23\n' >"$BATS_TEST_TMPDIR/core-version"
  (cmd_desk restore --boot) >/dev/null || fail "boot failed"
  [[ ! -e "$SENT" ]] || fail "typed beside Herdr's resume: $(cat "$SENT")"
  [[ -e "$MARKER" ]] || fail "the boot is done"
  grep -q -- '--name bercail-routines ' "$BATS_TEST_TMPDIR/hc-runs" || fail "no routine loop"
}

@test "--boot types nothing while it cannot tell the running core's version, and retries until it can" {
  local out
  reset_pass
  ensure_core_socket
  terminal t1 "$bare"; put_record t1 ses_unknown 60
  printf 99 >"$BATS_TEST_TMPDIR/core-fails"
  DESK_RESTORE_RECOVERY_WAIT=0
  if out="$(cmd_desk restore --boot 2>&1)"; then fail "an unknown core passed: $out"; fi
  [[ ! -e "$SENT" && ! -e "$MARKER" ]] || fail "typed or marked done on an unknown core: $out"
  grep -q -- '--name bercail-routines ' "$BATS_TEST_TMPDIR/hc-runs" || fail "the loop waited on the core's version"
  printf 'unknown\n' >"$BATS_TEST_TMPDIR/core-version"
  printf 0 >"$BATS_TEST_TMPDIR/core-fails"
  if out="$(cmd_desk restore --boot 2>&1)"; then fail "a core with no version passed: $out"; fi
  [[ ! -e "$SENT" ]] || fail "typed on a core with no version"
  # An old core, once it answers: the boot types the resume line, as before.
  DESK_RESTORE_RECOVERY_WAIT=30
  rm -f "$BATS_TEST_TMPDIR/core-version"
  printf 2 >"$BATS_TEST_TMPDIR/core-fails"
  out="$(cmd_desk restore --boot 2>&1)" || fail "retry: $out"
  expect "$(cut -d' ' -f1 "$SENT")" t1 "an old core's desks come back by bercail"
}

@test "no notification when nothing came back" {
  reset_pass
  ensure_core_socket
  terminal t1 "$running"; put_record t1 ses_up 60
  (cmd_desk restore --boot) >/dev/null
  [[ ! -e "$BATS_TEST_TMPDIR/notified" ]] || fail "nothing came back, nothing to say"
}

@test "--boot starts the routine loop once, on the backend when one is set" {
  local runs="$BATS_TEST_TMPDIR/hc-runs" loops
  loops() { cat "$runs" 2>/dev/null | grep -c -- '--name bercail-routines --label bercail.role=routines bash -lc ' || true; }
  reset_pass
  ensure_core_socket
  terminal t1 "$running"
  (cmd_desk restore --boot) >/dev/null
  expect "$(loops)" 1 "the boot starts the loop"
  grep -q -- '^run --bg --no-parent --no-notify --rm --name bercail-routines ' "$runs" || fail "$(cat "$runs")"
  (cmd_desk restore --boot) >/dev/null
  expect "$(loops)" 1 "a second run in one boot starts none"
  # A later boot, with the loop already live: none.
  rm -f "$MARKER" "$runs"
  terminal t9 "$(jq -c '.name = "bercail-routines"' <<<"$running")"
  (cmd_desk restore --boot) >/dev/null
  expect "$(loops)" 0 "the loop is live"
  # With a backend, the one here does not count, and it starts there.
  rm -f "$MARKER"
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[herdr]\nbackend = "box"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  (cmd_desk restore --boot) >/dev/null
  expect "$(loops)" 1 "the boot starts box's loop"
  grep -q -- '^run --bg --no-parent --no-notify --rm --on box --name bercail-routines ' "$runs" || fail "$(cat "$runs")"
}

@test "a routine loop that does not start is retried, and until it starts the boot is not done" {
  local out
  reset_pass
  ensure_core_socket
  terminal t1 "$bare"; put_record t1 ses_loop 60
  printf 1 >"$BATS_TEST_TMPDIR/hc-run-fails"
  out="$(cmd_desk restore --boot 2>&1)" || fail "one failed start is retried: $out"
  grep -q -- '--name bercail-routines ' "$BATS_TEST_TMPDIR/hc-runs" || fail "no loop: $out"
  [[ -e "$MARKER" ]] || fail "the boot is done once the loop started"
  rm -f "$MARKER" "$BATS_TEST_TMPDIR/hc-runs"
  printf 99 >"$BATS_TEST_TMPDIR/hc-run-fails"
  DESK_RESTORE_RECOVERY_WAIT=0
  if out="$(cmd_desk restore --boot 2>&1)"; then fail "no loop, but the boot passed: $out"; fi
  [[ "$out" == *"could not start the routine loop; bercail routine start starts it"* ]] || fail "$out"
  [[ ! -e "$MARKER" ]] || fail "a boot without its loop must not mark done"
  DESK_RESTORE_RECOVERY_WAIT=120
  rm -f "$BATS_TEST_TMPDIR/hc-run-fails"
  (cmd_desk restore --boot) >/dev/null || fail "the next attempt starts it"
  [[ -e "$MARKER" ]] || fail "marked once the loop started"
}

@test "two boots at once type into each desk once" {
  local boot_a boot_b
  # The parent shell must not still hold the restore lock, or both boots inherit it.
  exec 9>&-
  unset DESK_LOCK_HELD || true
  ensure_core_socket
  rm -f "$MARKER" "$SENT" "$BATS_TEST_TMPDIR/notified"
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_once 60
  cmd_desk restore --boot >"$BATS_TEST_TMPDIR/boot-a" 2>&1 &
  boot_a=$!
  cmd_desk restore --boot >"$BATS_TEST_TMPDIR/boot-b" 2>&1 &
  boot_b=$!
  wait "$boot_a" || true
  wait "$boot_b" || true
  [[ -f "$SENT" ]] || fail "concurrent boot typed nothing: $(cat "$BATS_TEST_TMPDIR/boot-a" "$BATS_TEST_TMPDIR/boot-b")"
  expect "$(wc -l <"$SENT" | tr -d ' ')" 1 "concurrent boots type once"
}

@test "a transient hc failure is retried; one that lasts leaves no marker" {
  local out
  ensure_core_socket
  rm -f "$MARKER" "$SENT"
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_retry 60
  printf '2' >"$BATS_TEST_TMPDIR/hc-fails"
  DESK_RESTORE_RECOVERY_WAIT=30
  out="$(cmd_desk restore --boot 2>&1)" || fail "transient hc failure should retry: $out"
  DESK_RESTORE_RECOVERY_WAIT=120
  [[ -e "$MARKER" ]] || fail "a retry that finishes marks done"
  expect "$(cut -d' ' -f1 "$SENT")" t1 "retried boot restores"
  rm -f "$MARKER" "$SENT" "$BATS_TEST_TMPDIR/hc-fails"
  printf '99' >"$BATS_TEST_TMPDIR/hc-fails"
  DESK_RESTORE_RECOVERY_WAIT=0
  if cmd_desk restore --boot >/dev/null 2>&1; then fail "hc still down should fail"; fi
  DESK_RESTORE_RECOVERY_WAIT=120
  [[ ! -e "$MARKER" ]] || fail "a failed boot must not mark done"
}

@test "a recovery timeout does not mark the boot done" {
  ensure_core_socket
  rm -f "$MARKER" "$SENT"
  reset_pass
  terminal t1 "$parked"; put_record t1 ses_wait 60
  DESK_RESTORE_RECOVERY_WAIT=0
  if cmd_desk restore --boot >/dev/null 2>&1; then fail "recovery timeout should fail"; fi
  DESK_RESTORE_RECOVERY_WAIT=120
  [[ ! -e "$MARKER" ]] || fail "a timeout must not mark success"
  [[ ! -e "$SENT" ]] || fail "a timeout typed: $(cat "$SENT")"
}

@test "hc send failure does not mark the boot done, and the routine loop starts anyway" {
  ensure_core_socket
  rm -f "$MARKER" "$SENT"
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_send_boot 60
  touch "$BATS_TEST_TMPDIR/hc-send-fail"
  DESK_RESTORE_RECOVERY_WAIT=0
  if out="$(cmd_desk restore --boot 2>&1)"; then fail "boot send failure should fail: $out $(cat "$BATS_TEST_TMPDIR/hc-runs" "$SENT" 2>&1)"; fi
  DESK_RESTORE_RECOVERY_WAIT=120
  [[ ! -e "$MARKER" ]] || fail "a send failure must not mark done"
  grep -q -- '--name bercail-routines ' "$BATS_TEST_TMPDIR/hc-runs" 2>/dev/null || fail "a stuck desk kept the loop from starting"
}

@test "no journal falls back to a time that leaves old desks alone" {
  local t
  rm -f "$BATS_TEST_TMPDIR/bin/journalctl"
  hash -r
  t="$(_desk_shutdown_time)"
  [[ "$t" =~ ^[0-9]+$ && "$t" -gt 1000000000 ]] || fail "no journal still gives a time: $t"
  printf '#!/usr/bin/env bash\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/journalctl"
  chmod +x "$BATS_TEST_TMPDIR/bin/journalctl"
  hash -r
  t="$(_desk_shutdown_time)"
  [[ "$t" =~ ^[0-9]+$ && "$t" -gt 1000000000 ]] || fail "a journal with no previous boot still gives a time: $t"
}

@test "a systemd user unit off Omarchy, and doctor checks it" {
  local out
  install_systemctl
  deploy_desk_restore_boot >/dev/null
  [[ -f "$DESK_RESTORE_UNIT" ]] || fail "off Omarchy, a systemd user unit is installed"
  grep -q 'enable bercail-desk-restore.service' "$BATS_TEST_TMPDIR/systemctl-calls" || fail "the unit is enabled"
  grep -q 'bercail desk restore --boot' "$DESK_RESTORE_UNIT" || fail "the unit runs the boot restore"
  [[ ! -e "$OMARCHY_POST_BOOT_HOOK" ]] || fail "no Omarchy hook off Omarchy"
  out="$(doctor_desk_restore)"; [[ "$out" == *ok* ]] || fail "doctor: $out"
  rm -f "$DESK_RESTORE_UNIT"
  if out="$(doctor_desk_restore)"; then fail "doctor should flag the missing unit: $out"; fi
}

@test "packaged install runs the release CLI and keeps mise shims on PATH" {
  install_systemctl
  rm -f "$BATS_TEST_TMPDIR/systemctl-calls"
  ln -s "$ROOT" "$BATS_TEST_TMPDIR/package tree"
  (
    BERCAIL_PACKAGED=1
    INSTALL_SRC="$BATS_TEST_TMPDIR/package tree"
    deploy_desk_restore_boot >/dev/null
  )
  grep -qF "ExecStart=\"$BATS_TEST_TMPDIR/package tree/bin/bercail\" desk restore --boot" "$DESK_RESTORE_UNIT" \
    || fail "packaged unit must run the release CLI: $(cat "$DESK_RESTORE_UNIT")"
  if grep -q '%h/.local/bin/bercail' "$DESK_RESTORE_UNIT"; then
    fail "packaged unit still points at the skipped binary: $(cat "$DESK_RESTORE_UNIT")"
  fi
  grep -q '%h/.local/share/mise/shims' "$DESK_RESTORE_UNIT" \
    || fail "unit PATH drops mise shims: $(cat "$DESK_RESTORE_UNIT")"
}

@test "no boot wiring without a user manager" {
  local out
  install_systemctl
  mv "$BATS_TEST_TMPDIR/bin/systemctl" "$BATS_TEST_TMPDIR/systemctl.off"
  hash -r
  deploy_desk_restore_boot >/dev/null
  [[ ! -e "$DESK_RESTORE_UNIT" ]] || fail "no user manager, no unit"
  out="$(doctor_desk_restore)"; [[ -z "$out" ]] || fail "doctor stays quiet without a way in: $out"
}

@test "Omarchy gets the post-boot hook, and keeps one" {
  local out
  mkdir -p "$HOME/.local/share/omarchy"
  fake_omarchy
  deploy_desk_restore_boot >/dev/null
  cmp -s "$ROOT/config/omarchy/bercail-desk-restore.hook" "$OMARCHY_POST_BOOT_HOOK" || fail "Omarchy gets the post-boot hook"
  [[ -x "$OMARCHY_POST_BOOT_HOOK" ]] || fail "hook not executable"
  [[ ! -e "$DESK_RESTORE_UNIT" ]] || fail "one way in per machine"
  out="$(deploy_desk_restore_boot)"
  [[ "$out" == *"unchanged: $OMARCHY_POST_BOOT_HOOK"* ]] || fail "second update leaves the hook: $out"
}

@test "the hook returns at once and runs the boot restore" {
  mkdir -p "$HOME/.local/share/omarchy"
  fake_omarchy
  deploy_desk_restore_boot >/dev/null
  cat >"$BATS_TEST_TMPDIR/bin/bercail" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >"$BATS_TEST_TMPDIR/hook-ran"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail"
  hash -r
  timeout 5 bash "$OMARCHY_POST_BOOT_HOOK" </dev/null >/dev/null 2>&1 || fail "hook failed or hung"
  # shellcheck disable=SC2016 # eval'd by wait_for, not expanded here
  wait_for '[[ -f "$BATS_TEST_TMPDIR/hook-ran" ]]'
  expect "$(cat "$BATS_TEST_TMPDIR/hook-ran")" "desk restore --boot" "the hook starts the boot run"
  rm -f "$BATS_TEST_TMPDIR/bin/bercail"
  timeout 5 bash "$OMARCHY_POST_BOOT_HOOK" </dev/null >/dev/null 2>&1 || fail "hook without bercail must not fail"
}

@test "uninstall removes the desk restore hook" {
  mkdir -p "$(dirname "$OMARCHY_POST_BOOT_HOOK")"
  touch "$OMARCHY_POST_BOOT_HOOK"
  remove_desk_restore >/dev/null
  [[ ! -e "$OMARCHY_POST_BOOT_HOOK" ]] || fail "uninstall removes the hook"
}
