#!/usr/bin/env bats
# bin/bercail-desk-agent: what the desk runs, from config.toml and its arguments.
# shellcheck disable=SC2016

setup() {
  load test_helper
  isolate
  # A flag value can contain a newline; pipelines that check it must still fail the test.
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  hash -r
  # A key in the environment would show up as key=none failing. Tests that want one set it inline.
  unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
  fake_pi
  # The guard, as bercail update puts it: a Pi command that does not load it gets it.
  GUARD="$HOME/.local/share/bercail/pi/extensions/guard.ts"
  mkdir -p "${GUARD%/*}"
  : >"$GUARD"
  # Every process the test starts inherits this FIFO open, so teardown can wait for them all.
  mkfifo "$BATS_TEST_TMPDIR/hold"
  exec {HOLD}<>"$BATS_TEST_TMPDIR/hold"
}

# A desk's watcher ignores TERM, as does the hc it starts: they end after the
# agent (see arrange_record). The FIFO also covers what outlives the watcher,
# so nothing is left for tests/run.sh's leak check.
teardown() {
  local held rc=0
  exec {held}<"$BATS_TEST_TMPDIR/hold" {HOLD}>&-
  read -r -t 10 -u "$held" _ || rc=$?
  exec {held}<&-
  ((rc <= 128)) || fail "a process the test started still runs after 10s"
}

desk() { "$ROOT/bin/bercail-desk-agent" "$@"; }
expect() { [[ "$1" == "$2" ]] || fail "$3: got '$1', want '$2'"; }

# The fake Pi prints its argv and the Anthropic key it got, and a version new enough for a restore.
fake_pi() {
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
[[ "$1" != --version ]] || { echo 99.0.0; exit 0; }
printf 'pi'
for a in "$@"; do printf ' [%s]' "$a"; done
printf ' key=%s\n' "${ANTHROPIC_API_KEY:-none}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# Fake hc: a labelled desk unless a test says otherwise. Records land under the test HOME.
# Its events are $EVENTS, then a heartbeat every 0.2s, as hc's own wake the
# watcher: it sees its agent go and closes the stream. It notes its pid to be checked.
arrange_record() {
  export HC_TERMINAL_ID=t9
  RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  EVENTS="$BATS_TEST_TMPDIR/events"
  : >"$EVENTS"
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<HC
#!/usr/bin/env bash
printf '%s token=%s\n' "\$1" "\${OSC7577_TOKEN-unset}" >>"$BATS_TEST_TMPDIR/hc-env"
case "\$1" in
  get) cat "$BATS_TEST_TMPDIR/terminal.json" ;;
  events)
    printf '%s\n' "\$\$" >"$BATS_TEST_TMPDIR/events.pid"
    cat "$EVENTS"
    while printf '{}\n'; do sleep 0.2; done
    ;;
esac
HC
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  hash -r
}

record() { jq -c "$1" "$RECORDS/t9.json"; }

# The line bercail desk restore types for RECORD (JSON): the compiled restore
# through bin/bercail, the record put at t8, a bare desk shell to an hc of its
# own that logs what it is sent. Every other terminal is a shell that is no desk:
# it is left alone, and holds no session.
restore_types() {
  local box="$BATS_TEST_TMPDIR/restore"
  need node
  mkdir -p "$box"
  jq '.address = "t8"' <<<"$1" >"$RECORDS/t8.json"
  printf '#!/bin/sh\n[ "$*" = "-eo args=" ]\n' >"$box/ps"
  printf '#!/bin/sh\necho "$(date +%%s).0 host systemd[1]: Unmounted."\n' >"$box/journalctl"
  cat >"$box/hc" <<'HC'
#!/usr/bin/env bash
labels='{"bercail.role":"agent","bercail.space":"sp1"}'
[[ "$2" == t8 ]] || labels='{}'
case "$1" in
  ls) echo '{"terminals":[{"address":"t8","state":"live"}]}' ;;
  get) printf '{"address":"%s","state":"live","reason":null,"pid":7,"foreground":{"name":"bash","pid":7,"argv":["bash"]},"labels":%s}\n' "$2" "$labels" ;;
  send) printf '%s' "$3" >"${0%/*}/sent" ;;
