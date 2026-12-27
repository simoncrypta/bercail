// The deps routine (src/routineDeps.ts): the deps tracker's open GitHub issues
// and nightly CI, from stand-ins for gh, bd and hc, and a bercail checkout Shep
// knows. Each test has its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, json, writeJson } from "./shell.ts";

const url = (number: number) => `https://github.com/simoncrypta/bercail/issues/${number}`;
// The open deps issues gh lists.
const issue = (number: number, label: string, title: string) => ({
  number,
  title,
  url: url(number),
  labels: [{ name: "deps" }, { name: label }],
});
const tuicr = issue(71, "deps:tuicr", "deps: tuicr 0.30.0");
const ghError = "error: gh did not list the open deps issues of simoncrypta/bercail";

const listIssues =
  "issue list --repo simoncrypta/bercail --label deps --state open --limit 500 --json number,title,labels,url";
const listRuns =
  "run list --repo simoncrypta/bercail --workflow ci.yml --branch master --event schedule --limit 7 --json databaseId,attempt,status,conclusion,createdAt,headSha,url";
const nightly = (databaseId: number, conclusion: string, createdAt = "2026-12-27T13:00:00Z") => ({
  databaseId,
  attempt: 1,
  conclusion,
  createdAt,
  status: conclusion ? "completed" : "in_progress",
  headSha: "abcd".repeat(10),
  url: `https://github.com/simoncrypta/bercail/actions/runs/${databaseId}`,
});
const red = nightly(51, "failure", "2026-12-26T15:00:00Z");
const failedJobs = [
  { name: "test (3/4)", conclusion: "timed_out" },
  { name: "Windows", conclusion: "success" },
  { name: "check", conclusion: "failure" },
];

