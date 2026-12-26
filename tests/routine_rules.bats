#!/usr/bin/env bats
# The rules routine (src/routineRules.ts): which standing rules it finds from
# a scratch preferences.md, run as bercail routine run runs it. A stand-in for
# hc and for the clock; the real runner, and the real question CLI reading a
# scratch ledger. Each @test is its own HOME.

DAY=1795478400 # 2026-11-24 00:00 UTC

setup() {
  load test_helper
  isolate
  need jq flock sha256sum node
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" TZ=UTC
  export HC_BIN="$BATS_TEST_TMPDIR/bin/hc" HC_DESKS="$BATS_TEST_TMPDIR/desks"
  unset HC_TERMINAL_ID HC_FAIL
  STATE="$XDG_STATE_HOME/bercail/shep" RUNS="$XDG_STATE_HOME/bercail/routines/rules/runs.jsonl"
  PREFS="$STATE/preferences.md" WANT=""
  mkdir -p "$STATE/inbox" "$XDG_CONFIG_HOME/bercail"
  printf '[routine.rules]\nrun = "rules"\nat = "07:45"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  # hc: ls --json, and nothing else, lists the addresses in $HC_DESKS, one a
  # line. $HC_FAIL: it fails, or as "shape" prints something else.
  cat >"$HC_BIN" <<'SH'
#!/usr/bin/env bash
[[ "$*" == "ls --json" ]] || exit 2
case "${HC_FAIL:-}" in
  "") jq -Rn '{terminals: [inputs | {address: ., state: "live"}]}' "$HC_DESKS" ;;
  shape) echo '[]' ;;
  *) exit 1 ;;
esac
SH
  chmod +x "$HC_BIN"
  : >"$HC_DESKS"
  clock $((DAY + 36000))
}

# clock EPOCH: date +%s says EPOCH from now on.
clock() {
  printf '#!/bin/sh\n[ "$1" = "+%%s" ] && echo %s || exec %s "$@"\n' "$1" "$(PATH=/usr/bin:/bin command -v date)" \
    >"$BATS_TEST_TMPDIR/bin/date"
  chmod +x "$BATS_TEST_TMPDIR/bin/date"
}

# rule LINE: a standing rule, "DATE [SCOPE] RULE", as bercail shep remember writes it.
rule() {
  [[ -f "$PREFS" ]] || printf '# Standing rules the person gave Shep.\n\n' >"$PREFS"
  printf -- '- %s\n' "$1" >>"$PREFS"
}

# found TITLE LINE: a rule the next run must find, new, for TITLE.
found() {
  rule "$2"
  WANT+="  new      rules:$(printf '%s' "$2" | sha256sum | cut -c1-12)  $1"$'\n'"           $2"$'\n'
}

routine() { "$ROOT/bin/bercail" routine "$@"; }
# What the last run found, as bercail routine show prints it.
shown() { routine show rules --run "$(tail -n 1 "$RUNS" | jq -r .id)" | tail -n +2; }
# The first run finds the rules given to found, and no other.
finds_them() {
  local out
  out="$(routine run rules)" || fail "run: $out" || return
  [[ "$out" == "rules: emitted, "* ]] || fail "the run: $out" || return
  [[ "$(shown)" == "${WANT%$'\n'}" ]] || fail "expected:"$'\n'"$WANT"$'\n'"got:"$'\n'"$(shown)"
}
# What the query prints, run as the runner runs it: from HOME, nothing on stdin.
query() { (cd "$HOME" && BERCAIL_ROOT="$ROOT" node "$ROOT/src/main.ts" routine query rules rules </dev/null); }

@test "the rules routine names the later rule of the same or wider scope that says the same or shares most of a rule's words, the one sharing the most" {
  local all="2026-11-18 [all] Always run the unit tests and the lint before staging any change."
  found "May be covered by a later rule of the same or wider scope: $all" "2026-11-10 [app] Always run the unit tests before staging a change."
  # Its later rule is narrower, or for another repo.
  rule "2026-11-12 [all] Never restart the database during business hours."
  rule "2026-11-12 [app] Keep the changelog entry short and in the past tense."
  # Its later rule is itself for a day now past.
  rule "2026-11-13 [app] Restart the staging box after lunch on Fridays."
  found "For 2026-11-14, now past" "2026-11-14 [app] On 2026-11-14, restart the staging box after lunch."
  # Four words shared of nine, and three of three: too few.
  rule "2026-11-15 [app] Deploy the worker from master after the smoke checks pass on staging and production."
  rule "2026-11-15 [app] Squash merge commits."
  # Only filler words, numbers, and words under three letters shared.
  rule "2026-11-15 [app] Shep should not land this for Simon."
  rule "2026-11-15 [app] Ports 8080, 8081, 8082 and 8083 stay closed."
  rule "2026-11-15 [app] If CI is red, do not go on to QA."
  # It says the same as a later rule of all, in three words.
  found "May be covered by a later rule of the same or wider scope: 2026-11-21 [all] never push tags" "2026-11-15 [app] Never push tags."
  # It shares five of the first rule's seven words, and the [all] one all seven.
  rule "2026-11-16 [app] Run the unit tests before staging, then time them, log failures and page nobody."
  rule "$all"
  rule "2026-11-19 [app] Never restart the database during business hours or a deploy."
  rule "2026-11-20 [kvm] Keep the changelog entry short and in the past tense."
  rule "2026-11-21 [app] Deploy the worker from master after lunch."
  rule "2026-11-21 [all] Squash merge commits on master."
  rule "2026-11-21 [all] never push tags"
  rule "2026-11-21 [all] Shep should not push that for Simon."
  rule "2026-11-21 [all] Ports 8080, 8081, 8082 and 8083 are the proxy's."
  rule "2026-11-21 [all] If CI is up, do not go on to PR."
  finds_them
}

