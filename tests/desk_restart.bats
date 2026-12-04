#!/usr/bin/env bats
# bercail desk restart: an idle desk's Pi ends and Pi starts again on its
# session in the same terminal. A stand-in hc: while the desk's process lives,
# `get` prints the desk; once it is gone, the shell hc gives a kept terminal.
# `send` logs what was typed and plays the new Pi: it runs in that shell's
# process, and its desk extension writes the record for the same session.

setup() {
  load test_helper
  isolate
  need jq
  mkdir -p "$BATS_TEST_TMPDIR/bin" "$BATS_TEST_TMPDIR/terms" "$BATS_TEST_TMPDIR/pathbin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" HC_BIN="$BATS_TEST_TMPDIR/bin/hc"
  export HC_LOG="$BATS_TEST_TMPDIR/hc.log" TERMS="$BATS_TEST_TMPDIR/terms" BERCAIL_DESK_RESTART_WAIT=2 BERCAIL_DESK_RESTART_HC_WAIT=1
  export RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  mkdir -p "$RECORDS" "$HOME/.local/share/bercail/pi"
  jq -n '["pi", "--model", "fake/opus:high"]' >"$HOME/.local/share/bercail/pi/lead.json"
  # The pi the desk's own PATH finds, which the shell's may not.
  fake_pi "$BATS_TEST_TMPDIR/pathbin/pi" 99.0.0
  # The oldest Pi bercail takes.
  MIN="$(jq -r '.[] | select(.name == "pi") | .min' "$ROOT/lib/deps.json")"

  cat >"$BATS_TEST_TMPDIR/bin/hc" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$HC_LOG"
t="$TERMS/$2.json"
case "$1" in
  get)
    [[ -f "$t" ]] || exit 3
    # A core that answers once, then stops.
    [[ -z "${HC_HANG:-}" ]] || ! grep -q "^get $2" "$HC_LOG.seen" 2>/dev/null || exec sleep 30
    # A get after the first: what changed meanwhile, in the desk or its record.
    if grep -q "^get $2" "$HC_LOG.seen" 2>/dev/null; then
      [[ ! -f "$TERMS/next" ]] || { jq -c --slurpfile n "$TERMS/next" '. * $n[0]' "$t" >"$t.tmp" && mv "$t.tmp" "$t" && rm "$TERMS/next"; }
      [[ ! -f "$TERMS/next-record" ]] || { jq -c --slurpfile n "$TERMS/next-record" '. * $n[0]' "$RECORDS/$2.json" >"$t.tmp" \
        && mv "$t.tmp" "$RECORDS/$2.json" && rm "$TERMS/next-record"; }
    fi
    printf '%s\n' "$*" >>"$HC_LOG.seen"
    if kill -0 "$(jq -r .pid "$t")" 2>/dev/null || [[ "$(jq -r .pid "$t")" == 7777 ]]; then cat "$t"
    elif [[ -f "$TERMS/finished" ]]; then jq -c '.state = "finished" | .reason = "exited"' "$t"
    else
      # The shell hc gives it, by default a bare one; SHELL_ARGV, when set, what that bash runs.
      argv="${SHELL_ARGV:-}"
      [[ -n "$argv" ]] || argv='["/usr/bin/bash"]'
      jq -c --argjson argv "$argv" '.pid = 7777 | .status = null | .foreground = {name: "bash", pid: 7777, argv: $argv}' "$t" \
        | tee "$t.tmp" && mv "$t.tmp" "$t"
    fi
    ;;
  send)
    printf '%s\n' "$3" >>"$TERMS/sent"
    # The wrapper writes the record first; only a Pi that opened the session adds start_ticks.
    jq -c --arg ticks "${PI_TICKS-55}" --arg file "${PI_FILE:-}" '.pid = 7777 | del(.start_ticks)
      | if $ticks != "" then .start_ticks = $ticks else . end | if $file != "" then .session_file = $file else . end' \
      "$RECORDS/$2.json" >"$RECORDS/$2.tmp" && mv "$RECORDS/$2.tmp" "$RECORDS/$2.json"
    jq -c '.foreground = {name: "pi", pid: 7777} | .status = {app: "pi", state: "idle"}' "$t" >"$t.tmp" && mv "$t.tmp" "$t"
    ;;