function deps(ctx: TestContext) {
  const { dir, env, need, needNode, stub, run } = isolate();
  const cwd = home.dir;
  need(ctx, "git", "jq", "flock");
  needNode();
  delete env.GH_FAIL;
  delete env.STUB_BD_FAIL;
  env.HOME = cwd;
  env.XDG_CONFIG_HOME = join(cwd, ".config");
  env.XDG_STATE_HOME = join(cwd, ".local/state");
  env.XDG_DATA_HOME = join(cwd, ".local/share");
  env.XDG_CACHE_HOME = join(cwd, ".cache");
  config('[routine.deps]\nrun = "deps"\nat = "08:00"\n');
  const shep = join(env.XDG_STATE_HOME, "bercail/shep");
  const inbox = join(shep, "inbox");
  mkdirSync(inbox, { recursive: true });
  env.HC_BIN = join(dir, "bin/hc");
  env.GH_ISSUES = join(dir, "gh.json");
  env.GH_LOG = join(dir, "gh.argv");
  env.GH_RUNS = join(dir, "runs.json");
  env.GH_VIEW = join(dir, "view.json");
  stub("date", `[ "$1" = "+%s" ] && echo ${Date.parse("2026-12-27T16:00:00Z") / 1000} || exit 1`);
  env.BEADS = join(dir, "beads.json");
  // No desks: Shep's repos come from its extras file alone.
  stub("hc", `echo '{"terminals": []}'`);
  // A command named by GH_FAIL exits nonzero even with a valid answer.
  stub(
    "gh",
    `printf '%s\\n' "$*" >>"$GH_LOG"
case "$1 $2" in
  'issue list') cat "$GH_ISSUES" ;;
  'run list') cat "$GH_RUNS" ;;
  'run view') cat "$GH_VIEW" ;;
  *) exit 1 ;;
esac
[ "$GH_FAIL" != "$1 $2" ]`,
  );
  // bd list prints $BEADS from the checkout it runs in; $STUB_BD_FAIL fails it.
  stub(
    "bd",
    `[ -z "$STUB_BD_FAIL" ] && [ "$1" = list ] && [ -d .beads ] || exit 1
cat "$BEADS"`,
  );
  const calls = () => readFileSync(env.GH_LOG!, "utf8").replace(/\n$/, "").split("\n");
  const issues = (...rows: unknown[]) => writeJson(env.GH_ISSUES!, rows);
  const beads = (...rows: unknown[]) => writeJson(env.BEADS!, rows);
  const runs = (...rows: unknown[]) => writeJson(env.GH_RUNS!, rows);
  const jobs = (...rows: unknown[]) => writeJson(env.GH_VIEW!, { conclusion: "failure", jobs: rows });
  issues();
  beads();
  runs(nightly(52, "success"));
  jobs(...failedJobs);

  // The checkouts Shep knows: a fork and one on another host listed first, then bercail.
  function repo(name: string, origin: string) {
    const path = join(cwd, "Work", name);
    execFileSync(
      "bash",
      [
        "-ec",
        `BATS_TEST_DIRNAME="$ROOT/tests"
source "$ROOT/tests/test_helper.bash"
git_init "$1"
git -C "$1" remote add origin "$2"`,
        "bash",
        path,
        origin,
      ],
      { cwd, env },
    );
    return realpathSync(path);
  }
  const repos = (...paths: string[]) => writeFileSync(join(shep, "repos"), `${paths.join("\n")}\n`);
  const fork = repo("afork", "git@github.com:someone/bercail.git");
  const other = repo("another", "https://notgithub.com/simoncrypta/bercail.git");
  const checkout = repo("bercail", "https://github.com/simoncrypta/bercail.git");
  for (const path of [fork, checkout]) mkdirSync(join(path, ".beads"));
  repos(fork, other, checkout);

  // What the query prints, run as the runner runs it: from HOME, nothing on stdin.
  const argv = [join(ROOT, "src/main.ts"), "routine", "query", "deps", "deps"];
  const queryEnv = { ...env, BERCAIL_ROOT: ROOT };
  function query() {
    const { status, stdout, stderr } = spawnSync("node", argv, { cwd, env: queryEnv, encoding: "utf8" });
    expect(status, stderr).toBe(0);
    return stdout
      .trimEnd()
      .split("\n")
      .filter(Boolean)
      .map((line): { key: string; title: string; detail: string; issue?: string } => JSON.parse(line));
  }
  const bdError = `error: bd did not list the issues in ${checkout}`;
  function fails(message: string, flags: NodeJS.ProcessEnv = {}) {
    const { status, output } = run(["node", ...argv], { cwd, env: { ...queryEnv, ...flags } });
    expect(status, output).toBe(1);
    if (message === bdError) expect(output.replace(/\n+$/, "")).toBe(message);
    else expect(output.startsWith(message), output).toBe(true);
  }
  function runDeps(message: string, fail = "") {
    const { status, stdout, stderr } = spawnSync(join(ROOT, "bin/bercail"), ["routine", "run", "deps"], {
      cwd: ROOT,
      env: { ...env, GH_FAIL: fail },
      encoding: "utf8",
    });
    expect(status, stderr).toBe(fail ? 1 : 0);
    expect(stdout).toContain(message);
  }
  const state = join(env.XDG_STATE_HOME, "bercail/routines/deps");
  return {
    issues,
    beads,
    calls,
    inbox,
    repo,
    repos,
    fork,
    other,
    checkout,
    query,
    fails,
    bdError,
    runs,
    jobs,
    runDeps,
    state,
  };
}

posixOnly("the deps routine finds each open deps issue, with its URL, version and bercail checkout", (ctx) => {
  const { issues, query, checkout, calls } = deps(ctx);
  const sha = "0123456789abcdef0123456789abcdef01234567";
  issues(
    tuicr,
    issue(73, "deps:tracker", "deps: tracker failing"),
    issue(74, "deps:pi-skills", `vendor: pi-skills ${sha}`),
  );
  const findings = query();
  expect(findings.map((f) => f.key).sort()).toEqual(["deps:pi-skills", "deps:tracker", "deps:tuicr"]);
  expect(JSON.stringify(findings.find((f) => f.key === "deps:tuicr"))).toBe(
    JSON.stringify({
      key: "deps:tuicr",
      title: "deps: tuicr 0.30.0",
      detail: `${url(71)}; version 0.30.0; no beads issue links it`,
      repo: checkout,
    }),
  );
  expect(findings.find((f) => f.key === "deps:pi-skills")?.detail).toBe(
    `${url(74)}; version ${sha}; no beads issue links it`,
  );
  expect(findings.find((f) => f.key === "deps:tracker")?.detail).toBe(`${url(73)}; no beads issue links it`);
  expect(calls().sort()).toEqual([listIssues, listRuns]);
});

