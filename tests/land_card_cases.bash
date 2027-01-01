# shellcheck shell=bash
# The land card's cases (bercail land ask and land run), one function each, run
# by the tests/land_card*.test.ts files (tests/land_card_fixture.ts) after
# tests/land_card.bash's land_setup, in the compiled bercail (land_mode).

# This run's bercail, $SELF, which the card pins and its worker runs: land in the
# compiled bercail, as bin/bercail runs it; shep as bin/bercail runs it, naming $SELF; anything else through
# bin/bercail. With $STATE/guard (a script), guard decide runs that instead.
land_mode() {
  mkdir -p "$BATS_TEST_TMPDIR/self"
  SELF="$(cd "$BATS_TEST_TMPDIR/self" && pwd -P)/bercail"
  cat >"$SELF" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
BERCAIL_SELF="$(cd "$(dirname "$0")" && pwd -P)/bercail"
libs() {
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  for n in "${BERCAIL_LIBS[@]}"; do
    # shellcheck source=/dev/null
    source "$ROOT/lib/$n.sh"
  done
}
case "${1:-}" in
  guard) [[ "${2:-}" != decide || ! -x "$STATE/guard" ]] || exec "$STATE/guard" ;;
  shep)
    export BERCAIL_SELF
    libs
    shift
    cmd_shep "$@"
    exit ;;
  land)
    export BERCAIL_SELF
    shift
    # tests/run.sh's bundle of this checkout, as bin/bercail runs it (lib/common.sh), else src.
    main="$ROOT/src/main.ts"
    [[ -z "${TESTS_BUNDLE:-}" || "${TESTS_BUNDLE_OF:-}" != "$ROOT" ]] || main="$TESTS_BUNDLE"
    BERCAIL_ROOT="$ROOT" exec node "$main" land "$@" ;;
esac
exec "$ROOT/bin/bercail" "$@"
SH
  chmod +x "$SELF"
  export SELF
  BERCAIL="$SELF"
}

# Insert a case's stand-in before the real ledger CLI. Never edit through a link.
ledger_node() {
  mv "$FAKE/node" "$FAKE/real-node"
  {
    printf '#!/bin/sh\n'
    cat
    printf 'exec "$FAKE/real-node" "$@"\n'
  } >"$FAKE/node"
  chmod +x "$FAKE/node"
}

# A duplicate result or tell could be hidden by the ledger's deduplication.
watch_result() {
  ledger_node <<'SH'
case "$2" in land-result|land-tell) echo "$2" >>"$STATE/finish" ;; esac
SH
}

one_result() {
  [[ "$(cat "$STATE/finish")" == $'land-result\nland-tell' ]] || fail "ledger calls: $(cat "$STATE/finish")"
  [[ "$(events | jq -s length)" == 1 ]] || fail "want one event: $(ls "$INBOX")"
}

# exec makes $! the worker itself. A background job starts with SIGINT ignored,
# which bash cannot trap: the worker gets it back, as in its hc terminal.
worker_bg() {
  watch_result
  eval "exec env --default-signal=INT $(tail -n 1 "$STATE/starts")" >"$STATE/worker.out" 2>"$STATE/worker.err" &
  worker=$!
}

# Wait for the stand-in, not a fixed delay. Reap a worker that stopped short.
wait_for() {
  local deadline=$((SECONDS + 90))
  while [[ ! -s "$1" ]] && ((SECONDS < deadline)) && kill -0 "$worker" 2>/dev/null; do
    sleep 0.05
  done
  [[ ! -s "$1" ]] || return 0
  kill -TERM "$worker" 2>/dev/null || true
  wait "$worker" || true
  fail "no $1: $(cat "$STATE/worker.out" "$STATE/worker.err")"
}

# The card's result, as the ledger keeps it.
result() { card "$1" | jq -c .landing.result; }

# The log's lines from the ledger's steps and the result, times as T.
log_steps() {
  sed -nE 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z /T /p' "$XDG_STATE_HOME/bercail/land/${1/@/-}.log"
}

# one pick lands it: one commit on the trunk, the job closed, the desk and worktree gone, main synced, one event
lc_one_pick() {
  local base token out sha ci_ref
  entire_stand_in
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  echo "9 completed failure" >>"$STATE/ci"
  out="$("$BERCAIL" land ask "$WT")" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  [[ "$out" == "$token is up on the Decisions panel: Ship it or Not yet. No LGTM needed."* ]] || fail "ask said: $out"
  ci_ref="$(card "$token" | jq -r .land.ciRef)"
  out="$(pick "$token")" || fail "pick: $out"
  jq -e .accepted <<<"$out" >/dev/null || fail "pick: $out"
  grep -q "hc run --bg --name land-q1-1 --cwd / --outlive-parent --no-notify --rm" "$LOG" || fail "no worker start: $(cat "$LOG")"
  [[ "$(cat "$STATE/starts")" == "env BERCAIL_ROLE=shep XDG_STATE_HOME=$XDG_STATE_HOME $BERCAIL land run $token "* ]] \
    || fail "the worker's command: $(cat "$STATE/starts")"
  # Until it ends, the card shows how far it got, waits on no one, and takes no other card for the job.
  question panel | jq -e --arg t "$token" '(.cards | length) == 1 and .cards == [.cards[] | select(.token == $t and .status == "landing"
    and .landing == {step: null, detail: null, at: null})]' >/dev/null || fail "panel: $(question panel | jq -c .cards)"
  question pending | jq -e --arg t "$token" '.pending == [] and [.landing[] | "\(.id)@\(.revision)"] == [$t]' >/dev/null \
    || fail "pending: $(question pending)"
  [[ "$(question waiting)" == *$'Landing:\n- app-1: Land: file: add a line · picked; waiting for its worker' ]] \
    || fail "board: $(question waiting)"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  sha="$(trunk)"
  # One commit, on the trunk's pinned tip, of the pinned tree and text: never a merge.
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$sha")" == "$sha $base" ]] || fail "not one commit on $base"
  [[ "$(git --git-dir="$ORIGIN" log -1 --format=%s "$sha")" == "file: add a line" ]] || fail "subject"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "$sha^{tree}")" == "$(card "$token" | jq -r .target.stagedTree)" ]] || fail "tree"
  # CI ran on its own branch, which goes once the trunk has its commit.
  grep -qF "$sha^{commit} -> ${ci_ref#refs/heads/}" "$XDG_STATE_HOME/bercail/land/Q1-1.log" \
    && grep -q "\[deleted\] *${ci_ref#refs/heads/}" "$XDG_STATE_HOME/bercail/land/Q1-1.log" \
    || fail "the CI branch was not pushed, then deleted: $(cat "$XDG_STATE_HOME/bercail/land/Q1-1.log")"
  [[ -z "$(ref "$ci_ref")" ]] || fail "the CI branch $ci_ref stays at $(ref "$ci_ref")"
  [[ -z "$(ref refs/heads/login)" ]] || fail "the desk's branch was pushed"
  [[ "$(cat "$STATE/status-app-1")" == closed ]] || fail "the job is open"
  grep -q "bd close app-1 --reason Landed on master as $sha from land card $token" "$LOG" || fail "close: $(grep '^bd' "$LOG")"
  [[ ! -e "$WT" ]] || fail "the worktree stays"
  grep -qx 'hc kill t9' "$LOG" || fail "the desk was not ended: $(grep '^hc' "$LOG")"
  [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$sha" ]] || fail "main is not fast-forwarded"
  # The ledger: one card, its result, told once; no guard card or other question after the pick.
  card "$token" | jq -e --arg sha "$sha" '.landing.result | .outcome == "landed" and .commit == $sha
    and .step == "close" and .warnings == [] and .told == true' >/dev/null || fail "result: $(card "$token" | jq -c .landing)"
  [[ "$(question json | jq '.questions | length')" == 1 ]] || fail "another question was asked"
  [[ "$(ls "$INBOX")" == "land-Q1-1.json" ]] || fail "Shep's inbox: $(ls "$INBOX")"
  events | jq -e --arg sha "$sha" --arg t "$token" '.schema == "bercail.land/v2" and .event_id == "land:\($t)"
    and .outcome == "landed" and .commit == $sha and .issue == "app-1" and .trunk == "master" and .repo == "app"' >/dev/null \
    || fail "event: $(events)"
  [[ -s "$XDG_STATE_HOME/bercail/land/Q1-1.log" ]] || fail "no log"
  [[ "$(stat -c %a "$XDG_STATE_HOME/bercail/land/Q1-1.log")" == 600 ]] || fail "the log is not private"
  # None of a trail card's effects.
  ! grep -q '^entire ' "$LOG" || fail "entire ran: $(grep '^entire ' "$LOG")"
}

# required CI that GitHub's filtered search misses lands, read from the latest runs on its CI branch's commit
lc_unindexed_ci() {
  local token out
  printf '%s\n' "$ORIGIN" >"$STATE/unindexed"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)" || fail "ask"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(git --git-dir="$ORIGIN" log -1 --format=%s master)" == "file: add a line" ]] || fail "not on the trunk"
}

# Wait for both workers even on a failure, before the fixture goes away.
wait_workers() {
  local pid failed=""
  for pid; do wait "$pid" || failed="$pid"; done
  [[ -z "$failed" ]] || fail "worker $failed: $(cat "$STATE"/out.*)"
}

# two chains on one trunk commit: one lands and the other stops at behind
lc_two_chains() {
  local a b out line pids=()
  echo "7 completed success" >"$STATE/ci"
  desk "$HOME/Work/app.search" search app-2 t8 sp2
  printf 'search\n' >"$HOME/Work/app.search/search.txt"
  git -C "$HOME/Work/app.search" add search.txt
  described "$HOME/Work/app.search" "search: add it"
  a="$(ask)" && b="$(ask "$HOME/Work/app.search")" || fail "ask"
  pick "$a" >/dev/null && pick "$b" >/dev/null
  # A barrier: neither chain reads CI until both have pushed their CI branch.
  printf '#!/bin/sh\n: >"%s/at-ci.$PPID"\nfor i in $(seq 400); do [ "$(ls "%s" | grep -c "^at-ci")" -ge 2 ] && exit 0; sleep 0.05; done\n: >"%s/barrier-timeout"\n' \
    "$STATE" "$STATE" "$STATE" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  while read -r line; do
    eval "$line" >"$STATE/out.${#pids[@]}" 2>&1 &
    pids+=($!)
  done <"$STATE/starts"
  wait_workers "${pids[@]}"
  [[ ! -e "$STATE/barrier-timeout" ]] || fail "the two chains never met at CI"
  out="$(cat "$STATE"/out.*)"
  [[ "$(grep -c ': landed$' <<<"$out")" == 1 && "$(grep -c ': behind (master is now' <<<"$out")" == 1 ]] || fail "workers said: $out"
  [[ "$(git --git-dir="$ORIGIN" rev-list --count master)" == 3 ]] || fail "the trunk did not get exactly one of them"
}

# two workers on one pick run the chain once, and a declined card's worker runs nothing
lc_two_workers() {
  local token out i pids=()
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  for i in 1 2; do
    run_worker >"$STATE/out.$i" 2>&1 &
    pids+=($!)
  done
  wait_workers "${pids[@]}"
  out="$(cat "$STATE"/out.*)"
  [[ "$(grep -c "^$token: landed$" <<<"$out")" == 1 && "$(grep -c '^not run: its chain was already claimed at' <<<"$out")" == 1 ]] \
    || fail "workers said: $out"
  [[ "$(git --git-dir="$ORIGIN" rev-list --count master)" == 3 ]] || fail "not one commit"
  # Not yet: Shep hears the decision, and a worker started by hand runs nothing.
  desk "$HOME/Work/app.search" search app-2 t8 sp2
  printf 'search\n' >"$HOME/Work/app.search/search.txt"
  git -C "$HOME/Work/app.search" add search.txt
  described "$HOME/Work/app.search" "search: add it"
  token="$(ask "$HOME/Work/app.search")"
  pick "$token" "Not yet" | jq -e .accepted >/dev/null || fail "decline"
  [[ -f "$INBOX/decision-Q2-1.json" ]] || fail "no decision event: $(ls "$INBOX")"
  [[ "$(wc -l <"$STATE/starts")" == 1 ]] || fail "a decline started a worker"
  out="$("$BERCAIL" land run "$token" 2>&1)" || fail "worker: $out"
  [[ "$out" == "not run: not the person's Ship it on a land card's panel" ]] || fail "worker said: $out"
  [[ "$(git --git-dir="$ORIGIN" rev-list --count master)" == 3 && -z "$(ref "$(card "$token" | jq -r .land.ciRef)")" ]] \
    || fail "the declined change was pushed"
}

lc_unreadable_job() {
  local token out
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  mv "$FAKE/bd" "$FAKE/bd-ok"
  cat >"$FAKE/bd" <<'SH'
#!/bin/sh
if [ "$1" = show ] && [ ! -d "$HOME/Work/app.login" ]; then
  echo '{"error":"store offline"}'
  exit 1
fi
exec "$0-ok" "$@"
SH
  chmod +x "$FAKE/bd"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  ! grep -q '^bd close' "$LOG" || fail "closed an unreadable job"
  card "$token" | jq -e '.landing.result.warnings | any(contains("store offline"))' >/dev/null || fail "missing bd error"
}

# a cleanup that does not hold lands with a warning, and the worktree and the job stay
lc_cleanup_fails() {
  local token out
  echo "7 completed success" >"$STATE/ci"
  # A locked worktree, which bercail cleanup refuses.
  git -C "$MAIN" worktree lock "$WT"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ -d "$WT" ]] || fail "the worktree went"
  card "$token" | jq -e --arg wt "$WT" '.landing.result.warnings == ["bercail cleanup of \($wt) did not finish (its log says why), so the desk t9 or its worktree may stay",
    "app-1 stays open until that is done"]' >/dev/null || fail "warnings: $(card "$token" | jq -c .landing.result.warnings)"
  [[ ! -e "$STATE/status-app-1" ]] && ! grep -q '^bd close' "$LOG" || fail "the job was closed"
  [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$(trunk)" ]] || fail "main was not synced"
}

# a CI branch that moved before its delete stays where it is, with a warning, and the job stays open
lc_ci_branch_moved() {
  local token out ci_ref base
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  ci_ref="$(card "$token" | jq -r .land.ciRef)"
  # Someone moves the CI branch while CI runs.
  printf '#!/bin/sh\ngit --git-dir=%q update-ref %q %q 2>/dev/null || true\n' "$ORIGIN" "$ci_ref" "$base" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(ref "$ci_ref")" == "$base" ]] || fail "the moved CI branch holds $(ref "$ci_ref"), not $base"
  card "$token" | jq -e --arg b "${ci_ref#refs/heads/}" '.landing.result.warnings | length == 2
    and (.[0] | startswith("its CI branch \($b) stays: the guard pins it to other facts: refs/heads/\($b) is at "))
    and .[1] == "app-1 stays open until that is done"' >/dev/null \
    || fail "warnings: $(card "$token" | jq -c .landing.result.warnings)"
  [[ ! -e "$STATE/status-app-1" ]] || fail "the job was closed"
}

