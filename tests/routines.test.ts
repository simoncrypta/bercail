// routineEntries (src/routines.ts): each [routine.<name>] of config.toml and
// what is wrong with it, on every platform.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { records } from "../src/platform/toml.ts";
import { COMPILED_QUERIES, ROUTINE_BUILTINS, routineEntries } from "../src/routines.ts";

const ROOT = join(import.meta.dirname, "..");
const entries = (text: string) => routineEntries(records(text));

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

it("a number past 2^53 stays as written, in the entry and in its error", () => {
  const [entry] = entries('[routine.big]\nrun = "deps"\nevery = 12345678901234567890\n');
  expect(entry?.every).toBe(12_345_678_901_234_567_890n);
  expect(entry?.errors).toEqual(["every must be <n>m, <n>h or <n>d, at least 1m, not 12345678901234567890"]);
});

// [routine.NAME] with LINES under it.
const routine = (name: string, ...lines: ReadonlyArray<string>) => `[routine.${name}]\n${lines.join("\n")}\n`;
const hourly = 'every = "1h"';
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
