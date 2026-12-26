// The mistakes routine (src/routineMistakes.ts): which groups it finds from a
// stand-in mistakes ledger, run as bercail routine run runs it. Stand-ins for
// hc, bd and entire; real git and the real runner. Each test is its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, writeJson } from "./shell.ts";

const starts = (out: string, prefix: string) => expect(out.startsWith(prefix), out).toBe(true);

function mistakes(ctx: TestContext) {
  const { dir, env, need, needNode, stub, run } = isolate();
  const cwd = home.dir;
  need(ctx, "git", "jq", "flock", "sha256sum");
  needNode();
  env.HOME = cwd;
  env.XDG_CONFIG_HOME = join(cwd, ".config");
  env.XDG_STATE_HOME = join(cwd, ".local/state");
  env.XDG_DATA_HOME = join(cwd, ".local/share");
  env.XDG_CACHE_HOME = join(cwd, ".cache");
  env.HC_BIN = join(dir, "bin/hc");
  env.ENTIRE_DATA = join(dir, "entire");
  const state = join(env.XDG_STATE_HOME, "bercail/shep");
  const routineDir = join(env.XDG_STATE_HOME, "bercail/routines");
  const counts = join(routineDir, "mistakes/counts.json");
  for (const path of [join(state, "inbox"), env.ENTIRE_DATA]) mkdirSync(path, { recursive: true });
  config('[routine.mistakes]\nrun = "mistakes"\nat = "Mon 08:00"\n');
  stub("hc", `printf '%s\\n' '{"terminals":[]}'`);
  // bd lists every issue of the repo it runs in from .beads/fake/list.json; a
  // .beads/fake/list.hook runs first, and one that fails is bd's status.
  stub(
    "bd",
    `dir="$(git rev-parse --show-toplevel)/.beads/fake"
[ "$1" = list ] || exit 2
[ ! -f "$dir/list.hook" ] || bash "$dir/list.hook" || exit
cat "$dir/list.json"`,
  );
  // entire knows one repo, r-kvm, and the trails in $ENTIRE_DATA/<n>.json.
  const entire = () =>
    stub(
      "entire",
      `case "$1 $2" in
  "repo view") echo '{"id":"r-kvm"}' ;;
  "trail show") cat "$ENTIRE_DATA/$3.json" 2>/dev/null || exit 1 ;;
  *) exit 2 ;;
esac`,
    );
  entire();

  // app: a repo with beads, known to Shep. kvm: an Entire repo, with trails.
  const repo = (name: string) => {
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
    return realpathSync(path);
  };
  const app = repo("app"),
    kvm = repo("kvm");
  execFileSync("git", ["-C", kvm, "remote", "add", "origin", "entire://aws-us-east-2.entire.io/et/lab/kvm"], { env });
  mkdirSync(join(app, ".beads/fake"), { recursive: true });
  appendFileSync(join(app, ".git/info/exclude"), ".beads/\n");
  const listFile = join(app, ".beads/fake/list.json");
  writeJson(listFile, []);
  writeFileSync(join(state, "repos"), `${app}\n`);
  const groupsFile = join(state, "mistake-groups.json");
  const ledger = join(state, "mistakes.jsonl");

  // group ID: a group of the ledger, counted against a tool, with its one key k-ID.
  const group = (id: string) => {
    const data = existsSync(groupsFile) ? JSON.parse(readFileSync(groupsFile, "utf8")) : { groups: {}, keys: {} };
    data.groups[id] = { name: `Group ${id}`, against: "tool" };
    data.keys[`k-${id}`] = id;
    writeJson(groupsFile, data);
  };
  // seen ID AT [ISSUE] [REPO]: group ID's key happened at AT, naming ISSUE in REPO.
  const seen = (id: string, at: string, issue = "", repo = "") =>
    appendFileSync(
      ledger,
      `${JSON.stringify({
        at,
        key: `k-${id}`,
        what: `seen ${at}`,
        ...(repo ? { repo } : {}),
        ...(issue ? { issue } : {}),
      })}\n`,
    );
  // issue ID STATUS [LABEL] [CLOSED_AT]: an issue of app.
  const issue = (id: string, status: string, label = "", closed = "") => {
    const rows = JSON.parse(readFileSync(listFile, "utf8")).filter((row: { id: string }) => row.id !== id);
    rows.push({ id, title: `Issue ${id}`, status, labels: label ? [label] : [], closed_at: closed || null });
    writeJson(listFile, rows);
  };
  // trail N STATUS PHASE: a trail of kvm.
  const trail = (n: number, status: string, phase: string) =>
    writeJson(join(env.ENTIRE_DATA!, `${n}.json`), {
      number: n,
      title: `Trail ${n}`,
      status,
      phase,
      repoIds: ["r-kvm"],
    });
  const called = (...words: string[]) =>
    spawnSync(join(ROOT, "bin/bercail"), ["routine", ...words], { cwd: ROOT, env, encoding: "utf8" });
  const routine = (...words: string[]) => {
    const ran = called(...words);
    expect(ran.status, ran.stderr || ran.stdout).toBe(0);
    return ran.stdout;
  };
  // What the query prints, run as the runner runs it: from HOME, nothing on stdin.
  const queryArgs = ["node", join(ROOT, "src/main.ts"), "routine", "query", "mistakes", "mistakes"];
  const query = () =>
    spawnSync(queryArgs[0], queryArgs.slice(1), {
      cwd,
      env: { ...env, BERCAIL_ROOT: ROOT },
      input: "",
      encoding: "utf8",
    });
  const queryOk = () => {
    const ran = query();
    expect(ran.status, ran.stderr).toBe(0);
    return ran.stdout;
  };
  const queryRun = () => run(queryArgs, { cwd, env: { BERCAIL_ROOT: ROOT }, input: "" });
  return { routineDir, counts, app, kvm, stub, entire, group, seen, issue, trail, called, routine, queryOk, queryRun };
}