# a desk's merge of a moved trunk lands as one commit with the merge's exact tree, never a merge commit
lc_merge_of_moved_trunk() {
  local token out moved tree sha c1 gd desc base_orig
  echo "7 completed success" >"$STATE/ci"
  base_orig="$(trunk)"
  # The desk's reviewed commit, then the trunk moves on (making file.txt high-stakes) and the desk merges it in.
  git -C "$WT" commit -q -m "file: add a line"
  c1="$(git -C "$WT" rev-parse HEAD)"
  printf 'high_stakes = """\nfile.txt\n"""\n' >>"$MAIN/.bercail/policy.toml"
  printf 'other\n' >"$MAIN/other.txt"
  git -C "$MAIN" add other.txt
  git -C "$MAIN" add -f .bercail/policy.toml
  git -C "$MAIN" commit -qm "someone else"
  git -C "$MAIN" push -q origin master
  "$BERCAIL" policy trust "$MAIN" >/dev/null
  moved="$(trunk)"
  git -C "$WT" fetch -q origin
  git -C "$WT" merge -q --no-commit --no-ff origin/master
  tree="$(git -C "$WT" write-tree)"
  gd="$(git -C "$WT" rev-parse --absolute-git-dir)"
  # A refusal changes nothing: a stale description, then a card the ledger refuses (its desk is gone).
  printf 'more\n' >"$WT/more.txt"
  git -C "$WT" add more.txt
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on a stale description: $out"
  git -C "$WT" rm -q --cached more.txt
  rm "$WT/more.txt"
  [[ -f "$gd/MERGE_HEAD" && "$(git -C "$WT" rev-parse HEAD)" == "$c1" ]] || fail "a stale description moved the merge"
  described "$WT" "file: add a line"
  desc="$(cat "$WT/.bercail/description.md")"
  # A merge that holds an autostash, which ending it would move to the stash list.
  : >"$gd/MERGE_AUTOSTASH"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on an autostash: $out"
  [[ "$out" == *"holds an autostash"* && -f "$gd/MERGE_HEAD" && "$(git -C "$WT" rev-parse HEAD)" == "$c1" ]] || fail "autostash: $out"
  rm "$gd/MERGE_AUTOSTASH"
  printf '%s\n' "$base_orig" >"$gd/ORIG_HEAD"
  jq 'map(if .address == "t9" then .state = "done" else . end)' "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked with its desk gone: $out"
  [[ "$out" == *"the desk's merge is as it was"* ]] || fail "refusal: $out"
  [[ "$(git -C "$WT" rev-parse MERGE_HEAD)" == "$moved" && "$(git -C "$WT" rev-parse HEAD)" == "$c1" ]] || fail "the merge was not put back"
  [[ "$(cat "$gd/ORIG_HEAD")" == "$base_orig" ]] || fail "ORIG_HEAD was rewritten: $(cat "$gd/ORIG_HEAD")"
  [[ "$(git -C "$WT" write-tree)" == "$tree" && "$(cat "$WT/.bercail/description.md")" == "$desc" ]] || fail "the tree or description changed"
  jq 'map(if .address == "t9" then .state = "live" else . end)' "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
  out="$("$BERCAIL" land ask "$WT")" || fail "ask: $out"
  [[ "$out" == *"LGTM, ship it or Not yet. The desk's merge of master lands as one commit with its exact tree. It needs the person's LGTM: it touches file.txt."* ]] \
    || fail "ask said: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  card "$token" | jq -e --arg m "$moved" --arg t "$tree" '.target.head == $m and .target.stagedTree == $t' >/dev/null \
    || fail "card: $(card "$token" | jq -c .target)"
  pick "$token" "LGTM, ship it" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  sha="$(trunk)"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$sha")" == "$sha $moved" ]] || fail "not one commit on $moved"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "$sha^{tree}")" == "$tree" ]] || fail "not the merge's tree"
  [[ "$(git --git-dir="$ORIGIN" log -1 --format=%B "$sha")" == *"reviewed by Simon"* ]] || fail "no reviewer: $(git --git-dir="$ORIGIN" log -1 --format=%B "$sha")"
}

# the sweep starts a worker for a pick that has none, and records unknown only for a claimed worker that is gone
lc_sweep() {
  local token
  token="$(ask)"
  # hc run fails at the pick: the reservation stays, and the sweep starts it again.
  : >"$STATE/run-fails"
  pick "$token" | jq -e .accepted >/dev/null || fail "pick"
  [[ ! -f "$STATE/starts" ]] || fail "a failed hc run started a worker"
  rm "$STATE/run-fails"
  question expire | jq -e --arg t "$token" '. == ["\($t) started"]' >/dev/null || fail "the sweep did not start it"
  card "$token" | jq -e '.landing.starts | length == 2' >/dev/null || fail "starts: $(card "$token" | jq -c .landing)"
  # A worker that died before its claim: its terminal is gone, so another starts.
  question expire | jq -e --arg t "$token" '. == ["\($t) started"]' >/dev/null || fail "no restart"
  # A crash before the first reservation.
  jq 'del(.questions[0].landing)' "$SHEP/questions.json" >"$SHEP/q.tmp" && mv "$SHEP/q.tmp" "$SHEP/questions.json"
  question expire | jq -e --arg t "$token" '. == ["\($t) started"]' >/dev/null || fail "no start after a crash"
  # A worker hc reports live, or hc that cannot answer: the sweep waits.
  jq '. + [{address: "land-q1-1", state: "live", pid: (length + 101), cwd: "/", labels: {}}]' "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
  question expire | jq -e '. == []' >/dev/null || fail "it started a second worker beside a live one"
  question land-claim "$token" | jq -e .accepted >/dev/null || fail "claim"
  : >"$STATE/hc-down"
  question expire | jq -e '. == []' >/dev/null || fail "it acted while hc could not answer"
  rm "$STATE/hc-down"
  question expire | jq -e '. == []' >/dev/null || fail "it acted on a live worker"
  # The claimed worker is gone with no result: unknown, told once.
  jq 'map(select(.address != "land-q1-1"))' "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
  question expire | jq -e --arg t "$token" '. == ["\($t) unknown", "\($t) told"]' >/dev/null || fail "no unknown"
  events | jq -e '.outcome == "unknown" and .step == null and (.why | startswith("its worker land-q1-1 ended"))' >/dev/null \
    || fail "event: $(events)"
  question expire | jq -e '. == []' >/dev/null || fail "a second sweep acted again"
}

# a result whose event was lost, or written but not marked, reaches Shep once, and never after its receipt is pruned
lc_lost_event() {
  local token first
  token="$(ask)"
  pick "$token" >/dev/null
  question land-claim "$token" >/dev/null
  question land-step "$token" check >/dev/null
  jq -nc --arg t "$token" '{token: $t, outcome: "changed", commit: null, why: "stagedTree changed", warnings: [], log: "/l"}' \
    | question land-result >/dev/null
  # The worker died between its result and its event.
  question expire | jq -e --arg t "$token" '. == ["\($t) told"]' >/dev/null || fail "not told"
  first="$(cat "$INBOX/land-Q1-1.json")"
  question expire | jq -e '. == []' >/dev/null || fail "told twice"
  # Written into the inbox, then the worker died before told: the file is kept as it is.
  jq '.questions[0].landing.result |= del(.told)' "$SHEP/questions.json" >"$SHEP/q.tmp" && mv "$SHEP/q.tmp" "$SHEP/questions.json"
  question expire | jq -e --arg t "$token" '. == ["\($t) told"]' >/dev/null || fail "not marked"
  [[ "$(cat "$INBOX/land-Q1-1.json")" == "$first" ]] || fail "the event was written again"
  # Shep read it (delivered/), then the receipt was pruned: nothing is sent again.
  mkdir -p "$SHEP/delivered"
  mv "$INBOX/land-Q1-1.json" "$SHEP/delivered/"
  rm "$SHEP/delivered/land-Q1-1.json"
  question expire | jq -e '. == []' >/dev/null || fail "sent after its receipt was pruned"
  [[ ! -e "$INBOX/land-Q1-1.json" ]] || fail "a second event"
}
# approving a change to the policy file trusts exactly its new file once its commit is on the trunk
lc_policy_trust() {
  local hash token out brief
  echo "7 completed success" >"$STATE/ci"
  hash="$(policy_change "Land with one card.")"
  out="$("$BERCAIL" land ask "$WT")" || fail "ask: $out"
  [[ "$out" == *"LGTM, ship it or Not yet."*"It needs the person's LGTM: it touches .bercail/policy.toml."* ]] || fail "ask said: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  # The card shows the new file's sha256 and the policy diff.
  brief="$(card "$token" | jq -r .brief)"
  [[ "$brief" == *"once its commit is on master, it trusts that file, sha256 $hash, as bercail policy trust would."* ]] \
    || fail "brief: $brief"
  [[ "$brief" == *$'The policy diff:\n'*'+rules = "Land with one card."'* ]] || fail "no diff in the brief: $brief"
  card "$token" | jq -e --arg h "$hash" '.land.policyTrust == $h' >/dev/null || fail "not pinned"
  [[ "$(trusted_hash)" != "$hash" ]] || fail "trusted before the pick"
  pick "$token" "LGTM, ship it" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(trusted_hash)" == "$hash" ]] || fail "trusts $(trusted_hash), not $hash"
  "$BERCAIL" policy show --json "$MAIN" | jq -e '.trusted and .policy.rules == "Land with one card."' >/dev/null \
    || fail "the main checkout's policy: $("$BERCAIL" policy show --json "$MAIN" | jq -c '{trusted, rules: .policy.rules}')"
  card "$token" | jq -e --arg h "$hash" '.landing.result | .trusted == $h and .warnings == []' >/dev/null \
    || fail "result: $(card "$token" | jq -c .landing.result)"
  events | jq -e --arg h "$hash" '.trusted == $h' >/dev/null || fail "event: $(events)"
  [[ "$(cat "$STATE/status-app-1")" == closed ]] || fail "the job is open"
}

# a policy changed after the pick, or a landed file of another hash, is not trusted, and the result says why
lc_policy_changed() {
  local hash token out old
  echo "7 completed success" >"$STATE/ci"
  old="$(trusted_hash)"
  hash="$(policy_change "Land with one card.")"
  token="$(ask)"
  pick "$token" "LGTM, ship it" >/dev/null
  printf 'rules = "Something else."\n' >>"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: changed ("*"stagedTree changed"* ]] || fail "worker said: $out"
  [[ "$(trusted_hash)" == "$old" ]] || fail "a policy changed after the pick was trusted"
  # A card whose pinned hash is not the file that lands (the ledger edited to another).
  git -C "$WT" checkout -q HEAD -- .bercail/policy.toml
  hash="$(policy_change "Land with one card.")"
  token="$(ask)"
  pick "$token" "LGTM, ship it" >/dev/null
  jq --arg t "${token%@*}" '(.questions[] | select(.id == $t) | .land.policyTrust) = ("f" * 64)' "$SHEP/questions.json" >"$SHEP/q.tmp"
  mv "$SHEP/q.tmp" "$SHEP/questions.json"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(trusted_hash)" == "$old" ]] || fail "another hash was trusted"
  card "$token" | jq -e --arg h "${hash:0:12}" '.landing.result | (has("trusted") | not) and .warnings == [
    ".bercail/policy.toml on master at \(.commit[0:12]) has sha256 \($h), not the card'"'"'s ffffffffffff, so it is not trusted",
    "app-1 stays open until that is done"]' >/dev/null || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ ! -e "$STATE/status-app-1" ]] || fail "the job was closed"
}

# a trust that cannot be written lands with a warning, and the job stays open
lc_trust_unwritable() {
  local hash token out
  [[ "$(id -u)" != 0 ]] || skip "root writes into a folder of mode 500"
  echo "7 completed success" >"$STATE/ci"
  hash="$(policy_change "Land with one card.")"
  token="$(ask)"
  pick "$token" "LGTM, ship it" >/dev/null
  # The trust registry's folder takes no new file; the chain's own folders are already there.
  mkdir -p "$XDG_STATE_HOME/bercail/land"
  chmod 500 "$XDG_STATE_HOME/bercail"
  out="$(run_worker 2>&1)"
  chmod 700 "$XDG_STATE_HOME/bercail"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "master^{tree}")" == "$(card "$token" | jq -r .target.stagedTree)" ]] || fail "not landed"
  [[ "$(trusted_hash)" != "$hash" ]] || fail "trusted"
  card "$token" | jq -e --arg h "${hash:0:12}" '.landing.result | (has("trusted") | not) and .warnings == [
    "the trust of .bercail/policy.toml, sha256 \($h), could not be written (the log says why), so it is not trusted",
    "app-1 stays open until that is done"]' >/dev/null || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ ! -e "$STATE/status-app-1" ]] || fail "the job was closed"
}

