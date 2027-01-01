// Names who writes from this Pi: bd records BEADS_ACTOR as a comment's author,
// and Pi's bash takes process.env afresh at each call. Shep is "shep"; any other
// role is its name and its hc terminal ("desk t9", "shep-bg t7", "builder t4");
// a run with no terminal is "headless" or its role. It replaces an actor the Pi
// inherited: a desk's shell may carry the person's, a headless run Shep's.
// Provenance only: nothing grants or checks anything by author.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const role = process.env.BERCAIL_ROLE || "";
  const terminal = process.env.HC_TERMINAL_ID || "";
  const kind = role || (terminal ? "desk" : "headless");
  process.env.BEADS_ACTOR = role === "shep" ? "shep" : terminal ? `${kind} ${terminal}` : kind;
  // Pi lists the global skill even when it skipped the repo's copy. Check only
  // the known paths, never the contents of an untrusted project's skills.
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI || ctx.isProjectTrusted()) return;
    const skills = pi.getCommands().filter((command) => command.source === "skill");
    const loaded = new Set(skills.map((skill) => skill.sourceInfo.path));
    const skipped = new Set<string>();
    for (let dir = ctx.cwd; dir !== homedir(); dir = dirname(dir)) {
      for (const name of ["design-principles", "project-goals", "empirical-research", "code-review"]) {
        const path = join(dir, ".agents/skills", name, "SKILL.md");
        try {
          if (!loaded.has(path) && statSync(path, { throwIfNoEntry: false })?.isFile()) skipped.add(name);
        } catch {
          // An inaccessible path or symlink loop tells us nothing about the other skills.
          continue;
        }
      }
      if (existsSync(join(dir, ".git")) || dir === dirname(dir)) break;
    }
    if (skipped.size) {
      ctx.ui.notify(
        `Project not trusted. Pi skipped these project skills: ${[...skipped].join(", ")}. ` +
          "If you trust this project, use /trust and restart Pi without --no-approve.",
        "warning",
      );
    }
  });
  // The agent dir's AGENTS.md is the person's own Pi, and can say coding is out
  // of scope. Siblings use the desk extension only for model switches, and
  // headless runs do not load it. The project's and its ancestors' stay.
  pi.on("before_agent_start", (event) => {
    const agentDir = resolve(getAgentDir());
    const options = event.systemPromptOptions;
    options.contextFiles = options.contextFiles.filter((file) => resolve(dirname(file.path)) !== agentDir);
  });
}
