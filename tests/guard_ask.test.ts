// bercail guard ask: the model-free worker for an ask the guard handed off from
// Shep's session (docs/plans/shep-free-guard.md). The worker tests use the guard's
// tickets, a real ledger (bercail shep question), a checkout and a bare remote.
// Stand-ins for notify-send and entire; a temp HOME.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

// A Linux subreaper adopts even a worker's detached push. Bash may reap a job
// before wait, so neither $! nor the shell's old process group is a cleanup handle.
const supervise = `
import ctypes, os, select, signal, sys
from pathlib import Path

children = Path('/proc/thread-self/children')
if not children.exists() or ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
    sys.exit('guard ask tests need Linux child subreaping and /proc/thread-self/children')
signal.signal(signal.SIGCHLD, signal.SIG_DFL)
shell = os.fork()
if not shell:
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
    os.execlp('bash', 'bash', '-e', sys.argv[1])

# Reap orphans throughout the case: a zombie still answers kill -0.
# EOF on stdin means Vitest timed out or the runner went away.
code = 124
while True:
    pid, status = os.waitpid(-1, os.WNOHANG)
    if pid == shell:
        code = os.waitstatus_to_exitcode(status)
        break
    if not pid and select.select([0], [], [], 0.02)[0]:
        break

# Only this thread can reap these children. From the nonblocking wait to
# SIGKILL even an exiting child's PID stays reserved. Repeat for new adoptees.
while pids := children.read_text().split():
    for pid in map(int, pids):
        if not os.waitpid(pid, os.WNOHANG)[0]:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
sys.exit(code if code >= 0 else 128 - code)
`;

async function askCase(ctx: TestContext, body: string) {
  const { dir, env, need } = shellChild();
  need(ctx, "python3");
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  // Where need node finds the real one, as test_helper's isolate notes it in Bats.
  env.TEST_REAL_PATH = dirname(process.execPath);
  const script = String.raw`
source "$BATS_TEST_DIRNAME/test_helper.bash"

# Bats' skip: the case ends, teardown runs, and it reports skipped with this reason.
skip() {
  printf '%s' "$1" >"$BATS_TEST_TMPDIR/skipped"
  exit 0
}
run() { output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?; }

setup() {
  need git jq node flock
  set -o pipefail
  export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
  git config --global user.name test
  git config --global user.email test@example.com
  git config --global init.defaultBranch main
  unset BERCAIL_CONFIG BERCAIL_BIN ENTIRE_BIN HC_TERMINAL_ID
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" BERCAIL_GUARD_ASK_POLL_MS=1000 BERCAIL_ROLE=shep
  export LOG="$BATS_TEST_TMPDIR/log"
  : >"$LOG"
  printf '#!/bin/sh\nprintf "notify-send %%s\\n" "$*" >>"$LOG"\n' >"$BATS_TEST_TMPDIR/bin/notify-send"
  chmod +x "$BATS_TEST_TMPDIR/bin/notify-send"
  ASKS="$XDG_STATE_HOME/bercail/guard-asks"
  INBOX="$XDG_STATE_HOME/bercail/shep/inbox"
  REPO="$BATS_TEST_TMPDIR/repo"
  ORIGIN="$BATS_TEST_TMPDIR/origin.git"
  git_init "$REPO"
  git -C "$REPO" branch feature
  git init -q --bare "$ORIGIN"
  # The reflog counts ref updates, not pushes of an already up-to-date commit.
  git -C "$ORIGIN" config core.logAllRefUpdates always
  git -C "$REPO" remote add origin "$ORIGIN"
}

bercail() { "$ROOT/bin/bercail" "$@"; }

# A ticket for Shep's command $1, written by the guard's own writeTicket: its id.
ticket() {
  node --input-type=module -e '
    const [guard, command, reason] = process.argv.slice(1);
    const g = await import(guard);
    const op = g.guardOperation(command, "/", process.env.HOME);
    if (typeof op === "string") throw new Error(op);
    const facts = await g.pinOperation(op);
    const t = g.writeTicket({ command, cwd: "/", reason, op, facts, shep: { terminal: "shep", session: "s1" } });
    console.log(t.id);
  ' "$ROOT/bstack/pi/extensions/guard.ts" "$1" "Allow this push? No keeps it local for the person."
}

# The worker for ticket $1, in the background; its output in $BATS_TEST_TMPDIR/worker-$1.$2.
worker() {
  # Run the script directly so $! names the worker itself.
  "$ROOT/bin/bercail" guard ask "$1" >"$BATS_TEST_TMPDIR/worker-$1.${"${2:-1}"}" 2>&1 &
}

# bercail as the worker runs it, each call's argv logged.
logged_worker() {
  printf '#!/bin/sh\nprintf "bercail %%s\\n" "$*" >>"$LOG"\nexec "$REAL" "$@"\n' >"$BATS_TEST_TMPDIR/bin/logged"
  chmod +x "$BATS_TEST_TMPDIR/bin/logged"
  REAL="$ROOT/bin/bercail" BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/logged" BERCAIL_GUARD_ASK_POLL_MS=200 worker "$1"
}

# No Herdr window or terminals on this checkout. The worker runs real cleanup.
cleanup_worker() {
  local bin="$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\nexit 1\n' >"$bin/herdr-app"
  printf '%s\n' '#!/bin/sh' '[ "$*" = "ls --json" ] || exit 1' 'echo "{\"terminals\":[]}"' >"$bin/hc"
  chmod +x "$bin/herdr-app" "$bin/hc"
  logged_worker "$1"
}

assert_cleanup() {
  jq -e '.operation == "cleanup" and .target == $wt and .outcome == "ran" and .exit == 0' --arg wt "$WT" <<<"$(event "$1")" >/dev/null \
    || fail "cleanup: $(cat "$INBOX/guard-$1.json")"
  [[ "$(grep '^bercail cleanup' "$LOG")" == "bercail cleanup $WT" ]] || fail "argv: $(cat "$LOG")"
  [[ ! -e "$WT" ]] || fail "cleanup left the worktree"
}

# The card of ticket $1, once the worker put it up: its token.
card() {
  local token=""
  for _ in $(seq 100); do
    token="$(bercail shep question json | jq -r --arg t "$1" '.questions[] | select(.guard.ticket == $t) | "\(.id)@\(.revision)"')"
    [[ -z "$token" ]] || break
    sleep 0.1
  done
  [[ -n "$token" ]] || fail "no card for ticket $1: $(cat "$BATS_TEST_TMPDIR"/worker-"$1".* 2>/dev/null)"
  printf '%s' "$token"
}

# The person's pick on card $1, from the panel unless $3 says otherwise.
pick() {
  jq -nc --arg t "$1" --arg c "$2" --arg s "${"${3:-panel picker}"}" \
    '{requestId: "pick-\($t)-\($c)-\($s)", token: $t, choice: $c, source: $s}' | bercail shep question answer
}

# The worker's guard event for ticket $1, once it wrote it.
event() {
  for _ in $(seq 150); do
    [[ -s "$INBOX/guard-$1.json" ]] && { cat "$INBOX/guard-$1.json"; return 0; }
    sleep 0.1
  done
  fail "no guard event for $1: $(cat "$BATS_TEST_TMPDIR"/worker-"$1".* 2>/dev/null)"
}

# The desktop notice $1, once the worker sent it: the worker does not wait for notify-send.
notice() {
  for _ in $(seq 150); do
    grep -qF "$1" "$LOG" && return 0
    sleep 0.1
  done
  fail "no notice: $(cat "$LOG")"
}

pushes() { git -C "$ORIGIN" reflog show --format=%H refs/heads/feature 2>/dev/null | wc -l; }

# The client hook runs even when the remote already has the commit.
log_pushes() {
  printf '#!/bin/sh\necho push >>"$BATS_TEST_TMPDIR/pushed"\n' >"$REPO/.git/hooks/pre-push"
  chmod +x "$REPO/.git/hooks/pre-push"
}

# Ticket $1 defaulted to Allow and pushed the pinned commit exactly once.
default_push() {
  local ev
  ev="$(event "$1")"
  jq -e '.outcome == "ran" and .exit == 0 and .defaulted == true' <<<"$ev" >/dev/null || fail "event: $ev"
  ledger "$1" | jq -e '.status == "answered" and .answer.source == "guard default at expiry" and .answer.choice == "Allow"
    and (.guardClaim | type == "object")' >/dev/null || fail "ledger: $(ledger "$1")"
  [[ "$(pushes)" -eq 1 && "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$(git -C "$REPO" rev-parse feature)" ]] \
    || fail "pushed $(pushes) times"
  [[ "$(wc -l <"$BATS_TEST_TMPDIR/pushed")" -eq 1 ]] || fail "expected exactly one push"
}

# Ticket $1's card, as the ledger has it.
ledger() { bercail shep question json | jq -c --arg t "$1" '.questions[] | select(.guard.ticket == $t)'; }

# An open change on origin, based on main or on another branch in its stack.
trail_change() {
  git -C "$REPO" push -q origin "${"${1:-main}"}" HEAD:refs/heads/topic
  jq -n --arg head "$(git -C "$REPO" rev-parse HEAD)" --arg base "${"${1:-main}"}" \
    '{id: "01TRAIL", number: 41, changes: [{repository: "repo", repositoryId: "R1", number: 7,
      status: "open", base: $base, branch: "topic", current: null, mergeability: {head_sha: $head}}]}' >"$BATS_TEST_TMPDIR/trail.json"
  echo '{"stack":null}' >"$BATS_TEST_TMPDIR/stack.json"
  cat >"$BATS_TEST_TMPDIR/bin/entire" <<'SH'
#!/bin/sh
printf 'entire %s|%s\n' "$PWD" "$*" >>"$LOG"
case "$1 $2" in
  'repo view') echo '{"repoId":"R1"}'; exit ;;
  'trail show') exec cat "$BATS_TEST_TMPDIR/trail.json" ;;
  'trail stack') exec cat "$BATS_TEST_TMPDIR/stack.json" ;;
  'trail merge') ;;
  *) exit 1 ;;
esac
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/entire"
}

slow_merge() {
  trail_change
  cat >>"$BATS_TEST_TMPDIR/bin/entire" <<'SH'
sleep 60 &
echo $! > "$BATS_TEST_TMPDIR/child.pid"
wait
SH
}

# A trail change on branch topic whose head writes $1 to the policy file, over main on origin.
# The stand-in's merge pushes ${"${2:-topic}"} to origin's main, as Entire's lands the change. Prints
# the sha256 of $1.
policy_trail() {
  trail_change
  git -C "$REPO" checkout -q -b topic
  mkdir -p "$REPO/.bercail"
  printf '%s' "$1" >"$REPO/.bercail/policy.toml"
  git -C "$REPO" add -f .bercail/policy.toml
  git -C "$REPO" commit -q -m policy
  git -C "$REPO" checkout -q main
  git -C "$REPO" push -qf origin topic
  jq --arg head "$(git -C "$REPO" rev-parse topic)" '.changes[0].mergeability.head_sha = $head' \
    "$BATS_TEST_TMPDIR/trail.json" >"$BATS_TEST_TMPDIR/trail.tmp"
  mv -f "$BATS_TEST_TMPDIR/trail.tmp" "$BATS_TEST_TMPDIR/trail.json"
  sed -i "s|  'trail merge') ;;|  'trail merge') git push -q origin ${"${2:-topic}"}:refs/heads/main ;;|" "$BATS_TEST_TMPDIR/bin/entire"
  printf '%s' "$1" | sha256sum | cut -d' ' -f1
}

# The sha256 the person's trust records for the repo, or none.
trusted() { jq -r --arg m "$(realpath "$REPO")" '.[$m].sha256 // "none"' "$XDG_STATE_HOME/bercail/policy-trust.json" 2>/dev/null || echo none; }

# The repo's trusted policy says merge_reversible = true (as the person's local config sets it).
reversible() {
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  printf '[policy."%s"]\nmerge_reversible = %s\n' "$REPO" "${"${1:-true}"}" >"$XDG_CONFIG_HOME/bercail/config.toml"
}

# A stand-in's change the person cannot have seen: once $BATS_TEST_TMPDIR/after-allow
# holds a change and the newest card is answered, ${"`"}after_allow${"`"} in a stand-in is true. So
# the worker reads it only on its last check before the run, whatever its poll.
after_allow() {
  cat >"$BATS_TEST_TMPDIR/bin/after-allow" <<'SH'
#!/bin/sh
grep -qx "$1" "$BATS_TEST_TMPDIR/after-allow" 2>/dev/null || exit 1
"$ROOT/bin/bercail" shep question json | jq -e '.questions | last | .status == "answered"' >/dev/null
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/after-allow"
}

# Stand-in entire: one line for where it ran, then one per argument, as it got them.
argv_entire() {
  printf '#!/bin/sh\n[ "$1" = agent-help ] && { echo "{}"; exit 0; }\nprintf "entire %%s\\n" "$PWD" >>"$LOG"\nfor a in "$@"; do printf "arg[%%s]\\n" "$a" >>"$LOG"; done\n' \
    >"$BATS_TEST_TMPDIR/bin/entire"
  chmod +x "$BATS_TEST_TMPDIR/bin/entire"
}

# A clock for every node process from here on: Date runs $CLOCK's milliseconds ahead.
fake_clock() {
  export CLOCK="$BATS_TEST_TMPDIR/clock"
  printf 0 >"$CLOCK"
  printf '%s\n' 'import { readFileSync } from "node:fs";' 'const Real = Date;' \
    'const off = () => Number(readFileSync(process.env.CLOCK, "utf8") || 0);' \
    'globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + off()])); } static now() { return Real.now() + off(); } };' \
    >"$BATS_TEST_TMPDIR/clock.mjs"
  export NODE_OPTIONS="--import=$BATS_TEST_TMPDIR/clock.mjs"
}
# Moves the clock to $2 seconds before ticket $1's deadline ($2 below 0: past it).
before() {
  NODE_OPTIONS='' node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(Date.parse(t.expires) - Date.now() - Number(process.argv[2]) * 1000))' "$ASKS/$1.json" "$2" >"$CLOCK.tmp"
  mv "$CLOCK.tmp" "$CLOCK"
}

# Start a worker and let it see the card pending $2 seconds before expiry.
pending_poll() {
  logged_worker "$1"
  poll_after "$1" "$2"
}
# A second get after the clock move means the worker processed the first poll.
poll_after() {
  local token get start
  token="$(card "$1")"
  get="bercail shep question get $token"
  before "$1" "$2"
  start="$(grep -Fxc "$get" "$LOG")" || [[ "$start" == 0 ]]
  for _ in $(seq 150); do
    [[ ! -e "$INBOX/guard-$1.json" ]] || fail "early event: $(cat "$INBOX/guard-$1.json")"
    if [[ "$(grep -Fxc "$get" "$LOG")" -ge $((start + 2)) ]]; then
      ledger "$1" | jq -e '.status == "pending"' >/dev/null || fail "ledger: $(ledger "$1")"
      return
    fi
    sleep 0.1
  done
  fail "no pending poll for $token: $(cat "$LOG")"
}

# After the ticket's hour the same card still waits, without a default or a deadline.
waiting() {
  poll_after "$1" "$2"
  ledger "$1" | jq -e --arg why "$3" '(.guard | has("expires") and .expires == null and (has("defaults") | not))
    and (.brief | contains("It waits for you because ") and contains($why) and (contains("It defaults") | not))' \
    >/dev/null || fail "card: $(ledger "$1")"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed"
}

# hc as Shep's sweep reads it, about this test's workers only: live while the worker under
# that name runs, else not found, on stderr with exit 3 as hc writes it; no answer at all while
# $HCDIR/down exists.
fake_hc() {
  export ROOT HCDIR="$BATS_TEST_TMPDIR/hc"
  mkdir -p "$HCDIR"
  printf '%s\n' '#!/bin/bash' 'printf "hc %s\n" "$*" >>"$LOG"' \
    '[[ -e "$HCDIR/down" ]] && { echo "hc: cannot reach the server" >&2; exit 1; }' \
    'if [[ "$1" == run ]]; then' \
    '  [[ ! -e "$HCDIR/fail" ]] || exit 2' \
    '  name=$4; while [[ "$1" != -- ]]; do shift; done; shift' \
    '  if [[ -n "$REPLAY" ]]; then printf "%q " "$@" >"$HCDIR/resume"; exit; fi' \
    '  BERCAIL_BIN="$HCDIR/bin" "$@" >"$HCDIR/$name.log" 2>&1 & echo $! >"$HCDIR/$name"; exit 0' \
    'fi' \
    '[[ "$1" == get ]] || exit 2' \
    '[[ -s "$HCDIR/$2" ]] && kill -0 "$(cat "$HCDIR/$2")" 2>/dev/null && { echo "{\"state\":\"live\"}"; exit 0; }' \
    'echo "{\"error\":{\"kind\":\"not_found\"}}" >&2; exit 3' >"$BATS_TEST_TMPDIR/bin/hc"
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
  # Wait for the replacement to read the pending card before answering.
  printf '#!/bin/sh\n"$ROOT/bin/bercail" "$@" || exit $?\nprintf "resumed %%s\\n" "$*" >>"$LOG"\n' >"$HCDIR/bin"
  chmod +x "$HCDIR/bin"
}
resumed() { notice "resumed shep question get $1"; }
# Ticket $1's worker, started as the guard starts it: hc knows it by its name.
hc_worker() {
  worker "$1"
  printf '%s' "$!" >"$HCDIR/guard-ask-$1"
}
# Shep's timer must succeed and report exactly these actions (none for a quiet sweep).
sweep() { bercail shep question expire | jq -se --args '. == [$ARGS.positional]' "$@" >/dev/null; }

ask_case() {${body}
}
setup
ask_case
`;
  const file = join(dir, "case.bash");
  writeFileSync(file, script);
  const diagnostics = join(dir, "diagnostics");
  const log = openSync(diagnostics, "a");
  const child = spawn("python3", ["-I", "-c", supervise, file], {
    cwd: ROOT,
    detached: true,
    env,
    stdio: ["pipe", log, log],
  });
  closeSync(log);
  const exited = once(child, "exit");
  onTestFinished(async () => {
    child.stdin!.end();
    await exited;
  });
  const [code, signal] = await exited;
  if (code !== 0)
    throw new Error(`guard ask case exited with ${signal ?? code}:\n${readFileSync(diagnostics, "utf8").slice(-4096)}`);
  const skipped = join(dir, "skipped");
  if (existsSync(skipped)) ctx.skip(readFileSync(skipped, "utf8"));
  return dir;
}

