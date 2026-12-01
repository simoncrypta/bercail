#!/usr/bin/env bats
# bin/bercail-desk-agent: what the desk runs, from config.toml and its arguments.
# wait_for evals its single-quoted condition on each try.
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
  cat >"$BATS_TEST_TMPDIR/bin/other" <<'AGENT'
#!/usr/bin/env bash
printf 'other'
for a in "$@"; do printf ' [%s]' "$a"; done
printf '\n'
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/other"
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

# The fake Pi prints its argv and the Anthropic key it got.
fake_pi() {
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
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

# Polls a signal (a file, a pid, an mtime). The deadline is long so a loaded machine
# still fails loudly instead of racing a fixed sleep.
wait_for() {
  local _
  for _ in $(seq 1 100); do
    if eval "$1"; then return 0; fi
    sleep 0.1
  done
  fail "timed out: $1"
}

# A hung agent: the sleep is the process, not a wait for something else to be ready.
pi_sleeps() {
  printf '#!/usr/bin/env bash\nexec sleep "${AGENT_LIFE:-2}"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# The prompt run that writes issue bercail-0uo. The resume case keeps that issue;
# the shell script did this in the previous case, so each @test rebuilds it.
seed_issue() {
  arrange_record
  desk --prompt 'Your job is beads issue bercail-0uo. Run it.' pi --verbose >/dev/null
}

@test "the desk runs the Pi lead from lead.json, with the desk extension and no Anthropic env" {
  local got LEAD EXT
  LEAD="$HOME/.local/share/bercail/pi/lead.json"
  EXT="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
  got="$(desk 2>&1)" && fail "a bstack desk without its lead should not start: $got"
  [[ "$got" == *"lead.json is missing; run bercail update"* ]] || fail "missing lead says what to run: $got"
  mkdir -p "$(dirname "$LEAD")" "$(dirname "$EXT")"
  jq -n '$ARGS.positional' --args -- pi --model claude-bridge/opus:high --append-system-prompt "/a b/instructions.md" >"$LEAD"
  expect "$(ANTHROPIC_API_KEY=secret desk --prompt 'Do bercail-1')" \
    "pi [--append-system-prompt] [] [--model] [claude-bridge/opus:high] [--append-system-prompt] [/a b/instructions.md] [Do bercail-1] key=none" \
    "bstack runs the lead, the prompt as its first message, without an API key"
  : >"$EXT"
  expect "$(desk)" "pi [--append-system-prompt] [] [-e] [$EXT] [--model] [claude-bridge/opus:high] [--append-system-prompt] [/a b/instructions.md] key=none" \
    "the lead loads the desk extension"
  expect "$(desk pi -e "$EXT" --verbose)" "pi [--append-system-prompt] [] [-e] [$EXT] [--verbose] key=none" "the desk extension is loaded once"
  expect "$(desk pi -- '- a message')" "pi [--append-system-prompt] [] [-e] [$EXT] [--] [- a message] key=none" "the extension comes before --"
}

# Pi on the backend would wl-copy to that machine's clipboard; OSC 52 reaches the
# Herdr window that shows the desk, a client's included.
@test "the desk starts Pi with PI_CLIPBOARD_OSC52=1" {
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
printf 'osc52=%s\n' "${PI_CLIPBOARD_OSC52:-unset}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  expect "$(PI_CLIPBOARD_OSC52='' desk pi)" "osc52=1" "Pi gets PI_CLIPBOARD_OSC52=1"
}

@test "git in the desk's Pi opens no editor: a commit with no -m returns at once" {
  pi_runs_git_editors
  no_git_editor_opened "$(GIT_MERGE_AUTOEDIT=yes desk pi)"
}

# A bstack lead with a model and a thinking level, as bercail update writes it.
arrange_lead() {
  LEAD="$HOME/.local/share/bercail/pi/lead.json"
  mkdir -p "$(dirname "$LEAD")"
  jq -n '$ARGS.positional' --args -- pi --model claude-bridge/opus:high -e /guard.ts \
    --append-system-prompt "/a b/instructions.md" --skill /s >"$LEAD"
}

@test "--model swaps the lead's model and changes nothing else" {
  arrange_lead
  expect "$(desk --prompt 'Do bercail-1' --model claude-bridge/fable:high)" \
    "pi [--append-system-prompt] [] [--model] [claude-bridge/fable:high] [-e] [/guard.ts] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [Do bercail-1] key=none" \
    "the lead runs on the given model, the rest of its argv as it was"
  expect "$(desk --model claude-bridge/fable:low --prompt x)" \
    "pi [--append-system-prompt] [] [--model] [claude-bridge/fable:low] [-e] [/guard.ts] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [x] key=none" \
    "the options come in either order"
  expect "$(desk --model m2 pi --model=m1 --verbose)" "pi [--append-system-prompt] [] [--model=m2] [--verbose] key=none" "an equals --model is swapped in place"
  expect "$(desk --model m2 pi --verbose -- --model)" "pi [--append-system-prompt] [] [--model] [m2] [--verbose] [--] [--model] key=none" \
    "a Pi command with no --model gets one; a message after -- is not a flag"
  local got
  got="$(desk --model m2 other --verbose 2>&1)" && fail "--model on a command that is not Pi should fail: $got"
  [[ "$got" == *"--model is for Pi"* ]] || fail "not-Pi message: $got"
}

@test "a desk on --model records it, and its resume relaunches on it" {
  local cmd
  arrange_lead
  arrange_record
  ln -s "$ROOT/bin/bercail-desk-agent" "$BATS_TEST_TMPDIR/bin/bercail-desk-agent"
  desk --prompt 'Your job is beads issue bercail-ev6. Run it.' --model claude-bridge/fable:high >/dev/null
  expect "$(record '.args[0:2]')" '["--model","claude-bridge/fable:high"]' "the record's flags carry the swapped model"
  # shellcheck source=/dev/null
  cmd="$(source "$ROOT/lib/common.sh" && source "$ROOT/lib/desk.sh" \
    && desk_resume_command "$(record '.session = "0199-r"')" "$(jq -r .pi "$RECORDS/t9.json")")"
  expect "$(bash -c "$cmd")" \
    "pi [--append-system-prompt] [] [--session-id] [0199-r] [--model] [claude-bridge/fable:high] [-e] [/guard.ts] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] key=none" \
    "the resumed desk runs Pi on the model it had"
}

@test "--role autopilot runs the lead as bstack's autopilot, and its record restores a plain lead" {
  local prompt got
  arrange_lead
  arrange_record
  prompt="$HOME/.local/share/bercail/pi/agents/bstack-autopilot.md"
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
printf 'pi'
for a in "$@"; do printf ' [%s]' "$a"; done
printf ' role=%s\n' "${BERCAIL_ROLE:-none}"
AGENT
  expect "$(desk --prompt 'Your job is beads issue bercail-ap1. Run it.' --role autopilot)" \
    "pi [--append-system-prompt] [] [--append-system-prompt] [$prompt] [--model] [claude-bridge/opus:high] [-e] [/guard.ts] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [Your job is beads issue bercail-ap1. Run it.] role=autopilot" \
    "the autopilot desk gets its role and prompt"
  record '.args' | jq -e 'index("--append-system-prompt") as $i | .[$i + 1] == "/a b/instructions.md" and (any(.[]; contains("bstack-autopilot")) | not)' >/dev/null \
    || fail "a restore must not replay the autopilot prompt without its role: $(record .args)"
  got="$(desk --role lead 2>&1)" && fail "only autopilot is a desk role: $got"
  [[ "$got" == *"--role takes autopilot"* ]] || fail "$got"
}

@test "a given command runs as is; a given pi gets the desk extension and no Anthropic env" {
  local EXT
  EXT="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
  mkdir -p "$(dirname "$EXT")" "$XDG_CONFIG_HOME/bercail"
  : >"$EXT"
  # The switch an older config may still carry is not read.
  printf '[bstack]\nenabled = false\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  expect "$(ANTHROPIC_API_KEY=mine desk pi --prompt x)" "pi [--append-system-prompt] [] [-e] [$EXT] [--prompt] [x] key=none" "a given pi command"
  expect "$(desk --prompt x other --verbose)" "other [--verbose] [x]" "a given command runs as is, the prompt last"
}

@test "a desk writes its record and its command stays the same" {
  local got
  arrange_record
  got="$(desk --prompt 'Your job is beads issue bercail-0uo. Run it.' pi --verbose)"
  expect "$got" "pi [--append-system-prompt] [] [--verbose] [Your job is beads issue bercail-0uo. Run it.] key=none" \
    "the desk runs its command, with an empty append"
  expect "$(record '[.address, .session, .harness, .issue, .issue_title, .space, .args]')" \
    '["t9","","pi","bercail-0uo","","sp1",["--verbose"]]' "a record, with the prompt out of its flags"
  expect "$(record .cwd | jq -r .)" "$PWD" "the record has the folder"
}

@test "the record names the pi the desk's PATH found, and a resume on that path keeps it" {
  arrange_record
  desk pi --verbose >/dev/null
  expect "$(record .pi | jq -r .)" "$BATS_TEST_TMPDIR/bin/pi" "the record has the pi exec runs"
  mkdir -p "$BATS_TEST_TMPDIR/older"
  printf '#!/usr/bin/env bash\nexit 9\n' >"$BATS_TEST_TMPDIR/older/pi"
  chmod +x "$BATS_TEST_TMPDIR/older/pi"
  PATH="$BATS_TEST_TMPDIR/older:$PATH" desk "$BATS_TEST_TMPDIR/bin/pi" --session-id 0199-a >/dev/null
  expect "$(record '[.pi, .harness, .session]')" "[\"$BATS_TEST_TMPDIR/bin/pi\",\"pi\",\"0199-a\"]" \
    "a resume on the recorded path records it again, not the first pi on PATH"
  mkdir -p "$BATS_TEST_TMPDIR/work/tools"
  cp "$BATS_TEST_TMPDIR/bin/pi" "$BATS_TEST_TMPDIR/work/tools/pi"
  (cd "$BATS_TEST_TMPDIR/work" && PATH="tools:$PATH" "$ROOT/bin/bercail-desk-agent" pi >/dev/null)
  expect "$(record .pi | jq -r .)" "$BATS_TEST_TMPDIR/work/tools/pi" "a pi found on a relative PATH entry is recorded absolute"
}

@test "a child issue's record keeps its dotted id, and a sentence's period is not part of it" {
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"bercail-237.15","bercail.issue_title":"Discuss"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is beads issue bercail-237.15: Discuss. Run it.' pi >/dev/null
  expect "$(record '[.issue, .issue_title]')" '["bercail-237.15","Discuss"]' "the record names the child issue, as its label does"
  desk --prompt 'Your job is beads issue bercail-237.15. Run it.' pi >/dev/null
  expect "$(record .issue)" '"bercail-237.15"' "the period that ends the sentence is not in the id"
}

@test "a trail desk's record names its trail, as dispatch's follow-ups check it" {
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"trail:12","bercail.issue_title":"Measure it"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is trail:12: Measure it. Run `bercail job show trail:12` (its body and comments) and do the work it describes.' pi >/dev/null
  expect "$(record '[.issue, .issue_title]')" '["trail:12","Measure it"]' "the record names the trail, as its label does"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"trail:13","bercail.issue_title":"Migrate beads issue app-9"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is trail:13: Migrate beads issue app-9. Run `bercail job show trail:13` (its body and comments) and do the work it describes.' pi >/dev/null
  expect "$(record .issue)" '"trail:13"' "a beads id in the trail's title is not the job"
}

@test "a resume keeps session, flags and issue" {
  seed_issue
  desk pi --session-id 0199-given --verbose >/dev/null
  expect "$(record '[.session, .issue, .args]')" '["0199-given","bercail-0uo",["--verbose"]]' \
    "a resume names its session and keeps the terminal's issue"
}

@test "the desk record takes issue_title from the label, and a resume keeps it" {
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"bercail-0uo","bercail.issue_title":"Short title"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is beads issue bercail-0uo: Short title. Run it.' pi --verbose >/dev/null
  expect "$(record .issue_title)" '"Short title"' "title comes from the label when it names the issue"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"other-1","bercail.issue_title":"Wrong"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk pi --session-id 0199-kept --verbose >/dev/null
  expect "$(record '[.issue, .issue_title, .session]')" '["bercail-0uo","Short title","0199-kept"]' \
    "resume keeps the title when the label names a different issue"
}

@test "Pi records its session and resume-safe flags" {
  local got
  arrange_record
  got="$(desk --prompt 'Your job is beads issue bercail-yql. Run it.' pi --model m:high -e /x.ts --skill /s 'native')"
  expect "$got" "pi [--append-system-prompt] [] [--model] [m:high] [-e] [/x.ts] [--skill] [/s] [native] [Your job is beads issue bercail-yql. Run it.] key=none" \
    "a Pi desk runs its argv, with an empty append"
  expect "$(record '[.session, .harness, .issue, .args]')" '["","pi","bercail-yql",["--model","m:high","-e","/x.ts","--skill","/s"]]' \
    "Pi keeps flag values, not its first messages"
  desk pi --session-id 0199-a --thinking high -- 'a message' >/dev/null
  expect "$(record '[.session, .issue, .args]')" '["0199-a","bercail-yql",["--thinking","high"]]' \
    "Pi's resume names its session and keeps the terminal's issue"
  desk pi --session=0199-b -c --resume --fork 0199-c --name desk >/dev/null
  expect "$(record '[.session, .args]')" '["0199-b",["--name","desk"]]' \
    "Pi does not replay continue, resume or fork beside its session"
  desk pi --session 0199-d --continue --verbose >/dev/null
  expect "$(record '[.session, .args]')" '["0199-d",["--verbose"]]' \
    "--continue is dropped and the session flag is not recorded twice"
  desk pi --session-id=0199-e --verbose >/dev/null
  expect "$(record '[.session, .args]')" '["0199-e",["--verbose"]]' "an equals session flag is recorded once"
}

@test "a multiline flag value is one argument" {
  local prompt
  arrange_record
  prompt=$'You review.\nRead only the stack.'
  desk pi --append-system-prompt "$prompt" >/dev/null
  expect "$(record .args)" "$(jq -cn --arg p "$prompt" '["--append-system-prompt", $p]')" \
    "multiline flag values remain one argument"
}

@test "records are private, and an existing dir is left as it was" {
  arrange_record
  rm -rf "$RECORDS"
  (umask 022; desk pi --verbose >/dev/null)
  expect "$(stat -c %a "$RECORDS")" 700 "a new desk-sessions dir is private"
  expect "$(stat -c %a "$RECORDS/t9.json")" 600 "the record is private"
  chmod 755 "$RECORDS"
  (umask 022; desk pi --verbose >/dev/null)
  expect "$(stat -c %a "$RECORDS")" 755 "an existing desk-sessions dir keeps its mode"
  expect "$(stat -c %a "$RECORDS/t9.json")" 600 "rewriting the record stays private"
  printf '#!/usr/bin/env bash\numask\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  expect "$(umask 022; desk pi)" 0022 "the agent keeps the umask it was started with"
}

@test "headless runs and other commands get no record" {
  local headless
  arrange_record
  rm -f "$RECORDS/t9.json"
  for headless in "pi -p hi" "pi --model m --print hi" "pi --print=hi" "pi --verbose -p hi"; do
    # shellcheck disable=SC2086
    desk $headless >/dev/null
    [[ ! -e "$RECORDS/t9.json" ]] || fail "headless run got a record: $headless"
  done
  desk other --verbose >/dev/null
  [[ ! -e "$RECORDS/t9.json" ]] || fail "a command that is not Pi got a record"
}

@test "no record outside a desk, and a failure never stops the desk" {
  arrange_record
  rm -f "$RECORDS/t9.json"
  printf '{"labels":{}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk pi >/dev/null
  [[ ! -e "$RECORDS/t9.json" ]] || fail "a terminal that is not a desk got a record"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  (unset HC_TERMINAL_ID; desk pi >/dev/null)
  [[ ! -e "$RECORDS/t9.json" ]] || fail "outside hc there is no address to key on"
  printf '#!/usr/bin/env bash\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/hc.down"
  mv "$BATS_TEST_TMPDIR/bin/hc" "$BATS_TEST_TMPDIR/hc.up"
  mv "$BATS_TEST_TMPDIR/bin/hc.down" "$BATS_TEST_TMPDIR/bin/hc"
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
  hash -r
  [[ "$(desk pi)" == "pi "* ]] || fail "hc down must not stop the desk"
  [[ ! -e "$RECORDS/t9.json" ]] || fail "hc down: no record"
}

@test "hc status cannot overwrite the selected session" {
  arrange_record
  pi_sleeps
  status() { jq -cn --argjson r "$1" '{jsonrpc: "2.0", method: "event", params: {type: "status", terminal: "t9", data: {records: $r}}}'; }
  { status '{"0199-second":{"app":"pi"}}'; } >"$EVENTS"
  AGENT_LIFE=1 desk pi --session-id 0199-given >/dev/null
  expect "$(record .session)" '"0199-given"' "hc reports do not replace the selected session"
}

@test "the record names the running agent" {
  local pid
  arrange_record
  pi_sleeps
  : >"$EVENTS"
  AGENT_LIFE=30 "$ROOT/bin/bercail-desk-agent" pi >/dev/null &
  pid=$!
  wait_for '[[ -f "$RECORDS/t9.json" && "$(record .pid 2>/dev/null)" == "$pid" ]]'
  kill "$pid"
  wait "$pid" 2>/dev/null || true
}

@test "the watcher goes when the agent does" {
  arrange_record
  pi_sleeps
  AGENT_LIFE=1 desk pi >/dev/null
  wait_for '[[ -s "$BATS_TEST_TMPDIR/events.pid" ]] && ! kill -0 "$(cat "$BATS_TEST_TMPDIR/events.pid")" 2>/dev/null'
}

@test "the desk runs on its own scratch TMPDIR, and its watcher sweeps it and a killed sibling's when the agent exits" {
  local root="$XDG_CACHE_HOME/bercail/scratch" seen
  arrange_record
  sleep 0 &
  local dead=$!
  wait "$dead"
  # The agent leaves its TMPDIR and a sibling's left by a kill, then exits.
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<AGENT
#!/usr/bin/env bash
printf '%s' "\$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
touch "\$TMPDIR/copy"
mkdir -p "$root/$dead" && : >"$root/.$dead"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  desk pi >/dev/null
  seen="$(cat "$BATS_TEST_TMPDIR/seen")"
  [[ "$seen" =~ ^"$root"/[0-9]+$ ]] || fail "the desk's TMPDIR is <root>/<pid>: $seen"
  wait_for '[[ ! -e "$seen" && ! -e "$root/$dead" ]]'
}

@test "a recorded desk's start sweeps your old temp dir entries by itself, while the agent runs" {
  local pid
  arrange_record
  mkdir -p "$BERCAIL_TMP_ROOT/old-copy/bin"
  : >"$BERCAIL_TMP_ROOT/old-copy/bin/op"
  chmod a-w "$BERCAIL_TMP_ROOT/old-copy/bin"
  find "$BERCAIL_TMP_ROOT/old-copy" -exec touch -d '3 days ago' {} +
  pi_sleeps
  # Not desk: a kill of the function's subshell would leave the agent.
  AGENT_LIFE=30 "$ROOT/bin/bercail-desk-agent" pi >/dev/null &
  pid=$!
  wait_for '[[ ! -e "$BERCAIL_TMP_ROOT/old-copy" ]]'
  kill -0 "$pid" || fail "the sweep came only after the agent exited"
  kill "$pid"
  wait "$pid" 2>/dev/null || true
}

@test "a desk that exits while its start sweep still runs leaves no scratch: that sweep does not hold the folder" {
  local root="$XDG_CACHE_HOME/bercail/scratch" seen
  arrange_record
  # The start sweep passes the live agent's folder by, then looks at the temp
  # dir, which asks id for the uid. This id says it is there and waits to be
  # let go (15s at most); the agent ends once the sweep is in it.
  cat >"$BATS_TEST_TMPDIR/bin/id" <<ID
#!/bin/sh
: >"$BATS_TEST_TMPDIR/in-id"
for _ in \$(seq 1 150); do [ -e "$BATS_TEST_TMPDIR/let-go" ] && break; sleep 0.1; done
exec /usr/bin/id "\$@"
ID
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<PI
#!/usr/bin/env bash
printf '%s' "\$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
for _ in \$(seq 1 100); do [[ -e "$BATS_TEST_TMPDIR/in-id" ]] && break; sleep 0.1; done
PI
  chmod +x "$BATS_TEST_TMPDIR/bin/id" "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  desk pi >/dev/null
  seen="$(cat "$BATS_TEST_TMPDIR/seen")"
  [[ "$seen" == "$root"/* ]] || fail "no scratch TMPDIR: $seen"
  [[ -e "$BATS_TEST_TMPDIR/in-id" ]] || fail "the agent ended before the start sweep reached the temp dir"
  wait_for '[[ ! -e "$seen" ]]' || { : >"$BATS_TEST_TMPDIR/let-go"; return 1; }
  : >"$BATS_TEST_TMPDIR/let-go"
}

@test "a desk with no watcher keeps the TMPDIR it was given, so it leaves no scratch" {
  local root="$XDG_CACHE_HOME/bercail/scratch"
  printf '#!/usr/bin/env bash\nprintf "%%s" "$TMPDIR" >"%s/seen"\n' "$BATS_TEST_TMPDIR" >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  desk pi >/dev/null
  [[ "$(cat "$BATS_TEST_TMPDIR/seen")" == "$TMPDIR" ]] || fail "an unrecorded desk got a scratch TMPDIR: $(cat "$BATS_TEST_TMPDIR/seen")"
  [[ -z "$(ls -A "$root" 2>/dev/null)" ]] || fail "it left scratch: $(ls -A "$root")"
}

@test "the watcher keeps the record fresh while the agent runs" {
  local pid
  arrange_record
  pi_sleeps
  AGENT_LIFE=30 "$ROOT/bin/bercail-desk-agent" pi >/dev/null &
  pid=$!
  wait_for '[[ "$(record .pid 2>/dev/null)" == "$pid" ]]'
  touch -d '2020-01-01' "$RECORDS/t9.json"
  wait_for '[[ "$(stat -c %Y "$RECORDS/t9.json")" -gt 1600000000 ]]'
  kill "$pid"
  wait "$pid" 2>/dev/null || true
}