posixOnly("the deps routine names the beads issues that link a deps issue, an open one first", (ctx) => {
  const { issues, beads, query } = deps(ctx);
  issues(
    tuicr,
    issue(72, "deps:wrangler", "deps: wrangler 4.167.0"),
    issue(73, "deps:worktrunk", "deps: worktrunk 0.83.0"),
    issue(74, "deps:herdr-app", "deps: herdr-app 0.1.17"),
  );
  beads(
    { id: "b-1", title: "Bring tuicr up", status: "closed", description: url(71) },
    { id: "b-2", title: `tuicr ${url(71)}`, status: "in_progress" },
    { id: "b-3", title: "wrangler 4.167.0 and #72", status: "open", description: url(720) },
    { id: "b-4", title: "Take wrangler", status: "closed", external_ref: "gh-720" },
    { id: "b-5", title: "Take worktrunk", status: "closed", external_ref: "gh-73" },
    { id: "b-6", title: "Take herdr", status: "open", external_ref: url(74) },
  );
  const findings = query();
  const links = (key: string) => findings.filter((f) => f.key === key).map((f) => [f.issue ?? null, f.detail]);
  expect(links("deps:tuicr")).toEqual([["b-2", `${url(71)}; version 0.30.0; linked by b-2 (open), b-1 (closed)`]]);
  expect(links("deps:wrangler")).toEqual([[null, `${url(72)}; version 4.167.0; no beads issue links it`]]);
  expect(
    findings
      .filter((f) => ["deps:worktrunk", "deps:herdr-app"].includes(f.key))
      .map((f) => f.issue ?? "")
      .sort(),
  ).toEqual(["b-5", "b-6"]);
});

posixOnly("the deps routine keeps the newest issue of a label that several issues have", (ctx) => {
  const { issues, query } = deps(ctx);
  issues(issue(60, "deps:tuicr", "deps: tuicr 0.29.0"), tuicr, issue(65, "deps:tuicr", "deps: tuicr 0.29.1"));
  expect(query().map((f) => f.title)).toEqual(["deps: tuicr 0.30.0"]);
});

posixOnly("the deps routine fails without a bercail checkout, or when gh or bd fails", (ctx) => {
  const { issues, fails, bdError, checkout, repos, fork, other, repo } = deps(ctx);
  issues(tuicr);
  fails(bdError, { STUB_BD_FAIL: "1" });
  fails(ghError, { GH_FAIL: "issue list" });
  rmdirSync(join(checkout, ".beads"));
  fails(`error: ${checkout} has no beads`);
  repos(fork, other);
  fails("error: no bercail checkout among Shep's repos");
  const second = repo("bercail-2", "git@github.com:simoncrypta/bercail.git");
  repos(checkout, second);
  fails(`error: Shep knows 2 bercail checkouts (${checkout} ${second});`);
});

posixOnly("the deps routine fails when gh or bd lists a row in a shape it does not know", (ctx) => {
  const { issues, beads, fails, bdError } = deps(ctx);
  issues({ number: 71, title: "deps: tuicr 0.30.0", url: url(71) });
  fails(ghError);
  issues(tuicr);
  for (const row of [{ title: url(71), status: "open" }, null]) {
    beads(row);
    fails(bdError);
  }
});

posixOnly(
  "a deps run sends a deps issue once, again when its version moves on, and nothing after a failed run",
  (ctx) => {
    const { issues, inbox, calls, runDeps: run } = deps(ctx);
    issues(tuicr);
    run("emitted, 1 found (1 new, 0 changed)");
    run("failed: exit 1: error: gh did not list", "issue list");
    run("skipped (quiet), 1 found, nothing new or changed");
    issues(issue(71, "deps:tuicr", "deps: tuicr 0.31.0"));
    run("emitted, 1 found (0 new, 1 changed)");
    const events = readdirSync(inbox, { recursive: true, withFileTypes: true });
    expect(events.filter(({ name }) => /^routine_deps_.*\.json$/.test(name))).toHaveLength(2);
    for (const call of calls()) expect([listIssues, listRuns]).toContain(call);
  },
);

