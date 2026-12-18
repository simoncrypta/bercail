// The compiled `shep brief`. No checkout, Herdr core or bd store:
// every child, including git and the cleanup preflight, is a stand-in.
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import { TestConsole } from "effect/testing";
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
      yield* brief(["app-1", "--budget=200"]);
      return (yield* TestConsole.logLines).join("\n");
    }),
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
