// routineEntries (src/routines.ts): each [routine.<name>] of config.toml and
// what is wrong with it, on every platform; on POSIX, held to lib/routine.sh's
// routine_entries line for line.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { json } from "../src/platform/config.ts";
import { records } from "../src/platform/toml.ts";
import type { RoutineEntry } from "../src/routines.ts";
import { COMPILED_QUERIES, ROUTINE_BUILTINS, routineEntries } from "../src/routines.ts";

const ROOT = join(import.meta.dirname, "..");
// bash and jq are not on the Windows CI job.
const posixOnly = it.skipIf(process.platform === "win32");

const entries = (text: string) => routineEntries(records(text));
// An entry as jq -c prints it: a number as written, a key that is not there as null.
const line = (entry: RoutineEntry) =>
  `{${Object.entries(entry)
    .map(([key, value]) => `${JSON.stringify(key)}:${value === null ? "null" : json(value)}`)
    .join(",")}}\n`;

it("reads each routine in the order the file first names it, with what is wrong with it and the issues defaults", () => {
  const text = [
    "[routine.9]",
    'command = ["~/bin/check", "--json"]',
    'at = "Mon 08:00"',
    "[routine.issues]",
    'run = "issues"',
    "[routine.10]",
    'run = "nope"',
    'every = "0h"',
    'label = "x"',
    "[routine.issues]",
    'every = "4h"',
  ].join("\n");
  expect(entries(text)).toEqual([
    { name: "9", run: null, command: ["~/bin/check", "--json"], at: "Mon 08:00", every: null, errors: [] },
    {
      name: "issues",
      run: "issues",
      command: null,
      at: null,
      every: "4h",
      errors: [],
      repo: "~/Work/bercail",
      label: "routine",
      source: "beads",
      source_command: null,
    },
    {
      name: "10",
      run: "nope",
      command: null,
      at: null,
      every: "0h",
      errors: [
        "no built-in nope (lib/routine/<name>.sh)",
        'label is read only with run = "issues"',
        "every must be <n>m, <n>h or <n>d, at least 1m, not 0h",
      ],
    },
  ]);
});

it("carries lib/routine/'s built-ins and the compiled ones, each in one place", () => {
  const names = readdirSync(join(ROOT, "lib/routine")).filter((name) => name.endsWith(".sh"));
  expect(ROUTINE_BUILTINS).toEqual([...names.map((name) => name.slice(0, -3)), ...COMPILED_QUERIES].sort());
});

// Not in the table below: jq before 1.7 rounds a number past 2^53, which the
// reader keeps as written.
it("a number past 2^53 stays as written, in the entry and in its error", () => {
  const [entry] = entries('[routine.big]\nrun = "deps"\nevery = 12345678901234567890\n');
  expect(entry?.every).toBe(12_345_678_901_234_567_890n);
  expect(entry?.errors).toEqual(["every must be <n>m, <n>h or <n>d, at least 1m, not 12345678901234567890"]);
});

// [routine.NAME] with LINES under it.
const routine = (name: string, ...lines: ReadonlyArray<string>) => `[routine.${name}]\n${lines.join("\n")}\n`;
const hourly = 'every = "1h"';
const deps = 'run = "deps"';
const issues = 'run = "issues"';
const night = 'run = "night"';
const budgetModes =
  routine("defaults", night, hourly) +
  routine("blocking", night, hourly, 'review_budget_mode = "blocking"') +
  routine("advisory", night, hourly, 'review_budget_mode = "advisory"') +
  routine("unknown", night, hourly, 'review_budget_mode = "off"') +
  routine("no", night, hourly, "review_budget_mode = false") +
  routine("issues", issues, hourly, 'review_budget_mode = "advisory"') +
  routine("command", 'command = ["x"]', hourly, 'review_budget_mode = "blocking"');

it("only night reads review_budget_mode, defaulting to blocking only when omitted", () => {
  const invalid = "review_budget_mode must be blocking or advisory, not ";
  const misplaced = 'review_budget_mode is read only with run = "night"';
  expect(entries(budgetModes).map(({ review_budget_mode, errors }) => [review_budget_mode, errors])).toEqual([
    ["blocking", []],
    ["blocking", []],
    ["advisory", []],
    ["off", [`${invalid}off`]],
    [null, [`${invalid}null`]],
    [undefined, [misplaced]],
    [undefined, [misplaced]],
  ]);
});

