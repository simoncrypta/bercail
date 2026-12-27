#!/usr/bin/env bats
# Together with routine_run.test.ts, exercise the steps of RoutineRun.tla
# on the real runner and locks. Each case has its own HOME and stand-in queries.

setup() {
  load test_helper
  isolate
  need flock jq sha256sum node
  export PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin"
  export MEET="$BATS_TEST_TMPDIR/meet" Q="$BATS_TEST_TMPDIR/q"
  mkdir -p "$MEET" "$Q" "$XDG_CONFIG_HOME/bercail"
  CONFIG="$XDG_CONFIG_HOME/bercail/config.toml"
  STATE="$XDG_STATE_HOME/bercail/routines"
  : >"$CONFIG"
  shep_inbox
  # A query that prints $Q/<name>.out as its findings and logs that it ran.
  # $Q/<name>.exit exits with that status, after the line in $Q/<name>.err on
  # stderr. $Q/<name>.hold makes it say it started and wait for $MEET/release.
  cat >"$Q/query" <<'EOF'
#!/usr/bin/env bash
name="$1"
echo ran >>"$MEET/ran.$name"
echo "$$" >"$MEET/pid.$name"
if [[ -e "$Q/$name.hold" ]]; then
  touch "$MEET/started.$name"
  for _ in $(seq 100); do [[ -e "$MEET/release" ]] && break; sleep 0.1; done
fi
[[ ! -e "$Q/$name.err" ]] || cat "$Q/$name.err" >&2
[[ ! -e "$Q/$name.out" ]] || cat "$Q/$name.out"
exit "$(cat "$Q/$name.exit" 2>/dev/null || echo 0)"
EOF
  chmod +x "$Q/query"
}

# A query's child that a test lets outlive its run writes its pid to $MEET/child.
# KILL, as some ignore TERM.
teardown() {
  local pid
  [[ -f "$MEET/child" ]] || return 0
  while read -r pid; do kill -KILL "$pid" 2>/dev/null || true; done <"$MEET/child"
}

routine() { "$ROOT/bin/bercail" routine "$@"; }

# declare NAME [SCHEDULE]: a command routine running the stand-in query.
declare_routine() {
  printf '[routine.%s]\ncommand = ["%s", "%s"]\n%s\n\n' "$1" "$Q/query" "$1" "${2:-every = \"4h\"}" >>"$CONFIG"
}

# findings NAME JSON...: what NAME's query prints next.
findings() {
  local name="$1"
  shift
  printf '%s\n' "$@" >"$Q/$name.out"
}

# Shep has started once, so its inbox is there; setup calls it.
shep_inbox() {
  INBOX="$XDG_STATE_HOME/bercail/shep/inbox" DELIVERED="$XDG_STATE_HOME/bercail/shep/delivered"
  mkdir -p "$INBOX" "$DELIVERED"
}
inbox_files() { find "$INBOX" -type f | sort; }

# clock EPOCH: date +%s says EPOCH from now on; a scheduled run is not let
# in before its slot.
clock() {
  printf '#!/bin/sh\n[ "$1" = "+%%s" ] && echo %s || exec %s "$@"\n' "$1" "$(PATH=/usr/bin:/bin command -v date)" \
    >"$BATS_TEST_TMPDIR/bin/date"
  chmod +x "$BATS_TEST_TMPDIR/bin/date"
}

last_run() { tail -n 1 "$STATE/$1/runs.jsonl"; }
state() { jq -c "$2" "$STATE/$1/state.json"; }
ran() { [[ -e "$MEET/ran.$1" ]] && wc -l <"$MEET/ran.$1" | tr -d ' ' || echo 0; }

# Waits up to 10 s for a file.
await() {
  local _
  for _ in $(seq 100); do
    [[ -e "$1" ]] && return 0
    sleep 0.1
  done
  fail "no $1"
}

# hold NAME: starts a run of NAME in the background that waits in its query
# until release; $! is its pid, and its output goes to $MEET/NAME.bg.
hold() {
  touch "$Q/$1.hold"
  "$ROOT/bin/bercail" routine run "$1" >"$MEET/$1.bg" 2>&1 3>&- &
  await "$MEET/started.$1"
  rm "$Q/$1.hold"
}

