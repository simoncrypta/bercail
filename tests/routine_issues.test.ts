// Which ready issue the routine offers from bd or a source command, and when it offers none.
// Stand-ins for hc, bd and the clock; real git, runner, review queue and question ledger.
// Each test has its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, json } from "./shell.ts";

const DAY = 1795478400; // 2026-11-24 00:00 UTC
const strip = (text: string) => text.replace(/\n+$/, "");

function issues(ctx: TestContext) {
  const { dir, env, need, needNode, run, stub } = isolate();
  const cwd = home.dir;
  need(ctx, "git", "jq", "flock", "sha256sum");
  needNode();
  env.HOME = cwd;
  env.XDG_CONFIG_HOME = join(cwd, ".config");
  env.XDG_STATE_HOME = join(cwd, ".local/state");
  env.XDG_DATA_HOME = join(cwd, ".local/share");
  env.XDG_CACHE_HOME = join(cwd, ".cache");
  // No Herdr window: the queue calls no worktree stale.
  env.HERDR_APP_BIN = join(dir, "no-herdr-app");
  // The queue's wait is for a person; a loaded test machine must not make it UNKNOWN.
  env.BERCAIL_SHEP_QUEUE_WAIT = "120";
  env.FREE_KIB = join(dir, "free-kib");
  env.NODE_OPTIONS = `--import="${ROOT}/tests/free_memory.mjs"`;
  // memory KIB: the memory free, of 32 GiB. 4 GiB, setup's, is the least a desk may start with.
  function memory(kib: number) {
    writeFileSync(env.FREE_KIB!, `${kib}\n`);
  }
  memory(4194304);
  // clock EPOCH: date +%s says EPOCH from now on.
  function clock(epoch: number) {
    stub("date", `[ "$1" = "+%s" ] && echo ${epoch} || exec /usr/bin/date "$@"`);
  }
  clock(DAY + 36000); // 2026-11-24 10:00 UTC, the fixed clock the Bats setup used.
  const STATE = join(env.XDG_STATE_HOME, "bercail/shep");
  const RECORDS = join(env.XDG_STATE_HOME, "bercail/handoffs.jsonl");
  const CONFIG = join(env.XDG_CONFIG_HOME, "bercail/config.toml");
  const HC_DATA = join(dir, "hc");
  env.HC_DATA = HC_DATA;
  env.HC_BIN = join(dir, "bin/hc");
  mkdirSync(join(HC_DATA), { recursive: true });
  mkdirSync(join(STATE, "inbox"), { recursive: true });
  writeFileSync(join(HC_DATA, "terminals.json"), "[]\n");
  config('[routine.issues]\nrun = "issues"\nevery = "4h"\nrepo = "~/Work/app"\n');

  // hc: terminals in $HC_DATA/terminals.json, each {address, state, cwd, status,
  // labels}. ls, like the real one, prints no labels and filters by them; get
  // prints the whole terminal. $HC_DATA/status: the status every call ends with.
  const bashStub = (name: string, body: string) =>
    writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  bashStub(
    "hc",
    String.raw`[[ ! -f "$HC_DATA/status" ]] || exit "$(cat "$HC_DATA/status")"
case "$1" in
  ls)
    want=()
    while [[ $# -gt 0 ]]; do [[ "$1" != --label ]] || want+=("$2"); shift; done
    jq --args '{terminals: [.[] | select(. as $t | $ARGS.positional
        | all(split("=") as [$k, $v] | $t.labels[$k] == $v)) | {address, state, cwd}]}' \
      "${"$"}{want[@]}" <"$HC_DATA/terminals.json" ;;
  get) jq -e --arg a "$2" '.[] | select(.address == $a)' "$HC_DATA/terminals.json" ;;
  *) exit 2 ;;
esac`,
  );
  // bd answers from .beads/fake of the repo it runs in, and logs its arguments
  // in argv there. ready lists issues.json whole, whatever -l names: the label
  // and the status are the routine's to check too. show prints one issue, list
  // them all. A status file there: the status every call ends with. ready.json,
  // when there: what ready prints instead.
  bashStub(
    "bd",
    String.raw`dir="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.beads/fake"
printf '%s\n' "$*" >>"$dir/argv"
[[ ! -f "$dir/status" ]] || exit "$(cat "$dir/status")"
case "$1" in
  ready) cat "$dir/ready.json" 2>/dev/null || cat "$dir/issues.json" ;;
  show) jq -e --arg id "$2" '[.[] | select(.id == $id)] | select(length == 1)' "$dir/issues.json" ;;
  list) cat "$dir/issues.json" ;;
  *) exit 2 ;;
esac`,
  );

  // app: the repo the routine reads. other: another repo, with its own beads.
  function repo(name: string) {
    const path = join(cwd, "Work", name);
    execFileSync(
      "bash",
      [
        "-ec",
        `BATS_TEST_DIRNAME="$ROOT/tests"
source "$ROOT/tests/test_helper.bash"
git_init "$1"`,
        "bash",
        path,
      ],
      { cwd, env },
    );
    mkdirSync(join(path, ".beads/fake"), { recursive: true });
    appendFileSync(join(path, ".git/info/exclude"), ".beads/\n");
    writeFileSync(join(path, ".beads/fake/issues.json"), "[]\n");
    return realpathSync(path);
  }
  const APP = repo("app");
  const OTHER = repo("other");
  // issue ID PRIORITY CREATED [FIELDS-JSON] [REPO]: an open issue of app, or of
  // REPO, labelled routine, as bd ready --json --brief prints one. FIELDS replaces
  // or adds fields.
  function issue(id: string, priority: number, created: string, fields?: object, repo = APP) {
    const file = join(repo, ".beads/fake/issues.json");
    const rows = JSON.parse(readFileSync(file, "utf8"));
    rows.push({
      id,
      title: `Issue ${id}`,
      status: "open",
      priority,
      issue_type: "task",
      created_at: created,
      updated_at: created,
      labels: ["routine"],
      dependency_count: 0,
      dependent_count: 0,
      comment_count: 0,
      ...fields,
    });
    writeFileSync(file, `${JSON.stringify(rows)}\n`);
  }

  // desk ADDR CWD STATE [ISSUE]: a live desk, as hc get prints one.
  function desk(address: string, cwd: string, state: string, issue?: string) {
    const file = join(HC_DATA, "terminals.json");
    const rows = JSON.parse(readFileSync(file, "utf8"));
    rows.push({
      address,
      name: null,
      state: "live",
      cwd,
      status: { app: "pi", state },
      labels: { "bercail.role": "agent", ...(issue ? { "bercail.issue": issue } : {}) },
    });
    writeFileSync(file, `${JSON.stringify(rows)}\n`);
  }

  // What the query prints, run as the runner runs it: from HOME, nothing on stdin.
  const argv = [join(ROOT, "src/main.ts"), "routine", "query", "issues", "issues"];
  function query() {
    const result = spawnSync("node", argv, { cwd, env: { ...env, BERCAIL_ROOT: ROOT }, input: "", encoding: "utf8" });
    if (result.error) throw result.error;
    return result;
  }
  function merged() {
    return run(["node", ...argv], { cwd, env: { BERCAIL_ROOT: ROOT } });
  }
  // offers ID [DETAIL]: the query offers ID of app, and nothing else.
  function offers(id: string, detail?: string) {
    const d = detail === undefined ? "P2, created 2026-11-01" : detail;
    const result = query();
    if (result.status !== 0) throw new Error(`the query failed: ${result.stdout}`);
    const expected = JSON.stringify({
      key: `issue:${id}`,
      title: `${id}: Issue ${id}`,
      detail: d,
      repo: APP,
      issue: id,
    });
    expect(strip(result.stdout), "the finding").toBe(expected);
  }
  // fails WHY: the query fails, with status 1 and never load's 75, and WHY is
  // the last line on stderr.
  function fails(why: string) {
    const result = query();
    const stderr = result.stderr;
    expect(result.status, stderr).toBe(1);
    expect(strip(result.stdout), "its stdout").toBe("");
    const text = stderr.endsWith("\n") ? stderr.slice(0, -1) : stderr;
    expect(text.split("\n").at(-1) ?? "", "its last line on stderr").toBe(`error: ${why}`);
    return stderr;
  }

  function question(op: string, input: object) {
    const result = spawnSync(join(ROOT, "bin/bercail"), ["shep", "question", op], {
      cwd: ROOT,
      env,
      input: JSON.stringify(input),
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${op} failed: ${result.stderr}`);
    return result.stdout;
  }
  // card ISSUE [TOPIC] [REPO]: the routine's Start card on ISSUE, asked through
  // the real question CLI as Shep asks it; prints its token.
  function card(issueId: string, topic = "routine:issues", repo = APP) {
    const created = JSON.parse(
      question("create", {
        requestId: `ask-${issueId}-${topic}-${repo}`,
        kind: "planning",
        prompt: `Start a desk on ${issueId}?`,
        options: ["Start", "Not now", "Skip this issue"],
        origin: { event: "routine:issues:20261124T100000Z", session: "shep-1", entry: null },
        repo,
        issue: issueId,
        topic,
        desk: null,
        base: null,
        action: null,
      }),
    );
    return `${created.id}@${created.revision}`;
  }
  // ledger [JQ ARGS...] FILTER: rewrite the question ledger with JQ.
  function ledger(...args: string[]) {
    const file = join(STATE, "questions.json");
    const out = execFileSync("jq", [...args, file], { env, encoding: "utf8" });
    writeFileSync(file, out);
  }
  // answered TOKEN CHOICE AT: the person picked CHOICE on the panel, at AT.
  function answered(token: string, choice: string, at: string) {
    question("answer", { requestId: `pick-${token}`, token, choice, source: "panel picker" });
    ledger(
      "--arg",
      "id",
      token.split("@")[0]!,
      "--arg",
      "at",
      at,
      "(.questions[] | select(.id == $id) | .answer.at) = $at",
    );
  }
  // withdrawn TOKEN AT: Shep withdrew the card, at AT.
  function withdrawn(token: string, at: string) {
    question("withdraw", { requestId: `drop-${token}`, token, reason: "moot" });
    ledger(
      "--arg",
      "id",
      token.split("@")[0]!,
      "--arg",
      "at",
      at,
      "(.questions[] | select(.id == $id) | .withdrawal.at) = $at",
    );
  }
  // loaded WHY: under load the query offers nothing: status 75, WHY alone on
  // stderr, nothing on stdout.
  function loaded(why: string) {
    const result = query();
    expect(result.status, result.stderr).toBe(75);
    expect(strip(result.stdout), "its stdout").toBe("");
    expect(strip(result.stderr), "its stderr").toBe(why);
  }

  // The routine reads its issues from this script instead of bd.
  function sourceCommand(body: string, ...args: string[]) {
    mkdirSync(join(cwd, "bin"), { recursive: true });
    writeFileSync(join(cwd, "bin/issues"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    const command = ["~/bin/issues", "--ready", ...args];
    appendFileSync(CONFIG, `source = "command"\nsource_command = ${JSON.stringify(command)}\n`);
  }

  const cli = join(ROOT, "bin/bercail");
  const args = ["routine", "run", "issues"];
  function routine(...flags: string[]) {
    return strip(execFileSync(cli, [...args, ...flags], { env, cwd: ROOT, encoding: "utf8" }));
  }
  function mergedRun(...flags: string[]) {
    return run([cli, ...args, ...flags], { cwd: ROOT });
  }
  const ROUTINE = join(env.XDG_STATE_HOME, "bercail/routines/issues");
  const stateFile = join(ROUTINE, "state.json");
  const runsFile = join(ROUTINE, "runs.jsonl");
  // The last run's line in runs.jsonl, its id and times left out.
  function lastRun() {
    const input = readFileSync(runsFile, "utf8").replace(/\n$/, "").split("\n").at(-1);
    return strip(execFileSync("jq", ["-c", "del(.id, .due, .start, .end)"], { input, env, encoding: "utf8" }));
  }
  // The routine's events in Shep's inbox: a card's answer is an event there too.
  function events() {
    return readdirSync(join(STATE, "inbox"), { recursive: true, encoding: "utf8" }).filter((name) =>
      /(^|\/)routine_issues_.*\.json$/.test(name),
    );
  }

  return {
    env,
    dir,
    stub,
    sourceCommand,
    routine,
    mergedRun,
    stateFile,
    runsFile,
    lastRun,
    events,
    APP,
    OTHER,
    RECORDS,
    CONFIG,
    STATE,
    HC_DATA,
    issue,
    desk,
    clock,
    memory,
    card,
    ledger,
    answered,
    withdrawn,
    merged,
    offers,
    fails,
    loaded,
  };
}

posixOnly(
  "the issues routine offers the ready issue of highest priority, then the oldest, with its repo and issue",
  (ctx) => {
    const { APP, issue, offers } = issues(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    issue("app-2", 1, "2026-11-03T08:00:00Z");
    // Created an hour before app-4, though its text sorts after: an offset, and a fraction.
    issue("app-3", 1, "2026-11-02T10:00:00.5+02:00");
    issue("app-4", 1, "2026-11-02T09:00:00Z");
    issue("app-5", 3, "2026-10-01T08:00:00Z");
    offers("app-3", "P1, created 2026-11-02");
    expect(strip(readFileSync(join(APP, ".beads/fake/argv"), "utf8")), "what it asked bd, in app").toBe(
      "ready --json --limit 0 --brief -l routine",
    );
  },
);

posixOnly("the issues routine offers nothing when no issue is ready", (ctx) => {
  const { merged } = issues(ctx);
  const out = merged();
  expect(out.status, `the query failed: ${out.output}`).toBe(0);
  expect(strip(out.output), "what it prints").toBe("");
});

posixOnly("the issues routine never offers an issue without its label, or one that is not open", (ctx) => {
  const { issue, merged } = issues(ctx);
  issue("app-1", 0, "2026-11-01T08:00:00Z", { labels: ["night"] });
  issue("app-2", 0, "2026-11-01T08:00:00Z", { labels: [] });
  issue("app-3", 0, "2026-11-01T08:00:00Z", { status: "in_progress" });
  const out = merged();
  expect(out.status, `the query failed: ${out.output}`).toBe(0);
  expect(strip(out.output), "what it prints").toBe("");
});

posixOnly("issues refuses a string of labels rather than matching part of one", (ctx) => {
  const { APP, issue, fails } = issues(ctx);
  issue("app-1", 0, "2026-11-01T08:00:00Z", { labels: "not-routine" });
  fails(`bd listed the ready issues of ${APP} as something other than a JSON array of issues`);
});

posixOnly("the issues routine reads the label its entry names", (ctx) => {
  const { APP, CONFIG, issue, offers } = issues(ctx);
  appendFileSync(CONFIG, 'label = "night"\n');
  issue("app-1", 1, "2026-11-01T08:00:00Z");
  issue("app-2", 2, "2026-11-01T08:00:00Z", { labels: ["night"] });
  offers("app-2");
  expect(strip(readFileSync(join(APP, ".beads/fake/argv"), "utf8")), "what it asked bd").toBe(
    "ready --json --limit 0 --brief -l night",
  );
});

posixOnly("the issues routine skips an issue with a live desk on it, not one whose desk is in another repo", (ctx) => {
  const { APP, OTHER, issue, desk, offers } = issues(ctx);
  issue("app-1", 1, "2026-11-01T08:00:00Z");
  issue("app-2", 2, "2026-11-01T08:00:00Z");
  desk("t1", OTHER, "idle", "app-1");
  offers("app-1", "P1, created 2026-11-01");
  desk("t2", APP, "idle", "app-1");
  offers("app-2");
});

posixOnly(
  "the issues routine skips an issue with a handoff record in its repo, its checkout there or gone, not one of another repo",
  (ctx) => {
    const { env, APP, OTHER, RECORDS, issue, offers, fails } = issues(ctx);
    issue("app-1", 1, "2026-11-01T08:00:00Z");
    issue("app-2", 1, "2026-11-02T08:00:00Z");
    issue("app-3", 2, "2026-11-01T08:00:00Z");
    execFileSync("git", ["-C", APP, "worktree", "add", "-q", "-b", "fix", `${APP}.fix`], { env });
    writeFileSync(RECORDS, "not json\n{}\n");
    fails(`could not read ${RECORDS}`); // Dispatch cannot establish ownership either.
    writeFileSync(RECORDS, "");
    appendFileSync(
      RECORDS,
      `${JSON.stringify({ v: 1, path: OTHER, issue: "app-1" })}\n` +
        `${JSON.stringify({ v: 1, path: OTHER, issue: "app-2" })}\n`,
    );
    offers("app-1", "P1, created 2026-11-01");
    appendFileSync(
      RECORDS,
      `${JSON.stringify({ v: 1, path: `${APP}.fix`, branch: "fix", issue: "app-1" })}\n` +
        `${JSON.stringify({ v: 1, path: `${APP}.gone`, branch: "gone", issue: "app-2", repo: APP })}\n`,
    );
    offers("app-3");
  },
);

posixOnly("issues refuses a handoff without a checkout path instead of offering its job", (ctx) => {
  const { OTHER, RECORDS, issue, fails } = issues(ctx);
  issue("app-1", 1, "2026-11-01T08:00:00Z");
  writeFileSync(RECORDS, '{"issue":"app-1"}\n');
  fails(`could not read ${RECORDS}`);
  writeFileSync(RECORDS, `${JSON.stringify({ issue: "app-1", path: "", repo: OTHER })}\n`);
  fails(`could not read ${RECORDS}`);
  writeFileSync(RECORDS, `${JSON.stringify({ issue: "app-1", path: "/gone\u0000bad", repo: OTHER })}\n`);
  fails(`could not read ${RECORDS}`);
});

posixOnly("the issues routine skips an issue a dispatch recorded its task on", (ctx) => {
  const { issue, offers } = issues(ctx);
  issue("app-1", 1, "2026-11-01T08:00:00Z", { metadata: { bercail_task: { v: 2, owner: null } } });
  issue("app-2", 2, "2026-11-01T08:00:00Z");
  offers("app-2");
});

posixOnly(
  "the issues routine does not offer an issue said Not now to for 7 days, then offers it again and names that card",
  (ctx) => {
    const { issue, card, answered, clock, offers } = issues(ctx);
    issue("app-1", 1, "2026-11-01T08:00:00Z");
    issue("app-2", 2, "2026-11-01T08:00:00Z");
    const token = card("app-1");
    answered(token, "Not now", "2026-11-24T10:00:00.000Z");
    clock(DAY + 36000 + 7 * 86400 - 1);
    offers("app-2");
    clock(DAY + 36000 + 7 * 86400);
    offers("app-1", `P1, created 2026-11-01; asked before as ${token}: Not now on 2026-11-24`);
  },
);

posixOnly("the issues routine never offers an issue said Skip this issue to", (ctx) => {
  const { issue, card, answered, clock, offers } = issues(ctx);
  issue("app-1", 1, "2026-11-01T08:00:00Z");
  issue("app-2", 2, "2026-11-01T08:00:00Z");
  answered(card("app-1"), "Skip this issue", "2026-11-24T10:00:00.000Z");
  clock(DAY + 400 * 86400);
  offers("app-2");
});

posixOnly(
  "the issues routine takes a Not now only from its own card: not another topic's, another repo's, or one still waiting",
  (ctx) => {
    const { OTHER, issue, card, answered, offers } = issues(ctx);
    issue("app-1", 1, "2026-11-01T08:00:00Z");
    issue("app-1", 1, "2026-11-01T08:00:00Z", undefined, OTHER);
    answered(card("app-1", "routine:other"), "Not now", "2026-11-24T10:00:00.000Z");
    answered(card("app-1", "routine:issues", OTHER), "Not now", "2026-11-24T10:00:00.000Z");
    card("app-1");
    offers("app-1", "P1, created 2026-11-01");
  },
);

posixOnly(
  "the issues routine keeps an issue said Start to its pick while no desk or record has it, and names a card withdrawn",
  (ctx) => {
    const { issue, card, answered, withdrawn, ledger, offers } = issues(ctx);
    issue("app-1", 1, "2026-11-01T08:00:00Z");
    const start = card("app-1");
    answered(start, "Start", "2026-11-24T09:00:00.000Z");
    offers("app-1", `P1, created 2026-11-01; asked before as ${start}: Start on 2026-11-24`);
    ledger(".requests = []");
    const gone = card("app-1");
    withdrawn(gone, "2026-11-24T09:30:00.000Z");
    offers("app-1", `P1, created 2026-11-01; asked before as ${gone}: withdrawn on 2026-11-24`);
  },
);

posixOnly(
  "the issues routine offers its issue however many desks work and heavy jobs wait, and nothing under 4 GiB of free memory",
  (ctx) => {
    const { env, APP, OTHER, issue, desk, offers, memory, loaded } = issues(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    desk("t1", OTHER, "working");
    desk("t2", APP, "working");
    desk("t3", env.HOME!, "working");
    const slots = join(env.XDG_STATE_HOME!, "bercail/test-slots");
    mkdirSync(slots, { recursive: true });
    writeFileSync(join(slots, `wait.000000000001.${process.pid}`), "tests/run.sh, waiting\n");
    offers("app-1");
    rmSync(join(APP, ".beads/fake/argv"));
    memory(3145728);
    loaded("0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB");
    if (existsSync(join(APP, ".beads/fake/argv"))) {
      throw new Error(`it read the source under load: ${readFileSync(join(APP, ".beads/fake/argv"), "utf8")}`);
    }
  },
);

posixOnly("only the desk created by a Start card holds the routine's desk slot", (ctx) => {
  const { APP, issue, desk, offers, card, answered, loaded } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  issue("app-2", 2, "2026-11-02T08:00:00Z", { status: "in_progress" });
  issue("app-3", 2, "2026-11-03T08:00:00Z", { status: "in_progress" });
  // app-3's desk was started by hand: no card of the routine's says Start.
  desk("t3", APP, "idle", "app-3");
  offers("app-1");
  const token = card("app-2");
  desk("t2", APP, "done", "app-2");
  answered(token, "Start", "2026-11-24T09:00:00.000Z");
  offers("app-1"); // The manual desk predates the answer; Start has not dispatched it.
  const file = join(APP, ".beads/fake/issues.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.find((row: { id: string }) => row.id === "app-2").metadata = {
    bercail_task: { creation: { id: token, result: { desk: "t2" } } },
  };
  writeFileSync(file, `${JSON.stringify(rows)}\n`);
  loaded("desk t2 on app-2, which it offered, is still open");
});

posixOnly("the issues routine offers nothing while the repo's review queue is over its review budget", (ctx) => {
  const { env, APP, RECORDS, issue, desk, offers, loaded } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  issue("app-9", 2, "2026-10-01T08:00:00Z", { status: "in_progress" });
  mkdirSync(join(APP, ".bercail"), { recursive: true });
  writeFileSync(join(APP, ".bercail/policy.toml"), "review_budget = 6\n");
  execFileSync("git", ["-C", APP, "add", ".bercail/policy.toml"], { env });
  execFileSync("git", ["-C", APP, "commit", "-qm", "policy"], { env });
  // app-9's desk is done, with 6 lines staged for the person's review.
  execFileSync("git", ["-C", APP, "worktree", "add", "-q", "-b", "export", `${APP}.export`], { env });
  writeFileSync(join(`${APP}.export`, "export.txt"), "1\n2\n3\n4\n5\n6\n");
  execFileSync("git", ["-C", `${APP}.export`, "add", "export.txt"], { env });
  writeFileSync(
    RECORDS,
    `${JSON.stringify({ v: 1, path: `${APP}.export`, branch: "export", issue: "app-9", desk: "t9" })}\n`,
  );
  desk("t9", `${APP}.export`, "done", "app-9");
  offers("app-1");
  writeFileSync(join(`${APP}.export`, "export.txt"), "1\n2\n3\n4\n5\n6\n7\n");
  execFileSync("git", ["-C", `${APP}.export`, "add", "export.txt"], { env });
  loaded(`7 lines wait on review in ${APP}, over its budget of 6`);
});

posixOnly(
  "the issues routine fails, and is never under load, when hc does not list the desks, even with status 75",
  (ctx) => {
    const { HC_DATA, issue, fails } = issues(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    writeFileSync(join(HC_DATA, "status"), "75\n");
    fails("hc did not list the desks");
  },
);

posixOnly(
  "the issues routine fails when bd does not list the issues, even with status 75, or lists something else",
  (ctx) => {
    const { APP, issue, fails } = issues(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    writeFileSync(join(APP, ".beads/fake/status"), "75\n");
    fails(`bd could not list the ready issues of ${APP} (bd ready --json -l routine, status 75)`);
    rmSync(join(APP, ".beads/fake/status"));
    for (const body of ["", "null", '{"id": "app-1"}', "[1]", "not json"]) {
      writeFileSync(join(APP, ".beads/fake/ready.json"), `${body}\n`);
      try {
        fails(`bd listed the ready issues of ${APP} as something other than a JSON array of issues`);
      } catch (error) {
        throw new Error(`for: ${body}`, { cause: error });
      }
    }
  },
);

posixOnly("the issues routine fails when the question ledger cannot be read", (ctx) => {
  const { STATE, issue, fails } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  writeFileSync(join(STATE, "questions.json"), "not a ledger\n");
  fails("the question ledger could not be read (bercail shep questions --json --all)");
});

posixOnly("the issues routine fails on a FIFO question ledger without waiting for a writer", (ctx) => {
  const { STATE, issue, stub, fails } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  // Bound the query and the real question CLI it starts, so a blocked read ends and leaves no child.
  stub("node", `exec timeout --kill-after=1 8 '${process.execPath.replaceAll("'", "'\\''")}' "$@"`);
  execFileSync("mkfifo", [join(STATE, "questions.json")]);
  fails("the question ledger could not be read (bercail shep questions --json --all)");
});

posixOnly("issues does not offer a skipped job when only a backup of its ledger remains", (ctx) => {
  const { STATE, issue, answered, card, fails } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  answered(card("app-1"), "Skip this issue", "2026-11-24T10:00:00Z");
  renameSync(join(STATE, "questions.json"), join(STATE, "questions.json.3"));
  fails("the question ledger could not be read (bercail shep questions --json --all)");
});

posixOnly("issues refuses an empty snapshot if the ledger disappeared before the CLI opened it", (ctx) => {
  const { STATE, issue, answered, card, stub, fails } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  answered(card("app-1"), "Skip this issue", "2026-11-24T10:00:00Z");
  stub(
    "node",
    `case "$1" in */question-cli.ts)
       file="$BERCAIL_SHEP_STATE/questions.json"
       mv "$file" "$file.1" || exit 1 ;;
     esac
     exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`,
  );
  fails("the question ledger could not be read (bercail shep questions --json --all)");
  expect(existsSync(join(STATE, "questions.json"))).toBe(false);
});

posixOnly("issues refuses an unreadable Start result rather than treating the desk as manual", (ctx) => {
  const { APP, issue, answered, card, desk, fails } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  issue("app-2", 2, "2026-11-01T08:00:00Z", {
    metadata: { bercail_task: { creation: { id: "Q1@1", result: { desk: 42 } } } },
  });
  answered(card("app-2"), "Start", "2026-11-24T10:00:00Z");
  desk("t2", APP, "idle", "app-2");
  fails("could not check which dispatch started t2 on app-2");
});

posixOnly("a trail Start checks its local record before the review queue and refuses a broken link", (ctx) => {
  const { env, dir, APP, stub, issue, card, answered, desk, offers, fails, loaded } = issues(ctx);
  stub(
    "entire",
    `case "$1 $2" in
  'trail show') echo '{"number":7,"id":"T7","url":"https://entire.com/et/lab/-/trails/7","repoIds":["app"],"changes":[]}' ;;
  'repo view') echo '{"repoId":"app"}' ;;
  *) exit 1 ;;
