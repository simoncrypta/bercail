// The reference replay (benchmarks/replay/run.ts) on a scratch repo of four
// commits: one where add.sh adds, a start that breaks it (the regression), a
// reference that fixes it and adds a case to the check, and a later commit
// the trees must not reach.
// The check is a shell script that writes JUnit XML, so no install runs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { junit, runTrial, tree, verdict, type Options } from "../benchmarks/replay/run.ts";
import { TASKS, type Task } from "../benchmarks/replay/tasks.ts";
import { isolate, ROOT } from "./shell.ts";

// Each case of tests/check.sh passes when add.sh adds; the older one has only
// the case that passes on the start too. One more case is always skipped.
const check = (cases: string) => `#!/bin/sh
t() {
  if [ "$(sh add.sh "$2" "$3")" = "$4" ]; then printf '<testcase name="%s"/>\\n' "$1"
  else printf '<testcase name="%s"><failure/></testcase>\\n' "$1"; ok=1; fi
}
ok=0
{ echo '<testsuite>'; ${cases} echo '<testcase name="later"><skipped/></testcase></testsuite>'; } >"$REPORT_DIR/check.xml"
exit $ok
`;
const OLD = "t 'two and two' 2 2 4;";
const NEW = "t 'one and one' 1 1 2; t 'two and two' 2 2 4;";

