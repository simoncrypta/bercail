// actor.ts: each bstack Pi names its role and terminal in BEADS_ACTOR, which bd
// records as a comment's author, over whatever actor it inherited. That Pi's
// bash passes it on to bd is the live proof in tests/actor_pi.bats. It also
// keeps the person's own Pi out of the prompt; the live proof on a deployed
// builder and judge is in tests/bstack.bats.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import actor from "../bstack/pi/extensions/actor.ts";
import { judgmentSkills } from "../src/skills.ts";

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

function start(trusted: boolean, overrides: string[], loaded?: string) {
  const home = mkdtempSync(join(tmpdir(), "actor-"));
  try {
    for (const key of Object.keys(process.env))
      if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_)/.test(key) || key === "BASH_ENV") vi.stubEnv(key, undefined);
    const dirs = ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "TMPDIR", "PATH"];
    for (const key of dirs) vi.stubEnv(key, home);
    const repo = join(home, "repo");
    const cwd = join(repo, "sub");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(repo, ".git"), "gitdir: elsewhere");
    const skill = (root: string, name: string) => {
      const dir = join(root, ".agents/skills", name);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, "SKILL.md");
      writeFileSync(path, `---\nname: ${name}\ndescription: private text\n---\n`);
      return path;
    };
    const commands = judgmentSkills.map((name) => ({
      name: `skill:${name}`,
      source: "skill",
      sourceInfo: { path: skill(name === loaded ? repo : home, name) },
    }));
    for (const name of overrides) skill(repo, name);
    const notify = vi.fn();
    const ctx = { cwd, hasUI: true, isProjectTrusted: () => trusted, ui: { notify } };
    let sessionStart: (() => void) | undefined;
    actor({
      getCommands: () => commands,
      on(name: string, handler: (event: object, context: typeof ctx) => void) {
        if (name === "session_start") sessionStart = () => handler({ reason: "startup" }, ctx);
      },
    } as unknown as ExtensionAPI);
    sessionStart?.();
    return notify;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

it("one warning names the repo's skipped judgment skills and Pi's trust command", () => {
  const notify = start(false, [...judgmentSkills, "other"]);
  expect(notify).toHaveBeenCalledTimes(1);
  const [text, level] = notify.mock.calls[0];
  expect(level).toBe("warning");
  for (const name of [...judgmentSkills, "/trust", "--no-approve"]) expect(text).toContain(name);
  expect(text).not.toMatch(/other|private text/);
});

it("a trusted project needs no warning", () => {
  expect(start(true, ["project-goals"])).not.toHaveBeenCalled();
});

it("global skills alone need no warning", () => {
  expect(start(false, [])).not.toHaveBeenCalled();
});

it("an explicitly loaded project copy was not skipped", () => {
  expect(start(false, [], "project-goals")).not.toHaveBeenCalled();
});
