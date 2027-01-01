import { expect, it, vi } from "vite-plus/test";
import modelPin, { modelFamily, requestedModel } from "../bstack/pi/extensions/model-pin.ts";

it.each([
  ["deepseek.v3.2", "deepseek/deepseek-v3.2"],
  ["nvidia.nemotron-super-3-120b", "NVIDIA-Nemotron-3.5-Super-VL"],
  ["kimi-k3.1-pro", "k3.1-pro"],
  ["NemoChonk-Flash-422B-A24B-Preview", "mistral-5-flash"],
])("%s and %s are not independent reviewers", (a, b) => {
  expect(modelFamily(a)).toBeTruthy();
  expect(modelFamily(a)).toBe(modelFamily(b));
});

it("reads the last exact --model pin, its effort removed, and never the brief", () => {
  expect(requestedModel(["pi", "--model", "openai/old:high", "--model=openai/gpt-6.3-astra:xhigh"])).toBe(
    "openai/gpt-6.3-astra",
  );
  expect(requestedModel(["pi", "--model", "openai/gpt-6.3-astra", "--", "--model", "opencode/free"])).toBe(
    "openai/gpt-6.3-astra",
  );
  expect(requestedModel(["pi", "-p", "hello"])).toBeUndefined();
});

it("never sends a builder's transcript to a free model for a compaction or a branch summary", () => {
  vi.stubEnv("BERCAIL_ROLE", "builder");
  const hooks: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
  modelPin({ on: (name: string, hook: (typeof hooks)[string]) => (hooks[name] = hook) } as never);
  vi.unstubAllEnvs();
  const on = (id: string) => ({ model: { provider: "opencode", id, name: id } });
  const summary = { preparation: { userWantsSummary: true } };

  expect(hooks.session_before_compact({}, on("big-pickle"))).toEqual({ cancel: true });
  expect(hooks.session_before_compact({}, on("deepseek-v4.1-flash-free"))).toEqual({ cancel: true });
  expect(hooks.session_before_tree(summary, on("deepseek-v4.1-flash-free"))).toEqual({ cancel: true });
  expect(hooks.session_before_compact({}, on("glm-5.4"))).toBeUndefined();
  expect(hooks.session_before_tree(summary, on("glm-5.4"))).toBeUndefined();
});
