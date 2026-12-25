// bercail guard ask: the model-free worker for an ask the guard handed off from
// Shep's session (docs/plans/shep-free-guard.md). Each test writes a ticket the way
// the guard does, runs the worker against a real ledger (bercail shep question), a
// real checkout and a bare remote, and answers its card as the panel does. Stand-ins
// for notify-send; a temp HOME. tests/guard_ask.bats holds the rest.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

// Kills each process whose environment has this case's folder, whole, as its BATS_TEST_TMPDIR. A few rounds,
// as one may just have started another, and no more: one the kernel holds may not go.
async function endStrays(dir: string) {
  for (let round = 0, found = true; found && round < 20; round++) {
    found = false;
    for (const pid of readdirSync("/proc").map(Number)) {
      if (!pid || pid === process.pid || pid === process.ppid) continue;
      try {
        if (statSync(`/proc/${pid}`).uid !== process.getuid!()) continue;
        if (!readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`BATS_TEST_TMPDIR=${dir}`)) continue;
        process.kill(pid, "SIGKILL");
        found = true;
      } catch {} // It ended.
    }
    if (found) await sleep(50);
  }
}

async function askCase(ctx: TestContext, body: string) {
  const { dir, env, source } = shellChild();
  // Runs after the case's process group is killed. The worker's git push is in a group of its own: a worker told to
  // stop ends it, but not one killed with the case's shell or once its time ran out.
  onTestFinished(({ task }) => (task.result?.state === "fail" ? endStrays(dir) : undefined));
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  // Where need node finds the real one, as test_helper's isolate notes it in Bats.
  env.TEST_REAL_PATH = dirname(process.execPath);
  const { direct } = await source(String.raw`{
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
  export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1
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
  # Each update of the remote's refs is in its reflog, so a second push shows.
  git -C "$ORIGIN" config core.logAllRefUpdates always
  git -C "$REPO" remote add origin "$ORIGIN"
}

# Only the workers: bats's timeout watchdog is a background job of this shell too.
teardown() {
  local pid
  # A stopped one ends only once it runs again.
  for pid in "${"${WORKERS[@]}"}"; do kill "$pid" 2>/dev/null && kill -CONT "$pid" 2>/dev/null || true; done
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
WORKERS=()
worker() {
  # The script, not the function: $! is then the worker itself, which teardown can end.
  "$ROOT/bin/bercail" guard ask "$1" >"$BATS_TEST_TMPDIR/worker-$1.${"${2:-1}"}" 2>&1 &
  WORKERS+=("$!")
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
}`);
  // setup, the case and teardown share one subshell, as in Bats: teardown sees the workers the case started.
  await direct(`ask_case() {${body}\n}\n(trap teardown EXIT; setup; ask_case)`);
  const skipped = join(dir, "skipped");
  if (existsSync(skipped)) ctx.skip(readFileSync(skipped, "utf8"));
}

it("on the person's Allow the worker pushes the pinned commit to the pinned URL once, and a restart runs nothing", async (ctx) => {
  await askCase(
    ctx,
    String.raw`
  id="$(ticket "git -C $REPO push origin feature")"
  worker "$id"
  token="$(card "$id")"
  notice "notify-send Bercail Decisions: allow push of $ORIGIN refs/heads/feature?"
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
  [[ ! -e "$INBOX/guard-$id.json" && "$(pushes)" -eq 1 ]] || fail "ran twice"`,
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
