// The compiled `shep brief`. No checkout, Herdr core or bd store:
// every child, including git and the cleanup preflight, is a stand-in.
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { brief } from "../src/shep/brief.ts";
import { nativeRan } from "./parity_harness.ts";

let handoffs = "";
let checkout = "";

beforeEach(() => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "shep-brief-")));
  for (const name of Object.keys(process.env)) {
    if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_|GIT_|ENTIRE_|BASH_ENV)/.test(name)) {
      vi.stubEnv(name, undefined);
    }
  }
  vi.stubEnv("HOME", home);
  for (const name of [
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
    "TMPDIR",
  ]) {
    vi.stubEnv(name, home);
  }
  const bin = join(home, "bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin);
  vi.stubEnv("BERCAIL_SELF", join(bin, "bercail"));
  const fake = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  checkout = join(home, "fix");
  mkdirSync(checkout);
  mkdirSync(join(home, "app"));
  mkdirSync(join(home, "bercail"));
  handoffs = join(home, "bercail", "handoffs.jsonl");
  writeFileSync(
    handoffs,
    JSON.stringify({ path: checkout, issue: "app-1", desk: "t1", space: "s1", branch: "fix" }) + "\n",
  );
  fake(
    "git",
    `
[ "$1" != -C ] || shift 2
case "$*" in
  'worktree list --porcelain') echo "worktree $HOME/app" ;;
  'symbolic-ref -q --short HEAD') echo fix ;;
  'symbolic-ref --quiet refs/remotes/origin/HEAD') echo refs/remotes/origin/main ;;
  'remote get-url origin'|'merge-base --is-ancestor HEAD refs/remotes/origin/main') exit 0 ;;
  *) exit 1 ;;
esac`,
  );
  fake("bercail", '[ "$*" = "cleanup --check $HOME/fix" ]');
  fake(
    "hc",
    `
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live"}]}' ;;
  get) echo '{"address":"t1","cwd":"'"$HOME"'/fix","turn":1,"status":{"state":"idle"},"labels":{"bercail.issue":"app-1","bercail.space":"s1"}}' ;;
  *) exit 1 ;;
esac`,
  );
  fake(
    "bd",
    `
[ "$PWD" = "$HOME/app" ] || exit 1
case "$*" in
  'show app-1 --json') echo '{"id":"app-1","title":"Inventory","status":"open"}' ;;
  'comments app-1 --json') printf '%s\\n' "$COMMENTS" ;;
  'blocked --flags --json') read -r id && [ "$id" = app-1 ] && echo '[{"id":"app-1","is_blocked":false}]' ;;
  *) exit 1 ;;
esac`,
  );
  return () => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  };
});

const run = async (comments: ReadonlyArray<unknown>) => {
  const { value, stderr } = await nativeRan(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-10T11:35:00Z"));
      yield* brief(["app-1", "--budget=200"]);
      return (yield* TestConsole.logLines).join("\n");
    }).pipe(Effect.provide(TestClock.layer())),
    { COMMENTS: JSON.stringify(comments) },
  );
  expect(stderr).toBe("");
  return value;
};

it("cuts the desk's report by Unicode characters and keeps its original position before a todo", async () => {
  const head = "📦".repeat(133);
  const tail = "Z".repeat(67);
  const out = await run([
    { author: "desk t1", text: `${head}xyz${tail}\n` },
    { author: "desk t1", text: "bercail todo: ask\nSimon" },
  ]);
  expect(out).toBe(`app-1: Inventory
open · repo ~/app
desk t1 idle · turn 1 · space s1 · branch fix · worktree ~/fix
todo: ask Simon
latest report: comment 1 of 2, desk t1 at ? (204 characters):
${head}
[… 3 characters cut; the whole comment: bd comments app-1]
${tail}`);
});

