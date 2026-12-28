// bin/bercail-desk-agent: what the desk runs, from config.toml and its arguments.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

// Kills every process that has $1 open, until none has.
const END_HOLDERS = String.raw`
while
  pids=()
  for fd in /proc/[0-9]*/fd/*; do
    [[ $fd -ef $1 ]] && fd="${"${fd#/proc/}"}" && pids+=("${"${fd%%/*}"}")
  done
  ((${"${#pids[@]}"}))
do kill -KILL "${"${pids[@]}"}"; done`;

// A body that may call skip needs ctx.
async function deskCase(body: string, ctx?: TestContext) {
  const { dir, bin, env, source } = shellChild();
  // Runs after the case's process group is killed. script(1) starts a session of its own, so a failed case can leave a
  // process outside that group, still holding the FIFO. It can also leave a read-only folder that rmSync cannot empty.
  onTestFinished(({ task }) => {
    if (task.result?.state === "fail")
      spawnSync("bash", ["-c", END_HOLDERS, "bash", join(dir, "hold")], { stdio: "inherit" });
    spawnSync("chmod", ["-R", "u+w", dir], { stdio: "inherit" });
  });
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  // Where need node finds the real one, as test_helper's isolate notes it in Bats.
  env.TEST_REAL_PATH = dirname(process.execPath);
  // A desk agent linked into the case's bin runs the bercail beside it, else the installed one on PATH.
  writeFileSync(join(bin, "bercail"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash"

# Bats' skip: the case ends, teardown runs, and it reports skipped with this reason.
skip() {
  printf '%s' "$1" >"$BATS_TEST_TMPDIR/skipped"
  exit 0
}

setup() {
  # A flag value can contain a newline; pipelines that check it must still fail the test.
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  hash -r
  # A key in the environment would show up as key=none failing. Tests that want one set it inline.
  unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
  need node
  ln -s "$ROOT/lib" "$BATS_TEST_TMPDIR/lib"
  fake_pi
  # The guard, as bercail update puts it: a Pi command that does not load it gets it.
  GUARD="$HOME/.local/share/bercail/pi/extensions/guard.ts"
  mkdir -p "${"${GUARD%/*}"}"
  : >"$GUARD"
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

# The fake Pi prints its argv and the Anthropic key it got, and a version new enough for a restore.
fake_pi() {
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
[[ "$1" != --version ]] || { echo 99.0.0; exit 0; }
printf 'pi'
for a in "$@"; do printf ' [%s]' "$a"; done
printf ' key=%s\n' "${"${ANTHROPIC_API_KEY:-none}"}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# Fake hc: a labelled desk unless a test says otherwise. Records land under the test HOME.
# Its events are $EVENTS, then a heartbeat every 0.2s, as hc's own wake the
# watcher: it sees its agent go and closes the stream. It notes its pid to be checked.
# Its sweeps ask the compiled bercail which folders may go.
arrange_record() {
  export HC_TERMINAL_ID=t9
  RECORDS="$XDG_STATE_HOME/bercail/desk-sessions"
  EVENTS="$BATS_TEST_TMPDIR/events"
  : >"$EVENTS"
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<HC
#!/usr/bin/env bash
printf '%s token=%s\n' "\$1" "\${OSC7577_TOKEN-unset}" >>"$BATS_TEST_TMPDIR/hc-env"
case "\$1" in
  get) cat "$BATS_TEST_TMPDIR/terminal.json" ;;
  events)
    printf '%s\n' "\$PPID" >"$BATS_TEST_TMPDIR/watcher.pid"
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

# The line bercail desk restore types for RECORD (JSON): the compiled restore
# through bin/bercail, the record put at t8, a bare desk shell to an hc of its
# own that logs what it is sent. Every other terminal is a shell that is no desk:
# it is left alone, and holds no session.
restore_types() {
  local box="$BATS_TEST_TMPDIR/restore"
  need node
  mkdir -p "$box"
  jq '.address = "t8"' <<<"$1" >"$RECORDS/t8.json"
  printf '#!/bin/sh\n[ "$*" = "-eo args=" ]\n' >"$box/ps"
  printf '#!/bin/sh\necho "$(date +%%s).0 host systemd[1]: Unmounted."\n' >"$box/journalctl"
  cat >"$box/hc" <<'HC'
#!/usr/bin/env bash
labels='{"bercail.role":"agent","bercail.space":"sp1"}'
[[ "$2" == t8 ]] || labels='{}'
case "$1" in
  ls) echo '{"terminals":[{"address":"t8","state":"live"}]}' ;;
  get) printf '{"address":"%s","state":"live","reason":null,"pid":7,"foreground":{"name":"bash","pid":7,"argv":["bash"]},"labels":%s}\n' "$2" "$labels" ;;
  send) printf '%s' "$3" >"${"${0%/*}"}/sent" ;;
esac
HC
  chmod +x "$box/ps" "$box/journalctl" "$box/hc"
  PATH="$box:$PATH" HC_BIN="$box/hc" "$ROOT/bin/bercail" desk restore >"$box/out" 2>&1 || fail "restore: $(cat "$box/out")" || return
  cat "$box/sent"
  rm -f "$RECORDS/t8.json" "$box/sent"
}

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
  printf '#!/usr/bin/env bash\nexec sleep "${"${AGENT_LIFE:-2}"}"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# The prompt run that writes issue bercail-0uo. The resume case keeps that issue;
# the shell script did this in the previous case, so each @test rebuilds it.
seed_issue() {
  arrange_record
  desk --prompt 'Your job is beads issue bercail-0uo. Run it.' pi --verbose >/dev/null
}

# A bstack lead with a model and a thinking level, as bercail update writes it.
arrange_lead() {
  LEAD="$HOME/.local/share/bercail/pi/lead.json"
  mkdir -p "$(dirname "$LEAD")"
  jq -n '$ARGS.positional' --args -- pi --model claude-bridge/opus:high -e "$GUARD" \
    --append-system-prompt "/a b/instructions.md" --skill /s >"$LEAD"
}

gpt_profile() {
  FALLBACK="${"${GUARD%/*}"}/fallback.ts"
  : >"$FALLBACK"
  : >"${"${GUARD%/*}"}/provider-error.ts"
  : >"${"${GUARD%/*}"}/model-pin.ts"
  printf 'gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.2-sol#high\n' >"${"${GUARD%/*}"}/../models"
}

# Keep Pi alive through the start sweep. Only the watcher can write the next report.
pi_waits_for_start_sweep() {
  declare -f wait_for fail >>"$BATS_TEST_TMPDIR/bin/pi"
  cat >>"$BATS_TEST_TMPDIR/bin/pi" <<'PI'
report="$XDG_STATE_HOME/bercail/tmp-sweep.json"
wait_for '[[ -s "$report" && -s "$BATS_TEST_TMPDIR/watcher.pid" ]]' || exit 1
flock -w 10 "$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock" mv "$report" "$report.start" || exit 1
PI
}

# Run both sweeps with a desk at $1 and an old temp entry containing $2.
sweep_aged() {
  arrange_record
  mkdir -p "$1" "$2"
  touch "$2/uncommitted"
  find "$BERCAIL_TMP_ROOT/project" -exec touch -d '3 days ago' {} +
  pi_waits_for_start_sweep
  (cd "$1" && TMPDIR="${"${3:-$TMPDIR}"}" desk pi) >/dev/null
  wait_for '[[ -s "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]]'
  [[ -f "$2/uncommitted" ]] || fail "the sweep removed $2"
}

# Keep Pi running until the watcher has started its event stream.
watch_events() {
  printf 'for _ in {1..100}; do [[ -s "$BATS_TEST_TMPDIR/events.pid" ]] && exit 0; sleep 0.1; done; exit 1\n' >>bin/pi
  desk pi >/dev/null
}

# A hook may choose the sweep root by cwd even when its own path is absolute.
check_sweep_hook() {
  local report="$XDG_STATE_HOME/bercail/tmp-sweep.json"
  arrange_record
  cd "$BATS_TEST_TMPDIR" || return 1
  mkdir configured-tmp
  cat >startup <<'HOOK'
if [[ ${"${0##*/}"} == bercail && $PWD == "$BATS_TEST_TMPDIR" ]]; then
  export BERCAIL_TMP_ROOT="$PWD/configured-tmp"
fi
HOOK
  BASH_ENV="$1" desk pi >/dev/null
  wait_for '[[ -s "$report" ]]'
  expect "$(jq -r .root "$report")" "$BATS_TEST_TMPDIR/configured-tmp" "the sweep's temp root"
}

# A kept desk, and a Pi new enough for the lead that prints its argv, pid,
# folder, role and resume token, and leaves a mark that it ran.
keep_desk() { # [keep] [labels]
  local labels='{"bercail.role":"agent","bercail.space":"sp1"}'
  printf '{"state":"live","keep":%s,"labels":%s}\n' "${"${1:-true}"}" "${"${2:-$labels}"}" >"$BATS_TEST_TMPDIR/terminal.json"
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<AGENT
#!/usr/bin/env bash
[[ "\$1" != --version ]] || { echo 99.0.0; exit 0; }
: >"$BATS_TEST_TMPDIR/pi-ran"
printf 'pi'
for a in "\$@"; do printf ' [%s]' "\$a"; done
printf ' pid=%s cwd=%s role=%s reserved=%s token=%s term=%s\n' "\$\$" "\$PWD" "\${BERCAIL_ROLE:-none}" "\${BERCAIL_TASK_RESERVED-unset}" "\${OSC7577_TOKEN-unset}\${RESUME_TOKEN:+/leaked}" "\$TERM \${COLORTERM:-}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
}

# Omarchy generates its current Pi theme and copies it into AGENT_DIR, as each
# theme switch does. Pi watches the copy, so a desk on it follows the next switch.
omarchy_pi_theme() { # agent_dir
  mkdir -p "$HOME/.local/state/omarchy/current/theme" "$1/themes"
  : >"$HOME/.local/state/omarchy/current/theme/pi.json"
  : >"$1/themes/omarchy-system.json"
}

# A desk as Herdr resumes it: a kept terminal, its record from the last run, and
# today's lead.
arrange_resume() { # role args
  arrange_record
  keep_desk
  WORK="$BATS_TEST_TMPDIR/work dir"
  mkdir -p "$WORK" "$RECORDS" "$HOME/.local/share/bercail/pi"
  jq -n --arg guard "$GUARD" '["pi", "--model", "lead/m:high", "-e", "npm:pi-claude-bridge@0.13.0", "-e", $guard]' >"$HOME/.local/share/bercail/pi/lead.json"
  jq -n --arg cwd "$WORK" --arg pi "$BATS_TEST_TMPDIR/bin/pi" --arg role "$1" --argjson args "$2" \
    '{address: "t9", session: "0199-s", cwd: $cwd, harness: "pi", pi: $pi, issue: "bercail-r1", issue_title: "Resume it",
      space: "sp1", role: $role, args: $args, pid: 1}' >"$RECORDS/t9.json"
}
}`);
  // setup, the case and teardown share one subshell, as in Bats: the shell that
  // sourced this must not hold the FIFO teardown waits on. A teardown that fails
  // fails the case.
  await direct(`desk_case() {${body}\n}\n(trap teardown EXIT; setup; desk_case)`);
  const skipped = join(dir, "skipped");
  if (!existsSync(skipped)) return;
  const reason = readFileSync(skipped, "utf8");
  if (!ctx) throw new Error(`a case with no ctx skipped: ${reason}`);
  ctx.skip(reason);
}

it("the desk runs the Pi lead from lead.json, with the desk extension and no Anthropic env", async () => {
  await deskCase(String.raw`
  local got LEAD EXT
  LEAD="$HOME/.local/share/bercail/pi/lead.json"
  EXT="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
  got="$(desk 2>&1)" && fail "a bstack desk without its lead should not start: $got"
  [[ "$got" == *"lead.json is missing, or is not a Pi command; run bercail update"* ]] || fail "missing lead says what to run: $got"
  mkdir -p "$(dirname "$LEAD")" "$(dirname "$EXT")"
  jq -n '$ARGS.positional' --args -- pi --model claude-bridge/opus:high --append-system-prompt "/a b/instructions.md" >"$LEAD"
  expect "$(ANTHROPIC_API_KEY=secret desk --prompt 'Do bercail-1')" \
    "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--model] [claude-bridge/opus:high] [--append-system-prompt] [/a b/instructions.md] [Do bercail-1] key=none" \
    "bstack runs the lead, the prompt as its first message, without an API key, with the guard it lacked"
  : >"$EXT"
  expect "$(desk)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [$EXT] [--model] [claude-bridge/opus:high] [--append-system-prompt] [/a b/instructions.md] key=none" \
    "the lead loads the desk extension"
  expect "$(desk pi -e "$EXT" --verbose)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [$EXT] [--verbose] key=none" "the desk extension is loaded once"
  expect "$(desk pi -- '- a message')" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [$EXT] [--] [- a message] key=none" "the extension comes before --"`);
});

