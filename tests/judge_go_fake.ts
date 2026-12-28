// Loaded by the runner with --import, then as the contestant's fake Pi. Never call a provider.
import { strict as assert } from "node:assert";
import { appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const trace = join(homedir(), "trace");
const scenario = process.env.SCENARIO;
const model = process.env.JUDGE_MODEL;
// The test releases the pipe writer only after the other runner finishes.
if (scenario === "resume") {
  const stdin = process.stdin;
  Object.defineProperty(process, "stdin", {
    get() {
      process.stderr.write("waiting for key\n");
      return stdin;
    },
  });
}

let percent = 74;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://opencode.ai/inference/go/v1/usage");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake-private-key");
  appendFileSync(trace, "meter ");
  if (scenario === "network") throw new Error("fake-private-key");
  let used = scenario === "next" ? percent++ : scenario === "custom" ? 60 : 0;
  if (scenario === "checkout" && existsSync(join(homedir(), "checkout"))) used = 75;
  const window = (name: string) => ({
    percent: scenario === name ? 75 : scenario === "over" ? 80 : used,
    status: scenario === "limited" ? "rate-limited" : "ok",
    resetsAt: new Date(Date.now() + (scenario === "expired" ? -1 : 60_000)).toISOString(),
  });
  const monthly = scenario === "missing" ? undefined : window("monthly");
  const usage = { rolling: window("rolling"), weekly: window("weekly"), monthly };
  const date = new Date(Date.now() - (scenario === "stale" ? 600_000 : 0)).toUTCString();
  return Response.json({ usage }, { headers: { date }, status: scenario === "denied" ? 403 : 200 });
};

if (model) {
  appendFileSync(trace, "pi ");
  assert.ok(!process.argv.join(" ").includes("fake-private-key"));
  assert.equal(process.env.OPENCODE_API_KEY, undefined);
  const hooks: Record<string, (event: object, ctx: object) => Promise<unknown>> = {};
  const { default: contestant } = await import("../benchmarks/judge/contestant.ts");
  contestant({ on: (name: string, fn: (typeof hooks)[string]) => (hooks[name] = fn), registerTool() {} } as never);
  assert.equal(process.env.OPENCODE_API_KEY, "fake-private-key");
  const [provider, id] = model.split("/");
  const baseUrl = "https://opencode.ai/inference/go/openai/v1";
  const ctx = { model: { provider, id, contextWindow: 1_000_000, api: "openai-completions", baseUrl } };
  const usage = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 };
  for (const stopReason of ["toolUse", "stop"]) {
    await hooks.before_provider_request({ payload: { model: id } }, ctx);
    await hooks.message_end({ message: { role: "assistant", usage, provider, stopReason } }, ctx);
    if (stopReason === "toolUse") await hooks.tool_call({}, ctx);
    appendFileSync(trace, `${stopReason} `);
  }
  console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [] } }));
}