it("shows the newest desk progress once, with its original position, author and age", async () => {
  const out = await run([
    { author: "desk t1", created_at: "2026-11-10T10:00:00Z", text: "Started." },
    { author: "desk t1", created_at: "2026-11-10T11:30:00Z", text: "Progress: 2/3 — Waiting for CI\nTests passed." },
    { author: "desk t1", created_at: "2026-11-10T12:15:00+01:00", text: "Progress: 1/3 — Testing" },
    { author: "builder t2", created_at: "2026-11-10T11:31:00Z", text: "Progress: 3/3 — Done" },
    { author: "Simon", created_at: "2026-11-10T11:32:00Z", text: "Any news?" },
  ]);
  expect(out).toBe(`app-1: Inventory
open · repo ~/app
desk t1 idle · turn 1 · space s1 · branch fix · worktree ~/fix
latest report: comment 2 of 5, desk t1 at 2026-11-10 11:30 (44 characters):
Progress: 2/3 — Waiting for CI (5 min ago)
Tests passed.`);
});

it("does not charge the age of an autopilot desk's progress against the report budget", async () => {
  const status = "Progress: 3/3 — CI passed";
  const details = "x".repeat(200 - status.length - 1);
  const out = await run([
    { author: "autopilot t1", created_at: "2026-11-10T11:32:00Z", text: `${status}\n${details}` },
  ]);
  expect(out).toContain(`autopilot t1 at 2026-11-10 11:32 (200 characters):\n${status} (3 min ago)\n${details}`);
});

it("keeps the later plain report on a tie and withholds the check for a newer ask", async () => {
  const out = await run([
    { author: "shep", created_at: "2026-11-10T11:31:00Z", text: "Check the archive too." },
    { author: "desk t1", created_at: "2026-11-10T11:30:00Z", text: "Progress: 1/2 — Testing" },
    { author: "desk t1", created_at: "2026-11-10T11:30:00Z", text: "Counted." },
  ]);
  expect(out).not.toContain("report check:");
  expect(out).toMatch(/latest report: comment 3 of 3, desk t1 at 2026-11-10 11:30 \(8 characters\):\nCounted\.$/);
});

it.each([
  ["desk t1", undefined, "Progress: 2/3 — Testing"],
  ["desk t1", "unknown", "Progress: 2/3 — Testing"],
  ["desk t1", "2026-11-10T11:30:00Z", "Progress: 0/3 — Testing"],
  ["desk t1", "2026-11-10T11:30:00Z", "Progress: 4/3 — Testing"],
  ["desk t1", "2026-11-10T11:30:00Z", "Progress: 2/3 —   \nTests passed."],
  ["desk t1", "2026-11-10T11:30:00Z", "Example:\nProgress: 2/3 — Testing"],
  ["Simon", "2026-11-10T11:30:00Z", "Progress: 2/3 — Testing"],
])("leaves text alone without dated desk progress: %s at %s, %s", async (author, created_at, text) => {
  const out = await run([{ author, created_at, text }]);
  expect(out.endsWith(`characters):\n${text}`)).toBe(true);
});

it("an array containing the desk's name is not its signature", async () => {
  const { value } = await nativeRan(
    Effect.gen(function* () {
      const result = yield* Effect.result(brief(["app-1"]));
      return { result: result._tag, output: yield* TestConsole.logLines };
    }),
    { COMMENTS: JSON.stringify([{ author: ["desk t1"], text: "Counted." }]) },
  );
  expect(value).toEqual({ result: "Failure", output: [] });
});

it("a later handoff without an issue invalidates the report check, not the report", async () => {
  const comments = [{ author: "desk t1", text: "Counted." }];
  const first = await run(comments);
  appendFileSync(handoffs, JSON.stringify({ path: checkout, desk: "t2" }) + "\n");
  const reused = await run(comments);
  expect(first).toContain("report check: HEAD on main · cleanup --check passed");
  expect(reused).not.toContain("report check:");
  expect(reused).toContain("Counted.");
});
