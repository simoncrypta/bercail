// actor.ts: each bstack Pi names its role and terminal in BEADS_ACTOR, which bd
// records as a comment's author, over whatever actor it inherited. That Pi's
// bash passes it on to bd is the live proof in tests/actor_pi.bats. It also
// keeps the person's own Pi out of the prompt; the live proof on a deployed
// builder and judge is in tests/bstack.bats.
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import actor from "../bstack/pi/extensions/actor.ts";

type Options = { contextFiles: Array<{ path: string; content: string }> };
let beforeAgentStart: ((event: { systemPromptOptions: Options }) => void) | undefined;
const pi = {
  on: (name: string, handler: typeof beforeAgentStart) => {
    if (name === "before_agent_start") beforeAgentStart = handler;
  },
} as unknown as ExtensionAPI;

beforeEach(() => {
  beforeAgentStart = undefined;
  for (const key of ["BERCAIL_ROLE", "HC_TERMINAL_ID"]) vi.stubEnv(key, undefined);
  // The person's own actor, as a desk would inherit it from their shell.
  vi.stubEnv("BEADS_ACTOR", "Simon");
});
afterEach(() => vi.unstubAllEnvs());

// The actor a Pi started with ENV sets.
const named = (env: Record<string, string>) => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  actor(pi);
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

it("a builder's prompt drops the agent dir's own AGENTS.md and keeps the project's and its ancestors'", () => {
  const dir = "/work";
  vi.stubEnv("PI_CODING_AGENT_DIR", join(dir, "agent"));
  named({ BERCAIL_ROLE: "builder", HC_TERMINAL_ID: "t4" });
  const files = [join(dir, "agent/AGENTS.md"), join(dir, "AGENTS.md"), join(dir, "agent/work/AGENTS.md")];
  const options = { contextFiles: files.map((path) => ({ path, content: path })) };
  beforeAgentStart!({ systemPromptOptions: options });
  expect(options.contextFiles.map((file) => file.path)).toEqual(files.slice(1));
});
