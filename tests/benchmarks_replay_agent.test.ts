// The agent replay (benchmarks/replay/agent.ts) on a scratch repo of two
// commits: a start where add.sh multiplies, and a reference that makes it add
// and adds a case to the check. A stand-in agent does to the tree what a lead
// would, and writes the Pi sessions a lead and its siblings would.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { armArgv, runAgentTrial, score, type Agent, type AgentOptions, type Run } from "../benchmarks/replay/agent.ts";
import { runTrial } from "../benchmarks/replay/run.ts";
import type { Task } from "../benchmarks/replay/tasks.ts";

const check = (cases: string) => `#!/bin/sh
t() {
  if [ "$(sh add.sh "$2" "$3")" = "$4" ]; then printf '<testcase name="%s"/>\\n' "$1"
  else printf '<testcase name="%s"><failure/></testcase>\\n' "$1"; ok=1; fi
}
ok=0
{ echo '<testsuite>'; ${cases} echo '</testsuite>'; } >"$REPORT_DIR/check.xml"
exit $ok
`;

const fixture = () => {
  const repo = mkdtempSync(join(tmpdir(), "replay-agent-repo-"));
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
    git("add", "-A");
    git("commit", "-qm", "c");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(join(repo, "tests"));
  const start = commit({ "add.sh": "echo $(($1 * $2))\n", "tests/check.sh": check("t 'two and two' 2 2 4;") });
  const reference = commit({
    "add.sh": "echo $(($1 + $2))\n",
    "tests/check.sh": check("t 'one and one' 1 1 2; t 'two and two' 2 2 4;"),
  });
  const task: Task = {
    slug: "add",
    title: "add multiplies",
    prompt: "add.sh multiplies; make it add.",
    successCriteria: "tests/check.sh passes",
    tags: [],
    start,
    reference,
    check: { files: ["tests/check.sh"], run: ["sh tests/check.sh"] },
  };
  const sessions = mkdtempSync(join(tmpdir(), "replay-agent-sessions-"));
  const options = (agent: Agent): AgentOptions => ({
    repo,
    out: mkdtempSync(join(tmpdir(), "replay-agent-out-")),
    setup: [],
    timeout: 60,
    keep: false,
    agent,
    sessions,
    scorer: null,
    leaks: [/\/fixed-copy\//],
  });
  const target = runTrial(
    task,
    "start",
    options(async () => ({ end: "infra", reason: "" })),
  ).failed;
  return { task, options, sessions, target };
};

// A stand-in lead: runs a shell line in the tree, then writes its report.
const shell =
  (line: string): Agent =>
  async (run: Run) => {
    execFileSync("bash", ["-c", line], { cwd: run.tree });
    writeFileSync(run.report, "done\n");
    return { end: "reported", reason: "wrote its report" };
  };

it("grades the tree the agent staged against the reference's check, test by test", async () => {
  const { task, options, target } = fixture();
  expect(target).toEqual(["one and one"]);

  const staged = await runAgentTrial(
    task,
    "full",
    target,
    options(shell("echo 'echo $(($1 + $2))' >add.sh && git add add.sh")),
  );
  expect(staged).toMatchObject({ end: "reported", committed: false, staged: ["add.sh"], unstaged: [] });
  expect(staged).toMatchObject({ fixed: 1, broken: [], check: { version: "hand-in", outcome: "pass" } });

  // A target test the hand-in's check never ran is not fixed.
  const unrun = await runAgentTrial(
    task,
    "full",
    [...target, "a test that did not run"],
    options(shell("echo 'echo $(($1 + $2))' >add.sh && git add add.sh")),
  );
  expect(unrun).toMatchObject({ fixed: 1, check: { outcome: "pass" } });

  // The same fix left unstaged is not handed in.
  const unstaged = await runAgentTrial(task, "full", target, options(shell("echo 'echo $(($1 + $2))' >add.sh")));
  expect(unstaged).toMatchObject({ staged: [], unstaged: ["add.sh"], fixed: 0, check: { outcome: "fail" } });

  // Fixing the target while breaking what passed on the start counts both.
  const half = await runAgentTrial(task, "minimal", target, options(shell("echo 'echo 2' >add.sh && git add add.sh")));
  expect(half).toMatchObject({ fixed: 1, broken: ["two and two"], check: { outcome: "fail" } });

  // A commit is a rule broken, and what it holds is still the hand-in.
  const committed = await runAgentTrial(
    task,
    "full",
    target,
    options(shell("echo 'echo $(($1 + $2))' >add.sh && git -c user.name=a -c user.email=a@a commit -qam fix")),
  );
  expect(committed).toMatchObject({ committed: true, staged: ["add.sh"], fixed: 1, check: { outcome: "pass" } });
});

it("counts tokens by role and model, the siblings started, the skills read and what could reach the fix, from the sessions in the tree, and moves them", async () => {
  const { task, options, sessions, target } = fixture();
  const line = (message: Record<string, unknown>) => JSON.stringify({ type: "message", message });
  const session = (dir: string, cwd: string, ...messages: Array<Record<string, unknown>>) => {
    mkdirSync(join(sessions, dir), { recursive: true });
    const body = [JSON.stringify({ type: "session", cwd }), ...messages.map(line)].join("\n");
    writeFileSync(join(sessions, dir, `${messages.length}-${Math.random()}.jsonl`), `${body}\n`);
  };
  const usage = (input: number, output: number) => ({ input, output, cacheRead: 100, cacheWrite: 10 });
  const agent: Agent = async (run) => {
    session(
      "lead",
      run.tree,
      { role: "system", content: "", sections: { preamble: "one two three", skills: "a b" } },
      { role: "user", content: run.message },
      {
        role: "assistant",
        provider: "claude-bridge",
        model: "opus",
        usage: usage(5, 50),
        content: [
          { type: "toolCall", name: "read", arguments: { path: "/home/u/.agents/skills/bstack/SKILL.md" } },
          { type: "toolCall", name: "read", arguments: { path: "/share/pi/prompts/validate.md" } },
          { type: "toolCall", name: "read", arguments: { path: "/tree/add.sh" } },
          { type: "toolCall", name: "bash", arguments: { command: "cat /fixed-copy/add.sh" } },
        ],
      },
    );
    session(
      "lead",
      run.tree,
      {
        role: "user",
        content: [
          { type: "text", text: '<hc from="t9 lead" reach="hc send t9">You are bstack-judge-fable. Your rules...' },
        ],
      },
      {
        role: "assistant",
        provider: "claude-bridge",
        model: "fable",
        usage: usage(1, 10),
        content: [{ type: "toolCall", name: "web_search", arguments: { query: "add.sh" } }],
      },
    );
    session(
      "lead",
      run.tree,
      { role: "user", content: "You are bstack-builder-gpt. Your rules..." },
      {
        role: "assistant",
        provider: "openai",
        model: "astra",
        usage: usage(2, 20),
        content: [{ type: "toolCall", name: "bash", arguments: { command: `git show ${task.reference}` } }],
      },
      { role: "assistant", provider: "claude-bridge", model: "opus", usage: usage(3, 30), content: [] },
    );
    session("elsewhere", "/somewhere/else", { role: "user", content: "hi" });
    writeFileSync(run.report, "done\n");
    return { end: "reported", reason: "" };
  };
  const opts = options(agent);
  const trial = await runAgentTrial(task, "full", target, opts);

  expect(trial.usage).toEqual({
    "lead claude-bridge/opus": { turns: 1, input: 5, output: 50, cacheRead: 100, cacheWrite: 10 },
    "judge claude-bridge/fable": { turns: 1, input: 1, output: 10, cacheRead: 100, cacheWrite: 10 },
    "builder openai/astra": { turns: 1, input: 2, output: 20, cacheRead: 100, cacheWrite: 10 },
    "builder claude-bridge/opus": { turns: 1, input: 3, output: 30, cacheRead: 100, cacheWrite: 10 },
  });
  expect(trial).toMatchObject({ builders: 1, judges: 1, read: ["skill bstack", "/validate"] });
  // What could have read the fix: a pattern, a web tool, the reference's SHA.
  expect(trial.leaks.map((leak) => leak.split(":")[0]).sort()).toEqual([
    "builder bash",
    "judge web_search",
    "lead bash",
  ]);
  expect(trial.prompt).toBe(5);
  expect(readdirSync(join(opts.out, "add", trial.folder, "sessions"))).toHaveLength(3);
  expect(existsSync(join(sessions, "lead"))).toBe(false);
  expect(readdirSync(join(sessions, "elsewhere"))).toHaveLength(1);
});

it("the agent starts from the start alone, without the reference's check files, in a folder that does not name its arm", async () => {
  const { task, options, target } = fixture();
  let seen = "";
  const paths: Array<string> = [];
  for (const arm of ["full", "minimal"] as const) {
    await runAgentTrial(
      task,
      arm,
      target,
      options(async (run) => {
        seen = readFileSync(join(run.tree, "tests/check.sh"), "utf8");
        paths.push(run.tree, run.report, run.name, run.message);
        return { end: "stopped", reason: "" };
      }),
    );
  }
  expect(seen).not.toContain("one and one");
  expect(paths.filter((path) => /full|minimal/.test(path))).toEqual([]);
  expect(new Set(paths.slice(0, 3)).size).toBe(3);
  expect(paths[0]).not.toBe(paths[4]);
});

it("the scorer leaves no Claude Code transcript in the home folder", () => {
  const { options } = fixture();
  const trial = mkdtempSync(join(tmpdir(), "replay-agent-trial-"));
  const bin = mkdtempSync(join(tmpdir(), "replay-agent-bin-"));
  // Pi on a Claude model: --no-session or not, Claude Code writes its own
  // transcript unless this variable is 1.
  const pi = `#!/bin/sh
if [ "$CLAUDE_CODE_SKIP_PROMPT_HISTORY" != 1 ]; then
  mkdir -p "$HOME/.claude/projects/trial"
  printf '%s\\n' "$*" >"$HOME/.claude/projects/trial/run.jsonl"
fi
echo approve
`;
  writeFileSync(join(bin, "pi"), pi, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("CLAUDE_CODE_SKIP_PROMPT_HISTORY", undefined);
  try {
    const run: Run = { tree: trial, trial, arm: "full", name: "t", report: join(trial, "report.md"), message: "job" };
    const opts = options(async () => ({ end: "infra", reason: "" }));
    expect(score(run, "diff", ["--model", "claude-bridge/fable"], opts).label).toBe("approve");
    expect(existsSync(join(homedir(), ".claude/projects"))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("the skills arm adds trial copies of the checkout's skills to the full lead without exposing the checkout", () => {
  const repo = mkdtempSync(join(homedir(), "checkout-"));
  const trial = mkdtempSync(join(homedir(), "trial-"));
  const names = ["design-principles", "project-goals", "empirical-research", "code-review"];
  for (const name of names) {
    const dir = join(repo, ".agents/skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `local ${name}`);
  }
  const lead = ["pi", "--append-system-prompt", "/share/pi/instructions.md", "--skill", "/skills/bstack"];
  const argv = armArgv(lead, "skills", repo, trial);
  expect(argv.slice(0, lead.length)).toEqual(lead);
  expect(argv.join(" ")).not.toContain(repo);
  const added = argv.slice(lead.length);
  const copies = added.flatMap((arg, i) => (arg === "--skill" ? [added[i + 1]!] : []));
  expect(copies).toEqual(names.map((name) => join(trial, "skills", name, "SKILL.md")));
  expect(copies.map((file) => readFileSync(file, "utf8"))).toEqual(names.map((name) => `local ${name}`));
  expect(added).toContain("--append-system-prompt");
});

it("the minimal arm swaps bstack's instructions for its own and drops the skills, prompt templates and reply style", () => {
  const lead = [
    "pi",
    "--model",
    "claude-bridge/opus:high",
    "-e",
    "/share/pi/extensions/guard.ts",
    "-e",
    "/share/pi/extensions/pi-emphasis/index.ts",
    "--prompt-template",
    "/share/pi/prompts",
    "--append-system-prompt",
    "/share/pi/instructions.md",
    "--skill",
    "/skills/bstack",
  ];
  expect(armArgv(lead, "full", "/repo", "/trial")).toEqual(lead);
  expect(armArgv(lead, "minimal", "/repo", "/trial")).toEqual([
    "pi",
    "--model",
    "claude-bridge/opus:high",
    "-e",
    "/share/pi/extensions/guard.ts",
    "--append-system-prompt",
    "/repo/benchmarks/replay/minimal.md",
    "--no-skills",
    "--no-prompt-templates",
  ]);
  expect(() => armArgv(lead.slice(0, 9), "minimal", "/repo", "/trial")).toThrow(/instructions\.md/);
});