@test "a runner stopped by a signal stops its query, and the next run takes the lock" {
  declare_routine check
  hold check
  pid=$!
  kill -TERM "$pid"
  wait "$pid" || true
  for _ in $(seq 50); do kill -0 "$(cat "$MEET/pid.check")" 2>/dev/null || break; sleep 0.1; done
  kill -0 "$(cat "$MEET/pid.check")" 2>/dev/null && fail "the query outlived its runner"
  out="$(routine run check)"
  [[ "$out" == "check: skipped (quiet), "* ]] || fail "$out"
}

@test "TERM as soon as the query starts stops it before the runner exits" {
  declare_routine check
  # Signal only the runner this test started, before it has read any output.
  cat >"$Q/query" <<'QUERY'
#!/usr/bin/env bash
echo "$$" >"$MEET/child"
[[ $PPID == "$RUNNER" ]] || exit 9
kill -TERM "$RUNNER"
exec sleep 30
QUERY
  local rc=0
  bash -c 'export RUNNER=$$; exec "$ROOT/bin/bercail" routine run check' >/dev/null 2>&1 3>&- || rc=$?
  [[ -s "$MEET/child" ]] || fail "the query never started"
  ((rc == 143)) || fail "the runner exited $rc, not 143"
  kill -0 "$(cat "$MEET/child")" 2>/dev/null && fail "the query outlived its runner"
  true
}

@test "a query that ignores TERM is killed, and gone before its stopped runner exits" {
  need setsid
  # Its sleep ignores TERM. Its shell leaves the group and reaps nothing for
  # 3 s, so the KILLed sleep stays in the group as a zombie until then: a
  # query slow to die, as on a loaded machine.
  printf '[routine.stubborn]\ncommand = ["bash", "-c", "trap \\"\\" TERM; sleep 30 & echo $! >>%s; echo $$ >>%s; echo $! >%s; exec setsid sleep 3"]\nevery = "1h"\n' \
    "$MEET/child" "$MEET/child" "$MEET/pid.stubborn" >"$CONFIG"
  "$ROOT/bin/bercail" routine run stubborn >/dev/null 2>&1 3>&- &
  pid=$!
  await "$MEET/pid.stubborn"
  kill -TERM "$pid"
  wait "$pid" || true
  kill -0 "$(cat "$MEET/pid.stubborn")" 2>/dev/null && fail "the query outlived its runner"
  true
}

@test "a child the query leaves behind does not keep the routine's lock" {
  # Both runs leave one; each adds its pid, for teardown to stop (bercail-oniw).
  printf '[routine.leaves]\ncommand = ["bash", "-c", "sleep 30 >/dev/null 2>&1 & echo $! >>%s"]\nevery = "1h"\n' "$MEET/child" >"$CONFIG"
  routine run leaves >/dev/null
  read -r child <"$MEET/child"
  kill -0 "$child" || fail "the query left no child"
  flock -n "$STATE/.slots/slot.1" true || fail "the child kept the slot"
  out="$(routine run leaves)"
  [[ "$out" == "leaves: skipped (quiet), "* ]] || fail "second run: $out"
}

