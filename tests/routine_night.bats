#!/usr/bin/env bats
# The night routine (src/routineNight.ts): when it wakes Shep and with which
# ready issues, from a stand-in bd, run as bercail routine run runs it.
# Stand-ins for hc, bd, the clock and the memory free; real git, the real
# runner, the real review queue and the real question ledger. Each @test is
# its own HOME.

DAY=1795478400 # 2026-11-24 00:00 UTC

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }

setup() {
  load test_helper
  isolate
  need git jq flock sha256sum node
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" TZ=UTC
  export HC_DATA="$BATS_TEST_TMPDIR/hc" HC_BIN="$BATS_TEST_TMPDIR/bin/hc"
  # No Herdr window: the queue calls no worktree stale.
  export HERDR_APP_BIN="$BATS_TEST_TMPDIR/no-herdr-app"
  # The queue's wait is for a person; a loaded test machine must not make it UNKNOWN.
  export BERCAIL_SHEP_QUEUE_WAIT=120
  export FREE_KIB="$BATS_TEST_TMPDIR/free-kib" NODE_OPTIONS="--import=\"$ROOT/tests/free_memory.mjs\""
  STATE="$XDG_STATE_HOME/bercail/shep" RECORDS="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  CONFIG="$XDG_CONFIG_HOME/bercail/config.toml" ERR="$BATS_TEST_TMPDIR/err"
  mkdir -p "$HC_DATA" "$STATE/inbox" "$XDG_CONFIG_HOME/bercail"
  echo '[]' >"$HC_DATA/terminals.json"
  printf '[routine.night]\nrun = "night"\nevery = "1h"\nrepo = "~/Work/app"\n' >"$CONFIG"
  memory 6291456

  # hc: terminals in $HC_DATA/terminals.json, each {address, state, cwd, status,
  # labels}. ls, like the real one, prints no labels and filters by them; get
  # prints the whole terminal.
  cat >"$HC_BIN" <<'SH'
#!/usr/bin/env bash
case "$1" in
  ls)
    [[ ! -f $HC_DATA/once || ! -f $HC_DATA/read ]] || exit 23
    : >"$HC_DATA/read"
    want=()
    while [[ $# -gt 0 ]]; do [[ "$1" != --label ]] || want+=("$2"); shift; done
    jq --args '{terminals: [.[] | select(. as $t | $ARGS.positional
        | all(split("=") as [$k, $v] | $t.labels[$k] == $v)) | {address, state, cwd}]}' \
      "${want[@]}" <"$HC_DATA/terminals.json" ;;
  get) jq -e --arg a "$2" '.[] | select(.address == $a)' "$HC_DATA/terminals.json" ;;
  *) exit 2 ;;
esac
SH
  # bd answers from .beads/fake/issues.json of the repo it runs in, and logs
  # its arguments in argv there: ready lists it whole, show prints one issue
  # (for the question CLI). A status file there: the status it ends with.
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/usr/bin/env bash
dir="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.beads/fake"
printf '%s\n' "$*" >>"$dir/argv"
[[ ! -f "$dir/status" ]] || exit "$(cat "$dir/status")"
case "$1" in
  ready) cat "$dir/issues.json" ;;
  show) jq -e --arg id "$2" '[.[] | select(.id == $id)] | select(length == 1)' "$dir/issues.json" ;;
  *) exit 2 ;;
esac
SH
  chmod +x "$HC_BIN" "$BATS_TEST_TMPDIR/bin/bd"

  git_init "$HOME/Work/app"
  mkdir -p "$HOME/Work/app/.beads/fake"
  printf '.beads/\n' >>"$HOME/Work/app/.git/info/exclude"
  echo '[]' >"$HOME/Work/app/.beads/fake/issues.json"
  APP="$(cd "$HOME/Work/app" && pwd -P)"
  clock $((DAY + 23 * 3600))
}

# clock EPOCH: date +%s says EPOCH from now on.
clock() {
  printf '#!/bin/sh\n[ "$1" = "+%%s" ] && echo %s || exec %s "$@"\n' "$1" "$(PATH=/usr/bin:/bin command -v date)" \
    >"$BATS_TEST_TMPDIR/bin/date"
  chmod +x "$BATS_TEST_TMPDIR/bin/date"
}

# memory KIB: the memory free, of 32 GiB. 6 GiB, setup's, is room for 2 desks.
memory() { printf '%s\n' "$1" >"$FREE_KIB"; }