it("guard ask teardown never signals a worker after wait", async (ctx) => {
  const dir = await askCase(
    ctx,
    String.raw`
  kill() { echo "$*" >>"$LOG"; }
  ln -s /bin/true "$BATS_TEST_TMPDIR/bin/bercail"
  ROOT="$BATS_TEST_TMPDIR" worker finished
  wait "$!"`,
  );
  expect(readFileSync(join(dir, "log"), "utf8")).toBe("");
});

it("guard ask teardown reaps a detached grandchild before returning", async (ctx) => {
  const dir = await askCase(
    ctx,
    String.raw`
  need setsid
  # The substitution returns once the detached process has reported its own PID and closed stdout.
  detached="$(setsid bash -c 'echo $$; exec sleep 30 >/dev/null' &)"
  [[ -d /proc/$detached ]]
  printf %s "$detached" >"$BATS_TEST_TMPDIR/detached"`,
  );
  const pid = readFileSync(join(dir, "detached"), "utf8");
  expect(existsSync(`/proc/${pid}`)).toBe(false);
});

it("on the person's Allow the worker pushes the pinned commit to the pinned URL once, and a restart runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  log_pushes
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow push of $ORIGIN refs/heads/feature?"
  bercail shep question panel | jq -e --argjson q "$(ledger "$id")" --arg cmd "git -C $REPO push origin feature" '
    .cards[0] | .brief == $q.brief and .reversible == false and (.guard | keys == ["defaults","display","expires"])
      and (.guard.display | .command == $cmd and (.allow | contains($q.guard.facts.url) and contains("refs/heads/feature"))
        and (.deny | length > 0) and (.detail | contains("merge_reversible")))' || fail "push display"
  # Allow and Deny, no recommendation; the brief names every pinned fact.
  bercail shep question json | jq -e --arg t "$token" --arg o "$ORIGIN" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .kind == "guard" and .options == ["Allow", "Deny"] and (has("recommendation") | not)
      and (.brief | contains("to \($o): ")) and .guard.worker == "guard-ask-\(.guard.ticket)"' >/dev/null || fail "card"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  ev="$(event "$id")"
  jq -e --arg id "$id" --arg log "$ASKS/$id.log" '.kind == "guard" and .outcome == "ran" and .exit == 0
    and .event_id == "guard:\($id)" and .terminal == "guard-ask-\($id)" and .operation == "push" and .log == $log' <<<"$ev" >/dev/null \
    || fail "event: $ev"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$(git -C "$REPO" rev-parse feature)" ]] || fail "not pushed"
  grep -q "To $ORIGIN" "$ASKS/$id.log" || fail "log: $(cat "$ASKS/$id.log")"
  [[ "$(stat -c %a "$ASKS/$id.log")" == 600 ]] || fail "log mode"
  # The same ticket again: the claim is spent, so it runs nothing and says nothing.
  rm "$INBOX/guard-$id.json"
  run bercail guard ask "$id"
  [[ "$status" -eq 0 && "$output" == *"not run: its Allow was already claimed"* ]] || fail "rerun: $output"
  [[ ! -e "$INBOX/guard-$id.json" && "$(pushes)" -eq 1 ]] || fail "ran twice"
  [[ "$(wc -l <"$BATS_TEST_TMPDIR/pushed")" -eq 1 ]] || fail "expected exactly one push"`,
  );
});

it("the worker sends the pinned commit even when a ref is named like its hash", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  pinned="$(git -C "$REPO" rev-parse feature)"
  # A ref named like the hash, on another commit: a bare hash as the source would send it.
  git -C "$REPO" commit -q --allow-empty -m other
  git -C "$REPO" branch "$pinned" HEAD
  git -C "$REPO" checkout -q feature
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$pinned" ]] || fail "sent another commit"`,
  );
});

it("on the person's Allow the worker publishes a desk's restack under its lease, and a push over it since withdraws the card", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  git -C "$REPO" push -q origin main feature
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$REPO" '{at: "2026-11-24T10:00:00Z", ok: true, agent_started: true, desk: "t1", path: $p, repo: $p, branch: "feature"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  old="$(git -C "$REPO" rev-parse feature)"
  # The desk's restack: feature rewritten, so origin's head is not under the new one.
  git -C "$REPO" checkout -q feature
  git -C "$REPO" commit -q --amend --allow-empty -m restacked
  new="$(git -C "$REPO" rev-parse HEAD)"
  id="$(ticket "git -C $REPO push --force-with-lease=refs/heads/feature:$old origin $new:refs/heads/feature")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow force-with-lease push of $ORIGIN refs/heads/feature? It waits for you."
  bercail shep question json | jq -e --arg t "$token" --arg old "$old" --arg new "$new" '.questions[]
    | select("\(.id)@\(.revision)" == $t)
    | (.brief | contains("the old head \($old) to the new head \($new)")) and (.guard | has("defaults") | not)' >/dev/null \
    || fail "card: $(bercail shep question json)"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$new" ]] || fail "not published: $(cat "$ASKS/$id.log")"

  # Someone pushed over it before the worker's first check: the card goes stale, and their push stays.
  git -C "$REPO" commit -q --amend --allow-empty -m again
  again="$(git -C "$REPO" rev-parse HEAD)"
  id="$(ticket "git -C $REPO push --force-with-lease=refs/heads/feature:$new origin $again:refs/heads/feature")"
  git -C "$REPO" push -q --force origin "$old:refs/heads/feature"
  worker "$id"
  jq -e '.outcome == "changed" and (.why | test("not the old head"))' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$old" ]] || fail "their push was replaced"`,
  );
});

it("the worker publishes only the approved stack branch, without switching the desk back to it", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  local old new desk id token
  git -C "$REPO" push -q origin main feature
  old="$(git -C "$REPO" rev-parse feature)"
  desk="$BATS_TEST_TMPDIR/desk"
  git -C "$REPO" worktree add -q -b child "$desk" feature
  new="$(git -C "$REPO" commit-tree -m restacked "${"${old}"}^{tree}")"
  git -C "$REPO" update-ref refs/heads/feature "$new"
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$desk" --arg r "$REPO" '{desk:"t1", path:$p, repo:$r, branch:"child", git:"gh"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  printf '%s\n' '{"schemaVersion":1,"stacks":[{"trunk":{"branch":"main"},"branches":[{"branch":"feature"},{"branch":"child"}]}]}' \
    >"$REPO/.git/gh-stack"
  id="$(ticket "git -C $desk push --force-with-lease=refs/heads/feature:$old origin $new:refs/heads/feature")"
  worker "$id"
  token="$(card "$id")"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "stack push did not run"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/feature)" == "$new" ]] || fail "wrong remote head"
  [[ "$(git -C "$desk" branch --show-current)" == child ]] || fail "the desk switched branch"
  ! git -C "$ORIGIN" show-ref --verify --quiet refs/heads/child || fail "child was pushed without its own card"`,
  );
});

it("on the person's Allow the worker deletes a landed CI ref under its lease, and one whose commit left the trunk withdraws the card", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  git -C "$REPO" push -q origin main
  git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
  sha="$(git -C "$REPO" rev-parse main)"
  ref="refs/heads/bercail-land/feature/$sha"
  git -C "$REPO" push -q origin "$sha:$ref"
  id="$(ticket "git -C $REPO push --force-with-lease=$ref:$sha origin :$ref")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow delete of $ORIGIN $ref? It defaults to Allow at "
  bercail shep question json | jq -e --arg t "$token" --arg ref "$ref" --arg sha "$sha" '.questions[]
    | select("\(.id)@\(.revision)" == $t) | .brief | contains("deletes \($ref) (at \($sha))")' >/dev/null \
    || fail "card: $(bercail shep question json)"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ -z "$(git -C "$ORIGIN" for-each-ref "$ref")" ]] || fail "not deleted: $(cat "$ASKS/$id.log")"
  [[ "$(git -C "$ORIGIN" rev-parse main)" == "$sha" ]] || fail "the trunk moved"

  # The trunk went back past the commit while the card waited: the card goes stale, and the ref stays.
  git -C "$REPO" commit -q --allow-empty -m next
  sha="$(git -C "$REPO" rev-parse HEAD)"
  ref="refs/heads/bercail-land/feature/$sha"
  git -C "$REPO" push -q origin main "$sha:$ref"
  id="$(ticket "git -C $REPO push --force-with-lease=$ref:$sha origin :$ref")"
  git -C "$REPO" push -q --force origin "$sha~1:refs/heads/main"
  worker "$id"
  jq -e '.outcome == "changed" and (.why | test("is not on refs/heads/main"))' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse "$ref")" == "$sha" ]] || fail "the ref went"`,
  );
});