# a push card's pick trusts the policy file its commit pushes to origin's trunk, once, and only once it is there
lc_push_card_trust() {
  local hash token other out sha spec base rc
  [[ "$(id -u)" != 0 ]] || skip "root writes into a folder of mode 500"
  base="$(trunk)"
  hash="$(policy_change "Push with a card.")"
  git -C "$WT" commit -qm "policy: push with a card"
  sha="$(git -C "$WT" rev-parse HEAD)"
  spec="$sha^{commit}:refs/heads/master"
  git init -q --bare "$GH/fork.git"
  git -C "$MAIN" remote add fork "$GH/fork.git"
  push_card() {
    jq -nc --arg wt "$WT" --arg remote "$1" --arg ref "$2" '{requestId: "push-\($remote)-\($ref)", kind: "action",
        prompt: "Push it?", options: ["Push it", "Not yet"], origin: {event: "land:1", session: "shep", entry: null},
        repo: $wt, issue: "app-1", topic: "app-1-push-\($remote)-\($ref)", desk: "t9", base: "origin/master",
        action: "push", push: {approves: "Push it", remote: $remote, refs: [$ref]}}' \
      | question create | jq -r '"\(.id)@\(.revision)"'
  }
  token="$(push_card origin refs/heads/master)"
  # The card pins the reviewed tree's new policy file; a push to another branch, or to a fork's master, pins none.
  card "$token" | jq -e --arg h "$hash" '.push.policyTrust == $h' >/dev/null || fail "not pinned: $(card "$token" | jq -c .push)"
  for other in "$(push_card origin refs/heads/ci-login)" "$(push_card fork refs/heads/master)"; do
    card "$other" | jq -e '.push | has("policyTrust") | not' >/dev/null || fail "pinned: $(card "$other" | jq -c .push)"
    [[ "$(question policy-trust "$other")" == '{"trusted":null}' ]] || fail "a card with no pin: $(question policy-trust "$other")"
  done
  pick "$token" "Push it" >/dev/null
  # Approved, but not pushed yet: the trunk is not the commit, so nothing is trusted or spent.
  out="$(question push-approval "$WT" origin "$spec")"
  jq -e --arg t "$token" '.approved == $t' >/dev/null <<<"$out" || fail "push-approval: $out"
  out="$(question policy-trust "$token")" || fail "policy-trust: $out"
  [[ "$out" == "{\"trusted\":null,\"reason\":\"$token refs/heads/master on git@github.com:o/app.git is ${base:0:12}, not ${sha:0:12}\"}" ]] \
    || fail "before the push: $out"
  [[ "$(trusted_hash)" != "$hash" ]] || fail "trusted before the push"
  git -C "$WT" push -q origin "$spec"
  # A trust that cannot be written spends nothing: the same command trusts it once it can.
  chmod 500 "$XDG_STATE_HOME/bercail"
  rc=0
  out="$(question policy-trust "$token" 2>&1)" || rc=$?
  chmod 700 "$XDG_STATE_HOME/bercail"
  ((rc != 0)) || fail "a write that failed passed: $out"
  card "$token" | jq -e 'has("policyTrusted") | not' >/dev/null || fail "spent on a failed write: $(card "$token" | jq -c .policyTrusted)"
  # A copy of the ledger elsewhere trusts only in the registry beside it, never this one.
  mkdir -p "$BATS_TEST_TMPDIR/elsewhere/shep"
  cp "$SHEP/questions.json" "$BATS_TEST_TMPDIR/elsewhere/shep/"
  BERCAIL_SHEP_STATE="$BATS_TEST_TMPDIR/elsewhere/shep" node "$ROOT/shep/pi/question-cli.ts" policy-trust "$token" >/dev/null \
    || fail "the copy did not run"
  [[ "$(trusted_hash)" != "$hash" ]] || fail "a ledger elsewhere trusted it here"
  [[ "$(stat -c %a "$BATS_TEST_TMPDIR/elsewhere/policy-trust.json")" == 600 ]] || fail "the registry is not private"
  out="$(question policy-trust "$token")" || fail "policy-trust: $out"
  [[ "$out" == "{\"trusted\":\"$hash\",\"repo\":\"$MAIN\"}" ]] || fail "after the push: $out"
  [[ "$(trusted_hash)" == "$hash" ]] || fail "trusts $(trusted_hash), not $hash"
  card "$token" | jq -e --arg h "$hash" '.policyTrusted.sha256 == $h' >/dev/null || fail "not recorded: $(card "$token" | jq -c .)"
  git -C "$MAIN" merge -q --ff-only "$sha"
  "$BERCAIL" policy show --json "$MAIN" | jq -e '.trusted and .policy.rules == "Push with a card."' >/dev/null \
    || fail "the main checkout's policy: $("$BERCAIL" policy show --json "$MAIN" | jq -c '{trusted, rules: .policy.rules}')"
  # One answer trusts once: after an untrust, the same card trusts nothing again.
  "$BERCAIL" policy untrust "$MAIN" >/dev/null
  out="$(question policy-trust "$token")" || fail "policy-trust: $out"
  [[ "$out" == "{\"trusted\":null,\"reason\":\"$token already trusted it, at "*'"}' ]] || fail "a second trust: $out"
  "$BERCAIL" policy show --json "$MAIN" | jq -e '.trusted | not' >/dev/null || fail "trusted again"
}


# land ask refuses what one pick cannot land, says how to fix it, and puts up no card
lc_ask_refusals() {
  local out other
  # The main checkout, or the trunk itself.
  out="$("$BERCAIL" land ask "$MAIN" 2>&1)" && fail "asked on the main checkout: $out"
  [[ "$out" == *"is the repo's main checkout: land a desk's own worktree"* ]] || fail "main: $out"
  # A repo one pick cannot land: an untrusted policy, or one that integrates by PR.
  "$BERCAIL" policy untrust "$MAIN" >/dev/null
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on an untrusted policy: $out"
  [[ "$out" == *"one land card cannot land this repo: its policy is not trusted; land it as before, with bercail land $WT"* ]] \
    || fail "untrusted: $out"
  "$BERCAIL" policy trust "$MAIN" >/dev/null
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[policy."%s"]\nintegrate = "pr"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on a PR repo: $out"
  [[ "$out" == *"it integrates by pr, not straight to the trunk"* ]] || fail "pr: $out"
  rm "$XDG_CONFIG_HOME/bercail/config.toml"
  # No job to close.
  other="$HOME/Work/app.other"
  git -C "$MAIN" worktree add -q -b other "$other"
  out="$("$BERCAIL" land ask "$other" 2>&1)" && fail "asked with no job: $out"
  [[ "$out" == *"has no beads issue in its handoff record"* ]] || fail "no issue: $out"
  # A merge of anything but the trunk's tip on origin.
  git -C "$MAIN" commit -q --allow-empty -m "not the trunk"
  git -C "$MAIN" rev-parse HEAD >"$(git -C "$WT" rev-parse --absolute-git-dir)/MERGE_HEAD"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on another merge: $out"
  [[ "$out" == *"is merging something other than master on origin"* ]] || fail "merge: $out"
  rm "$(git -C "$WT" rev-parse --absolute-git-dir)/MERGE_HEAD"
  git -C "$MAIN" reset -q --hard HEAD~1
  # A description that no longer describes the staged tree.
  cp "$WT/file.txt" "$STATE/file.txt"
  printf 'more\n' >>"$WT/file.txt"
  git -C "$WT" add file.txt
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on a stale description: $out"
  [[ "$out" == *"does not check out"*"the desk runs /validate"* ]] || fail "stale: $out"
  cp "$STATE/file.txt" "$WT/file.txt"
  git -C "$WT" add file.txt
  # A trunk that moved past HEAD.
  git -C "$MAIN" commit -q --allow-empty -m moved
  git -C "$MAIN" push -q origin master
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked behind the trunk: $out"
  [[ "$out" == *"not master on origin"*"the desk brings its staged change onto master's tip"* ]] || fail "behind: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a refusal put up a card"
  git -C "$MAIN" reset -q --hard HEAD~1
  git -C "$MAIN" push -q -f origin master
  # One card at a time for the job.
  ask >/dev/null || fail "the first ask"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "a second card: $out"
  [[ "$out" == *"Q1@1 is pending for the same worktree, branch or job"* ]] || fail "second: $out"
  [[ "$(question json | jq '.questions | length')" == 1 ]] || fail "two cards"
}

# a card on the main checkout cannot be made, and a forged one started by hand pushes nothing
lc_forged_card() {
  local token base out
  base="$(trunk)"
  jq -nc --arg p "$MAIN" '{path: $p, issue: "app-1", branch: "master"}' >>"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  out="$(jq -nc --arg wt "$MAIN" '{requestId: "forged", prompt: "Land: x", origin: {event: "x", session: "s", entry: null},
    worktree: $wt, issue: "app-1"}' | question land-create 2>&1)" && fail "a card on the main checkout: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "it made a card"
  token="$(ask)" || fail "ask"
  pick "$token" >/dev/null
  # The ledger edited to name the main checkout: the worker's first check stops it.
  jq --arg m "$MAIN" '.questions[0].target.worktree = $m' "$SHEP/questions.json" >"$SHEP/q.tmp"
  mv "$SHEP/q.tmp" "$SHEP/questions.json"
  out="$("$BERCAIL" land run "$token" 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: changed ("*"registered changed"* ]] || fail "worker said: $out"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
  [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$base" ]] || fail "the main checkout got a commit"
}

# Keep the original job so a case can remove just the stack after a check.
card_stack() {
  cp "$STATE/issue-app-1.json" "$STATE/unstacked"
  jq --arg h "$1" --arg p "$HOME/Work/app.parent" '.metadata.bercail_task.stack = {reason: "asked",
    parents: [{task: "task:app-2", path: $p, branch: "parent", head: $h}]}' "$STATE/unstacked" >"$STATE/issue-app-1.json"
  echo closed >"$STATE/status-app-2"
  jq -nc --arg r "$2" '{id: "app-2", close_reason: $r}' >"$STATE/issue-app-2.json"
}

# A cut with work the trunk never got, even if the parent landed a revised change.
parent_cut() {
  echo parent >"$MAIN/parent.txt"
  git -C "$MAIN" add parent.txt
  git -C "$MAIN" commit-tree -p master -m parent "$(git -C "$MAIN" write-tree)"
  git -C "$MAIN" rm -qf parent.txt
}

lc_dropped_parent() {
  local cut base tree gd out
  cut="$(parent_cut)"
  base="$(trunk)"
  gd="$(git -C "$WT" rev-parse --absolute-git-dir)"
  card_stack "$cut" dropped
  if [[ "$1" == retained ]]; then
    git -C "$WT" checkout "$cut" -- parent.txt
    described "$WT" "file: add a line"
  fi
  tree="$(git -C "$WT" write-tree)"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked with dropped parent: $out"
  [[ "$out" == *app-2* ]] || fail "wrong refusal: $out"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$base" && "$(git -C "$WT" write-tree)" == "$tree" && ! -e "$gd/MERGE_HEAD" ]] || fail "the desk moved"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
}

lc_dropped_retained() { lc_dropped_parent retained; }
lc_dropped_clean() { lc_dropped_parent clean; }

lc_stack_adopted() {
  local cut tree out file="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  cut="$(parent_cut)"
  git -C "$WT" checkout "$cut" -- parent.txt
  described "$WT" "file: add a line"
  tree="$(git -C "$WT" write-tree)"
  jq -c --arg h "$cut" '. + {base:"parent",parent:"parent",cut:$h}' "$file" >"$STATE/cut"
  jq -c '. + {adoptReason:"desk gone"}' "$file" >"$STATE/adopted"
  jq --slurpfile r "$STATE/adopted" '.metadata.bercail_task.creation.result = $r[0]' "$STATE/issue-app-1.json" >"$STATE/job"
  mv "$STATE/job" "$STATE/issue-app-1.json"
  cat "$STATE/cut" "$STATE/adopted" >"$file"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "adoption hid the cut: $out"
  [[ "$out" == *parent* && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "wrong refusal: $out"
  cp "$STATE/adopted" "$file"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "adoption without its original handoff: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
}

lc_stack_reopened() {
  local cut tree out file="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  cut="$(parent_cut)"
  git -C "$WT" checkout "$cut" -- parent.txt
  described "$WT" "file: add a line"
  tree="$(git -C "$WT" write-tree)"
  # Restart kept login but replaced the task's stack and creation record.
  jq -c --arg repo "$MAIN" '. + {repo:$repo,target:"task:app-1"}' "$file" >"$STATE/reopened"
  jq -c --arg h "$cut" '. + {path:(.path + "-old"),base:"parent",parent:"parent",cut:$h}' "$STATE/reopened" >"$file"
  # Another repo's matching issue and branch do not replace this cut.
  jq -c --arg h "$(trunk)" '. + {repo:(.repo + "-other"),path:(.path + "-other"),base:"master",cut:$h}' "$STATE/reopened" >>"$file"
  cat "$STATE/reopened" >>"$file"
  jq --slurpfile r "$STATE/reopened" '.metadata.bercail_task.creation.result = $r[0]' "$STATE/issue-app-1.json" >"$STATE/job"
  mv "$STATE/job" "$STATE/issue-app-1.json"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "new checkout hid the cut: $out"
  [[ "$out" == *"stacked on parent"* && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "wrong refusal: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
  # A default fresh spawn records the trunk commit instead of a parent branch.
  git -C "$WT" rm -qf parent.txt
  described "$WT" "file: add a line"
  jq -c --arg h "$(trunk)" '. + {base:$h,cut:$h}' "$STATE/reopened" >>"$file"
  ask || fail "refused a fresh trunk cut"
}

lc_stack_retried() {
  local cut tree out file="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  cut="$(parent_cut)"
  git -C "$WT" checkout "$cut" -- parent.txt
  described "$WT" "file: add a line"
  tree="$(git -C "$WT" write-tree)"
  # Old retries wrote the tracking pin, now on trunk, over the later cut.
  card_stack "$(trunk)" dropped
  jq -c --arg h "$(trunk)" '. + {ok:true,base:"parent",parent:"parent",cut:$h}' "$file" >"$STATE/retry"
  jq -c --arg h "$cut" '. + {ok:false,agent_started:false,cut:$h}' "$STATE/retry" >"$file"
  cat "$STATE/retry" >>"$file"
  jq --slurpfile r "$STATE/retry" '.metadata.bercail_task.creation.result = $r[0]' "$STATE/issue-app-1.json" >"$STATE/job"
  mv "$STATE/job" "$STATE/issue-app-1.json"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "retry hid the cut: $out"
  [[ "$out" == *"stacked on app-2"* && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "wrong refusal: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"

  # When setup left no partial line, a replacement branch at the pin
  # cannot corroborate the original cut, even in the same checkout.
  jq -c '. + {at:"2026-01-01T00:00:01Z"}' "$STATE/retry" >"$file"
  git -C "$WT" branch -m original
  GIT_COMMITTER_DATE=2026-01-02T00:00:00Z git -C "$WT" switch -qc login
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "replacement branch proved the old cut: $out"
  [[ "$out" == *"stacked on app-2"* && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "wrong refusal: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
}

lc_stack_unknown() {
  local cut base tree out
  cut="$(parent_cut)"
  card_stack "$cut" dropped
  git -C "$WT" checkout "$cut" -- parent.txt
  described "$WT" "file: add a line"
  base="$(trunk)"
  tree="$(git -C "$WT" write-tree)"
  mv "$XDG_STATE_HOME/bercail/handoffs.jsonl" "$STATE/saved"
  out="$("$BERCAIL" land "$WT" 2>&1)" && fail "committed without handoff: $out"
  [[ "$out" == *handoff* && "$(git -C "$WT" rev-parse HEAD)" == "$base" && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "wrong refusal: $out"
}

lc_stack_conflict() {
  local token
  card_stack "$(parent_cut)" "Landed on master as $(trunk)"
  token="$(ask)" || fail "ask"
  pick "$token" | jq -e .accepted >/dev/null || fail "pick"
  jq '.metadata.bercail_task = {branch:"different",owner:{cwd:"/elsewhere"}}' "$STATE/issue-app-2.json" >"$STATE/conflict"
  mv "$STATE/conflict" "$STATE/issue-app-2.json"
  question land-check "$token" | jq -e '.status == "stale" and any(.reasons[]; contains("app-2"))' || fail "fresh on conflicting parent"
}

lc_stack_symbolic() {
  local file="$XDG_STATE_HOME/bercail/handoffs.jsonl" parent=master cut
  cut="$(trunk)"
  if [[ "$1" == stacked ]]; then
    parent=parent
    cut="$(parent_cut)"
    card_stack "$cut" dropped
  fi
  jq -c --arg h "$cut" --arg p "$parent" '. + {base:"HEAD",parent:$p,cut:$h}' "$file" >"$STATE/cut"
  mv "$STATE/cut" "$file"
  jq --slurpfile r "$file" '.metadata.bercail_task.creation.result = $r[0]' "$STATE/issue-app-1.json" >"$STATE/job"
  mv "$STATE/job" "$STATE/issue-app-1.json"
}

lc_stack_head_trunk() {
  lc_stack_symbolic trunk
  ask || fail "refused HEAD recorded as master"
}

lc_stack_head_parent() {
  local out
  lc_stack_symbolic stacked
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "ignored the recorded parent: $out"
  [[ "$out" == *"stacked on app-2"* ]] || fail "wrong refusal: $out"
}

lc_stack_tag() {
  git -C "$WT" tag login "$(trunk)"
  ask || fail "tag hid the branch"
}

lc_stack_landed() {
  card_stack "$(trunk)" "Landed on master as $(trunk)"
  lc_one_pick
  card Q1@1 | jq -e '.land.stackProof | test("^[a-f0-9]{64}$")' >/dev/null || fail "no stack proof"
}

lc_stack_during_merge() {
  local c1 moved tree gd desc out before
  merging_desk
  card_stack "$c1" dropped
  before="$(git -C "$WT" reflog)"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked with dropped parent: $out"
  [[ "$out" == *app-2* && "$(git -C "$WT" reflog)" == "$before" ]] || fail "flattened before checking: $out"
  merge_as_it_was
  mv "$STATE/unstacked" "$STATE/issue-app-1.json"
  card_stack "$moved" "Landed on master as $moved"
  ledger_node <<'SH'
if [ "$2" = land-create ]; then mv "$STATE/unstacked" "$STATE/issue-app-1.json"; fi
SH
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on another stack: $out"
  [[ ! -e "$STATE/unstacked" && "$out" == *"the desk's merge is as it was"* ]] || fail "refusal: $out"
  merge_as_it_was
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
}

lc_stack_during_ci() {
  local base token out sha
  base="$(trunk)"
  card_stack "$(parent_cut)" "Landed on master as $base"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)" || fail "ask"
  pick "$token" | jq -e .accepted >/dev/null || fail "pick"
  cat >"$STATE/on-ci" <<'SH'
#!/bin/sh
echo '{"id":"app-2","close_reason":"dropped"}' >"$STATE/issue-app-2.json"
SH
  chmod +x "$STATE/on-ci"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$(trunk)" == "$base" ]] || fail "trunk moved: $out"
  sha="$(result "$token" | jq -er 'select(.outcome == "changed" and .step == "trunk") | .commit')" || fail "worker said: $out"
  [[ "$(ref "$(card "$token" | jq -r .land.ciRef)")" == "$sha" && "$(git -C "$WT" rev-parse HEAD)" == "$sha" ]] || fail "wrong refs"
  ! grep -q '^bd close' "$LOG" || fail "job closed"
}

lc_stack_removed() {
  card_stack "$(trunk)" "Landed on master as $(trunk)"
  moved_fact stack
}

lc_stack_legacy() { moved_fact legacy; }

# A land card picked, then FACT moved before its worker ran: the chain stops
# at changed in its first check, commits nothing, pushes nothing, and tells
# Shep once.
moved_fact() {
  local fact="$1" base token out head
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)" || fail "ask"
  pick "$token" | jq -e .accepted >/dev/null || fail "pick"
  case "$fact" in
    stack) mv "$STATE/unstacked" "$STATE/issue-app-1.json" ;;
    legacy) jq 'del(.questions[0].land.stackProof)' "$SHEP/questions.json" >"$SHEP/q.tmp"; mv "$SHEP/q.tmp" "$SHEP/questions.json" ;;
    tree) printf 'more\n' >>"$WT/file.txt"; git -C "$WT" add file.txt ;;
    head) git -C "$WT" commit -q --allow-empty -m "a desk commit" ;;
    branch) git -C "$WT" checkout -q -b elsewhere ;;
    description) sed -i 's/^Adds a line/Adds two lines/' "$WT/.bercail/description.md"; (cd "$WT" && "$BERCAIL" describe stamp >/dev/null) ;;
    policy) mkdir -p "$XDG_CONFIG_HOME/bercail"; printf '[policy."%s"]\ndiff_budget = 1\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml" ;;
    url) git -C "$MAIN" remote set-url origin git@github.com:o/fork.git ;;
    desk) jq 'map(if .address == "t9" then .state = "done" else . end)' "$STATE/hc.json" >"$STATE/hc.tmp"; mv "$STATE/hc.tmp" "$STATE/hc.json" ;;
    backend) mkdir -p "$XDG_CONFIG_HOME/bercail"; printf '[git]\n"%s" = "gt"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml" ;;
  esac
  head="$(git -C "$WT" rev-parse HEAD)"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: changed ("* ]] || fail "worker said: $out"
  card "$token" | jq -e '.landing.result | .outcome == "changed" and .step == "check" and .commit == null' >/dev/null \
    || fail "result $(card "$token" | jq -c .landing.result)"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$head" ]] || fail "HEAD moved"
  ! grep -q '^bd close' "$LOG" || fail "job closed"
  # The job's branch too, when the desk switched off it.
  [[ "$fact" != branch || "$(git -C "$WT" rev-parse login)" == "$base" ]] || fail "login moved"
  [[ "$(events | jq -s length)" == 1 ]] || fail "want one event: $(ls "$INBOX")"
}

