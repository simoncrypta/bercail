// actor.ts: each bstack Pi names its role and terminal in BEADS_ACTOR, which bd
// records as a comment's author, over whatever actor it inherited. That Pi's
// bash passes it on to bd is the live proof in tests/actor_pi.bats.
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import actor from "../bstack/pi/extensions/actor.ts";

beforeEach(() => {
  for (const key of ["BERCAIL_ROLE", "HC_TERMINAL_ID"]) vi.stubEnv(key, undefined);
  // The person's own actor, as a desk would inherit it from their shell.
  vi.stubEnv("BEADS_ACTOR", "Simon");
});
afterEach(() => vi.unstubAllEnvs());

// The actor a Pi started with ENV sets.
const named = (env: Record<string, string>) => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  actor();
  return process.env.BEADS_ACTOR;
};

it("a desk's Pi writes as desk and its terminal", () => {
  expect(named({ HC_TERMINAL_ID: "t9" })).toBe("desk t9");
});

it("Shep writes as shep, whatever terminal it is in", () => {
  expect(named({ BERCAIL_ROLE: "shep", HC_TERMINAL_ID: "t1" })).toBe("shep");
});

it("a background Shep, a builder and an autopilot write as their role and terminal", () => {
  expect(named({ BERCAIL_ROLE: "shep-bg", HC_TERMINAL_ID: "t7" })).toBe("shep-bg t7");
  expect(named({ BERCAIL_ROLE: "builder", HC_TERMINAL_ID: "t4" })).toBe("builder t4");
  expect(named({ BERCAIL_ROLE: "autopilot", HC_TERMINAL_ID: "t5" })).toBe("autopilot t5");
});

it("a headless run, which has no terminal, writes as headless or its role, not as the Shep that started it", () => {
  vi.stubEnv("BEADS_ACTOR", "shep");
  expect(named({})).toBe("headless");
  expect(named({ BERCAIL_ROLE: "autopilot" })).toBe("autopilot");
});
