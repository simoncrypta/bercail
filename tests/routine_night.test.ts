// The night routine (src/routineNight.ts): when it wakes Shep and with which
// ready issues, from a stand-in bd, run as bercail routine run runs it.
// Stand-ins for hc, bd, the clock and the memory free; real git, the real
// runner, the real review queue and the real question ledger. Each test has
// its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, json, writeJson } from "./shell.ts";

const DAY = 1795478400; // 2026-11-24 00:00 UTC

// find DIR -name 'routine*' | wc -l: recursive, matching each basename.
function countRoutineEvents(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith("routine")) count += 1;
    if (entry.isDirectory()) count += countRoutineEvents(join(dir, entry.name));
  }
  return count;
}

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
  const memory = (kib: number | string) => writeFileSync(freeKib, `${kib}\n`);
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

  const gitInit = (path: string) =>
    execFileSync(
      "bash",
      ["-ec", 'BATS_TEST_DIRNAME="$ROOT/tests"\nsource "$ROOT/tests/test_helper.bash"\ngit_init "$1"', "bash", path],
      { cwd, env },
    );
  const appPath = join(cwd, "Work/app");
  gitInit(appPath);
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
  const routine = (...args: string[]) => cli(["routine", ...args]);
  // night run: bercail routine run night prints night: WHAT.
  const nightRun = (what: string) => {
    const out = routine("run", "night");
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout.startsWith(`night: ${what}`), out.stdout).toBe(true);
  };
  const dryRun = () => {
    const out = routine("run", "night", "--dry-run");
    expect(out.status, out.stderr).toBe(0);
    return out.stdout;
  };
  const appendConfig = (text: string) => writeFileSync(join(cwd, ".config/bercail/config.toml"), text, { flag: "a" });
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
  const queryEnv = { ...env, BERCAIL_ROOT: ROOT };
  const compiled = (...args: string[]) =>
    spawnSync("node", [join(ROOT, "src/main.ts"), "routine", ...args], { cwd, env: queryEnv, encoding: "utf8" });
  const query = () => compiled("query", "night", "night");
  // Merge at the child so stdout and stderr keep their write order, as bats 2>&1 does.
  const mergedQuery = () =>
    spawnSync(
      "bash",
      ["-c", 'exec "$@" 2>&1', "run", "node", join(ROOT, "src/main.ts"), "routine", "query", "night", "night"],
      { cwd, env: queryEnv, encoding: "utf8" },
    );
  // fails WHY [RUN]: the query fails with status 1, no stdout, and error: WHY on stderr.
  const fails = (why: string, run = query) => {
    const out = run();
    expect(out.status, `${out.stdout}${out.stderr}`).toBe(1);
    expect(out.stdout.replace(/\n+$/, ""), "its stdout").toBe("");
    expect(out.stderr.replace(/\n+$/, ""), "its stderr").toBe(`error: ${why}`);
  };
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
    env,
    bin,
    hcData,
    freeKib,
    stateRoot,
    records,
    app,
    clock,
    memory,
    issue,
    desk,
    card,
    answered,
    compiled,
    query,
    mergedQuery,
    fails,
    cli,
    routine,
    nightRun,
    dryRun,
    gitInit,
    need,
    appendConfig,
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

posixOnly(
  "the night routine offers the room the plans leave beside the desks with a job, and none once a test run has waited 10 minutes",
  (ctx) => {
    const { env, stateRoot, app, issue, desk, memory, finds } = night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    const usage = join(stateRoot, "omarchy/agents/usage");
    const slots = join(stateRoot, "bercail/test-slots");
    mkdirSync(usage, { recursive: true });
    mkdirSync(slots, { recursive: true });
    memory(19922944);
    writeFileSync(
      join(usage, "claude.json"),
      `${JSON.stringify({
        limits: [{ label: "Session (5-hour)", percent: 0.7 }],
        limitsStale: false,
        limitsFetchedAt: Date.now(),
      })}\n`,
    );
    finds("2026-11-24", "1 ready issue at 23:00, room for 3 desks", "app-1 (P2): Issue app-1", "tokens");
    for (let i = 1; i <= 4; i++) desk(`t${i}`, app, "working", `app-1${i}`);
    desk("t5", app, "idle");
    finds("2026-11-24", "1 ready issue at 23:00, room for 2 desks", "app-1 (P2): Issue app-1", "tokens");
    const wait = join(slots, `wait.000000000001.${process.pid}`);
    const out = spawnSync(
      "bash",
      [
        "-c",
        'exec 9>"$1"; flock 9; touch -d "-11 minutes" "$1"; shift; exec node "$@"',
        "bash",
        wait,
        join(ROOT, "src/main.ts"),
        "routine",
        "query",
        "night",
        "night",
      ],
      { cwd: home.dir, env: { ...env, BERCAIL_ROOT: ROOT }, encoding: "utf8" },
    );
    expect(out.status, out.stderr).toBe(75);
    expect(out.stdout.replace(/\n+$/, ""), "its stdout").toBe("");
    expect(out.stderr.replace(/\n+$/, ""), "its stderr").toBe("0 new desks: test queue 11 min");
  },
);