it("on restart the desk polls after other extensions, without splitting flags or reading the message", async () => {
  await deskCase(String.raw`
  local ext="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
  mkdir -p "$(dirname "$ext")"
  : >"$ext"
  local want="pi [--no-extensions] [--append-system-prompt] [] [--session] [saved] [-e] [$GUARD] [--extension] [startup.ts] [-e] [$ext] [--name] [-e] [--tools] [read] [--] [-e] [$ext] key=none"
  expect "$(desk pi --session saved -e "$GUARD" --extension startup.ts --name -e --tools read -- -e "$ext")" \
    "$want" "the message cannot suppress the desk extension"
  expect "$(desk pi --session saved -e "$ext" -e "$GUARD" --extension "$(dirname "$ext")/./bercail-desk.ts" --extension startup.ts --name -e --tools read -- -e "$ext")" \
    "$want" "even a saved command naming the desk extension loads it once, last"
  ln -s "$ext" "$HOME/link.ts"
  expect "$(desk pi -e "$HOME/link.ts" -e "file://$ext" -e '~/.local/share/bercail/pi-extensions/bercail-desk.ts' -e startup.ts)" \
    "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [startup.ts] [-e] [$ext] key=none" \
    "the same file through a link, file URL or home path cannot start a second poller"`);
});

// Pi on the backend would wl-copy to that machine's clipboard; OSC 52 reaches the
// Herdr window that shows the desk, a client's included.
it("the desk starts Pi with PI_CLIPBOARD_OSC52=1", async () => {
  await deskCase(String.raw`
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
printf 'osc52=%s\n' "${"${PI_CLIPBOARD_OSC52:-unset}"}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  expect "$(PI_CLIPBOARD_OSC52='' desk pi)" "osc52=1" "Pi gets PI_CLIPBOARD_OSC52=1"`);
});

it("git in the desk's Pi opens no editor: a commit with no -m returns at once", async () => {
  await deskCase(String.raw`
  pi_runs_git_editors
  no_git_editor_opened "$(GIT_MERGE_AUTOEDIT=yes desk pi)"`);
});

it("GPT-only custom Pi commands keep the guard and quota handler exactly once before any message", async () => {
  await deskCase(String.raw`
  gpt_profile
  local out
  out="$(desk pi --model openai/gpt-6.3-astra --name "$FALLBACK" -- -e "$FALLBACK")"
  [[ "$out" == *"[-e] [$GUARD]"* && "$out" == *"[-e] [$FALLBACK]"*"[--model]"* ]] || fail "$out"
  out="$(desk pi --model openai/gpt-6.3-astra --extension "$FALLBACK")"
  [[ "$out" == *"[--extension] [$FALLBACK]"* && "$out" != *"[-e] [$FALLBACK]"* ]] || fail "$out"`);
});

it("review-pr gets the judge seat in mixed and GPT-only mode, not from a name or message", async () => {
  await deskCase(String.raw`
  local review="${"${GUARD%/*}"}/review.ts"
  : >"$review"
  printf '#!/bin/sh\necho "$BERCAIL_GPT_SEAT"\n' >"$BATS_TEST_TMPDIR/bin/pi"
  expect "$(desk pi --model openai/gpt-6.3-astra --extension "$review")" judge 'mixed review desk'
  gpt_profile
  expect "$(desk pi --model openai/gpt-6.3-astra --name "$review" -- -e "$review")" gpt 'work desk'
  expect "$(desk pi --model openai/gpt-6.2-sol --extension "$review")" judge 'review desk'`);
});

it("GPT-only resumes the saved model and accepts manual Pi choices without losing the guard", async () => {
  await deskCase(String.raw`
  arrange_resume '' "$(jq -cn --arg guard "$GUARD" '["--model","fake/saved:high","-e",$guard]')"
  gpt_profile
  local out
  out="$(desk --resume)"
  [[ "$out" == *"[-e] [$FALLBACK]"*"[--session-id] [0199-s]"*"[--model] [fake/saved:high]"*"[-e] [$GUARD]"* ]] || fail "$out"
  out="$(desk pi --session-id 0199-s --model=fake/manual)"
  [[ "$out" == *"[-e] [$GUARD]"*"[--session-id] [0199-s] [--model=fake/manual]"* ]] || fail "$out"
  out="$(desk pi --session saved.jsonl)"
  [[ "$out" == *"[-e] [$GUARD]"*"[--session] [saved.jsonl]"* && "$out" != *'[--model]'* ]] || fail "$out"`);
});

it("GPT-only refuses to start without the quota handler or a file it imports", async () => {
  await deskCase(String.raw`
  local rel out
  for rel in fallback.ts model-pin.ts provider-error.ts; do
    gpt_profile
    rm -f "${"${GUARD%/*}"}/$rel"
    if out="$(desk pi --model openai/gpt-6.3-astra -e "$FALLBACK" 2>&1)"; then fail "started: $out"; fi
    [[ "$out" == *"$rel"* ]] || fail "$out"
  done`);
});

it("GPT-only new lead dispatch refuses Claude, the judge model and a stale default", async () => {
  await deskCase(String.raw`
  arrange_lead
  gpt_profile
  local got model
  for model in claude-bridge/fable openai/gpt-6.2-sol:low ''; do
    got="$(desk --model "$model" 2>&1)" && fail "started $got"
    [[ "$got" == *GPT-only* ]] || fail "$got"
  done
  [[ "$(desk --model openai/gpt-6.3-astra:medium)" == *'[openai/gpt-6.3-astra:medium]'* ]]`);
});

it("--model swaps the lead's model and changes nothing else", async () => {
  await deskCase(String.raw`
  arrange_lead
  expect "$(desk --prompt 'Do bercail-1' --model claude-bridge/fable:high)" \
    "pi [--no-extensions] [--append-system-prompt] [] [--model] [claude-bridge/fable:high] [-e] [$GUARD] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [Do bercail-1] key=none" \
    "the lead runs on the given model, the rest of its argv as it was"
  expect "$(desk --model claude-bridge/fable:low --prompt x)" \
    "pi [--no-extensions] [--append-system-prompt] [] [--model] [claude-bridge/fable:low] [-e] [$GUARD] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [x] key=none" \
    "the options come in either order"
  expect "$(desk --model m2 pi --model=m1 --verbose)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--model=m2] [--verbose] key=none" "an equals --model is swapped in place"
  expect "$(desk --model m2 pi --verbose -- --model)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--model] [m2] [--verbose] [--] [--model] key=none" \
    "a Pi command with no --model gets one; a message after -- is not a flag"
  local got
  got="$(desk --model m2 other --verbose 2>&1)" && fail "--model on a command that is not Pi should fail: $got"
  [[ "$got" == *"--model is for Pi"* ]] || fail "not-Pi message: $got"`);
});