# a staged tree that moved after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_tree() {
  moved_fact tree
}

# a desk commit after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_head() {
  moved_fact head
}

# a branch switched after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_branch() {
  moved_fact branch
}

# a description restamped after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_description() {
  moved_fact description
}

# a policy setting changed after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_policy() {
  moved_fact policy
}

# an origin URL changed after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_url() {
  moved_fact url
}

# a desk that ended after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_desk() {
  moved_fact desk
}

# a git backend changed after the pick stops the chain at changed, and nothing is committed or pushed
lc_moved_backend() {
  moved_fact backend
}

# a hook that changes the commit stops it at unknown, and nothing is pushed
lc_hook_changes_commit() {
  local base token out
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  printf '#!/bin/sh\nprintf "\\nSigned-off-by: a hook\\n" >>"$1"\n' >"$MAIN/.git/hooks/commit-msg"
  chmod +x "$MAIN/.git/hooks/commit-msg"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: unknown (the commit "*"a hook changed it, so nothing was pushed)" ]] || fail "worker said: $out"
  card "$token" | jq -e --arg h "$(git -C "$WT" rev-parse HEAD)" '.landing.result | .commit == $h and .step == "commit"' >/dev/null \
    || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
}

# CI's push runs are RUNS, one a line as tests/land_card.bash's gh reads them:
# the chain stops at OUTCOME in its ci step, the trunk does not move, and the
# card's CI branch holds its commit.
ci_stops() {
  local outcome="$1" runs="$2" base token out ci_ref
  base="$(trunk)"
  printf '%s\n' "$runs" >"$STATE/ci"
  token="$(ask)" || fail "ask"
  ci_ref="$(card "$token" | jq -r .land.ciRef)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: $outcome ("* ]] || fail "worker said: $out"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved"
  [[ "$(ref "$ci_ref")" == "$(git -C "$WT" rev-parse HEAD)" ]] || fail "its CI branch is not its commit"
  card "$token" | jq -e '.landing.result.step == "ci"' >/dev/null || fail "$(card "$token" | jq -c .landing.result)"
}

# required CI that is red never reaches the trunk
lc_ci_red() {
  ci_stops ci-failed $'7 completed failure\n9 completed success'
}

# required CI that is rerun red never reaches the trunk
lc_ci_rerun_red() {
  ci_stops ci-failed $'7 completed success - 1\n7 completed failure - 2'
}

# required CI that is missing never reaches the trunk
lc_ci_missing() {
  ci_stops ci-timeout '9 completed success'
}

# required CI that passed on another branch never reaches the trunk
lc_ci_other_branch() {
  ci_stops ci-timeout '7 completed success other'
}

# CI runs cut short at the run limit never reach the trunk, and the result says they may be cut short
lc_ci_cut_short() {
  export BERCAIL_LAND_RUN_LIMIT=2
  ci_stops ci-timeout $'7 completed success\n9 completed success'
  [[ "$(question json | jq -r '[.questions[].landing.result.why] | join("\n")')" == *"may be cut short at 2 runs"* ]] \
    || fail "the cut-short list is not named"
}

# a trunk that moves during CI stops it at behind, and the trunk keeps the other commit
lc_trunk_moves() {
  local token out moved
  echo "7 completed success" >"$STATE/ci"
  moved="$(git --git-dir="$ORIGIN" commit-tree -p master -m "someone else" "master^{tree}")"
  printf '#!/bin/sh\ngit --git-dir=%q update-ref refs/heads/master %s\n' "$ORIGIN" "$moved" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: behind (master is now ${moved:0:12} on the remote"* ]] || fail "worker said: $out"
  [[ "$(trunk)" == "$moved" ]] || fail "the trunk is not the other commit"
  events | jq -e '.outcome == "behind" and .step == "trunk"' >/dev/null || fail "event: $(events)"
}

# a guard that cannot pin the trunk push refuses it, and the trunk is unchanged
lc_guard_cannot_pin() {
  local base token out
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  # During CI, a url rule that rewrites origin's push URL to itself: the card's facts hold,
  # but the guard's own pinning refuses a rewritten URL.
  printf '#!/bin/sh\ngit -C %q config url.git@github.com:o/app.git.pushInsteadOf git@github.com:o/app.git\n' "$MAIN" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: refused (the trunk push: the guard pins it to other facts: "*"a url.* rule rewrites origin's push URL)" ]] \
    || fail "worker said: $out"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved"
}

# Exact status and line(s), only on stdout for a success and stderr for a refusal.
said() {
  local status="$1" want="$2" rc=0 stdout="" stderr=""
  shift 2
  if [[ "$status" == 0 ]]; then stdout="$want"; else stderr="$want"; fi
  "$@" >"$STATE/out" 2>"$STATE/err" || rc=$?
  [[ "$rc" == "$status" && "$(cat "$STATE/out")" == "$stdout" && "$(cat "$STATE/err")" == "$stderr" ]] \
    || fail "$*: exited $rc, expected $status; stdout: $(cat "$STATE/out"); stderr: $(cat "$STATE/err"); wanted: $want"
}

# The desk commits its reviewed change, the trunk moves on, and the desk merges it in,
# uncommitted: C1, MOVED, the merged TREE, the git dir GD and the description DESC.
merging_desk() {
  echo "7 completed success" >"$STATE/ci"
  git -C "$WT" commit -q -m "file: add a line"
  c1="$(git -C "$WT" rev-parse HEAD)"
  printf 'other\n' >"$MAIN/other.txt"
  git -C "$MAIN" add other.txt
  git -C "$MAIN" commit -qm "someone else"
  git -C "$MAIN" push -q origin master
  moved="$(trunk)"
  git -C "$WT" fetch -q origin
  git -C "$WT" merge -q --no-commit --no-ff origin/master
  tree="$(git -C "$WT" write-tree)"
  gd="$(git -C "$WT" rev-parse --absolute-git-dir)"
  described "$WT" "file: add a line"
  desc="$(cat "$WT/.bercail/description.md")"
}

# The merge is as merging_desk left it.
merge_as_it_was() {
  [[ "$(git -C "$WT" rev-parse MERGE_HEAD)" == "$moved" && "$(git -C "$WT" rev-parse HEAD)" == "$c1" ]] || fail "the merge was not put back"
  [[ -f "$gd/MERGE_MSG" && "$(git -C "$WT" write-tree)" == "$tree" ]] || fail "the merge's files or tree changed"
  [[ "$(cat "$WT/.bercail/description.md")" == "$desc" ]] || fail "the description changed"
}

# Usage is one diagnostic, no card output.
land_usage() {
  local rc=0
  "$BERCAIL" land "$@" >"$STATE/out" 2>"$STATE/err" || rc=$?
  [[ $rc == 2 && ! -s "$STATE/out" && $(wc -l <"$STATE/err") -eq 1 ]] && grep -q "^bercail land $1: " "$STATE/err" ||
    fail "land $*: exited $rc; stdout: $(cat "$STATE/out"); stderr: $(cat "$STATE/err")"
}

# land run's words: no token, two, a malformed one, a desk's role, a
# card no one picked, and one the ledger does not know.
lc_run_words() {
  local token
  land_usage run
  land_usage run Q1@1 Q1@1
  land_usage run Q01@1
  said 1 "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it" \
    env BERCAIL_ROLE=desk "$BERCAIL" land run Q1@1
  token="$(ask)"
  said 0 "not run: not the person's Ship it on a land card's panel" "$BERCAIL" land run "$token"
  said 1 "Shep questions: Question store: unknown question revision" "$BERCAIL" land run Q9@1
  [[ ! -e "$XDG_STATE_HOME/bercail/land" ]] || fail "a worker with no claim made $(ls "$XDG_STATE_HOME/bercail/land")"
}

# land ask's words and refusals, word for word, with their status and no card.
lc_ask_words() {
  local trunk_wt
  land_usage ask
  land_usage ask "$WT" "$WT"
  land_usage ask -x
  said 1 "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it" \
    env BERCAIL_ROLE=desk "$BERCAIL" land ask "$WT"
  said 1 "bercail describe: $HOME/nowhere is not a git checkout" "$BERCAIL" land ask "$HOME/nowhere"
  said 1 "bercail land: $MAIN is the repo's main checkout: land a desk's own worktree" "$BERCAIL" land ask "$MAIN"
  git -C "$WT" checkout -q --detach
  said 1 "bercail land: $WT is on no branch: land a desk's branch" "$BERCAIL" land ask "$WT"
  git -C "$WT" checkout -q login
  trunk_wt="$HOME/Work/app.trunk"
  git -C "$MAIN" worktree add -q -f "$trunk_wt" master
  said 1 "bercail land: $trunk_wt is on master itself: land a desk's branch" "$BERCAIL" land ask "$trunk_wt"
  git -C "$MAIN" worktree remove -f "$trunk_wt"
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[policy."%s"]\npush = "ask"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  said 1 "bercail land: one land card cannot land this repo: its policy says push = ask, not main; land it as before, with bercail land $WT" \
    "$BERCAIL" land ask "$WT"
  printf '[policy."%s"]\nrequired_ci = []\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  said 1 "bercail land: one land card cannot land this repo: its policy names no required_ci workflow; land it as before, with bercail land $WT" \
    "$BERCAIL" land ask "$WT"
  printf '[git]\n"%s" = "gt"\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"
  said 1 "bercail land: one land card cannot land this repo: its git backend is gt, not gh; land it as before, with bercail land $WT" \
    "$BERCAIL" land ask "$WT"
  rm "$XDG_CONFIG_HOME/bercail/config.toml"
  # Origin that cannot be read: git's own error, then land's.
  git -C "$MAIN" remote set-url origin git@github.com:o/gone.git
  said 1 "fatal: 'o/gone.git' does not appear to be a git repository
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
bercail land: could not read master on origin; nothing was asked" "$BERCAIL" land ask "$WT"
  git -C "$MAIN" remote set-url origin git@github.com:o/app.git
  # A merge of the trunk's tip that holds an autostash.
  git -C "$WT" rev-parse HEAD >"$(git -C "$WT" rev-parse --absolute-git-dir)/MERGE_HEAD"
  : >"$(git -C "$WT" rev-parse --absolute-git-dir)/MERGE_AUTOSTASH"
  said 1 "bercail land: $WT's merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again" \
    "$BERCAIL" land ask "$WT"
  rm "$(git -C "$WT" rev-parse --absolute-git-dir)"/MERGE_{HEAD,AUTOSTASH}
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a refusal put up a card"
  # The ledger's own refusal of a second card: its reason, then land's.
  ask >/dev/null || fail "the first ask"
  said 1 "Shep questions: Question store: Q1@1 is pending for the same worktree, branch or job
bercail land: no land card was put up (the ledger's reason is above)" "$BERCAIL" land ask "$WT"
  [[ "$(question json | jq '.questions | length')" == 1 ]] || fail "two cards"
}

# A ledger that refuses the card puts the flattened merge back, word for word.
lc_ask_ledger_refuses_merge() {
  local c1 moved tree gd desc kept
  merging_desk
  kept="$(ls "$TMPDIR")"
  jq 'map(if .address == "t9" then .state = "done" else . end)' "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
  said 1 "Shep questions: a land card binds to its desk: desk t9 is gone or not live at its recorded address
bercail land: no land card was put up (the ledger's reason is above); the desk's merge is as it was" "$BERCAIL" land ask "$WT"
  merge_as_it_was
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
  [[ "$(ls "$TMPDIR")" == "$kept" ]] || fail "the saved merge stays in TMPDIR: $(ls "$TMPDIR")"
}

# A worker sent SIGNAL (TERM) while git pushes its CI branch: the push's whole process
# group is killed, then one result, unknown, and nothing reaches the trunk.
lc_term_during_push() {
  local signal="${1:-TERM}" token base out worker
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  # The CI branch's push hangs in ssh, with a helper beside it in its process group.
  cat >"$FAKE/ssh" <<SH
#!/bin/sh
for last; do :; done
case "\$last" in
  git-receive-pack*)
    if [ -e "$STATE/hang" ]; then
      sleep 60 >/dev/null 2>&1 &
      echo \$! >"$STATE/helper.pid"
      echo \$\$ >"$STATE/ssh.pid"
      wait
      exit 1
    fi ;;
esac
cd "$GH" && exec sh -c "\$last"
SH
  token="$(ask)"
  pick "$token" >/dev/null
  : >"$STATE/hang"
  worker_bg
  wait_for "$STATE/ssh.pid"
  kill -"$signal" "$worker"
  wait "$worker" || fail "worker exited $?: $(cat "$STATE/worker.out")"
  out="$(cat "$STATE/worker.out")"
  [[ "$out" == "$token: unknown (its worker stopped before it recorded a result)" ]] || fail "worker said: $out"
  [[ ! -s "$STATE/worker.err" ]] || fail "on stderr: $(cat "$STATE/worker.err")"
  gone "$(cat "$STATE/ssh.pid")" && gone "$(cat "$STATE/helper.pid")" || fail "the push's process group lives on"
  result "$token" | jq -e --arg h "$(git -C "$WT" rev-parse HEAD)" '.outcome == "unknown" and .step == "push" and .commit == $h' >/dev/null \
    || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && -z "$(ref "$(card "$token" | jq -r .land.ciRef)")" ]] || fail "something was pushed"
  one_result
}

lc_int_during_push() { lc_term_during_push INT; }
lc_hup_during_push() { lc_term_during_push HUP; }

# A trunk lock that cannot be opened is a fault of the worker's own: one result, unknown,
# and nothing reaches the trunk.
lc_lock_unopenable() {
  local token base out lock
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  lock="$XDG_STATE_HOME/bercail/land/$(git -C "$WT" rev-parse --path-format=absolute --git-common-dir | sha256sum | cut -c1-16).lock"
  mkdir -p "$lock"
  watch_result
  out="$(run_worker 2>/dev/null)" || fail "worker: $out"
  [[ "$out" == "$token: unknown (its worker stopped before it recorded a result)" ]] || fail "worker said: $out"
  result "$token" | jq -e '.outcome == "unknown" and .step == "trunk"' >/dev/null || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved"
  one_result
}

# Without git's common directory there is no lock shared by the worktrees.
lc_lock_no_dir() {
  local base token out land="$XDG_STATE_HOME/bercail/land"
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  cat >"$FAKE/git" <<'SH'
#!/bin/sh
if [ "$3 $4 $5" = 'rev-parse --path-format=absolute --git-common-dir' ] &&
    grep -q 'Z trunk ' "$XDG_STATE_HOME/bercail/land/Q1-1.log" 2>/dev/null; then
  : >"$STATE/no-common-dir"
  exit 1
fi
exec "$BATS_TEST_TMPDIR/tools/git" "$@"
SH
  chmod +x "$FAKE/git"
  watch_result
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ -f "$STATE/no-common-dir" ]] || fail "no git failure at the trunk step"
  [[ "$out" == "$token: unknown (could not read the common git directory for the trunk lock)" ]] || fail "worker said: $out"
  result "$token" | jq -e '.outcome == "unknown" and .step == "trunk"' >/dev/null || fail "result: $(result "$token")"
  ! compgen -G "$land/*.lock" >/dev/null || fail "locked without a common directory: $(ls "$land")"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved"
  one_result
}