it("on the person's Allow the worker deletes one leftover branch, and runs nothing once the trunk lost its commit or cannot be read", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  git -C "$REPO" push -q origin main
  git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
  sha="$(git -C "$REPO" rev-parse main)"
  ref=refs/heads/stray
  git -C "$REPO" push -q origin "$sha:$ref"
  command="git -C $REPO push --force-with-lease=$ref:$sha origin :$ref"
  id="$(ticket "$command")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow delete of $ORIGIN $ref? It waits for you."
  ledger "$id" | jq -e --arg o "$ORIGIN" --arg ref "$ref" --arg sha "$sha" '.expires == null
    and (.brief | contains("to \($o) that deletes \($ref) (at \($sha))") and contains("It waits for you because"))' >/dev/null \
    || fail "card: $(ledger "$id")"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ -z "$(git -C "$ORIGIN" for-each-ref "$ref")" ]] || fail "not deleted: $(cat "$ASKS/$id.log")"
  [[ "$(git -C "$ORIGIN" rev-parse main)" == "$sha" ]] || fail "the trunk moved"

  # As the worker claims the Allow, after its polls: the trunk loses the commit, then its remote is gone.
  base="$(git -C "$REPO" commit-tree -m base "main^{tree}")"
  git -C "$REPO" push -q origin "$sha:$ref"
  printf '#!/bin/sh\n[ "$3" = guard-claim ] && eval "$AT_CLAIM"\nexec "%s" "$@"\n' "$ROOT/bin/bercail" \
    >"$BATS_TEST_TMPDIR/bin/bercail-claim"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-claim"
  at_claim() {
    id="$(ticket "$command")"
    AT_CLAIM="$1" BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-claim" worker "$id"
    pick "$(card "$id")" Allow >/dev/null
    event "$id" >/dev/null
  }
  at_claim "git -C $REPO push -q --force origin $base:refs/heads/main"
  jq -e '.outcome == "changed" and (.why | test("is not on refs/heads/main"))' "$INBOX/guard-$id.json" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  git -C "$REPO" push -q --force origin "$sha:refs/heads/main"
  at_claim "mv $ORIGIN/HEAD $ORIGIN/HEAD.gone"
  mv "$ORIGIN/HEAD.gone" "$ORIGIN/HEAD"
  jq -e '.outcome == "failed" and (.why | test("could not check the remote"))' "$INBOX/guard-$id.json" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse "$ref")" == "$sha" ]] || fail "the branch went"`,
  );
});

it("bercail land sweep deletes the landed CI refs of a local origin and names what it keeps; --dry-run deletes none", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  printf '#!/bin/sh\necho "{\\"terminals\\":[]}"\n' >"$BATS_TEST_TMPDIR/bin/hc"
  chmod +x "$BATS_TEST_TMPDIR/bin/hc"
  git -C "$REPO" push -q origin main
  git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
  sha="$(git -C "$REPO" rev-parse main)"
  lost="$(git -C "$REPO" commit-tree -p main -m lost "main^{tree}")"
  git -C "$REPO" push -q origin "$sha:refs/heads/bercail-land/a/$sha" "$sha:refs/heads/bercail-land/b/$sha" \
    "$lost:refs/heads/bercail-land/c/$lost"
  land_refs() { git -C "$ORIGIN" for-each-ref --format='%(refname:lstrip=3)' refs/heads/bercail-land; }

  run bercail land sweep --dry-run "$REPO"
  [[ $status -eq 0 && "$output" == *"kept refs/heads/bercail-land/c/$lost: its commit is not on refs/heads/main"*"would delete 2, keep 1" ]] \
    || fail "dry run: $output"
  [[ "$(land_refs | wc -l)" -eq 3 ]] || fail "the dry run deleted: $(land_refs)"
  BERCAIL_ROLE='' run bercail land sweep "$REPO"
  [[ $status -eq 1 && "$(land_refs | wc -l)" -eq 3 ]] || fail "a desk swept: $output"
  run bercail land sweep "$REPO" --dry-runs
  [[ $status -eq 2 && "$output" == *"usage: bercail land sweep"* ]] || fail "usage: $output"

  run bercail land sweep "$REPO"
  [[ $status -eq 0 && "$output" == *"deleted 2, kept 1" ]] || fail "sweep: $output"
  [[ "$(land_refs)" == "c/$lost" ]] || fail "left: $(land_refs)"
  [[ "$(git -C "$ORIGIN" rev-parse main)" == "$sha" ]] || fail "the trunk moved"

  # From a card, on the person's Allow.
  git -C "$REPO" push -q origin "$sha:refs/heads/bercail-land/a/$sha"
  id="$(ticket "bercail land sweep $REPO")"
  worker "$id"
  token="$(card "$id")"
  ledger "$id" | jq -e --arg o "$ORIGIN" '.brief | contains("deletes the land CI refs on \($o) whose commit") and contains("It waits for you")' \
    >/dev/null || fail "card: $(ledger "$id")"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(land_refs)" == "c/$lost" ]] || fail "the card's sweep left: $(land_refs)"`,
  );
});

it("a CI-ref delete whose ls-remote fails is tried again, and still failing is reported as could not check, never as changed", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  git -C "$REPO" push -q origin main
  git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
  sha="$(git -C "$REPO" rev-parse main)"
  ref="refs/heads/bercail-land/feature/$sha"
  git -C "$REPO" push -q origin "$sha:$ref"
  id="$(ticket "git -C $REPO push --force-with-lease=$ref:$sha origin :$ref")"
  # Stand-in git: its ls-remote fails while $DOWN exists, and only once when it says once.
  export REALGIT DOWN="$BATS_TEST_TMPDIR/down"
  REALGIT="$(command -v git)"
  mkdir "$BATS_TEST_TMPDIR/net"
  printf '#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = ls-remote ] && [ -e "$DOWN" ]; then\n    echo "ls-remote down" >>"$LOG"\n    [ "$(cat "$DOWN")" = once ] && rm -f "$DOWN"\n    echo "fatal: unable to access the remote" >&2\n    exit 128\n  fi\ndone\nexec "$REALGIT" "$@"\n' \
    >"$BATS_TEST_TMPDIR/net/git"
  chmod +x "$BATS_TEST_TMPDIR/net/git"
  clean="$PATH"
  export PATH="$BATS_TEST_TMPDIR/net:$PATH"

  # Down for good: the card stays up through its polls, and the ledger takes no pick it cannot check.
  echo always >"$DOWN"
  worker "$id"
  token="$(card "$id")"
  for _ in $(seq 100); do
    [[ "$(grep -c '^ls-remote down' "$LOG")" -ge 4 ]] && break
    sleep 0.1
  done
  [[ "$(grep -c '^ls-remote down' "$LOG")" -ge 4 && ! -e "$INBOX/guard-$id.json" ]] \
    || fail "dropped while it polled: $(cat "$INBOX/guard-$id.json" 2>/dev/null) $(cat "$LOG")"
  jq -nc --arg t "$token" '{requestId: "pick-offline", token: $t, choice: "Allow", source: "panel picker"}' \
    | bercail shep question answer | jq -e '.accepted == false and (.reason | test("unavailable"))' >/dev/null \
    || fail "a pick it could not check was taken"
  # The Allow, from a panel whose read got through: the worker's last check still fails.
  (export PATH="$clean" && pick "$token" Allow) | jq -e '.accepted' >/dev/null || fail "the Allow was refused"
  jq -e '.outcome == "failed" and (.why | test("could not check the remote: .*unable to access"))
    and (.why | test("no longer pins") | not)' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$ORIGIN" rev-parse "$ref")" == "$sha" ]] || fail "the ref went"

  # A blip as the worker claims the Allow: its last check reads again, and the delete runs.
  printf '#!/bin/sh\n[ "$3" = guard-claim ] && echo once >"$DOWN"\nexec "%s" "$@"\n' "$ROOT/bin/bercail" \
    >"$BATS_TEST_TMPDIR/bin/bercail-blip"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-blip"
  rm -f "$DOWN"
  : >"$LOG"
  id="$(ticket "git -C $REPO push --force-with-lease=$ref:$sha origin :$ref")"
  BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-blip" worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  grep -q '^ls-remote down' "$LOG" || fail "no blip: $(cat "$LOG")"
  [[ -z "$(git -C "$ORIGIN" for-each-ref "$ref")" ]] || fail "not deleted: $(cat "$ASKS/$id.log")"`,
  );
});

it("a Deny, a withdrawal or a Discuss pick runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  # Discuss can talk but not pick: an agent can type into its terminal.
  pick "$token" Allow "discuss picker" | jq -e '.accepted == false and (.reason | test("panel card only"))' >/dev/null \
    || fail "a Discuss pick was taken"
  pick "$token" Deny >/dev/null
  jq -e '.outcome == "denied" and (has("exit") | not)' <<<"$(event "$id")" >/dev/null || fail "deny"

  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  jq -nc --arg t "$token" '{requestId: "w1", token: $t, reason: "moot"}' | bercail shep question withdraw >/dev/null
  jq -e '.outcome == "withdrawn" and .why == "moot"' <<<"$(event "$id")" >/dev/null || fail "withdrawn"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed"`,
  );
});

it("a waiting card survives the sweep after 31 days and a panel Allow runs it once", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_clock
  fake_hc
  log_pushes
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  before "$id" -$((31 * 86400))
  sweep || fail "swept a waiting card"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "late Allow refused: $(ledger "$id")"
  jq -e '.outcome == "ran" and .exit == 0 and (has("defaulted") | not)' <<<"$(event "$id")" >/dev/null || fail "late Allow"
  [[ "$(wc -l <"$BATS_TEST_TMPDIR/pushed")" -eq 1 ]] || fail "expected exactly one push"`,
  );
});

it("a change after an hour withdraws the waiting card, and a change after the Allow runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  before "$id" -60
  git -C "$REPO" commit -q --allow-empty -m moved
  git -C "$REPO" branch -f feature HEAD
  jq -e '.outcome == "changed" and (.why | test("refspecs changed"))' <<<"$(event "$id")" >/dev/null || fail "stale"
  pick "$token" Allow | jq -e '.accepted == false' >/dev/null || fail "a stale card took a pick"

  # The remote's URL edited after the Allow: not to the new URL, and not to the old one.
  id="$(ticket "git -C $REPO push origin feature")"
  git init -q --bare "$BATS_TEST_TMPDIR/elsewhere.git"
  BERCAIL_GUARD_ASK_POLL_MS=2000 worker "$id"
  token="$(card "$id")"
  pick "$token" Allow >/dev/null
  git -C "$REPO" remote set-url origin "$BATS_TEST_TMPDIR/elsewhere.git"
  jq -e '.outcome == "changed" and (.why | test("url changed"))' <<<"$(event "$id")" >/dev/null || fail "moved remote"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed to the old URL"
  run git -C "$BATS_TEST_TMPDIR/elsewhere.git" rev-parse --verify -q refs/heads/feature
  [[ "$status" -ne 0 ]] || fail "pushed to the new URL"`,
  );
});

it("a command the guard now refuses runs nothing on an Allow", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  # As a guard that refuses it would read it: here, a force-push.
  jq --arg c "git -C $REPO push --force origin feature" '.command = $c' "$ASKS/$id.json" >"$ASKS/$id.tmp"
  mv "$ASKS/$id.tmp" "$ASKS/$id.json"
  worker "$id"
  token="$(card "$id")"
  bercail shep question panel | jq -e '.cards[0].guard | has("display") | not' || fail "command no longer matches"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "refused" and (.why | test("Force-push is blocked"))' <<<"$(event "$id")" >/dev/null || fail "refused"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed"`,
  );
});

