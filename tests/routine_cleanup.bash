# shellcheck shell=bash
# Real Git worktrees, bare origin and question ledger. Only hc, bd, the
# Herdr app and the query clock stand in for the cleanup routine's sources.

cleanup_setup() {
  day=1795392000
  export HC_DATA="$BATS_TEST_TMPDIR/hc" HERDR="$BATS_TEST_TMPDIR/herdr.json"
  export HC_BIN="$BATS_TEST_TMPDIR/bin/hc" HERDR_APP_BIN="$BATS_TEST_TMPDIR/bin/herdr-app"
  export BERCAIL_HERDR_LAYOUT="$BATS_TEST_TMPDIR/layout"
  unset HC_TERMINAL_ID HC_FAIL
  mkdir -p "$HC_DATA" "$XDG_CONFIG_HOME/bercail" "$XDG_STATE_HOME/bercail/shep/inbox"
  echo '[]' >"$HC_DATA/terminals.json"
  RECORDS="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  printf '[routine.cleanup]\nrun = "cleanup"\nat = "07:30"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"

  # hc: terminals in $HC_DATA/terminals.json, each {address, name, state, cwd,
  # status, labels}. ls, like the real one, prints no labels and filters by
  # them; get prints the whole terminal. $HC_FAIL: the call that fails.
  cat >"$HC_BIN" <<'SH'
#!/usr/bin/env bash
[[ "$*" != "${HC_FAIL:-}" ]] || exit 1
case "$1" in
  ls)
    want=()
    while [[ $# -gt 0 ]]; do [[ "$1" != --label ]] || want+=("$2"); shift; done
    jq --args '{terminals: [.[] | select(. as $t | $ARGS.positional
        | all(split("=") as [$k, $v] | $t.labels[$k] == $v)) | {address, name, state, cwd}]}' \
      "${want[@]}" <"$HC_DATA/terminals.json" ;;
  get) jq -e --arg a "$2" '.[] | select(.address == $a)' "$HC_DATA/terminals.json" ;;
  *) exit 2 ;;
esac
SH
  # bd answers show from the main checkout of the repo it runs in: .beads/fake/<id>.json,
  # after running .beads/fake/<id>.hook when there is one. A hook that fails is bd's status.
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/usr/bin/env bash
main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
[[ "$1" != show || ! -f "$main/.beads/fake/$2.hook" ]] || bash "$main/.beads/fake/$2.hook" || exit
[[ "$1" == show ]] && cat "$main/.beads/fake/$2.json" 2>/dev/null
SH
  # The Herdr app: a window runs while $HERDR exists, and ls prints it.
  cat >"$HERDR_APP_BIN" <<'SH'
#!/usr/bin/env bash
[[ -f "$HERDR" ]] || exit 1
case "$1" in
  status) echo '{"space":"sp-main"}' ;;
  ls) cat "$HERDR" ;;
  *) exit 2 ;;
esac
SH
  chmod +x "$HC_BIN" "$BATS_TEST_TMPDIR/bin/bd" "$HERDR_APP_BIN"

  # widgets: a main checkout on master, pushed to a bare origin, with beads.
  WORK="$HOME/Work"
  git init -q --bare -b master "$BATS_TEST_TMPDIR/origin.git"
  git_init "$WORK/widgets"
  git -C "$WORK/widgets" branch -M master
  git -C "$WORK/widgets" remote add origin "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK/widgets" push -q -u origin master
  WORK="$(cd "$WORK" && pwd -P)" MAIN="$WORK/widgets"
  mkdir -p "$MAIN/.beads/fake"
  printf '.beads/\n' >>"$MAIN/.git/info/exclude"
}

# job ID STATUS: bd's issue ID in widgets, titled "Job ID".
job() {
  jq -n --arg id "$1" --arg s "$2" '[{id: $id, title: "Job \($id)", status: $s}]' >"$MAIN/.beads/fake/$1.json"
}

# worktree NAME ISSUE: widgets.NAME on branch NAME, one commit pushed, and the
# handoff record that made it, with space sp-NAME.
worktree() {
  local wt="$WORK/widgets.$1"
  git -C "$MAIN" worktree add -q -b "$1" "$wt"
  printf '%s\n' "$1" >"$wt/$1.txt"
  git -C "$wt" add "$1.txt"
  git -C "$wt" commit -qm "$1"
  git -C "$wt" push -q origin "$1"
  jq -nc --arg p "$wt" --arg b "$1" --arg i "$2" --arg r "$MAIN" \
    '{v: 1, ok: true, path: $p, branch: $b, issue: $i, desk: "d-\($b)", space: "sp-\($b)", repo: $r}' >>"$RECORDS"
}