esac
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"

  # The desk's Pi: a live process, its PATH in its environ as /proc shows it.
  sleep 300 >/dev/null 2>&1 3>&- &
  DESK_PID=$!
  mkdir -p "$BERCAIL_PROC_DIR/$DESK_PID"
  printf 'HOME=%s\0PATH=%s\0' "$HOME" "$BATS_TEST_TMPDIR/pathbin:/usr/bin:/bin" >"$BERCAIL_PROC_DIR/$DESK_PID/environ"
  desk idle
  WORK="$BATS_TEST_TMPDIR/w"
  mkdir -p "$WORK"
  printf '%s\n' '{"type":"session","id":"s1"}' >"$WORK/s1.jsonl"
  # Field 22 of /proc/PID/stat, as the desk extension records it.
  TICKS="$(awk '{ print $22 }' "/proc/$DESK_PID/stat")"
  jq -n --argjson pid "$DESK_PID" --arg cwd "$WORK" --arg ticks "$TICKS" '{address: "t9", session: "s1", cwd: $cwd, harness: "pi",
    space: "sp1", issue: "app-1", args: ["--model", "fake/opus:high"], pid: $pid, start_ticks: $ticks, session_file: "\($cwd)/s1.jsonl"}' \
    >"$RECORDS/t9.json"
}

teardown() {
  kill "$DESK_PID" 2>/dev/null || true
}

desk() { # state [jq filter]
  jq -n --argjson pid "$DESK_PID" --arg s "$1" '{address: "t9", state: "live", reason: null, keep: true, pid: $pid,
    status: {app: "pi", state: $s}, foreground: {name: "pi", pid: $pid},
    labels: {"bercail.role": "agent", "bercail.space": "sp1", "bercail.issue": "app-1", "bercail.issue_title": "Fix it"}} | '"${2:-.}" \
    >"$TERMS/t9.json"
}

alive() { kill -0 "$DESK_PID" 2>/dev/null; }

fake_pi() { # path version [>&2]: a pi that answers --version, on stderr as Pi 0.75 does
  printf '#!/bin/sh\n[ "$1" != --version ] || echo %s %s\n' "$2" "${3:-}" >"$1"
  chmod +x "$1"
}

@test "an idle desk's Pi ends, its shell gets the resume line on the pi its own PATH found, and the new Pi opens the session" {
  local out
  out="$("$ROOT/bin/bercail" desk restart t9)" || fail "restart: $out"
  [[ "$out" == "desk t9 (app-1: Fix it) restarted on session s1" ]] || fail "output: $out"
  ! alive || fail "the old Pi still runs"
  [[ "$(cat "$TERMS/sent")" == "cd $WORK && TERM=xterm-256color COLORTERM=truecolor exec bercail-desk-agent $BATS_TEST_TMPDIR/pathbin/pi --session $WORK/s1.jsonl --model fake/opus:high" ]] \
    || fail "typed: $(cat "$TERMS/sent")"
  [[ "$(jq -c '[.pid, .session, .session_file]' "$RECORDS/t9.json")" == "[7777,\"s1\",\"$WORK/s1.jsonl\"]" ]] || fail "record: $(cat "$RECORDS/t9.json")"
}

