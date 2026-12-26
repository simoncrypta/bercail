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
  STATE="$XDG_STATE_HOME/bercail/shep"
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