// One row per kind of entry routine_entries' jq program tells apart.
const PARITY: ReadonlyArray<readonly [string, string]> = [
  [
    "what it runs: both, neither, each built-in, one there is none of, a run that is no string",
    routine("both", deps, 'command = ["x"]', hourly) +
      routine("neither", hourly) +
      ROUTINE_BUILTINS.map((name) => routine(name, `run = "${name}"`, hourly)).join("") +
      routine("nope", 'run = "nope"', hourly) +
      routine("upper", 'run = "Deps"', hourly) +
      routine("number", "run = 3", hourly) +
      routine("list", 'run = ["deps"]', hourly) +
      routine("yes", "run = true", hourly) +
      routine("no", "run = false", hourly) +
      routine("del", 'run = ["a\u007fb", "é"]', hourly),
  ],
  [
    "a command: a list of strings, and what is none",
    routine("ok", 'command = ["~/bin/check", "--json"]', hourly) +
      routine("one", "command = ['x']", hourly) +
      routine("text", 'command = "x"', hourly) +
      routine("empty", "command = []", hourly) +
      routine("mixed", 'command = ["x", 1]', hourly) +
      routine("no", "command = false", hourly) +
      routine("nested", 'command = [["x"]]', hourly),
  ],
  [
    "issues: its defaults, and each key as written",
    routine("defaults", issues, hourly) +
      routine("written", issues, hourly, 'repo = "~/Work/x"', 'label = "todo"', 'source = "beads"') +
      routine("command", issues, hourly, 'source = "command"', 'source_command = ["~/bin/issues", "--json"]'),
  ],
  [
    "issues: a source that is neither, and a source_command missing, wrong or with no command source",
    routine("github", issues, hourly, 'source = "github"') +
      routine("number", issues, hourly, "source = 3") +
      routine("no", issues, hourly, "source = false", 'source_command = ["x"]') +
      routine("list", issues, hourly, 'source = ["command"]') +
      routine("needs", issues, hourly, 'source = "command"') +
      routine("text", issues, hourly, 'source = "command"', 'source_command = "x"') +
      routine("empty", issues, hourly, 'source = "command"', "source_command = []") +
      routine("numbers", issues, hourly, 'source = "command"', "source_command = [1]") +
      routine("unread", issues, hourly, 'source_command = ["x"]') +
      routine("beads", issues, hourly, 'source = "beads"', 'source_command = ["x"]'),
  ],
  [
    "issues: a repo and a label of the wrong type, or empty",
    routine("empty", issues, hourly, 'repo = ""', 'label = ""') +
      routine("typed", issues, hourly, "repo = 1", 'label = ["x"]') +
      routine("no", issues, hourly, "repo = false", "label = false") +
      routine("raw", issues, hourly, "repo = ~/Work/x", "label = todo"),
  ],
  [
    "night: its repo's default, a repo as written or of the wrong type, and the issues keys it does not read",
    routine("defaults", 'run = "night"', hourly) +
      routine("written", 'run = "night"', hourly, 'repo = "~/Work/x"') +
      routine("typed", 'run = "night"', hourly, "repo = 1") +
      routine("empty", 'run = "night"', hourly, 'repo = ""') +
      routine("issues", 'run = "night"', hourly, 'label = "x"', 'source = "beads"', 'source_command = ["x"]'),
  ],
  [
    "night: its hours, all or two different hours, and hours on another routine",
    ["all", "22-08", "09-17", "00-23", "22-08\\n"]
      .map((hours, i) => routine(`ok-${i}`, 'run = "night"', hourly, `hours = "${hours}"`))
      .join("") +
      ["22-22", "22-22\\n", "24-08", "8-17", "22-8", "22:00-08:00", "22-08 ", "ALL", "x22-08", ""]
        .map((hours, i) => routine(`bad-${i}`, 'run = "night"', hourly, `hours = "${hours}"`))
        .join("") +
      routine("number", 'run = "night"', hourly, "hours = 22") +
      routine("no", 'run = "night"', hourly, "hours = false") +
      routine("issues", issues, hourly, 'hours = "all"') +
      routine("command", 'command = ["x"]', hourly, 'hours = "all"'),
  ],
  ["night: review_budget_mode defaults, valid and invalid values, and other routines", budgetModes],
  [
    "the issues keys on another routine, named in jq's order whatever the file's",
    routine("built-in", deps, hourly, 'source_command = ["x"]', 'source = "command"', 'label = "x"', 'repo = "x"') +
      routine("command", 'command = ["x"]', hourly, "label = false", 'source = "beads"') +
      routine("neither", 'repo = "x"'),
  ],
  [
    "when it runs: both, neither, and an at that is a time, with a day or not",
    routine("both", deps, 'at = "08:00"', hourly) +
      routine("neither", deps) +
      routine("first", deps, 'at = "00:00"') +
      routine("last", deps, 'at = "23:59"') +
      routine("day", deps, 'at = "Sun 19:05"') +
      ["8:00", "24:00", "08:60", "Mon  08:00", "mon 08:00", "Mon 08:00 ", " 08:00", "Monday 08:00", ""]
        .map((at, i) => routine(`bad-${i}`, deps, `at = "${at}"`))
        .join("") +
      routine("number", deps, "at = 800") +
      routine("list", deps, 'at = ["08:00"]') +
      routine("none", deps, "at = []") +
      routine("yes", deps, "at = true"),
  ],
  [
    "when it runs: an every of minutes, hours or days, at least one",
    ["1h", "30d", "100h", "1m", "30m"].map((every, i) => routine(`ok-${i}`, deps, `every = "${every}"`)).join("") +
      ["0h", "0m", "01h", "1s", "h", "1M", "1H", "1h30", "-1h", "1 h", ""]
        .map((every, i) => routine(`bad-${i}`, deps, `every = "${every}"`))
        .join("") +
      routine("number", deps, "every = 2") +
      routine("list", deps, 'every = ["1h"]'),
  ],
  [
    "a false is a key with no value: at = false is there, and null",
    routine("at", deps, "at = false") +
      routine("every", deps, "every = false") +
      routine("both", deps, "at = false", hourly) +
      routine("run", "run = false", 'command = ["x"]', hourly),
  ],
  [
    "a line break: only one that ends the value still matches",
    routine("ends", deps, 'at = "08:00\\n"') +
      routine("multi", deps, 'every = """', "1h", '"""') +
      routine("twice", deps, 'at = "08:00\\n\\n"') +
      routine("before", deps, 'at = "x\\n08:00"') +
      routine("after", deps, 'every = "1h\\nx"') +
      routine("cr", deps, 'at = "08:00\\r"') +
      routine('"ends\\n"', deps, hourly) +
      routine('"two\\nlines"', deps, hourly) +
      routine('"\\nstarts"', deps, hourly),
  ],
  [
    "a name: letters, digits, - and _, a letter or digit first, at most 64",
    routine('"bad name"', deps, hourly) +
      routine("a".repeat(64), deps, hourly) +
      routine("a".repeat(65), deps, hourly) +
      routine("-x", deps, hourly) +
      routine("_x", deps, hourly) +
      routine("x_-", deps, hourly) +
      routine('"é"', deps, hourly) +
      routine('""', deps, hourly) +
      routine('"a.b"', deps, hourly) +
      // Its other errors are not named, and the issues keys still are.
      routine('"no way"', issues, 'command = "x"', "repo = 1"),
  ],
  [
    "a key written twice: its last line is its value",
    routine("fixed", 'run = "nope"', deps, 'every = "0h"', hourly) +
      routine("broken", deps, 'run = "nope"', hourly, 'every = "0h"') +
      routine("unset", deps, 'at = "08:00"', "at = false") +
      routine("raw", deps, hourly, "every = 1.5"),
  ],
  [
    "several routines, a name of digits not first, a table written again where it first was",
    ["zeta", "10", "9", "alpha", "b", "a", "0", "c", "d", "e", "f", "g"].map((name) => routine(name, deps)).join("") +
      routine("zeta", hourly) +
      routine("9", 'at = "08:00"') +
      routine("new", deps, hourly),
  ],
  [
    "a value outside the subset is its text as written",
    routine("bare", "run = deps", "every = 1h") +
      routine("time", deps, "at = 08:00") +
      routine("float", deps, "every = 1.5") +
      routine("date", deps, "at = 2026-01-01") +
      routine("comment", deps, "every = 1h # hourly"),
  ],
  [
    "-0 prints as written",
    routine("zero", deps, "at = -0") + routine("run", "run = -0", hourly) + routine("list", deps, "at = [1, -0]"),
  ],
  [
    "what is no routine's key: another table, [routine] itself, a deeper one, a line it cannot read",
    `top = 1\n[routine]\nrun = "deps"\n[other.x]\n${deps}\n[routine.a.b]\n${deps}\n` +
      routine("a", deps, "oops", hourly) +
      `[routine.broken\n${deps}\n` +
      routine("b", deps, 'at = "08:00" # early'),
  ],
  ["a control character in a value", routine("del", deps, 'at = "\u007f\u0001"') + routine("tab", 'run = "de\tps"')],
];