it("a worker that starts after the guard voided its ticket makes no card, and one whose card fails says so", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  printf void >"$ASKS/$id.state"
  run bercail guard ask "$id"
  [[ "$status" -eq 0 && "$output" == void:* ]] || fail "void: $output"
  [[ "$(bercail shep question json | jq '.questions | length')" -eq 0 && ! -e "$INBOX/guard-$id.json" ]] || fail "card"

  # Its folder is gone, so the ledger cannot bind the card to a repo.
  id="$(ticket "git -C $REPO push origin feature")"
  mv "$REPO" "$REPO.gone"
  run bercail guard ask "$id"
  [[ "$status" -eq 0 && "$(cat "$ASKS/$id.state")" == started ]] || fail "start: $output"
  jq -e --arg log "$ASKS/$id.log" '.outcome == "failed" and .log == $log' "$INBOX/guard-$id.json" >/dev/null || fail "failed: $output"
  # Its log keeps the whole error, where the event has its first line.
  grep -q "ENOENT: no such file or directory, lstat '$REPO'" "$ASKS/$id.log" || fail "log: $(cat "$ASKS/$id.log")"
  [[ "$(stat -c %a "$ASKS/$id.log")" == 600 ]] || fail "log mode"
  [[ "$(bercail shep question json | jq '.questions | length')" -eq 0 ]] || fail "a card with no worker"
  mv "$REPO.gone" "$REPO"

  # The ledger keeps the card, but its reply is lost: the worker takes the card down.
  printf '#!/bin/sh
"$REAL" "$@"; rc=$?
[ "$3" = guard-create ] && { printf "%%b" "$LOSSY_ERR" >&2; exit 1; }
exit $rc
' >"$BATS_TEST_TMPDIR/bin/lossy"
  chmod +x "$BATS_TEST_TMPDIR/bin/lossy"
  id="$(ticket "git -C $REPO push origin feature")"
  LOSSY_ERR='reply lost\nsecond line\n' REAL="$ROOT/bin/bercail" BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/lossy" run bercail guard ask "$id"
  jq -e '.outcome == "failed" and .why == "reply lost"' "$INBOX/guard-$id.json" >/dev/null || fail "lost reply: $output"
  # The event has the first line of the error; the log keeps the rest.
  [[ "$(cat "$ASKS/$id.log")" == $'reply lost\nsecond line' ]] || fail "log: $(cat "$ASKS/$id.log")"
  bercail shep question json | jq -e --arg t "$id" '.questions[] | select(.guard.ticket == $t)
    | .status == "withdrawn" and .withdrawal.reason == "its worker stopped"' >/dev/null || fail "an orphan card stays"
  # A blank stderr still leaves a reason in the event and the log: the error's own.
  id="$(ticket "git -C $REPO push origin feature")"
  LOSSY_ERR='\n' REAL="$ROOT/bin/bercail" BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/lossy" run bercail guard ask "$id"
  jq -e --arg log "$ASKS/$id.log" '.outcome == "failed" and (.why | test("Command failed")) and .log == $log' \
    "$INBOX/guard-$id.json" >/dev/null || fail "blank stderr: $(cat "$INBOX/guard-$id.json")"
  grep -q "Command failed" "$ASKS/$id.log" || fail "log: $(cat "$ASKS/$id.log")"`,
  );
});

it("an Allow runs no bare trail merge when its base advances on origin before the worker runs", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  trail_change
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  token="$(card "$id")"
  kill -STOP "$!"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  tip="$(git -C "$ORIGIN" commit-tree 'main^{tree}' -p main -m next)"
  git -C "$ORIGIN" update-ref refs/heads/main "$tip"
  kill -CONT "$!"
  ev="$(event "$id")"
  jq -e '.outcome == "changed" and (.why | contains("behind main"))' <<<"$ev" >/dev/null || fail "event: $ev"
  if grep -qF '|trail merge' "$LOG"; then fail "merged: $(cat "$LOG")"; fi`,
  );
});

it("a worker stopped while it runs ends what it started and says the outcome is unknown", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  slow_merge
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  for _ in $(seq 100); do [[ -s "$BATS_TEST_TMPDIR/child.pid" ]] && break; sleep 0.1; done
  child="$(cat "$BATS_TEST_TMPDIR/child.pid")"
  kill -TERM "$!"
  jq -e '.outcome == "unknown"' <<<"$(event "$id")" >/dev/null || fail "outcome: $(cat "$INBOX/guard-$id.json")"
  for _ in $(seq 50); do kill -0 "$child" 2>/dev/null || break; sleep 0.1; done
  ! kill -0 "$child" 2>/dev/null || fail "its merge runs on unwatched"`,
  );
});

it("the worker polls its own card with question get, never the whole ledger", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  logged_worker "$id"
  token="$(card "$id")"
  for _ in $(seq 100); do
    [[ "$(grep -cx "bercail shep question get $token" "$LOG")" -ge 3 ]] && break
    sleep 0.1
  done
  [[ "$(grep -cx "bercail shep question get $token" "$LOG")" -ge 3 ]] || fail "polls: $(cat "$LOG")"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "ran"
  [[ "$(pushes)" -eq 1 ]] || fail "pushed $(pushes) times"
  if grep -E '^bercail shep (question json|questions)' "$LOG"; then fail "read the whole ledger"; fi`,
  );
});

it("two workers on one ticket run it once", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id" 1
  first=$!
  worker "$id" 2
  token="$(card "$id")"
  sleep 0.5
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran"' <<<"$(event "$id")" >/dev/null || fail "ran"
  wait "$first" "$!"
  [[ "$(pushes)" -eq 1 ]] || fail "pushed $(pushes) times"
  grep -qsF "not run: its Allow was already claimed" "$BATS_TEST_TMPDIR/worker-$id.1" "$BATS_TEST_TMPDIR/worker-$id.2" \
    || fail "both claimed: $(cat "$BATS_TEST_TMPDIR"/worker-"$id".*)"
  [[ "$(bercail shep question json | jq '[.questions[] | select(.kind == "guard")] | length')" -eq 1 ]] || fail "two cards"`,
  );
});

it("a cleanup, a trail merge and a trail job merge run their pinned argv on an Allow", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  # Stand-ins at the process boundary: bercail cleanup and entire log what they ran.
  WT="$BATS_TEST_TMPDIR/repo.topic"
  git -C "$REPO" worktree add -q "$WT" feature
  trail_change
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "ran" and .operation == "trail merge" and .target == "repo/7"' <<<"$(event "$id")" >/dev/null \
    || fail "merge"
  grep -qx "entire $REPO|trail merge repo/7" "$LOG" || fail "argv: $(cat "$LOG")"

  # A trail job merge: bercail job merge on the pinned change; the card promises no close Entire refuses.
  printf '#!/bin/sh\n[ "$1 $2" = "job merge" ] || exec "%s" "$@"\nprintf "job %%s|%%s\\n" "$PWD" "$*" >>"$LOG"\n' "$ROOT/bin/bercail" \
    >"$BATS_TEST_TMPDIR/bin/bercail-job"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-job"
  id="$(ticket "bercail job merge trail:41 --repo $REPO")"
  BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-job" worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("bercail job merge trail:41 --change repo/7") and (contains("closes") | not)
      and (contains("config.toml") | not)' >/dev/null \
    || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .operation == "trail merge" and .target == "repo/7"' <<<"$(event "$id")" >/dev/null \
    || fail "job merge: $(cat "$INBOX/guard-$id.json")"
  grep -qx "job $REPO|job merge trail:41 --change repo/7 --repo $REPO" "$LOG" || fail "argv: $(cat "$LOG")"

  cmd="cd $BATS_TEST_TMPDIR && bercail cleanup repo.topic"
  id="$(ticket "$cmd")"
  cleanup_worker "$id"
  token="$(card "$id")"
  bercail shep question panel | jq -e --arg cmd "$cmd" --arg wt "$WT" '.cards[0] | .project == "repo"
    and (.guard.display | .title == "Clean up repo.topic" and .command == $cmd and (.allow | contains($wt) and contains("trunk")))' \
    || fail "cleanup display"
  pick "$token" Allow >/dev/null
  assert_cleanup "$id"`,
  );
});

// bercail-6kii: trail 108's card was withdrawn as moved, its worker's log empty, while entire
// still showed its one open change at the pinned head.
it("a trail job merge card stays up while entire shows its change with no merge state, runs nothing while it has none at the run, and logs what entire showed", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  trail_change
  printf '#!/bin/sh\n[ "$1 $2" = "job merge" ] || exec "%s" "$@"\nprintf "job %%s|%%s\\n" "$PWD" "$*" >>"$LOG"\n' "$ROOT/bin/bercail" \
    >"$BATS_TEST_TMPDIR/bin/bercail-job"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-job"
  export BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-job"
  shown="$BATS_TEST_TMPDIR/trail.json"
  pinned="$(cat "$shown")"
  shows() { grep -c '|trail show' "$LOG"; }
  # What entire shows next, swapped in whole: the worker polls it.
  show() { jq "$1" <<<"$pinned" >"$shown.tmp" && mv -f "$shown.tmp" "$shown"; }

  id="$(ticket "bercail job merge trail:41 --repo $REPO")"
  worker "$id"
  token="$(card "$id")"
  # Entire has no merge state for the change for a few polls: the card stays up.
  show '.changes[0].mergeability = null'
  from="$(shows)"
  for _ in $(seq 100); do [[ "$(shows)" -ge $((from + 3)) ]] && break; sleep 0.1; done
  [[ "$(shows)" -ge $((from + 3)) && ! -e "$INBOX/guard-$id.json" ]] \
    || fail "dropped while entire had no merge state: $(cat "$INBOX/guard-$id.json" 2>/dev/null)"
  show .
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .target == "repo/7"' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  grep -qx "job $REPO|job merge trail:41 --change repo/7 --repo $REPO" "$LOG" || fail "argv: $(cat "$LOG")"

  # None from the Allow on: its run could not check, runs nothing, and logs what entire showed.
  : >"$LOG"
  id="$(ticket "bercail job merge trail:41 --repo $REPO")"
  worker "$id"
  token="$(card "$id")"
  kill -STOP "$!"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  show '.changes[0].mergeability = null'
  kill -CONT "$!"
  ev="$(event "$id")"
  jq -e --arg log "$ASKS/$id.log" '.outcome == "failed" and .log == $log
    and (.why | test("could not check the change.s head: .*so it ran nothing"))' <<<"$ev" >/dev/null || fail "event: $ev"
  grep -qF '"mergeability": null' "$ASKS/$id.log" || fail "log: $(cat "$ASKS/$id.log")"
  ! grep -q '^job ' "$LOG" || fail "ran: $(cat "$LOG")"

  # Merged since: the card is withdrawn, and its log holds what entire showed.
  show .
  id="$(ticket "bercail job merge trail:41 --repo $REPO")"
  worker "$id"
  card "$id" >/dev/null
  show '.changes[0].status = "merged" | .changes[0].mergeability = null'
  ev="$(event "$id")"
  jq -e --arg log "$ASKS/$id.log" '.outcome == "changed" and .log == $log
    and (.why | test("no longer pins: the trail has 0 open changes"))' <<<"$ev" >/dev/null || fail "event: $ev"
  grep -qF '"status": "merged"' "$ASKS/$id.log" || fail "log: $(cat "$ASKS/$id.log")"`,
  );
});

// bercail-vjph: Lesentiel's trail 108 merged a new policy file that nothing then trusted.
it("on the person's Allow a trail merge that edits the policy file fast-forwards the main checkout and trusts exactly the file its card showed", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  hash="$(policy_trail $'push = "main"\n')"
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  token="$(card "$id")"
  bercail shep question panel | jq -e --arg h "$hash" '.cards[0].guard.display.detail
    | contains("trusts that file, sha256 \($h)") and contains("+push = \"main\"")' || fail "trust display"
  ledger "$id" | jq -e --arg h "$hash" '(.brief | contains("trusts that file, sha256 \($h)") and contains("+push = \"main\""))
    and (.guard | has("defaults") | not)' >/dev/null || fail "card: $(ledger "$id")"

  pick "$token" Allow >/dev/null
  ev="$(event "$id")"

  jq -e --arg why "trusted $(realpath "$REPO")/.bercail/policy.toml, sha256 ${"${hash:0:12}"}, as its card said" \
    '.outcome == "ran" and .exit == 0 and .why == $why' <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$(git -C "$REPO" rev-parse HEAD)" == "$(git -C "$REPO" rev-parse topic)" ]] || fail "not fast-forwarded"
  [[ "$(trusted)" == "$hash" ]] || fail "trusted $(trusted)"`,
  );
});

it("a trail merge whose trunk on origin then holds another policy file than its card showed trusts nothing and says so", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  hash="$(policy_trail $'push = "main"\n' other)"
  git -C "$REPO" checkout -q -b other topic
  printf 'push = "branch"\n' >"$REPO/.bercail/policy.toml"
  git -C "$REPO" commit -q -am other
  git -C "$REPO" checkout -q main
  head="$(git -C "$REPO" rev-parse HEAD)"
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"

  pick "$(card "$id")" Allow >/dev/null
  ev="$(event "$id")"

  jq -e --arg h "${"${hash:0:12}"}" '.outcome == "ran" and .exit == 0
    and (.why | test("^did not trust .bercail/policy.toml sha256 \($h): main on origin at [0-9a-f]{12} has sha256 [0-9a-f]{12}; "))' \
    <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$(git -C "$REPO" rev-parse HEAD)" == "$head" ]] || fail "fast-forwarded"
  [[ "$(trusted)" == none ]] || fail "trusted $(trusted)"`,
  );
});

it("a trail merge that edits the policy file and exits with an error trusts nothing, even with that file on the trunk", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  hash="$(policy_trail $'push = "main"\n')"
  sed -i 's|git push -q origin topic:refs/heads/main ;;|git push -q origin topic:refs/heads/main; exit 7 ;;|' "$BATS_TEST_TMPDIR/bin/entire"
  head="$(git -C "$REPO" rev-parse HEAD)"
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  token="$(card "$id")"
  ledger "$id" | jq -e --arg h "$hash" '.guard.facts.policyTrust.sha256 == $h' >/dev/null || fail "card: $(ledger "$id")"

  pick "$token" Allow >/dev/null
  ev="$(event "$id")"

  jq -e '.outcome == "ran" and .exit == 7 and (has("why") | not)' <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$(git -C "$ORIGIN" rev-parse refs/heads/main)" == "$(git -C "$REPO" rev-parse topic)" ]] || fail "trunk did not move"
  [[ "$(git -C "$REPO" rev-parse HEAD)" == "$head" ]] || fail "fast-forwarded"
  [[ "$(trusted)" == none ]] || fail "trusted $(trusted)"`,
  );
});