# issue ID PRIORITY CREATED [FIELDS-JSON]: a ready issue of app, as bd ready
# --json --brief prints one. FIELDS replaces or adds fields.
issue() {
  local file="$APP/.beads/fake/issues.json"
  jq --arg id "$1" --argjson p "$2" --arg c "$3" --argjson more "${4:-null}" \
    '. + [{id: $id, title: "Issue \($id)", status: "open", priority: $p, issue_type: "task", created_at: $c,
           updated_at: $c, dependency_count: 0, dependent_count: 0, comment_count: 0} + ($more // {})]' \
    "$file" >"$file.tmp"
  mv "$file.tmp" "$file"
}

# desk ADDR CWD STATE [ISSUE]: a live desk, as hc get prints one.
desk() {
  jq --arg a "$1" --arg cwd "$2" --arg s "$3" --arg i "${4:-}" \
    '. + [{address: $a, name: null, state: "live", cwd: $cwd, status: {app: "pi", state: $s},
           labels: ({"bercail.role": "agent"} + (if $i == "" then {} else {"bercail.issue": $i} end))}]' \
    "$HC_DATA/terminals.json" >"$HC_DATA/terminals.tmp"
  mv "$HC_DATA/terminals.tmp" "$HC_DATA/terminals.json"
}

# card ISSUE TOPIC: a planning card on ISSUE of app, asked through the real
# question CLI as Shep asks one; prints its token.
card() {
  jq -nc --arg i "$1" --arg t "$2" --arg repo "$APP" '{requestId: "ask-\($i)-\($t)", kind: "planning", prompt: "Start a desk on \($i)?",
      options: ["Start", "Not now", "Skip this issue"], origin: {event: "routine:issues:20261124T100000Z", session: "shep-1", entry: null},
      repo: $repo, issue: $i, topic: $t, desk: null, base: null, action: null}' \
    | "$ROOT/bin/bercail" shep question create | jq -r '"\(.id)@\(.revision)"'
}

# answered TOKEN CHOICE AT: the person picked CHOICE on the panel, at AT.
answered() {
  jq -nc --arg t "$1" --arg c "$2" '{requestId: "pick-\($t)", token: $t, choice: $c, source: "panel picker"}' \
    | "$ROOT/bin/bercail" shep question answer >/dev/null || fail "answer $1" || return
  jq --arg id "${1%@*}" --arg at "$3" '(.questions[] | select(.id == $id) | .answer.at) = $at' "$STATE/questions.json" \
    >"$STATE/questions.tmp" && mv "$STATE/questions.tmp" "$STATE/questions.json"
}

routine() { "$ROOT/bin/bercail" routine "$@"; }
# What the query prints, run as the runner runs it: from HOME, nothing on stdin.
compiled() { (cd "$HOME" && BERCAIL_ROOT="$ROOT" node "$ROOT/src/main.ts" routine "$@" </dev/null); }
query() { compiled query night night; }
# finds NIGHT TITLE DETAIL [BY]: the query's one finding, its room held by BY.
finds() {
  local out
  out="$(query)" || fail "the query failed: $out" || return
  assert_eq "$(jq -nc --arg k "night:$1" --arg t "$2 (${4:-memory})" --arg d "$3" --arg repo "$APP" \
    '{key: $k, title: $t, detail: $d, repo: $repo}')" "$out" "the finding"
}
# quiet: the query prints nothing and ends well.
quiet() {
  local out
  out="$(query 2>&1)" || fail "the query failed: $out" || return
  assert_eq "" "$out" "what it prints"
}
# loaded WHY: status 75, WHY alone on stderr, nothing on stdout.
loaded() {
  local out rc=0
  out="$(query 2>"$ERR")" || rc=$?
  assert_eq 75 "$rc" "the query's status ($(cat "$ERR"))" || return
  assert_eq "" "$out" "its stdout" || return
  assert_eq "$1" "$(cat "$ERR")" "its stderr"
}

@test "the night routine names every ready issue, highest priority then oldest, under the night that started that evening" {
  issue app-1 2 2026-11-01T08:00:00Z
  issue app-2 1 2026-11-03T08:00:00Z '{"labels": ["guard"]}'
  issue app-3 1 2026-11-02T08:00:00Z
  issue app-4 null 2026-10-01T08:00:00Z
  local detail="app-3 (P1): Issue app-3; app-2 (P1): Issue app-2; app-1 (P2): Issue app-1; app-4 (no priority): Issue app-4"
  finds 2026-11-24 "4 ready issues at 23:00, room for 2 desks" "$detail"
  assert_eq "ready --json --limit 0 --brief" "$(cat "$APP/.beads/fake/argv")" "what it asked bd: every ready issue, any label"
  clock $((DAY + 86400 + 2 * 3600 + 1800))
  finds 2026-11-24 "4 ready issues at 02:00, room for 2 desks" "$detail"
}

