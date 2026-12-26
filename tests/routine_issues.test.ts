// The issues routine (src/routineIssues.ts): which ready issue it offers, from
// a stand-in bd and hc, and the fixed clock; real git. Each test has its own HOME.
// The first nineteen cases of tests/routine_issues.bats; the rest stay there.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate } from "./shell.ts";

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
  const queryEnv = { ...env, BERCAIL_ROOT: ROOT };
  function query() {
    const result = spawnSync("node", argv, { cwd, env: queryEnv, input: "", encoding: "utf8" });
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

  return {
    env,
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