posixOnly("the night routine fails, and is never under load, when the memory free cannot be read", (ctx) => {
  const { freeKib, issue, mergedQuery } = night(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  rmSync(freeKib);
  const out = mergedQuery();
  const why = out.stdout.replace(/\n+$/, "");
  expect(out.status, why).toBe(1);
  expect(why.endsWith("error: could not read the room for another desk"), `why: ${why}`).toBe(true);
});

posixOnly(
  "an advisory review budget lets night send ready work to Shep while the queue still reports the overage",
  (ctx) => {
    const { env, stateRoot, records, app, issue, card, desk, memory, loaded, routine, nightRun, appendConfig, cli } =
      night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    issue("app-2", 1, "2026-11-01T08:00:00Z");
    card("app-2", "decision:app-2");
    issue("app-9", 2, "2026-10-01T08:00:00Z", { status: "in_progress" });
    execFileSync("git", ["-C", app, "worktree", "add", "-q", "-b", "export", `${app}.export`], { env });
    writeFileSync(join(`${app}.export`, "export.txt"), Array.from({ length: 5561 }, (_, i) => `${i + 1}\n`).join(""));
    execFileSync("git", ["-C", `${app}.export`, "add", "export.txt"], { env });
    writeJson(records, { v: 1, path: `${app}.export`, branch: "export", issue: "app-9", desk: "t9" });
    desk("t9", `${app}.export`, "done", "app-9");
    loaded(`5561 lines wait on review in ${app}, over its budget of 1000`);

    appendConfig('review_budget_mode = "advisory"\n');
    memory(3145728);
    loaded("0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB");
    memory(6291456);

    const dry = routine("run", "night", "--dry-run");
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout, dry.stderr).toMatch(
      /1 ready issue at 23:00, room for 2 desks \(memory\)[\s\S]*app-1 \(P2\): Issue app-1; the review queue is over its budget/,
    );
    nightRun("emitted, 1 found (1 new, 0 changed)");
    expect(countRoutineEvents(join(stateRoot, "bercail/shep/inbox")), "events sent to Shep").toBe(1);
    const queue = cli(["shep", "queue", "--repo", app, "--json"]);
    expect(queue.status, queue.stderr).toBe(0);
    const row = JSON.parse(queue.stdout);
    expect(row.repo.over && row.repo.lines === 5561 && row.repo.budget === 1000, `queue: ${queue.stdout}`).toBe(true);

    // Working on the staged change takes it off the queue and clears the warning.
    desk("t10", `${app}.export`, "working", "app-9");
    nightRun("skipped (quiet), 1 found");
  },
);

posixOnly("the night routine names 10 issues and counts the rest", (ctx) => {
  const { issue, finds } = night(ctx);
  const detail: string[] = [];
  for (let i = 10; i <= 21; i++) issue(`app-${i}`, 2, `2026-11-${i}T08:00:00Z`);
  for (let i = 10; i <= 19; i++) detail.push(`app-${i} (P2): Issue app-${i}`);
  finds("2026-11-24", "12 ready issues at 23:00, room for 2 desks", `${detail.join("; ")}; and 2 more`);
});

posixOnly(
  "the night routine fails, and is never under load, when bd does not list the issues or lists something else",
  (ctx) => {
    const { app, issue, mergedQuery, fails } = night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    writeFileSync(join(app, ".beads/fake/status"), "75\n");
    let out = mergedQuery();
    expect(out.status, out.stdout).toBe(1);
    expect(out.stdout.replace(/\n+$/, ""), "why").toBe(
      `error: bd could not list the ready issues of ${app} (bd ready --json)`,
    );
    rmSync(join(app, ".beads/fake/status"));
    writeFileSync(join(app, ".beads/fake/issues.json"), '{"id": "app-1"}\n');
    out = mergedQuery();
    expect(out.status, out.stdout).toBe(1);
    expect(out.stdout.replace(/\n+$/, ""), "why").toBe(
      `error: bd listed the ready issues of ${app} as something other than a JSON array of issues`,
    );
    writeFileSync(join(app, ".beads/fake/issues.json"), "");
    fails(`bd listed the ready issues of ${app} as something other than a JSON array of issues`);
  },
);