@test "the night routine reads nothing and finds nothing from 08:00 to 22:00" {
  issue app-1 2 2026-11-01T08:00:00Z
  local at
  for at in $((8 * 3600)) $((12 * 3600)) $((22 * 3600 - 1)); do
    clock $((DAY + at))
    quiet
  done
  [[ ! -e "$APP/.beads/fake/argv" ]] || fail "it read bd by day: $(cat "$APP/.beads/fake/argv")"
  clock $((DAY + 22 * 3600))
  finds 2026-11-24 "1 ready issue at 22:00, room for 2 desks" "app-1 (P2): Issue app-1"
  clock $((DAY + 86400 + 8 * 3600 - 1))
  finds 2026-11-24 "1 ready issue at 07:00, room for 2 desks" "app-1 (P2): Issue app-1"
}

@test "the night routine leaves out an epic, a plan, one a dispatch or desk or handoff holds, and one the person holds on a card" {
  local skip later old
  issue app-1 1 2026-11-01T08:00:00Z '{"issue_type": "epic"}'
  issue app-2 1 2026-11-01T08:00:00Z '{"title": "Plan: the importer"}'
  issue app-3 1 2026-11-01T08:00:00Z '{"status": "in_progress"}'
  issue app-4 1 2026-11-01T08:00:00Z '{"metadata": {"bercail_task": {"v": 2, "owner": null}}}'
  issue app-5 1 2026-11-01T08:00:00Z
  desk t5 "$APP" idle app-5
  issue app-6 1 2026-11-01T08:00:00Z
  jq -nc --arg p "$APP" '{v: 1, path: $p, branch: "six", issue: "app-6"}' >"$RECORDS"
  issue app-7 1 2026-11-01T08:00:00Z
  card app-7 decision:app-7 >/dev/null
  issue app-8 1 2026-11-01T08:00:00Z
  skip="$(card app-8 routine:issues)"
  answered "$skip" "Skip this issue" 2026-11-01T10:00:00.000Z
  issue app-9 1 2026-11-01T08:00:00Z
  later="$(card app-9 routine:issues)"
  answered "$later" "Not now" 2026-11-24T10:00:00.000Z
  # Past its 7 days, and a Start: neither holds it back.
  issue app-10 2 2026-11-01T08:00:00Z
  old="$(card app-10 routine:issues)"
  answered "$old" "Not now" 2026-11-10T10:00:00.000Z
  issue app-11 2 2026-11-02T08:00:00Z '{"title": "Planner keeps its order"}'
  answered "$(card app-11 routine:issues)" Start 2026-11-24T10:00:00.000Z
  finds 2026-11-24 "2 ready issues at 23:00, room for 2 desks" \
    "app-10 (P2): Issue app-10; app-11 (P2): Planner keeps its order"
}

@test "the night routine finds nothing when nothing is ready" {
  issue app-1 1 2026-11-01T08:00:00Z '{"issue_type": "epic"}'
  quiet
}

@test "the night routine offers work however many desks work and heavy jobs wait, with the room the free memory leaves, and none under 4 GiB" {
  issue app-1 2 2026-11-01T08:00:00Z
  local i
  for i in 1 2 3 4 5 6; do desk "t$i" "$APP" working; done
  mkdir -p "$XDG_STATE_HOME/bercail/test-slots"
  echo 'tests/run.sh, waiting' >"$XDG_STATE_HOME/bercail/test-slots/wait.000000000001.$$"
  finds 2026-11-24 "1 ready issue at 23:00, room for 2 desks" "app-1 (P2): Issue app-1"
  memory 4194304
  finds 2026-11-24 "1 ready issue at 23:00, room for 1 desk" "app-1 (P2): Issue app-1"
  memory 19922944
  finds 2026-11-24 "1 ready issue at 23:00, room for 11 desks" "app-1 (P2): Issue app-1"
  rm "$APP/.beads/fake/argv"
  memory 3145728
  loaded "0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB"
  [[ ! -e "$APP/.beads/fake/argv" ]] || fail "it read bd under load: $(cat "$APP/.beads/fake/argv")"
}