# A killed orphan may await reaping by the runner's init.
gone() {
  local i
  for i in $(seq 40); do
    kill -0 "$1" 2>/dev/null || return 0
    grep -q ') Z ' "/proc/$1/stat" 2>/dev/null && return 0
    sleep 0.05
  done
  return 1
}

# A worker SIGTERMed mid-CI-wait: one result, unknown, no trunk push, and gh's
# process group killed too.
lc_term_during_ci() {
  local token base out worker helper
  base="$(trunk)"
  export BERCAIL_LAND_TIMEOUT=600
  echo "7 in_progress -" >"$STATE/ci"
  printf '#!/bin/sh\nsleep 60 >/dev/null 2>&1 &\necho $! >"%s/helper.pid"\nwait\n' "$STATE" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  token="$(ask)"
  pick "$token" >/dev/null
  worker_bg
  wait_for "$STATE/helper.pid"
  helper="$(cat "$STATE/helper.pid")"
  kill -TERM "$worker"
  wait "$worker" || fail "worker exited $?: $(cat "$STATE/worker.out")"
  out="$(cat "$STATE/worker.out")"
  [[ "$out" == "$token: unknown (its worker stopped before it recorded a result)" && ! -s "$STATE/worker.err" ]] \
    || fail "worker said: $out$(cat "$STATE/worker.err")"
  gone "$helper" || fail "gh's helper $helper lives on"
  result "$token" | jq -e '.outcome == "unknown" and .step == "ci"' >/dev/null || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && "$(ref "$(card "$token" | jq -r .land.ciRef)")" == "$(git -C "$WT" rev-parse HEAD)" ]] \
    || fail "the trunk moved, or the CI branch is not the commit"
  one_result
}

# A worker SIGKILLed mid-CI-wait records nothing; the sweep finds it gone and records unknown.
lc_kill_worker() {
  local token base worker rc=0
  base="$(trunk)"
  export BERCAIL_LAND_TIMEOUT=600 BERCAIL_LAND_POLL=0.2
  echo "7 in_progress -" >"$STATE/ci"
  printf '#!/bin/sh\necho ready >"%s/at-ci"\n' "$STATE" >"$STATE/on-ci"
  chmod +x "$STATE/on-ci"
  token="$(ask)"
  pick "$token" >/dev/null
  worker_bg
  wait_for "$STATE/at-ci"
  kill -KILL "$worker"
  wait "$worker" || rc=$?
  [[ "$rc" == 137 && ! -e "$STATE/finish" ]] || fail "worker exited $rc, ledger calls: $(cat "$STATE/finish")"
  [[ "$(result "$token")" == null && -z "$(events)" ]] || fail "a result: $(result "$token")"
  # hc knows no terminal land-q1-1: the claimed worker is gone.
  question expire | jq -e --arg t "$token" '. == ["\($t) unknown", "\($t) told"]' >/dev/null || fail "the sweep: $(question expire)"
  events | jq -e '.outcome == "unknown" and .step == "ci" and (.why | startswith("its worker land-q1-1 ended"))' >/dev/null \
    || fail "event: $(events)"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved"
}

# Kill only the worker. The push must still exclude a second landing until its
# own deadline stops it. Shorten only the trunk push's real timeout(1).
lc_kill_during_trunk() {
  local token worker lock push rc=0 contention=0 helper monitor i
  [[ "${1:-}" != helper ]] || : >"$STATE/linger"
  echo '7 completed success' >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  lock="$XDG_STATE_HOME/bercail/land/$(git -C "$WT" rev-parse --path-format=absolute --git-common-dir | sha256sum | cut -c1-16).lock"
  cat >"$FAKE/timeout" <<'SH'
#!/bin/sh
for last; do :; done
case "$1 $2 $3 $last" in
  '-k 10 300 '*:refs/heads/master)
    shift 3
    exec "$BATS_TEST_TMPDIR/tools/timeout" -k 10 3 "$@" ;;
esac
exec "$BATS_TEST_TMPDIR/tools/timeout" "$@"
SH
  cat >"$FAKE/git" <<'SH'
#!/bin/sh
for last; do :; done
case "$3 $last" in
  'push '*:refs/heads/master)
    if [ -f "$STATE/linger" ]; then
      echo "$PPID" >"$STATE/monitor.pid"
      sh -c 'trap "echo term >\"$STATE/term\"; exec sleep 12" TERM; echo $$ >"$STATE/helper.pid"; sleep 15' &
    fi
    echo $$ >"$STATE/push.pid"
    exec sleep 15 ;;
esac
exec "$BATS_TEST_TMPDIR/tools/git" "$@"
SH
  chmod +x "$FAKE/timeout" "$FAKE/git"
  worker_bg
  wait_for "$STATE/push.pid"
  push="$(cat "$STATE/push.pid")"
  kill -KILL "$worker"
  wait "$worker" || rc=$?
  exec 9>>"$lock"
  flock -n 9 || contention=$?
  if [[ -e "$STATE/linger" ]]; then
    # timeout exits with its direct child on TERM. An in-group helper that
    # handled TERM can still act, so it must still exclude another landing.
    for i in {1..120}; do [[ ! -s "$STATE/term" ]] || break; sleep 0.05; done
    helper="$(cat "$STATE/helper.pid")"
    monitor="$(cat "$STATE/monitor.pid")"
    local held=0
    [[ -s "$STATE/term" ]] && gone "$monitor" && gone "$push" || fail "push did not end on TERM"
    flock -n 9 || held=$?
    kill -KILL "$helper" || fail "helper did not outlive timeout"
    gone "$helper" || fail "the helper did not stop"
    [[ "$held" == 1 ]] || fail "lock released while the in-group push helper was still running"
  fi
  if ! flock -w 7 9 || ! gone "$push"; then
    kill -TERM "$push" 2>/dev/null || true
    fail "push or lock outlived its deadline (initial flock status $contention)"
  fi
  [[ "$rc" == 137 && "$contention" == 1 ]] || fail "worker exit $rc, flock status $contention while pushing"
  [[ ! -e "$STATE/finish" ]] || fail "killed worker recorded a result"
}

lc_kill_during_trunk_child() { lc_kill_during_trunk helper; }

# A detached helper started by a successful trunk push may outlive git, but
# must not keep the next landing out of the repo.
lc_push_helper() {
  local token lock out helper status=0 contention=0
  echo '7 completed success' >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  lock="$XDG_STATE_HOME/bercail/land/$(git -C "$WT" rev-parse --path-format=absolute --git-common-dir | sha256sum | cut -c1-16).lock"
  cat >"$FAKE/git" <<'SH'
#!/bin/sh
for last; do :; done
case "$3 $last" in
  'push '*:refs/heads/master)
    setsid -f sh -c 'echo $$ >"$STATE/helper.pid"; exec sleep 90' </dev/null >/dev/null 2>&1 ;;
esac
exec "$BATS_TEST_TMPDIR/tools/git" "$@"
SH
  chmod +x "$FAKE/git"
  out="$(run_worker 2>&1)" || status=$?
  helper="$(cat "$STATE/helper.pid")" || fail "no trunk-push helper: $out"
  exec 9>>"$lock"
  flock -n 9 || contention=$?
  kill -TERM "$helper" || fail "the helper did not outlive the push"
  gone "$helper" || fail "the helper did not stop"
  [[ "$status" == 0 && "$out" == "$token: landed" ]] || fail "worker: $out"
  [[ "$contention" == 0 ]] || fail "detached helper kept the lock after landing (flock status $contention)"
}

# A git commit that a signal ends stops at unknown, and nothing is pushed.
lc_commit_signaled() {
  local token base out
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  printf '#!/bin/sh\nif [ "$3" = commit ]; then kill -TERM $$; fi\nexec %q "$@"\n' "$(command -v git)" >"$FAKE/git"
  chmod +x "$FAKE/git"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: unknown (git commit was killed or ran out of time)" ]] || fail "worker said: $out"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$base" ]] || fail "HEAD moved"
  result "$token" | jq -e '.outcome == "unknown" and .step == "commit" and .commit == null' >/dev/null || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
}

# A git commit a hook refuses stops at refused; one that exits 124, as timeout(1) does
# past its limit, and one that fails after HEAD moved, at unknown. Nothing is pushed.
lc_commit_fails() {
  local token base out real
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  printf '#!/bin/sh\nexit 1\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: refused (git commit exited 1, and nothing was committed (a hook may have refused it; see the log))" ]] \
    || fail "worker said: $out"
  rm "$MAIN/.git/hooks/pre-commit"
  # The worker's git commit, as its time limit ends it; then one that commits and fails.
  real="$(command -v git)"
  printf '#!/bin/sh\nif [ "$3" = commit ] && [ -e "%s/commit-124" ]; then exit 124; fi\nif [ "$3" = commit ] && [ -e "%s/commit-moved" ]; then %q "$@"; exit 1; fi\nexec %q "$@"\n' \
    "$STATE" "$STATE" "$real" "$real" >"$FAKE/git"
  chmod +x "$FAKE/git"
  token="$(ask)" || fail "ask again"
  pick "$token" >/dev/null
  : >"$STATE/commit-124"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  rm "$STATE/commit-124"
  [[ "$out" == "$token: unknown (git commit was killed or ran out of time)" ]] || fail "worker said: $out"
  token="$(ask)" || fail "ask a third time"
  pick "$token" >/dev/null
  : >"$STATE/commit-moved"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  rm "$STATE/commit-moved"
  [[ "$out" == "$token: unknown (git commit exited 1 after HEAD moved)" ]] || fail "worker said: $out"
  result "$token" | jq -e '.step == "commit" and .commit == null' >/dev/null || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
}

# The trunk step waits for the repo's lock, as flock(1) holds it for another landing:
# the trunk that moved meanwhile stops it at behind.
lc_trunk_lock_held() {
  local token base out worker lock moved
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  lock="$XDG_STATE_HOME/bercail/land/$(git -C "$WT" rev-parse --path-format=absolute --git-common-dir | sha256sum | cut -c1-16).lock"
  mkdir -p "${lock%/*}"
  # This shell holds the lock, so even an early exit releases it. Have the
  # worker's flock report actual contention before waiting on the same fd.
  exec 9>>"$lock"
  flock -x 9
  cat >"$FAKE/flock" <<'SH'
#!/bin/sh
real="$BATS_TEST_TMPDIR/tools/flock"
case " $* " in
  *" -w 600 "*)
    for fd; do :; done
    "$real" -n "$fd" || { [ "$?" = 1 ] && echo blocked >"$STATE/blocked"; } ;;