@test "without flock, a run refuses with the fix and never runs its query" {
  declare_routine check
  # PATH as it is, less flock.
  local dir nofl="$BATS_TEST_TMPDIR/no-flock" path="" dirs
  IFS=: read -ra dirs <<<"$PATH"
  for dir in "${dirs[@]}"; do
    if [[ -x "$dir/flock" ]]; then
      mkdir -p "$nofl"
      ln -sf "$dir"/* "$nofl"/
      rm -f "$nofl/flock"
      dir="$nofl"
    fi
    path="${path:+$path:}$dir"
  done
  PATH="$path" run routine run check
  [[ "$status" -eq 1 ]] || fail "status $status: $output"
  [[ "$output" == *"no flock"*"never runs unlocked"* ]] || fail "$output"
  [[ "$(ran check)" == 0 ]]
}

@test "list shows each routine's schedule, next due, last outcome and pause, and names a bad entry" {
  declare_routine daily 'at = "07:30"'
  declare_routine often 'every = "1d"'
  printf '[routine.broken]\nevery = "30s"\n' >>"$CONFIG"
  findings often '{"key":"a","title":"A"}'
  routine run often >/dev/null
  routine pause daily >/dev/null
  out="$(routine list)"
  grep -qE '^daily +at 07:30 +next [0-9-]+ 07:30 +never run +paused$' <<<"$out" || fail "daily: $out"
  grep -qE '^often +every 1d +next [0-9-]+ [0-9:]+ +emitted +active$' <<<"$out" || fail "often: $out"
  grep -qx 'broken  invalid: no run or command; every must be <n>m, <n>h or <n>d, at least 1m, not 30s' <<<"$out" || fail "broken: $out"
}

@test "list --json gives each routine's schedule, state, last run and last findings, a bad entry's errors, and the loop" {
  declare_routine daily 'at = "07:30"'
  declare_routine often 'every = "1d"'
  printf '[routine.broken]\nevery = "30s"\n' >>"$CONFIG"
  findings often '{"key":"a","title":"A"}' '{"key":"b","title":"B","detail":"why"}'
  routine run often >/dev/null
  findings often '{"key":"a","title":"A"}' '{"key":"b","title":"B","detail":"why"}'
  routine run often >/dev/null
  emitted="$(head -n 1 "$STATE/often/runs.jsonl" | jq -c .)" quiet="$(last_run often | jq -c .)"
  routine pause daily >/dev/null
  out="$(routine list --json)" || fail "$out"
  jq -e '(.at | test("^[0-9-]+T[0-9:]+Z$")) and .loop == {running: false, last_tick: null}
    and (.routines | map(.name)) == ["daily", "often", "broken"]' <<<"$out" >/dev/null || fail "top: $out"
  jq -e '.routines[0] | .run == null and .command != null and .at == "07:30" and .every == null
    and .schedule == "at 07:30" and .errors == [] and .paused and .failures == 0 and .running == false
    and (.next_due | test("T[0-9:]+Z$")) and .last == null and .found == null' <<<"$out" >/dev/null \
    || fail "daily: $(jq -c '.routines[0]' <<<"$out")"
  jq -e --argjson e "$emitted" --argjson q "$quiet" '.routines[1] | .schedule == "every 1d" and (.paused | not)
    and .last == $q and .found.run == $e.id and .found.end == $e.end and .found.counts == {found: 2, new: 2, changed: 0}
    and .found.findings == [{key: "a", title: "A", detail: null, repo: null, issue: null, status: "new"},
      {key: "b", title: "B", detail: "why", repo: null, issue: null, status: "new"}]' \
    <<<"$out" >/dev/null || fail "often: $(jq -c '.routines[1]' <<<"$out")"
  jq -e '.routines[2] | .name == "broken" and .errors == ["no run or command", "every must be <n>m, <n>h or <n>d, at least 1m, not 30s"]
    and .paused == null and .next_due == null' <<<"$out" >/dev/null || fail "broken: $(jq -c '.routines[2]' <<<"$out")"
}

@test "list --json still gives the last emitted run's findings once its line is gone, with no end it does not know" {
  declare_routine check
  findings check '{"key":"a","title":"A"}' '{"key":"b","title":"B"}'
  routine run check >/dev/null
  findings check '{"key":"a","title":"A changed"}' '{"key":"b","title":"B"}'
  routine run check >/dev/null
  id="$(last_run check | jq -r .id)"
  # 100 quiet runs later, only the last 100 lines are kept; outputs stay.
  for i in $(seq 1 100); do
    printf '{"id":"20991231T000%03dZ-1","outcome":"skipped","reason":"quiet"}\n' "$i"
  done >"$STATE/check/runs.jsonl"
  out="$(routine list --json)" || fail "$out"
  jq -e --arg id "$id" '.routines[0].found | .run == $id and .end == null
    and .counts == {found: 2, new: 0, changed: 1} and (.findings | map(.status)) == ["changed", "same"]' <<<"$out" >/dev/null \
    || fail "$(jq -c '.routines[0].found' <<<"$out")"
}

@test "list --json says a routine is running while its run holds its lock, and names a state it cannot read" {
  declare_routine check
  declare_routine other
  hold check
  pid=$!
  out="$(routine list --json)" || fail "$out"
  touch "$MEET/release"
  wait "$pid"
  jq -e '.routines[0].running and (.routines[1].running | not)' <<<"$out" >/dev/null || fail "$out"
  mkdir -p "$STATE/other" && printf 'not json' >"$STATE/other/state.json"
  out="$(routine list --json)" || fail "$out"
  jq -e '.routines[1] | (.state_error | contains("cannot read")) and .paused == null' <<<"$out" >/dev/null || fail "$out"
  printf '' >"$CONFIG"
  [[ "$(routine list --json | jq -c .routines)" == '[]' ]] || fail "none: $(routine list --json)"
}

@test "ask puts the person's request about a routine in Shep's inbox as one event, their words as data" {
  declare_routine check
  out="$(printf '  run it at 08:00 "instead"\n' | routine ask check)" || fail "$out"
  [[ "$out" == "check: your request is in Shep's inbox" ]] || fail "$out"
  file="$(inbox_files)"
  [[ "$file" == "$INBOX"/routine-ask_check_*.json && "$(stat -c %a "$file")" == 600 ]] || fail "inbox: $file"
  jq -e '.source == "bercail" and .schema == "bercail.routine_ask/v1" and .kind == "routine_ask" and .sink == "shep"
    and .routine == "check" and .text == "run it at 08:00 \"instead\"" and (.at | test("Z$"))
    and (.event_id | test("^routine-ask:check:[0-9]{8}T[0-9]{6}Z-[0-9]+$"))' "$file" >/dev/null || fail "$(cat "$file")"
  [[ "${file##*/}" == "$(jq -r '.event_id | gsub(":"; "_")' "$file").json" ]] || fail "name: $file"
  # Shep's inbox reads it as a line, the words quoted.
  line="$(node --input-type=module -e 'const { eventLine } = await import(process.argv[1]);
    const { readFileSync } = await import("node:fs");
    console.log(eventLine(JSON.parse(readFileSync(process.argv[2], "utf8"))));' \
    "$ROOT/shep/pi/inbox.ts" "$file" 2>&1)" || true
  [[ "$line" == "- A request about routine check from the Routines panel, "*': "run it at 08:00 \"instead\"". '*"[event $(jq -r .event_id "$file")]" ]] \
    || fail "inbox line: $line"
  printf 'pause it' | routine ask check >/dev/null
  [[ "$(inbox_files | wc -l)" -eq 2 ]] || fail "a second ask is a second event: $(inbox_files)"
}