@test "the night routine offers the room the plans leave beside the desks with a job, and none once a test run has waited 10 minutes" {
  issue app-1 2 2026-11-01T08:00:00Z
  local usage="$XDG_STATE_HOME/omarchy/agents/usage" slots="$XDG_STATE_HOME/bercail/test-slots" i
  mkdir -p "$usage" "$slots"
  memory 19922944
  jq -nc '{limits: [{label: "Session (5-hour)", percent: 0.7}], limitsStale: false, limitsFetchedAt: (now * 1000)}' >"$usage/claude.json"
  finds 2026-11-24 "1 ready issue at 23:00, room for 3 desks" "app-1 (P2): Issue app-1" tokens
  for i in 1 2 3 4; do desk "t$i" "$APP" working "app-1$i"; done
  desk t5 "$APP" idle
  finds 2026-11-24 "1 ready issue at 23:00, room for 2 desks" "app-1 (P2): Issue app-1" tokens
  exec 9>"$slots/wait.000000000001.$$"
  flock 9
  touch -d '-11 minutes' "$slots/wait.000000000001.$$"
  loaded "0 new desks: test queue 11 min"
}

@test "the night routine fails, and is never under load, when the memory free cannot be read" {
  issue app-1 2 2026-11-01T08:00:00Z
  local out rc=0
  rm "$FREE_KIB"
  out="$(query 2>&1)" || rc=$?
  assert_eq 1 "$rc" "the status ($out)"
  [[ "$out" == *"error: could not read the room for another desk" ]] || fail "why: $out"
}

@test "an advisory review budget lets night send ready work to Shep while the queue still reports the overage" {
  local out
  issue app-1 2 2026-11-01T08:00:00Z
  issue app-2 1 2026-11-01T08:00:00Z
  card app-2 decision:app-2 >/dev/null
  issue app-9 2 2026-10-01T08:00:00Z '{"status": "in_progress"}'
  git -C "$APP" worktree add -q -b export "$APP.export"
  seq 1 5561 >"$APP.export/export.txt"
  git -C "$APP.export" add export.txt
  jq -nc --arg p "$APP.export" '{v: 1, path: $p, branch: "export", issue: "app-9", desk: "t9"}' >"$RECORDS"
  desk t9 "$APP.export" "done" app-9
  loaded "5561 lines wait on review in $APP, over its budget of 1000"

  printf 'review_budget_mode = "advisory"\n' >>"$CONFIG"
  memory 3145728
  loaded "0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB"
  memory 6291456

  out="$(routine run night --dry-run)"
  [[ "$out" == *"1 ready issue at 23:00, room for 2 desks (memory)"*"app-1 (P2): Issue app-1; the review queue is over its budget"* ]] || fail "dry run: $out"
  out="$(routine run night)"
  [[ "$out" == "night: emitted, 1 found (1 new, 0 changed)"* ]] || fail "night run: $out"
  assert_eq 1 "$(find "$STATE/inbox" -name 'routine*' | wc -l)" "events sent to Shep"
  out="$("$ROOT/bin/bercail" shep queue --repo "$APP" --json)"
  jq -e '.repo | .over and .lines == 5561 and .budget == 1000' <<<"$out" >/dev/null || fail "queue: $out"

  # Working on the staged change takes it off the queue and clears the warning.
  desk t10 "$APP.export" working app-9
  night_run "skipped (quiet), 1 found"
}

@test "the night routine names 10 issues and counts the rest" {
  local i detail=()
  for i in $(seq 10 21); do issue "app-$i" 2 "2026-11-$i""T08:00:00Z"; done
  for i in $(seq 10 19); do detail+=("app-$i (P2): Issue app-$i"); done
  finds 2026-11-24 "12 ready issues at 23:00, room for 2 desks" "$(printf '%s; ' "${detail[@]}")and 2 more"
}

@test "the night routine fails, and is never under load, when bd does not list the issues or lists something else" {
  local out rc
  issue app-1 2 2026-11-01T08:00:00Z
  echo 75 >"$APP/.beads/fake/status"
  rc=0 && out="$(query 2>&1)" || rc=$?
  assert_eq 1 "$rc" "the status ($out)"
  assert_eq "error: bd could not list the ready issues of $APP (bd ready --json)" "$out" "why"
  rm "$APP/.beads/fake/status"
  echo '{"id": "app-1"}' >"$APP/.beads/fake/issues.json"
  rc=0 && out="$(query 2>&1)" || rc=$?
  assert_eq 1 "$rc" "the status ($out)"
  assert_eq "error: bd listed the ready issues of $APP as something other than a JSON array of issues" "$out" "why"
  : >"$APP/.beads/fake/issues.json"
  fails "bd listed the ready issues of $APP as something other than a JSON array of issues" query
}