// lib/routine.sh's routine_entries on each file, a record separator after each.
const BASH_ENTRIES =
  'set -eo pipefail; source lib/routine.sh; for BERCAIL_USER_CONFIG in "$@"; do routine_entries; printf "\\036"; done';

posixOnly("the entries are bash's routine_entries, line for line", () => {
  const dir = mkdtempSync(join(process.env.HOME!, "routines-"));
  const files = PARITY.map(([, text], i) => {
    const file = join(dir, `${i}.toml`);
    writeFileSync(file, text);
    return file;
  });
  // Only what a run needs: never the desk's HC_*, BERCAIL_*, the real HOME, or a tool's shim.
  const bin = join(dir, "bin");
  const linked = spawnSync("sh", ["-c", '. tests/tool_path.sh && tool_path "$1" bash jq awk cat dirname', "_", bin], {
    cwd: ROOT,
  });
  expect(linked.status).toBe(0);
  const env = { PATH: bin, HOME: dir, TMPDIR: dir, LC_ALL: "C.UTF-8" };
  const bash = spawnSync("bash", ["-c", BASH_ENTRIES, "_", ...files], { cwd: ROOT, env, encoding: "utf8" });
  expect([bash.stderr, bash.status]).toEqual(["", 0]);
  const theirs = bash.stdout.split("\u001e");
  for (const [i, [name, text]] of PARITY.entries()) {
    const ours = entries(text).map(line).join("");
    expect(ours, name).not.toBe("");
    expect(ours, name).toBe(theirs[i]);
  }
});