esac`,
  );
  env.ENTIRE_BIN = join(dir, "bin/entire");
  const token = card("trail:7");
  answered(token, "Start", "2026-11-24T10:00:00Z");
  desk("t7", APP, "idle", "trail:7");
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  offers("app-1"); // A manual desk has no creation record.
  const hash = createHash("sha256").update(APP).digest("hex").slice(0, 12);
  const jobs = join(env.XDG_STATE_HOME!, `bercail/jobs/app-${hash}`);
  const record = join(jobs, "record");
  mkdirSync(jobs, { recursive: true });
  symlinkSync("record", join(jobs, "7.json"));
  fails("could not check which dispatch started t7 on trail:7");
  writeFileSync(record, "null\n");
  fails("could not check which dispatch started t7 on trail:7");
  execFileSync("git", ["-C", APP, "remote", "add", "origin", "entire://host/et/lab/app"], { env });
  // Without a matching token the queue runs, and the stand-in refuses trail list.
  writeFileSync(record, "{}\n");
  fails(`the review queue of ${APP} could not be read (bercail shep queue --repo ${APP} --json)`);
  writeFileSync(record, JSON.stringify({ creation: { id: token, result: { desk: "t7" } } }));
  loaded("desk t7 on trail:7, which it offered, is still open");
});

posixOnly("the issues routine fails when its repo is not a git checkout", (ctx) => {
  const { CONFIG, fails } = issues(ctx);
  config('[routine.issues]\nrun = "issues"\nevery = "4h"\nrepo = "~/Work/nowhere"\n');
  fails(`${home.dir}/Work/nowhere is not a git checkout; fix repo in [routine.issues] of ${CONFIG}`);
});

posixOnly("a source command runs in the repo with the label, and its issues are picked as bd's are", (ctx) => {
  const { APP, issue, desk, sourceCommand, offers } = issues(ctx);
  issue("app-2", 1, "2026-11-01T08:00:00Z");
  desk("t1", APP, "idle", "app-2");
  sourceCommand(
    String.raw`[[ $# == 2 && $2 == "a * b" ]] || exit 3
[[ $BERCAIL_SELF -ef $BERCAIL_ROOT/bin/bercail ]] || exit 5
if read -r; then exit 4; fi
printf "%s in %s for %s of %s\n" "$1" "$PWD" "$BERCAIL_ROUTINE_LABEL" "$BERCAIL_ROUTINE_REPO" >"$HOME/argv"
cat "$HOME/issues.jsonl" >/dev/stdout`,
    "a * b",
  );
  writeFileSync(
    join(home.dir, "issues.jsonl"),
    `{"id":"app-1","title":"Issue app-1","priority":2,"url":"https://example.test/1","created":"2026-11-01T08:00:00Z"}
{"id":"app-2","title":"Issue app-2","priority":1,"url":null,"created":"2026-11-01T08:00:00Z"}
{"id":"trail:7","title":"Issue trail:7","priority":null,"created":null}
`,
  );
  offers("app-1", "P2, created 2026-11-01, https://example.test/1");
  expect(strip(readFileSync(join(home.dir, "argv"), "utf8"))).toBe(`--ready in ${APP} for routine of ${APP}`);
  expect(existsSync(join(APP, ".beads/fake/argv")), "it asked bd too").toBe(false);
  desk("t2", APP, "idle", "app-1");
  offers("trail:7", "");
});

posixOnly("an equivalent priority spelling does not resend a previous issues offer", (ctx) => {
  const { sourceCommand, routine, mergedRun } = issues(ctx);
  sourceCommand('cat "$HOME/ready"');
  const ready = join(home.dir, "ready");
  writeFileSync(ready, '{"id":"app-1","title":"One","priority":2}\n');
  routine();
  writeFileSync(ready, '{"id":"app-1","title":"One","priority":2e0}\n');
  const { status, output } = mergedRun("--dry-run");
  expect(status, output).toBe(0);
  expect(output).toMatch(/skipped \(quiet\).*same     issue:app-1/s);
});

posixOnly("issues compares priorities before rounding them to the same number", (ctx) => {
  const { sourceCommand, offers } = issues(ctx);
  sourceCommand('cat "$HOME/ready"');
  writeFileSync(
    join(home.dir, "ready"),
    `{"id":"app-1","title":"One","priority":9007199254740993}
{"id":"app-2","title":"Issue app-2","priority":9007199254740992}
`,
  );
  offers("app-2", "P9007199254740992");
});

posixOnly("issues breaks ties between missing and overflowing priorities by ID", (ctx) => {
  const { sourceCommand, offers } = issues(ctx);
  sourceCommand('cat "$HOME/ready"');
  writeFileSync(
    join(home.dir, "ready"),
    `{"id":"app-1","title":"Issue app-1"}
{"id":"app-2","title":"Two","priority":1e309}
`,
  );
  offers("app-1", "");
});

posixOnly("a source command that fails, even with status 75, fails the routine and is never load", (ctx) => {
  const { sourceCommand, fails } = issues(ctx);
  sourceCommand(`echo '{"id": "app-1", "title": "Issue app-1"}'; echo "no token" >&2; exit 75`);
  const stderr = fails(`the source command ${home.dir}/bin/issues failed (status 75)`);
  expect(stderr.split("\n")[0]).toBe("no token");
});

posixOnly(
  "a source command's line that is not an issue fails the routine: no object, id, title, or a field of another kind",
  (ctx) => {
    const { sourceCommand, fails } = issues(ctx);
    sourceCommand('cat "$HOME/issues.jsonl"');
    const object = "line 2 is not a JSON object";
    const id = "line 2 has no id that is a beads id or trail:N";
    for (const [line, why] of [
      ["[]", object],
      ["not json", object],
      [String.raw`{"id":"bad","title":"Bad","extension":"\ud800"}`, object],
      ['{"title": "No id"}', id],
      ['{"id": "-rf", "title": "A flag"}', id],
      ['{"id": "a b", "title": "A space"}', id],
      ['{"id": "app-2"}', "line 2 has no title"],
      ['{"id": "app-2", "title": "T", "priority": "1"}', "line 2: priority must be a number"],
      ['{"id": "app-2", "title": "T", "url": 3}', "line 2: url must be a string"],
      ['{"id": "app-2", "title": "T", "created": "yesterday"}', "line 2: created must be an RFC 3339 time"],
    ]) {
      writeFileSync(join(home.dir, "issues.jsonl"), `{"id": "app-1", "title": "Issue app-1"}\n${line}\n`);
      try {
        fails(`the command source printed bad output: ${why}`);
      } catch (error) {
        throw new Error(`for: ${line}`, { cause: error });
      }
    }
  },
);

posixOnly(
  "a run under load is skipped (load): its slot is met, the earlier offer's hash is kept, and no event is sent",
  (ctx) => {
    const { issue, routine, memory, clock, stateFile, lastRun, events } = issues(ctx);
    const start = DAY + 36000;
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    expect(routine()).toMatch(/^issues: emitted, 1 found \(1 new, 0 changed\); run /);
    const { sent, next_due } = json(stateFile);
    expect(sent).toHaveProperty("issue:app-1");
    expect(next_due).toBe(start + 4 * 3600);
    memory(3145728);
    clock(start + 4 * 3600);
    const detail = "0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB";
    const out = routine();
    expect(out.startsWith(`issues: skipped (load): ${detail}; run `), out).toBe(true);
    expect(lastRun()).toBe(
      JSON.stringify({ outcome: "skipped", reason: "load", detail, counts: null, event: null, error: null }),
    );
    const after = json(stateFile);
    expect(after).toMatchObject({ next_due: start + 8 * 3600, failures: 0, paused: false });
    expect(after.sent).toStrictEqual(sent);
    expect(events()).toHaveLength(1);
  },
);

posixOnly("a dry run under load says skipped (load) and writes nothing", (ctx) => {
  const { issue, routine, memory, stateFile, runsFile, events } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  routine();
  memory(3145728);
  const before = [readFileSync(stateFile), readFileSync(runsFile)];
  expect(routine("--dry-run")).toBe(
    "issues: skipped (load): 0 new desks: memory 3.0 GiB free of 32.0 GiB, under 4.0 GiB; dry run, nothing written",
  );
  expect([readFileSync(stateFile), readFileSync(runsFile)]).toEqual(before);
  expect(events()).toHaveLength(1);
});

posixOnly("a dry run prints the issue it would offer, for Shep's recheck before a dispatch", (ctx) => {
  const { APP, issue, routine, stateFile, events } = issues(ctx);
  issue("app-1", 2, "2026-11-01T08:00:00Z");
  expect(routine("--dry-run")).toBe(`issues: emitted, 1 found (1 new, 0 changed); dry run, nothing written
  new      issue:app-1  app-1: Issue app-1
           P2, created 2026-11-01 (${APP}, app-1)`);
  expect(existsSync(stateFile)).toBe(false);
  expect(events()).toHaveLength(0);
  routine();
  const out = routine("--dry-run");
  expect(out).toContain("skipped (quiet), 1 found");
  expect(out).toContain("same     issue:app-1");
});

posixOnly("a run whose source command ends with status 75 failed: it is not skipped (load)", (ctx) => {
  const { sourceCommand, mergedRun, stateFile, lastRun } = issues(ctx);
  sourceCommand("exit 75");
  const { status, output } = mergedRun();
  expect(status, output).toBe(1);
  expect(lastRun()).toBe(
    JSON.stringify({
      outcome: "failed",
      reason: null,
      counts: null,
      event: null,
      error: `exit 1: error: the source command ${home.dir}/bin/issues failed (status 75)`,
    }),
  );
  expect(json(stateFile).failures).toBe(1);
});

posixOnly(
  "an issue said Not now to is sent again once its 7 days are over, though no run between dropped its hash",
  (ctx) => {
    const { issue, routine, card, answered, clock, stateFile, events } = issues(ctx);
    issue("app-1", 2, "2026-11-01T08:00:00Z");
    routine();
    answered(card("app-1"), "Not now", "2026-11-24T10:00:00.000Z");
    expect(json(stateFile).sent).toHaveProperty("issue:app-1");
    clock(DAY + 36000 + 7 * 86400);
    expect(routine()).toMatch(/^issues: emitted, 1 found \(0 new, 1 changed\); run /);
    expect(events()).toHaveLength(2);
  },
);