it("a desk on --model records it, and its resume relaunches on it", async () => {
  await deskCase(String.raw`
  local cmd
  arrange_lead
  arrange_record
  ln -s "$ROOT/bin/bercail-desk-agent" "$BATS_TEST_TMPDIR/bin/bercail-desk-agent"
  desk --prompt 'Your job is beads issue bercail-ev6. Run it.' --model claude-bridge/fable:high >/dev/null
  expect "$(record '.args[0:2]')" '["--model","claude-bridge/fable:high"]' "the record's flags carry the swapped model"
  cmd="$(restore_types "$(record '.session = "0199-r"')")" || return
  expect "$(bash -c "$cmd")" \
    "pi [--no-extensions] [--append-system-prompt] [] [--session-id] [0199-r] [--model] [claude-bridge/fable:high] [-e] [$GUARD] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] key=none" \
    "the resumed desk runs Pi on the model it had"`);
});

it("--role autopilot runs the lead as bstack's autopilot, and its record restores a plain lead", async () => {
  await deskCase(String.raw`
  local prompt got
  arrange_lead
  arrange_record
  prompt="$HOME/.local/share/bercail/pi/agents/bstack-autopilot.md"
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
printf 'pi'
for a in "$@"; do printf ' [%s]' "$a"; done
printf ' role=%s\n' "${"${BERCAIL_ROLE:-none}"}"
AGENT
  expect "$(desk --prompt 'Your job is beads issue bercail-ap1. Run it.' --role autopilot)" \
    "pi [--no-extensions] [--append-system-prompt] [] [--append-system-prompt] [$prompt] [--model] [claude-bridge/opus:high] [-e] [$GUARD] [--append-system-prompt] [/a b/instructions.md] [--skill] [/s] [Your job is beads issue bercail-ap1. Run it.] role=autopilot" \
    "the autopilot desk gets its role and prompt"
  record '.args' | jq -e 'index("--append-system-prompt") as $i | .[$i + 1] == "/a b/instructions.md" and (any(.[]; contains("bstack-autopilot")) | not)' >/dev/null \
    || fail "a restore must not replay the autopilot prompt without its role: $(record .args)"
  got="$(desk --role lead 2>&1)" && fail "only autopilot is a desk role: $got"
  [[ "$got" == *"--role takes autopilot"* ]] || fail "$got"`);
});

it("a given command runs as is; a given pi gets the desk extension and no Anthropic env", async () => {
  await deskCase(String.raw`
  local EXT
  EXT="$HOME/.local/share/bercail/pi-extensions/bercail-desk.ts"
  mkdir -p "$(dirname "$EXT")" "$XDG_CONFIG_HOME/bercail"
  : >"$EXT"
  # The switch an older config may still carry is not read.
  printf '[bstack]\nenabled = false\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  expect "$(ANTHROPIC_API_KEY=mine desk pi --prompt x)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [$EXT] [--prompt] [x] key=none" "a given pi command"
  expect "$(desk --prompt x other --verbose)" "other [--verbose] [x]" "a given command runs as is, the prompt last"`);
});

it("desk Pi drops inherited BD_* for its first bd show, but other commands keep them", async () => {
  await deskCase(String.raw`
  arrange_lead
  export BD_ALLOW_MIGRATE=1 BD_ALLOW_REMOTE_MIGRATE=1 BD_OTHER=sentinel BEADS_ACTOR=desk
  printf '%s\n' '#!/bin/sh' 'exec bd show bercail-1' >"$BATS_TEST_TMPDIR/bin/pi"
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$* $BEADS_ACTOR" "${"${!BD_@}"}"
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  expect "$(desk --prompt 'Run bd show bercail-1')" 'show bercail-1 desk' 'Pi reads the issue as the desk'
  expect "$(desk bash -c 'echo "$BD_ALLOW_MIGRATE $BD_ALLOW_REMOTE_MIGRATE $BD_OTHER"')" '1 1 sentinel' 'non-Pi command'`);
});

it("a Pi command that loads no guard gets it, the reviewer's gate stands in for it, and no Pi starts without one", async () => {
  await deskCase(String.raw`
  local out cmd review="$HOME/.local/share/bercail/pi/extensions/review.ts"
  arrange_lead
  arrange_record
  expect "$(desk pi --append-system-prompt "$GUARD" -- -e "$GUARD")" \
    "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--append-system-prompt] [$GUARD] [--] [-e] [$GUARD] key=none" \
    "a flag's value or a message naming the guard does not load it"
  expect "$(record .args)" "$(jq -cn --arg g "$GUARD" '["--append-system-prompt", $g]')" "the record keeps the command's own flags"
  expect "$(desk pi --session -e "$GUARD")" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--session] [-e] [$GUARD] key=none" \
    "nor does a session named -e"
  # Pi takes --agent-dir and its word out before it parses the rest: here -e is that word.
  expect "$(desk pi --name --agent-dir -e "$GUARD")" \
    "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--name] [--agent-dir] [-e] [$GUARD] key=none" \
    "nor an -e that Pi takes as --agent-dir's folder"
  expect "$(desk pi -e "$GUARD")" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] key=none" "a command that loads the guard gets no second"
  out="$(desk pi -e "$review" --tools read 2>&1)" && fail "the reviewer started without its gate: $out"
  expect "$out" "bercail-desk-agent: $review is missing, and no Pi starts without it; run bercail update" "no reviewer's gate"
  : >"$review"
  expect "$(desk pi -e "$review" --tools read)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$review] [--tools] [read] key=none" \
    "review-pr's reviewer runs on its own read-only gate"
  rm "$GUARD" "$RECORDS/t9.json"
  for cmd in "pi --verbose" "--role autopilot" "" "pi -e $GUARD -p hi"; do
    # shellcheck disable=SC2086
    out="$(desk $cmd 2>&1)" && fail "started without the guard: $cmd: $out"
    expect "$out" "bercail-desk-agent: $GUARD is missing, and no Pi starts without it; run bercail update" "$cmd"
  done
  [[ ! -e "$RECORDS/t9.json" ]] || fail "a desk that did not start was recorded: $(cat "$RECORDS/t9.json")"
  expect "$(desk pi -e "$review")" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$review] key=none" "the reviewer needs no guard"
  expect "$(desk pi --name -- -e "$review")" "pi [--no-extensions] [--append-system-prompt] [] [--name] [--] [-e] [$review] key=none" \
    "a -- used as the name does not end Pi's flags"
  expect "$(desk other)" "other" "a command that is not Pi has no guard to load"`);
});

it("a desk writes its record and its command stays the same", async () => {
  await deskCase(String.raw`
  local got
  arrange_record
  got="$(desk --prompt 'Your job is beads issue bercail-0uo. Run it.' pi --verbose)"
  expect "$got" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--verbose] [Your job is beads issue bercail-0uo. Run it.] key=none" \
    "the desk runs its command, with an empty append"
  expect "$(record '[.address, .session, .harness, .issue, .issue_title, .space, .args]')" \
    '["t9","","pi","bercail-0uo","","sp1",["--verbose"]]' "a record, with the prompt out of its flags"
  expect "$(record .cwd | jq -r .)" "$PWD" "the record has the folder"`);
});

it("the record names the pi the desk's PATH found, and a resume on that path keeps it", async () => {
  await deskCase(String.raw`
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
  expect "$(record .pi | jq -r .)" "$BATS_TEST_TMPDIR/work/tools/pi" "a pi found on a relative PATH entry is recorded absolute"`);
});

it("a child issue's record keeps its dotted id, and a sentence's period is not part of it", async () => {
  await deskCase(String.raw`
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"bercail-237.15","bercail.issue_title":"Discuss"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is beads issue bercail-237.15: Discuss. Run it.' pi >/dev/null
  expect "$(record '[.issue, .issue_title]')" '["bercail-237.15","Discuss"]' "the record names the child issue, as its label does"
  desk --prompt 'Your job is beads issue bercail-237.15. Run it.' pi >/dev/null
  expect "$(record .issue)" '"bercail-237.15"' "the period that ends the sentence is not in the id"`);
});

it("a trail desk's record names its trail, as dispatch's follow-ups check it", async () => {
  await deskCase(String.raw`
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"trail:12","bercail.issue_title":"Measure it"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is trail:12: Measure it. Run ${"`bercail job show trail:12`"} (its body and comments) and do the work it describes.' pi >/dev/null
  expect "$(record '[.issue, .issue_title]')" '["trail:12","Measure it"]' "the record names the trail, as its label does"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"trail:13","bercail.issue_title":"Migrate beads issue app-9"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is trail:13: Migrate beads issue app-9. Run ${"`bercail job show trail:13`"} (its body and comments) and do the work it describes.' pi >/dev/null
  expect "$(record .issue)" '"trail:13"' "a beads id in the trail's title is not the job"`);
});

it("a resume keeps session, flags and issue", async () => {
  await deskCase(String.raw`
  seed_issue
  desk pi --session-id 0199-given --verbose >/dev/null
  expect "$(record '[.session, .issue, .args]')" '["0199-given","bercail-0uo",["--verbose"]]' \
    "a resume names its session and keeps the terminal's issue"`);
});