esac
HC
  chmod +x "$box/ps" "$box/journalctl" "$box/hc"
  PATH="$box:$PATH" HC_BIN="$box/hc" "$ROOT/bin/bercail" desk restore >"$box/out" 2>&1 || fail "restore: $(cat "$box/out")"
  cat "$box/sent"
  rm -f "$RECORDS/t8.json" "$box/sent"
}

# --- Herdr's resume (OSC 7577) ---

# A kept desk, and a Pi new enough for the lead that prints its argv, pid,
# folder, role and resume token, and leaves a mark that it ran.
keep_desk() { # [keep] [labels]
  local labels='{"bercail.role":"agent","bercail.space":"sp1"}'
  printf '{"state":"live","keep":%s,"labels":%s}\n' "${1:-true}" "${2:-$labels}" >"$BATS_TEST_TMPDIR/terminal.json"
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<AGENT
#!/usr/bin/env bash
[[ "\$1" != --version ]] || { echo 99.0.0; exit 0; }
: >"$BATS_TEST_TMPDIR/pi-ran"
printf 'pi'
for a in "\$@"; do printf ' [%s]' "\$a"; done
printf ' pid=%s cwd=%s role=%s token=%s term=%s\n' "\$\$" "\$PWD" "\${BERCAIL_ROLE:-none}" "\${OSC7577_TOKEN-unset}\${RESUME_TOKEN:+/leaked}" "\$TERM \${COLORTERM:-}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# Omarchy generates its current Pi theme and copies it into AGENT_DIR, as each
# theme switch does. Pi watches the copy, so a desk on it follows the next switch.
omarchy_pi_theme() { # agent_dir
  mkdir -p "$HOME/.local/state/omarchy/current/theme" "$1/themes"
  : >"$HOME/.local/state/omarchy/current/theme/pi.json"
  : >"$1/themes/omarchy-system.json"
}

# A desk as Herdr resumes it: a kept terminal, its record from the last run, and
# today's lead.
arrange_resume() { # role args
  arrange_record
  keep_desk
  WORK="$BATS_TEST_TMPDIR/work dir"
  mkdir -p "$WORK" "$RECORDS" "$HOME/.local/share/bercail/pi"
  jq -n --arg guard "$GUARD" '["pi", "--model", "lead/m:high", "-e", "npm:pi-claude-bridge@0.13.0", "-e", $guard]' >"$HOME/.local/share/bercail/pi/lead.json"
  jq -n --arg cwd "$WORK" --arg pi "$BATS_TEST_TMPDIR/bin/pi" --arg role "$1" --argjson args "$2" \
    '{address: "t9", session: "0199-s", cwd: $cwd, harness: "pi", pi: $pi, issue: "bercail-r1", issue_title: "Resume it",
      space: "sp1", role: $role, args: $args, pid: 1}' >"$RECORDS/t9.json"
}

@test "--resume starts the desk again from its record: its folder, session, flags, role and today's bridge, no stale session" {
  local out want pid args
  args="$(jq -cn --arg guard "$GUARD" '["--model","saved/m:low","-e","npm:pi-claude-bridge@0.13.0","-e",$guard,"--agent-dir","/a dir"]')"
  arrange_resume autopilot "$(jq -cn --arg guard "$GUARD" '["--model", "saved/m:low", "-e", "npm:pi-claude-bridge@0.12.0", "-e", $guard, "--agent-dir", "/a dir"]')"
  out="$(cd "$BATS_TEST_TMPDIR" && WT_HERDR_SESSION_ID=0199-stale BERCAIL_TASK_RESERVED=1 "$ROOT/bin/bercail-desk-agent" --resume)" \
    || fail "resume: $out"
  [[ "$out" =~ pid=([0-9]+) ]] || fail "pi did not run: $out"
  pid="${BASH_REMATCH[1]}"
  want="pi [--no-extensions] [--append-system-prompt] [] [--append-system-prompt] [$HOME/.local/share/bercail/pi/agents/bstack-autopilot.md] [--session-id] [0199-s]"
  want+="$(jq -r 'map(" [\(.)]") | join("")' <<<"$args") pid=$pid cwd=$WORK role=autopilot token=unset term=xterm-256color truecolor"
  expect "$out" "$want" "the desk comes back as it was, in its folder, on its session and role"
  expect "$(record '[.pid, .session, .issue, .issue_title, .role, .cwd, .args]')" \
    "$(jq -cn --argjson pid "$pid" --arg cwd "$WORK" --argjson args "$args" '[$pid, "0199-s", "bercail-r1", "Resume it", "autopilot", $cwd, $args]')" \
    "a fresh record, for the new pid"
}