# desk ADDRESS CWD ISSUE STATE [bg] [SPACE]: a live desk, or a background Shep,
# with a pid of its own, as hc gives one.
desk() {
  jq --arg a "$1" --arg c "$2" --arg i "$3" --arg s "$4" --arg bg "${5:-}" --arg sp "${6:-}" '. + [{address: $a, name: "n-\($a)", pid: (length + 101),
      state: "live", cwd: $c, status: {state: $s}, labels: ({"bercail.role": "agent", "bercail.issue": $i, "bercail.issue_title": "Job \($i)"}
        + (if $bg == "bg" then {"bercail.shep": "bg"} else {} end) + (if $sp == "" then {} else {"bercail.space": $sp} end))}]' \
    "$HC_DATA/terminals.json" >"$HC_DATA/t.tmp" && mv "$HC_DATA/t.tmp" "$HC_DATA/terminals.json"
}

desk_state() {
  jq --arg desk "$1" --arg state "$2" '(.[] | select(.address == $desk) | .status.state) = $state' \
    "$HC_DATA/terminals.json" >"$HC_DATA/t.tmp"
  mv "$HC_DATA/t.tmp" "$HC_DATA/terminals.json"
}

# turn ADDRESS ISSUE AT TEXT [ROLE]: desk ADDRESS's record on ISSUE, and its Pi
# session, whose last entry is ROLE's TEXT (by default the assistant's, a turn
# that ended) at epoch AT, after an older turn that promised a step. ROLE
# task-work: the assistant's, then the work a follow-up sent.
turn() {
  local dir="$XDG_STATE_HOME/bercail/desk-sessions" file="$BATS_TEST_TMPDIR/sessions/$1.jsonl"
  mkdir -p "$dir" "${file%/*}"
  jq -nc --arg a "$1" --arg i "$2" --arg f "$file" --arg cwd "$MAIN" \
    '{address: $a, session: "s-\($a)", issue: $i, cwd: $cwd, harness: "pi", session_file: $f}' >"$dir/$1.json"
  jq -nc --arg a "$1" --argjson at "$3" --arg text "$4" --arg role "${5:-assistant}" '
    def msg($id; $t; $role; $s): {type: "message", id: $id, timestamp: ($t | todate | sub("Z$"; ".250Z")),
      message: ({role: $role, content: [{type: "thinking", thinking: "in 1 minute"}, {type: "text", text: $s}]}
        + if $role == "assistant" then {stopReason: "stop"} else {} end)};
    {type: "session", id: "s-\($a)"},
    msg("m1"; $at - 7200; "user"; "Work it."),
    msg("m2"; $at - 3600; "assistant"; "I will give you step 2 in 1 minute."),
    msg("m3"; $at - 60; "user"; "Go on."),
    if $role == "task-work" then msg("m4"; $at; "assistant"; $text),
      {type: "custom_message", id: "m5", customType: "bercail-task-work", display: true, content: "Go on.", timestamp: ($at + 1 | todate)}
    else msg("m4"; $at; $role; $text) end,
    {type: "custom", customType: "bercail-desk-model", timestamp: ($at | todate)}' >"$file"
}

# What the query prints, run as the runner runs it: from HOME, nothing on stdin.
query() { (cd "$HOME" && bash "$ROOT/lib/routine/cleanup.sh" cleanup </dev/null); }

# clock EPOCH: date +%s says EPOCH from now on.
clock() {
  printf '#!/bin/sh\n[ "$1" = "+%%s" ] && echo %s || exec %s "$@"\n' "$1" "$(PATH=/usr/bin:/bin command -v date)" \
    >"$BATS_TEST_TMPDIR/bin/date"
  chmod +x "$BATS_TEST_TMPDIR/bin/date"
}

# card TOPIC [ISSUE] [reversible]: a planning card on widgets; prints its token.
card() {
  jq -nc --arg repo "$MAIN" --arg t "$1" --arg i "${2:-}" --arg r "${3:-}" '{requestId: "r-\($t)", kind: "planning",
      prompt: "Which first for \($t)?", options: ["auth", "search"], origin: {event: "chat", session: "shep-1", entry: null},
      repo: $repo, issue: (if $i == "" then null else $i end), topic: $t, desk: null, base: null, action: null}
    + (if $r == "" then {} else {reversible: true, recommendation: {choice: "auth", why: "first"}} end)' \
    | "$ROOT/bin/bercail" shep question create | jq -r '"\(.id)@\(.revision)"'
}