it("the desk record takes issue_title from the label, and a resume keeps it", async () => {
  await deskCase(String.raw`
  arrange_record
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"bercail-0uo","bercail.issue_title":"Short title"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk --prompt 'Your job is beads issue bercail-0uo: Short title. Run it.' pi --verbose >/dev/null
  expect "$(record .issue_title)" '"Short title"' "title comes from the label when it names the issue"
  printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1","bercail.issue":"other-1","bercail.issue_title":"Wrong"}}\n' >"$BATS_TEST_TMPDIR/terminal.json"
  desk pi --session-id 0199-kept --verbose >/dev/null
  expect "$(record '[.issue, .issue_title, .session]')" '["bercail-0uo","Short title","0199-kept"]' \
    "resume keeps the title when the label names a different issue"`);
});

it("Pi records its session and resume-safe flags", async () => {
  await deskCase(String.raw`
  local got
  arrange_record
  got="$(desk --prompt 'Your job is beads issue bercail-yql. Run it.' pi --model m:high -e /x.ts --skill /s 'native')"
  expect "$got" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--model] [m:high] [-e] [/x.ts] [--skill] [/s] [native] [Your job is beads issue bercail-yql. Run it.] key=none" \
    "a Pi desk runs its argv, with an empty append"
  expect "$(record '[.session, .harness, .issue, .args]')" '["","pi","bercail-yql",["--model","m:high","-e","/x.ts","--skill","/s"]]' \
    "Pi keeps flag values, not its first messages"
  desk pi --session-id 0199-a --thinking high -- 'a message' >/dev/null
  expect "$(record '[.session, .issue, .args]')" '["0199-a","bercail-yql",["--thinking","high"]]' \
    "Pi's resume names its session and keeps the terminal's issue"
  desk pi --session=0199-b -c --resume --fork 0199-c --name desk >/dev/null
  expect "$(record '[.session, .args]')" '["",["--name","desk"]]' \
    "Pi does not replay continue, resume or fork beside its session"
  desk pi --session 0199-d --continue --verbose >/dev/null
  expect "$(record '[.session, .args]')" '["",["--verbose"]]' \
    "--continue is dropped and the session flag is not recorded twice"
  desk pi --session-id=0199-e --verbose >/dev/null
  expect "$(record '[.session, .args]')" '["0199-e",["--verbose"]]' "an equals session flag is recorded once"`);
});

it("a multiline flag value is one argument", async () => {
  await deskCase(String.raw`
  local prompt
  arrange_record
  prompt=$'You review.\nRead only the stack.'
  desk pi --append-system-prompt "$prompt" >/dev/null
  expect "$(record .args)" "$(jq -cn --arg p "$prompt" '["--append-system-prompt", $p]')" \
    "multiline flag values remain one argument"`);
});

it("a failed gate reader cannot start Pi even if it printed a complete answer", async () => {
  await deskCase(String.raw`
  arrange_record
  printf '%s\n' '#!/bin/sh' 'printf "\0\0\0\0\0\0\0%s\0" 1' 'exit 1' >"$BATS_TEST_TMPDIR/bin/node"
  local out
  if out="$(desk pi --verbose 2>&1)"; then fail "started: $out"; fi
  expect "$out" "bercail-desk-agent: cannot read Pi flags; run bercail update" "gate read failed"
  [[ ! -e "$RECORDS/t9.json" ]] || fail "a desk that did not start left a record"`);
});

it("a private Pi flag stays off the gate and record helpers' command lines", async () => {
  await deskCase(String.raw`
  arrange_record
  cd "$BATS_TEST_TMPDIR"
  local tool
  for tool in node jq; do
    cp "$(type -P "$tool")" "bin/$tool.real"
    printf '#!/bin/sh\ncase "$*" in *sk-canary*) touch "$BATS_TEST_TMPDIR/leaked";; esac\nexec "$0.real" "$@"\n' >"bin/$tool"
    chmod +x "bin/$tool"
  done
  desk pi --api-key sk-canary >/dev/null
  expect "$(record .args)" '["--api-key","sk-canary"]' 'private flags'
  [[ ! -e leaked ]] || fail "a helper received the key on argv"`);
});

it("a stale FIFO cannot hold up a desk's record writer", async () => {
  await deskCase(String.raw`
  arrange_record
  mkdir -p "$RECORDS"
  mkfifo "$RECORDS/t9.json"
  printf '%s\0' t9 "$$" "$PWD" pi '' '' '' --session-id fresh |
    timeout --foreground -k 1 10 node "$ROOT/src/main.ts" desk remember >/dev/null || fail 'writer blocked'
  [[ -f "$RECORDS/t9.json" ]] || fail 'FIFO not replaced'
  expect "$(record .session)" '"fresh"' 'fresh record'`);
});

it("records are private, and an existing dir is left as it was", async () => {
  await deskCase(String.raw`
  arrange_record
  rm -rf "$RECORDS"
  mkdir -p "$XDG_STATE_HOME/bercail"
  (umask 0600; desk pi --verbose >/dev/null)
  expect "$(stat -c %a "$RECORDS")" 700 "a new desk-sessions dir is private"
  expect "$(stat -c %a "$RECORDS/t9.json")" 600 "the record is private"
  chmod 755 "$RECORDS"
  (umask 022; desk pi --verbose >/dev/null)
  expect "$(stat -c %a "$RECORDS")" 755 "an existing desk-sessions dir keeps its mode"
  expect "$(stat -c %a "$RECORDS/t9.json")" 600 "rewriting the record stays private"
  printf '#!/usr/bin/env bash\numask\n' >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  expect "$(umask 022; desk pi)" 0022 "the agent keeps the umask it was started with"`);
});

it("headless runs and other commands get no record", async () => {
  await deskCase(String.raw`
  local headless
  arrange_record
  rm -f "$RECORDS/t9.json"
  for headless in "pi -p hi" "pi --model m --print hi" "pi --print=hi" "pi --verbose -p hi"; do
    # shellcheck disable=SC2086
    desk $headless >/dev/null
    [[ ! -e "$RECORDS/t9.json" ]] || fail "headless run got a record: $headless"
  done
  desk other --verbose >/dev/null
  [[ ! -e "$RECORDS/t9.json" ]] || fail "a command that is not Pi got a record"`);
});

it("no record outside a desk, and a failure never stops the desk", async () => {
  await deskCase(String.raw`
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
  [[ ! -e "$RECORDS/t9.json" ]] || fail "hc down: no record"`);
});

it("hc status cannot overwrite the selected session", async () => {
  await deskCase(String.raw`
  arrange_record
  pi_sleeps
  status() { jq -cn --argjson r "$1" '{jsonrpc: "2.0", method: "event", params: {type: "status", terminal: "t9", data: {records: $r}}}'; }
  { status '{"0199-second":{"app":"pi"}}'; } >"$EVENTS"
  AGENT_LIFE=1 desk pi --session-id 0199-given >/dev/null
  expect "$(record .session)" '"0199-given"' "hc reports do not replace the selected session"`);
});

it("the record names the running agent", async () => {
  await deskCase(String.raw`
  local pid
  arrange_record
  pi_sleeps
  : >"$EVENTS"
  AGENT_LIFE=30 "$ROOT/bin/bercail-desk-agent" pi >/dev/null &
  pid=$!
  wait_for '[[ -f "$RECORDS/t9.json" && "$(record .pid 2>/dev/null)" == "$pid" ]]'
  kill "$pid"
  wait "$pid" 2>/dev/null || true`);
});

it("the watcher goes when the agent does", async () => {
  await deskCase(String.raw`
  arrange_record
  pi_sleeps
  AGENT_LIFE=1 desk pi >/dev/null
  wait_for '[[ -s "$BATS_TEST_TMPDIR/events.pid" ]] && ! kill -0 "$(cat "$BATS_TEST_TMPDIR/events.pid")" 2>/dev/null'`);
});

it("Pi runs in the desk folder but neither scratch sweep runs there", async () => {
  await deskCase(String.raw`
  local work="$BATS_TEST_TMPDIR/work" dead out
  arrange_record
  keep_desk
  mkdir "$work"
  # Leave one folder for the start sweep, and keep Pi alive until that sweep finishes.
  sleep 0 &
  dead=$!
  wait "$dead"
  "$ROOT/bin/bercail" scratch dir "$dead" >/dev/null
  cat >>"$BATS_TEST_TMPDIR/bin/pi" <<'PI'
for _ in $(seq 1 100); do [[ -s "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]] && exit 0; sleep 0.1; done
exit 1
PI
  cat >"$BATS_TEST_TMPDIR/bin/rm" <<RM
#!/usr/bin/env bash
[[ "\${!#}" != "\$BERCAIL_SCRATCH_ROOT"/[0-9]* ]] || pwd >>"$BATS_TEST_TMPDIR/sweeps"
exec "$(type -P rm)" "\$@"
RM
  chmod +x "$BATS_TEST_TMPDIR/bin/rm"
  # Even an absolute startup hook must run before the sweeps leave the desk.
  printf 'if [[ ${"${0##*/}"} == bercail ]]; then echo "$PWD" >>"$BATS_TEST_TMPDIR/hooks"; fi\n' >"$work/startup"
  out="$(cd "$work" && BASH_ENV="$work/startup" desk pi)"
  [[ "$out" == *" cwd=$work "* ]] || fail "Pi ran elsewhere: $out"
  wait_for '[[ ! -d "$BERCAIL_SCRATCH_ROOT/$(record .pid)" ]]'
  expect "$(cat "$BATS_TEST_TMPDIR/sweeps")" $'/\n/' "start and exit scratch removals"
  expect "$(cat "$BATS_TEST_TMPDIR/hooks")" "$work"$'\n'"$work"$'\n'"$work" "scratch dir and sweep startup folders"`);
});

