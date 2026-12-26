// The night routine (src/routineNight.ts): when it wakes Shep and with which
// ready issues, from a stand-in bd, run as bercail routine run runs it.
// Stand-ins for hc, bd, the clock and the memory free; real git, the real
// runner, the real review queue and the real question ledger. Each test has
// its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, writeJson } from "./shell.ts";

const DAY = 1795478400; // 2026-11-24 00:00 UTC

function night(ctx: TestContext) {
  const { dir, env, need, needNode } = isolate();
  const cwd = home.dir;
  const bin = join(dir, "bin");
  need(ctx, "git", "jq", "flock");
  needNode();
  const stateRoot = join(cwd, ".local/state");
  const hcData = join(dir, "hc");
  const freeKib = join(dir, "free-kib");
  Object.assign(env, {
    HOME: cwd,
    TZ: "UTC",
    XDG_CONFIG_HOME: join(cwd, ".config"),
    XDG_STATE_HOME: stateRoot,
    XDG_DATA_HOME: join(cwd, ".local/share"),
    XDG_CACHE_HOME: join(cwd, ".cache"),
    HC_DATA: hcData,
    HC_BIN: join(bin, "hc"),
    // No Herdr window: the queue calls no worktree stale.
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    // The queue's wait is for a person; a loaded test machine must not make it UNKNOWN.
    BERCAIL_SHEP_QUEUE_WAIT: "120",
    FREE_KIB: freeKib,
    NODE_OPTIONS: `--import="${join(ROOT, "tests/free_memory.mjs")}"`,
  });
  const state = join(stateRoot, "bercail/shep");
  const records = join(stateRoot, "bercail/handoffs.jsonl");
  mkdirSync(hcData, { recursive: true });
  mkdirSync(join(state, "inbox"), { recursive: true });
  writeJson(join(hcData, "terminals.json"), []);
  config('[routine.night]\nrun = "night"\nevery = "1h"\nrepo = "~/Work/app"\n');
  // memory KIB: the memory free, of 32 GiB. 6 GiB, setup's, is room for 2 desks.
  const memory = (kib: number) => writeFileSync(freeKib, `${kib}\n`);
  memory(6291456);

  // hc: terminals in $HC_DATA/terminals.json, each {address, state, cwd, status,
  // labels}. ls, like the real one, prints no labels and filters by them; get
  // prints the whole terminal.
  const bashStub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  bashStub(
    "hc",
    `case "$1" in
  ls)
    [[ ! -f $HC_DATA/once || ! -f $HC_DATA/read ]] || exit 23
    : >"$HC_DATA/read"
    want=()
    while [[ $# -gt 0 ]]; do [[ "$1" != --label ]] || want+=("$2"); shift; done
    jq --args '{terminals: [.[] | select(. as $t | $ARGS.positional
        | all(split("=") as [$k, $v] | $t.labels[$k] == $v)) | {address, state, cwd}]}' \\
      "\${want[@]}" <"$HC_DATA/terminals.json" ;;
  get) jq -e --arg a "$2" '.[] | select(.address == $a)' "$HC_DATA/terminals.json" ;;
  *) exit 2 ;;
esac`,
  );
  // bd answers from .beads/fake/issues.json of the repo it runs in, and logs
  // its arguments in argv there: ready lists it whole, show prints one issue
  // (for the question CLI). A status file there: the status it ends with.
  bashStub(
    "bd",
    `dir="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.beads/fake"
printf '%s\\n' "$*" >>"$dir/argv"
[[ ! -f "$dir/status" ]] || exit "$(cat "$dir/status")"
case "$1" in
  ready) cat "$dir/issues.json" ;;
  show) jq -e --arg id "$2" '[.[] | select(.id == $id)] | select(length == 1)' "$dir/issues.json" ;;
  *) exit 2 ;;
esac`,
  );

  execFileSync(
    "bash",
    [
      "-ec",
      'BATS_TEST_DIRNAME="$ROOT/tests"\nsource "$ROOT/tests/test_helper.bash"\ngit_init "$1"',
      "bash",
      join(cwd, "Work/app"),
    ],
    { cwd, env },
  );
  const appPath = join(cwd, "Work/app");
  mkdirSync(join(appPath, ".beads/fake"), { recursive: true });
  writeFileSync(join(appPath, ".git/info/exclude"), ".beads/\n", { flag: "a" });
  writeJson(join(appPath, ".beads/fake/issues.json"), []);
  const app = realpathSync(appPath);

  // clock EPOCH: date +%s says EPOCH from now on.
  const realDate = execFileSync("bash", ["-c", "PATH=/usr/bin:/bin command -v date"], { encoding: "utf8" }).trim();
  const clock = (at: number) =>
    writeFileSync(join(bin, "date"), `#!/bin/sh\n[ "$1" = "+%s" ] && echo ${at} || exec ${realDate} "$@"\n`, {
      mode: 0o755,
    });

  // issue ID PRIORITY CREATED [FIELDS]: a ready issue of app, as bd ready
  // --json --brief prints one. FIELDS replaces or adds fields.
  const issue = (id: string, priority: number | null, created: string, more: object = {}) => {
    const file = join(app, ".beads/fake/issues.json");
    const rows = JSON.parse(readFileSync(file, "utf8"));
    rows.push({
      id,
      title: `Issue ${id}`,
      status: "open",
      priority,
      issue_type: "task",
      created_at: created,
      updated_at: created,
      dependency_count: 0,
      dependent_count: 0,
      comment_count: 0,
      ...more,
    });
    writeJson(file, rows);
  };
  // desk ADDR CWD STATE [ISSUE]: a live desk, as hc get prints one.
  const desk = (address: string, dir: string, state: string, issueId = "") => {
    const file = join(hcData, "terminals.json");
    const rows = JSON.parse(readFileSync(file, "utf8"));
    rows.push({
      address,
      name: null,
      state: "live",
      cwd: dir,
      status: { app: "pi", state },
      labels: { "bercail.role": "agent", ...(issueId ? { "bercail.issue": issueId } : {}) },
    });
    writeJson(file, rows);
  };
  const cli = (args: string[], input?: string) =>
    spawnSync(join(ROOT, "bin/bercail"), args, { cwd: ROOT, env, encoding: "utf8", input });
  // card ISSUE TOPIC: a planning card on ISSUE of app, asked through the real
  // question CLI as Shep asks one; prints its token.
  const card = (issueId: string, topic: string) => {
    const input = JSON.stringify({
      requestId: `ask-${issueId}-${topic}`,
      kind: "planning",
      prompt: `Start a desk on ${issueId}?`,
      options: ["Start", "Not now", "Skip this issue"],
      origin: { event: "routine:issues:20261124T100000Z", session: "shep-1", entry: null },
      repo: app,
      issue: issueId,
      topic,
      desk: null,
      base: null,
      action: null,
    });
    const out = cli(["shep", "question", "create"], input);
    expect(out.status, out.stderr).toBe(0);
    const created = JSON.parse(out.stdout);
    return `${created.id}@${created.revision}`;
  };
  // answered TOKEN CHOICE AT: the person picked CHOICE on the panel, at AT.
  const answered = (token: string, choice: string, at: string) => {
    const input = JSON.stringify({
      requestId: `pick-${token}`,
      token,
      choice,
      source: "panel picker",
    });
    const out = cli(["shep", "question", "answer"], input);
    expect(out.status, out.stderr).toBe(0);
    const file = join(state, "questions.json");
    const ledger = JSON.parse(readFileSync(file, "utf8"));
    const id = token.slice(0, token.indexOf("@"));
    const card = ledger.questions.find((q: { id: string }) => q.id === id);
    card.answer.at = at;
    writeJson(file, ledger);
  };

  // What the query prints, run as the runner runs it: from HOME, nothing on stdin.
  const argv = [join(ROOT, "src/main.ts"), "routine", "query", "night", "night"];
  const queryEnv = { ...env, BERCAIL_ROOT: ROOT };
  const query = () => spawnSync("node", argv, { cwd, env: queryEnv, encoding: "utf8" });
  // finds NIGHT TITLE DETAIL [BY]: the query's one finding, its room held by BY.
  const finds = (nightOf: string, title: string, detail: string, by = "memory") => {
    const out = query();
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout.replace(/\n+$/, "")).toBe(
      JSON.stringify({ key: `night:${nightOf}`, title: `${title} (${by})`, detail, repo: app }),
    );
  };
  // quiet: the query prints nothing and ends well.
  const quiet = () => {
    const out = query();
    expect(out.status, `${out.stdout}${out.stderr}`).toBe(0);
    expect(`${out.stdout}${out.stderr}`.replace(/\n+$/, "")).toBe("");
  };
  // loaded WHY: status 75, WHY alone on stderr, nothing on stdout.
  const loaded = (why: string) => {
    const out = query();
    expect(out.status, out.stderr).toBe(75);
    expect(out.stdout.replace(/\n+$/, "")).toBe("");
    expect(out.stderr.replace(/\n+$/, "")).toBe(why);
  };
  clock(DAY + 23 * 3600);
  return {
    stateRoot,
    records,
    app,
    clock,
    memory,
    issue,
    desk,
    card,
    answered,
    finds,
    quiet,
    loaded,
  };
}

