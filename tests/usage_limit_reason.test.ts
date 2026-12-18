import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { handoff, spawn } from "./handoff.ts";

const session = (id: string) => JSON.stringify({ type: "session", version: 3, id });
const error = (errorMessage: string) =>
  JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage } });

function replay(ctx: TestContext) {
  const { dir, run, script, stub } = handoff(ctx);
  // Pi exits zero even when the provider failed. Log every attempt, including retries.
  stub("pi", 'echo "role=${BERCAIL_ROLE:-}" >>calls\ncat payload');
  function stage(id: string, message: string, name = "bstack") {
    const cwd = join(dir, id);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "payload"), `${session(id)}\n${error(message)}\n`);
    const result = run([spawn, "--stage", name, "--issue", "example-237", "--worktree", cwd], { cwd });
    expect(result.status, result.output).toBe(1);
    expect(readFileSync(join(cwd, "calls"), "utf8")).toBe(name === "autopilot" ? "role=autopilot\n" : "role=\n");
    const file = join(cwd, ".bercail/handoff-result.json");
    const check = script('handoff_result_ok "$1"', file);
    expect(check.status, check.output).toBe(0);
    const data = JSON.parse(readFileSync(file, "utf8"));
    expect(data).toMatchObject({ status: "failed", session_id: id, summary: expect.stringMatching(/./) });
    return data;
  }
  function reason(...lines: string[]) {
    writeFileSync(join(dir, "pi.log"), `${lines.join("\n")}\n`);
    return script("handoff_pi_usage_limit_reason pi.log");
  }
  return { stage, reason };
}

it("Pi plan-limit message_end yields failed with reason usage-limit", (ctx) => {
  const { stage } = replay(ctx);
  expect(stage("11111111-2222-4333-8444-555555555555", "You've hit your 5-hour limit · resets 9pm").reason).toBe(
    "usage-limit",
  );
  expect(
    stage("22222222-3333-4444-8555-666666666666", "Claude quota exceeded — rate limit (five_hour) — resets 9pm").reason,
  ).toBe("usage-limit");
  expect(
    stage("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "You have hit your ChatGPT usage limit. Try again later.").reason,
  ).toBe("usage-limit");
  expect(
    stage("cccccccc-dddd-4eee-8fff-000000000000", "You've reached your ChatGPT workspace's usage limit", "autopilot")
      .reason,
  ).toBe("usage-limit");
});

it("a plain 429 yields no usage-limit reason", (ctx) => {
  const { stage, reason } = replay(ctx);
  const result = stage("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", "429 Too many requests: weekly limit unverified");
  expect(result).not.toHaveProperty("reason");
  const none = { status: 0, output: "" };
  expect(reason('{"type":"text","text":"subscription_sharing_usage_limit_exceeded"}')).toEqual(none);
  expect(
    reason(
      session("cccccccc-dddd-4eee-8fff-000000000003"),
      '{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}',
      "You've hit your 5-hour limit",
    ),
  ).toEqual(none);
  expect(
    reason(session("cccccccc-dddd-4eee-8fff-000000000001"), error("You're out of extra usage · resets 6:30pm")),
  ).toEqual({ status: 0, output: "usage-limit" });
  expect(reason("You've hit your 5-hour limit")).toEqual(none);
});
