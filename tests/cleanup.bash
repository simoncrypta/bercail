# shellcheck shell=bash
# Bash fixtures for cleanup.test.ts.

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }
assert_has() { grep -qF -- "$2" <<<"$1" || fail "$3: no '$2' in:"$'\n'"$1"; }

cleanup_setup() {
  FAKE_BIN="$BATS_TEST_TMPDIR/bin"
  export HERDR_APP_BIN="$FAKE_BIN/herdr-app" HC_BIN="$FAKE_BIN/hc"
  export BERCAIL_HERDR_LAYOUT="$ROOT/config/worktrunk/herdr-layout.sh"
  export STATE="$BATS_TEST_TMPDIR/state" CALLS="$BATS_TEST_TMPDIR/calls.log"
  export PATH="$FAKE_BIN:$PATH"
  unset HC_TERMINAL_ID HC_FAIL HC_BLANK
  mkdir -p "$STATE"
  : >"$CALLS"
  BERCAIL="$ROOT/bin/bercail"
  ARCHIVE="$HOME/Work/worktree-archives/widgets"

  # The Herdr app: open spaces and recent ones in $STATE/herdr.json. Closing a
  # space moves it to recent, as the sidebar does. $STATE/down: no window.
  # $STATE/on-status-<n>: a jq filter run on hc.json at the nth status call.
  cat >"$FAKE_BIN/herdr-app" <<'SH'
#!/usr/bin/env bash
printf 'herdr-app %s\n' "$*" >>"$CALLS"
[[ ! -f "$STATE/down" ]] || exit 1
st="$STATE/herdr.json"
case "$1 ${2:-}" in
  "status ")
    n=$(($(cat "$STATE/statuses" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$STATE/statuses"
    if [[ -f "$STATE/on-status-$n" ]]; then
      jq -f "$STATE/on-status-$n" "$STATE/hc.json" >"$STATE/hc.tmp" && mv "$STATE/hc.tmp" "$STATE/hc.json"
    fi
    echo '{"space":"sp-main"}' ;;
  "ls ") [[ -f "$STATE/blank-ls" ]] || cat "$st" ;;
  "do space.close")
    jq --arg id "$4" '(.spaces[] | select(.id == $id) | {name, folder}) as $s
      | .recent = [$s] + .recent | .spaces |= map(select(.id != $id))' "$st" >"$st.tmp" && mv "$st.tmp" "$st" ;;
  *) echo '{"ok":true}' ;;
esac
SH
  # hc: terminals in $STATE/hc.json, each {address, state, cwd, labels}, and
  # as the real one {parent, die_with_parent, notify, pid, created_ms, status}.
  # ls prints only the live ones, and no labels; get does, and exits 3 on one
  # it does not know. kill ends the terminal and, natively, every terminal that
  # dies with it; each one that ends with notify wakes its live parent, idle or
  # done, to working. With $STATE/lag, as the real one, those that die with it
  # stay live a moment with no status: each ends once a get has read it so.
  # $STATE/on-kill-<address>, on-rm-<address>: a jq filter run on
  # hc.json after that call; herdr-on-kill-<address>, on herdr.json. After an
  # rm of the terminal $STATE/arm-ls-<address> names, $STATE/on-ls-<n> is a jq
  # filter run on hc.json before the nth ls, and herdr-on-ls-<n> on herdr.json. With
  # $STATE/bad-row, ls lists a row with no address first. A kill of a working terminal is logged. $HC_FAIL:
  # the call that fails; $HC_BLANK: the call that succeeds and prints nothing.
  # get answers not_found on stderr, as hc does, for a terminal marked gone,
  # which ls still lists. ls leaves out one marked unlisted, which get still has.
  cat >"$FAKE_BIN/hc" <<'SH'