posixOnly("a failed nightly reaches Shep once per run until a later success clears it", (ctx) => {
  const { runs, jobs, runDeps, state, inbox, checkout, calls } = deps(ctx);
  runs(red, nightly(50, "failure"));
  runDeps("emitted, 1 found (1 new, 0 changed)");
  expect(calls()).toContain("run view 51 --attempt 1 --repo simoncrypta/bercail --json conclusion,jobs");
  const [file] = readdirSync(inbox);
  const event = json(join(inbox, file));
  expect(event).toMatchObject({ routine: "deps", sink: "shep", outcome: "emitted" });
  expect(json(join(state, "outputs", `${event.run}.jsonl`))).toMatchObject({
    key: "ci:nightly:51",
    title: "Nightly CI failed on master",
    detail: `${red.url}; commit ${red.headSha}; failed jobs: check, test (3/4)`,
    repo: checkout,
    status: "new",
  });
  runDeps("failed: exit 1: error: gh did not list", "run list");
  jobs(...failedJobs.toReversed());
  runDeps("skipped (quiet), 1 found, nothing new or changed");
  expect(readdirSync(inbox)).toEqual([file]);
  runs(nightly(52, "failure"), red);
  runDeps("emitted, 1 found (1 new, 0 changed)");
  runs(nightly(53, "success"), nightly(52, "failure"), red);
  runDeps("skipped (quiet), 0 found");
  expect(json(join(state, "state.json")).sent).toEqual({});
  expect(readdirSync(inbox)).toHaveLength(2);
});

posixOnly("retrying a failed nightly does not announce the previous night or the retry as new", (ctx) => {
  const { runs, runDeps, state, calls } = deps(ctx);
  const newer = nightly(52, "failure");
  runs(red);
  runDeps("emitted, 1 found (1 new, 0 changed)");
  runs(newer, red);
  runDeps("emitted, 1 found (1 new, 0 changed)");
  runs({ ...nightly(52, ""), attempt: 2 }, red);
  runDeps("emitted, 2 found (1 new, 0 changed)");
  expect(Object.keys(json(join(state, "state.json")).sent).sort()).toEqual(["ci:nightly:52", "ci:nightly:status"]);
  expect(calls().at(-1)).toContain("run view 52 --attempt 1 ");
  runs({ ...nightly(52, "cancelled"), attempt: 2 }, red);
  runDeps("emitted, 2 found (0 new, 1 changed)");
  runs({ ...newer, attempt: 3 }, red);
  runDeps("skipped (quiet), 1 found");
  runs(nightly(53, "success"), newer, red);
  runDeps("skipped (quiet), 0 found");
});

posixOnly("a pending or cancelled nightly has its own finding without hiding an earlier failure", (ctx) => {
  const { runs, issues, query } = deps(ctx);
  issues(tuicr);
  runs(red);
  const failure = query().find((f) => f.key === "ci:nightly:51");
  expect(failure).toBeDefined();
  for (const conclusion of ["", "cancelled", "skipped"]) {
    const latest = nightly(53, conclusion);
    runs(latest, nightly(52, "cancelled"), red);
    const findings = query();
    expect(findings.map((f) => f.key).sort()).toEqual(["ci:nightly:51", "ci:nightly:status", "deps:tuicr"]);
    expect(findings).toContainEqual(failure);
    const status = findings.find((f) => f.key === "ci:nightly:status");
    expect(status?.title).toContain(conclusion || "pending");
    expect(status?.detail).toContain(latest.url);
  }
});

posixOnly("the last nightly going stale warns even on success and keeps a failure", (ctx) => {
  const { runs, query } = deps(ctx);
  runs(nightly(52, "success", "2026-12-26T04:00:00Z"));
  expect(query()).toEqual([]);
  const stale = "2026-12-26T03:59:59Z";
  runs(nightly(52, "success", stale));
  expect(query()).toEqual([
    expect.objectContaining({ key: "ci:nightly:status", title: expect.stringContaining("36 hours") }),
  ]);
  runs(nightly(51, "failure", stale));
  expect(
    query()
      .map((f) => f.key)
      .sort(),
  ).toEqual(["ci:nightly:51", "ci:nightly:status"]);
});

posixOnly("the deps query fails on missing or unreadable nightly runs or jobs", (ctx) => {
  const { runs, jobs, fails } = deps(ctx);
  runs();
  fails("error: no scheduled runs");
  runs({ ...red, createdAt: "bad" });
  fails("error: gh did not list the nightly");
  runs(red);
  fails("error: gh did not list the jobs", { GH_FAIL: "run view" });
  jobs({ conclusion: "failure" });
  fails("error: gh did not list the jobs");
});