esac
exec "$real" "$@"
SH
  chmod +x "$FAKE/flock"
  worker_bg 9>&-
  wait_for "$STATE/blocked"
  [[ "$(log_steps "$token")" == *$'\nT trunk '* ]] || fail "no trunk step: $(log_steps "$token")"
  kill -0 "$worker" 2>/dev/null || fail "the worker did not wait for the lock: $(cat "$STATE/worker.out")"
  [[ "$(trunk)" == "$base" ]] || fail "the trunk moved under another's lock"
  # Meanwhile the other landing moves the trunk, then lets go.
  moved="$(git --git-dir="$ORIGIN" commit-tree -p master -m "someone else" "master^{tree}")"
  git --git-dir="$ORIGIN" update-ref refs/heads/master "$moved"
  exec 9>&-
  wait "$worker" || fail "worker exited $?"
  out="$(cat "$STATE/worker.out")"
  [[ "$out" == "$token: behind (master is now ${moved:0:12} on the remote, not ${base:0:12})" && ! -s "$STATE/worker.err" ]] \
    || fail "worker said: $out$(cat "$STATE/worker.err")"
  [[ "$(trunk)" == "$moved" ]] || fail "the trunk is not the other landing's"
}

# A ledger that refuses a step stops the chain at unknown before that step's effect.
lc_ledger_refuses_step() {
  local token base out sha
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  ledger_node <<'SH'
if [ "$2" = land-step ] && [ "$4" = push ]; then
  echo '{"accepted":false,"reason":"refused here"}'
  exit 0
fi
SH
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: unknown (the ledger refused its push step)" ]] || fail "worker said: $out"
  sha="$(git -C "$WT" rev-parse HEAD)"
  result "$token" | jq -e --arg h "$sha" '.outcome == "unknown" and .step == "commit" and .commit == $h' >/dev/null \
    || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
  [[ "$(log_steps "$token")" == "T check "$'\n'"T commit tree $(card "$token" | jq -r '.target.stagedTree[0:12]') on ${base:0:12}"$'\n'"T push ${sha:0:12} to $(card "$token" | jq -r '.land.ciRef | ltrimstr("refs/heads/")')"$'\n'"T unknown the ledger refused its push step" ]] \
    || fail "log: $(log_steps "$token")"
}

# Damage only get: the ledger still checks the real card with its one required workflow.
lc_damaged_card() {
  local token base out
  base="$(trunk)"
  token="$(ask)"
  pick "$token" >/dev/null
  ledger_node <<'SH'
if [ "$2" = get ]; then
  "$FAKE/real-node" "$@" | jq '.land.requiredCi = []'
  exit
fi
SH
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: unknown (its card could not be read)" ]] || fail "worker said: $out"
  result "$token" | jq -e '.outcome == "unknown" and .step == null and .commit == null' >/dev/null || fail "result: $(result "$token")"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$base" ]] || fail "HEAD moved"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
}

# A guard that cannot decide, that asks, or that pins other facts refuses the push before
# anything is pushed; the desk is put back for the next card each time.
lc_guard_refuses() {
  local token base out
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  printf '#!/bin/sh\ncat >/dev/null\necho "guard: cannot read the policy" >&2\nexit 1\n' >"$STATE/guard"
  chmod +x "$STATE/guard"
  token="$(ask)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: refused (the branch push: the guard could not decide on it)" ]] || fail "worker said: $out"
  grep -qx "guard: cannot read the policy" "$XDG_STATE_HOME/bercail/land/${token/@/-}.log" || fail "the guard's error is not in the log"
  git -C "$WT" reset -q --soft HEAD~1
  printf '#!/bin/sh\ncat >/dev/null\necho '"'"'{"action":"ask","reason":"a person decides"}'"'"'\n' >"$STATE/guard"
  token="$(ask)" || fail "ask again"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: refused (the branch push: the guard says ask, not allow: a person decides)" ]] || fail "worker said: $out"
  git -C "$WT" reset -q --soft HEAD~1
  printf '#!/bin/sh\ncat >/dev/null\necho '"'"'{"action":"allow","facts":{"kind":"push","url":"elsewhere"}}'"'"'\n' >"$STATE/guard"
  token="$(ask)" || fail "ask a third time"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: refused (the branch push: the guard pins it to other facts: {\"kind\":\"push\",\"url\":\"elsewhere\"})" ]] \
    || fail "worker said: $out"
  result "$token" | jq -e '.step == "push"' >/dev/null || fail "result: $(result "$token")"
  [[ "$(trunk)" == "$base" && "$(git --git-dir="$ORIGIN" for-each-ref | wc -l)" == 1 ]] || fail "something was pushed"
}

# The log holds each step the ledger took and the result, in order, and gh, bd and hc
# were asked exactly this.
lc_log_and_argv() {
  local token base out sha ci_ref tree
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  token="$(ask)"
  pick "$token" >/dev/null
  ci_ref="$(card "$token" | jq -r .land.ciRef)"
  tree="$(card "$token" | jq -r .target.stagedTree)"
  : >"$LOG"
  # Inherited git addressing must be gone already at the claim, and the
  # worker must leave the desk's directory before cleanup removes it.
  ledger_node <<'SH'
if [ "$2" = land-claim ]; then
  env | grep -E '^GIT_(DIR=|WORK_TREE=|INDEX_FILE=|COMMON_DIR=|OBJECT_DIRECTORY=|NAMESPACE=|ALTERNATE_OBJECT_DIRECTORIES=|CONFIG|TERMINAL_PROMPT=)' >"$STATE/git-env"
fi
if [ "$2" = land-step ] && [ "$4" = check ]; then pwd >"$STATE/cwd"; fi
SH
  out="$(cd "$WT" && GIT_DIR=bad GIT_WORK_TREE=bad GIT_INDEX_FILE=bad GIT_COMMON_DIR=bad GIT_OBJECT_DIRECTORY=bad \
    GIT_NAMESPACE=bad GIT_ALTERNATE_OBJECT_DIRECTORIES=bad GIT_CONFIG_COUNT=bad GIT_CONFIG_GLOBAL=bad GIT_TERMINAL_PROMPT=1 \
    BEADS_ACTOR=desk BD_ALLOW_MIGRATE=1 BD_ALLOW_REMOTE_MIGRATE=1 BD_OTHER='' \
    run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  [[ "$(cat "$STATE/git-env")" == GIT_TERMINAL_PROMPT=0 ]] || fail "git environment at claim: $(cat "$STATE/git-env")"
  [[ "$(cat "$STATE/cwd")" == / ]] || fail "worker still in $(cat "$STATE/cwd")"
  # After cleanup, the worker reads the job and closes it as the desk, without inherited BD_*.
  [[ "$(tail -n 2 "$STATE/bd-env")" == "show desk 32768 500ms []
close desk 32768 unset []" ]] || fail "bd environment: $(tail -n 2 "$STATE/bd-env")"
  sha="$(trunk)"
  [[ "$(log_steps "$token")" == "T check "$'\n'"T commit tree ${tree:0:12} on ${base:0:12}
T push ${sha:0:12} to ${ci_ref#refs/heads/}
T ci waiting for CI (0 of 1 runs passed)
T trunk ${sha:0:12} to master
T cleanup ${ci_ref#refs/heads/}
T cleanup $WT
T sync $MAIN
T close app-1
T landed " ]] || fail "log: $(log_steps "$token")"
  # The ledger reads the desk, then land proof independently reads its stack.
  local facts="bd show app-1 --json
bd show app-1 --json
gh workflow list --repo o/app --json id,path --limit 1000"
  [[ "$(grep -E '^(gh|bd) ' "$LOG")" == "$facts
$facts
$facts
gh api repos/o/app/actions/runs?per_page=100
gh run list --repo o/app --commit $sha --branch ${ci_ref#refs/heads/} --event push --json databaseId,workflowDatabaseId,headBranch,headSha,attempt,status,conclusion --limit 100
gh api repos/o/app/actions/runs?per_page=100
gh run list --repo o/app --commit $sha --branch ${ci_ref#refs/heads/} --event push --json databaseId,workflowDatabaseId,headBranch,headSha,attempt,status,conclusion --limit 100
$facts
$facts
bd show app-1 --json --readonly
bd show app-1 --json
bd close app-1 --reason Landed on master as $sha from land card $token" ]] || fail "argv: $(grep -E '^(gh|bd) ' "$LOG")"
}

# A Ctrl-C while land ask stamps a flattened merge puts the merge back, asks nothing, and
# exits 130.
lc_ask_interrupted_stamp() {
  local c1 moved tree gd desc real rc out
  merging_desk
  real="$(command -v git)"
  # The first git after the flatten's reset is a Ctrl-C to land's whole process group.
  cat >"$FAKE/git" <<SH
#!/bin/sh
if [ -e "$STATE/flattened" ] && [ ! -e "$STATE/fired" ]; then : >"$STATE/fired"; kill -INT 0; sleep 5; fi
case " \$* " in *" reset -q --soft "*) [ ! -e "$STATE/arm" ] || : >"$STATE/flattened" ;; esac
exec "$real" "\$@"
SH
  chmod +x "$FAKE/git"
  : >"$STATE/arm"
  rc=0
  out="$(setsid -w "$BERCAIL" land ask "$WT" 2>&1)" || rc=$?
  [[ -e "$STATE/fired" ]] || fail "no Ctrl-C was sent: $out"
  [[ "$rc" == 130 && -z "$out" ]] || fail "exited $rc: $out"
  rm "$STATE/arm"
  merge_as_it_was
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a card"
}

# A Ctrl-C to land alone while the ledger puts the card up: the card stands, land says so,
# then exits 130.
lc_ask_interrupted_create() {
  local rc out token
  ledger_node <<'SH'
if [ "$2" = land-create ]; then kill -INT "$PPID"; fi
SH
  rc=0
  out="$("$BERCAIL" land ask "$WT" 2>&1)" || rc=$?
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")" || fail "no card said: $out"
  [[ "$rc" == 130 && "$out" == "$token is up on the Decisions panel: Ship it or Not yet. No LGTM needed. Its pick runs the rest, and the result comes to you as one land event." ]] \
    || fail "exited $rc: $out"
  [[ "$(card "$token" | jq -r .status)" == pending ]] || fail "card: $(card "$token")"
}

# The trail cases (step 8): tests/land_card.bash's trail_setup, a
# desk on pay for trail:7 in a repo whose backend is entire.

# The trail as the stand-in entire keeps it.
trail_json() { jq -c "${1:-.}" "$STATE/entire.json"; }
# The argv entire and the ledger's job merge got.
entire_calls() { grep "^entire $1" "$LOG" || true; }

# landed, plain: one commit on the trunk's tip, the branch pushed and linked with
# auto-merge off, gates read at that commit, job merge run once, the desk gone,
# main fast-forwarded, no bd close, one event naming the change
lc_trail_plain() {
  local base token out sha
  trail_setup
  base="$(trunk)"
  out="$("$BERCAIL" land ask "$WT")" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  card "$token" | jq -e '.land.profile == "trail" and .land.ciRef == null and .land.requiredCi == []
    and .land.trail == {id: "trail:7", trailId: "01TRAIL7", url: "https://entire.io/gh/o/-/trails/7", change: null, gates: null}' \
    >/dev/null || fail "card: $(card "$token" | jq -c .land)"
  [[ "$(card "$token" | jq -r .brief)" == *"Link pay to trail:7 (https://entire.io/gh/o/-/trails/7) as a change into master, with auto-merge off."* ]] \
    || fail "brief: $(card "$token" | jq -r .brief)"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out $(cat "$XDG_STATE_HOME/bercail/land/Q1-1.log")"
  sha="$(card "$token" | jq -r .landing.result.commit)"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$sha")" == "$sha $base" ]] || fail "not one commit on $base"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "$sha^{tree}")" == "$(card "$token" | jq -r .target.stagedTree)" ]] || fail "tree"
  [[ "$(ref refs/heads/pay)" == "$sha" && "$(trunk)" == "$sha" ]] || fail "branch $(ref refs/heads/pay), trunk $(trunk)"
  [[ "$(entire_calls 'trail link')" == "entire trail link 7 --no-auto-merge --branch pay --base master --json" ]] \
    || fail "link: $(entire_calls 'trail link')"
  [[ "$(entire_calls 'trail merge')" == "entire trail merge app/1 --json" ]] || fail "merge: $(entire_calls 'trail merge')"
  trail_json '.phase == "complete" and .changes[0].status == "merged"' | grep -x true >/dev/null || fail "trail: $(trail_json)"
  ! grep -q '^bd close' "$LOG" || fail "bd close ran"
  [[ ! -e "$WT" ]] || fail "the worktree stays"
  [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$sha" ]] || fail "main is not fast-forwarded"
  card "$token" | jq -e '.landing.result | .outcome == "landed" and .step == "sync" and .warnings == []' >/dev/null \
    || fail "result: $(card "$token" | jq -c .landing)"
  card "$token" | jq -e '[.landing.steps[].step] | unique == (["check", "commit", "push", "link", "gates", "merge", "cleanup", "sync"] | unique)' \
    >/dev/null || fail "steps: $(card "$token" | jq -c '[.landing.steps[] | [.step, .detail]]')"
  events | jq -e --arg sha "$sha" '.issue == "trail:7" and .change == "app/1" and .outcome == "landed" and .commit == $sha' \
    >/dev/null || fail "event: $(events)"
  [[ "$(events | jq -s length)" == 1 ]] || fail "events: $(events)"
  # None of a direct card's effects: no CI branch, no gh, no trunk push of its own.
  [[ -z "$(git --git-dir="$ORIGIN" for-each-ref refs/heads/bercail-land)" ]] && ! grep -q '^gh ' "$LOG" \
    || fail "a direct card's effect ran: $(grep '^gh ' "$LOG")"
}

# A commit on origin's BRANCH (master by default) on top of its tip, with FILE changed.
remote_commit() {
  local branch="${1:-master}" file="${2:-moved.txt}" tip blob tree
  tip="$(git --git-dir="$ORIGIN" rev-parse "refs/heads/$branch")"
  blob="$(printf '%s\n' "$branch moved" | git --git-dir="$ORIGIN" hash-object -w --stdin)"
  tree="$( (git --git-dir="$ORIGIN" ls-tree "$tip" | grep -v "	$file$"; printf '100644 blob %s\t%s\n' "$blob" "$file") \
    | git --git-dir="$ORIGIN" mktree)"
  git --git-dir="$ORIGIN" update-ref "refs/heads/$branch" "$(git --git-dir="$ORIGIN" commit-tree -p "$tip" -m moved "$tree")"
}

# The chain of a picked card ends: the worker's line.
trail_run() {
  local token
  token="$(ask)" || fail "ask: $("$BERCAIL" land ask "$WT" 2>&1)"
  pick "$token" | jq -e .accepted >/dev/null || fail "pick"
  run_worker 2>&1 || fail "worker"
}

# An open change of this repo on pay already linked into BASE (master), auto-merge off.
linked() {
  jq --arg base "${1:-master}" '.changes += [{repository: "app", repositoryId: "R1", number: 1, branch: "pay",
    base: $base, status: "open", url: "https://entire.io/gh/o/app/trails/1", autoMerge: {enabled: false}}]' \
    "$STATE/entire.json" >"$STATE/entire.tmp" && mv "$STATE/entire.tmp" "$STATE/entire.json"
}

# A chain that stops at its gates with OUTCOME and a why that matches WHY: nothing
# merged, the trunk where SETUP left it, the commit pushed to pay.
trail_gate_stop() {
  local outcome="$1" want="Q1@1: $1 ($2)" out sha
  out="$(trail_run)"
  # WHY is a glob.
  # shellcheck disable=SC2053
  [[ "$out" == $want ]] || fail "worker said: $out"
  [[ -z "$(entire_calls 'trail merge')" ]] || fail "job merge ran: $(entire_calls 'trail merge')"
  sha="$(card Q1@1 | jq -r .landing.result.commit)"
  [[ "$(ref refs/heads/pay)" == "$sha" || "$outcome" == changed ]] || fail "pay is $(ref refs/heads/pay), not $sha"
  ! git --git-dir="$ORIGIN" merge-base --is-ancestor "$sha" master || fail "the trunk holds $sha"
  events | jq -e --arg o "$outcome" '.outcome == $o and .issue == "trail:7"' >/dev/null || fail "event: $(events)"
}

# ci-failed for a failed blocking gate
lc_trail_gate_failed() {
  trail_setup
  jq '.[0].status = "failed"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  trail_gate_stop ci-failed "rwx failed on app/1"
  card Q1@1 | jq -e '.landing.result.step == "gates"' >/dev/null || fail "$(card Q1@1 | jq -c .landing.result)"
}

# behind for a conflict with the trunk
lc_trail_gate_conflict() {
  trail_setup
  printf '.changes |= map(if .mergeability then .mergeability.conflict_status = "conflict" else . end)\n' >"$STATE/show.jq"
  trail_gate_stop behind "app/1 conflicts with master (conflict)"
}

# behind for a trunk that moves during the gates
lc_trail_gate_trunk_moves() {
  trail_setup
  printf '#!/bin/sh\n[ -e "%s/armed" ] && [ ! -e "%s/fired" ] || exit 0\n: >"%s/fired"\n. "%s/moves"\n' \
    "$STATE" "$STATE" "$STATE" "$STATE" >"$STATE/on-show"
  printf 'ORIGIN=%q\n%s\nremote_commit master\n' "$ORIGIN" "$(declare -f remote_commit)" >"$STATE/moves"
  chmod +x "$STATE/on-show"
  ledger_node <<SH
[ "\$2" != land-step ] || [ "\$4" != link ] || : >"$STATE/armed"
SH
  trail_gate_stop behind "master is now * on the remote, not *"
}

# changed for another head on the branch
lc_trail_gate_other_head() {
  trail_setup
  printf '#!/bin/sh\n[ -e "%s/armed" ] && [ ! -e "%s/fired" ] || exit 0\n: >"%s/fired"\n. "%s/moves"\n' \
    "$STATE" "$STATE" "$STATE" "$STATE" >"$STATE/on-show"
  printf 'ORIGIN=%q\n%s\nremote_commit pay other.txt\n' "$ORIGIN" "$(declare -f remote_commit)" >"$STATE/moves"
  chmod +x "$STATE/on-show"
  ledger_node <<SH
[ "\$2" != land-step ] || [ "\$4" != link ] || : >"$STATE/armed"
SH
  trail_gate_stop changed "pay is now * on the remote, not *"
}

# changed for another gate set than the card pinned
lc_trail_gate_other_set() {
  trail_setup
  linked
  # Until the pick, Entire shows rwx alone as blocking; then approvals too.
  printf '.changes |= map(if .mergeability and .status == "open" then .mergeability.gates += [{gate_key: "approvals",
    gate_type: "approvals", gate_definition_id: null, blocking: true, status: "passed"}] else . end)\n' >"$STATE/show.jq.on"
  printf '#!/bin/sh\n[ ! -e "%s/armed" ] || cp "%s/show.jq.on" "%s/show.jq"\n' "$STATE" "$STATE" "$STATE" >"$STATE/on-show"
  chmod +x "$STATE/on-show"
  ledger_node <<SH
[ "\$2" != land-claim ] || : >"$STATE/armed"
SH
  trail_gate_stop changed "app/1's blocking gates are now approvals, rwx"
  card Q1@1 | jq -e '.land.trail.gates == [{key: "rwx", type: "plugin", definition: "gd-rwx"}]' >/dev/null \
    || fail "pinned: $(card Q1@1 | jq -c .land.trail)"
}

# ci-timeout for a gate with no evaluation, naming it
lc_trail_gate_pending() {
  trail_setup
  jq '.[0].status = "pending"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  trail_gate_stop ci-timeout "rwx is pending, not passed at *"
}

# ci-timeout for a gate evaluated at another commit, naming it
lc_trail_gate_other_sha() {
  trail_setup
  printf '.changes |= map(if .mergeability then .mergeability.gates[0].evaluated_at_sha = "%s" else . end)\n' \
    "$(printf 'f%.0s' {1..40})" >"$STATE/show.jq"
  trail_gate_stop ci-timeout "rwx was evaluated at ffffffffffff, not passed at *"
}

# refused when the only CI gates are skipped as disabled
lc_trail_gate_disabled() {
  trail_setup
  jq '.[0] += {status: "skipped", state: "disabled"}' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  trail_gate_stop refused "app/1's only CI gates are skipped as disabled, so nothing checked *"
}

# the head moves while the guard decides on the merge: the last gates read, right
# before job merge, sees it, changed, and job merge never ran
lc_trail_head_moves_before_merge() {
  trail_setup
  # The guard decides the merge, then the branch moves.
  cat >"$STATE/guard" <<SH
#!/usr/bin/env bash
input="\$(cat)"
out="\$(printf '%s\n' "\$input" | "$ROOT/bin/bercail" guard decide)" || exit
printf '%s\n' "\$out"
if [[ "\$input" == *"job merge"* ]]; then
  ORIGIN=$(printf %q "$ORIGIN")
  $(declare -f remote_commit)
  remote_commit pay late.txt
fi
SH
  chmod +x "$STATE/guard"
  trail_gate_stop changed "on the read right before the merge: pay is now * on the remote, not *"
  card Q1@1 | jq -e '.landing.result.step == "merge"' >/dev/null || fail "$(card Q1@1 | jq -c .landing.result)"
}

# a stand-in merge that merges another head: unknown, with both heads
lc_trail_merge_other_head() {
  local out sha main
  trail_setup
  main="$(git -C "$MAIN" rev-parse HEAD)"
  printf 'ORIGIN=%q\n%s\n' "$ORIGIN" "$(declare -f remote_commit)" >"$STATE/moves"
  # Another head: one on the trunk's tip without the chain's commit, or (contains) one more
  # commit on top of it; or (base-tree) the chain's own head, merged with the trunk's tree.
  case "${1:-}" in
    contains) printf 'remote_commit pay other.txt\n' >>"$STATE/moves" ;;
    base-tree) echo base-tree >"$STATE/merge-commit" ;;
    *) printf 'git --git-dir="$ORIGIN" update-ref refs/heads/pay master\nremote_commit pay other.txt\n' >>"$STATE/moves" ;;
  esac
  printf '#!/bin/sh\n. "%s/moves"\n' "$STATE" >"$STATE/on-merge"
  chmod +x "$STATE/on-merge"
  out="$(trail_run)"
  sha="$(card Q1@1 | jq -r .landing.result.commit)"
  [[ "$out" == "Q1@1: unknown (bercail job merge exited 0: app/1 reads merged at no head, and master on the remote is $(trunk | cut -c1-12), not the chain's ${sha:0:12} nor its merge onto $(card Q1@1 | jq -r .target.base | cut -c1-12) with tree $(card Q1@1 | jq -r .target.stagedTree | cut -c1-12))" ]] \
    || fail "worker said: $out"
  [[ -z "${1:-}" ]] || git --git-dir="$ORIGIN" merge-base --is-ancestor "$sha" master || fail "the trunk does not hold $sha"
  [[ "${1:-}" != base-tree || "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 master | cut -d' ' -f2-)" == "$(card Q1@1 | jq -r .target.base) $sha" ]] \
    || fail "not a merge of the base and $sha"
  [[ "$(entire_calls 'trail merge')" == "entire trail merge app/1 --json" ]] || fail "merge: $(entire_calls 'trail merge')"
  # Nothing cleaned up or synced.
  [[ -d "$WT" ]] && ! grep -qx 'hc kill t7' "$LOG" && [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$main" ]] \
    || fail "cleaned up or synced: $(grep '^hc' "$LOG")"
  card Q1@1 | jq -e '.landing.result.step == "merge"' >/dev/null || fail "$(card Q1@1 | jq -c .landing.result)"
}