it("the exit sweep spares the desk inside an old temp folder", async () => {
  await deskCase(String.raw`
  local work="$BERCAIL_TMP_ROOT/project/checkout"
  # A lingering hc can also hold the checkout. Check the watcher's own fd at the scan.
  cat >"$BATS_TEST_TMPDIR/bin/node" <<'NODE'
#!/usr/bin/env bash
if [[ "$2 $3" == 'scratch old' && -e "$XDG_STATE_HOME/bercail/tmp-sweep.json.start" ]]; then
  watcher="$(<"$BATS_TEST_TMPDIR/watcher.pid")"
  for fd in /proc/"$watcher"/fd/*; do
    if [[ "$fd" -ef "$BERCAIL_TMP_ROOT/project/checkout" ]]; then : >"$BATS_TEST_TMPDIR/held"; fi
  done
fi
exec "$TEST_REAL_PATH/node" "$@"
NODE
  sweep_aged "$work" "$work"
  [[ -e "$BATS_TEST_TMPDIR/held" ]] || fail "the exit sweep did not hold the checkout open"`);
});

it("both sweeps spare the desk's inherited relative TMPDIR", async () => {
  await deskCase(String.raw`
  sweep_aged "$BATS_TEST_TMPDIR/work" "$BERCAIL_TMP_ROOT/project" ../system-tmp/project`);
});

it("a desk sweep protects the initial relative TMPDIR even if a startup hook replaces it", async () => {
  await deskCase(String.raw`
  local held="$BERCAIL_TMP_ROOT/project" work="$BATS_TEST_TMPDIR/work"
  need node
  mkdir "$held" "$work"
  touch -d '3 days ago' "$held/marker" "$held" "$BERCAIL_TMP_ROOT/old"
  printf 'export TMPDIR="$BATS_TEST_TMPDIR"\n' >"$work/startup"
  cd "$work"
  TMPDIR=../system-tmp/project BASH_ENV="$work/startup" BERCAIL_DESK_SWEEP=1 "$ROOT/bin/bercail" scratch sweep
  [[ ! -e "$BERCAIL_TMP_ROOT/old" ]] || fail "the sweep skipped an unheld file"
  [[ -f "$held/marker" ]] || fail "the sweep removed its inherited TMPDIR"`);
});

it("relative roots keep their spelling for scratch holders and resolve from the desk folder", async () => {
  await deskCase(String.raw`
  local box report="$XDG_STATE_HOME/bercail/tmp-sweep.json"
  arrange_record
  cd "$BATS_TEST_TMPDIR"
  box="$(mktemp -d desk.XXXXXXXX)"
  [[ ! -e "/$box" ]] || fail "fixture name already in use under /"
  export BERCAIL_SCRATCH_ROOT="$box/scratch" BERCAIL_TMP_ROOT="$box/temp"
  mkdir "$BERCAIL_TMP_ROOT"
  touch -d '3 days ago' "$BERCAIL_TMP_ROOT/old"
  printf 'printf "%%s" "$TMPDIR" >"$BATS_TEST_TMPDIR/seen"\n' >>bin/pi
  desk pi >/dev/null
  wait_for '[[ -s "$report" ]]'
  expect "$(jq -r .root "$report")" "$BERCAIL_TMP_ROOT" "the sweep's temp root"
  expect "$(cat seen)" "$BERCAIL_SCRATCH_ROOT/$(record .pid)" "Pi's scratch folder"
  [[ ! -e "$BERCAIL_TMP_ROOT/old" ]] || fail "the sweep missed the relative temp root"
  wait_for '[[ ! -d "$(cat seen)" ]]'`);
});

it("the watcher resolves a relative HC_SOCKET from the desk folder", async () => {
  await deskCase(String.raw`
  arrange_record
  cd "$BATS_TEST_TMPDIR"
  touch desk.sock
  mv -f bin/hc bin/fake-hc
  cat >bin/hc <<'HC'
#!/usr/bin/env bash
[[ ! -f "$HC_SOCKET" ]] || echo "$1" >>"$BATS_TEST_TMPDIR/socket-calls"
exec "$BATS_TEST_TMPDIR/bin/fake-hc" "$@"
HC
  chmod +x bin/hc
  HC_SOCKET=desk.sock watch_events
  expect "$(cat socket-calls)" $'get\nevents' "hc calls using the desk socket"`);
});

it("a relative BASH_ENV still selects the desk's temp sweep root", async () => {
  await deskCase(String.raw`
  check_sweep_hook ./startup`);
});

it("an absolute BASH_ENV can choose the sweep root by desk folder", async () => {
  await deskCase(String.raw`
  check_sweep_hook "$BATS_TEST_TMPDIR/startup"`);
});

it("both sweeps use the relative BERCAIL_LIB that allocated scratch", async () => {
  await deskCase(String.raw`
  local lib
  arrange_record
  cd "$BATS_TEST_TMPDIR"
  lib="$(mktemp -d lib.XXXXXXXX)"
  ln -s "$ROOT/lib/common.sh" "$lib/common.sh"
  printf 'echo "$1" >>"$BATS_TEST_TMPDIR/calls"\nsource "%s/lib/scratch.sh"\n' "$ROOT" >"$lib/scratch.sh"
  BERCAIL_LIB="$lib" desk pi >/dev/null
  wait_for '[[ $(wc -l <calls) -eq 3 ]]'
  expect "$(cat calls)" $'dir\nsweep\nsweep' "scratch calls using the desk library"`);
});

it("the watcher uses the desk's hc on a relative PATH", async () => {
  await deskCase(String.raw`
  local tools
  arrange_record
  cd "$BATS_TEST_TMPDIR"
  tools="$(mktemp -d tools.XXXXXXXX)"
  printf '#!/bin/bash\necho "$1" >>"$BATS_TEST_TMPDIR/local-hc"\nexec "$BATS_TEST_TMPDIR/bin/hc" "$@"\n' >"$tools/hc"
  chmod +x "$tools/hc"
  PATH="$tools:$PATH" watch_events
  grep -qx events local-hc || fail "the watcher used the fallback hc"`);
});

it("the desk runs on its own scratch TMPDIR, and its watcher sweeps it and a killed sibling's when the agent exits", async () => {
  await deskCase(String.raw`
  local root="$BERCAIL_SCRATCH_ROOT" seen
  arrange_record
  sleep 0 &
  local dead=$!
  wait "$dead"
  # Create the sibling's abandoned folder too late for the start sweep to take it.
  pi_waits_for_start_sweep
  cat >>"$BATS_TEST_TMPDIR/bin/pi" <<AGENT
printf '%s' "\$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
touch "\$TMPDIR/copy"
mkdir -p "$root/$dead" && : >"$root/.$dead"
AGENT
  desk pi >/dev/null
  seen="$(cat "$BATS_TEST_TMPDIR/seen")"
  [[ "$seen" =~ ^"$root"/[0-9]+$ ]] || fail "the desk's TMPDIR is <root>/<pid>: $seen"
  wait_for '[[ -s "$XDG_STATE_HOME/bercail/tmp-sweep.json" ]]'
  [[ ! -e "$seen" && ! -e "$root/$dead" ]] || fail "the exit sweep left desk or sibling scratch"`);
});

it("a desk's detached command keeps its scratch folder when proc hides it, until that command exits", async (ctx) => {
  await deskCase(
    String.raw`
  unshare --user --map-root-user --mount true 2>/dev/null || skip "no user namespace here"
  local root="$BERCAIL_SCRATCH_ROOT" seen child
  arrange_record
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<'AGENT'
#!/usr/bin/env bash
sleep 300 >/dev/null 2>&1 &
child=$!
printf '%s' "$child" >"$BATS_TEST_TMPDIR/child"
printf '%s' "$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
: >"$TMPDIR/payload"
mount --bind /dev/null "/proc/$child/environ"
awk '{$26 = 1; $28 = 0; $50 = 0; $51 = 0; print}' "/proc/$child/stat" >"$BATS_TEST_TMPDIR/stat"
mount --bind "$BATS_TEST_TMPDIR/stat" "/proc/$child/stat"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  unshare --user --map-root-user --mount "$ROOT/bin/bercail-desk-agent" pi >/dev/null
  seen="$(cat "$BATS_TEST_TMPDIR/seen")" child="$(cat "$BATS_TEST_TMPDIR/child")"
  # The watcher becomes its sweep, after it ends hc events.
  if ! wait_for '[[ -s "$BATS_TEST_TMPDIR/watcher.pid" ]] && ! kill -0 "$(cat "$BATS_TEST_TMPDIR/watcher.pid")" 2>/dev/null'; then
    kill "$child" 2>/dev/null || true
    fail "the desk's watcher did not finish its sweep"
  fi
  if [[ ! -f "$seen/payload" || ! -f "$root/.${"${seen##*/}"}" ]]; then
    kill "$child" 2>/dev/null || true
    fail "the watcher removed a live holder's folder or lease"
  fi
  kill "$child"
  wait_for '[[ "$(ps -o stat= -p "$child" 2>/dev/null)" == Z* ]] || ! kill -0 "$child" 2>/dev/null'
  "$ROOT/bin/bercail" scratch sweep >/dev/null
  [[ ! -e "$seen" && ! -e "$root/.${"${seen##*/}"}" ]] || fail "the ended holder's folder or lease stayed"`,
    ctx,
  );
});

it("a recorded desk's start sweeps your old temp dir entries by itself, while the agent runs", async () => {
  await deskCase(String.raw`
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
  wait "$pid" 2>/dev/null || true`);
});