# ledger [JQ ARGS...] FILTER: rewrite the question ledger with JQ.
ledger() {
  local file="$XDG_STATE_HOME/bercail/shep/questions.json"
  jq "$@" "$file" >"$file.tmp" && mv "$file.tmp" "$file"
}

clean_state() {
  job w-1 open
  job w-2 in_progress
  worktree alpha w-1
  worktree bravo w-2
  desk d-alpha "$WORK/widgets.alpha" w-1 working
  desk d-bravo "$WORK/widgets.bravo" w-2 blocked
  card plan >/dev/null
  ledger '.selected = "plan"'
  jq -n '{spaces: [{id: "sp-alpha", name: "Alpha", folder: "'"$WORK/widgets.alpha"'", machine: null}]}' >"$HERDR"
}

closed_jobs() {
  local name
  for name in alpha bravo charlie delta echo foxtrot golf hotel india juliett; do worktree "$name" "w-$name"; job "w-$name" closed; done
  job w-charlie open
  rm "$MAIN/.beads/fake/w-golf.json"
  # bravo has a commit on neither trunk nor the remote: cleanup refuses it.
  git -C "$WORK/widgets.bravo" commit -q --allow-empty -m local
  # delta's live desk is on another job; echo moved to another branch; foxtrot's desk works.
  desk d-delta "$WORK/widgets.delta" w-other idle
  git -C "$WORK/widgets.echo" switch -q -c echo-2
  desk d-foxtrot "$WORK/widgets.foxtrot" w-foxtrot working
  # hotel's space holds a working desk that sits in the main checkout: cleanup would end it.
  # india's folder has a space its handoff did not open, with an idle desk on another job.
  # Two spaces sit on juliett: cleanup refuses it.
  desk d-hotel "$MAIN" w-hotel working "" sp-hotel
  desk d-india "$MAIN" w-other idle "" sp-india-2
  jq -n --arg w "$WORK" '{spaces: [{id: "sp-hotel", name: "Hotel", folder: "\($w)/widgets.hotel", machine: null},
      {id: "sp-india-2", name: "India", folder: "\($w)/widgets.india", machine: null},
      {id: "sp-j1", folder: "\($w)/widgets.juliett", machine: null}, {id: "sp-j2", folder: "\($w)/widgets.juliett", machine: null}]}' >"$HERDR"
  # Even a broken worktrunk hook must not block the routine or its preview.
  printf 'return 1\n' >"$BERCAIL_HERDR_LAYOUT"
  desk d-alpha "$WORK/widgets.alpha" w-alpha "done"
}

staged_jobs() {
  worktree alpha w-1
  worktree bravo w-2
  job w-1 closed
  job w-2 open
  printf 'more\n' >>"$WORK/widgets.alpha/alpha.txt"
  printf 'more\n' >>"$WORK/widgets.bravo/bravo.txt"
  git -C "$WORK/widgets.alpha" add alpha.txt
  git -C "$WORK/widgets.bravo" add bravo.txt
  desk d-alpha "$WORK/widgets.alpha" w-1 blocked
}

removed_jobs() {
  job w-1 closed
  job w-2 open
  job w-3 closed
  worktree alpha w-1
  worktree bravo w-2
  worktree charlie w-3
  desk d-bravo "$WORK/widgets.bravo" w-2 "done"
  # The worktrees sit in a checkout of their own, with a change staged there.
  git_init "$WORK"
  printf 'notes\n' >"$WORK/notes.txt"
  git -C "$WORK" add notes.txt
  # Reading alpha's job, the routine meets a cleanup at work: alpha is half
  # removed, its .git gone, and bravo, read later as a done desk's worktree, is gone.
  printf 'rm %q\nrm -rf %q\n' "$WORK/widgets.alpha/.git" "$WORK/widgets.bravo" >"$MAIN/.beads/fake/w-1.hook"
}

done_desks() {
  job w-1 open
  job w-2 open
  job w-3 open
  worktree alpha w-1
  worktree bravo w-2
  worktree charlie w-3
  desk d-alpha "$WORK/widgets.alpha" w-1 "done"
  # Charlie's desk has staged changes left.
  desk d-charlie "$WORK/widgets.charlie" w-3 idle
  printf 'more\n' >>"$WORK/widgets.charlie/charlie.txt"
  git -C "$WORK/widgets.charlie" add charlie.txt
  clock $((day + 1800))
}