@test "--resume of a plain record runs what bercail desk restore would type, as a lead" {
  local native typed
  arrange_resume "" '[]'
  ln -s "$ROOT/bin/bercail-desk-agent" "$BATS_TEST_TMPDIR/bin/bercail-desk-agent"
  native="$(BERCAIL_ROLE=autopilot TERM=dumb "$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $native"
  typed="$(restore_types "$(jq -c . "$RECORDS/t9.json")")"
  expect "${native% pid=*}" "$(bash -c "$typed" | sed 's/ pid=.*//')" "the same Pi argv either way"
  [[ "$native" == "pi [--no-extensions] [--append-system-prompt] [] [--session-id] [0199-s] [--model] [lead/m:high] [-e] [npm:pi-claude-bridge@0.13.0] [-e] [$GUARD] pid="*" role=none "*" term=xterm-256color truecolor" ]] \
    || fail "an old plain record comes back on today's lead, as a lead: $native"
}

@test "--resume uses Omarchy's theme again, and its fresh record does not keep it" {
  local out
  arrange_resume "" '["--verbose"]'
  omarchy_pi_theme "$HOME/.pi/agent"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [--session-id] [0199-s] "* ]] \
    || fail "the resumed desk did not get Omarchy's theme: $out"
  record '.args | index("--use-theme") == null' | grep -x true >/dev/null || fail "the record kept the theme: $(record .args)"
}