@test "evidence /validate left in the old Pi's scratch fails describe check after a restart, saying why and what to do" {
  local out scratch tree
  need git
  git_init "$WORK"
  cd "$WORK" || fail "cd"
  printf 'new\n' >>file.txt
  git add file.txt
  # /validate's log, in the desk Pi's own TMPDIR.
  scratch="$("$ROOT/bin/bercail" scratch dir "$DESK_PID")" || fail "scratch dir"
  printf 'ok\n' >"$scratch/tests.log"
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" --arg e "$scratch/tests.log: 3 passed" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: $e}]}' >.bercail/validate.json
  printf -- '---\ntitle: file: add a line\n---\nAdds a line.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  out="$("$ROOT/bin/bercail" describe check 2>&1)" || fail "check before the restart: $out"
  tree="$(git write-tree)"
  out="$("$ROOT/bin/bercail" desk restart t9)" || fail "restart: $out"
  # The desk's watcher sweeps once the old Pi has ended.
  "$ROOT/bin/bercail" scratch sweep >/dev/null 2>&1 || fail "sweep"
  [[ ! -e "$scratch" ]] || fail "the old Pi's scratch is still there"
  run "$ROOT/bin/bercail" describe check
  [[ "$status" == 1 ]] || fail "check exited $status: $output"
  [[ "$output" == *"fail: the evidence file $scratch/tests.log of \`bash tests/run.sh\` does not exist: its per-process scratch folder is gone."* \
    && "$output" == *"including on desk restart. Rerun /validate with logs under .bercail/verify/"* ]] || fail "output: $output"
  [[ "$(git write-tree)" == "$tree" ]] || fail "the staged tree changed"
}

@test "a desk whose transcript file is gone restarts on its session id" {
  local out
  rm "$WORK/s1.jsonl"
  out="$("$ROOT/bin/bercail" desk restart t9)" || fail "restart: $out"
  [[ "$(cat "$TERMS/sent")" == *" exec bercail-desk-agent $BATS_TEST_TMPDIR/pathbin/pi --session-id s1 --model fake/opus:high" ]] \
    || fail "typed: $(cat "$TERMS/sent")"
}

@test "restart refuses a replaced transcript before ending the old Pi" {
  local out
  printf '%s\n' '{"type":"session","id":"other-job"}' >"$WORK/s1.jsonl"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == *"recorded transcript is not session s1"* ]] || fail "output: $out"
  alive || fail "the old Pi was ended"
  [[ ! -e "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a Pi that never opens the session after the resume line fails the restart" {
  local out
  out="$(PI_TICKS="" "$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == "error: desk t9 (app-1: Fix it) got its resume line, but no new Pi opened its session; hc read t9 shows why" ]] || fail "output: $out"
}

@test "a Pi that opens another file for a session already written fails the restart" {
  local out
  out="$(PI_FILE=/s/other.jsonl "$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == *"got its resume line, but no new Pi opened its session"* ]] || fail "output: $out"
}

