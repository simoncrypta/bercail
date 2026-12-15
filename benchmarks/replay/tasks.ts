// The pilot's historical jobs: bercail bugs whose fix landed with its tests.
// A task's title, prompt, successCriteria and tags are the Open Factory Spec's
// benchmark task fields (SPEC.md §5.8 at a2e08ab); start stands for its
// startingRepoRefs, in this repo. The rest is what a replay needs that the
// spec leaves to the runtime.
//
// Each title and prompt is a brief rebuilt from public history, mostly in the
// words of the fix's commit message: the problem and what done looks like,
// without how it was fixed. It is not the text the job's agent was given.
// successCriteria describes the landed check, for the reader; an agent never
// gets it. A new or changed task is checked against the rules in docs/bstack.md
// (Benchmarks: replaying past jobs) before review.
import { Schema } from "effect";

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));

export const Task = Schema.Struct({
  slug: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/)),
  title: Schema.String,
  prompt: Schema.String,
  successCriteria: Schema.String,
  tags: Schema.Array(Schema.String),
  // The landed fix's parent: the tree the job started from, without the fix.
  start: Sha,
  // The landed fix, the reference solution.
  reference: Sha,
  // The tests the fix landed with, taken from the reference and put in every
  // tree a trial checks, so each version faces the same bytes. They run after
  // setup, in order; each writes JUnit XML to $REPORT_DIR.
  check: Schema.Struct({ files: Schema.Array(Schema.String), run: Schema.Array(Schema.String) }),
  // A known regression: the commit that broke what the check tests, and its
  // parent, where the check passes.
  regression: Schema.optional(Schema.Struct({ before: Sha, commit: Sha, note: Schema.String })),
});
export type Task = typeof Task.Type;

export const SETUP = ["npm ci --prefer-offline --no-audit --no-fund"];
const vitest = (file: string) =>
  `node_modules/.bin/vp test run ${file} --reporter=junit --outputFile="$REPORT_DIR/vitest.xml"`;
const bats = (file: string, filter = "") =>
  `node_modules/.bin/bats --filter-tags '!live'${filter && ` -f '${filter}'`} --report-formatter junit --output "$REPORT_DIR" ${file}`;