posixOnly(
  "the mistakes routine finds a group grown with no issue and one whose fix closed, not one unchanged or with an open issue",
  (ctx) => {
    const { routineDir, app, kvm, group, seen, issue, trail, routine, queryOk } = mistakes(ctx);
    // G1: twice, its entry's issue closed. G2: its fix closed, then seen again.
    // G3: its fix is open. G4: its entry names an open issue, without a repo.
    // G5: its entry names an open trail. G6: once. G7: its entry names a trail
    // without a repo, which may be open.
    for (const g of ["G1", "G2", "G3", "G4", "G5", "G6", "G7"]) group(g);
    issue("a-1", "closed");
    issue("a-2", "closed", "mistake:G2", "2026-11-10T12:00:00Z");
    issue("a-3", "open", "mistake:G3");
    issue("a-4", "open");
    trail(7, "open", "building");
    seen("G1", "2026-11-01T00:00:00Z", "a-1", app);
    seen("G1", "2026-11-02T00:00:00Z");
    seen("G2", "2026-11-01T00:00:00Z");
    seen("G2", "2026-11-02T00:00:00Z");
    seen("G2", "2026-11-12T00:00:00Z");
    seen("G3", "2026-11-01T00:00:00Z");
    seen("G3", "2026-11-02T00:00:00Z");
    seen("G4", "2026-11-01T00:00:00Z", "a-4");
    seen("G4", "2026-11-02T00:00:00Z");
    seen("G5", "2026-11-01T00:00:00Z", "trail:7", kvm);
    seen("G5", "2026-11-02T00:00:00Z");
    seen("G6", "2026-11-01T00:00:00Z");
    seen("G7", "2026-11-01T00:00:00Z", "trail:7");
    seen("G7", "2026-11-02T00:00:00Z");
    starts(routine("run", "mistakes"), "mistakes: emitted, 2 found (2 new, 0 changed); run ");
    const id = JSON.parse(readFileSync(join(routineDir, "mistakes/runs.jsonl"), "utf8").trim()).id;
    const rows = readFileSync(join(routineDir, `mistakes/outputs/${id}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const g2 = rows
      .filter((row: { key: string }) => row.key === "mistake:G2")
      .map((row: { repo: string; issue: string; detail: string }) => `${row.repo} ${row.issue} ${row.detail}`);
    expect(g2).toEqual([`${app} a-2 k-G2 3 times`]);
    const shown = routine("show", "mistakes", "--run", id);
    expect(shown).toContain(
      "new      mistake:G1  G1 Group G1 has happened 2 times, counts against a tool, and has no open issue",
    );
    expect(shown).toContain(
      "new      mistake:G2  G2 Group G2 has happened 3 times, counts against a tool: 1 time since its fix a-2 closed on 2026-11-10",
    );
    // Unchanged: nothing new, though G4's and G5's issues have closed since.
    issue("a-4", "closed");
    trail(7, "closed", "closed");
    starts(routine("run", "mistakes"), "mistakes: skipped (quiet), 0 found, nothing new or changed; run ");
    // G1 and G4 grow: both are found, G4 now that its issue is closed.
    seen("G1", "2026-11-20T00:00:00Z");
    seen("G4", "2026-11-20T00:00:00Z");
    const keys = queryOk()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).key as string)
      .sort((a, b) => a.localeCompare(b));
    expect(keys.join(" ")).toBe("mistake:G1 mistake:G4");
  },
);

posixOnly(
  "the mistakes routine finds a group again when the runner could not keep the run that found it, and a dry run keeps nothing",
  (ctx) => {
    const { counts, group, seen, routine, queryOk } = mistakes(ctx);
    group("G1");
    seen("G1", "2026-11-01T00:00:00Z");
    seen("G1", "2026-11-02T00:00:00Z");
    starts(
      routine("run", "mistakes", "--dry-run"),
      "mistakes: emitted, 1 found (1 new, 0 changed); dry run, nothing written",
    );
    expect(existsSync(counts), "a dry run writes no counts.json").toBe(false);
    starts(routine("run", "mistakes"), "mistakes: emitted, 1 found (1 new, 0 changed); run ");
    // G1 grows, and the query finds it under the same key, but the runner keeps
    // nothing of that run, as when its state write fails.
    seen("G1", "2026-11-03T00:00:00Z");
    expect(JSON.parse(queryOk()).key).toBe("mistake:G1");
    starts(routine("run", "mistakes"), "mistakes: emitted, 1 found (0 new, 1 changed); run ");
    starts(routine("run", "mistakes"), "mistakes: skipped (quiet), 0 found, nothing new or changed; run ");
  },
);

posixOnly(
  "the mistakes routine fails when bd or a trail lookup fails, so the next good run sends nothing again",
  (ctx) => {
    const { app, kvm, stub, entire, group, seen, trail, routine, called, queryRun } = mistakes(ctx);
    group("G1");
    seen("G1", "2026-11-01T00:00:00Z", "trail:7", kvm);
    seen("G1", "2026-11-02T00:00:00Z");
    trail(7, "closed", "closed");
    expect(routine("run", "mistakes")).toContain("emitted, 1 found (1 new, 0 changed)");
    seen("G1", "2026-11-03T00:00:00Z");
    writeFileSync(join(app, ".beads/fake/list.hook"), "exit 1\n");
    let failed = called("run", "mistakes");
    expect(failed.status).not.toBe(0);
    expect(failed.stdout).toContain(`failed: exit 1: error: bd could not list the issues of ${app} (status 1)`);
    rmSync(join(app, ".beads/fake/list.hook"));
    // An issue with no id is no answer: its label could not hold G1 back.
    writeFileSync(join(app, ".beads/fake/list.json"), "[{}]");
    let ran = queryRun();
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain(`error: bd listed the issues of ${app} as something other than JSON`);
    writeFileSync(join(app, ".beads/fake/list.json"), "[]");
    // Entire could not show the trail, here for want of a login: it may be open.
    trail(7, "open", "building");
    stub("entire", `echo "not logged in" >&2\nexit 1`);
    failed = called("run", "mistakes");
    expect(failed.status).not.toBe(0);
    expect(failed.stdout).toContain(`error: could not read trail:7 in ${kvm} (status 1)`);
    // The runner keeps 300 characters of it; the query says why in full.
    ran = queryRun();
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain("not logged in");
    trail(7, "closed", "closed");
    entire();
    expect(routine("run", "mistakes")).toContain("emitted, 1 found (0 new, 1 changed)");
    expect(routine("run", "mistakes")).toContain("skipped (quiet), 0 found, nothing new or changed");
  },
);

posixOnly("the mistakes routine under another name keeps its counts there", (ctx) => {
  const { routineDir, counts, group, seen, routine } = mistakes(ctx);
  config('[routine.weekly]\nrun = "mistakes"\nat = "Mon 08:00"\n');
  group("G1");
  seen("G1", "2026-11-01T00:00:00Z");
  seen("G1", "2026-11-02T00:00:00Z");
  routine("run", "weekly");
  expect(JSON.parse(readFileSync(join(routineDir, "weekly/counts.json"), "utf8")).counts.G1).toBe(2);
  expect(existsSync(counts), "it wrote another routine's counts.json").toBe(false);
  starts(routine("run", "weekly"), "weekly: skipped (quiet), 0 found, nothing new or changed; run ");
});

posixOnly("the mistakes routine does not count a mistake seen in the second its fix closed", (ctx) => {
  const { group, seen, issue, queryOk } = mistakes(ctx);
  const stripped = (out: string) => out.replace(/\n+$/, "");
  group("G1");
  seen("G1", "2026-11-01T00:00:00Z");
  seen("G1", "2026-11-10T12:00:00Z");
  issue("a-1", "closed", "mistake:G1", "2026-11-10T12:00:00.9Z");
  expect(stripped(queryOk()), "the same second").toBe("");
  issue("a-1", "closed", "mistake:G1", "2026-11-10T11:59:59.9Z");
  // The first query kept its count, and the runner never kept that run.
  const found = stripped(queryOk())
    .split("\n")
    .map((line) => {
      const row = JSON.parse(line) as { key: string; issue: string };
      return { key: row.key, issue: row.issue };
    });
  expect(found, "the second after").toEqual([{ key: "mistake:G1", issue: "a-1" }]);
});