fails() {
  bats_require_minimum_version 1.5.0
  run --separate-stderr "${@:2}"
  assert_eq 1 "$status" "the query's status ($output $stderr)" || return
  assert_eq "" "$output" "its stdout" || return
  assert_eq "error: $1" "$stderr" "its stderr"
}

@test "night refuses a malformed handoff instead of offering its issue" {
  issue app-1 2 2026-11-01T08:00:00Z
  echo '{"issue":"app-1","path":42}' >"$RECORDS"
  fails "could not read $RECORDS" query
}

@test "night refuses an unreadable card or a lost ledger with a backup" {
  local ledger="the question ledger could not be read (bercail shep questions --json --all)"
  issue app-1 2 2026-11-01T08:00:00Z
  answered "$(card app-1 routine:issues)" "Not now" 2026-11-24
  fails "$ledger" query
  mv -f "$STATE/questions.json" "$STATE/questions.json.1"
  fails "$ledger" query
  ln -s missing "$STATE/questions.json"
  fails "$ledger" query
}

@test "night needs a fresh desk list for the review queue even with an advisory budget" {
  issue app-1 2 2026-11-01T08:00:00Z
  printf 'review_budget_mode = "advisory"\n' >>"$CONFIG"
  touch "$HC_DATA/once"
  fails "the review queue of $APP could not be read (bercail shep queue --repo $APP --json)" query
  fails "hc did not list the desks" query
}

@test "night checks the card's git directory before load" {
  memory 0
  printf '#!/bin/sh\ncase "$*" in *--git-common-dir) echo "$HOME/gone";; *) exec "%s" "$@";; esac\n' \
    "$(command -v git)" >"$BATS_TEST_TMPDIR/bin/git"
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  fails "git could not name the git dir of $APP" query
}

@test "night never takes a broken link to the usage folder for free room" {
  issue app-1 2 2026-11-01T08:00:00Z
  mkdir -p "$XDG_STATE_HOME/omarchy"
  ln -s gone "$XDG_STATE_HOME/omarchy/agents"
  fails "could not read the room for another desk" query
}

@test "room refuses malformed memory and usage instead of printing a count" {
  local usage="$XDG_STATE_HOME/omarchy/agents/usage" why="could not read the room for another desk"
  printf '[routine.offer]\nrun = "issues"\nevery = "4h"\nrepo = "~/Work/app"\n' >>"$CONFIG"
  memory bad
  fails "$why" compiled query issues offer
  memory 6291456
  mkdir -p "$usage"
  echo '{"limits":"broken"}' >"$usage/claude.json"
  fails "$why" compiled query issues offer
  fails "$why" query
}

night_run() {
  local out
  out="$(routine run night)" || fail "night run: $out" || return
  [[ "$out" == "night: $1"* ]] || fail "expected $1, got $out"
}

@test "with a desk working, positive room changes and midnight stay quiet, but room returning wakes Shep" {
  local out
  printf 'hours = "all"\n' >>"$CONFIG"
  issue app-1 2 2026-11-01T08:00:00Z
  desk t2 "$APP" working app-2
  night_run "emitted, 1 found (1 new, 0 changed)"
  memory 4194304
  night_run "skipped (quiet), 1 found"
  clock $((DAY + 86400))
  night_run "skipped (quiet), 1 found"
  out="$(routine run night --dry-run)" || fail "dry run: $out"
  [[ "$out" == *"1 ready issue at 00:00, room for 1 desk (memory)"*"app-1 (P2): Issue app-1"* ]] || fail "dry run: $out"
  memory 3145728
  night_run "skipped (load): 0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB; run "
  memory 4194304
  night_run "emitted, 1 found (0 new, 1 changed)"
  assert_eq 2 "$(find "$STATE/inbox" -name 'routine*' | wc -l)" "the events in Shep's inbox"
}