@test "ask takes the request as its argument, for the Routines panel, and reads no stdin then" {
  declare_routine check
  out="$(printf 'not this' | routine ask check '  resume it ')" || fail "$out"
  [[ "$out" == "check: your request is in Shep's inbox" ]] || fail "$out"
  jq -e '.text == "resume it"' "$(inbox_files)" >/dev/null || fail "$(cat "$(inbox_files)")"
  run routine ask check ' '
  [[ "$status" -eq 1 && "$output" == *"say what should change"* ]] || fail "empty: $output"
  run routine ask check one two
  [[ "$status" -eq 2 && "$output" == *"usage: bercail routine"* ]] || fail "two words: $output"
}

@test "ask refuses an empty or long request, a routine that is not declared, and no Shep inbox, and writes nothing" {
  declare_routine check
  run routine ask check <<<"   "
  [[ "$status" -eq 1 && "$output" == *"say what should change"* ]] || fail "empty: $output"
  run routine ask check <<<"$(printf 'a%.0s' $(seq 501))"
  [[ "$status" -eq 1 && "$output" == *"at most 500 characters"* ]] || fail "long: $output"
  run routine ask nope <<<"pause it"
  [[ "$status" -eq 1 && "$output" == *"no routine nope in $CONFIG"* ]] || fail "undeclared: $output"
  # Declared, but a name Shep's inbox would not take.
  printf '[routine._odd]\ncommand = ["x"]\nevery = "1h"\n' >>"$CONFIG"
  run routine ask _odd <<<"rename it"
  [[ "$status" -eq 1 && "$output" == *"a name is letters, digits"* ]] || fail "bad name: $output"
  [[ -z "$(inbox_files)" ]] || fail "wrote: $(inbox_files)"
  rm -rf "$INBOX"
  run routine ask check <<<"pause it"
  [[ "$status" -eq 1 && "$output" == *"no Shep inbox"*"start Shep once"* ]] || fail "no inbox: $output"
}

