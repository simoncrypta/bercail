// Run only by shell.test.ts: these cases are supposed to fail or skip.
import { expect, it, vi } from "vite-plus/test";
import { isolate } from "../../shell.ts";

function desktop() {
  const host = isolate();
  host.stub("notify-send", "exit 42");
  vi.stubEnv("PATH", host.env.PATH);
  const shell = isolate();
  expect(shell.run(["notify-send", "message"]).status).toBe(0);
  return shell;
}

it("desktop call", () => {
  desktop();
});

it("desktop call before skip", (ctx) => {
  vi.stubEnv("CI", undefined);
  desktop().need(ctx, "no-such-tool-here");
});

it("missing locally", (ctx) => {
  vi.stubEnv("CI", undefined);
  isolate().need(ctx, "bash", "no-such-tool-here");
});

it("missing in CI", (ctx) => {
  vi.stubEnv("CI", "1");
  isolate().need(ctx, "bash", "no-such-tool-here");
});