@test "a working, blocked or unknown desk is refused, and nothing is ended or typed" {
  local state out
  for state in working blocked unknown; do
    desk "$state"
    if out="$("$ROOT/bin/bercail" desk restart t9 2>&1)"; then fail "$state: restarted: $out"; fi
    [[ "$out" == "error: desk t9 (app-1: Fix it) is not restarted: it is $state; bercail desk restart t9 once it is idle" ]] || fail "$state: $out"
  done
  alive || fail "a refused desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a background Shep, a terminal hc does not keep, and a record of another process are refused" {
  local out
  desk idle '.labels["bercail.shep"] = "bg"'
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "bg: $out"
  [[ "$out" == *"it is a background Shep"* ]] || fail "bg: $out"
  desk idle '.keep = false'
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "no keep: $out"
  [[ "$out" == *"hc does not keep it"* ]] || fail "no keep: $out"
  desk idle
  cp "$RECORDS/t9.json" "$BATS_TEST_TMPDIR/record"
  jq '.pid = 1' "$BATS_TEST_TMPDIR/record" >"$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "other pid: $out"
  [[ "$out" == *"its desk record does not name the Pi running there" ]] || fail "other pid: $out"
  # The same pid, started at another time: a process that took over a dead one's pid.
  jq '.start_ticks = "1"' "$BATS_TEST_TMPDIR/record" >"$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "other start: $out"
  [[ "$out" == *"its desk record does not name the Pi running there" ]] || fail "other start: $out"
  alive || fail "a refused desk's Pi was ended"
}

@test "a desk that started a turn or switched session after the first look is left alone" {
  local out
  printf '{"status": {"state": "working"}}' >"$TERMS/next"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == "error: desk t9 (app-1: Fix it) is not restarted: it is working; bercail desk restart t9 once it is idle" ]] || fail "turn: $out"
  desk idle
  : >"$HC_LOG.seen"
  printf '{"session": "s2", "session_file": "/s/s2.jsonl"}' >"$TERMS/next-record"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == *"is not restarted: its Pi or session changed since bercail first looked" ]] || fail "session: $out"
  alive || fail "the desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a desk with a follow-up or model switch waiting, text not sent yet, or messages queued in Pi is left alone" {
  local out runtime="$XDG_STATE_HOME/bercail/runtime/$DESK_PID.json" ups="$XDG_STATE_HOME/bercail/desk-follow-ups/t9"
  mkdir -p "$ups" "$XDG_STATE_HOME/bercail/runtime" "$XDG_STATE_HOME/bercail/desk-commands"
  printf '{"delivery": "queued"}' >"$ups/1.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "follow-up: $out"
  [[ "$out" == *"is not restarted: a follow-up waits for its Pi; bercail desk restart t9 once it is idle" ]] || fail "follow-up: $out"
  printf 'not json' >"$ups/0.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "unreadable: $out"
  [[ "$out" == *"is not restarted: its follow-ups cannot be read" ]] || fail "unreadable: $out"
  rm "$ups/0.json"
  chmod 000 "$ups"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && { chmod 755 "$ups"; fail "unlistable: $out"; }
  chmod 755 "$ups"
  [[ "$out" == *"is not restarted: its follow-ups cannot be read" ]] || fail "unlistable: $out"
  printf '{"delivery": "submitted"}' >"$ups/1.json"
  jq -n --argjson pid "$DESK_PID" '{id: "m1", pid: $pid, model: "fake/fable"}' >"$XDG_STATE_HOME/bercail/desk-commands/t9.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "model: $out"
  [[ "$out" == *"is not restarted: a model switch waits for its Pi; bercail desk restart t9 once it is idle" ]] || fail "model: $out"
  rm "$XDG_STATE_HOME/bercail/desk-commands/t9.json"
  jq -n --argjson pid "$DESK_PID" --arg t "$TICKS" '{pid: $pid, start_ticks: $t, idle: true, pending: false, draft: true}' >"$runtime"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "draft: $out"
  [[ "$out" == *"is not restarted: its editor holds text not sent yet" ]] || fail "draft: $out"
  jq -n --argjson pid "$DESK_PID" --arg t "$TICKS" '{pid: $pid, start_ticks: $t, idle: true, pending: true, draft: false}' >"$runtime"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "pending: $out"
  [[ "$out" == *"is not restarted: Pi has messages queued; bercail desk restart t9 once it is idle" ]] || fail "pending: $out"
  alive || fail "the desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a core that stops answering after the first look leaves the desk alone, and does not hang" {
  local out start="$SECONDS"
  out="$(HC_HANG=1 "$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == "error: hc did not answer; desk t9 (app-1: Fix it) is left alone" ]] || fail "output: $out"
  ((SECONDS - start < 10)) || fail "waited $((SECONDS - start))s on hc"
  alive || fail "the desk's Pi was ended"
}

@test "a desk whose flags hold an API key is left alone, and the key is never sent or shown" {
  local out flag
  for flag in '"--api-key", "sk-test-sentinel"' '"--api-key=sk-test-sentinel"'; do
    jq --argjson a "[$flag]" '.args += $a' "$RECORDS/t9.json" >"$RECORDS/x" && cp "$RECORDS/x" "$RECORDS/t9.json"
    out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
    [[ "$out" == *"is not restarted: its flags hold an API key, which the resume line would pass to hc; restart it by hand" ]] || fail "$flag: $out"
    [[ "$out" != *sk-test-sentinel* ]] || fail "key shown: $out"
    jq '.args = ["--model", "fake/opus:high"]' "$RECORDS/x" >"$RECORDS/t9.json"
  done
  alive || fail "the desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a terminal that finished instead of getting a shell fails with the steps to start it again" {
  local out
  : >"$TERMS/finished"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == *"hc gave it no shell"*"/resume session s1" ]] || fail "output: $out"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