@test "show lists the last runs, and --run shows what that run found, new or changed" {
  declare_routine check
  findings check '{"key":"a","title":"A"}'
  routine run check >/dev/null
  findings check '{"key":"a","title":"A"}' '{"key":"b","title":"B","detail":"why","repo":"~/Work/x","issue":"x-1"}'
  routine run check >/dev/null
  id="$(last_run check | jq -r .id)"
  out="$(routine show check)"
  [[ "$(grep -c '^  [0-9]\{8\}T' <<<"$out")" == 2 ]] || fail "runs: $out"
  grep -q "^  $id  emitted, 2 found (1 new, 0 changed)" <<<"$out" || fail "last run: $out"
  out="$(routine show check --run "$id")"
  grep -qx "run $id: emitted, 2 found (1 new, 0 changed)" <<<"$out" || fail "header: $out"
  grep -qx '  same     a  A' <<<"$out" || fail "a: $out"
  grep -qx '  new      b  B' <<<"$out" || fail "b: $out"
  grep -qx '           why (~/Work/x, x-1)' <<<"$out" || fail "b's detail: $out"
  run routine show check --run 20000101T000000Z-1
  [[ "$status" -eq 1 && "$output" == *"no run 20000101T000000Z-1"* ]] || fail "$output"
}

@test "quiet runs keep no findings, so an emitted run's still shows after 10 of them" {
  declare_routine check
  findings check '{"key":"a","title":"A"}'
  routine run check >/dev/null
  id="$(last_run check | jq -r .id)"
  for _ in $(seq 11); do routine run check >/dev/null; done
  [[ "$(find "$STATE/check/outputs" -type f)" == "$STATE/check/outputs/$id.jsonl" ]] || fail "$(ls "$STATE/check/outputs")"
  out="$(routine show check --run "$id")"
  grep -qx '  new      a  A' <<<"$out" || fail "$out"
  out="$(routine show check --run "$(last_run check | jq -r .id)")"
  [[ "$out" == "run "*": skipped (quiet), 1 found, nothing new or changed" ]] || fail "a quiet run: $out"
  jq -c --arg id "$id" 'select(.id != $id)' "$STATE/check/runs.jsonl" >"$BATS_TEST_TMPDIR/runs" && mv "$BATS_TEST_TMPDIR/runs" "$STATE/check/runs.jsonl"
  out="$(routine show check --run "$id")"
  [[ "$out" == "run $id: emitted (its line is no longer kept)"$'\n'"  new      a  A" ]] || fail "its line gone: $out"
}

@test "the last 100 runs and the last 10 emitted runs' outputs are kept, in a state folder with a space; outputs it does not list yet go by id" {
  export XDG_STATE_HOME="$BATS_TEST_TMPDIR/state space"
  STATE="$XDG_STATE_HOME/bercail/routines"
  declare_routine check
  mkdir -p "$STATE/check/outputs"
  for i in $(seq 1 100); do
    printf '{"id":"20200101T000%03dZ-1","outcome":"skipped","reason":"quiet"}\n' "$i" >>"$STATE/check/runs.jsonl"
  done
  for i in $(seq -w 1 10); do : >"$STATE/check/outputs/20200101T0000${i}Z-1.jsonl"; done
  findings check '{"key":"a","title":"A"}'
  routine run check >/dev/null
  [[ "$(wc -l <"$STATE/check/runs.jsonl")" -eq 100 ]] || fail "$(wc -l <"$STATE/check/runs.jsonl") runs"
  [[ "$(sed -n 1p "$STATE/check/runs.jsonl" | jq -r .id)" == 20200101T000002Z-1 ]] || fail "$(sed -n 1p "$STATE/check/runs.jsonl")"
  [[ "$(find "$STATE/check/outputs" -type f | wc -l)" -eq 10 ]] || fail "$(ls "$STATE/check/outputs")"
  [[ ! -e "$STATE/check/outputs/20200101T000001Z-1.jsonl" ]]
  [[ "$(state check '.outputs[0], .outputs[-1]')" == $'"20200101T000002Z-1"\n'"\"$(last_run check | jq -r .id)\"" ]] \
    || fail "$(state check .outputs)"
}