#!/usr/bin/env bash
printf 'hc %s\n' "$*" >>"$CALLS"
[[ "$*" != "${HC_FAIL:-}" ]] || exit 1
[[ "$*" != "${HC_BLANK:-}" ]] || exit 0
st="$STATE/hc.json"
save() { jq "$@" "$st" >"$st.tmp" && mv "$st.tmp" "$st"; }
# End the terminals in $1 (a JSON list), and wake the parents they notify.
end() {
  save --argjson e "$1" '(map(select(.address | IN($e[])) | select(.notify) | .parent)) as $w
    | map(if .address | IN($e[]) then .state = "finished" | .status = null
      elif (.address | IN($w[])) and .state == "live" and (.status.state | IN("idle", "done")) then .status.state = "working"
      else . end)'
}
case "$1" in
  ls)
    if [[ -f "$STATE/ls-armed" ]]; then
      n=$(($(cat "$STATE/ls-armed") + 1))
      echo "$n" >"$STATE/ls-armed"
      [[ ! -f "$STATE/on-ls-$n" ]] || save -f "$STATE/on-ls-$n"
      if [[ -f "$STATE/herdr-on-ls-$n" ]]; then
        jq -f "$STATE/herdr-on-ls-$n" "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
      fi
    fi
    want=()
    while [[ $# -gt 0 ]]; do [[ "$1" != --label ]] || want+=("$2"); shift; done
    jq --args --argjson bad "$([[ -f "$STATE/bad-row" ]] && echo true || echo false)" '{terminals:
        ((if $bad then [{address: null, state: "live"}] else [] end) + [.[] | select(.state == "live" and (.unlisted | not)) | select(. as $t | $ARGS.positional
        | all(split("=") as [$k, $v] | $t.labels[$k] == $v)) | {address, state, cwd}])}' "${want[@]}" <"$st" ;;
  get)
    if jq -e --arg a "$2" '.[] | select(.address == $a and (.gone | not)) | del(.dying)' "$st"; then
      ! jq -e --arg a "$2" 'any(.[]; .address == $a and .state == "live" and .dying)' "$st" >/dev/null || end "[\"$2\"]"
      exit
    fi
    printf '{"error":{"kind":"not_found","message":"no terminal \\"%s\\""}}\n' "$2" >&2
    exit 3 ;;
  kill)
    jq -e --arg a "$2" 'any(.[]; .address == $a and .state == "live" and .status.state == "working")' "$st" >/dev/null \
      && printf 'killed working %s\n' "$2" >>"$CALLS"
    end "[\"$2\"]"
    dies="$(jq -c --arg a "$2" '. as $all | def grow: . as $s | [$all[] | select(.state == "live" and .die_with_parent
        and (.parent | IN($s[])) and (.address | IN($s[]) | not)) | .address] as $n
      | if $n == [] then $s else $s + $n | grow end; [$a] | grow | .[1:]' "$st")"
    if [[ -f "$STATE/lag" ]]; then
      save --argjson e "$dies" 'map(if .address | IN($e[]) then .status = null | .dying = true else . end)'
    else end "$dies"; fi
    [[ ! -f "$STATE/on-kill-$2" ]] || save -f "$STATE/on-kill-$2"
    if [[ -f "$STATE/herdr-on-kill-$2" ]]; then
      jq -f "$STATE/herdr-on-kill-$2" "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
    fi ;;
  rm)
    save --arg a "$2" 'map(select(.address != $a))'
    [[ ! -f "$STATE/arm-ls-$2" ]] || echo 0 >"$STATE/ls-armed"
    [[ ! -f "$STATE/on-rm-$2" ]] || save -f "$STATE/on-rm-$2" ;;
esac
SH
  chmod +x "$FAKE_BIN/herdr-app" "$FAKE_BIN/hc"

  # widgets: a main checkout on master, pushed to a bare origin.
  WORK="$HOME/Work"
  git init -q --bare -b master "$BATS_TEST_TMPDIR/origin.git"
  git_init "$WORK/widgets"
  git -C "$WORK/widgets" branch -M master
  git -C "$WORK/widgets" remote add origin "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK/widgets" push -q -u origin master
  git -C "$WORK/widgets" remote set-head origin master
  printf '.bercail/\n' >>"$WORK/widgets/.git/info/exclude"
  WORK="$(cd "$WORK" && pwd -P)"
  jq -n '{spaces: [], recent: [{name: "Old_Widgets", folder: "/gone"}]}' >"$STATE/herdr.json"
  echo '[]' >"$STATE/hc.json"
}