# Herdr 0.1.23 drops the resume report of a Pi ended by SIGKILL, but a bash
# that runs its resume launcher (or any command) is not a shell to type into.
@test "a shell that runs Herdr's resume launcher, a command, or that hc gives no argv for, gets no resume line" {
  local argv out
  for argv in '["/usr/bin/bash","-ic","exec \"$1\" __resume \"$2\" --first","/usr/bin/bash","/h","/f"]' \
    '["bash","-c","sleep 9"]' '["-bash","-lic","x"]' '["bash","/s/script.sh"]' '[]'; do
    # Each round ends a Pi: start another, and point the desk and its record at it.
    kill "$DESK_PID" 2>/dev/null || true
    rm -f "$TERMS/sent" "$HC_LOG.seen"
    sleep 300 >/dev/null 2>&1 3>&- &
    DESK_PID=$!
    desk idle
    jq --argjson pid "$DESK_PID" --arg ticks "$(awk '{ print $22 }' "/proc/$DESK_PID/stat")" --arg pi "$BATS_TEST_TMPDIR/pathbin/pi" \
      '.pid = $pid | .start_ticks = $ticks | .pi = $pi' "$RECORDS/t9.json" >"$RECORDS/t9.tmp" && mv "$RECORDS/t9.tmp" "$RECORDS/t9.json"
    out="$(SHELL_ARGV="$argv" BERCAIL_DESK_RESTART_WAIT=1 "$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted at $argv: $out"
    [[ "$out" == *"hc gave it no shell"* ]] || fail "$argv: $out"
    [[ ! -f "$TERMS/sent" ]] || fail "typed at $argv: $(cat "$TERMS/sent")"
  done
}

@test "a login shell hc gives is a shell to type into" {
  local out
  out="$(SHELL_ARGV='["-bash"]' "$ROOT/bin/bercail" desk restart t9)" || fail "restart: $out"
  [[ -s "$TERMS/sent" ]] || fail "nothing typed"
}

