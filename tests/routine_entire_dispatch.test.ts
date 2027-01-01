// The entire-dispatch routine (src/routineEntireDispatch.ts): a cloud dispatch
// of Shep's repos on Entire, written to a file a day, run as bercail routine
// run runs it. Stand-ins for hc and entire; real git and the real runner. Each
// test is its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { config, home, posixOnly, ROOT } from "./routine_fixture.ts";
import { isolate, writeJson } from "./shell.ts";

const day = () => new Date().toISOString().slice(0, 10);
const text = (path: string) => readFileSync(path, "utf8").replace(/\n+$/, "");
const starts = (got: string, want: string, why: string) => expect(got.startsWith(want), why).toBe(true);

function entireDispatch(ctx: TestContext) {
  const { dir, env, need, needNode, stub } = isolate();
  const cwd = home.dir;
  need(ctx, "git", "jq", "flock");
  needNode();
  delete env.HC_TERMINAL_ID;
  delete env.ENTIRE_FAIL;
  delete env.ENTIRE_HELPER;
  Object.assign(env, {
    HOME: cwd,
    XDG_CONFIG_HOME: join(cwd, ".config"),
    XDG_STATE_HOME: join(cwd, ".local/state"),
    XDG_DATA_HOME: join(cwd, ".local/share"),
    XDG_CACHE_HOME: join(cwd, ".cache"),
    TZ: "UTC",
    ENTIRE_LOG: join(dir, "entire.argv"),
    ENTIRE_VIEWS: join(dir, "views"),
    HC_BIN: join(dir, "bin/hc"),
  });
  const state = env.XDG_STATE_HOME!;
  const inbox = join(state, "bercail/shep/inbox");
  const routineDir = join(state, "bercail/routines/entire-dispatch");
  mkdirSync(inbox, { recursive: true });
  config('[routine.entire-dispatch]\nrun = "entire-dispatch"\nat = "08:00"\n');
  stub("hc", `echo '{"terminals": []}'`);
  // entire logs each call. repo view /<slug> prints $ENTIRE_VIEWS/<slug>.json,
  // or fails as for a repo it does not show; dispatch prints markdown naming
  // its argv, or fails with $ENTIRE_FAIL. While the file $ENTIRE_HELPER names is
  // there, each call leaves a process that holds its stdout and stderr.
  writeFileSync(
    join(dir, "bin/entire"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$ENTIRE_LOG"
if [[ -n "\${ENTIRE_HELPER:-}" ]]; then
  while [[ -e "$ENTIRE_HELPER" ]]; do sleep 0.1; done 3>&- &
  echo "$!" >"$ENTIRE_HELPER.pid"
fi
case "$1" in
  repo) [[ "$2 $4" == "view --json" && -f "$ENTIRE_VIEWS$3.json" ]] || { echo "No repo matching \${3#/}" >&2; exit 1; }
    cat "$ENTIRE_VIEWS$3.json" ;;
  dispatch) [[ -z "\${ENTIRE_FAIL:-}" ]] || { echo "$ENTIRE_FAIL" >&2; exit 1; }
    printf '# Dispatch\\n\\n%s\\n' "$*" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );

  const git = (path: string, args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync("git", ["-C", path, ...args], { env: { ...env, ...extra }, encoding: "utf8" });

  // checkout NAME ORIGIN [SETTINGS]: a checkout Shep knows, with Entire's
  // settings.json when given.
  function checkout(name: string, origin: string, settings?: string) {
    const path = join(cwd, "Work", name);
    execFileSync("bash", ["-ec", 'source "$ROOT/tests/test_helper.bash"\ngit_init "$1"', "bash", path], {
      cwd,
      env: { ...env, BATS_TEST_DIRNAME: `${ROOT}/tests` },
    });
    git(path, ["remote", "add", "origin", origin]);
    if (settings !== undefined) {
      mkdirSync(join(path, ".entire"), { recursive: true });
      writeFileSync(join(path, ".entire/settings.json"), `${settings}\n`);
    }
    writeFileSync(join(state, "bercail/shep/repos"), `${path}\n`, { flag: "a" });
  }

  // place SLUG JURISDICTION...: what entire repo view says of SLUG.
  function place(slug: string, ...jurisdictions: string[]) {
    const file = `${env.ENTIRE_VIEWS}/${slug}.json`;
    mkdirSync(join(file, ".."), { recursive: true });
    writeJson(file, {
      repo: `/${slug}`,
      placements: jurisdictions.map((j) => ({ jurisdiction: j, status: "ready" })),
    });
  }

  // old NAME: the checkout's only commit was made two days ago.
  const old = (name: string) =>
    git(join(cwd, "Work", name), ["commit", "-q", "--amend", "--no-edit", "--reset-author"], {
      GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 172800} +0000`,
    });

  const routine = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const ran = spawnSync(join(ROOT, "bin/bercail"), ["routine", ...args], {
      cwd: ROOT,
      env: { ...env, ...extra },
      encoding: "utf8",
      timeout: 120_000,
    });
    if (ran.error) throw ran.error;
    return { status: ran.status, out: ran.stdout.replace(/\n+$/, "") };
  };
  const log = () => (existsSync(env.ENTIRE_LOG!) ? readFileSync(env.ENTIRE_LOG!, "utf8") : "");
  const lines = () => log().split("\n");
  const dispatches = () => lines().filter((line) => line.startsWith("dispatch"));
  const repoViews = (slug: string) => lines().filter((line) => line.startsWith(`repo view /${slug}`)).length;
  const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }) : []);
  const inboxFiles = () =>
    entries(inbox)
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  const leftOut = () => text(join(routineDir, "left-out"));

  // a: a GitHub repo Entire captures. b: a repo hosted on Entire. plain: a
  // GitHub repo with no Entire. off: one where Entire is turned off.
  checkout("a", "https://github.com/o/a.git", "{}");
  checkout("b", "entire://aws-us-east-2.entire.io/et/lab/b");
  checkout("plain", "git@github.com:o/plain.git");
  checkout("off", "https://github.com/o/off", '{"enabled": false}');
  place("gh/o/a", "us");
  place("et/lab/b", "us");

  return {
    dir,
    env,
    cwd,
    routineDir,
    routine,
    checkout,
    place,
    old,
    git,
    log,
    entries,
    dispatches,
    repoViews,
    inboxFiles,
    leftOut,
  };
}

posixOnly(
  "the entire-dispatch routine writes the day's dispatch to a file and sends one event, never with --local",
  (ctx) => {
    const { cwd, routineDir, routine, dispatches, log, inboxFiles } = entireDispatch(ctx);
    writeJson(join(cwd, "Work/off/.entire/settings.local.json"), { enabled: false });
    writeFileSync(join(cwd, "Work/off/.git/index"), "broken");
    const file = join(routineDir, `${day()}.md`);
    const dispatch = "dispatch --repos gh/o/a,et/lab/b --jurisdiction us --since 1d --voice neutral";
    let ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    starts(ran.out, "entire-dispatch: emitted, 1 found (1 new, 0 changed); run ", `the run: ${ran.out}`);
    expect(dispatches(), "a cloud dispatch of the Entire repos, over the last day").toEqual([dispatch]);
    expect(log(), "unreadable index is not consent to dispatch").not.toContain("gh/o/off");
    expect(log(), `it passed --local: ${log()}`).not.toContain("--local");
    expect(text(file), "the markdown is the day's file").toBe(`# Dispatch\n\n${dispatch}`);
    expect(inboxFiles(), "one event").toHaveLength(1);
    // Shep reads the file's path through the show the event names.
    const event = JSON.parse(text(inboxFiles()[0]!)) as { routine: string; run: string };
    ran = routine(["show", event.routine, "--run", event.run]);
    expect(ran.status, `show: ${ran.out}`).toBe(0);
    expect(ran.out, "show names the file").toContain(
      `new      entire-dispatch:${day()}  Entire dispatch for ${day()}, 2 repos: ${file}`,
    );
    expect(ran.out, "and the repos").toContain("gh/o/a, et/lab/b");
    // A second run that day dispatches again, and sends no event for the same repos.
    ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    starts(ran.out, "entire-dispatch: skipped (quiet)", `the same day again is quiet: ${ran.out}`);
    expect(dispatches(), "it dispatched again").toHaveLength(2);
    expect(inboxFiles(), "still one event").toHaveLength(1);
  },
);