it("a trail merge's trust never overwrites an ignored policy file in the main checkout", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  hash="$(policy_trail $'push = "main"\n')"
  printf '.bercail/policy.toml\n' >>"$REPO/.git/info/exclude"
  mkdir -p "$REPO/.bercail"
  printf 'local\n' >"$REPO/.bercail/policy.toml"
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"

  pick "$(card "$id")" Allow >/dev/null
  ev="$(event "$id")"

  jq -e --arg h "${"${hash:0:12}"}" '.outcome == "ran" and .exit == 0
    and (.why | startswith("did not trust .bercail/policy.toml sha256 \($h): git failed"))' <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$(cat "$REPO/.bercail/policy.toml")" == local ]] || fail "overwrote: $(cat "$REPO/.bercail/policy.toml")"
  [[ "$(trusted)" == none ]] || fail "trusted $(trusted)"`,
  );
});

// bercail-5gli: Entire merges a trail with every trail beneath it in its stack.
it("a trail merge's card names each trail beneath it in its stack and waits for you, and one that came beneath since runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  trail_change feature
  # The stack entire trail stack --json shows: the trails $1 beneath repo/7, onto main.
  stack() {
    jq -n --argjson n "$1" '{stack: {base: "main", position: ($n | length + 1),
      pull_requests: ([$n[] | {trail_number: .}] + [{trail_number: 7, current: true}])}}' \
      >"$BATS_TEST_TMPDIR/stack.json"
  }
  stack '[5, 6]'
  id="$(ticket "cd $REPO && entire trail merge 41")"
  BERCAIL_GUARD_ASK_POLL_MS=2000 worker "$id"
  token="$(card "$id")"
  ledger "$id" | jq -e '(.guard | has("defaults") | not) and (.brief
    | contains("entire trail merge repo/7 in ") and contains(", with the trails beneath it in its stack, bottom first repo/5, repo/6, all into main,")
      and contains("It waits for you") and contains("because Entire merges repo/7 with the trails beneath it in its stack (repo/5, repo/6)."))' \
    >/dev/null || fail "card: $(ledger "$id")"
  pick "$token" Allow >/dev/null
  stack '[4, 5, 6]'
  jq -e '.outcome == "changed" and (.why | test("stack changed"))' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  if grep -qF "|trail merge" "$LOG"; then fail "merged: $(cat "$LOG")"; fi

  # A stack entire cannot read: the card says there may be trails it cannot name.
  printf '{"stack": null, "unavailable": true}\n' >"$BATS_TEST_TMPDIR/stack.json"
  id="$(ticket "cd $REPO && entire trail merge 41")"
  worker "$id"
  card "$id" >/dev/null
  ledger "$id" | jq -e '.brief | contains(", with any trails beneath it in its stack, into feature or the stack'"'"'s base (entire trail stack could not read it, so this card cannot name them or where they land), once")
    and contains("It waits for you")' >/dev/null || fail "card: $(ledger "$id")"`,
  );
});

it("a cleanup --gone of an empty leftover folder goes on the card as a record that removes only that folder, and on an Allow retires the checkout", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  GONE="$BATS_TEST_TMPDIR/repo.gone"
  mkdir -p "$XDG_STATE_HOME/bercail" "$GONE"
  jq -nc --arg p "$GONE" --arg r "$REPO" '{path: $p, repo: $r, branch: "feature"}' >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  printf '#!/bin/sh\nprintf "bercail %%s\\n" "$*" >>"$LOG"\nexec "$REAL" "$@"\n' >"$BATS_TEST_TMPDIR/bin/bercail-logged"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-logged"
  export REAL="$ROOT/bin/bercail"
  id="$(ticket "bercail cleanup --gone '$GONE'")"
  BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-logged" worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow cleanup --gone of $GONE?"
  bercail shep question panel | jq -e --arg cmd "bercail cleanup --gone '$GONE'" '.cards[0].guard.display
    | .command == $cmd and (.allow | contains("empty folder") and contains("nothing lost") and (contains("trunk") | not))' || fail "gone display"
  bercail shep question json | jq -e --arg t "$token" --arg g "$GONE" --arg r "$REPO" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("bercail cleanup --gone \($g), the gone checkout a handoff of \($r) names (branch feature): it records it as retired and removes nothing but an empty folder left there")' \
    >/dev/null || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  pick "$token" Allow >/dev/null
  jq -e '.operation == "cleanup" and .target == $g and .outcome == "ran" and .exit == 0' --arg g "$GONE" <<<"$(event "$id")" >/dev/null \
    || fail "cleanup --gone: $(cat "$INBOX/guard-$id.json")"
  [[ "$(grep '^bercail cleanup' "$LOG")" == "bercail cleanup --gone $GONE" ]] || fail "argv: $(cat "$LOG")"
  [[ ! -e "$GONE" ]] || fail "the empty folder is removed"
  jq -e --arg g "$GONE" --arg r "$REPO" 'select(.path == $g) | .repo == $r and .branch == "feature" and .gone == true' \
    "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "retired: $(cat "$XDG_STATE_HOME/bercail/retired.jsonl")"`,
  );
});

it("a cleanup card on a closed job runs nothing on an Allow once that job is open again", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  WT="$BATS_TEST_TMPDIR/repo.topic"
  git -C "$REPO" worktree add -q "$WT" feature
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$WT" --arg r "$REPO" '{path: $p, repo: $r, branch: "feature", issue: "bc-1"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  # bd: bc-1, closed until it is reopened after the Allow.
  after_allow
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/bin/sh
[ "$1 $2" = "show bc-1" ] || exit 1
s=closed
! after-allow reopen || s=open
jq -nc --arg s "$s" '[{id: "bc-1", status: $s}]'
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  printf '#!/bin/sh\n[ "$1" != cleanup ] || printf "bercail %%s\\n" "$*" >>"$LOG"\nexec "$REAL" "$@"\n' >"$BATS_TEST_TMPDIR/bin/bercail-logged"
  chmod +x "$BATS_TEST_TMPDIR/bin/bercail-logged"
  export REAL="$ROOT/bin/bercail"
  id="$(ticket "bercail cleanup $WT")"
  BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/bercail-logged" worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains(", its job bc-1 closed)")' >/dev/null \
    || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  echo reopen >"$BATS_TEST_TMPDIR/after-allow"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  jq -e '.outcome == "changed" and .why == "closedJob changed"' <<<"$(event "$id")" >/dev/null \
    || fail "reopened: $(cat "$INBOX/guard-$id.json")"
  if grep -q '^bercail cleanup' "$LOG"; then fail "it ran: $(cat "$LOG")"; fi
  [[ -d "$WT" ]] || fail "the worktree went"`,
  );
});

it("a cleanup card asked while its job was open runs on an Allow once that job closes", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  WT="$BATS_TEST_TMPDIR/repo.topic"
  git -C "$REPO" worktree add -q "$WT" feature
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$WT" --arg r "$REPO" '{path: $p, repo: $r, branch: "feature", issue: "bc-1"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  # bd: bc-1, open until it is closed after the Allow.
  after_allow
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/bin/sh
[ "$1 $2" = "show bc-1" ] || exit 1
s=open
! after-allow close || s=closed
jq -nc --arg s "$s" '[{id: "bc-1", status: $s}]' | tee -a "$LOG"
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  id="$(ticket "bercail cleanup $WT")"
  cleanup_worker "$id"
  token="$(card "$id")"
  echo close >"$BATS_TEST_TMPDIR/after-allow"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  assert_cleanup "$id"
  awk '/^bercail cleanup/ { exit } /^\[/ { print }' "$LOG" | jq -se '.[0][0].status == "open" and .[-1][0].status == "closed"' >/dev/null \
    || fail "job before cleanup: $(cat "$LOG")"`,
  );
});

it("a cleanup card whose job's bd show fails once at the run reads it again, and runs", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  WT="$BATS_TEST_TMPDIR/repo.topic"
  git -C "$REPO" worktree add -q "$WT" feature
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$WT" --arg r "$REPO" '{path: $p, repo: $r, branch: "feature", issue: "bc-1"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  # bd: bc-1 stays closed, but its database is locked for one read once the card is answered.
  after_allow
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<SH
#!/bin/sh
[ "\$1 \$2" = "show bc-1" ] || exit 1
if after-allow lock && mkdir '$BATS_TEST_TMPDIR/locked' 2>/dev/null; then
  echo "bd show locked" >>"\$LOG"
  echo "Error: database is locked" >&2
  exit 1
fi
jq -nc '[{id: "bc-1", status: "closed"}]'
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  id="$(ticket "bercail cleanup $WT")"
  cleanup_worker "$id"
  token="$(card "$id")"
  echo lock >"$BATS_TEST_TMPDIR/after-allow"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  assert_cleanup "$id"
  grep -qx 'bd show locked' "$LOG" || fail "no lock: $(cat "$LOG")"`,
  );
});

it("a space-close card runs once on an Allow, and nothing once its folder is back or what it ends works", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  GONE="$BATS_TEST_TMPDIR/repo.gone"
  # The Herdr app: space sp1 on $GONE, its pane's shell t1 with the desk t2 under it; the
  # folder comes back after the Allow. hc: t1 with no status, t2 done, and t3, which dies
  # with t2 and nothing names, idle until it works after the Allow.
  after_allow
  cat >"$BATS_TEST_TMPDIR/bin/herdr-app" <<SH
#!/bin/sh
[ "\$1" = ls ] || { echo "herdr-app \$*" >>'$LOG'; exit; }
! after-allow back || mkdir -p '$GONE'
jq -nc --arg f '$GONE' '{spaces: [{id: "sp1", folder: \$f, machine: null,
  tabs: [{terminals: [{terminal: "t1", sub_agents: ["t2"]}]}]}]}'
SH
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<'SH'
#!/bin/sh
s=idle
! after-allow working || s=working
case "$1 $2" in
  "ls --json") echo '{"terminals":[{"address":"t3","state":"live"}]}' ;;
  "get t1") echo '{"address":"t1","state":"live","status":null}' ;;
  "get t2") echo '{"address":"t2","state":"live","parent":"t1","status":{"state":"done"}}' ;;
  "get t3") jq -nc --arg s "$s" '{address: "t3", state: "live", parent: "t2", die_with_parent: true, status: {state: $s}}' ;;
  *) exit 3 ;;
esac
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/herdr-app" "$BATS_TEST_TMPDIR/bin/hc"
  close="cd $REPO && herdr-app do space.close --id sp1 --confirmed true"
  id="$(ticket "$close")"
  worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" --arg g "$GONE" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("It closes Herdr space sp1 on \($g), which is gone, where no terminal is working or blocked.")' \
    >/dev/null || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "close: $(cat "$INBOX/guard-$id.json")"
  [[ "$(grep '^herdr-app ' "$LOG")" == 'herdr-app do space.close --id sp1 --confirmed true' ]] || fail "argv: $(cat "$LOG")"
  : >"$LOG"

  # What the desk started goes back to work after the Allow, then the folder comes back.
  for change in working back; do
    : >"$BATS_TEST_TMPDIR/after-allow"
    id="$(ticket "$close")"
    worker "$id"
    token="$(card "$id")"
    echo "$change" >"$BATS_TEST_TMPDIR/after-allow"
    pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
    why="terminal t3 in Herdr space sp1 is working"
    [[ "$change" == working ]] || why="space changed"
    jq -e --arg why "$why" '.outcome == "changed" and (.why | contains($why))' <<<"$(event "$id")" >/dev/null \
      || fail "$change: $(cat "$INBOX/guard-$id.json")"
  done
  [[ -d "$GONE" ]] || fail "the folder never came back"
  if grep -q '^herdr-app do' "$LOG"; then fail "it closed: $(cat "$LOG")"; fi`,
  );
});

it("bercail guard check says what changed since a card's facts were pinned", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  input="$(jq -c '{op, facts}' "$ASKS/$id.json")"
  run bercail guard check <<<"$input"
  [[ "$status" -eq 0 && "$output" == '{"reasons":[]}' ]] || fail "fresh: $output"
  git init -q --bare "$BATS_TEST_TMPDIR/elsewhere.git"
  git -C "$REPO" remote set-url origin "$BATS_TEST_TMPDIR/elsewhere.git"
  run bercail guard check <<<"$input"
  [[ "$output" == '{"reasons":["url changed"]}' ]] || fail "moved: $output"
  git -C "$REPO" remote remove origin
  run bercail guard check <<<"$input"
  [[ "$output" == *'no longer pins: '* ]] || fail "gone: $output"`,
  );
});

it("any other one command goes on the card as its words and runs as exactly that argv, once, with its quoted text literal", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  argv_entire
  # Every shell metacharacter, inside the quotes: none of it may run.
  text='never ${"`"}touch pwned${"`"}; touch pwned | cat > out && $(touch pwned) "q"'
  id="$(ticket "cd $REPO && entire brain remember '$text' --json")"
  worker "$id"
  token="$(card "$id")"
  shown="entire brain remember '$text' --json"
  notice "notify-send Bercail Decisions: allow command $shown?"
  bercail shep question json | jq -e --arg t "$token" --arg s "$shown in $REPO, as these 5 words with no shell" \
    '.questions[] | select("\(.id)@\(.revision)" == $t) | .kind == "guard" and (.brief | contains($s))' >/dev/null \
    || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  pick "$token" Allow >/dev/null
  jq -e --arg s "$shown" '.outcome == "ran" and .exit == 0 and .operation == "command" and .target == $s' \
    <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(grep -c '^entire ' "$LOG")" -eq 1 ]] || fail "ran $(grep -c '^entire ' "$LOG") times: $(cat "$LOG")"
  [[ "$(grep -v '^notify-send' "$LOG")" == "entire $REPO
arg[brain]
arg[remember]
arg[$text]
arg[--json]" ]] || fail "argv: $(cat "$LOG")"
  [[ -z "$(find "$BATS_TEST_TMPDIR" -name pwned -o -name out)" ]] || fail "a quoted metacharacter ran"
  run bercail guard ask "$id"
  [[ "$output" == *"not run: its Allow was already claimed"* && "$(grep -c '^entire ' "$LOG")" -eq 1 ]] || fail "rerun: $output"`,
  );
});

