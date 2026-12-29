// Reference replay: each task's start and reference commits, and for a known
// regression the commit before it, checked by the same tests, in trees cut
// off from the repo's history. It runs no agent: it shows whether a task's
// check tells the job undone from done, and whether a failure is the tree's
// or the machine's. Run it with benchmarks/replay/run.sh.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SETUP, TASKS, type Task } from "./tasks.ts";

// before: the parent of a task's known regression, where its check passes.
export type Version = "before" | "start" | "reference";
export const versions = (task: Task): Array<Version> =>
  task.regression ? ["before", "start", "reference"] : ["start", "reference"];

// pass: every test passed (or skipped) and the check exited 0; fail: a test
// failed; infra: the trial could not judge the tree (no tree, a failed or
// timed-out setup, a check that timed out, wrote no results, or exited
// non-zero with no failed test).
export type Outcome = "pass" | "fail" | "infra";

export interface Trial {
  task: string;
  // hand-in: the tree an agent staged (agent.ts).
  version: Version | "hand-in";
  commit: string;
  outcome: Outcome;
  step: "tree" | "setup" | "check";
  reason: string;
  tests: number;
  skipped: number;
  failed: Array<string>;
  // The tests that ran and passed, by name: agent.ts scores a hand-in by them.
  passed: Array<string>;
  // Each check file's blob in the tree checked: the same in every trial of a task.
  check: Record<string, string>;
  seconds: number;
}

export interface Options {
  repo: string;
  out: string;
  setup: ReadonlyArray<string>;
  timeout: number;
  keep: boolean;
  // Words the check's lines run behind, outside their timeout: agent.ts puts
  // each in the queue for heavy work, as run.sh does its whole run.
  wrap?: ReadonlyArray<string>;
}

export const git = (repo: string, args: Array<string>) =>
  spawnSync("git", ["-C", repo, ...args], { encoding: "buffer", maxBuffer: 1 << 28 });

// The environment tests/run.sh gives the suite: no GIT_* or BASH_ENV from the
// shell that started it, a temp dir of the trial's own, and git stops there.
// A hung bats test fails itself, as there, rather than time the trial out.
export const environment = (trial: string, extra: Record<string, string>) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_|^BASH_ENV$/.test(key))),
  BATS_TEST_TIMEOUT: process.env.BATS_TEST_TIMEOUT ?? "300",
  TMPDIR: join(trial, "tmp"),
  GIT_CEILING_DIRECTORIES: trial,
  ...extra,
});

// Runs a bash line in the tree, its output appended to log: its exit status,
// or null when it ran out of time. GNU timeout ends the line's whole process
// group, with 124, or 137 once it had to kill.
export const sh = (
  line: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: string,
  seconds: number,
  wrap: ReadonlyArray<string> = [],
) => {
  const fd = openSync(log, "a");
  const began = Date.now();
  try {
    writeFileSync(fd, `$ ${line}\n`);
    const argv = [...wrap, "timeout", "-k", "10", String(seconds), "bash", "-c", line];
    const result = spawnSync(argv[0]!, argv.slice(1), {
      cwd,
      env,
      stdio: ["ignore", fd, fd],
    });
    const status = result.status ?? 128;
    return (status === 124 || status === 137) && Date.now() - began >= seconds * 1000 ? null : status;
  } finally {
    closeSync(fd);
  }
};