posixOnly(
  "the entire-dispatch routine is quiet, and dispatches nothing, when no Entire checkout has a commit in the last day",
  (ctx) => {
    const { cwd, routineDir, routine, old, git, entries, dispatches, inboxFiles } = entireDispatch(ctx);
    old("a");
    old("b");
    let ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    starts(ran.out, "entire-dispatch: skipped (quiet), 0 found", `no commits is quiet: ${ran.out}`);
    expect(dispatches(), `it dispatched: ${JSON.stringify(dispatches())}`).toEqual([]);
    expect(
      entries(routineDir)
        .filter((entry) => entry.name.endsWith(".md"))
        .map((entry) => entry.name),
      "a quiet run wrote a dispatch",
    ).toEqual([]);
    expect(inboxFiles(), "no event").toHaveLength(0);
    // A recent commit behind a backdated tip counts.
    git(join(cwd, "Work/b"), ["commit", "-q", "--allow-empty", "-m", "recent"]);
    git(join(cwd, "Work/b"), ["commit", "-q", "--allow-empty", "-m", "backdated"], {
      GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 172800} +0000`,
    });
    ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    starts(ran.out, "entire-dispatch: emitted", `the recent commit counts: ${ran.out}`);
  },
);

posixOnly("the entire-dispatch routine counts two clones of a repo as one, and a commit in either", (ctx) => {
  const { routine, old, checkout, dispatches, repoViews } = entireDispatch(ctx);
  old("a");
  old("b");
  checkout("a2", "https://github.com/o/a", "{}");
  const ran = routine(["run", "entire-dispatch"]);
  expect(ran.status, `run: ${ran.out}`).toBe(0);
  starts(ran.out, "entire-dispatch: emitted", `the second clone's commit counts: ${ran.out}`);
  expect(dispatches(), "each repo once").toEqual([
    "dispatch --repos gh/o/a,et/lab/b --jurisdiction us --since 1d --voice neutral",
  ]);
  expect(repoViews("gh/o/a"), "looked up once").toBe(1);
});

posixOnly(
  "the entire-dispatch routine takes at most 5 repos in one jurisdiction, and writes down the ones it left out",
  (ctx) => {
    const { cwd, routineDir, routine, checkout, place, dispatches, leftOut } = entireDispatch(ctx);
    checkout("e", "https://github.com/o/e", "{}");
    for (const n of [1, 2, 3, 4, 5]) {
      checkout(`c${n}`, `https://github.com/o/c${n}`, "{}");
      place(`gh/o/c${n}`, "us");
    }
    checkout("ghost", "https://github.com/o/ghost", "{}");
    checkout("a2", "https://github.com/o/a", "{}");
    place("gh/o/e", "eu");
    let ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    expect(dispatches(), "the first 5 of the jurisdiction with the most").toEqual([
      "dispatch --repos gh/o/a,et/lab/b,gh/o/c1,gh/o/c2,gh/o/c3 --jurisdiction us --since 1d --voice neutral",
    ]);
    expect(leftOut(), "what it left out, in Shep's order").toBe(
      "gh/o/c4 (past 5), gh/o/c5 (past 5), gh/o/e (in eu, not us), gh/o/ghost (Entire did not show it)",
    );
    // All of them fit again: the file goes.
    for (const name of ["a2", "e", "c4", "c5", "ghost"])
      rmSync(join(cwd, "Work", name), { recursive: true, force: true });
    ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    expect(existsSync(join(routineDir, "left-out")), "nothing left out").toBe(false);
  },
);

posixOnly("the entire-dispatch routine's dry run dispatches nothing and writes no file", (ctx) => {
  const { routineDir, routine, checkout, place, dispatches } = entireDispatch(ctx);
  checkout("e", "https://github.com/o/e", "{}");
  place("gh/o/e", "eu");
  const ran = routine(["run", "entire-dispatch", "--dry-run"]);
  expect(ran.status, `dry run: ${ran.out}`).toBe(0);
  expect(
    ran.out.startsWith("entire-dispatch: emitted, 1 found (1 new, 0 changed); dry run, nothing written"),
    `a dry run: ${ran.out}`,
  ).toBe(true);
  expect(ran.out, "it shows the finding a run would send").toContain(`Entire dispatch for ${day()}, 2 repos`);
  expect(dispatches(), `a dry run dispatched: ${JSON.stringify(dispatches())}`).toEqual([]);
  expect(
    existsSync(join(routineDir, `${day()}.md`)) || existsSync(join(routineDir, "left-out")),
    "a dry run wrote",
  ).toBe(false);
});

posixOnly("the entire-dispatch routine fails when the dispatch or git fails, or no known repo is on Entire", (ctx) => {
  const { env, cwd, routineDir, routine } = entireDispatch(ctx);
  let ran = routine(["run", "entire-dispatch"], { ENTIRE_FAIL: "not logged in" });
  expect(ran.status, `a failed dispatch passed: ${ran.out}`).not.toBe(0);
  expect(ran.out, "it names the dispatch").toContain(
    "failed: exit 1: error: entire dispatch failed (status 1): not logged in",
  );
  expect(existsSync(join(routineDir, `${day()}.md`)), "a failed dispatch wrote its file").toBe(false);
  // A checkout git cannot read is not a quiet one.
  const broken = join(cwd, "Work/a/.git/refs/heads/broken");
  writeFileSync(broken, "deadbeef\n");
  ran = routine(["run", "entire-dispatch"]);
  expect(ran.status, `a git error passed: ${ran.out}`).not.toBe(0);
  expect(ran.out, "it names the checkout").toContain(`error: git log failed in ${join(cwd, "Work/a")}`);
  rmSync(broken);
  // Entire shows none of them: the run says what Entire said.
  rmSync(env.ENTIRE_VIEWS!, { recursive: true, force: true });
  ran = routine(["run", "entire-dispatch"]);
  expect(ran.status, `no repo shown passed: ${ran.out}`).not.toBe(0);
  expect(ran.out, "it says why").toMatch(
    /error: Entire did not show any of Shep's repos on it: [\s\S]*; it said: No repo matching et\/lab\/b/,
  );
  // Three failures in a row paused it.
  ran = routine(["resume", "entire-dispatch"]);
  expect(ran.status, `resume: ${ran.out}`).toBe(0);
  writeFileSync(
    join(env.XDG_STATE_HOME!, "bercail/shep/repos"),
    `${join(cwd, "Work/plain")}\n${join(cwd, "Work/off")}\n`,
  );
  ran = routine(["run", "entire-dispatch"]);
  expect(ran.status, `no Entire repo passed: ${ran.out}`).not.toBe(0);
  expect(ran.out, "it says why").toContain("error: none of Shep's repos is on Entire");
});

posixOnly("the entire-dispatch routine under another name keeps its files there", (ctx) => {
  const { routineDir, routine, checkout } = entireDispatch(ctx);
  config('[routine.daily]\nrun = "entire-dispatch"\nat = "08:00"\n');
  checkout("ghost", "https://github.com/o/ghost", "{}");
  const ran = routine(["run", "daily"]);
  expect(ran.status, `run: ${ran.out}`).toBe(0);
  starts(ran.out, "daily: emitted, 1 found", `the run: ${ran.out}`);
  const dispatchFile = join(routineDir, "../daily", `${day()}.md`);
  expect(existsSync(dispatchFile), "the day's file").toBe(true);
  expect(text(dispatchFile), "the day's file").toContain("# Dispatch");
  const left = join(routineDir, "../daily/left-out");
  expect(existsSync(left), "what it left out").toBe(true);
  expect(text(left), "what it left out").toBe("gh/o/ghost (Entire did not show it)");
  expect(existsSync(routineDir), `it wrote under the built-in's name: ${routineDir}`).toBe(false);
});

posixOnly("the entire-dispatch routine takes the jurisdiction it meets first when two hold as many repos", (ctx) => {
  const { routine, place, dispatches, leftOut } = entireDispatch(ctx);
  // Both ways round, so no order of their names passes for the order they are met in.
  for (const first of ["eu", "us"]) {
    const other = first === "eu" ? "us" : "eu";
    place("gh/o/a", first);
    place("et/lab/b", other);
    const ran = routine(["run", "entire-dispatch"]);
    expect(ran.status, `the run failed: ${ran.out}`).toBe(0);
    expect(dispatches().at(-1), "the first repo's").toBe(
      `dispatch --repos gh/o/a --jurisdiction ${first} --since 1d --voice neutral`,
    );
    expect(leftOut(), "the other is left out").toBe(`et/lab/b (in ${other}, not ${first})`);
  }
});

posixOnly("the entire-dispatch routine does not wait for a process entire leaves running", (ctx) => {
  const { dir, env, routine } = entireDispatch(ctx);
  const helper = join(dir, "helper");
  env.ENTIRE_HELPER = helper;
  writeFileSync(helper, "");
  try {
    const ran = routine(["run", "entire-dispatch"], { BERCAIL_ROUTINE_TIMEOUT: "30" });
    expect(ran.status, `run: ${ran.out}`).toBe(0);
    const pidText = readFileSync(`${helper}.pid`, "utf8").trim();
    expect(pidText, "the helper's pid").toMatch(/^[1-9][0-9]*$/);
    const pid = Number(pidText);
    expect(() => process.kill(pid, 0), "it ended the process entire left").not.toThrow();
    rmSync(helper);
    starts(ran.out, "entire-dispatch: emitted, 1 found", `the run: ${ran.out}`);
  } finally {
    rmSync(helper, { force: true });
  }
});

posixOnly(
  "the entire-dispatch routine fails, and dispatches nothing, when Entire describes a repo in a shape it does not know",
  (ctx) => {
    const { env, routine, dispatches } = entireDispatch(ctx);
    for (const view of ["not json", "[]", '{"placements": ["us"]}']) {
      writeFileSync(join(env.ENTIRE_VIEWS!, "gh/o/a.json"), `${view}\n`);
      const ran = routine(["run", "entire-dispatch"]);
      expect(ran.status, `${view} passed: ${ran.out}`).not.toBe(0);
      expect(ran.out, view).toContain("error: entire repo view /gh/o/a --json printed something other than JSON");
    }
    expect(dispatches(), "it dispatched").toEqual([]);
  },
);