it("Shep's config change shows each line on its card, runs as bercail on an Allow, and a Deny or a change by the person writes nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  # As in Shep's session: bercail on PATH and no BERCAIL_BIN, which the worker sets to its path.
  ln -s "$ROOT/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  config="$HOME/.config/bercail/config.toml"
  mkdir -p "${"${config%/*}"}"
  printf '[shep]\nrollover = false\n' >"$config"
  id="$(ticket "cd $REPO && bercail config set shep rollover true")"
  worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" --arg c "$config" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("runs bercail config set shep rollover true --expect ")
      and contains("It changes config.toml so:\n--- \($c)\n+++ \($c)\n-rollover = false\n+rollover = true\n")' \
    >/dev/null || fail "brief: $(bercail shep question json | jq -c '.questions[-1].brief')"
  [[ "$(cat "$config")" == $'[shep]\nrollover = false' ]] || fail "written before the Allow: $(cat "$config")"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(cat "$config")" == $'[shep]\nrollover = true' ]] || fail "after the Allow: $(cat "$config")"

  id="$(ticket "cd $REPO && bercail routine enable deps")"
  worker "$id"
  pick "$(card "$id")" Deny >/dev/null
  jq -e '.outcome == "denied"' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(cat "$config")" == $'[shep]\nrollover = true' ]] || fail "after the Deny: $(cat "$config")"

  id="$(ticket "cd $REPO && bercail config unset shep rollover")"
  BERCAIL_GUARD_ASK_POLL_MS=200 worker "$id"
  token="$(card "$id")"
  printf '[shep]\nrollover = true # the person\n' >"$config"
  jq -e '.outcome == "changed" and .why == "argv changed, diff changed"' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(cat "$config")" == $'[shep]\nrollover = true # the person' ]] || fail "written: $(cat "$config")"`,
  );
});

it("Shep's list value shows its one line on the card, an Allow writes exactly that, and an edit by the person withdraws it", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  ln -s "$ROOT/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  config="$HOME/.config/bercail/config.toml"
  mkdir -p "${"${config%/*}"}"
  skip='["claude:except=shep", "gemini", "kimi"]'
  printf '[routine.models]\nskip = ["bolt"]\n' >"$config"
  propose() {
    id="$(ticket "cd $REPO && bercail config set routine.models skip '$skip'")"
    BERCAIL_GUARD_ASK_POLL_MS=200 worker "$id"
    token="$(card "$id")"
  }

  propose
  printf '[routine.models]\nskip = ["bolt", "comet"]\n' >"$config.tmp" && mv -f "$config.tmp" "$config"
  event "$id" | jq -e '.outcome == "changed"' >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  printf '[routine.models]\nskip = ["bolt", "comet"]\n' | diff -u - "$config" || fail "overwrote the person's edit"

  propose
  ledger "$id" | jq -e --arg skip "$skip" '(.guard | has("defaults") | not) and
    (.brief | contains("\n-skip = [\"bolt\", \"comet\"]\n+skip = \($skip)\n"))' >/dev/null || fail "card: $(ledger "$id")"
  pick "$token" Allow >/dev/null
  event "$id" | jq -e '.outcome == "ran" and .exit == 0' >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  printf '[routine.models]\nskip = %s\n' "$skip" | diff -u - "$config"`,
  );
});

it("Shep's command routine needs one Allow for the whole entry, and a Deny or an unrelated edit writes nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  ln -s "$ROOT/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  config="$XDG_CONFIG_HOME/bercail/config.toml"
  mkdir -p "$XDG_CONFIG_HOME/bercail"
  echo '# original' >"$config"
  argv='["bercail", "beads-copy", "~/Work/bercail", "simoncrypta/bercail-beads"]'
  propose() {
    id="$(ticket "cd $REPO && bercail routine enable beads-copy --at 13:00 --command '$argv'")"
    BERCAIL_GUARD_ASK_POLL_MS=200 worker "$id"
    token="$(card "$id")"
  }

  propose
  pick "$token" Deny >/dev/null
  event "$id" | jq -e '.outcome == "denied"' >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  diff -u - "$config" <<<'# original' || fail "written after Deny"

  propose
  echo '# personal' >"$config.tmp" && mv -f "$config.tmp" "$config"
  event "$id" | jq -e '.outcome == "changed"' >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  diff -u - "$config" <<<'# personal' || fail "overwrote the person's edit"

  propose
  ledger "$id" | jq -e --arg argv "$argv" '(.guard | has("defaults") | not) and
    (.brief | contains("\n+[routine.beads-copy]\n+command = \($argv)\n+at = \"13:00\"\n"))' >/dev/null || fail "card: $(ledger "$id")"
  diff -u - "$config" <<<'# personal' || fail "written before Allow"
  pick "$token" Allow >/dev/null
  event "$id" | jq -e '.outcome == "ran" and .exit == 0' >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  printf '# personal\n\n[routine.beads-copy]\ncommand = %s\nat = "13:00"\n' "$argv" | diff -u - "$config"
  bercail routine list --json | jq -e --argjson argv "$argv" '.routines | map({name, command, at, errors}) ==
    [{name: "beads-copy", command: $argv, at: "13:00", errors: []}]' >/dev/null || fail "list: $(bercail routine list --json)"`,
  );
});

it("Shep's policy trust goes on a card with the repo, the sha256 and the diff, waits for the person, and trusts only that file on an Allow", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  # As in Shep's session: bercail on PATH and no BERCAIL_BIN, which the worker sets to its path.
  ln -s "$ROOT/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  mkdir -p "$REPO/.bercail"
  printf 'push = "branch"\n' >"$REPO/.bercail/policy.toml"
  git -C "$REPO" add .bercail && git -C "$REPO" commit -qm policy
  bercail policy trust "$REPO" >/dev/null
  printf 'push = "main"\n' >"$REPO/.bercail/policy.toml"
  git -C "$REPO" commit -qam loosen
  hash="$(bercail policy show --json "$REPO" | jq -r .sha256)"
  # Log the CLI's arguments at its interpreter so the worker still chooses BERCAIL_BIN itself.
  cat >"$BATS_TEST_TMPDIR/bin/bash" <<'SH'
#!/bin/sh
case "$2 $3" in
  'policy trust'*) (shift; printf '%s\n' "$@") >>"$BATS_TEST_TMPDIR/trust-argv" ;;
esac
exec /bin/bash "$@"
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/bash"
  id="$(ticket "bercail policy trust $REPO")"
  worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" --arg r "$(cd "$REPO" && pwd -P)" --arg h "$hash" \
    '.questions[] | select("\(.id)@\(.revision)" == $t) | (.guard | has("defaults") | not) and (.brief
      | contains("runs bercail policy trust-pinned \($h) \($r) \($r) in \($r)")
      and contains("It trusts this policy file:\nsha256: \($h)\nrepo:   \($r)\nfile:   \($r)/.bercail/policy.toml\n")
      and contains("\n-push = \"branch\"\n+push = \"main\"\n")
      and test("It waits for you because trusting a repo.s policy file is the person.s call"))' \
    >/dev/null || fail "brief: $(bercail shep question json | jq -c '.questions[-1] | {brief, guard}')"
  [[ "$(bercail policy show --json "$REPO" | jq -r .trusted)" == false ]] || fail "trusted before the Allow"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(bercail policy show --json "$REPO" | jq -r .trusted)" == true ]] || fail "not trusted after the Allow"
  repo="$(realpath "$REPO")"
  diff -u <(printf '%s\n' policy trust-pinned "$hash" "$repo" "$repo") "$BATS_TEST_TMPDIR/trust-argv"

  bercail policy untrust "$REPO" >/dev/null
  id="$(ticket "bercail policy trust $REPO")"
  worker "$id"
  pick "$(card "$id")" Deny >/dev/null
  jq -e '.outcome == "denied"' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(bercail policy show --json "$REPO" | jq -r .trusted)" == false ]] || fail "trusted after the Deny"

  id="$(ticket "bercail policy trust $REPO")"
  BERCAIL_GUARD_ASK_POLL_MS=200 worker "$id"
  card "$id" >/dev/null
  printf 'push = "main"\nagent_may_release = true\n' >"$REPO/.bercail/policy.toml"
  jq -e '.outcome == "changed"' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(bercail policy show --json "$REPO" | jq -r .trusted)" == false ]] || fail "trusted after a change"`,
  );
});

it("Shep's annotated release tag goes on a card with its commit, waits for the person, and on an Allow makes that tag and pushes nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  head="$(git -C "$REPO" rev-parse HEAD)"
  id="$(ticket "git -C $REPO tag -a v1.2.0 -m 'Release v1.2.0' $head")"
  worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" --arg r "$(cd "$REPO" && pwd -P)" --arg h "$head" \
    '.questions[] | select("\(.id)@\(.revision)" == $t) | (.guard | has("defaults") | not) and (.brief
      | contains("runs git --no-replace-objects tag -a v1.2.0 -m '\''Release v1.2.0'\'' \($h) in \($r)")
      and contains("It makes the annotated tag refs/tags/v1.2.0 of commit \($h) in the repo whose git dir is \($r)/.git, and pushes nothing.")
      and test("It waits for you because a release tag is the person.s call"))' \
    >/dev/null || fail "brief: $(bercail shep question json | jq -c '.questions[-1] | {brief, guard}')"
  [[ -z "$(git -C "$REPO" tag -l)" ]] || fail "tagged before the Allow"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(git -C "$REPO" cat-file -t refs/tags/v1.2.0)" == tag ]] || fail "not an annotated tag"
  [[ "$(git -C "$REPO" rev-parse 'refs/tags/v1.2.0^{commit}')" == "$head" ]] || fail "tag of another commit"
  run git -C "$ORIGIN" for-each-ref
  [[ "$status" -eq 0 && -z "$output" ]] || fail "origin refs: $output"`,
  );
});

it("a command whose argument changed after its card runs nothing on an Allow", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  argv_entire
  # Its ticket rewritten once the card is up, and before it: neither runs.
  id="$(ticket "cd $REPO && entire trail link 41 --branch feature --no-auto-merge --base main")"
  BERCAIL_GUARD_ASK_POLL_MS=200 worker "$id"
  token="$(card "$id")"
  bercail shep question json | jq -e --arg t "$token" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("entire trail link 41 --branch feature --no-auto-merge --base main in ")' >/dev/null || fail "brief"
  jq '.command |= sub("main$"; "other") | .op.argv[-1] = "other" | .facts.argv[-1] = "other"' "$ASKS/$id.json" >"$ASKS/$id.tmp"
  mv "$ASKS/$id.tmp" "$ASKS/$id.json"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "changed" and .why == "its ticket changed since the card went up"' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"

  id="$(ticket "cd $REPO && entire trail link 41 --branch feature --no-auto-merge --base main")"
  jq --arg c "cd $REPO && entire trail link 41 --branch feature --no-auto-merge --base other" '.command = $c' "$ASKS/$id.json" >"$ASKS/$id.tmp"
  mv "$ASKS/$id.tmp" "$ASKS/$id.json"
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "changed" and (.why | test("no longer reads as the same operation"))' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  ! grep -q '^entire ' "$LOG" || fail "ran: $(cat "$LOG")"`,
  );
});

it("a gt card runs nothing once its name is an alias in Graphite's file, and an ordinary one runs once", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  printf '#!/bin/sh\nprintf "gt %%s\\n" "$*" >>"$LOG"\n' >"$BATS_TEST_TMPDIR/bin/gt"
  chmod +x "$BATS_TEST_TMPDIR/bin/gt"
  aliases="$XDG_CONFIG_HOME/graphite/aliases"
  mkdir -p "$XDG_CONFIG_HOME/graphite"
  ran() { grep -c '^gt ' "$LOG" || true; }
  echo 'bs submit' >"$aliases"
  id="$(ticket "cd $REPO && gt submit --stack")"
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0 and .target == "gt submit --stack"' <<<"$(event "$id")" >/dev/null || fail "ordinary"
  [[ "$(ran)" -eq 1 ]] && grep -qx 'gt submit --stack' "$LOG" || fail "ordinary ran: $(cat "$LOG")"

  # submit becomes an alias while the card is open: it is withdrawn.
  id="$(ticket "cd $REPO && gt submit --stack")"
  worker "$id"
  card "$id" >/dev/null
  echo 'submit log short' >"$aliases"
  jq -e '.outcome == "changed" and (.why | contains("no longer pins: gt submit is a Graphite alias"))' <<<"$(event "$id")" >/dev/null || fail "open"
  rm "$aliases"

  # And after the Allow, before the worker's last check.
  id="$(ticket "cd $REPO && gt submit --stack")"
  BERCAIL_GUARD_ASK_POLL_MS=3000 worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  echo 'submit log short' >"$aliases"
  jq -e '.outcome == "changed" and (.why | contains("gt submit is a Graphite alias"))' <<<"$(event "$id")" >/dev/null || fail "allowed"

  # A card an older guard put up on the alias itself, which now names something else.
  echo 'bs submit' >"$aliases"
  id="$(ticket "cd $REPO && gt submit")"
  jq '.command |= sub("submit$"; "bs") | .op.argv[1] = "bs" | .facts.argv[1] = "bs"' "$ASKS/$id.json" >"$ASKS/$id.tmp"
  mv "$ASKS/$id.tmp" "$ASKS/$id.json"
  BERCAIL_GUARD_ASK_POLL_MS=3000 worker "$id"
  token="$(card "$id")"
  echo 'bs create --all' >"$aliases"
  # The worker may have withdrawn it already.
  pick "$token" Allow >/dev/null || true
  jq -e '.outcome == "changed" and (.why | contains("gt bs is a Graphite alias"))' <<<"$(event "$id")" >/dev/null || fail "older card"
  [[ "$(ran)" -eq 1 ]] || fail "ran an alias: $(cat "$LOG")"`,
  );
});

it("the worker decides a gt alias as the command its file says it runs", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  mkdir -p "$XDG_CONFIG_HOME/graphite"
  decide() { jq -nc --arg d "$REPO" '{command: "gt zz", cwd: $d}' | bercail guard decide; }
  echo 'zz log short' >"$XDG_CONFIG_HOME/graphite/aliases"
  decide | jq -e '.action == "allow" and .facts == null and (.why | contains("gt log short"))' >/dev/null || fail "read: $(decide)"
  echo 'zz merge' >"$XDG_CONFIG_HOME/graphite/aliases"
  decide | jq -e '.action == "block" and (.reason | test("gh pr merge"))' >/dev/null || fail "merge: $(decide)"
  echo 'zz submit --force' >"$XDG_CONFIG_HOME/graphite/aliases"
  decide | jq -e '.action == "block" and (.reason | test("Force-push"))' >/dev/null || fail "force: $(decide)"`,
  );
});

it("a push to an entire:// remote goes on the card as the Entire project, and the worker sends to that URL", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  url=entire://aws-us-east-2.entire.io/et/acme/widgets
  # git's remote helper for entire://: it logs how git called it, and sends nothing.
  printf '#!/bin/sh\nprintf "git-remote-entire %%s\\n" "$*" >>"$LOG"\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/git-remote-entire"
  chmod +x "$BATS_TEST_TMPDIR/bin/git-remote-entire"
  export GIT_ALLOW_PROTOCOL=file:entire
  git -C "$REPO" remote set-url origin "$url"
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow push of the Entire project et/acme/widgets ($url) refs/heads/feature?"
  bercail shep question json | jq -e --arg t "$token" --arg u "$url" '.questions[] | select("\(.id)@\(.revision)" == $t)
    | .brief | contains("to the Entire project et/acme/widgets (\($u)): ")' >/dev/null || fail "brief"
  pick "$token" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit != 0' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(grep '^git-remote-entire ' "$LOG")" == "git-remote-entire $url $url" ]] || fail "helper: $(cat "$LOG") $(cat "$ASKS/$id.log")"`,
  );
});

it("Shep's trail link runs on an Allow as its words, in the checkout its cd names", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  argv_entire
  id="$(ticket "cd $REPO && entire trail link 41 --branch feature --no-auto-merge --base main")"
  worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  jq -e '.outcome == "ran" and .exit == 0 and .operation == "command"' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(grep -v '^notify-send' "$LOG" | tr '\n' ' ')" == "entire $REPO arg[trail] arg[link] arg[41] arg[--branch] arg[feature] arg[--no-auto-merge] arg[--base] arg[main] " ]] \
    || fail "argv: $(cat "$LOG")"`,
  );
});

// bercail-mdfb: a card nobody answers counts as an Allow at its deadline when what it runs
// is private or local. One case per step of tests/statechart/guard-card/GuardCard.tla.
it("a card nobody answers counts as an Allow at its deadline when it reads private or local: it runs once, and its event says it was defaulted", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  log_pushes
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  card "$id" >/dev/null
  notice "notify-send Bercail Decisions: allow push of $ORIGIN refs/heads/feature? It defaults to Allow at "
  ledger "$id" | jq -e --arg o "$ORIGIN" '.guard.defaults.why == "it pushes to the repo \($o) on this machine"
    and (.brief | test("It defaults to Allow at [0-9]{2}:[0-9]{2}: nobody answering by then counts as an Allow, because it pushes to the repo "))' \
    >/dev/null || fail "card: $(ledger "$id")"
  before "$id" 5
  default_push "$id"`,
  );
});

it("an unanswered private GitHub push defaults to Allow at its deadline and runs once", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  log_pushes
  git -C "$REPO" remote set-url origin git@github.com:acme/app.git
  printf '#!/bin/sh\necho "{\\"visibility\\":\\"PRIVATE\\",\\"id\\":\\"R_1\\"}"\n' >"$BATS_TEST_TMPDIR/bin/gh"
  # Only the push uses the bare repo. The guard must read the GitHub URL on every check.
  export REALGIT
  REALGIT="$(command -v git)"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'SH'
#!/bin/sh
if [ "$3" = push ]; then set -- -c "url.$BATS_TEST_TMPDIR/origin.git.insteadOf=git@github.com:acme/app.git" "$@"; fi
exec "$REALGIT" "$@"
SH
  chmod +x "$BATS_TEST_TMPDIR/bin/gh" "$BATS_TEST_TMPDIR/bin/git"
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 60
  ledger "$id" | jq -e '.guard.defaults.why == "it pushes to the private GitHub repo acme/app (R_1)"' >/dev/null \
    || fail "card: $(ledger "$id")"
  bercail shep question panel | jq -e --arg why "$(ledger "$id" | jq -r '.guard.defaults.why')" '
    .cards[0].guard.display.detail | contains($why)' || fail "private destination"
  before "$id" -60
  default_push "$id"`,
  );
});

it("a landed CI ref delete nobody answers runs at its deadline in a repo with no merge_reversible", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_clock
  git -C "$REPO" push -q origin main
  git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
  sha="$(git -C "$REPO" rev-parse main)"
  ref="refs/heads/bercail-land/feature/$sha"
  git -C "$REPO" push -q origin "$sha:$ref"
  id="$(ticket "git -C $REPO push --force-with-lease=$ref:$sha origin :$ref")"
  worker "$id"
  card "$id" >/dev/null
  ledger "$id" | jq -e --arg o "$ORIGIN" '.guard.defaults.why
    == "each ref it deletes is land'"'"'s own, at a commit on the default branch of the repo \($o) on this machine, or one whose change it made again, at the last check"' \
    >/dev/null || fail "card: $(ledger "$id")"
  bercail shep question panel | jq -e --arg why "$(ledger "$id" | jq -r '.guard.defaults.why')" '
    .cards[0].guard.display.detail | contains($why)' || fail "land delete default"
  before "$id" 5
  jq -e '.outcome == "ran" and .exit == 0 and .defaulted == true' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ -z "$(git -C "$ORIGIN" for-each-ref "$ref")" ]] || fail "not deleted: $(cat "$ASKS/$id.log")"
  [[ "$(git -C "$ORIGIN" rev-parse main)" == "$sha" ]] || fail "the trunk moved"`,
  );
});

it("a card that waits for you never gains a default, even once it would read private", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 60
  notice "It waits for you."
  reversible
  waiting "$id" -60 "the repo's trusted policy does not say merge_reversible = true."`,
  );
});

it("a failed deadline check leaves the card waiting for a person and never retries the default", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 60
  token="$(card "$id")"
  reversible false
  waiting "$id" -30 "does not say merge_reversible"
  bercail shep question panel | jq -e '.cards[0] | (.guard | has("display") | not)
    and (.brief | contains("does not say merge_reversible"))' || fail "retired default"
  reversible
  waiting "$id" -60 "does not say merge_reversible"
  if grep -Fq "guard-default $token" "$LOG"; then fail "retried the default: $(cat "$LOG")"; fi
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "Allow refused"
  jq -e '.outcome == "ran" and .exit == 0 and (has("defaulted") | not)' <<<"$(event "$id")" >/dev/null || fail "manual Allow"`,
  );
});

it("a default that no longer reads private or local right before the run runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  # bercail as the worker runs it: once the default is recorded, the policy reads false.
  printf '#!/bin/sh
[ "$3" = guard-default ] && : >"$BATS_TEST_TMPDIR/defaulted"
if [ "$1" = policy ] && [ -e "$BATS_TEST_TMPDIR/defaulted" ]; then
  "$REAL" "$@" | jq -c ".policy.merge_reversible = false"
  exit 0
fi
exec "$REAL" "$@"
' >"$BATS_TEST_TMPDIR/bin/flips"
  chmod +x "$BATS_TEST_TMPDIR/bin/flips"
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  REAL="$ROOT/bin/bercail" BERCAIL_BIN="$BATS_TEST_TMPDIR/bin/flips" worker "$id"
  card "$id" >/dev/null
  before "$id" 5
  jq -e '.outcome == "expired" and .defaulted == true and (.why | test("right before the run"))' <<<"$(event "$id")" \
    >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed"`,
  );
});

it("an origin whose visibility cannot be read waits, and the person's Deny on a card that defaults runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  # gh cannot reach GitHub: unknown counts as public.
  printf '#!/bin/sh\necho "gh: could not connect" >&2\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/gh"
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  git -C "$REPO" remote set-url origin git@github.com:acme/app.git
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  card "$id" >/dev/null
  bercail shep question panel | jq -e '.cards[0].guard.display | (.detail | contains("could not read whether gh/acme/app is private"))
    and (tostring | contains("public") | not)' || fail "unknown visibility"
  ledger "$id" | jq -e '(.guard | has("defaults") | not) and (.brief | test("could not read whether gh/acme/app is private"))' \
    >/dev/null || fail "card: $(ledger "$id")"
  pick "$(card "$id")" Deny >/dev/null
  jq -e '.outcome == "denied"' <<<"$(event "$id")" >/dev/null || fail "event"
  [[ ! -e "$ASKS/$id.log" ]] || fail "ran after Deny: $(cat "$ASKS/$id.log")"

  # gh says it is private: the card defaults, and the person's Deny still wins.
  printf '#!/bin/sh\necho "{\\"visibility\\":\\"PRIVATE\\",\\"id\\":\\"R_1\\"}"\n' >"$BATS_TEST_TMPDIR/bin/gh"
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  ledger "$id" | jq -e '.guard.defaults.why == "it pushes to the private GitHub repo acme/app (R_1)"' >/dev/null \
    || fail "card: $(ledger "$id")"
  pick "$token" Deny >/dev/null
  jq -e '.outcome == "denied"' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  [[ ! -e "$ASKS/$id.log" ]] || fail "ran after Deny: $(cat "$ASKS/$id.log")"`,
  );
});

// bercail-wwgh: a Herdr core restart ended every worker, and their cards stayed up past
// their deadline with no event.
it("a card from before tickets were fingerprinted keeps its original terms and worker-loss rule", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  sweep || fail "the sweep took a card from a live worker"
  kill -9 "$!"
  wait "$!" || true
  file="$XDG_STATE_HOME/bercail/shep/questions.json"
  jq 'del(.questions[0].guard.sha256)' "$file" >"$file.tmp" && mv "$file.tmp" "$file"
  # Nine hours on, as on 2026-12-04: nothing defaulted, and the card still waits.
  before "$id" -32400
  ledger "$id" | jq -e '.status == "pending"' >/dev/null || fail "ledger: $(ledger "$id")"
  [[ "$(pushes)" -eq 0 && ! -e "$INBOX/guard-$id.json" ]] || fail "ran"
  # hc does not answer: gone is not known, so the card stays.
  touch "$HCDIR/down"
  sweep || fail "swept with no answer from hc"
  rm "$HCDIR/down"
  sweep "$token orphaned" "$token told" || fail "not swept: $(cat "$LOG")"
  jq -e --arg id "$id" --arg t "$token" --arg o "$ORIGIN" '.kind == "guard" and .schema == "bercail.guard_ask/v1"
    and .event_id == "guard:\($id)" and .terminal == "guard-ask-\($id)" and .operation == "push"
    and .target == "\($o) refs/heads/feature" and .outcome == "failed"
    and (.why | startswith("its worker guard-ask-\($id) ended while card \($t) waited"))' <<<"$(event "$id")" >/dev/null \
    || fail "event: $(cat "$INBOX/guard-$id.json")"
  ledger "$id" | jq -e --arg id "$id" '.status == "withdrawn" and .withdrawal.requestId == "guard-\($id)-orphan"
    and .withdrawal.told' >/dev/null \
    || fail "ledger: $(ledger "$id")"
  # Once: Shep read it, and the next sweep finds nothing to tell.
  mkdir -p "$INBOX/../delivered"
  mv "$INBOX/guard-$id.json" "$INBOX/../delivered/"
  sweep && [[ ! -e "$INBOX/guard-$id.json" ]] || fail "told twice"
  [[ "$(pushes)" -eq 0 ]] || fail "pushed"`,
  );
});

it("losing a worker retires the default before a failed start, then racing sweeps resume the same wait", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions:"
  kill -9 "$!"
  wait "$!" || true
  jq -nc --arg token "$token" '{requestId:"advice", $token, title:"Push?", effects:["Push", "Wait"],
    advice:{choice:"Deny", why:"Review first."}}' | bercail shep question advise >/dev/null
  before "$id" 90
  touch "$HCDIR/down"
  sweep || fail "swept with no answer from hc"
  ledger "$id" | jq -e '.guard.defaults' >/dev/null || fail "unknown worker disarmed"
  mv "$HCDIR/down" "$HCDIR/fail"
  run bercail shep question expire
  [[ $status -ne 0 ]] || fail "start did not fail: $output"
  bercail shep question panel | jq -e '.cards[0] | (.guard | has("display") | not)
    and (.brief | contains("worker was lost"))' || fail "lost worker display"
  ledger "$id" | jq -e '.status == "pending" and .guard.expires == null and (.guard | has("defaults") | not)
    and .advice.choice == "Deny" and (.brief | contains("It defaults") | not)' >/dev/null || fail "ledger: $(ledger "$id")"
  rm "$HCDIR/fail"
  log_pushes
  bercail shep question expire & other=$!
  bercail shep question expire
  wait "$other"
  resumed "$token"
  [[ "$(grep -c '^hc run ' "$LOG")" -eq 2 ]] || fail "expected one failure and one retry: $(cat "$LOG")"
  before "$id" -32400
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "late Allow refused"
  jq -e '.outcome == "ran" and .exit == 0 and (has("defaulted") | not)' <<<"$(event "$id")" >/dev/null || fail "late Allow"
  [[ "$(wc -l <"$BATS_TEST_TMPDIR/pushed")" -eq 1 && "$(grep -c '^notify-send ' "$LOG")" -eq 1 ]] || fail "ran or asked twice"`,
  );
});

it("a sweep tells Shep only of a withdrawal the ledger holds, and one whose event it could not write on the next sweep", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -9 "$!"
  rm "$ASKS/$id.json"
  # The ledger cannot be written, though the inbox can: nothing is withdrawn, so nothing is told.
  mkdir -p "$INBOX"
  chmod 500 "$XDG_STATE_HOME/bercail/shep"
  run bercail shep question expire
  chmod 700 "$XDG_STATE_HOME/bercail/shep"
  [[ "$status" -ne 0 ]] || fail "the sweep said it worked: $output"
  [[ ! -e "$INBOX/guard-$id.json" ]] || fail "told of a withdrawal that never happened: $(cat "$INBOX/guard-$id.json")"
  ledger "$id" | jq -e '.status == "pending"' >/dev/null || fail "ledger: $(ledger "$id")"
  # The inbox cannot be written: the card is withdrawn, and its event waits for the next sweep.
  chmod 500 "$INBOX"
  run bercail shep question expire
  chmod 700 "$INBOX"
  [[ "$status" -ne 0 ]] || fail "the sweep said it worked: $output"
  ledger "$id" | jq -e '.status == "withdrawn" and (.withdrawal | has("told") | not)' >/dev/null \
    || fail "ledger: $(ledger "$id")"
  sweep "$token told" || fail "not told on the next sweep"
  jq -e '.outcome == "failed"' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  ledger "$id" | jq -e '.withdrawal.told' >/dev/null || fail "ledger: $(ledger "$id")"

  # A sweep that died after its write, before it recorded told: the event is there already.
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -9 "$!"
  jq '.cwd = "/somewhere/else"' "$ASKS/$id.json" >"$ASKS/$id.tmp"
  mv "$ASKS/$id.tmp" "$ASKS/$id.json"
  timeout 15 "$ROOT/bin/bercail" guard ask "$id" || fail "did not stop on a changed ticket"
  ledger "$id" | jq -e '.status == "pending"' >/dev/null || fail "a ticket replay withdrew the original"
  printf '{"written":"before"}\n' >"$INBOX/guard-$id.json"
  sweep "$token orphaned" "$token told" || fail "not swept"
  [[ "$(cat "$INBOX/guard-$id.json")" == '{"written":"before"}' ]] || fail "a second event: $(cat "$INBOX/guard-$id.json")"`,
  );
});

it("a worker hc lost track of cannot repeat the replacement's Deny even after delivery pruning", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  pid=$!
  kill -STOP "$pid"
  rm "$HCDIR/guard-ask-$id"
  sweep "$token resumed" || fail "not resumed"
  resumed "$token"
  pick "$token" Deny >/dev/null
  jq -e '.outcome == "denied"' <<<"$(event "$id")" >/dev/null || fail "event"
  rm "$INBOX/guard-$id.json"
  kill -CONT "$pid"
  wait "$pid"
  [[ ! -e "$INBOX/guard-$id.json" && "$(pushes)" -eq 0 ]] || fail "a second event: $(cat "$INBOX/guard-$id.json")"`,
  );
});

// bercail-wkya: the person's Allow came around a restart that ended the worker before it
// claimed it; the command never ran, and Shep heard nothing.
it("a worker killed after the person's Allow leaves it unrun, and Shep's sweep marks the card lost and tells Shep once that nothing ran", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -STOP "$!"
  pick "$token" Allow | jq -e '.accepted' >/dev/null || fail "pick refused"
  sweep || fail "the sweep took a card from a live worker"
  kill -9 "$!"
  wait "$!" || true
  touch "$HCDIR/down"
  sweep || fail "swept with no answer from hc"
  rm "$HCDIR/down"
  # A replacement scheduled before the Allow, but only starting now, cannot act on it.
  bercail guard ask "$id" "$token"
  sweep "$token lost" "$token told" || fail "not swept: $(cat "$LOG")"
  jq -e --arg id "$id" --arg t "$token" --arg o "$ORIGIN" '.kind == "guard" and .event_id == "guard:\($id)"
    and .terminal == "guard-ask-\($id)" and .operation == "push" and .target == "\($o) refs/heads/feature"
    and .outcome == "lost" and (has("defaulted") | not)
    and (.why | startswith("hc no longer knew its worker guard-ask-\($id), which had not claimed the Allow on card \($t)"))' \
    <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"
  ledger "$id" | jq -e '.status == "answered" and .guardLost.told and (has("guardClaim") | not)' >/dev/null \
    || fail "ledger: $(ledger "$id")"
  # Once: Shep read it, and the next sweep finds nothing to tell.
  mkdir -p "$INBOX/../delivered"
  mv "$INBOX/guard-$id.json" "$INBOX/../delivered/"
  sweep && [[ ! -e "$INBOX/guard-$id.json" ]] || fail "told twice"
  # A worker started again on the ticket finds the Allow spent, and runs nothing.
  out="$(bercail guard ask "$id")" && grep -qF "not run: Shep's sweep found its worker gone" <<<"$out" \
    || fail "a new worker claimed it"
  [[ "$(pushes)" -eq 0 && ! -e "$INBOX/guard-$id.json" ]] || fail "ran"`,
  );
});

it("a worker hc lost track of after the Allow cannot claim it once the sweep told Shep nothing ran", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  pid=$!
  kill -STOP "$pid"
  pick "$token" Allow >/dev/null
  rm "$HCDIR/guard-ask-$id"
  sweep "$token lost" "$token told" || fail "not swept"
  jq -e '.outcome == "lost"' <<<"$(event "$id")" >/dev/null || fail "event"
  mkdir -p "$INBOX/../delivered"
  mv "$INBOX/guard-$id.json" "$INBOX/../delivered/"
  kill -CONT "$pid"
  wait "$pid"
  grep -qF "not run: Shep's sweep found its worker gone" "$BATS_TEST_TMPDIR/worker-$id.1" \
    || fail "worker: $(cat "$BATS_TEST_TMPDIR/worker-$id.1")"
  [[ ! -e "$INBOX/guard-$id.json" && "$(pushes)" -eq 0 ]] || fail "ran after the sweep said it would not"`,
  );
});

it("the sweep leaves a Deny whose worker is gone: it ran nothing, and Shep had the pick's own event", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -STOP "$!"
  pick "$token" Deny | jq -e '.accepted' >/dev/null || fail "pick refused"
  kill -9 "$!"
  jq -e --arg t "$token" --arg id "$id" '.kind == "decision" and .question.token == $t and .choice == "Deny"
    and .guard.worker == "guard-ask-\($id)"' "$INBOX/decision-${"${token/@/-}"}.json" >/dev/null || fail "no Deny event for $token"
  sweep && [[ ! -e "$INBOX/guard-$id.json" ]] || fail "swept a Deny"
  ledger "$id" | jq -e '.status == "answered" and .answer.choice == "Deny" and (has("guardLost") | not)' >/dev/null \
    || fail "ledger: $(ledger "$id")"
  [[ ! -e "$ASKS/$id.log" && "$(pushes)" -eq 0 ]] || fail "ran after Deny"`,
  );
});

it("a loss the sweep could not tell is told on a later sweep, even one past the answer's 30 days", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -9 "$!"
  pick "$token" Allow >/dev/null
  mkdir -p "$INBOX"
  chmod 500 "$INBOX"
  run bercail shep question expire
  chmod 700 "$INBOX"
  [[ "$status" -ne 0 ]] || fail "the sweep said it worked: $output"
  ledger "$id" | jq -e '.guardLost and (.guardLost | has("told") | not)' >/dev/null || fail "ledger: $(ledger "$id")"
  printf %s $((31 * 86400 * 1000)) >"$CLOCK"
  sweep "$token told" || fail "not told on the next sweep"
  jq -e '.outcome == "lost"' <<<"$(event "$id")" >/dev/null || fail "event: $(cat "$INBOX/guard-$id.json")"`,
  );
});

it("a worker killed after it claimed the Allow is left to its worker: the sweep says nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  slow_merge
  id="$(ticket "cd $REPO && entire trail merge 41")"
  hc_worker "$id"
  pick "$(card "$id")" Allow >/dev/null
  for _ in $(seq 100); do [[ -s "$BATS_TEST_TMPDIR/child.pid" ]] && break; sleep 0.1; done
  [[ -s "$BATS_TEST_TMPDIR/child.pid" ]] || fail "the merge never started"
  kill -9 "$!"
  sweep && [[ ! -e "$INBOX/guard-$id.json" ]] || fail "swept a claimed card"
  ledger "$id" | jq -e '.guardClaim and (has("guardLost") | not)' >/dev/null || fail "ledger: $(ledger "$id")"`,
  );
});

it("the sweep leaves an Allow nobody claimed whose guard event Shep has, and one answered more than 30 days ago", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  fake_hc
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -STOP "$!"
  pick "$token" Allow >/dev/null
  kill -9 "$!"
  # Its event came before the worker ended, and Shep read it.
  mkdir -p "$INBOX/../delivered"
  printf '{"written":"before"}\n' >"$INBOX/../delivered/guard-$id.json"
  sweep || fail "swept a card whose event Shep has"

  # delivered/ keeps an event 30 days: past that, a missing one says nothing.
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  token="$(card "$id")"
  kill -9 "$!"
  pick "$token" Allow >/dev/null
  printf %s $((31 * 86400 * 1000)) >"$CLOCK"
  sweep && [[ ! -e "$INBOX/guard-$id.json" ]] || fail "swept an answer past what delivered/ keeps"`,
  );
});

it("a card that went up late, or whose machine slept through its deadline, waits though it reads private", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  reversible
  fake_clock
  id="$(ticket "git -C $REPO push origin feature")"
  before "$id" -60
  logged_worker "$id"
  waiting "$id" -60 "less than most of its hour left"

  # The worker wakes on time, but its last poll was ten minutes before expiry.
  printf 0 >"$CLOCK"
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 600
  waiting "$id" -60 "not watched through its deadline"

  # A recent poll, but the worker wakes only after sleeping overnight.
  printf 0 >"$CLOCK"
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 60
  waiting "$id" -36000 "not watched through its deadline"

  # A card that goes up with 40 minutes left waits too.
  printf 0 >"$CLOCK"
  id="$(ticket "git -C $REPO push origin feature")"
  before "$id" 2400
  logged_worker "$id"
  waiting "$id" -60 "less than most of its hour left"

  # The same recent poll counts when the worker wakes on time.
  printf 0 >"$CLOCK"
  log_pushes
  id="$(ticket "git -C $REPO push origin feature")"
  pending_poll "$id" 60
  before "$id" -60
  default_push "$id"`,
  );
});

it("replays the guard card's checked statechart through worker loss, failed starts and moved facts", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  cd "$ROOT/tests/statechart/guard-card"
  sha256sum --quiet -c sha256sums || fail "stale: run tests/statechart/guard-card/check.sh"
  reversible
  fake_clock
  fake_hc
  id="$(ticket "git -C $REPO push origin feature")"
  hc_worker "$id"
  card "$id" >/dev/null
  kill -9 "$!"
  wait "$!" || true
  log_pushes
  # Let a pick or Close land after the replacement reads the pending revision.
  printf '%s\n' 'if [ -e "$HCDIR/next" ]; then mv "$HCDIR/next" "$XDG_STATE_HOME/bercail/shep/questions.json"; fi' >>"$HCDIR/bin"
  REPLAY=1 REPO="$REPO" BERCAIL_BIN="$HCDIR/bin" BERCAIL_SHEP_BIN="$ROOT/bin/bercail" node replay.mjs`,
  );
});
