#!/usr/bin/env bats
# bercail cleanup <worktree> against a real git repo with a bare remote, a fake
# Herdr app and a fake hc: what it archives, removes, ends and closes, and what
# it refuses. The cases are the G3 entries in the mistakes ledger.

setup() {
  load test_helper
  isolate
  need git jq node
  load cleanup
  cleanup_setup
}

# The processes a test starts in a worktree, and those they start (*.pid),
# stopped after a failure too: each still in this test's folder, so no other
# process with its pid since.
teardown() {
  local pid
  cat "$BATS_TEST_TMPDIR/pids" "$BATS_TEST_TMPDIR"/*.pid 2>/dev/null | while read -r pid; do
    [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" != "$BATS_TEST_TMPDIR"/* ]] || kill -KILL "$pid" 2>/dev/null || true
  done
}

# in_worktree DIR COMMAND...: starts the command in DIR, in the background, and
# prints its pid. A test that runs one makes cleanup read the real /proc.
in_worktree() {
  local dir="$1"
  shift
  (cd "$dir" && exec "$@") </dev/null >/dev/null 2>&1 3>&- &
  echo "$!" >>"$BATS_TEST_TMPDIR/pids"
  echo "$!"
}

# pid_of NAME: the pid a process started in the background wrote to
# NAME.pid, once it has. Each its own file: in pids, its line and its
# parent's land in either order.
pid_of() {
  local file="$BATS_TEST_TMPDIR/$1.pid"
  for _ in {1..50}; do [[ ! -s "$file" ]] || break; sleep 0.1; done
  [[ -s "$file" ]] && cat "$file" || fail "nothing wrote its pid to $file"
}

# True while process $1 runs: neither gone nor a zombie the test has not reaped.
running() {
  local stat
  stat="$(cat "/proc/$1/stat" 2>/dev/null)" && [[ "${stat##*) }" != Z* ]]
}

# set_term ADDRESS OBJECT: merges the jq object into that terminal in hc.json,
# or adds it live at the end, with a pid of its own.
set_term() {
  jq --arg a "$1" "($2) as \$t | "'if any(.[]; .address == $a) then map(if .address == $a then . * $t else . end)
      else . + [{address: $a, state: "live", pid: (length + 101), created_ms: (length + 101), labels: {}} + $t] end' \
    "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
}

@test "cleanup stops a dev server still writing in the worktree, which no terminal holds, and what the window's shell runs, names them but not their argv, and spares the shell and another space's desk" {
  local out wt writer deaf shell job foreign leaf mine left
  desk_space alpha
  desk_space bravo
  wt="$WORK/widgets.alpha"
  printf '.vite/\n' >>"$WORK/widgets/.git/info/exclude"
  export BERCAIL_PROC_DIR=/proc
  # Its argv holds a token, and a newline that would make a line of its own.
  writer="$(in_worktree "$wt" timeout 30 bash -c 'w=$PWD; while :; do mkdir -p "$w/.vite/deps" && : >"$w/.vite/deps/x"; sleep 0.05; done' \
    dev "tok-s3cr3t"$'\n'"1 1 init")"
  # One deaf to TERM gets KILL.
  deaf="$(in_worktree "$wt" timeout -s KILL 30 bash -c 'trap "" TERM; exec sleep 30')"
  # The window's shell runs a job there; another space's desk, from elsewhere,
  # runs one there two levels down.
  shell="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait; exec sleep 30' sh "$BATS_TEST_TMPDIR/job.pid")"
  set_term s-sp-alpha "{pid: $shell}"
  foreign="$(in_worktree "$BATS_TEST_TMPDIR" bash -c '( (cd "$1" && exec sleep 30) & echo $! >"$2"; wait ); :' desk "$wt" "$BATS_TEST_TMPDIR/leaf.pid")"
  set_term d-bravo "{pid: $foreign, status: {app: \"pi\", state: \"working\"}}"
  # The desk cleanup ends runs one there that outlives it, as a detached one does.
  mine="$(in_worktree "$BATS_TEST_TMPDIR" bash -c '( (cd "$1" && exec sleep 30) & echo $! >"$2"; wait ); :' desk "$wt" "$BATS_TEST_TMPDIR/left.pid")"
  set_term d-alpha "{pid: $mine}"
  job="$(pid_of job)"
  leaf="$(pid_of leaf)"
  left="$(pid_of left)"
  for _ in {1..50}; do [[ ! -e "$wt/.vite/deps/x" ]] || break; sleep 0.1; done
  [[ -e "$wt/.vite/deps/x" ]] || fail "the dev server never wrote"
  out="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || fail "--check: $out"
  assert_has "$out" "process $writer (timeout)" "--check names what it would stop"
  [[ "$out" != *s3cr3t* ]] || fail "--check shows no argv: $out"
  [[ "$out" == *"process $job "* && "$out" == *"process $left "* && "$out" != *"process $mine "* \
    && "$out" != *"process $foreign "* && "$out" != *"process $leaf "* ]] \
    || fail "--check names what the sweep stops, and spares what it spares: $out"
  running "$writer" || fail "--check stops nothing"
  out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"
  assert_has "$out" "process $writer (timeout)" "the report names what it stopped"
  assert_has "$out" "process $deaf (timeout)" "the report names the one KILL stopped"
  [[ "$out" != *s3cr3t* && "$out" != *"process 1 "* ]] || fail "the report shows no argv: $out"
  [[ "$out" != *"process $shell "* ]] || fail "the window's shell, which closing the space ends, is not named: $out"
  [[ ! -e "$wt" ]] || fail "the worktree is gone, not recreated: $(find "$wt")"
  if running "$writer" || running "$deaf"; then fail "the dev server and the one deaf to TERM are stopped"; fi
  running "$shell" || fail "the window's shell is left for the space's close"
  if running "$job" || running "$left"; then fail "what the window's shell runs there, and what outlived the desk, are stopped"; fi
  running "$foreign" && running "$leaf" || fail "another space's working desk and what it runs are not cleanup's to stop"
  jq -e 'all(.spaces[]; .id != "sp-alpha")' "$STATE/herdr.json" >/dev/null || fail "the space closes"
}

# exiting STEM SECONDS: a script that waits on a child, writes STEM-ready.pid
# once its trap is set and, on TERM, leaves a sleep of SECONDS in its folder,
# as a trap's rm does on the way out, writes its pid to STEM.pid, and ends.
exiting() {
  cat >"$BATS_TEST_TMPDIR/exiting.sh" <<'EOF'
trap '(exec sleep "$2") & echo $! >"$1.pid"; exit' TERM
sleep 30 & echo $! >"$1-ready.pid"
wait
EOF
  printf '%s' "$BATS_TEST_TMPDIR/exiting.sh"
}

@test "cleanup signals no process it did not find, one started as it stopped the rest, and keeps the worktree when it outlives the wait" {
  local out wt first late
  desk_space alpha
  wt="$WORK/widgets.alpha"
  export BERCAIL_PROC_DIR=/proc
  first="$(in_worktree "$wt" setsid bash "$(exiting)" "$BATS_TEST_TMPDIR/late" 30)"
  pid_of late-ready >/dev/null
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a process it never saw: $out"; fi
  late="$(pid_of late)"
  assert_has "$out" "cleanup stopped: process $late (sleep) still runs in $wt after it sent TERM to process $first (bash)" "the reason"
  running "$late" || fail "the one it did not find is not signalled"
  [[ -d "$wt/.bercail" ]] || fail "the worktree stays"
}

@test "cleanup waits for one that a process it sent TERM leaves on its way out, in a session of their own" {
  local out wt first late
  desk_space alpha
  wt="$WORK/widgets.alpha"
  export BERCAIL_PROC_DIR=/proc
  first="$(in_worktree "$wt" setsid bash "$(exiting)" "$BATS_TEST_TMPDIR/late" 1)"
  pid_of late-ready >/dev/null
  out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup stops on one still on its way out: $out"
  late="$(pid_of late)"
  assert_has "$out" "stopped process $first (bash)" "the report names what it stopped"
  [[ "$out" != *"process $late "* ]] || fail "the one it waited for is not named: $out"
  [[ ! -e "$wt" ]] || fail "the worktree is gone"
}

@test "cleanup refuses at once one that starts as it stops the rest, in a session another process outside the worktree shares" {
  local out wt first late
  desk_space alpha
  wt="$WORK/widgets.alpha"
  export BERCAIL_PROC_DIR=/proc
  # The session's leader waits outside the worktree; it could have started the late one too.
  in_worktree "$BATS_TEST_TMPDIR" setsid bash -c '(cd "$1" && exec bash "$2" "$3" 3) & echo $! >"$4"; wait' \
    sh "$wt" "$(exiting)" "$BATS_TEST_TMPDIR/late" "$BATS_TEST_TMPDIR/first.pid" >/dev/null
  first="$(pid_of first)"
  pid_of late-ready >/dev/null
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup waits out one it cannot tie to what it stopped: $out"; fi
  late="$(pid_of late)"
  assert_has "$out" "cleanup stopped: process $late (sleep) still runs in $wt after it sent TERM to process $first (bash)" "the reason"
  running "$late" || fail "the one it did not find is not signalled"
  [[ -d "$wt/.bercail" ]] || fail "the worktree stays"
}

@test "cleanup's session census takes no process that vanished as it read /proc for a member" {
  local proc="$BATS_TEST_TMPDIR/proc" rest out
  rest="$(printf '0 %.0s' {1..15})"
  # 100 leads its session alone; 101 ended between the folder list and its stat.
  mkdir -p "$proc/100" "$proc/101"
  printf '100 (bash) S 1 100 100 %s5000 0\n' "$rest" >"$proc/100/stat"
  out="$(BERCAIL_PROC_DIR="$proc" bash -c 'source "$1/lib/cleanup.sh" && _cleanup_sessions "100 5000 bash"' census "$ROOT")"
  assert_eq "100 " "$out" "the session 100 alone is in"
}

@test "cleanup spares every live terminal's process in the worktree, with no space on it, or one that came as it ended the last" {
  local out wt foreign late mode bad
  desk_space alpha
  desk_space bravo
  wt="$WORK/widgets.charlie"
  git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
  export BERCAIL_PROC_DIR=/proc
  foreign="$(in_worktree "$wt" sleep 30)"
  # A live terminal hc gives no whole pid could be any process: nothing is signalled.
  for bad in null 1.5; do
    set_term d-bravo "{pid: $bad}"
    for mode in --check ""; do
      out="$("$BERCAIL" cleanup $mode "$wt" 2>&1)" && fail "cleanup $mode with a terminal of pid $bad: $out"
      assert_eq 2 "$?" "cleanup $mode, pid $bad: exits 2"
      assert_has "$out" "hc could not read terminal d-bravo" "cleanup $mode, pid $bad: the reason"
    done
  done
  running "$foreign" || fail "nothing is signalled on a guess"
  [[ -d "$wt" ]] || fail "the worktree stays"
  # A whole pid spelled as a decimal is still that process.
  set_term d-bravo "{pid: $foreign.0, status: {app: \"pi\", state: \"working\"}}"
  out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup with no space: $out"
  assert_has "$out" "no Herdr space was open on $wt" "no space"
  running "$foreign" || fail "with no space on the worktree, another space's working desk is spared: $out"
  # One of bravo's that came as cleanup ended alpha's last terminal.
  wt="$WORK/widgets.alpha"
  late="$(in_worktree "$wt" sleep 30)"
  printf '. + [{address: "late-bravo", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-bravo"}, status: {state: "working"}}]\n' \
    "$wt" "$late" >"$STATE/on-rm-b-alpha"
  out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"
  running "$late" || fail "a terminal of another space that came meanwhile is spared: $out"
}

@test "cleanup stops nothing in the worktree when a terminal at work joins the space as it ends the last one" {
  local out wt late
  desk_space alpha
  wt="$WORK/widgets.alpha"
  export BERCAIL_PROC_DIR=/proc
  late="$(in_worktree "$wt" sleep 30)"
  printf '. + [{address: "late", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
    "$wt" "$late" >"$STATE/on-rm-b-alpha"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi
  assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"
  [[ "$out" != *"stopped process"* ]] || fail "it stops nothing: $out"
  running "$late" || fail "the late terminal's process runs on"
  [[ -d "$wt/.bercail" ]] || fail "the worktree stays"
}

@test "cleanup signals nothing and keeps the worktree when a terminal at work has joined the space by its last look" {
  local out wt late job
  desk_space alpha
  wt="$WORK/widgets.alpha"
  export BERCAIL_PROC_DIR=/proc
  # The terminal runs a job of its own there.
  late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
  job="$(pid_of job)"
  # The first ls after the builder's record goes is the last look, before any
  # signal; the second, the look after the stop.
  touch "$STATE/arm-ls-b-alpha"
  printf '. + [{address: "late", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
    "$wt" "$late" >"$STATE/on-ls-1"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi
  assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"
  [[ "$out" != *"stopped process"* && "$out" != *"removed worktree"* ]] || fail "it signals and removes nothing: $out"
  running "$late" && running "$job" || fail "the joined terminal and its job run on"
  [[ -d "$wt/.bercail" ]] || fail "the worktree stays"
  [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "nothing is recorded as retired"
}

@test "cleanup keeps the worktree when a terminal at work joins the space after its last look, with nothing to stop" {
  local out
  desk_space alpha
  # The second ls after the builder's record goes: the look after the stop.
  touch "$STATE/arm-ls-b-alpha"
  printf '. + [{address: "late", state: "live", pid: 80, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
    >"$STATE/on-ls-2"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi
  assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"
  [[ "$out" != *"removed worktree"* ]] || fail "it removes nothing: $out"
  [[ -d "$WORK/widgets.alpha/.bercail" ]] || fail "the worktree stays"
  [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "nothing is recorded as retired"
}

@test "cleanup with no window signals nothing when a terminal at work there takes another space's labels by its last look" {
  local out wt late job
  desk_space alpha
  wt="$WORK/widgets.alpha"
  touch "$STATE/down"
  export BERCAIL_PROC_DIR=/proc
  late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
  job="$(pid_of job)"
  set_term fresh "{cwd: \"$wt\", pid: $late, status: {state: \"working\"}}"
  # After the kept Shell's record goes, the last look reads the terminals,
  # then which space is on the worktree: the desk's labels come in between.
  touch "$STATE/arm-ls-s-sp-alpha"
  printf 'map(if .address == "fresh" then .labels = {"bercail.role": "agent", "bercail.space": "sp-fresh"} else . end)\n' \
    >"$STATE/on-ls-2"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes a worktree another desk claimed: $out"; fi
  assert_has "$out" "the Herdr space on the worktree is sp-fresh now, not sp-alpha" "the reason"
  [[ "$out" != *"stopped process"* ]] || fail "it signals nothing: $out"
  running "$late" && running "$job" || fail "the desk and its job run on"
  [[ -d "$wt/.bercail" ]] || fail "the worktree stays"
}

@test "cleanup signals nothing a terminal at work there runs once it joins the space by its last look, as its desk or in the window" {
  local out wt late job mode
  for mode in desk window; do
    desk_space "$mode"
    wt="$WORK/widgets.$mode"
    late="$(BERCAIL_PROC_DIR=/proc in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job-$mode.pid")"
    job="$(pid_of "job-$mode")"
    set_term "fresh-$mode" "{cwd: \"$wt\", pid: $late, status: {state: \"working\"}}"
    rm -f "$STATE/ls-armed" "$STATE"/on-ls-* "$STATE"/herdr-on-ls-* "$STATE"/arm-ls-*
    if [[ "$mode" == desk ]]; then
      # No window: it takes the space's desk labels between the last look's two reads.
      touch "$STATE/down" "$STATE/arm-ls-s-sp-desk"
      printf 'map(if .address == "fresh-desk" then .labels = {"bercail.role": "agent", "bercail.space": "sp-desk"} else . end)\n' \
        >"$STATE/on-ls-2"
    else
      # It joins the space's tab as the last look reads the terminals.
      rm -f "$STATE/down"
      touch "$STATE/arm-ls-b-window"
      printf '(.spaces[] | select(.id == "sp-window") | .tabs[0].terminals) += [{terminal: "fresh-window"}]\n' >"$STATE/herdr-on-ls-1"
    fi
    if out="$(BERCAIL_PROC_DIR=/proc "$BERCAIL" cleanup "$wt" 2>&1)"; then fail "$mode: cleanup removes it with a worker in its space: $out"; fi
    assert_has "$out" "terminal fresh-$mode joined the space after cleanup checked it" "$mode: the reason"
    [[ "$out" != *"stopped process"* ]] || fail "$mode: it signals nothing: $out"
    running "$late" && running "$job" || fail "$mode: the terminal and its job run on"
    [[ -d "$wt/.bercail" ]] || fail "$mode: the worktree stays"
  done
}

@test "cleanup with no window and no space signals nothing when a desk at work claims the worktree by its last look" {
  local out wt late job
  desk_space bravo
  wt="$WORK/widgets.charlie"
  git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
  touch "$STATE/down"
  export BERCAIL_PROC_DIR=/proc
  late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
  job="$(pid_of job)"
  # ls 1 finds no space on it; 2 and 3 are the last look: what to spare, then
  # which space is on it.
  echo 0 >"$STATE/ls-armed"
  printf '. + [{address: "fresh", state: "live", cwd: "%s", pid: %s, labels: {"bercail.role": "agent", "bercail.space": "sp-fresh"}, status: {state: "working"}}]\n' \
    "$wt" "$late" >"$STATE/on-ls-3"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes a worktree a desk claimed: $out"; fi
  assert_has "$out" "Herdr space sp-fresh is on the worktree now" "the reason"
  [[ "$out" != *"stopped process"* ]] || fail "it signals nothing: $out"
  running "$late" && running "$job" || fail "the desk and its job run on"
  [[ -d "$wt" ]] || fail "the worktree stays"
}

@test "cleanup spares the processes it runs under, a terminal among them or not" {
  local out wt
  desk_space bravo
  wt="$WORK/widgets.charlie"
  git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
  export BERCAIL_PROC_DIR=/proc
  # An outer shell runs one that hc knows as a terminal of bravo, which runs
  # cleanup --check; both from the worktree.
  cat >"$BATS_TEST_TMPDIR/inner" <<SH
#!/usr/bin/env bash
jq --argjson p \$\$ '. + [{address: "inner", state: "live", pid: \$p, created_ms: 1, labels: {"bercail.space": "sp-bravo"}}]' \
  "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
exec "$BERCAIL" cleanup --check "$wt"
SH
  chmod +x "$BATS_TEST_TMPDIR/inner"
  out="$(cd "$wt" && bash -c '"$1"; exit $?' outer "$BATS_TEST_TMPDIR/inner" 2>&1)" || fail "--check: $out"
  assert_has "$out" "cleanup would retire $wt" "--check"
  [[ "$out" != *"stop process"* ]] || fail "neither shell it runs under is listed: $out"
}

@test "cleanup keeps a folder git left, written to as it removed it, and its space, and says how to finish with --gone" {
  local out wt real how name handoffs="$XDG_STATE_HOME/bercail/handoffs.jsonl"
  desk_space alpha
  desk_space bravo
  wt="$WORK/widgets.alpha"
  real="$(command -v git)"
  # git as it ran in the incident: the worktree dropped, then a file written
  # meanwhile keeps its folder. With $STATE/git-ok it exits 0 all the same.
  cat >"$FAKE_BIN/git" <<SH
#!/usr/bin/env bash
[[ " \$* " == *" worktree remove "* ]] || exec "$real" "\$@"
"$real" "\$@" || exit
wt="\${*: -1}"
mkdir -p "\$wt/apps/api/.vite" && : >"\$wt/apps/api/.vite/deps"
[[ ! -f "$STATE/git-ok" ]] || exit 0
echo "error: failed to delete '\$wt': Directory not empty" >&2
exit 255
SH
  chmod +x "$FAKE_BIN/git"
  how="once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a folder git left: $out"; fi
  assert_has "$out" "could not remove the worktree $wt" "the failure"
  assert_has "$out" "if git removed it partway, $how $wt" "the how"
  touch "$STATE/git-ok"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)"; then fail "cleanup takes a folder made again: $out"; fi
  assert_has "$out" "git removed the worktree $WORK/widgets.bravo, but something wrote its folder again; its space stays; $how" "made again"
  for name in alpha bravo; do
    [[ -f "$WORK/widgets.$name/apps/api/.vite/deps" ]] || fail "$name: what was written there stays"
    jq -e --arg id "sp-$name" 'any(.spaces[]; .id == $id)' "$STATE/herdr.json" >/dev/null || fail "$name: its space stays"
  done
  [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "neither is recorded as retired"
  # The rerun of the incident and --gone say how; once the folder is aside, --gone records it.
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a folder git does not know is cleaned up: $out"; fi
  assert_has "$out" "not a git worktree; if a cleanup removed it partway, $how $wt" "the rerun"
  if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "--gone records a folder still there: $out"; fi
  assert_has "$out" "$wt is still there, but holds no checkout; if a cleanup removed it partway, $how $wt" "--gone"
  mv "$wt" "$BATS_TEST_TMPDIR/aside"
  mkdir -p "$(dirname "$handoffs")"
  jq -nc --arg p "$wt" --arg r "$WORK/widgets" '{at:"2026-11-20T10:00:00Z",path:$p,branch:"alpha",issue:"w-1",desk:"d-alpha",repo:$r}' >"$handoffs"
  out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "cleanup --gone: $out"
  assert_has "$out" "recorded $wt as retired" "--gone"
}

@test "cleanup refuses to end a terminal that is working or blocked, and --check says so" {
  local out state
  desk_space alpha
  for state in working blocked; do
    jq --arg s "$state" 'map(if .address == "b-alpha" then .status = {app: "pi", state: $s} else . end)' "$STATE/hc.json" \
      >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
    check_agrees "$WORK/widgets.alpha" "a $state builder"
    assert_has "$(grep '^error:' <<<"$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)")" "terminal b-alpha is $state" \
      "the refusal names the terminal"
  done
  # The window's own terminal in the space closes with it.
  jq 'map(if .address == "b-alpha" then .status = {app: "pi", state: "idle"}
      elif .address == "s-sp-alpha" then .status = {app: "pi", state: "working"} else . end)' "$STATE/hc.json" \
    >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
  check_agrees "$WORK/widgets.alpha" "a working terminal in the window's tab"
  assert_kept alpha "a builder at work"
  jq 'map(if .address == "s-sp-alpha" then .status = null else . end)' "$STATE/hc.json" >"$STATE/c.tmp" \
    && mv "$STATE/c.tmp" "$STATE/hc.json"
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "an idle builder holds it back: $out"
}

@test "cleanup ends each parent before what it started, so no child's end wakes a terminal it still has to end" {
  local name out
  for name in alpha bravo; do
    : >"$CALLS"
    desk_space "$name"
    # The builder outlives the desk; its judge dies with it, and hc lists the
    # judge first. bravo's judge ends a moment after its builder.
    set_term "b-$name" '{parent: "d-'"$name"'", notify: true, status: {app: "pi", state: "idle"}}'
    set_term "j-$name" '{parent: "b-'"$name"'", die_with_parent: true, notify: true, status: {app: "pi", state: "idle"},
      labels: {"bercail.role": "bstack-judge", "bercail.space": "sp-'"$name"'"}}'
    jq --arg b "b-$name" 'sort_by(.address == $b)' "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
    [[ "$name" == alpha ]] || touch "$STATE/lag"
    out="$("$BERCAIL" cleanup --check "$WORK/widgets.$name" 2>&1)" || fail "--check: $out"
    assert_has "$out" "end d-$name b-$name j-$name" "$name: parents come before what they started"
    out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)" || fail "$name: cleanup: $out"
    if grep -q '^killed working' "$CALLS"; then fail "$name: a child's end woke its parent, and cleanup ended it at work"; fi
    [[ ! -e "$WORK/widgets.$name" ]] || fail "$name: the worktree is removed"
  done
  assert_eq "hc kill d-bravo"$'\n'"hc kill b-bravo" "$(grep '^hc kill' "$CALLS")" \
    "a judge on its way out with its builder is not ended again"
}

@test "cleanup waits for a judge that dies with the desk it ended, and does not read it as gone silent" {
  # As hc does: once the desk is killed, its judge is live a moment with no
  # status, then finished, killed, status null.
  local out
  desk_space alpha
  set_term j-alpha '{parent: "d-alpha", die_with_parent: true, notify: true, status: {app: "pi", state: "idle"},
    labels: {"bercail.role": "bstack-judge", "bercail.space": "sp-alpha"}}'
  touch "$STATE/lag"
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup stops: $out"
  [[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"
  assert_has "$out" "terminal j-alpha had ended already" "the judge ended with the desk"
  if grep -q '^hc kill j-alpha' "$CALLS"; then fail "the judge is not ended again"; fi
}

@test "cleanup ends nothing the judge's builder took with it, and says it ended already" {
  local name out
  # bravo's judge is still listed once its builder ends, but hc no longer knows it.
  for name in alpha bravo; do
    : >"$CALLS"
    desk_space "$name"
    set_term "b-$name" '{parent: "d-'"$name"'", notify: true}'
    set_term "j-$name" '{parent: "b-'"$name"'", die_with_parent: true, notify: true, labels: {"bercail.space": "sp-'"$name"'"}}'
    [[ "$name" == alpha ]] || printf 'map(if .address == "j-bravo" then .state = "live" | .gone = true else . end)\n' >"$STATE/on-kill-b-bravo"
    out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)" || fail "$name: cleanup: $out"
    assert_eq "hc kill d-$name"$'\n'"hc kill b-$name" "$(grep '^hc kill' "$CALLS")" "$name: the judge ended with its builder"
    assert_has "$out" "terminal j-$name had ended already" "$name: the report says so"
  done
}

@test "cleanup reads a terminal hc forgot once it ended as gone, and prints nothing of hc's not_found" {
  # Cleanup ends and removes each terminal, then looks again: hc no longer knows it.
  local out
  desk_space alpha
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"
  [[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"
  if grep -qF not_found <<<"$out"; then fail "hc's raw error is not in the output:"$'\n'"$out"; fi
}

@test "cleanup checks and ends what a sibling started, labelled or not, and refuses one at work" {
  local out
  desk_space alpha
  set_term u-alpha '{parent: "b-alpha", die_with_parent: true, status: {app: "pi", state: "working"}}'
  check_agrees "$WORK/widgets.alpha" "a working terminal the builder started"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal u-alpha is working" "the refusal names it"
  assert_kept alpha "a working terminal the builder started"
  set_term u-alpha '{status: {app: "pi", state: "idle"}}'
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "end d-alpha b-alpha u-alpha" "--check names it"
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"
  [[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"
  jq -e 'any(.[]; .address == "u-alpha" and .state == "live") | not' "$STATE/hc.json" >/dev/null \
    || fail "the terminal the builder started is ended"
}

@test "cleanup stops, keeps the worktree and its space, and gives the reasons, when a terminal changed since it checked" {
  local name out
  local -A said=()
  # alpha: ending its builder wakes the agent in the window's tab, which closing the space would end.
  desk_space alpha
  set_term s-sp-alpha '{status: {app: "pi", state: "idle"}}'
  set_term b-alpha '{parent: "s-sp-alpha", notify: true}'
  # bravo: once the desk ends, hc has brought its builder back in place, and it is at work.
  desk_space bravo
  set_term b-bravo '{pid: 2, created_ms: 100}'
  printf 'map(if .address == "b-bravo" then .created_ms = 200 | .status.state = "working" else . end)\n' >"$STATE/on-kill-d-bravo"
  # charlie: once the desk ends, its builder is at work and a new terminal joins the space.
  desk_space charlie
  printf '%s\n' '. + [{address: "n-charlie", state: "live", pid: 60, labels: {"bercail.space": "sp-charlie"}, status: {state: "idle"}}]' \
    '| map(if .address == "b-charlie" then .status = {state: "working"} else . end)' >"$STATE/on-kill-d-charlie"
  # delta: the desk started an unlabelled terminal that outlives it, just before it ended.
  desk_space delta
  printf '%s\n' '. + [{address: "late", state: "live", pid: 70, parent: "d-delta", labels: {}, status: {state: "working"}}]' \
    >"$STATE/on-kill-d-delta"
  # echo: once the desk ends, its builder belongs to another space.
  desk_space echo
  printf 'map(if .address == "b-echo" then .labels["bercail.space"] = "sp-elsewhere" else . end)\n' >"$STATE/on-kill-d-echo"
  # foxtrot: once the desk ends, the space is on another folder, and its Shell left the window's tab.
  desk_space foxtrot
  printf '.spaces |= map(if .id == "sp-foxtrot" then .folder = "/elsewhere" | .tabs = [] else . end)\n' >"$STATE/herdr-on-kill-d-foxtrot"
  # golf: once the desk ends, its builder no longer reports a status.
  desk_space golf
  set_term b-golf '{status: {app: "pi", state: "idle"}}'
  printf 'map(if .address == "b-golf" then .status = null else . end)\n' >"$STATE/on-kill-d-golf"
  for name in alpha bravo charlie delta echo foxtrot golf; do
    : >"$CALLS"
    if out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)"; then fail "$name: cleanup goes on: $out"; fi
    [[ -d "$WORK/widgets.$name/.bercail" ]] || fail "$name: the worktree stays"
    jq -e --arg id "sp-$name" 'any(.spaces[]; .id == $id)' "$STATE/herdr.json" >/dev/null || fail "$name: its space stays open"
    if grep -q 'space.close\|^killed working' "$CALLS"; then fail "$name: nothing at work is ended or closed"; fi
    [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "$name: nothing is recorded as retired"
    assert_has "$out" "the worktree and its space stay, and .bercail/ is archived in $ARCHIVE/" "$name: what stays"
    if [[ "$name" != alpha ]] && grep -q "^hc kill [bn]-$name" "$CALLS"; then fail "$name: what changed is not ended"; fi
    said[$name]="$out"
  done
  assert_has "${said[alpha]}" "cleanup stopped: terminal s-sp-alpha is working now; it ended d-alpha b-alpha;" "a woken parent"
  assert_has "${said[bravo]}" "terminal b-bravo is not the process cleanup checked (pid 2 from 100, now pid 2 from 200); terminal b-bravo is working now; it ended d-bravo;" \
    "a replaced builder, and every reason it fails"
  assert_has "${said[charlie]}" "terminal b-charlie is working now; terminal n-charlie joined the space after cleanup checked it; it ended d-charlie;" \
    "every reason, not the first"
  assert_has "${said[delta]}" "terminal late joined the space after cleanup checked it, and is working; it ended d-delta;" \
    "a child of a desk that ended"
  assert_has "${said[echo]}" "terminal b-echo has another parent or space now (parent none, space sp-elsewhere); it ended d-echo;" \
    "a builder bound elsewhere"
  assert_has "${said[foxtrot]}" "cleanup stopped: the Herdr space on the worktree is none now, not sp-foxtrot; terminal s-sp-foxtrot is no longer where cleanup found it in space sp-foxtrot; it ended d-foxtrot;" \
    "a space moved off the worktree"
  assert_has "${said[golf]}" "terminal b-golf no longer reports its status; it ended d-golf;" "an agent gone silent"
}

@test "cleanup refuses a terminal labelled for two spaces, a hidden grandchild at work, two desks, and a status it cannot read" {
  local out rc
  desk_space alpha
  desk_space bravo
  # With no window, bravo's builder carries alpha's Shell label too.
  touch "$STATE/down"
  set_term b-bravo '{labels: {"herdr.space": "sp-alpha"}}'
  check_agrees "$WORK/widgets.alpha" "a terminal labelled for two spaces"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" \
    "terminal b-bravo is labelled for another space (bercail.space sp-bravo, herdr.space sp-alpha)" "the refusal names both labels"
  set_term b-bravo '{labels: {"herdr.space": null}}'
  rm "$STATE/down"
  # The window lists bravo's desk in alpha's tab.
  jq '.spaces |= map(if .id == "sp-alpha" then .tabs[0].terminals += [{terminal: "d-bravo"}] else . end)' "$STATE/herdr.json" \
    >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
  check_agrees "$WORK/widgets.alpha" "another space's desk in the window's tab"
  jq '.spaces |= map(if .id == "sp-alpha" then .tabs[0].terminals |= map(select(.terminal != "d-bravo")) else . end)' "$STATE/herdr.json" \
    >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
  # The builder's helper finished; the terminal it started is at work.
  set_term i-alpha '{parent: "b-alpha", state: "finished"}'
  set_term u-alpha '{parent: "i-alpha", status: {app: "pi", state: "working"}}'
  check_agrees "$WORK/widgets.alpha" "a grandchild under a finished helper"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal u-alpha is working" "the refusal names it"
  set_term u-alpha '{state: "finished"}'
  # The desk finished; the unlabelled terminal it started is at work.
  set_term d-alpha '{state: "finished"}'
  set_term v-alpha '{parent: "d-alpha", status: {app: "pi", state: "working"}}'
  check_agrees "$WORK/widgets.alpha" "a child of a finished desk"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal v-alpha is working" "the refusal names it"
  set_term v-alpha '{state: "finished"}'
  set_term d-alpha '{state: "live"}'
  set_term d2-alpha '{labels: {"bercail.role": "agent", "bercail.space": "sp-alpha"}}'
  check_agrees "$WORK/widgets.alpha" "two desks"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "two desks claim space sp-alpha: d-alpha, d2-alpha" "both named"
  set_term d2-alpha '{state: "finished"}'
  set_term b-alpha '{status: {app: "pi"}}'
  check_agrees "$WORK/widgets.alpha" "a builder with no state"
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal b-alpha is unknown" "the refusal names it"
  set_term b-alpha '{status: null}'
  touch "$STATE/bad-row"
  rc=0
  out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || rc=$?
  assert_eq 2 "$rc" "a list with a row it cannot read is not a refusal"
  assert_has "$out" "hc listed a terminal without its address or state" "it says so"
  touch "$STATE/down"
  rc=0
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || rc=$?
  assert_eq 2 "$rc" "with no window, a row it cannot read does not mean no space"
  rm "$STATE/bad-row" "$STATE/down"
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || fail "alpha passes once each is settled"
}

@test "cleanup with no window stops before removing when a terminal at work joins the space as it ends the desk" {
  local out
  desk_space alpha
  touch "$STATE/down"
  printf '. + [{address: "w-alpha", state: "live", pid: 80, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
    >"$STATE/on-rm-d-alpha"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi
  assert_has "$out" "terminal w-alpha joined the space after cleanup checked it, and is working; it ended d-alpha;" "the reason"
  [[ -d "$WORK/widgets.alpha/.bercail" ]] || fail "the worktree stays"
}

@test "cleanup removes no record between a look and the kill it guards" {
  local out
  desk_space alpha
  set_term b-alpha '{status: {app: "pi", state: "idle"}}'
  set_term j-alpha '{parent: "d-alpha", die_with_parent: true}'
  printf 'map(if .address == "b-alpha" then .status.state = "working" else . end)\n' >"$STATE/on-rm-j-alpha"
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"
  if grep -q '^killed working' "$CALLS"; then fail "a record removed after the look let a working builder be ended"; fi
  assert_has "$out" "terminal j-alpha had ended already" "the desk's helper ended with it"
}

@test "cleanup leaves a terminal another space owns, and refuses when it would end with one of its own" {
  local out
  desk_space alpha
  desk_space bravo
  desk_space charlie
  # alpha's builder started bravo's desk, which outlives it; bravo's builder
  # started charlie's desk, which dies with it.
  set_term d-bravo '{parent: "b-alpha"}'
  set_term d-charlie '{parent: "b-bravo", die_with_parent: true}'
  assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "end d-alpha b-alpha, remove" "--check leaves bravo's desk"
  out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"
  assert_eq "hc kill d-alpha"$'\n'"hc kill b-alpha" "$(grep '^hc kill' "$CALLS")" "bravo's desk is not ended"
  : >"$CALLS"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)"; then fail "cleanup ends charlie's desk with bravo's builder: $out"; fi
  assert_has "$out" "refusing to clean up $WORK/widgets.bravo: terminal d-charlie of space sp-charlie would end with b-bravo; nothing was removed" \
    "the refusal names it"
  [[ -d "$WORK/widgets.bravo/.bercail" ]] || fail "bravo's worktree stays"
  if grep -q '^hc kill' "$CALLS"; then fail "nothing is ended"; fi
}

@test "cleanup keeps the space open, and says the worktree is gone, when the window's terminal is at work by the close" {
  local out
  desk_space alpha
  set_term s-sp-alpha '{status: {app: "pi", state: "idle"}}'
  # The second status call is the focus read once the worktree is gone.
  printf 'map(if .address == "s-sp-alpha" then .status.state = "working" else . end)\n' >"$STATE/on-status-2"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup closes a space at work: $out"; fi
  assert_has "$out" "removed worktree $WORK/widgets.alpha, but left Herdr space sp-alpha open: terminal s-sp-alpha is working now" \
    "the report says what is gone and what stays"
  [[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is gone"
  jq -e 'any(.spaces[]; .id == "sp-alpha")' "$STATE/herdr.json" >/dev/null || fail "the space stays open"
  if grep -q 'space.close' "$CALLS"; then fail "the space is not closed"; fi
}

@test "cleanup --check exits 1 on a refusal, and 2 when hc does not answer" {
  local rc=0
  desk_space alpha
  printf 'more\n' >>"$WORK/widgets.alpha/alpha.txt"
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?
  assert_eq 1 "$rc" "a changed file is a refusal"
  git -C "$WORK/widgets.alpha" checkout -q alpha.txt
  rc=0
  HC_BLANK="get b-alpha --json" "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?
  assert_eq 2 "$rc" "a blank read of its builder is not a refusal"
  rc=0
  : >"$STATE/blank-ls"
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?
  assert_eq 2 "$rc" "a window that lists nothing is not one with no spaces"
  rm "$STATE/blank-ls"
  jq --arg f "$WORK/widgets.alpha" '.spaces += [{id: "sp-two", name: "Two", folder: $f, machine: null, tabs: []}]' \
    "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
  rc=0
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?
  assert_eq 1 "$rc" "two spaces on the worktree is a refusal"
}

@test "cleanup --check takes one worktree, like cleanup" {
  local out
  if out="$("$BERCAIL" cleanup --check 2>&1)"; then fail "--check with no worktree passes: $out"; fi
  assert_has "$out" "usage: bercail cleanup [--check] <worktree>" "the usage names --check"
}

# card REPO TOPIC [DESK]: a planning card Shep asks about REPO; prints its token.
card() {
  jq -nc --arg repo "$1" --arg t "$2" --arg d "${3:-}" '{requestId: "r-\($t)", kind: "planning", prompt: "Which first for \($t)?",
      options: ["auth", "search"], origin: {event: "chat", session: "shep-1", entry: null},
      repo: $repo, issue: null, topic: $t, desk: (if $d == "" then null else $d end), base: null, action: null}' \
    | "$BERCAIL" shep question create | jq -r '"\(.id)@\(.revision)"'
}

@test "cleanup refuses, and changes nothing, while a question to the person is about the worktree or its desk" {
  local out check wt token rc=0 ledger="$XDG_STATE_HOME/bercail/shep/questions.json"
  desk_space alpha
  wt="$WORK/widgets.alpha"
  token="$(card "$wt" plan)"
  [[ "$token" == Q1@1 ]] || fail "no card: $token"
  card "$WORK/widgets" elsewhere >/dev/null
  check="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || rc=$?
  assert_eq 1 "$rc" "--check refuses under a pending card: $check"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a worktree a card is about: $out"; fi
  assert_has "$out" "refusing to clean up $wt: Shep's question Q1@1 (planning) still waits on it" "the refusal names the card"
  assert_eq "$(grep '^error:' <<<"$out")" "$(grep '^error:' <<<"$check")" "--check gives cleanup's reason"
  assert_kept alpha "a pending card"
  # A guard card binds the folder it acts in.
  jq --arg sub "$wt/sub" '.questions[0].target.worktree = $sub' "$ledger" >"$ledger.tmp" && mv "$ledger.tmp" "$ledger"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a worktree a card on its folder is about: $out"; fi
  assert_has "$out" "Shep's question Q1@1 (planning) still waits on it" "the refusal names the folder's card"
  jq -nc --arg t "$token" '{requestId: "w-1", token: $t, reason: "moot"}' | "$BERCAIL" shep question withdraw >/dev/null \
    || fail "the card is not withdrawn"
  # A card about its desk, asked from another checkout.
  token="$(card "$WORK/widgets" desk d-alpha)"
  jq -e --arg w "$WORK/widgets" '.questions[-1].target | .desk == "d-alpha" and .worktree == $w' "$ledger" >/dev/null \
    || fail "the card is not on the desk alone: $(jq -c '.questions[-1].target' "$ledger")"
  rc=0
  check="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || rc=$?
  assert_eq 1 "$rc" "--check refuses under a card on its desk: $check"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a desk a card is about: $out"; fi
  assert_has "$out" "Shep's question $token (planning) still waits on it" "the refusal names the desk's card"
  assert_kept alpha "a card on its desk"
  jq -nc --arg t "$token" '{requestId: "w-2", token: $t, reason: "moot"}' | "$BERCAIL" shep question withdraw >/dev/null \
    || fail "the desk's card is not withdrawn"
  out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup refuses once the card is withdrawn: $out"
  [[ ! -e "$wt" ]] || fail "the worktree is removed"
}

# unreached DIR: with DIR unsearchable, cleanup --check on alpha cannot read the ledger and exits 2.
unreached() {
  local out rc=0
  chmod 000 "$1"
  out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || rc=$?
  chmod 700 "$1"
  assert_eq 2 "$rc" "a ledger it cannot reach under $1 is not a refusal or a pass: $out"
  assert_has "$out" "could not read Shep's questions" "the error names the ledger"
}

@test "cleanup removes nothing, and --check exits 2, when Shep's questions cannot be read" {
  local out rc=0
  desk_space alpha
  card "$WORK/widgets" elsewhere >/dev/null
  printf '#!/bin/sh\nexit 1\n' >"$FAKE_BIN/node"
  "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?
  assert_eq 2 "$rc" "an unread ledger is not a refusal"
  if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup went on without the questions: $out"; fi
  assert_has "$out" "could not read Shep's questions (bercail shep questions --json); nothing was removed" "the error"
  assert_kept alpha "an unread ledger"
  # A folder on the ledger's way it may not search, there or behind a link, is not one with no ledger.
  [[ "$(id -u)" != 0 ]] || return 0
  need_node
  unreached "$XDG_STATE_HOME/bercail"
  mkdir "$BATS_TEST_TMPDIR/private"
  mv "$XDG_STATE_HOME/bercail" "$BATS_TEST_TMPDIR/private/state"
  ln -s "$BATS_TEST_TMPDIR/private/state" "$XDG_STATE_HOME/bercail"
  unreached "$BATS_TEST_TMPDIR/private"
}