it("a desk that exits while its start sweep still runs leaves no scratch: that sweep does not hold the folder", async () => {
  await deskCase(String.raw`
  local root="$BERCAIL_SCRATCH_ROOT" seen
  arrange_record
  # The start sweep passes the live agent's folder by, then looks at the temp
  # dir, with node. This node says it is there and waits to be let go (15s at
  # most); the agent ends once the sweep is in it.
  cat >"$BATS_TEST_TMPDIR/bin/node" <<NODE
#!/bin/sh
case " \$* " in *" scratch old "*)
  : >"$BATS_TEST_TMPDIR/in-look"
  for _ in \$(seq 1 150); do [ -e "$BATS_TEST_TMPDIR/let-go" ] && break; sleep 0.1; done ;;
esac
exec "$TEST_REAL_PATH/node" "\$@"
NODE
  cat >"$BATS_TEST_TMPDIR/bin/pi" <<PI
#!/usr/bin/env bash
printf '%s' "\$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
for _ in \$(seq 1 100); do [[ -e "$BATS_TEST_TMPDIR/in-look" ]] && break; sleep 0.1; done
PI
  chmod +x "$BATS_TEST_TMPDIR/bin/node" "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  desk pi >/dev/null
  seen="$(cat "$BATS_TEST_TMPDIR/seen")"
  [[ "$seen" == "$root"/* ]] || fail "no scratch TMPDIR: $seen"
  [[ -e "$BATS_TEST_TMPDIR/in-look" ]] || fail "the agent ended before the start sweep reached the temp dir"
  wait_for '[[ ! -e "$seen" ]]' || { : >"$BATS_TEST_TMPDIR/let-go"; return 1; }
  : >"$BATS_TEST_TMPDIR/let-go"`);
});

it("a desk with no watcher keeps the TMPDIR it was given, so it leaves no scratch", async () => {
  await deskCase(String.raw`
  local root="$BERCAIL_SCRATCH_ROOT"
  printf '#!/usr/bin/env bash\nprintf "%%s" "$TMPDIR" >"%s/seen"\n' "$BATS_TEST_TMPDIR" >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
  desk pi >/dev/null
  [[ "$(cat "$BATS_TEST_TMPDIR/seen")" == "$TMPDIR" ]] || fail "an unrecorded desk got a scratch TMPDIR: $(cat "$BATS_TEST_TMPDIR/seen")"
  [[ -z "$(ls -A "$root" 2>/dev/null)" ]] || fail "it left scratch: $(ls -A "$root")"`);
});

it("the watcher keeps the record fresh while the agent runs", async () => {
  await deskCase(String.raw`
  local pid
  arrange_record
  pi_sleeps
  AGENT_LIFE=30 "$ROOT/bin/bercail-desk-agent" pi >/dev/null &
  pid=$!
  wait_for '[[ "$(record .pid 2>/dev/null)" == "$pid" ]]'
  touch -d '2020-01-01' "$RECORDS/t9.json"
  wait_for '[[ "$(stat -c %Y "$RECORDS/t9.json")" -gt 1600000000 ]]'
  kill "$pid"
  wait "$pid" 2>/dev/null || true`);
});

it("a kept desk starts Pi without the task reservation and writes no resume report to captured stdout", async () => {
  await deskCase(String.raw`
  local out
  arrange_record
  keep_desk
  out="$(BERCAIL_TASK_RESERVED=1 OSC7577_TOKEN=tok desk pi)" || fail "launch: $out"
  [[ "$out" == *" pid=$(record .pid) "*" reserved=unset token=unset "* ]] || fail "Pi launch: $out"
  [[ "$out" != *']7577;'* ]] || fail "resume report on captured stdout: $(printf %q "$out")"`);
});

it("a failed signer prints no partial resume report and still starts Pi", async () => {
  await deskCase(String.raw`
  local out
  arrange_record
  keep_desk
  cat >"$BATS_TEST_TMPDIR/bin/node" <<'NODE'
#!/bin/sh
if [ "$2 $3" = 'desk report-resume' ]; then
  printf '\033]7577;partial'
  exit 1
fi
exec "$TEST_REAL_PATH/node" "$@"
NODE
  out="$(OSC7577_TOKEN=tok on_tty "$ROOT/bin/bercail-desk-agent" pi)"
  [[ "$out" != *']7577;'* && "$out" == *" pid=$(record .pid) "*"token=unset "* ]] || fail "launch: $(printf %q "$out")"`);
});

it("a kept desk asks Herdr to resume it through the wrapper, signed with the terminal's token, which Pi never gets", async () => {
  await deskCase(String.raw`
  local out body re now real
  arrange_record
  keep_desk
  # No external signing tools. Check the compiled helper's argv and environment too.
  real="$(type -P sha256sum)"
  printf '#!/bin/sh\necho "$*" >>"%s/helper-argv"\nexit 1\n' "$BATS_TEST_TMPDIR" >"$BATS_TEST_TMPDIR/bin/sha256sum"
  chmod +x "$BATS_TEST_TMPDIR/bin/sha256sum"
  cat >"$BATS_TEST_TMPDIR/bin/node" <<'NODE'
#!/bin/sh
printf '%s %s %s\n' "$*" "$OSC7577_TOKEN" "$RESUME_TOKEN" >>"$BATS_TEST_TMPDIR/helper-argv"
exec "$TEST_REAL_PATH/node" "$@"
NODE
  # RESUME_TOKEN may come exported from outside. Sign bytes, even outside UTF-8.
  local token=$'tok-7577\xff'
  out="$(RESUME_TOKEN=planted OSC7577_TOKEN="$token" on_tty "$ROOT/bin/bercail-desk-agent" pi --verbose)"
  body="$(osc_reports "$out")"
  expect "$(grep -c . <<<"$body")" 1 "one report: $(printf %q "$out")"
  # As herdr-core 0.1.23 checks it (resume/protocol.rs): SHA-256 of body:token,
  # the pid Pi keeps, the time now, each argv word base64.
  expect "${"${body##*:mac=}"}" "$(printf '%s:%s' "${"${body%:mac=*}"}" "$token" | "$real" | cut -d' ' -f1)" "the MAC is the token's"
  re='^pid=([0-9]+):time=([0-9]+):argv=([A-Za-z0-9+/=]+),([A-Za-z0-9+/=]+):mac='
  [[ "$body" =~ $re ]] || fail "body: $body"
  [[ "$out" == *" pid=${"${BASH_REMATCH[1]}"} "* ]] || fail "the report names another pid than Pi's: $out"
  expect "$(record .pid)" "${"${BASH_REMATCH[1]}"}" "the record names the same pid"
  now="$(date +%s)"
  ((BASH_REMATCH[2] >= now - 60 && BASH_REMATCH[2] <= now)) || fail "time ${"${BASH_REMATCH[2]}"} is not now"
  expect "${"${BASH_REMATCH[3]}"}|${"${BASH_REMATCH[4]}"}" "$(printf %s "$ROOT/bin/bercail-desk-agent" | base64 -w0)|$(printf %s --resume | base64 -w0)" \
    "it resumes the absolute wrapper with --resume alone"
  [[ "$out" == *"token=unset term="* ]] || fail "Pi got the token, so it could report itself: $out"
  ! grep -qv 'token=unset' "$BATS_TEST_TMPDIR/hc-env" || fail "a child got the token: $(cat "$BATS_TEST_TMPDIR/hc-env")"
  [[ -s "$BATS_TEST_TMPDIR/helper-argv" ]] && ! grep -Eq 'tok-7577|planted' "$BATS_TEST_TMPDIR/helper-argv" || fail "helper received an exposed token"`);
});

it("no resume report for a terminal hc does not keep, a shell that is not a desk, a record not written, or an ephemeral or headless Pi", async () => {
  await deskCase(String.raw`
  local out
  arrange_record
  no_report() { # what, then the desk's argv
    local what="$1"
    shift
    out="$(OSC7577_TOKEN=tok on_tty "$ROOT/bin/bercail-desk-agent" "$@")"
    [[ "$out" != *']7577;'* && "$out" == *"token=unset"* ]] || fail "$what: $(printf %q "$out")"
  }
  keep_desk false
  no_report "not kept" pi
  keep_desk true '{}'
  no_report "not a desk" pi
  keep_desk
  : >"$BATS_TEST_TMPDIR/state-file"
  XDG_STATE_HOME="$BATS_TEST_TMPDIR/state-file" no_report "no record written" pi
  no_report "ephemeral" pi --no-session
  no_report "headless" pi -p hi
  no_report "API key" pi --api-key sk-canary
  no_report "API key" pi --api-key=sk-canary
  expect "$(record .args)" '["--api-key=sk-canary"]' "the record is still written, as before"
  # A command that is not Pi keeps the token for itself.
  printf '#!/bin/sh\necho "token=${"${OSC7577_TOKEN-unset}"}"\n' >"$BATS_TEST_TMPDIR/bin/other"
  out="$(OSC7577_TOKEN=tok on_tty "$ROOT/bin/bercail-desk-agent" other)"
  [[ "$out" != *']7577;'* && "$out" == *"token=tok"* ]] || fail "other: $(printf %q "$out")"`);
});

it("a desk records its role, and --agent-dir with its value", async () => {
  await deskCase(String.raw`
  arrange_lead
  arrange_record
  desk --role autopilot >/dev/null
  expect "$(record .role)" '"autopilot"' "an autopilot desk's record says so"
  desk pi --agent-dir /agent --verbose >/dev/null
  expect "$(record '[.role, .args]')" '["",["--agent-dir","/agent","--verbose"]]' "a lead has no role; --agent-dir keeps its folder"`);
});

