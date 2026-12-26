// config.toml through Effect Schema (src/platform/config.ts): doctor names the
// keys it does not know, and a typed read keeps each key that fits its type.
import { expect, it } from "@effect/vitest";
import { decode, problems, text } from "../src/platform/config.ts";
import { records } from "../src/platform/toml.ts";

const BASECAMP = ["[todo.basecamp]", 'account = "1"', 'project = "2"', 'todolist = "3"'];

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
  ...BASECAMP,
  "[bad",
  "not a line",
  'k = """',
  "open",
  "",
].join("\n");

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
    "unknown  [todo.basecamp] account (nothing reads it)",
    "unknown  [todo.basecamp] project (nothing reads it)",
    "unknown  [todo.basecamp] todolist (nothing reads it)",
    "unread  config.toml line 24: malformed table",
    "unread  config.toml line 25: not a key = value line",
    "unread  config.toml line 27: multi-line string for k never closes",
  ]);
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
        "[todo]",
        'backend = "basecamp"',
        ...BASECAMP,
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
    todo: { backend: "basecamp" },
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