# a stand-in merge of a head that holds the chain's commit and one more: unknown, nothing
# cleaned up
lc_trail_merge_newer_head() {
  lc_trail_merge_other_head contains
}

# a stand-in merge commit of the base and the chain's commit with the base's tree: unknown,
# nothing cleaned up
lc_trail_merge_base_tree() {
  lc_trail_merge_other_head base-tree
}

# a merge commit of the base and the chain's commit with its tree lands
lc_trail_merge_commit() {
  local out sha
  trail_setup
  echo merged >"$STATE/merge-commit"
  out="$(trail_run)"
  [[ "$out" == "Q1@1: landed" ]] || fail "worker said: $out"
  sha="$(card Q1@1 | jq -r .landing.result.commit)"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 master | cut -d' ' -f2-)" == "$(card Q1@1 | jq -r .target.base) $sha" ]] \
    || fail "not a merge commit: $(git --git-dir="$ORIGIN" rev-list --parents -n 1 master)"
  [[ "$(git -C "$MAIN" rev-parse HEAD)" == "$(trunk)" && ! -e "$WT" ]] || fail "not synced or cleaned up"
}

# a policy that changes after the gates pass stops the chain at changed before job merge
lc_trail_policy_drift() {
  local out
  trail_setup
  ledger_node <<SH
[ "\$2" != land-step ] || [ "\$4" != merge ] || printf 'push = "ask"\nintegrate = "pr"\n' >"$MAIN/.bercail/policy.toml"
SH
  out="$(trail_run)"
  [[ "$out" == "Q1@1: changed ("*"policy changed"*")" ]] || fail "worker said: $out"
  [[ -z "$(entire_calls 'trail merge')" ]] || fail "job merge ran"
  card Q1@1 | jq -e '.landing.result.step == "merge"' >/dev/null || fail "$(card Q1@1 | jq -c .landing.result)"
  [[ -d "$WT" ]] || fail "the worktree went"
}

# a policy that changes during the gates read after the guard's answer on the merge: changed,
# and job merge never runs
lc_trail_policy_drift_last_read() {
  local out
  trail_setup
  cat >"$STATE/guard" <<SH
#!/usr/bin/env bash
in="\$(cat)"
out="\$(printf '%s\\n' "\$in" | "$ROOT/bin/bercail" guard decide)"
rc=\$?
[[ "\$in" != *"job merge"* ]] || : >"$STATE/merge-decided"
printf '%s\\n' "\$out"
exit "\$rc"
SH
  chmod +x "$STATE/guard"
  printf '#!/bin/sh\n[ ! -e "%s/merge-decided" ] || printf '"'"'push = "ask"\\nintegrate = "pr"\\n'"'"' >"%s/.bercail/policy.toml"\n' \
    "$STATE" "$MAIN" >"$STATE/on-show"
  chmod +x "$STATE/on-show"
  out="$(trail_run)"
  [[ -e "$STATE/merge-decided" ]] || fail "the guard never decided on the merge"
  [[ "$out" == "Q1@1: changed ("*"policy changed"*")" ]] || fail "worker said: $out"
  [[ -z "$(entire_calls 'trail merge')" ]] || fail "job merge ran"
  card Q1@1 | jq -e '.landing.result.step == "merge"' >/dev/null || fail "$(card Q1@1 | jq -c .landing.result)"
  [[ -d "$WT" ]] || fail "the worktree went"
}

# another open change on the trail: landed, with a warning naming it, and the trail open
lc_trail_other_open_change() {
  local out
  trail_setup
  jq '.changes += [{repository: "app", repositoryId: "R1", number: 9, branch: "other", base: "master", status: "open",
    url: "https://entire.io/gh/o/app/trails/9", autoMerge: {enabled: false}}]' "$STATE/entire.json" >"$STATE/e.tmp" \
    && mv "$STATE/e.tmp" "$STATE/entire.json"
  out="$(trail_run)"
  [[ "$out" == "Q1@1: landed" ]] || fail "worker said: $out"
  card Q1@1 | jq -e '.landing.result.warnings == ["trail:7 stays open for app/9"]' >/dev/null \
    || fail "warnings: $(card Q1@1 | jq -c .landing.result.warnings)"
  [[ "$(entire_calls 'trail merge')" == "entire trail merge app/10 --json" ]] || fail "merge: $(entire_calls 'trail merge')"
  trail_json '.phase' | grep -x '"active"' >/dev/null || fail "trail: $(trail_json)"
  [[ ! -e "$WT" ]] || fail "the worktree stays"
}

# landed, follow-up: card 1 stops at ci-failed with its commit on pay, and the desk adds
# its fix on top; card 2's commit has that one commit as its parent. A card for another
# branch vouches for no commit of pay's.
lc_trail_follow_up() {
  local out first second file="$SHEP/questions.json"
  trail_setup
  jq '.[0].status = "failed"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  out="$(trail_run)"
  [[ "$out" == "Q1@1: ci-failed ("* ]] || fail "first worker said: $out"
  first="$(card Q1@1 | jq -r .landing.result.commit)"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$first" && "$(ref refs/heads/pay)" == "$first" ]] || fail "first commit"
  jq '.[0].status = "passed"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  printf 'fix\n' >>"$WT/pay.txt"
  git -C "$WT" add pay.txt
  described "$WT" "pay: fix it"
  cp "$file" "$STATE/questions.json"
  jq '.questions[0].target.branch = "refs/heads/other" | .questions[0].land.handoffBranch = "other"' "$STATE/questions.json" >"$file"
  out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked on another branch's card: $out"
  [[ "$out" == *"${first:0:12} on pay is no commit an earlier land card made for it"* ]] || fail "other branch: $out"
  cp "$STATE/questions.json" "$file"
  out="$(trail_run)"
  [[ "$out" == "Q2@1: landed" ]] || fail "second worker said: $out"
  second="$(card Q2@1 | jq -r .landing.result.commit)"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$second")" == "$second $first" ]] || fail "not one commit on $first"
  [[ "$(trunk)" == "$second" ]] || fail "trunk $(trunk)"
  card Q2@1 | jq -e '.land.trail.change == "app/1" and .land.trail.gates == [{key: "rwx", type: "plugin", definition: "gd-rwx"}]
    and ([.landing.steps[] | select(.step == "link") | .detail] == ["already linked as app/1"])' >/dev/null \
    || fail "card: $(card Q2@1 | jq -c '[.land.trail, .landing.steps]')"
  [[ "$(entire_calls 'trail link' | wc -l)" == 1 ]] || fail "linked again: $(entire_calls 'trail link')"
}

