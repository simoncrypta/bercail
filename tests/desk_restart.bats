#!/usr/bin/env bats
# bercail desk restart through bin/bercail, as /validate's evidence meets it
# (tests/desk_restart.test.ts has its cases), and desk agent. A stand-in hc:
# while the desk's process lives, `get` prints the desk; once it is gone, the
# bare shell hc gives a kept terminal. `send` logs what was typed and plays the
# new Pi: it runs in that shell's process, and its desk extension writes the
# record for the same session.

setup() {
  load test_helper
  isolate
  need jq
  mkdir -p "$BATS_TEST_TMPDIR/bin" "$BATS_TEST_TMPDIR/terms" "$BATS_TEST_TMPDIR/pathbin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" HC_BIN="$BATS_TEST_TMPDIR/bin/hc"
  export TERMS="$BATS_TEST_TMPDIR/terms" BERCAIL_DESK_RESTART_WAIT=2 BERCAIL_DESK_RESTART_HC_WAIT=1
  export RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  mkdir -p "$RECORDS" "$HOME/.local/share/bercail/pi"
  jq -n '["pi", "--model", "fake/opus:high"]' >"$HOME/.local/share/bercail/pi/lead.json"
  # The pi the desk's own PATH finds.
  printf '#!/bin/sh\necho 99.0.0\n' >"$BATS_TEST_TMPDIR/pathbin/pi"
  chmod +x "$BATS_TEST_TMPDIR/pathbin/pi"

  cat >"$BATS_TEST_TMPDIR/bin/hc" <<'SH'
#!/usr/bin/env bash
t="$TERMS/$2.json"
case "$1" in
  get)
    [[ -f "$t" ]] || exit 3
    if kill -0 "$(jq -r .pid "$t")" 2>/dev/null || [[ "$(jq -r .pid "$t")" == 7777 ]]; then cat "$t"
    else
      jq -c '.pid = 7777 | .status = null | .foreground = {name: "bash", pid: 7777, argv: ["/usr/bin/bash"]}' "$t" \
        | tee "$t.tmp" && mv "$t.tmp" "$t"
    fi
    ;;
  send)
    printf '%s\n' "$3" >>"$TERMS/sent"
    jq -c '.pid = 7777 | .start_ticks = "55"' "$RECORDS/$2.json" >"$RECORDS/$2.tmp" && mv "$RECORDS/$2.tmp" "$RECORDS/$2.json"
    jq -c '.foreground = {name: "pi", pid: 7777} | .status = {app: "pi", state: "idle"}' "$t" >"$t.tmp" && mv "$t.tmp" "$t"
    ;;
esac
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"

  # The desk's Pi: a live process, its PATH in its environ as /proc shows it.
  sleep 300 >/dev/null 2>&1 3>&- &
  DESK_PID=$!
  mkdir -p "$BERCAIL_PROC_DIR/$DESK_PID"
  printf 'HOME=%s\0PATH=%s\0' "$HOME" "$BATS_TEST_TMPDIR/pathbin:/usr/bin:/bin" >"$BERCAIL_PROC_DIR/$DESK_PID/environ"
  jq -n --argjson pid "$DESK_PID" '{address: "t9", state: "live", reason: null, keep: true, pid: $pid,
    status: {app: "pi", state: "idle"}, foreground: {name: "pi", pid: $pid},
    labels: {"bercail.role": "agent", "bercail.space": "sp1", "bercail.issue": "app-1", "bercail.issue_title": "Fix it"}}' \
    >"$TERMS/t9.json"
  WORK="$BATS_TEST_TMPDIR/w"
  mkdir -p "$WORK"
  printf '%s\n' '{"type":"session","id":"s1"}' >"$WORK/s1.jsonl"
  # Field 22 of /proc/PID/stat, as the desk extension records it.
  TICKS="$(awk '{ print $22 }' "/proc/$DESK_PID/stat")"
  jq -n --argjson pid "$DESK_PID" --arg cwd "$WORK" --arg ticks "$TICKS" '{address: "t9", session: "s1", cwd: $cwd, harness: "pi",
    space: "sp1", issue: "app-1", args: ["--model", "fake/opus:high"], pid: $pid, start_ticks: $ticks, session_file: "\($cwd)/s1.jsonl"}' \
    >"$RECORDS/t9.json"
}