posixOnly(
  "the night routine names every ready issue, highest priority then oldest, under the night that started that evening",
  (ctx) => {
    const { app, clock, issue, finds } = night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    issue("app-2", 1, "2026-11-03T08:00:00Z", { labels: ["guard"] });
    issue("app-3", 1, "2026-11-02T08:00:00Z");
    issue("app-4", null, "2026-10-01T08:00:00Z");
    const detail =
      "app-3 (P1): Issue app-3; app-2 (P1): Issue app-2; app-1 (P2): Issue app-1; app-4 (no priority): Issue app-4";
    finds("2026-11-24", "4 ready issues at 23:00, room for 2 desks", detail);
    expect(
      readFileSync(`${app}/.beads/fake/argv`, "utf8").replace(/\n+$/, ""),
      "what it asked bd: every ready issue, any label",
    ).toBe("ready --json --limit 0 --brief");
    clock(DAY + 86400 + 2 * 3600 + 1800);
    finds("2026-11-24", "4 ready issues at 02:00, room for 2 desks", detail);
  },
);

posixOnly("the night routine reads nothing and finds nothing from 08:00 to 22:00", (ctx) => {
  const { app, clock, issue, finds, quiet } = night(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  for (const at of [8 * 3600, 12 * 3600, 22 * 3600 - 1]) {
    clock(DAY + at);
    quiet();
  }
  expect(existsSync(`${app}/.beads/fake/argv`), "it read bd by day").toBe(false);
  clock(DAY + 22 * 3600);
  finds("2026-11-24", "1 ready issue at 22:00, room for 2 desks", "app-1 (P2): Issue app-1");
  clock(DAY + 86400 + 8 * 3600 - 1);
  finds("2026-11-24", "1 ready issue at 07:00, room for 2 desks", "app-1 (P2): Issue app-1");
});

posixOnly(
  "the night routine leaves out an epic, a plan, one a dispatch or desk or handoff holds, and one the person holds on a card",
  (ctx) => {
    const { app, records, issue, desk, card, answered, finds } = night(ctx);
    issue("app-1", 1, "2026-11-01T08:00:00Z", { issue_type: "epic" });
    issue("app-2", 1, "2026-11-01T08:00:00Z", { title: "Plan: the importer" });
    issue("app-3", 1, "2026-11-01T08:00:00Z", { status: "in_progress" });
    issue("app-4", 1, "2026-11-01T08:00:00Z", { metadata: { bercail_task: { v: 2, owner: null } } });
    issue("app-5", 1, "2026-11-01T08:00:00Z");
    desk("t5", app, "idle", "app-5");
    issue("app-6", 1, "2026-11-01T08:00:00Z");
    writeJson(records, { v: 1, path: app, branch: "six", issue: "app-6" });
    issue("app-7", 1, "2026-11-01T08:00:00Z");
    card("app-7", "decision:app-7");
    issue("app-8", 1, "2026-11-01T08:00:00Z");
    const skip = card("app-8", "routine:issues");
    answered(skip, "Skip this issue", "2026-11-01T10:00:00.000Z");
    issue("app-9", 1, "2026-11-01T08:00:00Z");
    const later = card("app-9", "routine:issues");
    answered(later, "Not now", "2026-11-24T10:00:00.000Z");
    // Past its 7 days, and a Start: neither holds it back.
    issue("app-10", 2, "2026-11-01T08:00:00Z");
    const old = card("app-10", "routine:issues");
    answered(old, "Not now", "2026-11-10T10:00:00.000Z");
    issue("app-11", 2, "2026-11-02T08:00:00Z", { title: "Planner keeps its order" });
    answered(card("app-11", "routine:issues"), "Start", "2026-11-24T10:00:00.000Z");
    finds(
      "2026-11-24",
      "2 ready issues at 23:00, room for 2 desks",
      "app-10 (P2): Issue app-10; app-11 (P2): Planner keeps its order",
    );
  },
);

posixOnly("the night routine finds nothing when nothing is ready", (ctx) => {
  const { issue, quiet } = night(ctx);
  issue("app-1", 1, "2026-11-01T08:00:00Z", { issue_type: "epic" });
  quiet();
});

posixOnly(
  "the night routine offers work however many desks work and heavy jobs wait, with the room the free memory leaves, and none under 4 GiB",
  (ctx) => {
    const { stateRoot, app, issue, desk, memory, finds, loaded } = night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    for (let i = 1; i <= 6; i++) desk(`t${i}`, app, "working");
    const slots = join(stateRoot, "bercail/test-slots");
    mkdirSync(slots, { recursive: true });
    writeFileSync(join(slots, `wait.000000000001.${process.pid}`), "tests/run.sh, waiting\n");
    finds("2026-11-24", "1 ready issue at 23:00, room for 2 desks", "app-1 (P2): Issue app-1");
    memory(4194304);
    finds("2026-11-24", "1 ready issue at 23:00, room for 1 desk", "app-1 (P2): Issue app-1");
    memory(19922944);
    finds("2026-11-24", "1 ready issue at 23:00, room for 11 desks", "app-1 (P2): Issue app-1");
    rmSync(`${app}/.beads/fake/argv`);
    memory(3145728);
    loaded("0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB");
    expect(existsSync(`${app}/.beads/fake/argv`), "it read bd under load").toBe(false);
  },
);