@test "--resume takes no other argument, and starts no Pi for a terminal or record that is not this desk's" {
  local out bad
  refused() { # want-in-message, then the command
    local want="$1"
    shift
    rm -f "$BATS_TEST_TMPDIR/pi-ran"
    if out="$("$@" 2>&1 </dev/null)"; then fail "resumed ($want): $out"; fi
    [[ "$out" == *"$want"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "want '$want' and no Pi: $out"
  }
  arrange_resume "" '[]'
  refused "--resume takes no other argument" desk --resume --verbose
  refused "--resume takes no other argument" desk --prompt hi --resume
  (unset HC_TERMINAL_ID; refused "not in an hc terminal" desk --resume)
  cp "$RECORDS/t9.json" "$BATS_TEST_TMPDIR/good.json"
  keep_desk false
  refused "t9 is not a kept desk" desk --resume
  keep_desk true '{"bercail.role":"bstack-builder","bercail.space":"sp1"}'
  refused "t9 is not a kept desk" desk --resume
  keep_desk
  for bad in '.address = "t8"' '.space = "sp2"' '.harness = "other"' '.session = ""' '.role = "lead"' 'del(.cwd)' \
    '.args = "--verbose"' '.args = [1]'; do
    jq "$bad" "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
    refused "does not name this desk's Pi session" desk --resume
  done
  rm "$RECORDS/t9.json"
  refused "does not name this desk's Pi session" desk --resume
  cp "$BATS_TEST_TMPDIR/good.json" "$RECORDS/t9.json"
  rm "$GUARD"
  refused "cannot resume: $GUARD is missing; run bercail update" desk --resume
  : >"$GUARD"
  jq --arg cwd "$BATS_TEST_TMPDIR/gone" '.cwd = $cwd' "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
  refused "its folder is gone: $BATS_TEST_TMPDIR/gone" desk --resume
  local real_jq
  real_jq="$(type -P jq)"
  cat >"$BATS_TEST_TMPDIR/bin/jq" <<JQ
#!/usr/bin/env bash
[[ "\$*" != *sk-canary* ]] || touch "$BATS_TEST_TMPDIR/key-in-argv"
exec "$real_jq" "\$@"
JQ
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  for bad in '.args = ["--api-key", "sk-canary"]' '.args = ["--api-key=sk-canary"]'; do
    "$real_jq" "$bad" "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
    refused "its flags hold an API key" desk --resume
    [[ "$out" != *sk-canary* ]] || fail "the key was shown: $out"
    [[ ! -e "$BATS_TEST_TMPDIR/key-in-argv" ]] || fail "the key was passed on jq's argv"
  done
}

# Pi's --session-id opens a fresh transcript for a file Pi wrote outside the
# folder's sessions (pi --session /elsewhere/file.jsonl); only its path reopens it.
@test "--resume reopens the transcript file its record names, and its session id once that file is gone" {
  local out file
  arrange_resume "" '[]'
  file="$BATS_TEST_TMPDIR/outside dir/a session.jsonl"
  mkdir -p "${file%/*}"
  printf '{"type":"session","id":"0199-s","cwd":"/elsewhere"}\n' >"$file"
  jq --arg f "$file" '.session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session] [$file] [--model] "* ]] || fail "not the recorded file: $out"
  expect "$(record '[.session, .session_file]')" "$(jq -cn --arg f "$file" '["0199-s", $f]')" \
    "the new record keeps the transcript before Pi's extension writes it"
  printf '%s\n' '{"type":"session","id":"another-session"}' >"$file"
  rm "$BATS_TEST_TMPDIR/pi-ran"
  if out="$(desk --resume 2>&1)"; then fail "reopened a different session: $out"; fi
  [[ "$out" == *"recorded transcript is not session 0199-s"* ]] || fail "$out"
  [[ ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "Pi ran on the replacement transcript"
  rm "$file"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session-id] [0199-s] [--model] "* ]] || fail "a session never written: $out"
}

@test "a desk started on a --session file records that transcript, by its absolute path" {
  local dir="$BATS_TEST_TMPDIR/w"
  arrange_record
  mkdir -p "$dir/rel dir"
  printf '{"type":"session","id":"0199-f"}\n{"type":"message"}\n' >"$dir/rel dir/s.jsonl"
  (cd "$dir" && desk pi --session "rel dir/s.jsonl" --verbose >/dev/null)
  expect "$(record '[.session, .session_file, .args]')" "$(jq -cn --arg f "$dir/rel dir/s.jsonl" '["0199-f", $f, ["--verbose"]]')" \
    "the record names the file and the session in it"
  desk pi --session 0199-d --verbose >/dev/null
  expect "$(record '[.session, .session_file]')" '["",null]' "a session id is not a file"
  (cd "$dir" && desk pi --session nope.jsonl >/dev/null)
  expect "$(record '[.session, .session_file]')" '["",null]' "a path that is no file names no session"
  printf '{"type":"message"}\n' >"$dir/nohdr.jsonl"
  (cd "$dir" && desk pi --session nohdr.jsonl >/dev/null)
  expect "$(record '[.session, .session_file]')" '["",null]' "a file with no session header names no session"
}

# Pi's --session takes a full or partial id and opens the session it matches;
# --session-id takes the text as the exact id, and opens a new, empty session
# for a prefix. Only the desk extension knows which session Pi opened.
@test "a desk started on a --session id prefix is not resumed until Pi names the session it opened" {
  local id=0199a7c4-5e2f-7b31-9d40-6a1e2f3b4c5d file out
  arrange_resume "" '[]'
  file="$BATS_TEST_TMPDIR/sessions/2026-12-13T00-00-00-000Z_$id.jsonl"
  mkdir -p "${file%/*}"
  printf '{"type":"session","id":"%s","cwd":"%s"}\n' "$id" "$WORK" >"$file"
  (cd "$WORK" && desk pi --session "${id:0:8}" --verbose >/dev/null)
  rm -f "$BATS_TEST_TMPDIR/pi-ran"
  if out="$(desk --resume 2>&1)"; then fail "Herdr's resume replayed the prefix: $out"; fi
  [[ "$out" == *"does not name this desk's Pi session"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "$out"
  # What the desk extension writes once Pi has opened the session.
  jq --arg id "$id" --arg f "$file" '.session = $id | .session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" \
    && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$(desk --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session] [$file] [--model] [lead/m:high] "* ]] || fail "not the opened transcript: $out"
}