it("a Pi desk on Omarchy runs on Omarchy's theme for that run only, not in its record or Pi's settings", async () => {
  await deskCase(String.raw`
  arrange_record
  omarchy_pi_theme "$HOME/.pi/agent"
  expect "$(desk --prompt 'Do it' pi --verbose)" \
    "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [-e] [$GUARD] [--verbose] [Do it] key=none" "Omarchy's theme, for this run"
  expect "$(record .args)" '["--verbose"]' "the record does not keep the added theme"
  [[ ! -e "$HOME/.pi/agent/settings.json" ]] || fail "the desk wrote Pi's settings"
  expect "$(desk other --verbose)" "other [--verbose]" "a command that is not Pi gets no theme"`);
});

it("a desk off Omarchy keeps Pi's own theme, even beside a theme file named like Omarchy's", async () => {
  await deskCase(String.raw`
  expect "$(desk pi)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] key=none" "no theme at all"
  mkdir -p "$HOME/.pi/agent/themes"
  : >"$HOME/.pi/agent/themes/omarchy-system.json"
  expect "$(desk pi)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] key=none" "a copied theme Omarchy does not generate"`);
});

it("a desk's own theme flags win over Omarchy's, but a flag's value that looks like one does not", async () => {
  await deskCase(String.raw`
  omarchy_pi_theme "$HOME/.pi/agent"
  expect "$(desk pi --use-theme light)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--use-theme] [light] key=none" "a chosen theme stays"
  expect "$(desk pi --no-themes)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--no-themes] key=none" "no themes stays no themes"
  expect "$(desk pi --append-system-prompt --no-themes)" \
    "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [-e] [$GUARD] [--append-system-prompt] [--no-themes] key=none" \
    "an append that reads --no-themes chooses no theme"`);
});

it("a desk follows Omarchy only if its Pi profile uses Omarchy's published themes directory", async () => {
  await deskCase(String.raw`
  local profile="$BATS_TEST_TMPDIR/profile" alias="$BATS_TEST_TMPDIR/alias"
  omarchy_pi_theme "$HOME/.pi/agent"
  omarchy_pi_theme "$profile"
  mkdir -p "$alias"
  ln -s "$HOME/.pi/agent/themes" "$alias/themes"
  expect "$(desk pi --agent-dir "$profile")" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [--agent-dir] [$profile] key=none" \
    "an independent copy is not updated by Omarchy"
  expect "$(PI_CODING_AGENT_DIR="$profile" desk pi)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] key=none" \
    "an independent profile from the env keeps its own theme"
  expect "$(PI_CODING_AGENT_DIR="$profile" desk pi --agent-dir "$alias")" \
    "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [-e] [$GUARD] [--agent-dir] [$alias] key=none" \
    "the explicit profile's themes directory points at the published one"
  expect "$(PI_CODING_AGENT_DIR=\~/.pi/agent desk pi)" \
    "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [-e] [$GUARD] key=none" "Pi expands a leading tilde"`);
});

it("--resume starts the desk again from its record: its folder, session, flags, role and today's bridge, no stale session", async () => {
  await deskCase(String.raw`
  local out want pid args
  args="$(jq -cn --arg guard "$GUARD" '["--model","saved/m:low","-e","npm:pi-claude-bridge@0.13.0","-e",$guard,"--agent-dir","/a dir"]')"
  arrange_resume autopilot "$(jq -cn --arg guard "$GUARD" '["--model", "saved/m:low", "-e", "npm:pi-claude-bridge@0.12.0", "-e", $guard, "--agent-dir", "/a dir"]')"
  out="$(cd "$BATS_TEST_TMPDIR" && WT_HERDR_SESSION_ID=0199-stale BERCAIL_TASK_RESERVED=1 "$ROOT/bin/bercail-desk-agent" --resume)" \
    || fail "resume: $out"
  [[ "$out" =~ pid=([0-9]+) ]] || fail "pi did not run: $out"
  pid="${"${BASH_REMATCH[1]}"}"
  want="pi [--no-extensions] [--append-system-prompt] [] [--append-system-prompt] [$HOME/.local/share/bercail/pi/agents/bstack-autopilot.md] [--session-id] [0199-s]"
  want+="$(jq -r 'map(" [\(.)]") | join("")' <<<"$args") pid=$pid cwd=$WORK role=autopilot reserved=unset token=unset term=xterm-256color truecolor"
  expect "$out" "$want" "the desk comes back as it was, in its folder, on its session and role"
  expect "$(record '[.pid, .session, .issue, .issue_title, .role, .cwd, .args]')" \
    "$(jq -cn --argjson pid "$pid" --arg cwd "$WORK" --argjson args "$args" '[$pid, "0199-s", "bercail-r1", "Resume it", "autopilot", $cwd, $args]')" \
    "a fresh record, for the new pid"`);
});

it("--resume of a plain record runs what bercail desk restore would type, as a lead", async () => {
  await deskCase(String.raw`
  local native typed
  arrange_resume "" '[]'
  ln -s "$ROOT/bin/bercail-desk-agent" "$BATS_TEST_TMPDIR/bin/bercail-desk-agent"
  native="$(BERCAIL_ROLE=autopilot TERM=dumb "$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $native"
  typed="$(restore_types "$(jq -c . "$RECORDS/t9.json")")" || return
  expect "${"${native% pid=*}"}" "$(bash -c "$typed" | sed 's/ pid=.*//')" "the same Pi argv either way"
  [[ "$native" == "pi [--no-extensions] [--append-system-prompt] [] [--session-id] [0199-s] [--model] [lead/m:high] [-e] [npm:pi-claude-bridge@0.13.0] [-e] [$GUARD] pid="*" role=none "*" term=xterm-256color truecolor" ]] \
    || fail "an old plain record comes back on today's lead, as a lead: $native"`);
});

it("--resume uses Omarchy's theme again, and its fresh record does not keep it", async () => {
  await deskCase(String.raw`
  local out
  arrange_resume "" '["--verbose"]'
  omarchy_pi_theme "$HOME/.pi/agent"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--use-theme] [omarchy-system] [--append-system-prompt] [] [--session-id] [0199-s] "* ]] \
    || fail "the resumed desk did not get Omarchy's theme: $out"
  record '.args | index("--use-theme") == null' | grep -x true >/dev/null || fail "the record kept the theme: $(record .args)"`);
});

it("--resume takes no other argument, and starts no Pi for a terminal or record that is not this desk's", async () => {
  await deskCase(String.raw`
  local out bad
  refused() { # want-in-message, then the command
    local want="$1"
    shift
    rm -f "$BATS_TEST_TMPDIR/pi-ran"
    if out="$("$@" 2>&1 </dev/null)"; then fail "resumed ($want): $out"; fi
    [[ "$out" == *"$want"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "want '$want' and no Pi: $out"
  }
  arrange_resume "" '[]'
  refused "--resume takes no other argument" desk --resume --verbose
  refused "--resume takes no other argument" desk --prompt hi --resume
  (unset HC_TERMINAL_ID; refused "not in an hc terminal" desk --resume)
  cp "$RECORDS/t9.json" "$BATS_TEST_TMPDIR/good.json"
  keep_desk false
  refused "t9 is not a kept desk" desk --resume
  keep_desk true '{"bercail.role":"bstack-builder","bercail.space":"sp1"}'
  refused "t9 is not a kept desk" desk --resume
  keep_desk
  for bad in '.address = "t8"' '.space = "sp2"' '.harness = "other"' '.session = ""' '.role = "lead"' 'del(.cwd)' \
    '.args = "--verbose"' '.args = [1]'; do
    jq "$bad" "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
    refused "does not name this desk's Pi session" desk --resume
  done
  rm "$RECORDS/t9.json"
  refused "does not name this desk's Pi session" desk --resume
  cp "$BATS_TEST_TMPDIR/good.json" "$RECORDS/t9.json"
  rm "$GUARD"
  refused "cannot resume: $GUARD is missing; run bercail update" desk --resume
  : >"$GUARD"
  jq --arg cwd "$BATS_TEST_TMPDIR/gone" '.cwd = $cwd' "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
  refused "its folder is gone: $BATS_TEST_TMPDIR/gone" desk --resume
  local real_jq
  real_jq="$(type -P jq)"
  cat >"$BATS_TEST_TMPDIR/bin/jq" <<JQ
#!/usr/bin/env bash
[[ "\$*" != *sk-canary* ]] || touch "$BATS_TEST_TMPDIR/key-in-argv"
exec "$real_jq" "\$@"
JQ
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  for bad in '.args = ["--api-key", "sk-canary"]' '.args = ["--api-key=sk-canary"]'; do
    "$real_jq" "$bad" "$BATS_TEST_TMPDIR/good.json" >"$RECORDS/t9.json"
    refused "its flags hold an API key" desk --resume
    [[ "$out" != *sk-canary* ]] || fail "the key was shown: $out"
    [[ ! -e "$BATS_TEST_TMPDIR/key-in-argv" ]] || fail "the key was passed on jq's argv"
  done`);
});

// Pi's --session-id opens a fresh transcript for a file Pi wrote outside the
// folder's sessions (pi --session /elsewhere/file.jsonl); only its path reopens it.
it("--resume reopens the transcript file its record names, and its session id once that file is gone", async () => {
  await deskCase(String.raw`
  local out file
  arrange_resume "" '[]'
  file="$BATS_TEST_TMPDIR/outside dir/a session.jsonl"
  mkdir -p "${"${file%/*}"}"
  printf '{"type":"session","id":"0199-s","cwd":"/elsewhere"}\n' >"$file"
  jq --arg f "$file" '.session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session] [$file] [--model] "* ]] || fail "not the recorded file: $out"
  expect "$(record '[.session, .session_file]')" "$(jq -cn --arg f "$file" '["0199-s", $f]')" \
    "the new record keeps the transcript before Pi's extension writes it"
  printf '%s\n' '{"type":"session","id":"another-session"}' >"$file"
  rm "$BATS_TEST_TMPDIR/pi-ran"
  if out="$(desk --resume 2>&1)"; then fail "reopened a different session: $out"; fi
  [[ "$out" == *"recorded transcript is not session 0199-s"* ]] || fail "$out"
  [[ ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "Pi ran on the replacement transcript"
  rm "$file"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session-id] [0199-s] [--model] "* ]] || fail "a session never written: $out"`);
});

