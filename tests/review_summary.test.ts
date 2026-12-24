// The start of a review-pr stack summary (src/reviewSummary.ts), as a pass, a gather and
// ui ask for it. setsid logs what it would start, and no case may call any other tool of
// the review: hc, the Herdr app, Pi, gh, gt, origin or tuicr.
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { summaryInput } from "../src/reviewSummary.ts";
import { native } from "./parity_harness.ts";
import { blob, pr, reply, sha, summary } from "./review_pr_fixture.ts";
import { isolate, ROOT, writeJson } from "./shell.ts";

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, stub, run, needCompiled } = shell;
  needCompiled(ctx);
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  for (const cli of ["hc", "herdr-app", "gh", "origin", "gt", "pi", "tuicr"])
    stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  onTestFinished(() => expect(read(join(dir, "calls"))).toBe(""));
  const stack = join(dir, "stack 7");
  const card = join(stack, "pr-7", sha);
  mkdirSync(card, { recursive: true });
  writeJson(join(stack, "stack.json"), { owner: "acme", repo: "widgets", root: 7, current: 7, prs: [pr] });
  writeJson(join(card, "run.json"), { status: "ready" });
  writeJson(join(card, "review.json"), reply);
  stub(
    "setsid",
    `[ -z "$BERCAIL_ROOT" ] || echo "BERCAIL_ROOT is set"; echo "$*" >>"${dir}/spawned"; echo err >&2; cat`,
  );
  const script = `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review.sh"; BERCAIL_SELF="\${SELF:-/x/a bercail}"
    R_STACK="$1"; _review_spawn_summary; echo went on`;
  return {
    ...shell,
    stack,
    card,
    read,
    argv: ["bash", "-c", script, "review", stack],
    spawn: (env = {}) => run(["bash", "-c", script, "review", stack], { input: "typed", env }),
    spawned: () => read(join(dir, "spawned")),
    asked: `-f /x/a bercail review-pr summarize --stack ${stack}\n`,
  };
};
const wentOn = { status: 0, output: "went on\n" };

it("starts a summary off the terminal, its output in summary.log, when every card is ready and none has these cards", async (ctx) => {
  const { spawn, spawned, asked, stack, card, read } = setup(ctx);
  expect([spawn(), spawned(), read(join(stack, "summary.log"))]).toEqual([wentOn, asked, "err\n"]);
  const fingerprint = blob(String(await native(summaryInput(stack))));
  const save = (value: object) => writeJson(join(stack, "stack-summary.json"), { ...summary, fingerprint, ...value });
  save({ status: "ready" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked]);
  // One that failed, or is for other cards, does not count.
  save({ status: "failed" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked.repeat(2)]);
  save({ status: "ready" });
  writeJson(join(card, "review.json"), { ...reply, why: "Another reason" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked.repeat(3)]);
});

it("starts none while a card is not ready or the stack cannot be read", (ctx) => {
  const { spawn, spawned, stack, card } = setup(ctx);
  writeJson(join(card, "run.json"), { status: "blocked" });
  expect(spawn()).toEqual(wentOn);
  writeFileSync(join(stack, "stack.json"), "{");
  expect([spawn(), spawned(), existsSync(join(stack, "summary.log"))]).toEqual([wentOn, "", false]);
});

it("starts one without setsid, and when git cannot say whether the last is for these cards", async (ctx) => {
  const { dir, run, stub, spawn, spawned, asked, stack } = setup(ctx);
  stub("git", "exit 128");
  expect([spawn(), spawned()]).toEqual([wentOn, asked]);
  const only = join(dir, "only");
  const tools = "bash sh jq git node env cat dirname basename sleep nohup readlink";
  run(["bash", "-c", `. "${ROOT}/tests/tool_path.sh" && PATH="${process.env.PATH}" tool_path "${only}" ${tools}`]);
  const self = join(dir, "bercail");
  writeFileSync(self, `#!/bin/sh\nsleep 0.3; echo "$*"; readlink /proc/self/fd/0\n`, { mode: 0o755 });
  expect(spawn({ PATH: only, SELF: self })).toEqual(wentOn);
  const log = () => readFileSync(join(stack, "summary.log"), "utf8");
  for (let i = 0; i < 200 && !log().includes("null"); i++) await sleep(25);
  expect(log()).toBe(`review-pr summarize --stack ${stack}\n/dev/null\n`);
});

it("a start that fails stops the caller", (ctx) => {
  const { stub, spawn } = setup(ctx);
  stub("setsid", "exit 7");
  expect(spawn()).toEqual({ status: 1, output: "" });
});

it("a Ctrl-C does not reach the check of a pass in the background", async (ctx) => {
  const { dir, start, stub, argv, spawned, asked } = setup(ctx);
  stub("git", `: >"${dir}/hashing"; sleep 0.7; echo x`);
  const caller = start(["bash", "-c", '"$@" & trap : INT; wait || wait', "caller", ...argv]);
  for (let i = 0; i < 400 && !existsSync(join(dir, "hashing")); i++) await sleep(25);
  const ended = once(caller, "exit");
  process.kill(-caller.pid!, "SIGINT");
  expect([await ended, spawned()]).toEqual([[0, null], asked]);
});