const ENTITIES: Record<string, string> = { apos: "'", quot: '"', lt: "<", gt: ">", amp: "&" };
const unescape = (text: string) =>
  text.replace(/&(?:#(\d+)|(\w+));/g, (entity, code: string | undefined, name: string) =>
    code ? String.fromCodePoint(Number(code)) : (ENTITIES[name] ?? entity),
  );

// Each test case in the JUnit files bats and vitest write: its name, and
// whether it failed (a failure or an error in it) or was skipped.
export const junit = (xml: string) =>
  [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((match) => ({
    name: unescape(/\bname="([^"]*)"/.exec(match[1]!)?.[1] ?? ""),
    failed: /<(failure|error)\b/.test(match[2] ?? ""),
    skipped: /<skipped\b/.test(match[2] ?? ""),
  }));

// The tree a trial checks: the commit's files, from source, and the task's
// check files from the reference, as the only commit of a new repo, so nothing
// in it reaches the start's future or the repo it came from. Without check
// files it is the tree an agent starts from.
export const tree = (
  task: Task,
  commit: string,
  dir: string,
  options: Options,
  source = options.repo,
  files: ReadonlyArray<string> = task.check.files,
): string | Record<string, string> => {
  for (const [repo, sha] of [
    [source, commit],
    [options.repo, task.reference],
  ] as const) {
    if (git(repo, ["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
      return `${sha} is not in ${repo}; git fetch origin there`;
    }
  }
  mkdirSync(dir, { recursive: true });
  const archive = git(source, ["archive", commit]);
  const untar = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
  if (archive.status !== 0 || untar.status !== 0) {
    return `git archive ${commit} | tar -x failed: ${archive.stderr.toString()}${untar.stderr.toString()}`;
  }
  for (const file of files) {
    const shown = git(options.repo, ["show", `${task.reference}:${file}`]);
    if (shown.status !== 0) {
      return `${file} is not in ${task.reference}`;
    }
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), shown.stdout);
  }
  // An agent can run the whole old suite. Backport just the land card's hc
  // stand-in before the first commit, so it can't start a real Herdr core.
  const fix = "6a5b74ed0f86b5527103eb29c9934391662ac2cc";
  const file = "tests/shep_decision_default.test.ts";
  if (
    files.length === 0 &&
    existsSync(join(dir, file)) &&
    git(source, ["merge-base", "--is-ancestor", fix, commit]).status !== 0
  ) {
    const patch = git(source, ["diff", "--no-color", "--no-ext-diff", "--default-prefix", `${fix}^`, fix, "--", file]);
    if (patch.status !== 0) return `land card hc stand-in: ${patch.stderr.toString()}`;
    const applied = spawnSync("git", ["apply"], { cwd: dir, env: environment(dirname(dir), {}), input: patch.stdout });
    if (applied.status !== 0) return `land card hc stand-in: ${applied.stderr.toString()}`;
  }
  const date = "2000-01-01T00:00:00Z";
  const init = spawnSync(
    "bash",
    ["-c", 'git init -q && git add -A && git commit -q --no-verify -m "$1"', "init", task.slug],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...environment(dirname(dir), {}),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "replay",
        GIT_AUTHOR_EMAIL: "replay@localhost",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: "replay",
        GIT_COMMITTER_EMAIL: "replay@localhost",
        GIT_COMMITTER_DATE: date,
      },
    },
  );
  if (init.status !== 0) {
    return `git init in the tree failed: ${init.stderr}`;
  }
  return Object.fromEntries(
    files.map((file) => [
      file,
      git(dir, ["rev-parse", `HEAD:${file}`])
        .stdout.toString()
        .trim(),
    ]),
  );
};

export const runTrial = (task: Task, version: Version, options: Options): Trial =>
  checkCommit(
    task,
    version,
    { before: task.regression?.before ?? "", start: task.start, reference: task.reference }[version],
    resolve(options.out, task.slug, version),
    options,
  );

