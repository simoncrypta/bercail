// The deps routine (src/routineDeps.ts): the deps tracker's open GitHub issues
// as findings, from stand-ins for gh, bd and hc, and a bercail checkout Shep
// knows. Each test has its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, writeJson } from "./shell.ts";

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
  env.BEADS = join(dir, "beads.json");
  // No desks: Shep's repos come from its extras file alone.
  stub("hc", `echo '{"terminals": []}'`);
  // gh logs each call, and prints $GH_ISSUES for issue list; $GH_FAIL fails it.
  stub(
    "gh",
    `printf '%s\\n' "$*" >>"$GH_LOG"
[ -z "$GH_FAIL" ] && [ "$1 $2" = 'issue list' ] || exit 1
cat "$GH_ISSUES"`,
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
  beads();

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
      .map((line): { key: string; title: string; detail: string; issue?: string } => JSON.parse(line));
  }
  const bdError = `error: bd did not list the issues in ${checkout}`;
  function fails(message: string, flags: NodeJS.ProcessEnv = {}) {
    const { status, output } = run(["node", ...argv], { cwd, env: { ...queryEnv, ...flags } });
    expect(status, output).toBe(1);
    if (message === bdError) expect(output.replace(/\n+$/, "")).toBe(message);
    else expect(output.startsWith(message), output).toBe(true);
  }
  return { env, issues, beads, calls, inbox, repo, repos, fork, other, checkout, query, fails, bdError };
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
  const [first] = calls();
  expect(first).toMatch(/^issue list /);
  for (const want of ["--repo simoncrypta/bercail", "--label deps", "--state open"])
    expect(` ${first} `).toContain(` ${want} `);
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
  fails(ghError, { GH_FAIL: "1" });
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
    const { env, issues, inbox, calls } = deps(ctx);
    function run(message: string, fail = false) {
      const { status, stdout, stderr } = spawnSync(join(ROOT, "bin/bercail"), ["routine", "run", "deps"], {
        cwd: ROOT,
        env: fail ? { ...env, GH_FAIL: "1" } : env,
        encoding: "utf8",
      });
      expect(status, stderr).toBe(fail ? 1 : 0);
      expect(stdout).toContain(message);
    }
    issues(tuicr);
    run("emitted, 1 found (1 new, 0 changed)");
    run("failed: exit 1: error: gh did not list", true);
    run("skipped (quiet), 1 found, nothing new or changed");
    issues(issue(71, "deps:tuicr", "deps: tuicr 0.31.0"));
    run("emitted, 1 found (0 new, 1 changed)");
    const events = readdirSync(inbox, { recursive: true, withFileTypes: true });
    expect(events.filter(({ name }) => /^routine_deps_.*\.json$/.test(name))).toHaveLength(2);
    for (const call of calls()) expect(call).toMatch(/^issue list /);
  },
);