posixOnly("night refuses a malformed handoff instead of offering its issue", (ctx) => {
  const { records, issue, fails } = night(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  writeFileSync(records, '{"issue":"app-1","path":42}\n');
  fails(`could not read ${records}`);
});

posixOnly("night refuses an unreadable card or a lost ledger with a backup", (ctx) => {
  const { stateRoot, issue, card, answered, fails } = night(ctx);
  const ledger = "the question ledger could not be read (bercail shep questions --json --all)";
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  answered(card("app-1", "routine:issues"), "Not now", "2026-11-24");
  fails(ledger);
  const state = join(stateRoot, "bercail/shep");
  renameSync(join(state, "questions.json"), join(state, "questions.json.1"));
  fails(ledger);
  symlinkSync("missing", join(state, "questions.json"));
  fails(ledger);
});

posixOnly("night needs a fresh desk list for the review queue even with an advisory budget", (ctx) => {
  const { hcData, app, issue, fails, appendConfig } = night(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  appendConfig('review_budget_mode = "advisory"\n');
  writeFileSync(join(hcData, "once"), "");
  fails(`the review queue of ${app} could not be read (bercail shep queue --repo ${app} --json)`);
  fails("hc did not list the desks");
});

posixOnly("night checks the card's git directory before load", (ctx) => {
  const { env, bin, app, memory, fails } = night(ctx);
  memory(0);
  const realGit = execFileSync("bash", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$*" in *--git-common-dir) echo "$HOME/gone";; *) exec "${realGit}" "$@";; esac\n`,
    { mode: 0o755 },
  );
  fails(`git could not name the git dir of ${app}`);
});

posixOnly("night never takes a broken link to the usage folder for free room", (ctx) => {
  const { stateRoot, issue, fails } = night(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  mkdirSync(join(stateRoot, "omarchy"), { recursive: true });
  symlinkSync("gone", join(stateRoot, "omarchy/agents"));
  fails("could not read the room for another desk");
});

posixOnly("room refuses malformed memory and usage instead of printing a count", (ctx) => {
  const { stateRoot, memory, fails, appendConfig, compiled } = night(ctx);
  const usage = join(stateRoot, "omarchy/agents/usage");
  const why = "could not read the room for another desk";
  appendConfig('[routine.offer]\nrun = "issues"\nevery = "4h"\nrepo = "~/Work/app"\n');
  memory("bad");
  fails(why, () => compiled("query", "issues", "offer"));
  memory(6291456);
  mkdirSync(usage, { recursive: true });
  writeFileSync(join(usage, "claude.json"), '{"limits":"broken"}\n');
  fails(why, () => compiled("query", "issues", "offer"));
  fails(why);
});

posixOnly(
  "with a desk working, positive room changes and midnight stay quiet, but room returning wakes Shep",
  (ctx) => {
    const { app, stateRoot, issue, desk, appendConfig, memory, clock, nightRun, dryRun } = night(ctx);
    appendConfig('hours = "all"\n');
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    desk("t2", app, "working", "app-2");
    nightRun("emitted, 1 found (1 new, 0 changed)");
    memory(4194304);
    nightRun("skipped (quiet), 1 found");
    clock(DAY + 86400);
    nightRun("skipped (quiet), 1 found");
    expect(dryRun()).toMatch(/1 ready issue at 00:00, room for 1 desk \(memory\)[\s\S]*app-1 \(P2\): Issue app-1/);
    memory(3145728);
    nightRun("skipped (load): 0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB; run ");
    memory(4194304);
    nightRun("emitted, 1 found (0 new, 1 changed)");
    expect(countRoutineEvents(join(stateRoot, "bercail/shep/inbox"))).toBe(2);
  },
);

posixOnly("night wakes Shep every run until a desk works in this repo, even with another repo working", (ctx) => {
  const { app, gitInit, issue, desk, hcData, nightRun } = night(ctx);
  const other = join(home.dir, "Work/other");
  gitInit(other);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  desk("t1", other, "working", "other-1");
  desk("t2", app, "working", "app-2");
  nightRun("emitted, 1 found (1 new, 0 changed)");
  desk("t4", app, "working");
  const file = join(hcData, "terminals.json");
  const terms = json(file);
  terms[1].status.state = "idle";
  terms[2].labels["bercail.shep"] = "bg";
  writeJson(file, terms);
  nightRun("emitted, 1 found (0 new, 1 changed)");
  nightRun("emitted, 1 found (0 new, 1 changed)");
  desk("t3", app, "working", "app-3");
  nightRun("skipped (quiet), 1 found");
});

posixOnly("night replaces a saved full-row hash once, then remembers departures without waking Shep", (ctx) => {
  const { app, env, stateRoot, hcData, issue, desk, query, nightRun, need } = night(ctx);
  need(ctx, "sha256sum");
  desk("t1", app, "working", "app-1");
  issue("app-2", 1, "2026-11-01T08:00:00Z");
  issue("app-3", 2, "2026-11-01T08:00:00Z");
  const out = query();
  expect(out.status, out.stderr).toBe(0);
  const row = execFileSync("jq", ["-cS", ". + {issue:null}"], { env, input: out.stdout });
  const [hash] = execFileSync("sha256sum", { env, input: row, encoding: "utf8" }).split(" ");
  const dir = join(stateRoot, "bercail/routines/night");
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "state.json"), { sent: { "night:2026-11-24": hash } });
  nightRun("emitted, 1 found (0 new, 1 changed)");
  nightRun("skipped (quiet), 1 found");
  desk("t2", app, "working", "app-2");
  nightRun("skipped (quiet), 1 found");
  const file = join(hcData, "terminals.json");
  writeJson(file, json(file).slice(0, 1));
  nightRun("emitted, 1 found (0 new, 1 changed)");
});

posixOnly("night stays quiet when an issue joins below the ten shown and wakes when it reaches tenth", (ctx) => {
  const { app, issue, desk, nightRun, dryRun } = night(ctx);
  desk("t1", app, "working", "app-1");
  for (let i = 10; i <= 19; i++) issue(`app-${i}`, 2, `2026-11-${i}T08:00:00Z`);
  nightRun("emitted, 1 found (1 new, 0 changed)");
  issue("app-20", 2, "2026-11-20T08:00:00Z");
  nightRun("skipped (quiet), 1 found");
  expect(dryRun()).toMatch(/11 ready issues[\s\S]*app-19 \(P2\): Issue app-19; and 1 more/);
  desk("t2", app, "working", "app-10");
  nightRun("emitted, 1 found (0 new, 1 changed)");
});

posixOnly(
  "the night routine keeps the hours its entry gives: all of them, keyed by each day, or a window within the day",
  (ctx) => {
    const { issue, appendConfig, clock, finds, quiet } = night(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    appendConfig('hours = "all"\n');
    clock(DAY + 12 * 3600);
    finds("2026-11-24", "1 ready issue at 12:00, room for 2 desks", "app-1 (P2): Issue app-1");
    clock(DAY + 86400 + 1800);
    finds("2026-11-25", "1 ready issue at 00:00, room for 2 desks", "app-1 (P2): Issue app-1");
    config('[routine.night]\nrun = "night"\nevery = "1h"\nrepo = "~/Work/app"\nhours = "09-17"\n');
    for (const at of [9 * 3600 - 1, 17 * 3600, 23 * 3600]) {
      clock(DAY + at);
      quiet();
    }
    clock(DAY + 9 * 3600);
    finds("2026-11-24", "1 ready issue at 09:00, room for 2 desks", "app-1 (P2): Issue app-1");
    clock(DAY + 17 * 3600 - 1);
    finds("2026-11-24", "1 ready issue at 16:00, room for 2 desks", "app-1 (P2): Issue app-1");
  },
);

posixOnly("all day every 30 minutes, a daytime dry run names the ready issues, and under load names none", (ctx) => {
  const { issue, clock, memory, dryRun } = night(ctx);
  config('[routine.night]\nrun = "night"\nevery = "30m"\nhours = "all"\nrepo = "~/Work/app"\n');
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  clock(DAY + 14 * 3600 + 1800);
  expect(dryRun()).toContain("1 ready issue at 14:00, room for 2 desks");
  memory(3145728);
  const loaded = dryRun();
  expect(loaded).toContain("skipped (load): 0 new desks: memory 3.0 GiB free");
  expect(loaded).not.toContain("ready issue");
});