# landed, merged-in: the trunk moved past card 1's commit on pay, and the desk merges its tip
# in by hand. Card 2 commits the merge, HEAD then MERGE_HEAD, of the staged tree; the earlier
# commit stays as it was, the push is not forced, and the brief's diff is the hand
# resolution against git's own merge, its conflict markers included.
lc_trail_merged_in() {
  local out first second moved brief
  trail_setup
  jq '.[0].status = "failed"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  out="$(trail_run)"
  [[ "$out" == "Q1@1: ci-failed ("* ]] || fail "first worker said: $out"
  first="$(card Q1@1 | jq -r .landing.result.commit)"
  jq '.[0].status = "passed"' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  remote_commit master moved.txt
  remote_commit master pay.txt
  moved="$(trunk)"
  git -C "$WT" fetch -q origin
  ! git -C "$WT" merge -q --no-commit origin/master >/dev/null 2>&1 || fail "the merge did not conflict"
  printf 'pay\nmaster moved\n' >"$WT/pay.txt"
  git -C "$WT" add pay.txt
  described "$WT" "Merge master into pay"
  out="$("$BERCAIL" land ask "$WT")" || fail "ask: $out"
  card Q2@1 | jq -e --arg h "$first" --arg m "$moved" '.target.head == $h and .target.mergeHead == $m' >/dev/null \
    || fail "target: $(card Q2@1 | jq -c .target)"
  brief="$(card Q2@1 | jq -r .brief)"
  [[ "$brief" == *"Already on pay, each from an earlier land card: ${first:0:12}."* \
    && "$brief" == *"What the desk wrote in the merge, "*" lines against git's own merge of HEAD and master (its conflict markers included):"* \
    && "$brief" == *"-<<<<<<< "* && "$brief" == *"pay.txt"* && "$brief" != *"moved.txt"* && "$brief" != *"file.txt"* ]] \
    || fail "brief: $brief"
  pick Q2@1 >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "Q2@1: landed" ]] || fail "second worker said: $out"
  second="$(card Q2@1 | jq -r .landing.result.commit)"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$second")" == "$second $first $moved" ]] || fail "not the merge of HEAD then MERGE_HEAD"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "$second^{tree}")" == "$(card Q2@1 | jq -r .target.stagedTree)" ]] || fail "tree"
  [[ "$(git --git-dir="$ORIGIN" rev-list --parents -n 1 "$first")" == "$first $(card Q1@1 | jq -r .target.head)" ]] || fail "first rewritten"
  grep -qF "${first:0:7}..${second:0:7}" "$XDG_STATE_HOME/bercail/land/Q2-1.log" && ! grep -q 'forced update' "$XDG_STATE_HOME/bercail/land/Q2-1.log" \
    || fail "the push: $(cat "$XDG_STATE_HOME/bercail/land/Q2-1.log")"
  [[ "$(trunk)" == "$second" ]] || fail "trunk $(trunk)"
}

# land ask refuses, with the reason: a change to the policy file; a merge of anything but
# the trunk's tip; an existing link stacked on another base, with auto-merge on, with no
# gates yet or no blocking CI gate; a commit on the branch a declined card asked about,
# committed by hand, which no land card made
lc_trail_ask_refusals() {
  local out first gd
  trail_setup
  refused() {
    out="$("$BERCAIL" land ask "$WT" 2>&1)" && fail "asked: $out"
    [[ "$out" == *"$1"* ]] || fail "want $1: $out"
  }
  printf 'diff_budget = 9\n' >>"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  described "$WT" "policy: a budget"
  refused "it changes .bercail/policy.toml: land it through today's flow, whose guard card trusts the file"
  git -C "$WT" checkout -q HEAD -- .bercail/policy.toml
  described "$WT" "pay: add it"
  gd="$(git -C "$WT" rev-parse --absolute-git-dir)"
  git -C "$MAIN" commit -q --allow-empty -m "not the trunk"
  git -C "$MAIN" rev-parse HEAD >"$gd/MERGE_HEAD"
  refused "is merging something other than master on origin"
  rm "$gd/MERGE_HEAD"
  git -C "$MAIN" reset -q --hard HEAD~1
  linked develop
  refused "app/1 is stacked on develop, not master: the trail it sits on lands first, from its own card"
  jq '.changes[0].base = "master" | .changes[0].autoMerge.enabled = true' "$STATE/entire.json" >"$STATE/e.tmp" \
    && mv "$STATE/e.tmp" "$STATE/entire.json"
  refused "app/1 has auto-merge on"
  jq '.changes[0].autoMerge.enabled = false' "$STATE/entire.json" >"$STATE/e.tmp" && mv "$STATE/e.tmp" "$STATE/entire.json"
  printf '.changes |= map(.mergeability = null)\n' >"$STATE/show.jq"
  refused "Entire shows no gates for app/1 yet"
  rm "$STATE/show.jq"
  jq '.[0].blocking = false' "$STATE/gates.json" >"$STATE/g.tmp" && mv "$STATE/g.tmp" "$STATE/gates.json"
  refused "app/1 has no blocking CI gate, a plugin or checks gate"
  jq '.changes = []' "$STATE/entire.json" >"$STATE/e.tmp" && mv "$STATE/e.tmp" "$STATE/entire.json"
  pick "$(ask)" "Not yet" | jq -e .accepted >/dev/null || fail "decline"
  "$BERCAIL" describe commit "$WT" >"$STATE/message"
  git -C "$WT" commit -q --cleanup=verbatim -F "$STATE/message"
  first="$(git -C "$WT" rev-parse HEAD)"
  git -C "$WT" push -q origin pay
  printf 'more\n' >>"$WT/pay.txt"
  git -C "$WT" add pay.txt
  described "$WT" "pay: more"
  refused "${first:0:12} on pay is no commit an earlier land card made for it"
  [[ "$(question json | jq '.questions | length')" == 1 ]] || fail "a refusal put up a card"
}

# HEAD, MERGE_HEAD or the trunk moved between the ask and the pick: changed, nothing committed
lc_trail_moved() {
  local fact token out base head gd n=0
  trail_setup
  gd="$(git -C "$WT" rev-parse --absolute-git-dir)"
  for fact in head mergeHead base; do
    n=$((n + 1))
    base="$(trunk)"
    token="$(ask)" || fail "ask $fact"
    pick "$token" | jq -e .accepted >/dev/null || fail "pick $fact"
    case "$fact" in
      head) git -C "$WT" commit -q --allow-empty -m "a desk commit" ;;
      mergeHead) printf '%s\n' "$base" >"$gd/MERGE_HEAD" ;;
      base) remote_commit master ;;
    esac
    head="$(git -C "$WT" rev-parse HEAD)"
    out="$(run_worker 2>&1)" || fail "worker: $out"
    [[ "$out" == "$token: changed ("*"$fact changed"*")" ]] || fail "$fact: worker said: $out"
    card "$token" | jq -e '.landing.result | .outcome == "changed" and .step == "check" and .commit == null' >/dev/null \
      || fail "$fact: result $(card "$token" | jq -c .landing.result)"
    [[ "$(git -C "$WT" rev-parse HEAD)" == "$head" && -z "$(ref refs/heads/pay)" ]] || fail "$fact: committed or pushed"
    case "$fact" in
      head) git -C "$WT" reset -q --soft HEAD~1 ;;
      mergeHead) rm "$gd/MERGE_HEAD" ;;
      base) git --git-dir="$ORIGIN" update-ref refs/heads/master "$base" ;;
    esac
  done
  [[ -z "$(entire_calls 'trail link')" ]] || fail "linked: $(entire_calls 'trail link')"
}

# A release's card: the pick lands the commit, then makes the annotated tag of it and pushes
# the tag object, and the result and event say so.
lc_release_tag() {
  local token out sha tag brief
  echo "7 completed success" >"$STATE/ci"
  out="$("$BERCAIL" land ask "$WT" --tag v1.2.0)" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  [[ "$out" == "$token is up on the Decisions panel: Ship it or Not yet. Once it lands, it tags that commit v1.2.0 and pushes the tag. No LGTM needed."* ]] \
    || fail "ask said: $out"
  card "$token" | jq -e '.prompt == "Land and tag v1.2.0: file: add a line" and .land.tag == "v1.2.0"' >/dev/null \
    || fail "card: $(card "$token" | jq -c '{prompt, tag: .land.tag}')"
  brief="$(card "$token" | jq -r .brief)"
  [[ "$brief" == *"Push the same commit to master there, with no force. Then make the annotated tag v1.2.0 of that commit, its message v1.2.0, and push the tag to git@github.com:o/app.git as refs/tags/v1.2.0, with no force;"* ]] \
    || fail "brief: $brief"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  sha="$(trunk)"
  # Origin holds the annotated tag of the landed commit, the one the main checkout made.
  tag="$(ref refs/tags/v1.2.0)"
  [[ -n "$tag" && "$(git --git-dir="$ORIGIN" cat-file -t "$tag")" == tag ]] \
    || fail "no annotated tag on origin: $tag; result: $(result "$token")"
  [[ "$(git --git-dir="$ORIGIN" rev-parse "$tag^{commit}")" == "$sha" ]] || fail "the tag is not of $sha"
  [[ "$(git --git-dir="$ORIGIN" for-each-ref --format='%(contents:subject)' refs/tags/v1.2.0)" == v1.2.0 ]] || fail "message"
  [[ "$(git -C "$MAIN" rev-parse refs/tags/v1.2.0)" == "$tag" ]] || fail "the main checkout's tag is another"
  [[ "$(log_steps "$token" | sed -n '6p')" == "T tag v1.2.0 of ${sha:0:12}" ]] || fail "log: $(log_steps "$token")"
  card "$token" | jq -e '.landing.result | .outcome == "landed" and .tagged == "v1.2.0" and .step == "close" and .warnings == []' \
    >/dev/null || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ "$(cat "$STATE/status-app-1")" == closed ]] || fail "the job is open"
  events | jq -e '.tagged == "v1.2.0"' >/dev/null || fail "event: $(events)"
  # One card did it: no guard or release card after the pick.
  [[ "$(question json | jq '.questions | length')" == 1 ]] || fail "another question was asked"
}

# land ask takes only a release tag no ref holds yet, here or on origin, and asks nothing
# otherwise.
lc_release_tag_refused() {
  local base
  land_usage ask "$WT" --tag 1.2.0
  land_usage ask "$WT" --tags v1.2.0
  land_usage ask "$WT" --tag v1.2.0 x
  land_usage ask "$WT" --tag v1.2.0 --tag v1.2.1
  base="$(trunk)"
  git -C "$MAIN" tag v1.2.0 "$base"
  said 1 "Shep questions: refs/tags/v1.2.0 already exists in $WT's repo: a land card makes its tag
bercail land: no land card was put up (the ledger's reason is above)" "$BERCAIL" land ask "$WT" --tag v1.2.0
  git -C "$MAIN" push -q origin v1.2.0
  git -C "$MAIN" tag -d v1.2.0 >/dev/null
  said 1 "Shep questions: refs/tags/v1.2.0 is already on git@github.com:o/app.git: a land card makes its tag
bercail land: no land card was put up (the ledger's reason is above)" "$BERCAIL" land ask "$WT" --tag v1.2.0
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a refusal put up a card"
}

# A tag that reaches origin after the pick stops the chain before the trunk push, with
# nothing on the trunk.
lc_release_tag_taken() {
  local token out base
  base="$(trunk)"
  echo "7 completed success" >"$STATE/ci"
  out="$("$BERCAIL" land ask "$WT" --tag v1.2.0)" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  pick "$token" >/dev/null
  git -C "$MAIN" push -q origin "$base:refs/tags/v1.2.0"
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: changed (refs/tags/v1.2.0 is already on git@github.com:o/app.git)" ]] || fail "worker said: $out"
  [[ "$(trunk)" == "$base" && "$(ref refs/tags/v1.2.0)" == "$base" ]] || fail "the trunk or the tag moved"
  result "$token" | jq -e '.step == "trunk" and (has("tagged") | not)' >/dev/null || fail "result: $(result "$token")"
  [[ "$(cat "$STATE/status-app-1" 2>/dev/null)" != closed ]] || fail "the job was closed"
}

# A tag push the guard refuses after the commit landed is a warning on landed: the tag stays
# in the main checkout for a release card, and the job stays open.
lc_release_tag_push_refused() {
  local token out
  echo "7 completed success" >"$STATE/ci"
  cat >"$STATE/guard" <<'SH'
#!/usr/bin/env bash
input="$(cat)"
if [[ "$input" == *"push origin"*"refs/tags/"* ]]; then
  echo '{"action":"block","reason":"not today"}'
else
  printf '%s\n' "$input" | exec "$ROOT/bin/bercail" guard decide
fi
SH
  chmod +x "$STATE/guard"
  out="$("$BERCAIL" land ask "$WT" --tag v1.2.0)" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  card "$token" | jq -e --arg main "$MAIN" '.landing.result | .outcome == "landed" and (has("tagged") | not) and .warnings == [
      "its tag v1.2.0 was made in \($main) but not pushed: the push: the guard says block, not ask or allow: not today",
      "app-1 stays open until that is done"]' >/dev/null || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ -z "$(ref refs/tags/v1.2.0)" ]] || fail "the tag was pushed"
  [[ "$(git -C "$MAIN" rev-parse 'refs/tags/v1.2.0^{commit}')" == "$(trunk)" ]] || fail "no tag of the landed commit in main"
  [[ "$(cat "$STATE/status-app-1" 2>/dev/null)" != closed ]] || fail "the job was closed"
}

# A git tag that fails after the commit landed is a warning on landed, with no tag anywhere,
# and the job stays open.
lc_release_tag_fails() {
  local token out
  echo "7 completed success" >"$STATE/ci"
  # Signing with a program that fails makes git tag -a fail.
  git -C "$MAIN" config tag.gpgSign true
  git -C "$MAIN" config gpg.program false
  out="$("$BERCAIL" land ask "$WT" --tag v1.2.0)" || fail "ask: $out"
  token="$(grep -o '^Q[0-9]*@[0-9]*' <<<"$out")"
  pick "$token" >/dev/null
  out="$(run_worker 2>&1)" || fail "worker: $out"
  [[ "$out" == "$token: landed" ]] || fail "worker said: $out"
  card "$token" | jq -e '.landing.result | .outcome == "landed" and (has("tagged") | not)
    and (.warnings | length == 2 and (.[0] | startswith("its tag v1.2.0 was not pushed: git tag exited ")))
    and .warnings[1] == "app-1 stays open until that is done"' >/dev/null || fail "result: $(card "$token" | jq -c .landing.result)"
  [[ -z "$(ref refs/tags/v1.2.0)" ]] || fail "a tag was pushed"
  ! git -C "$MAIN" rev-parse -q --verify refs/tags/v1.2.0 >/dev/null || fail "a tag was made"
  [[ "$(cat "$STATE/status-app-1" 2>/dev/null)" != closed ]] || fail "the job was closed"
}
