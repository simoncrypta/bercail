import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { handoff, spawn } from "./handoff.ts";

const session = "11111111-2222-4333-8444-555555555555";
const safety = "content was flagged for possible cybersecurity risk";
const read = (path: string) => readFileSync(path, "utf8");

function headless(ctx: TestContext) {
  const shell = handoff(ctx);
  const { dir, home, script } = shell;
  const state = join(dir, ".bercail");
  const file = join(state, "handoff-result.json");
  const calls = join(home, "provider-calls");
  const result = () => JSON.parse(read(file));
  function blocked(resume = "", dry = "0") {
    const run = script('handoff_run_headless bstack "$PWD" example-237 "$1" "$2"', resume, dry);
    expect(run.status, run.output).toBe(1);
    expect(existsSync(calls)).toBe(false);
    return run.output;
  }
  return { ...shell, state, file, result, blocked };
}

it("a partial Pi profile blocks before execution and tells the person to update", (ctx) => {
  const { script, helper } = handoff(ctx);
  unlinkSync(helper);
  const result = script('handoff_pi_prepare || { echo "$HANDOFF_PI_BLOCK"; exit 1; }');
  expect(result).toEqual({ status: 1, output: "Pi provider-error helper is missing. Run bercail update.\n" });
});

it("an unavailable TypeScript runtime blocks before making any provider request", (ctx) => {
  const { stub, blocked, result } = headless(ctx);
  stub("node", "exit 1");
  blocked();
  expect(result()).toMatchObject({
    status: "blocked",
    summary: expect.stringContaining("Node.js with built-in TypeScript support"),
  });
});

it("a bercail that cannot read the log of a run blocks before making any provider request", (ctx) => {
  const { stub, blocked, result } = headless(ctx);
  stub("bercail", "exit 2");
  blocked();
  expect(result()).toMatchObject({
    status: "blocked",
    issue: "example-237",
    summary: expect.stringContaining("bercail job log does not run"),
  });
});

// Each breaks once Pi has run, past the checks before it.
it.for([
  ["the log is gone", 'rm "$PWD/.bercail/start.log"'],
  ["bercail does not read it", `printf '#!/bin/sh\\nexit 1\\n' >"$PWD/bin/bercail"`],
  ["bercail answers with no JSON", `printf '#!/bin/sh\\necho oops\\n' >"$PWD/bin/bercail"`],
  ["its provider error does not read", 'rm "$HANDOFF_PI_PROFILE/extensions/provider-error.ts"'],
])("a run is failed, not the ready its agent wrote, when %s", ([, breaks], ctx) => {
  const { stub, script, result } = headless(ctx);
  stub("pi", `echo '${JSON.stringify(ready("all good", "proof.txt"))}' >"$BERCAIL_RESULT_PATH"\n${breaks}`);
  const run = script('handoff_run_headless bstack "$PWD" example-237 "" 0');
  expect(run.status, run.output).toBe(1);
  expect(result()).toMatchObject({ status: "failed", summary: "all good" });
});

// Every process in the terminal's group gets the Ctrl-C, and bercail turns its own into exit 130.
function interrupted(ctx: TestContext, log: string) {
  const { dir, stub, run, file } = headless(ctx);
  const written = `${JSON.stringify(ready("all good", "proof.txt"))}\n`;
  stub(
    "bercail",
    `case "$*" in "job log "*${log}) trap 'exit 130' INT; kill -INT 0; sleep 5 ;; "job log "*) ;; *) exit 1 ;; esac`,
  );
  stub("pi", `printf '%s' '${written}' >"$BERCAIL_RESULT_PATH"`);
  const spawned = [spawn, "--stage", "bstack", "--issue", "example-237", "--worktree", dir];
  const ended = run(["bash", "-c", 'setsid --wait "$@"; exit $?', "ctrl-c", ...spawned], { cwd: dir });
  expect(ended.status, ended.output).toBe(130);
  return { file, written };
}

it("a Ctrl-C in the check before the run ends the handoff with no result", (ctx) => {
  expect(existsSync(interrupted(ctx, "/dev/null").file)).toBe(false);
});

it("a Ctrl-C while the log is read ends the handoff, and leaves the agent's result as it wrote it", (ctx) => {
  const { file, written } = interrupted(ctx, "/start.log");
  expect(read(file)).toBe(written);
});

function ready(summary: string, evidence: string) {
  return {
    status: "ready",
    summary,
    candidate: "old-tree",
    verification: [{ kind: "test", command: "offline test", exit_code: 0, evidence, candidate: "old-tree" }],
  };
}