const fixture = () => {
  const repo = mkdtempSync(join(tmpdir(), "replay-repo-"));
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  const commit = (files: Record<string, string>, message: string) => {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(join(repo, "tests"));
  const before = commit({ "add.sh": "echo $(($1 + $2))\n", "tests/check.sh": check(OLD) }, "add adds");
  const start = commit({ "add.sh": "echo $(($1 * $2))\n" }, "add multiplies");
  const reference = commit({ "add.sh": "echo $(($1 + $2))\n", "tests/check.sh": check(NEW) }, "add adds");
  const later = commit({ "later.txt": "after the fix\n" }, "later");
  const task = (check: Partial<Task["check"]> = {}): Task => ({
    slug: "add",
    title: "add multiplies",
    prompt: "add.sh multiplies; make it add.",
    successCriteria: "tests/check.sh passes",
    tags: [],
    start,
    reference,
    check: { files: ["tests/check.sh"], run: ["sh tests/check.sh"], ...check },
    regression: { before, commit: start, note: "add multiplies" },
  });
  const options = (more: Partial<Options> = {}): Options => ({
    repo,
    out: mkdtempSync(join(tmpdir(), "replay-out-")),
    setup: [],
    timeout: 60,
    keep: false,
    ...more,
  });
  return { start, reference, later, task, options, git };
};

it("the reference's check passes before the regression, fails the start and passes the reference, the same bytes in each tree", () => {
  const { task, options, git, reference: ref } = fixture();
  const opts = options();
  const before = runTrial(task(), "before", opts);
  const start = runTrial(task(), "start", opts);
  const reference = runTrial(task(), "reference", opts);

  expect(start).toMatchObject({ outcome: "fail", step: "check", tests: 3, skipped: 1, failed: ["one and one"] });
  expect(reference).toMatchObject({ outcome: "pass", step: "check", tests: 3, skipped: 1, failed: [] });
  expect(reference.reason).toBe("2 tests passed, 1 skipped");
  expect(start.check).toEqual({ "tests/check.sh": git("rev-parse", `${ref}:tests/check.sh`) });
  expect(reference.check).toEqual(start.check);
  expect(before).toMatchObject({ outcome: "pass", tests: 3, check: start.check });
  expect(verdict({ before, start, reference })).toBe("regression");
  expect(verdict({ start, reference })).toBe("distinguishes");
  expect(verdict({ before: start, start, reference })).toBe("distinguishes");
  expect(verdict({ start: reference, reference })).toBe("no signal");
  expect(verdict({ start, reference: { ...reference, outcome: "infra" } })).toBe("infra");
});

it("a trial's tree is one commit, with no remote and no object from the reference or later, and bats tests time out as in tests/run.sh", () => {
  vi.stubEnv("BATS_TEST_TIMEOUT", undefined);
  const { task, options, reference, later } = fixture();
  const opts = options({ keep: true });
  const seen = (sha: string) => `git cat-file -e ${sha} 2>/dev/null && echo ${sha} >>"$REPORT_DIR/../leaks"; true`;
  const trial = runTrial(
    task({
      run: [
        "sh tests/check.sh",
        'git rev-list --all --count >"$REPORT_DIR/../commits"; git remote >"$REPORT_DIR/../remotes"',
        'echo "$BATS_TEST_TIMEOUT" >"$REPORT_DIR/../bats-timeout"',
        seen(reference),
        seen(later),
      ],
    }),
    "start",
    opts,
  );

  const dir = join(opts.out, "add", "start");
  expect(trial.outcome).toBe("fail");
  expect(readFileSync(join(dir, "commits"), "utf8")).toBe("1\n");
  expect(readFileSync(join(dir, "remotes"), "utf8")).toBe("");
  expect(readFileSync(join(dir, "bats-timeout"), "utf8")).toBe("300\n");
  expect(existsSync(join(dir, "leaks"))).toBe(false);
  expect(existsSync(join(dir, "tree", "later.txt"))).toBe(false);
});

it("a failure the tree did not cause is infra, at the step it stopped", () => {
  const { task, options } = fixture();
  const cases: Array<[string, Task, Partial<Options>, string, string]> = [
    ["a commit the repo lacks", { ...task(), start: "0".repeat(40) }, {}, "tree", `${"0".repeat(40)} is not in`],
    ["a check file the reference lacks", task({ files: ["tests/gone.sh"] }), {}, "tree", "tests/gone.sh is not in"],
    ["a failed setup", task(), { setup: ["exit 3"] }, "setup", "exit 3: exit 3"],
    ["a check that writes no results", task({ run: ["true"] }), {}, "check", "no test results (exit 0)"],
    [
      "a check that exits 1 with every test passed",
      task({ run: ["sh tests/check.sh; exit 1"] }),
      {},
      "check",
      "exit 1 with no failed test",
    ],
    ["a check past its time", task({ run: ["sleep 30"] }), { timeout: 0.2 }, "check", "timed out after 0.2s"],
    ["a setup past its time", task(), { setup: ["sleep 30"], timeout: 0.2 }, "setup", "sleep 30: timed out after 0.2s"],
    [
      "a check that exits 124 in time",
      task({ run: ["sh tests/check.sh; exit 124"] }),
      {},
      "check",
      "exit 124 with no failed test",
    ],
  ];
  for (const [what, t, more, step, reason] of cases) {
    const version = t.start === "0".repeat(40) ? "start" : "reference";
    const trial = runTrial(t, version, options(more));
    expect({ what, outcome: trial.outcome, step: trial.step, reason: trial.reason }).toEqual({
      what,
      outcome: "infra",
      step,
      reason: expect.stringContaining(reason),
    });
  }
  // An --out given relative to the caller's folder still gets the results.
  const near = options();
  expect(runTrial(task(), "reference", { ...near, out: relative(process.cwd(), near.out) }).outcome).toBe("pass");
  // A rerun into the same folder does not read the last run's results.
  const opts = options();
  expect(runTrial(task(), "reference", opts).outcome).toBe("pass");
  expect(runTrial(task({ run: ["true"] }), "reference", opts)).toMatchObject({
    outcome: "infra",
    reason: "no test results (exit 0)",
  });
});

it("a JUnit file gives each test case's name and whether it failed or was skipped, from bats or vitest", () => {
  const xml = `<testsuite>
  <testcase classname="a" name="kept&#39;s &quot;order&quot;" time="1"/>
  <testcase name="skips"><skipped/></testcase>
  <testcase name="fails"><failure type="failure">x</failure></testcase>
  <testcase name="errs"><error message="m"/></testcase>
</testsuite>`;
  expect(junit(xml)).toEqual([
    { name: `kept's "order"`, failed: false, skipped: false },
    { name: "skips", failed: false, skipped: true },
    { name: "fails", failed: true, skipped: false },
    { name: "errs", failed: true, skipped: false },
  ]);
});

it("the land card in an old agent start never reaches hc on PATH", () => {
  const { dir, run, stub } = isolate();
  const task = TASKS.find((t) => t.slug === "provider-billing-stop")!;
  const options = { repo: ROOT, out: dir, setup: [], timeout: 60, keep: true };
  const cwd = join(dir, "tree");
  execFileSync("git", ["init", "-q", dir]); // --out can sit inside another repo.
  expect(tree(task, task.start, cwd, options, options.repo, [])).toEqual({});
  symlinkSync(join(ROOT, "node_modules"), join(cwd, "node_modules"));
  const bin = join(dir, "bin");
  execFileSync("sh", ["-c", '. tests/tool_path.sh && tool_path "$1" bash env node flock hc', "_", bin], { cwd: ROOT });
  const calls = join(dir, "hc-calls");
  writeFileSync(calls, "");
  stub("hc", 'echo "$*" >>"$CALLS"');

  const { status, output } = run(
    ["node_modules/.bin/vp", "test", "run", "tests/shep_decision_default.test.ts", "-t", "^a land card waits"],
    { cwd, env: { PATH: bin, CALLS: calls } },
  );
  expect(status, output).toBe(0);
  expect(output).toContain("1 passed");
  expect(readFileSync(calls, "utf8")).toBe("");
});

it("each pilot task starts at its reference's parent, which this clone has, with its check files there; a regression sits between its before and the start", () => {
  const git = (...args: Array<string>) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim();
  for (const task of TASKS) {
    expect(git("rev-parse", `${task.reference}^`)).toBe(task.start);
    for (const file of task.check.files) expect(git("cat-file", "-t", `${task.reference}:${file}`)).toBe("blob");
    if (task.regression) {
      expect(git("rev-parse", `${task.regression.commit}^`)).toBe(task.regression.before);
      expect(git("merge-base", "--is-ancestor", task.regression.commit, task.start)).toBe("");
    }
  }
});