promises() {
  job w-1 open
  job w-2 closed
  desk d-alpha "$MAIN" w-1 "done"
  turn d-alpha w-1 "$day" $'Step 3 is in.\n\nNext: I\'ll give you step 4 in 2 minutes.'
  # bravo's last turn is a report; the promise was a turn before.
  desk d-bravo "$MAIN" w-1 idle
  turn d-bravo w-1 "$day" "Step 2 is in, and the job is done."
  # charlie and delta wait on the person, echo works, foxtrot's job is closed.
  desk d-charlie "$MAIN" w-1 idle
  turn d-charlie w-1 "$day" "I'll run step 4 in 2 minutes, once you sign in."
  desk d-delta "$MAIN" w-1 "done"
  turn d-delta w-1 "$day" $'I\'ll run step 4 in 2 minutes.\n\n[[Needs you]] the device. **Do:** plug it in.'
  desk d-echo "$MAIN" w-1 working
  turn d-echo w-1 "$day" "I'll run step 4 in 2 minutes."
  desk d-foxtrot "$MAIN" w-2 "done"
  turn d-foxtrot w-2 "$day" "I'll run step 4 in 2 minutes."
  # golf only quotes a promise; hotel's last entry is the person's; india's
  # record is from another job; juliet is a background Shep.
  desk d-golf "$MAIN" w-1 "done"
  turn d-golf w-1 "$day" $'A desk that says "I\'ll give you step 4 in 2 minutes" stays idle.\n\n> I\'ll go on in 2 minutes.\n\n```\nI\'ll go on in 2 minutes.\n```\nAnd `I will go on in 1 min`.'
  desk d-hotel "$MAIN" w-1 idle
  turn d-hotel w-1 "$day" "I'll give you step 4 in 2 minutes." user
  desk d-india "$MAIN" w-1 idle
  turn d-india w-3 "$day" "I'll give you step 4 in 2 minutes."
  desk b-juliet "$MAIN" w-1 "done" bg
  turn b-juliet w-1 "$day" "I'll give you step 4 in 2 minutes."
  # kilo's is the incident's: the time first, in a paragraph before a Do: that asks nothing.
  desk d-kilo "$MAIN" w-1 idle
  turn d-kilo w-1 "$day" $'**Status:** step 3 is in.\n\n**Evidence:** the device took the image. The run continues for about 2 minutes, then I\'ll give you step 4 (black screen).\n\n**Do:** nothing for now. Leave the clock fullscreen as it is.'
  # lima's promise has had a follow-up since.
  desk d-lima "$MAIN" w-1 idle
  turn d-lima w-1 "$day" "I'll give you step 4 in 2 minutes." task-work
  desk d-mike "$MAIN" w-1 idle
  turn d-mike w-1 "$day" "I will not resume in 2 minutes; wait for the device owner."
  desk d-november "$MAIN" w-1 idle
  turn d-november w-1 "$day" "I'll resume in 2 minutes, pending your approval."
  # Staging something does not deliver the promised step.
  echo 'step 3' >"$MAIN/step.txt"
  git -C "$MAIN" add step.txt
  clock $((day + 119))
}

spaces() {
  worktree alpha w-1
  worktree bravo w-2
  git -C "$MAIN" worktree remove "$WORK/widgets.alpha"
  jq -n --arg w "$WORK" '{spaces: [
      {id: "sp-alpha", name: "Alpha", folder: "\($w)/widgets.alpha", machine: null},
      {id: "sp-bravo", name: "Bravo", folder: "\($w)/widgets.bravo", machine: null},
      {id: "sp-mine", name: "Notes", folder: "\($w)/notes", machine: null},
      {id: "laptop/sp-alpha", name: "Alpha", folder: "\($w)/widgets.alpha", machine: "laptop"}]}' >"$HERDR"
}

old_cards() {
  local new ok
  job w-1 open
  stale="$(card stale w-1)" new="$(card new w-1)"
  card fresh w-1 >/dev/null
  # shellcheck disable=SC2034 # dflt is asserted by routine_cleanup.test.ts.
  dflt="$(card dflt "" reversible)" ok="$(card ok "" reversible)"
  # stale's head moved since it was asked; new is stale too, but asked today.
  ledger --arg s "${stale%@*}" --arg n "${new%@*}" '(.questions[] | select(.id == $s or .id == $n) | .target.head) = ("0" * 40)'
  # Each but new was asked 6 days ago, and dflt and ok defaulted 5 days ago; ok's default was OKed.
  ledger '(.questions[] | select(.target.topic != "new") | .createdAt) = "2026-11-17T00:00:00.000Z"
    | (.questions[] | select(.deadline) | .deadline) = "2026-11-18T00:00:00.000Z"'
  "$ROOT/bin/bercail" shep question expire >/dev/null
  ledger '(.questions[] | select(.answer) | .answer.at) = "2026-11-18T00:00:00.000Z"'
  jq -nc --arg t "$ok" '{requestId: "ok-1", token: $t, outcome: "ok", source: "panel picker"}' \
    | "$ROOT/bin/bercail" shep question answer >/dev/null
  clock $((day + 3600))
}

