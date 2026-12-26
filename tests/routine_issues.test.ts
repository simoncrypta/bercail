// The issues routine (src/routineIssues.ts): which ready issue it offers, from
// a stand-in bd and hc, and the fixed clock; real git. Each test has its own HOME.
// The first nine cases of tests/routine_issues.bats; the rest stay there.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
  writeFileSync(env.FREE_KIB, "4194304\n");
  // date +%s: 2026-11-24 10:00 UTC, the fixed clock the Bats setup used.
  stub("date", `[ "$1" = "+%s" ] && echo ${DAY + 36000} || exec /usr/bin/date "$@"`);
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
  // issue ID PRIORITY CREATED [FIELDS-JSON]: an open issue of app, labelled
  // routine, as bd ready --json --brief prints one. FIELDS replaces or adds fields.
  function issue(id: string, priority: number, created: string, fields?: object) {
    const file = join(APP, ".beads/fake/issues.json");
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

  return { env, APP, OTHER, RECORDS, CONFIG, issue, desk, merged, offers, fails };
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