it("--resume brings back an explore session with a conversation, and ends the terminal of one without", async () => {
  await deskCase(String.raw`
  local out file="$BATS_TEST_TMPDIR/s.jsonl" explore='{"bercail.role":"explore","bercail.space":"sp1"}'
  arrange_resume "" '[]'
  keep_desk true "$explore"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == *" [--session-id] [0199-s] "* ]] || fail "ended with no word on its transcript: $out"
  rm "$BATS_TEST_TMPDIR/pi-ran"
  jq --arg f "$file" '.session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  # On a terminal, as Herdr runs it, where a refused resume leaves a shell.
  out="$(SHELL=/bin/bash script -qec "SHELL=/bin/false '$ROOT/bin/bercail-desk-agent' --resume" /dev/null </dev/null)"     || fail "it did not end by itself: $out"
  [[ -z "$out" && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "want no Pi, no shell and no words: $out"
  keep_desk true '{"bercail.role":"explore","bercail.space":"sp2"}'
  if out="$(desk --resume 2>&1 </dev/null)"; then fail "ended on another space's record: $out"; fi
  keep_desk true "$explore"
  printf '{"type":"session","id":"0199-s"}\n' >"$file"
  out="$("$ROOT/bin/bercail-desk-agent" --resume)" || fail "resume: $out"
  [[ "$out" == *" [--session] [$file] "* ]] || fail "its conversation did not come back: $out"
  expect "$(record .explore)" true "its record says it is no desk"`);
});

// A Pi started with no session, or on an id whose transcript is there but was
// not seen, would open an empty session over the desk's.
it("--resume starts no Pi when its reader fails or its flags pick another session, and says so", async () => {
  await deskCase(String.raw`
  local out bad node
  refused() { # want-in-message
    if out="$(desk --resume 2>&1 </dev/null)"; then fail "resumed ($1): $out"; fi
    [[ "$out" == *"bercail-desk-agent: cannot resume: $1"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "want '$1' and no Pi: $out"
  }
  arrange_resume "" '[]'
  node="$BATS_TEST_TMPDIR/bin/node"
  mv "$node" "$node.real"
  # A reader that dies at once, after two words or after its whole answer, and one that says nothing.
  for bad in 'exit 1' "printf '{}\\0/tmp\\0'; kill -KILL \$\$" '"$0.real" "$@"; exit 7' 'exit 0'; do
    printf '#!/bin/sh\n%s\n' "$bad" >"$node"
    chmod +x "$node"
    refused "bercail could not read its record"
  done
  mv "$node.real" "$node"
  jq '.args = ["--continue"]' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  refused "its flags could not be rebuilt"
  [[ "$out" == *"error: its flags select another session than its own"* ]] || fail "$out"`);
});

it("--resume does not take a transcript it cannot look at for one never written, and leaves a shell in the desk's folder", async () => {
  await deskCase(String.raw`
  local out file="$BATS_TEST_TMPDIR/loop/s.jsonl"
  arrange_resume "" '[]'
  ln -s "$BATS_TEST_TMPDIR/loop" "$BATS_TEST_TMPDIR/loop"
  jq --arg f "$file" '.session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  # On a terminal, as Herdr runs it: a shell stays, here one that says where it is.
  printf '#!/bin/sh\necho "shell in $PWD"\n' >"$BATS_TEST_TMPDIR/bin/sh-here"
  chmod +x "$BATS_TEST_TMPDIR/bin/sh-here"
  out="$(cd "$BATS_TEST_TMPDIR" && SHELL=/bin/bash script -qec "SHELL='$BATS_TEST_TMPDIR/bin/sh-here' '$ROOT/bin/bercail-desk-agent' --resume" /dev/null </dev/null)" || true
  [[ "$out" == *"error: cannot tell whether its transcript is there: $file"*"cannot resume: its flags could not be rebuilt"* \
    && "$out" == *"shell in $WORK"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "$out"
  rm "$BATS_TEST_TMPDIR/loop"
  mkdir "$BATS_TEST_TMPDIR/loop"
  printf '{"type":"session","id":"0199-s"}\n' >"$file"
  out="$(desk --resume)" || fail "resume: $out"
  [[ "$out" == *" [--session] [$file] "* ]] || fail "the same desk, once its transcript can be read: $out"`);
});

it("--resume starts the pi its record names though that pi's --version leaves a child on its pipes", async () => {
  await deskCase(String.raw`
  local out leaves="$BATS_TEST_TMPDIR/leaves/pi"
  arrange_resume "" '[]'
  mkdir "$BATS_TEST_TMPDIR/leaves"
  printf '#!/bin/sh\n[ "$1" != --version ] || sleep 30 &\n[ "$1" = --version ] || echo "the recorded pi"\nexec "%s" "$@"\n' "$BATS_TEST_TMPDIR/bin/pi" >"$leaves"
  chmod +x "$leaves"
  jq --arg pi "$leaves" '.pi = $pi' "$RECORDS/t9.json" >"$RECORDS/x" && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$(desk --resume 2>&1)" || fail "resume: $out"
  [[ "$out" == *"the recorded pi"* && "$out" != *"starting"* ]] || fail "$out"`);
});

it("--resume keeps a desk's --session-dir, and finds a relative PATH's pi from the desk's folder", async () => {
  await deskCase(String.raw`
  local out
  arrange_resume "" '["--session-dir","/kept sessions"]'
  mkdir "$WORK/rel"
  mv "$BATS_TEST_TMPDIR/bin/pi" "$WORK/rel/pi"
  out="$(cd "$BATS_TEST_TMPDIR" && PATH="rel:$PATH" "$ROOT/bin/bercail-desk-agent" --resume 2>"$BATS_TEST_TMPDIR/err")" || fail "resume: $out"
  [[ "$out" == *" [--session-id] [0199-s] "*" [--session-dir] [/kept sessions] "* ]] || fail "$out"
  expect "$(cat "$BATS_TEST_TMPDIR/err")" \
    "bercail-desk-agent: its pi $BATS_TEST_TMPDIR/bin/pi is gone; starting $WORK/rel/pi instead" "the note on stderr"`);
});

it("a desk started on a --session file records that transcript, by its absolute path", async () => {
  await deskCase(String.raw`
  local dir="$BATS_TEST_TMPDIR/w"
  arrange_record
  mkdir -p "$dir/rel dir"
  printf '{"type":"session","id":"0199-f"}\n{"type":"message"}\n' >"$dir/rel dir/s.jsonl"
  (cd "$dir" && desk pi --session "rel dir/s.jsonl" --verbose >/dev/null)
  expect "$(record '[.session, .session_file, .args]')" "$(jq -cn --arg f "$dir/rel dir/s.jsonl" '["0199-f", $f, ["--verbose"]]')" \
    "the record names the file and the session in it"
  desk pi --session 0199-d --verbose >/dev/null
  expect "$(record '[.session, .session_file]')" '["",null]' "a session id is not a file"
  (cd "$dir" && desk pi --session nope.jsonl >/dev/null)
  expect "$(record '[.session, .session_file]')" '["",null]' "a path that is no file names no session"
  printf '{"type":"message"}\n' >"$dir/nohdr.jsonl"
  (cd "$dir" && desk pi --session nohdr.jsonl >/dev/null)
  expect "$(record '[.session, .session_file]')" '["",null]' "a file with no session header names no session"`);
});

// Pi's --session takes a full or partial id and opens the session it matches;
// --session-id takes the text as the exact id, and opens a new, empty session
// for a prefix. Only the desk extension knows which session Pi opened.
it("a desk started on a --session id prefix is not resumed until Pi names the session it opened", async () => {
  await deskCase(String.raw`
  local id=0199a7c4-5e2f-7b31-9d40-6a1e2f3b4c5d file out
  arrange_resume "" '[]'
  file="$BATS_TEST_TMPDIR/sessions/2026-12-13T00-00-00-000Z_$id.jsonl"
  mkdir -p "${"${file%/*}"}"
  printf '{"type":"session","id":"%s","cwd":"%s"}\n' "$id" "$WORK" >"$file"
  (cd "$WORK" && desk pi --session "${"${id:0:8}"}" --verbose >/dev/null)
  rm -f "$BATS_TEST_TMPDIR/pi-ran"
  if out="$(desk --resume 2>&1)"; then fail "Herdr's resume replayed the prefix: $out"; fi
  [[ "$out" == *"does not name this desk's Pi session"* && ! -e "$BATS_TEST_TMPDIR/pi-ran" ]] || fail "$out"
  # What the desk extension writes once Pi has opened the session.
  jq --arg id "$id" --arg f "$file" '.session = $id | .session_file = $f' "$RECORDS/t9.json" >"$RECORDS/x" \
    && mv "$RECORDS/x" "$RECORDS/t9.json"
  out="$(desk --resume)" || fail "resume: $out"
  [[ "$out" == "pi [--no-extensions] [--append-system-prompt] [] [--session] [$file] [--model] [lead/m:high] "* ]] || fail "not the opened transcript: $out"`);
});