@test "the rules routine names a covering rule that stays, never one it finds covered itself" {
  local last="2026-11-18 [all] Always encrypt private database backups and archives."
  found "May be covered by a later rule of the same or wider scope: $last" "2026-11-10 [app] Always encrypt private database backups."
  found "May be covered by a later rule of the same or wider scope: $last" "2026-11-12 [all] Always encrypt private database backups."
  rule "$last"
  finds_them
}

@test "the rules routine names each reason a rule has, in order" {
  local later="2026-11-20 [all] Any desk may skip the describe step and the judge."
  found "For 2026-11-19, now past; for desk t9zz, which hc no longer has; may be covered by a later rule of the same or wider scope: $later" \
    "2026-11-19 [t9zz] On 2026-11-19, this desk may skip the describe step and the judge."
  rule "$later"
  finds_them
}

@test "the rules routine finds a line that is there twice once" {
  found "For the night of 2026-11-22, now past" "2026-11-22 [all] Night of 2026-11-22: no deploys."
  rule "2026-11-22 [all] Night of 2026-11-22: no deploys."
  finds_them
}

@test "the rules routine is quiet about a rule it found before, also once an earlier rule is forgotten and the numbers shift" {
  local out
  rule "2026-11-20 [all] Never push a tag without asking."
  found "For 2026-11-14, now past" "2026-11-14 [app] On 2026-11-14, Shep may restart the staging box."
  found "For desk t9zz, which hc no longer has" "2026-11-20 [t9zz] Stage nothing until the judge has replied."
  finds_them
  out="$(routine run rules)" || fail "run: $out"
  [[ "$out" == "rules: skipped (quiet), 2 found, nothing new or changed; run "* ]] || fail "a second run: $out"
  out="$("$ROOT/bin/bercail" shep forget 1)" || fail "forget: $out"
  [[ "$out" == "forgot: 2026-11-20 [all] Never push a tag without asking." ]] || fail "forget 1: $out"
  out="$(routine run rules)" || fail "run: $out"
  [[ "$out" == "rules: skipped (quiet), 2 found, nothing new or changed; run "* ]] || fail "the run after forget 1: $out"
}

@test "the rules routine fails when hc fails or lists no terminals, so the next good run sends nothing again" {
  local out
  found "For desk t9zz, which hc no longer has" "2026-11-20 [t9zz] Stage nothing until the judge has replied."
  finds_them
  if out="$(HC_FAIL=1 routine run rules)"; then fail "a run whose hc failed passed: $out"; fi
  [[ "$out" == "rules: failed: exit 1: error: hc did not list its terminals (hc ls --json)"* ]] || fail "hc failing: $out"
  if out="$(HC_FAIL=shape routine run rules)"; then fail "a run whose hc listed no terminals passed: $out"; fi
  [[ "$out" == "rules: failed: exit 1: error: hc did not list its terminals (hc ls --json)"* ]] || fail "hc printing something else: $out"
  out="$(routine run rules)" || fail "run: $out"
  [[ "$out" == "rules: skipped (quiet), 1 found, nothing new or changed; run "* ]] || fail "the next good run: $out"
}

@test "the rules routine fails when preferences.md cannot be read, so the next good run sends nothing again" {
  local out
  [[ $EUID -ne 0 ]] || skip "root reads a file of mode 000"
  found "For desk t9zz, which hc no longer has" "2026-11-20 [t9zz] Stage nothing until the judge has replied."
  finds_them
  chmod 000 "$PREFS"
  if out="$(routine run rules)"; then fail "a run that could not read preferences.md passed: $out"; fi
  [[ "$out" == "rules: failed: exit 1: error: could not read $PREFS; run "* ]] || fail "an unreadable preferences.md: $out"
  chmod 600 "$PREFS"
  out="$(routine run rules)" || fail "run: $out"
  [[ "$out" == "rules: skipped (quiet), 1 found, nothing new or changed; run "* ]] || fail "the next good run: $out"
}

@test "the rules routine fails when the question ledger cannot be read" {
  local out
  rule "2026-11-20 [all] Never push a tag without asking."
  printf 'not a ledger\n' >"$STATE/questions.json"
  if out="$(routine run rules)"; then fail "a run with an unreadable ledger passed: $out"; fi
  [[ "$out" == "rules: failed: exit 1: error: the question ledger could not be read (bercail shep questions --json --all)"* ]] \
    || fail "an unreadable ledger: $out"
}

@test "the rules routine finds nothing with no preferences.md" {
  local out
  out="$(routine run rules)" || fail "run: $out"
  [[ "$out" == "rules: skipped (quiet), 0 found, nothing new or changed; run "* ]] || fail "no preferences.md: $out"
  out="$(query)" || fail "query: $out"
  [[ -z "$out" ]] || fail "the query printed: $out"
}