// One trial of commit, from source, in the folder trial.
export const checkCommit = (
  task: Task,
  version: Trial["version"],
  commit: string,
  trial: string,
  options: Options,
  source = options.repo,
): Trial => {
  const began = Date.now();
  // Absolute: the check runs in the tree, and finds its report folder by this path.
  trial = resolve(trial);
  const dir = join(trial, "tree");
  const reports = join(trial, "report");
  const result = (outcome: Outcome, step: Trial["step"], reason: string, extra: Partial<Trial> = {}): Trial => ({
    task: task.slug,
    version,
    commit,
    outcome,
    step,
    reason,
    tests: 0,
    skipped: 0,
    failed: [],
    passed: [],
    check: {},
    ...extra,
    seconds: Math.round((Date.now() - began) / 1000),
  });
  try {
    rmSync(trial, { recursive: true, force: true });
    mkdirSync(join(trial, "tmp"), { recursive: true });
    mkdirSync(reports, { recursive: true });
    const check = tree(task, commit, dir, options, source);
    if (typeof check === "string") {
      return result("infra", "tree", check);
    }
    const env = environment(trial, { REPORT_DIR: reports });
    for (const line of options.setup) {
      const status = sh(line, dir, env, join(trial, "setup.log"), options.timeout);
      if (status !== 0) {
        const why = status === null ? `timed out after ${options.timeout}s` : `exit ${status}`;
        return result("infra", "setup", `${line}: ${why}`, { check });
      }
    }
    const statuses = task.check.run.map((line) =>
      sh(line, dir, env, join(trial, "check.log"), options.timeout, options.wrap),
    );
    const cases = readdirSync(reports)
      .filter((file) => file.endsWith(".xml"))
      .flatMap((file) => junit(readFileSync(join(reports, file), "utf8")));
    const failed = cases.filter((test) => test.failed).map((test) => test.name);
    const skipped = cases.filter((test) => test.skipped).length;
    const passed = cases.filter((test) => !test.failed && !test.skipped).map((test) => test.name);
    const seen = { check, tests: cases.length, skipped, failed, passed };
    const exit = statuses.find((status) => status !== 0);
    if (statuses.includes(null)) {
      return result("infra", "check", `timed out after ${options.timeout}s`, seen);
    }
    if (cases.length === 0) {
      return result("infra", "check", `no test results (exit ${exit ?? 0})`, seen);
    }
    if (failed.length > 0) {
      return result("fail", "check", `${failed.length} of ${cases.length} tests failed`, seen);
    }
    if (exit !== undefined) {
      return result("infra", "check", `exit ${exit} with no failed test`, seen);
    }
    return result("pass", "check", `${cases.length - skipped} tests passed, ${skipped} skipped`, seen);
  } finally {
    if (!options.keep) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
};

// distinguishes: the check fails the start and passes the reference;
// regression: and it passes the commit before the regression too.
export const verdict = (trials: Partial<Record<Version, Trial>>) => {
  const { before, start, reference } = trials;
  if (Object.values(trials).some((trial) => trial.outcome === "infra")) return "infra";
  if (start?.outcome !== "fail" || reference?.outcome !== "pass") return "no signal";
  return before?.outcome === "pass" ? "regression" : "distinguishes";
};

const cell = (trial: Trial | undefined) =>
  !trial
    ? "-"
    : trial.outcome === "infra"
      ? `infra (${trial.step})`
      : `${trial.outcome} ${trial.tests - trial.failed.length - trial.skipped}/${trial.tests}${trial.skipped ? `, ${trial.skipped} skipped` : ""}`;

const usage = "usage: benchmarks/replay/run.sh [--task SLUG]... [--out DIR] [--keep] [--timeout SECONDS]";

const main = () => {
  const args = process.argv.slice(2);
  const slugs: Array<string> = [];
  const options: Options = {
    repo: join(import.meta.dirname, "..", ".."),
    out: "",
    setup: SETUP,
    timeout: 900,
    keep: false,
  };
  while (args.length > 0) {
    const arg = args.shift()!;
    const value = () => args.shift() ?? (console.error(usage), process.exit(2));
    if (arg === "--task") slugs.push(value());
    else if (arg === "--out") options.out = value();
    else if (arg === "--timeout") options.timeout = Number(value());
    else if (arg === "--keep") options.keep = true;
    else {
      console.error(usage);
      process.exit(2);
    }
  }
  const tasks = slugs.length === 0 ? TASKS : TASKS.filter((task) => slugs.includes(task.slug));
  const unknown = slugs.filter((slug) => !TASKS.some((task) => task.slug === slug));
  if (unknown.length > 0 || !(options.timeout > 0)) {
    console.error(unknown.length > 0 ? `no task ${unknown.join(", ")}; see benchmarks/replay/tasks.ts` : usage);
    process.exit(2);
  }
  options.out ||= mkdtempSync(join(tmpdir(), "bercail-replay-"));
  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, "results.jsonl"), "");
  const rows: Array<Array<string>> = [["task", "before", "start", "reference", "verdict"]];
  const notes: Array<string> = [];
  let infra = false;
  for (const task of tasks) {
    const trials: Partial<Record<Version, Trial>> = {};
    for (const version of versions(task)) {
      console.error(`${task.slug}: ${version}...`);
      const trial = runTrial(task, version, options);
      writeFileSync(join(options.out, "results.jsonl"), `${JSON.stringify(trial)}\n`, { flag: "a" });
      trials[version] = trial;
    }
    const { before, start, reference } = trials;
    rows.push([task.slug, cell(before), cell(start), cell(reference), verdict(trials)]);
    for (const trial of Object.values(trials)) {
      infra ||= trial.outcome === "infra";
      if (trial.outcome !== "pass") notes.push(`${task.slug} ${trial.version}: ${trial.reason}`);
      for (const name of trial.failed) notes.push(`  not ok: ${name}`);
    }
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  for (const row of rows)
    console.log(
      row
        .map((text, i) => text.padEnd(widths[i]!))
        .join("  ")
        .trimEnd(),
    );
  if (notes.length > 0) console.log(`\n${notes.join("\n")}`);
  console.log(`\nresults and logs: ${options.out}`);
  process.exit(infra ? 1 : 0);
};

if (import.meta.main) main();