@test "night wakes Shep every run until a desk works in this repo, even with another repo working" {
  git_init "$HOME/Work/other"
  issue app-1 2 2026-11-01T08:00:00Z
  desk t1 "$HOME/Work/other" working other-1
  desk t2 "$APP" working app-2
  night_run "emitted, 1 found (1 new, 0 changed)"
  desk t4 "$APP" working
  jq '.[1].status.state = "idle" | .[2].labels["bercail.shep"] = "bg"' "$HC_DATA/terminals.json" >"$HC_DATA/terminals.tmp"
  mv "$HC_DATA/terminals.tmp" "$HC_DATA/terminals.json"
  night_run "emitted, 1 found (0 new, 1 changed)"
  night_run "emitted, 1 found (0 new, 1 changed)"
  desk t3 "$APP" working app-3
  night_run "skipped (quiet), 1 found"
}

@test "night replaces a saved full-row hash once, then remembers departures without waking Shep" {
  local dir="$XDG_STATE_HOME/bercail/routines/night" hash
  desk t1 "$APP" working app-1
  issue app-2 1 2026-11-01T08:00:00Z
  issue app-3 2 2026-11-01T08:00:00Z
  hash="$(query | jq -cS '. + {issue:null}' | sha256sum)"
  mkdir -p "$dir"
  jq -nc --arg h "${hash%% *}" '{sent:{"night:2026-11-24":$h}}' >"$dir/state.json"
  night_run "emitted, 1 found (0 new, 1 changed)"
  night_run "skipped (quiet), 1 found"
  desk t2 "$APP" working app-2
  night_run "skipped (quiet), 1 found"
  jq '.[0:1]' "$HC_DATA/terminals.json" >"$HC_DATA/terminals.tmp"
  mv "$HC_DATA/terminals.tmp" "$HC_DATA/terminals.json"
  night_run "emitted, 1 found (0 new, 1 changed)"
}

@test "night stays quiet when an issue joins below the ten shown and wakes when it reaches tenth" {
  local i out
  desk t1 "$APP" working app-1
  for i in $(seq 10 19); do issue "app-$i" 2 "2026-11-${i}T08:00:00Z"; done
  night_run "emitted, 1 found (1 new, 0 changed)"
  issue app-20 2 2026-11-20T08:00:00Z
  night_run "skipped (quiet), 1 found"
  out="$(routine run night --dry-run)" || fail "dry run: $out"
  [[ "$out" == *"11 ready issues"*"app-19 (P2): Issue app-19; and 1 more"* ]] || fail "dry run: $out"
  desk t2 "$APP" working app-10
  night_run "emitted, 1 found (0 new, 1 changed)"
}

@test "the night routine keeps the hours its entry gives: all of them, keyed by each day, or a window within the day" {
  issue app-1 2 2026-11-01T08:00:00Z
  printf 'hours = "all"\n' >>"$CONFIG"
  clock $((DAY + 12 * 3600))
  finds 2026-11-24 "1 ready issue at 12:00, room for 2 desks" "app-1 (P2): Issue app-1"
  clock $((DAY + 86400 + 1800))
  finds 2026-11-25 "1 ready issue at 00:00, room for 2 desks" "app-1 (P2): Issue app-1"
  sed -i 's/^hours = .*/hours = "09-17"/' "$CONFIG"
  local at
  for at in $((9 * 3600 - 1)) $((17 * 3600)) $((23 * 3600)); do
    clock $((DAY + at))
    quiet
  done
  clock $((DAY + 9 * 3600))
  finds 2026-11-24 "1 ready issue at 09:00, room for 2 desks" "app-1 (P2): Issue app-1"
  clock $((DAY + 17 * 3600 - 1))
  finds 2026-11-24 "1 ready issue at 16:00, room for 2 desks" "app-1 (P2): Issue app-1"
}

@test "all day every 30 minutes, a daytime dry run names the ready issues, and under load names none" {
  local out
  printf '[routine.night]\nrun = "night"\nevery = "30m"\nhours = "all"\nrepo = "~/Work/app"\n' >"$CONFIG"
  issue app-1 2 2026-11-01T08:00:00Z
  clock $((DAY + 14 * 3600 + 1800))
  out="$(routine run night --dry-run)" || fail "the 14:30 dry run: $out"
  [[ "$out" == *"1 ready issue at 14:00, room for 2 desks"* ]] || fail "the 14:30 dry run: $out"
  memory 3145728
  out="$(routine run night --dry-run)" || fail "the dry run under load: $out"
  [[ "$out" == *"skipped (load): 0 new desks: memory 3.0 GiB free"* && "$out" != *"ready issue"* ]] || fail "under load: $out"
}
