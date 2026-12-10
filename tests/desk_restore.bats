#!/usr/bin/env bats
# Desks come back after a reboot: what a live restore types, and what an update
# removes. The plan and the dry run, compiled, are tests/desk_restore.test.ts's.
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

  # Most cases exercise restore planning, not profile composition.
  mkdir -p "$BERCAIL_SHARE_DIR/pi"
  printf '["pi"]\n' >"$BERCAIL_SHARE_DIR/pi/lead.json"
  RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  SENT="$BATS_TEST_TMPDIR/sent"
  TERMS="$BATS_TEST_TMPDIR/terms"
  mkdir -p "$TERMS"
  install_hc
  install_journalctl
  install_ps
  # The pi a desk ran, new enough for the lead.
  DESK_PI_BIN="$BATS_TEST_TMPDIR/desk-pi/pi"
  mkdir -p "$BATS_TEST_TMPDIR/desk-pi"
  fake_pi "$DESK_PI_BIN" 99.0.0

  bare='{"state":"live","reason":null,"reported":false,"pid":7,"argv":["/usr/bin/bash"],
    "foreground":{"name":"bash","pid":7,"argv":["/usr/bin/bash"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
  running='{"state":"live","reason":null,"reported":true,"pid":9,"argv":["bercail-desk-agent"],
    "foreground":{"name":"pi","pid":9,"argv":["pi"]},"labels":{"bercail.role":"agent","bercail.space":"sp1"}}'
  parked="$(jq -c '.reason = "stopped_by_restart" | .foreground = null | .pid = null' <<<"$bare")"
  sibling="$(jq -c '.labels = {"bercail.role": "bstack-builder", "bercail.space": "sp1"}' <<<"$bare")"
}

expect() { [[ "$1" == "$2" ]] || fail "$3: got '$1', want '$2'"; }

record() { # session [harness] [space]
  jq -cn --arg s "$1" --arg h "${2:-pi}" --arg sp "${3:-sp1}" \
    '{session: $s, harness: $h, space: $sp, cwd: "/w", issue: "x-1", args: []}'
}

install_hc() {
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<EOF
#!/usr/bin/env bash
case "\$1" in
  ls)
    [[ ! -f "$BATS_TEST_TMPDIR/hc-down" ]] || exit 1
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
  rm -f "$TERMS"/*.json "$BATS_TEST_TMPDIR"/gets-* \
    "$BATS_TEST_TMPDIR/busy-on-refetch" "$BATS_TEST_TMPDIR/hc-send-fail"
  date +%s >"$BATS_TEST_TMPDIR/shutdown"
  DESK_TYPED=()
}

install_systemctl() {
  cat >"$BATS_TEST_TMPDIR/bin/systemctl" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/systemctl-calls"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/systemctl"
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

@test "no resume line types an API key" {
  local flag out
  for flag in '"--api-key", "sk-canary"' '"--api-key=sk-canary"'; do
    if out="$(desk_resume_command "$(jq -c --argjson a "[$flag]" '.args = $a' <<<"$(record 0199-k)")" pi 2>&1)"; then
      fail "rendered: $out"
    fi
    [[ "$out" == *"its flags hold an API key"* && "$out" != *sk-canary* ]] || fail "$flag: $out"
  done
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

@test "hc down leaves the records alone" {
  local out
  reset_pass
  terminal t1 "$bare"
  put_record t1 ses_titled 60
  touch "$BATS_TEST_TMPDIR/hc-down"
  if out="$(cmd_desk restore 2>&1)"; then fail "hc down should fail: $out"; fi
  [[ -f "$RECORDS/t1.json" ]] || fail "hc down must not read as terminals gone"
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

@test "a recovery timeout fails the restore and types nothing" {
  local out
  reset_pass
  terminal t1 "$parked"; put_record t1 ses_wait 60
  DESK_RESTORE_RECOVERY_WAIT=0
  if out="$(cmd_desk restore 2>&1)"; then fail "recovery timeout should fail: $out"; fi
  [[ "$out" == *"hc is still recovering desks"* ]] || fail "says why: $out"
  [[ ! -e "$SENT" ]] || fail "a timeout typed: $(cat "$SENT")"
}

@test "a restore refuses while another one holds the lock" {
  local out
  reset_pass
  terminal t1 "$bare"; put_record t1 ses_once 60
  exec 8>"$XDG_RUNTIME_DIR/bercail-desk-restore.lock"
  flock -n 8 || fail "the test could not take the lock"
  if out="$(cmd_desk restore 2>&1)"; then fail "ran beside another restore: $out"; fi
  exec 8>&-
  [[ "$out" == *"another desk restore is running"* ]] || fail "says why: $out"
  [[ ! -e "$SENT" ]] || fail "typed beside another restore: $(cat "$SENT")"
  cmd_desk restore >/dev/null || fail "the lock is free again"
  expect "$(cut -d' ' -f1 "$SENT")" t1 "the next restore types"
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
