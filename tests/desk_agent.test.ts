// bin/bercail-desk-agent: what the desk runs, from config.toml and its arguments.
import { join } from "node:path";
import { it, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function deskCase(body: string) {
  const { dir, env, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  const { direct } = await source(String.raw`{
source "$BATS_TEST_DIRNAME/test_helper.bash"

setup() {
  # A flag value can contain a newline; pipelines that check it must still fail the test.
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  hash -r
  # A key in the environment would show up as key=none failing. Tests that want one set it inline.
  unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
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
printf ' pid=%s cwd=%s role=%s token=%s term=%s\n' "\$\$" "\$PWD" "\${BERCAIL_ROLE:-none}" "\${OSC7577_TOKEN-unset}\${RESUME_TOKEN:+/leaked}" "\$TERM \${COLORTERM:-}"
AGENT
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  hash -r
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
  expect "$(desk)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$EXT] [-e] [$GUARD] [--model] [claude-bridge/opus:high] [--append-system-prompt] [/a b/instructions.md] key=none" \
    "the lead loads the desk extension"
  expect "$(desk pi -e "$EXT" --verbose)" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$GUARD] [-e] [$EXT] [--verbose] key=none" "the desk extension is loaded once"
  expect "$(desk pi -- '- a message')" "pi [--no-extensions] [--append-system-prompt] [] [-e] [$EXT] [-e] [$GUARD] [--] [- a message] key=none" "the extension comes before --"`);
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