function prior(ctx: TestContext, review = false) {
  const shell = headless(ctx);
  const { state, file } = shell;
  mkdirSync(state);
  const log = "earlier candidate log\n";
  const data = review
    ? ready("old candidate review", "proof.txt")
    : {
        ...ready("earlier candidate evidence", "start.log"),
        provider_error: { evidence: { source: "start.log", event_index: 1 } },
      };
  const original = `${JSON.stringify(data)}\n`;
  writeFileSync(file, original);
  writeFileSync(join(state, "start.log"), log);
  function preserved(path: string) {
    expect(path).toBeTypeOf("string");
    const snapshot = read(path);
    expect(snapshot).toBe(original);
    const source = review ? "start.log" : JSON.parse(snapshot).provider_error.evidence.source;
    expect(read(join(dirname(path), source))).toBe(log);
  }
  return { ...shell, preserved };
}

function preflight(ctx: TestContext, missing: "helper" | "runtime") {
  const { helper, stub, blocked, result, preserved } = prior(ctx);
  if (missing === "helper") unlinkSync(helper);
  else stub("node", "exit 1");
  blocked(session);
  const data = result();
  expect(data.status).toBe("blocked");
  expect(data).not.toHaveProperty("verification");
  preserved(data.prior_result);
}

it("a resumed missing-helper preflight preserves the prior result and its adjacent log", (ctx) => {
  preflight(ctx, "helper");
});

it("a resumed incompatible-runtime preflight preserves the prior result and its adjacent log", (ctx) => {
  preflight(ctx, "runtime");
});

it("a blocked preflight dry-run leaves the prior result and log untouched without history writes", (ctx) => {
  const { stub, blocked, file, state, preserved } = prior(ctx);
  stub("node", "exit 1");
  expect(blocked(session, "1")).toContain("Node.js with built-in TypeScript support");
  preserved(file);
  expect(existsSync(join(state, "handoff-history"))).toBe(false);
});

it("the log names the plan's limit, whatever provider error the run's own result holds", (ctx) => {
  const { stub, blocked, result } = headless(ctx);
  stub(
    "pi",
    `printf '{"status":"ready","summary":"ok","provider_error":{"session_id":"%s","reason":"unknown_provider_error"}}' "$BERCAIL_SESSION_ID" >"$BERCAIL_RESULT_PATH"
    echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"You have hit your ChatGPT usage limit"}}'`,
  );
  blocked();
  expect(result()).toMatchObject({
    status: "failed",
    reason: "usage-limit",
    provider_error: { reason: "unknown_provider_error" },
  });
});

const incomplete = { status: "blocked", reason: "provider_safety_block", completion: "incomplete" };

it("headless safety leaves a prewritten ready review incomplete and preserves candidate evidence", (ctx) => {
  const { dir, env, stub, blocked, result, file } = headless(ctx);
  const evidence = join(dir, "proof-old-tree.txt");
  writeFileSync(evidence, "completed evidence for old-tree\n");
  // A native retry succeeds after the block. It must not count as approval.
  stub(
    "pi",
    `echo '${JSON.stringify(ready("earlier review approved", "proof-old-tree.txt"))}' >"$BERCAIL_RESULT_PATH"
    echo '{"type":"message_end","message":{"role":"assistant","provider":"offline","model":"test","stopReason":"error","errorMessage":"${safety}; 429; Authorization: Bearer secret-canary-237"}}'
    echo '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"approved"}]}}'`,
  );
  Object.assign(env, { BERCAIL_ROLE: "judge", BERCAIL_PHASE: "final-review", BERCAIL_CANDIDATE: "new-tree" });
  const output = blocked();
  const data = result();
  expect(data).toMatchObject({
    ...incomplete,
    provider_error: { reason: incomplete.reason, phase: "final-review", candidate: "new-tree" },
    candidate: "old-tree",
    verification: [{ candidate: "old-tree", exit_code: 0 }],
  });
  expect(data.summary).toContain("incomplete");
  expect(data.summary).not.toContain("approved");
  expect(read(evidence)).toBe("completed evidence for old-tree\n");
  expect(read(file) + output).not.toMatch(/secret-canary-237|Do this part yourself/);
});

it("resumed safety, a plan limit beside it, with no new result keeps earlier candidate evidence as a non-authoritative snapshot", (ctx) => {
  const { stub, blocked, preserved, result } = prior(ctx, true);
  stub(
    "pi",
    `echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"${safety}; You have hit your ChatGPT usage limit; 429"}}'`,
  );
  blocked(session);
  const data = result();
  expect(data).toMatchObject(incomplete);
  expect(data).not.toHaveProperty("verification");
  preserved(data.prior_result);
});