@test "a desk whose own pi is too old restarts on bercail's pi, and says so" {
  local out
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 99.0.0
  fake_pi "$BATS_TEST_TMPDIR/pathbin/pi" 0.75.5 '>&2'
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" || fail "restart: $out"
  [[ "$out" == "warning: desk t9 (app-1: Fix it): its pi $BATS_TEST_TMPDIR/pathbin/pi is Pi 0.75.5, older than the $MIN bercail needs; starting $BATS_TEST_TMPDIR/bin/pi instead"$'\n'"desk t9 (app-1: Fix it) restarted on session s1" ]] \
    || fail "output: $out"
  [[ "$(cat "$TERMS/sent")" == *" exec bercail-desk-agent $BATS_TEST_TMPDIR/bin/pi --session $WORK/s1.jsonl "* ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a desk whose recorded pi is gone restarts on bercail's pi, not another its PATH finds" {
  local out
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 99.0.0
  jq --arg pi "$BATS_TEST_TMPDIR/gone/pi" '.pi = $pi' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" || fail "restart: $out"
  [[ "$out" == "warning: desk t9 (app-1: Fix it): its pi $BATS_TEST_TMPDIR/gone/pi is gone; starting $BATS_TEST_TMPDIR/bin/pi instead"$'\n'* ]] \
    || fail "output: $out"
  [[ "$(cat "$TERMS/sent")" == *" exec bercail-desk-agent $BATS_TEST_TMPDIR/bin/pi --session $WORK/s1.jsonl "* ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a desk whose own pi and bercail's will not do is left running, and nothing is typed" {
  local out
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  # A pi that fails on --version, though its error names a version.
  printf '#!/bin/sh\necho "node 22.22.3 cannot load it" >&2\nexit 1\n' >"$BATS_TEST_TMPDIR/pathbin/pi"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == "error: desk t9 (app-1: Fix it) is not restarted: its pi $BATS_TEST_TMPDIR/pathbin/pi fails on --version, and bercail's pi $BATS_TEST_TMPDIR/bin/pi is Pi 0.75.5, older than the $MIN bercail needs; put Pi $MIN or newer first on PATH (bercail bstack setup installs it)" ]] \
    || fail "fails: $out"
  # None: the folder its PATH named was removed, as mise removes an old install.
  rm "$BATS_TEST_TMPDIR/pathbin/pi"
  printf 'PATH=%s\0' "$BATS_TEST_TMPDIR/pathbin" >"$BERCAIL_PROC_DIR/$DESK_PID/environ"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == "error: desk t9 (app-1: Fix it) is not restarted: its record names no pi, and the PATH its Pi started with finds none, and bercail's pi $BATS_TEST_TMPDIR/bin/pi is Pi 0.75.5,"* ]] \
    || fail "none: $out"
  alive || fail "the desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a relative PATH entry of the desk's finds its pi from the desk's folder" {
  local out
  mkdir -p "$WORK/relbin"
  fake_pi "$WORK/relbin/pi" 99.0.0
  printf 'PATH=relbin:/usr/bin:/bin\0' >"$BERCAIL_PROC_DIR/$DESK_PID/environ"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" || fail "restart: $out"
  [[ "$(cat "$TERMS/sent")" == *" exec bercail-desk-agent $WORK/relbin/pi --session $WORK/s1.jsonl "* ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "a pi that answers by folder is asked in the desk's folder" {
  local out
  fake_pi "$BATS_TEST_TMPDIR/bin/pi" 0.75.5
  # A shim, as mise's: the folder picks the Pi. The desk's folder pins an old one.
  printf '#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n' >"$BATS_TEST_TMPDIR/shim"
  chmod +x "$BATS_TEST_TMPDIR/shim"
  : >"$WORK/.old-pi"
  jq --arg pi "$BATS_TEST_TMPDIR/shim" '.pi = $pi' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail" desk restart t9 2>&1)" && fail "restarted: $out"
  [[ "$out" == *"is not restarted: its pi $BATS_TEST_TMPDIR/shim is Pi 0.75.5, older than the $MIN bercail needs, and bercail's pi"* ]] || fail "output: $out"
  alive || fail "the desk's Pi was ended"
  [[ ! -f "$TERMS/sent" ]] || fail "typed: $(cat "$TERMS/sent")"
}

@test "desk agent runs the installed bercail-desk-agent in its place, else plain Pi, for the desk mod" {
  mkdir -p "$HOME/.local/bin"
  printf '#!/usr/bin/env bash\necho "wrapper $$ $#"\n' >"$HOME/.local/bin/bercail-desk-agent"
  chmod +x "$HOME/.local/bin/bercail-desk-agent"
  printf '#!/usr/bin/env bash\necho "pi $$ $#"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  # exec: the wrapper takes bercail's process, so the pid hc holds is the desk's.
  out="$(bash -c 'echo "$$"; exec "$1" desk agent' _ "$ROOT/bin/bercail")" || fail "$out"
  [[ "$out" =~ ^([0-9]+)$'\n'"wrapper "([0-9]+)" 0"$ && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]] || fail "wrapper: $out"
  # Not runnable, though on PATH: Pi.
  chmod -x "$HOME/.local/bin/bercail-desk-agent"
  out="$(PATH="$HOME/.local/bin:$PATH" "$ROOT/bin/bercail" desk agent)" || fail "$out"
  [[ "$out" == "pi "*" 0" ]] || fail "no runnable wrapper: $out"
  # A folder there is no program either.
  rm "$HOME/.local/bin/bercail-desk-agent" && mkdir "$HOME/.local/bin/bercail-desk-agent"
  out="$(PATH="$HOME/.local/bin:$PATH" "$ROOT/bin/bercail" desk agent)" || fail "$out"
  [[ "$out" == "pi "*" 0" ]] || fail "a folder: $out"
  run "$ROOT/bin/bercail" desk agent --model x
  [[ "$status" -eq 1 && "$output" == *"usage: bercail desk agent"* ]] || fail "args: $output"
}