teardown() {
  kill "$DESK_PID" 2>/dev/null || true
}

@test "evidence /validate left in the old Pi's scratch fails describe check after a restart, saying why and what to do" {
  local out scratch tree
  need git
  need node
  git_init "$WORK"
  cd "$WORK" || fail "cd"
  printf 'new\n' >>file.txt
  git add file.txt
  # /validate's log, in the desk Pi's own TMPDIR.
  scratch="$("$ROOT/bin/bercail" scratch dir "$DESK_PID")" || fail "scratch dir"
  printf 'ok\n' >"$scratch/tests.log"
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" --arg e "$scratch/tests.log: 3 passed" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: $e}]}' >.bercail/validate.json
  printf -- '---\ntitle: file: add a line\n---\nAdds a line.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  out="$("$ROOT/bin/bercail" describe check 2>&1)" || fail "check before the restart: $out"
  tree="$(git write-tree)"
  out="$("$ROOT/bin/bercail" desk restart t9)" || fail "restart: $out"
  # The desk's watcher sweeps once the old Pi has ended.
  "$ROOT/bin/bercail" scratch sweep >/dev/null 2>&1 || fail "sweep"
  [[ ! -e "$scratch" ]] || fail "the old Pi's scratch is still there"
  run "$ROOT/bin/bercail" describe check
  [[ "$status" == 1 ]] || fail "check exited $status: $output"
  [[ "$output" == *"fail: the evidence file $scratch/tests.log of \`bash tests/run.sh\` does not exist: its per-process scratch folder is gone."* \
    && "$output" == *"including on desk restart. Rerun /validate with logs under .bercail/verify/"* ]] || fail "output: $output"
  [[ "$(git write-tree)" == "$tree" ]] || fail "the staged tree changed"
}

@test "desk agent runs the installed bercail-desk-agent in its place, else plain Pi, for the desk mod" {
  mkdir -p "$HOME/.local/bin"
  printf '#!/usr/bin/env bash\necho "wrapper $$ $#"\n' >"$HOME/.local/bin/bercail-desk-agent"
  chmod +x "$HOME/.local/bin/bercail-desk-agent"
  printf '#!/usr/bin/env bash\necho "pi $$ $#"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  # exec: the wrapper takes bercail's process, so the pid hc holds is the desk's.
  out="$(bash -c 'echo "$$"; exec "$1" desk agent' _ "$ROOT/bin/bercail")" || fail "$out"
  [[ "$out" =~ ^([0-9]+)$'\n'"wrapper "([0-9]+)" 0"$ && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]] || fail "wrapper: $out"
  # Not runnable, though on PATH: Pi.
  chmod -x "$HOME/.local/bin/bercail-desk-agent"
  out="$(PATH="$HOME/.local/bin:$PATH" "$ROOT/bin/bercail" desk agent)" || fail "$out"
  [[ "$out" == "pi "*" 0" ]] || fail "no runnable wrapper: $out"
  # A folder there is no program either.
  rm "$HOME/.local/bin/bercail-desk-agent" && mkdir "$HOME/.local/bin/bercail-desk-agent"
  out="$(PATH="$HOME/.local/bin:$PATH" "$ROOT/bin/bercail" desk agent)" || fail "$out"
  [[ "$out" == "pi "*" 0" ]] || fail "a folder: $out"
  run "$ROOT/bin/bercail" desk agent --model x
  [[ "$status" -eq 1 && "$output" == *"usage: bercail desk agent"* ]] || fail "args: $output"
}