@test "list --json and the trim go by the order runs emitted in, not their ids, across a pid wrap" {
  clock 1577836800
  declare_routine check
  mkdir -p "$STATE/check/outputs"
  # Ten earlier emitted runs in one second, oldest first. The first two had
  # pids from before a wrap, so their ids sort after any id since. Their files
  # are dated ahead, as after a clock that went back.
  ids=(20200101T000000Z-9999999999999998 20200101T000000Z-9999999999999999)
  for i in $(seq 11 18); do ids+=("20200101T000000Z-$i"); done
  for i in "${ids[@]}"; do
    printf '{"key":"%s","title":"x"}\n' "$i" >"$STATE/check/outputs/$i.jsonl"
    touch -t 203001010000 "$STATE/check/outputs/$i.jsonl"
  done
  jq -nc '{outputs: $ARGS.positional}' --args "${ids[@]}" >"$STATE/check/state.json"
  findings check '{"key":"a","title":"A"}'
  routine run check >/dev/null
  id="$(last_run check | jq -r .id)"
  out="$(routine list --json)" || fail "$out"
  jq -e --arg id "$id" '.routines[0].found | .run == $id and .findings[0].key == "a"' <<<"$out" >/dev/null \
    || fail "$(jq -c '.routines[0].found' <<<"$out")"
  [[ "$(state check .outputs)" == "$(jq -nc '$ARGS.positional' --args "${ids[@]:1}" "$id")" ]] || fail "$(state check .outputs)"
  [[ "$(ls "$STATE/check/outputs" | sort)" == "$(printf '%s.jsonl\n' "${ids[@]:1}" "$id" | sort)" ]] || fail "$(ls "$STATE/check/outputs")"
}

@test "a routine that is not declared, or not valid, is refused with the fix; pause and resume too" {
  printf '[routine.broken]\ncommand = ["x"]\nrun = "cleanup"\nat = "25:00"\n' >"$CONFIG"
  for cmd in "run nope" "pause nope" "resume nope" "show nope"; do
    # shellcheck disable=SC2086 # two words on purpose
    run routine $cmd
    [[ "$status" -eq 1 && "$output" == *"no routine nope in $CONFIG"* ]] || fail "$cmd: $output"
  done
  run routine run broken
  [[ "$status" -eq 1 ]] || fail "$output"
  [[ "$output" == *"routine broken: run and command are both set; at must be HH:MM, or a day and HH:MM such as Mon 08:00, not 25:00"* ]] \
    || fail "$output"
  printf '[routine.broken]\nrun = "cleanup"\nat = "Monday 08:00"\n' >"$CONFIG"
  run routine run broken
  [[ "$status" -eq 1 && "$output" == *"routine broken: at must be HH:MM, or a day and HH:MM such as Mon 08:00, not Monday 08:00"* ]] \
    || fail "a day is its first three letters: $output"
  long="$(printf 'a%.0s' $(seq 65))"
  declare_routine "$long"
  run routine run "$long"
  [[ "$status" -eq 1 && "$output" == *"a name is letters, digits, - and _, at most 64 of them"* ]] || fail "$output"
  declare_routine "${long:1}"
  routine run "${long:1}" >/dev/null || fail "64 is fine"
}

@test "the statechart was last checked on the spec, configs and view as they are" {
  cd "$ROOT/tests/statechart/routine-run"
  sha256sum --quiet -c sha256sums || fail "stale: run tests/statechart/routine-run/check.sh"
}