discussion() {
  local waits
  waits="$(card waits)" settled="$(card settled)"
  jq -nc --arg t "$settled" '{requestId: "a-1", token: $t, choice: "auth", source: "panel picker"}' \
    | "$ROOT/bin/bercail" shep question answer >/dev/null
  jq --arg o "$waits" --arg d "$settled" '. + [
      {address: "q-open", state: "live", labels: {"bercail.role": "shep-discuss", "bercail.question": $o}},
      {address: "q-done", state: "live", labels: {"bercail.role": "shep-discuss", "bercail.question": $d}},
      {address: "q-gone", state: "live", labels: {"bercail.role": "shep-discuss", "bercail.question": "Q99@1"}}]' \
    "$HC_DATA/terminals.json" >"$HC_DATA/t.tmp" && mv "$HC_DATA/t.tmp" "$HC_DATA/terminals.json"
  ledger '.selected = "settled"'
}

broken_session() {
  # A desk's session could not be read at all: not a desk that promised nothing.
  desk d-1 "$MAIN" w-2 idle
  job w-2 open
  turn d-1 w-2 "$(date +%s)" "Done."
  mv "$BATS_TEST_TMPDIR/bin/node" "$BATS_TEST_TMPDIR/bin/node.real"
  printf '#!/bin/sh\ncase "$*" in *"desk transcript"*) exit 7 ;; esac\nexec "$0.real" "$@"\n' >"$BATS_TEST_TMPDIR/bin/node"
  chmod +x "$BATS_TEST_TMPDIR/bin/node"
}

interrupt_git() {
  worktree alpha w-1
  job w-1 closed
  printf '#!/bin/sh\ncase " $* " in *" status --porcelain "*) exit 130 ;; esac\nexec %q "$@"\n' "$(command -v git)" >"$BATS_TEST_TMPDIR/bin/git"
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
}

interrupt_node() {
  rm "$BATS_TEST_TMPDIR/bin/git"
  mv "$BATS_TEST_TMPDIR/bin/node" "$BATS_TEST_TMPDIR/bin/node.real"
  printf '#!/bin/sh\ncase "$*" in *"cleanup check"*) exit "$STATUS" ;; esac\nexec "$0.real" "$@"\n' >"$BATS_TEST_TMPDIR/bin/node"
  chmod +x "$BATS_TEST_TMPDIR/bin/node"
}

review_card() {
  job w-1 open
  worktree alpha w-1
  # shellcheck disable=SC2034 # token is asserted by routine_cleanup.test.ts.
  token="$(jq -nc --arg repo "$WORK/widgets.alpha" '{requestId: "r-review", kind: "review", prompt: "LGTM alpha?",
      options: ["LGTM", "Not yet"], origin: {event: "chat", session: "shep-1", entry: null}, repo: $repo, issue: "w-1",
      topic: "review-alpha", desk: null, base: "master", action: "review"}' \
    | "$ROOT/bin/bercail" shep question create | jq -r '"\(.id)@\(.revision)"')"
}

stage_review() {
  ledger '.questions[0].createdAt = "2026-11-17T00:00:00.000Z"'
  # A change staged since: the card's check reads a new staged tree.
  printf 'more\n' >>"$WORK/widgets.alpha/alpha.txt"
  git -C "$WORK/widgets.alpha" add alpha.txt
  clock $((day + 3600))
}

review_snapshot() {
  local index
  index="$(git -C "$WORK/widgets.alpha" rev-parse --path-format=absolute --git-path index)" || return
  sha256sum <"$index" || return
  git -C "$MAIN" count-objects -v | grep -E '^(count|in-pack):'
}

colon_repo() {
  git_init "$WORK/with:colon"
  mkdir -p "$WORK/with:colon/.beads/fake"
  cp "$MAIN/.beads/fake/w-1.json" "$WORK/with:colon/.beads/fake/"
  printf 'more\n' >>"$WORK/with:colon/file.txt"
  git -C "$WORK/with:colon" add file.txt
  jq -nc --arg repo "$WORK/with:colon" '{requestId: "r-colon", kind: "review", prompt: "LGTM?", options: ["LGTM", "Not yet"],
      origin: {event: "chat", session: "shep-1", entry: null}, repo: $repo, issue: "w-1", topic: "colon", desk: null,
      base: "HEAD", action: "review"}' | "$ROOT/bin/bercail" shep question create >/dev/null
}