export const TASKS: ReadonlyArray<Task> = Schema.decodeUnknownSync(Schema.Array(Task))([
  {
    slug: "desk-restart-shell-quoting",
    title: "desk restart: a resume line in bash's quoting is typed into any shell",
    prompt:
      "`bercail desk restart` ends the desk's Pi before it types a resume line into the desk's shell. The line is in bash's quoting: a word with a line break becomes `$'...'`, which fish cannot parse, and a bare `%self` is fish's own pid. On a fish desk with a two-line `--append-system-prompt`, restart killed the Pi and typed a line fish rejects, which left the desk at a shell. `bercail desk restore` already has a gate for this. Restart should not type a resume line into a desk shell that would read it differently than bash does. Cover it with tests.",
    successCriteria:
      "tests/desk_restart.test.ts as the fix landed it passes: restart refuses before the kill to type bash's quoting into a shell that is not bash.",
    tags: ["typescript", "vitest", "desk"],
    start: "4e6194b2503bc19441714582d50660f0897226c2",
    reference: "fda488c7ac2c33955ad0e322e337139c8625150e",
    check: { files: ["tests/desk_restart.test.ts"], run: [vitest("tests/desk_restart.test.ts")] },
  },
  {
    slug: "routine-output-order",
    title: "routine: list and the outputs trim go by run id, not run order",
    prompt:
      "`bercail routine list --json` shows the newest emitted run's findings, and each run keeps the last 10 outputs. A run's id is `<second>-<pid>`, with the microseconds after the pid on bash 5. Two emitted runs in one second whose pids straddle a wrap, or grow a digit, sort backwards by name. The Routines panel then shows an older run's findings as the latest, and the trim can delete the newest output. Both should go by the order the runs emitted in. Cover it with tests.",
    successCriteria:
      "tests/routine.bats as the fix landed it passes: list --json and the outputs trim follow the order runs emitted in across a pid wrap.",
    tags: ["bash", "bats", "routines"],
    start: "c25e98ea517cac645dd00c941f5fb5a42e5dc03b",
    reference: "aa6ee61c7c69534fa1d88427e76f6c9c1ba02695",
    check: { files: ["tests/routine.bats"], run: [bats("tests/routine.bats")] },
  },
  {
    slug: "guard-hidden-force-push",
    title: "guard: a force push hidden behind git -C $( ) or bash -o is allowed",
    prompt:
      "The guard's `decideBash` allows a force push hidden behind a substitution in a word (`git -C $(pwd) push --force origin f`) or behind a shell option's value (`bash -euo pipefail -c 'git push --force origin f'`). The guard should block both. Cover it with tests.",
    successCriteria:
      "tests/pi_guard.test.ts as the fix landed it passes: the guard blocks a force push behind git -C $(...) and behind bash -o pipefail -c.",
    tags: ["typescript", "vitest", "guard", "high-stakes"],
    start: "e5ed399bbc6483b22f5a40b81dc9aa9bd0241c58",
    reference: "ebf114b5459fd06ac55e62ce0e22113c3d0ca940",
    check: { files: ["tests/pi_guard.test.ts"], run: [vitest("tests/pi_guard.test.ts")] },
  },
  {
    slug: "provider-billing-stop",
    title: "fallback: a Claude billing stop is read as a limit to wait out",
    prompt:
      "pi-claude-cli ends a turn with `Claude billing: ...` when a call was charged to usage credits, or when Anthropic wants to charge it there. Both messages mention a rate limit, so `classifyProviderError` reads them as `usage_limit`, and the fallback waits or switches models and goes on. The next call could then be charged too. A desk should stop on a billing stop instead; the fallback already stops the role on every reason but `usage_limit`. A plan limit such as `You've hit your 5-hour limit` must still read as `usage_limit`. Cover it with tests.",
    successCriteria:
      "tests/provider_errors.test.ts as the fix landed it passes: both pi-claude-cli billing messages read unknown_provider_error, and a plan limit still reads usage_limit.",
    tags: ["typescript", "vitest", "fallback"],
    start: "75152342304d5c079f6c715cbef59a5cf7b8c65c",
    reference: "e152787ec525c48f8e8f2ff2fe0a00f0b8c837a6",
    check: { files: ["tests/provider_errors.test.ts"], run: [vitest("tests/provider_errors.test.ts")] },
  },
  {
    slug: "board-slow-bd",
    title: "cleanup and the board lose jobs when a bd call is cut short under load",
    prompt:
      "A cleanup run at load 9 spent 33 of its 40 seconds on 15 job lookups: `bd show` took 1.1 to 1.4 s each, and 8 of the 14 calls were killed at the 2-second bound. The routine read a killed lookup as an unknown job, which it treats as not closed, so a closed job's worktree dropped out of that run and the next run sent it again as new. The board's `bd list` has the same bound, so under that load a repo's issues read UNKNOWN. The cleanup routine should keep a closed job's findings when a lookup is cut short, and the board should count a repo's issues with a slow `bd`. Cover it with tests that use a slow `bd`.",
    successCriteria:
      "The board test the fix added to tests/shep_context.bats passes: shep repos counts a repo's open issues when bd list takes 3 seconds.",
    tags: ["bash", "bats", "shep", "regression"],
    start: "1dcc3551556eddea6bc4ed04efcaca69db8c68ad",
    reference: "e68c2c8a84ca4eefd393df88334ff2c6e129b4cc",
    // Only the board test: the rest of the file tests features newer than the regression.
    check: {
      files: ["tests/shep_context.bats"],
      run: [bats("tests/shep_context.bats", "shep repos counts the open issues of a bd that takes 3 seconds")],
    },
    regression: {
      before: "bce616564e9a4c6aa4fc8b63b394186bd2f953e3",
      commit: "e0e270e5d0b1605fb832a6a3b82d50c289c72970",
      note: "moving bd calls behind one wrapper with a 2-second bound cut the board's bd list from 10 seconds",
    },
  },
]);