# A worktree widgets.$1 on branch $1, with one pushed commit, its .bercail/
# evidence, and a Herdr space sp-$1 holding its desk d-$1 and a builder b-$1.
desk_space() {
  local name="$1" wt="$WORK/widgets.$1"
  git -C "$WORK/widgets" worktree add -q -b "$name" "$wt"
  printf '%s\n' "$name" >"$wt/$name.txt"
  git -C "$wt" add "$name.txt"
  git -C "$wt" commit -qm "$name"
  git -C "$wt" push -q origin "$name"
  mkdir -p "$wt/.bercail/verify/run-1"
  printf 'all green\n' >"$wt/.bercail/verify/run-1/unit.txt"
  printf '# %s\n' "$name" >"$wt/.bercail/description.md"
  ln -s verify/run-1/unit.txt "$wt/.bercail/latest"
  jq --arg id "sp-$name" --arg f "$wt" --arg n "${name^}_Widgets" \
    '.spaces += [{id: $id, name: $n, folder: $f, machine: null, tabs: [{terminals: [{terminal: "s-\($id)"}]}]}]' \
    "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
  jq --arg s "sp-$name" --arg n "$name" --arg f "$wt" 'length as $i | . + [
      {address: "s-\($s)", state: "live", cwd: $f, pid: ($i + 101), created_ms: ($i + 101), labels: {"herdr.space": $s}},
      {address: "d-\($n)", state: "live", cwd: $f, pid: ($i + 102), created_ms: ($i + 102),
        labels: {"bercail.role": "agent", "bercail.space": $s}},
      {address: "b-\($n)", state: "live", cwd: $f, pid: ($i + 103), created_ms: ($i + 103),
        labels: {"bercail.role": "bstack-builder", "bercail.space": $s}}]' \
    "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
}

# The worktree, its space and its terminals are all still there; nothing archived.
assert_kept() {
  local name="$1" why="$2"
  [[ -d "$WORK/widgets.$name/.bercail" ]] || fail "$why: the worktree and its .bercail/ stay"
  git -C "$WORK/widgets" worktree list | grep "widgets.$name " >/dev/null || fail "$why: the worktree stays registered"
  jq -e --arg id "sp-$name" 'any(.spaces[]; .id == $id)' "$STATE/herdr.json" >/dev/null || fail "$why: its space stays open"
  [[ "$(jq -r '[.[] | select(.state == "live")] | length' "$STATE/hc.json")" == "$(jq length "$STATE/hc.json")" ]] \
    || fail "$why: no terminal is ended"
  [[ ! -e "$ARCHIVE" ]] || fail "$why: nothing is archived"
  [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "$why: nothing is recorded as retired"
  if grep -q 'space.close\|^hc kill' "$CALLS"; then fail "$why: nothing is closed or ended"; fi
}

# check_agrees WT WHY: cleanup --check refuses WT with cleanup's own reason, and
# neither changes anything.
check_agrees() {
  local wt="$1" why="$2" check out
  : >"$CALLS"
  if check="$("$BERCAIL" cleanup --check "$wt" 2>&1)"; then fail "$why: --check passes what cleanup refuses: $check"; fi
  if grep -q 'space.close\|^hc kill\|^hc rm' "$CALLS"; then fail "$why: --check ends or closes nothing"; fi
  [[ ! -e "$ARCHIVE" ]] || fail "$why: --check archives nothing"
  if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "$why: cleanup takes it: $out"; fi
  assert_eq "$(grep '^error:' <<<"$out")" "$(grep '^error:' <<<"$check")" "$why: --check gives cleanup's reason"
}

# cleanup --check on WT as lib/routine/cleanup.sh runs it, with set -e off once a caller tests its status.
routine_check() (
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  for lib in "${BERCAIL_LIBS[@]}" cleanup; do
    # shellcheck source=/dev/null
    source "$ROOT/lib/$lib.sh"
  done
  cmd_cleanup --check "$1"
)

# The processes a test starts in a worktree, and those they start (*.pid),
# stopped after a failure too: each still in this test's folder, so no other
# process with its pid since.
teardown() {
  local root file pid
  root="$(pwd -P)"
  for file in "$root/pids" "$root"/*.pid; do
    [[ -f "$file" ]] || continue
    while read -r pid; do
      [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" == "$root"/* ]] || continue
      kill -KILL "$pid" 2>/dev/null || true
    done <"$file"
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

# card REPO TOPIC [DESK]: a planning card Shep asks about REPO; prints its token.
card() {
  jq -nc --arg repo "$1" --arg t "$2" --arg d "${3:-}" '{requestId: "r-\($t)", kind: "planning", prompt: "Which first for \($t)?",
      options: ["auth", "search"], origin: {event: "chat", session: "shep-1", entry: null},
      repo: $repo, issue: null, topic: $t, desk: (if $d == "" then null else $d end), base: null, action: null}' \
    | "$BERCAIL" shep question create | jq -r '"\(.id)@\(.revision)"'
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
