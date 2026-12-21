// config.toml through Effect Schema (src/platform/config.ts): the keys it
// knows are bash's, doctor names the same problems, and a typed read keeps each
// key that fits its type.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { decode, knownKeys, problems, text } from "../src/platform/config.ts";
import { records } from "../src/platform/toml.ts";

const root = join(import.meta.dirname, "..");
// The comparison with bash's doctor_config needs bash, which Windows CI has none of.
const posixOnly = it.skipIf(process.platform === "win32");

const MESSY = [
  "[layout]",
  'review = "hunk"',
  "bogus = 1",
  "[git]",
  '"~/a" = "gh"',
  '"~/b" = "nope"',
  "c = false",
  "d = [1]",
  "[policy]",
  'push = "x"',
  '[policy."~/r"]',
  'push = "main"',
  "zzz = 2",
  "zzz = 3",
  "[policy.a.b]",
  'push = "main"',
  "[routine.x]",
  'run = "deps"',
  "what = 1",
  "[todo.basecamp]",
  'account = "1"',
  "[bad",
  "not a line",
  'k = """',
  "open",
  "",
].join("\n");

it("knows every key lib/config.sh's BERCAIL_CONFIG_KEYS lists, and no other", () => {
  const listed = /^BERCAIL_CONFIG_KEYS='([^']*)'/m.exec(readFileSync(join(root, "lib/config.sh"), "utf8"))![1]!;
  expect([...knownKeys].sort()).toEqual(listed.split(/\r?\n/).sort());
});

it("names unknown keys, [git] values that are no backend, and unread lines, once each", () => {
  expect(problems(records(MESSY))).toEqual([
    "unknown  [layout] bogus (nothing reads it)",
    'unknown  [git] "~/b" = nope (use gh, gt, origin, or entire)',
    "unknown  [git] c = null (use gh, gt, origin, or entire)",
    "unknown  [git] d = [1] (use gh, gt, origin, or entire)",
    "unknown  [policy] push (nothing reads it)",
    'unknown  [policy."~/r"] zzz (nothing reads it)',
    "unknown  [policy.a.b] push (nothing reads it)",
    "unknown  [routine.x] what (nothing reads it)",
    "unread  config.toml line 22: malformed table",
    "unread  config.toml line 23: not a key = value line",
    "unread  config.toml line 25: multi-line string for k never closes",
  ]);
});

posixOnly("names the same problems as bash's doctor_config", () => {
  const file = join(mkdtempSync(join(process.env.HOME!, "config-")), "config.toml");
  writeFileSync(file, MESSY);
  const bash = execFileSync(
    "bash",
    ["-c", 'source lib/common.sh; BERCAIL_USER_CONFIG="$1"; source lib/config.sh; doctor_config', "_", file],
    { cwd: root, encoding: "utf8" },
  );
  expect(
    problems(records(MESSY))
      .map((line) => `  ${line}\n`)
      .join(""),
  ).toBe(bash);
});

it("reads each key's last line when it fits the key's type, and leaves out what does not or nothing reads", () => {
  const config = decode(
    records(
      [
        "[layout]",
        'review = "tuicr"',
        'review = "hunk"',
        "auto_review = true",
        'auto_review = "yes"',
        "focus_follows_mouse = true",
        "focus_follows_mouse = maybe",
        "colour = 42",
        "[bstack]",
        "statechart = true",
        "[beads]",
        "dolt = true",
        "[shep]",
        "compact_at = 250000",
        "[git]",
        '"~/a" = "gh"',
        '"~/b" = "nope"',
        '[policy."~/r"]',
        "pr_draft = true",
        "[routine.daily]",
        'command = ["~/bin/x", "--json"]',
        "[todo.basecamp]",
        'account = "42"',
      ].join("\n"),
    ),
  );
  expect(config).toEqual({
    layout: { review: "hunk" },
    bstack: { statechart: true },
    beads: { dolt: true },
    shep: { compact_at: 250000 },
    git: { "~/a": "gh" },
    policy: { "~/r": { pr_draft: true } },
    routine: { daily: { command: ["~/bin/x", "--json"] } },
    todo: { basecamp: { account: "42" } },
  });
});

it("reads a key as text the way bash's toml_value does: the last line, whatever its type", () => {
  const all = records('[a]\ns = "x"\ns = "y"\nb = true\nn = 5\nl = ["p", 1]\nr = bare word\n');
  expect(["s", "b", "n", "l", "r", "none"].map((key) => text(all, ["a"], key))).toEqual([
    "y",
    "true",
    "5",
    '["p",1]',
    "bare word",
    undefined,
  ]);
});
