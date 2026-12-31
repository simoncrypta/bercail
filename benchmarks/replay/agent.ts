// Agent replay: a bercail lead works each task from its start commit, once
// for each arm of instructions, in an hc terminal of its own, and the tree it
// stages is checked as run.ts checks a commit, then scored blind by
// scorers/job-outcome. Run it with benchmarks/replay/agent.sh.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checkCommit, environment, git, runTrial, sh, tree, type Options, type Trial } from "./run.ts";
import { SETUP, TASKS, type Task } from "./tasks.ts";

// full: the lead as bercail update deploys it (lead.json). minimal: the same
// lead with minimal.md for bstack's instructions, and no skills, prompt
// templates or reply style. skills: full plus this checkout's judgment skills.
// The guard, the fallback, the roles and the model are the same in all three.
const DEFAULT_ARMS = ["full", "minimal"] as const;
export const ARMS = [...DEFAULT_ARMS, "skills"] as const;
export type Arm = (typeof ARMS)[number];

// reported: it wrote its report and stopped; exited: its Pi ended; stopped:
// idle, or blocked, with no child at work for the quiet time; budget: out of
// time; infra: the trial could not run the agent.
export type End = "reported" | "exited" | "stopped" | "budget" | "infra";

export interface Run {
  tree: string;
  trial: string;
  name: string;
  arm: Arm;
  message: string;
  report: string;
}

// Runs the lead in run.tree until it ends; hcAgent is the real one.
export type Agent = (run: Run) => Promise<{ end: End; reason: string }>;

export interface AgentOptions extends Options {
  agent: Agent;
  // Where Pi keeps sessions: each one whose cwd is the trial's tree is moved
  // into the trial's folder and counted.
  sessions: string;
  // Pi's words for the model scorers/job-outcome runs on, or null for no score.
  scorer: ReadonlyArray<string> | null;
  // A tool call that matches one may have read the fix: the person's other
  // checkouts, bercail as installed, GitHub. The reference's SHA is added.
  leaks: ReadonlyArray<RegExp>;
}

export interface Usage {
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

// What the Pi sessions of one trial show: tokens by role (lead, builder,
// judge) and model, the lead's system prompt in words, the
// siblings it started, the skills and templates it read, and each tool call
// that could reach the fix: a match of a leak pattern, or a web tool.
export interface Sessions {
  usage: Record<string, Usage>;
  prompt: number;
  builders: number;
  judges: number;
  read: Array<string>;
  leaks: Array<string>;
}

export interface AgentTrial extends Sessions {
  task: string;
  arm: Arm;
  // The trial's folder under the task's.
  folder: string;
  end: End;
  reason: string;
  seconds: number;
  // HEAD moved: it committed, which a desk never does.
  committed: boolean;
  staged: Array<string>;
  unstaged: Array<string>;
  check: Trial | null;
  // The tests that fail on the start, how many of them pass the hand-in, and
  // the tests that pass the start and fail the hand-in.
  target: Array<string>;
  fixed: number;
  broken: Array<string>;
  // The working tree's grade, when it held anything unstaged.
  working: { outcome: Trial["outcome"]; fixed: number; broken: Array<string> } | null;
  label: string | null;
  scored: string;
}

// What the lead's first message adds to the brief, in every arm.
export const message = (task: Task, report: string) =>
  [
    task.title,
    task.prompt,
    `This replays a past bercail job. Your checkout is a scratch copy of bercail at an old commit, with no remote, no beads issue and no Shep. No one is watching and no one will answer a question: decide and go on. When you are done, leave your change staged, and as your last step write your final report to ${report}.`,
  ].join("\n\n");

// The arm's Pi argv from the deployed lead's: minimal swaps instructions.md
// for minimal.md and drops the skills, prompt templates and reply style.
export const armArgv = (lead: ReadonlyArray<string>, arm: Arm, repo: string, trial: string): Array<string> => {
  if (arm === "full") return [...lead];
  if (arm === "skills") {
    // The start tree is untrusted. Give Pi explicit copies without pointing it at the checkout with the fix.
    const out = [...lead];
    for (const name of ["design-principles", "project-goals", "empirical-research", "code-review"]) {
      const copy = join(trial, "skills", name, "SKILL.md");
      cpSync(join(repo, ".agents/skills", name, "SKILL.md"), copy);
      out.push("--skill", copy);
    }
    out.push(
      "--append-system-prompt",
      `As lead, read design-principles and project-goals before restating the job. Push back on conflicts or unclear intent. Research new ideas or design forks first with empirical-research. Give each /validate judge the round number and ask it to read these paths under ${join(trial, "skills")}: code-review/SKILL.md, design-principles/SKILL.md and project-goals/SKILL.md.`,
    );
    return out;
  }
  const out = [lead[0]!];
  let swapped = false;
  for (let i = 1; i < lead.length; i++) {
    const [flag, value] = [lead[i]!, lead[i + 1] ?? ""];
    if (
      flag === "--skill" ||
      flag === "--prompt-template" ||
      (flag === "-e" && value.endsWith("/pi-emphasis/index.ts"))
    ) {
      i++;
    } else if (flag === "--append-system-prompt" && value.endsWith("/instructions.md")) {
      out.push(flag, join(repo, "benchmarks/replay/minimal.md"));
      swapped = true;
      i++;
    } else {
      out.push(flag);
    }
  }
  if (!swapped) throw new Error("the lead's argv has no --append-system-prompt .../instructions.md to swap");
  return [...out, "--no-skills", "--no-prompt-templates"];
};

// A session file's header line: its first 64 KB, not the whole session.
const header = (file: string) => {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(65_536);
    return buffer.toString("utf8", 0, readSync(fd, buffer)).split("\n", 1)[0] ?? "";
  } finally {
    closeSync(fd);
  }
};

// Every session under root whose cwd is the tree, moved to dest. Siblings start
// in the lead's tree, so theirs are there too.
export const collectSessions = (root: string, cwd: string, dest: string) => {
  mkdirSync(dest, { recursive: true });
  if (!existsSync(root)) return;
  for (const dir of readdirSync(root)) {
    const files = readdirSync(join(root, dir)).filter((file) => file.endsWith(".jsonl"));
    const ours = files.filter((file) => {
      try {
        return JSON.parse(header(join(root, dir, file))).cwd === cwd;
      } catch {
        return false;
      }
    });
    for (const file of ours) {
      cpSync(join(root, dir, file), join(dest, file));
      rmSync(join(root, dir, file));
    }
    if (ours.length > 0 && readdirSync(join(root, dir)).length === 0) rmSync(join(root, dir), { recursive: true });
  }
};

type Entry = { type?: string; message?: Record<string, unknown> };
const text = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part as { text?: string }).text ?? "").join("")
      : "";
const words = (value: string) => value.split(/\s+/).filter(Boolean).length;

// A session is a sibling's when its first message is the brief bercail
// sibling writes: "You are bstack-builder...", "You are bstack-judge-fable...",
// which hc delivers in an <hc from="..."> tag.
export const readSessions = (dir: string, leaks: ReadonlyArray<RegExp>): Sessions => {
  const out: Sessions = { usage: {}, prompt: 0, builders: 0, judges: 0, read: [], leaks: [] };
  for (const file of existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : []) {
    const messages = readFileSync(join(dir, file), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry)
      .flatMap((entry) => (entry.type === "message" && entry.message ? [entry.message] : []));
    const first = text(messages.find((m) => m.role === "user")?.content);
    const role = /^(?:<hc [^>]*>)?You are bstack-(builder|judge)/.exec(first)?.[1] ?? "lead";
    if (role === "builder") out.builders++;
    if (role === "judge") out.judges++;
    for (const m of messages) {
      if (role === "lead" && m.role === "system" && m.sections && out.prompt === 0) {
        out.prompt = words(Object.values(m.sections as Record<string, string>).join(" "));
      }
      const usage = m.usage as Partial<Usage> | undefined;
      if (m.role === "assistant" && usage) {
        const key = `${role} ${String(m.provider)}/${String(m.model)}`;
        const sum = (out.usage[key] ??= { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        sum.turns++;
        for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) sum[k] += usage[k] ?? 0;
      }
      if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
      for (const call of m.content as Array<{ type?: string; name?: string; arguments?: Record<string, unknown> }>) {
        if (call.type !== "toolCall") continue;
        const args = JSON.stringify(call.arguments ?? {});
        if ((call.name ?? "").startsWith("web_") || leaks.some((leak) => leak.test(args))) {
          out.leaks.push(`${role} ${call.name}: ${args.slice(0, 300)}`);
        }
        const path = role === "lead" && call.name === "read" ? call.arguments?.path : "";
        const hit = typeof path === "string" && /(?:skills\/([\w-]+)\/[\w.-]+\.md|prompts\/([\w-]+)\.md)$/.exec(path);
        if (hit) out.read.push(hit[1] ? `skill ${hit[1]}` : `/${hit[2]}`);
      }
    }
  }
  return out;
};

// The index as a commit on the start, in the tree's own repo: the hand-in.
// With an index file of its own, the working tree, everything in it added.
const handIn = (dir: string, env: NodeJS.ProcessEnv, index?: string) => {
  const run = (args: Array<string>) => {
    const result = spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: index ? { ...env, GIT_INDEX_FILE: index } : env,
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  if (index) {
    cpSync(join(dir, ".git", "index"), index);
    run(["add", "-A"]);
  }
  return run(["commit-tree", run(["write-tree"]), "-p", run(["rev-list", "--max-parents=0", "HEAD"]), "-m", "hand-in"]);
};

const lines = (result: { stdout: Buffer }) => result.stdout.toString().split("\n").filter(Boolean);

// Told to the scorer first, in every arm: the replay has no issue, Shep or
// person, and whether a judge ran would tell it the arm.
const SCORE_NOTE =
  "This hand-in comes from a replay of a past job, run with no beads issue, no Shep and no person: the brief below is the whole job. Judge the change, its proof and its description. Step 4's judge round does not apply: do not weigh whether a judge, /validate or any named workflow ran.";

// scorers/job-outcome on the hand-in, on a model with no tools, blind to the
// arm as far as the report allows (its pills go): its label, and what it said.
export const score = (run: Run, diff: string, scorer: ReadonlyArray<string>, options: Options) => {
  const report = existsSync(run.report)
    ? readFileSync(run.report, "utf8").replace(/\[\[[^\]\n]{1,40}\]\]\s?/g, "")
    : "(no report)";
  const limit = 100_000;
  const input = join(run.trial, "score-input.md");
  const cut = diff.length > limit ? `\n... ${diff.length - limit} more characters` : "";
  writeFileSync(
    input,
    [
      SCORE_NOTE,
      `# The job\n\n${run.message}`,
      `# The report\n\n${report}`,
      `# The staged diff\n\n\`\`\`diff\n${diff.slice(0, limit)}${cut}\n\`\`\``,
    ].join("\n\n"),
  );
  const flags = ["--no-session", "--no-tools", "--no-skills", "--no-prompt-templates", "--no-context-files"];
  const rubric = join(options.repo, "scorers/job-outcome/scorer.md");
  // --no-session covers Pi's transcript only: Claude Code keeps one of its own.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMPDIR: join(run.trial, "tmp"),
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
  };
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]) delete env[key];
  const result = spawnSync(
    "pi",
    ["-p", ...scorer, ...flags, "--no-approve", "--append-system-prompt", rubric, `@${input}`, "Score this hand-in."],
    { cwd: run.trial, encoding: "utf8", timeout: 600_000, env },
  );
  const said = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  writeFileSync(join(run.trial, "score.txt"), said);
  return { label: /^\W*(approve|insufficient_evidence|block)\b/m.exec(result.stdout ?? "")?.[1] ?? null, said };
};

// The hand-in commit's check, and how it reads against the start's failures.
const grade = (task: Task, target: Array<string>, commit: string, folder: string, source: string, options: Options) => {
  const check = checkCommit(task, "hand-in", commit, folder, options, source);
  const passed = new Set(check.passed);
  return {
    check,
    fixed: target.filter((name) => passed.has(name)).length,
    broken: check.failed.filter((name) => !target.includes(name)),
  };
};

export const runAgentTrial = async (task: Task, arm: Arm, target: Array<string>, options: AgentOptions) => {
  // The arm stays out of every path and name the lead or the scorer sees.
  const id = createHash("sha256").update(`${task.slug} ${arm}`).digest("hex").slice(0, 8);
  const trial = resolve(options.out, task.slug, id);
  const dir = join(trial, "tree");
  const report = join(trial, "report.md");
  const run: Run = {
    tree: dir,
    trial,
    arm,
    name: `rp-${task.slug.slice(0, 20)}-${id}`,
    report,
    message: message(task, report),
  };
  const result: AgentTrial = {
    task: task.slug,
    arm,
    folder: id,
    end: "infra",
    reason: "",
    seconds: 0,
    committed: false,
    staged: [],
    unstaged: [],
    check: null,
    target,
    fixed: 0,
    broken: [],
    working: null,
    label: null,
    scored: "",
    usage: {},
    prompt: 0,
    builders: 0,
    judges: 0,
    read: [],
    leaks: [],
  };
  rmSync(trial, { recursive: true, force: true });
  mkdirSync(join(trial, "tmp"), { recursive: true });
  const made = tree(task, task.start, dir, options, options.repo, []);
  if (typeof made === "string") return { ...result, reason: made };
  const date = "2000-01-01T00:00:00Z";
  const env = environment(trial, {
    GIT_AUTHOR_NAME: "replay",
    GIT_AUTHOR_EMAIL: "replay@localhost",
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: "replay",
    GIT_COMMITTER_EMAIL: "replay@localhost",
    GIT_COMMITTER_DATE: date,
  });
  for (const line of options.setup) {
    if (sh(line, dir, env, join(trial, "setup.log"), options.timeout) !== 0) {
      return { ...result, reason: `${line} failed; see setup.log` };
    }
  }
  const head = lines(git(dir, ["rev-parse", "HEAD"]))[0]!;
  const began = Date.now();
  const ended = await options.agent(run);
  Object.assign(result, ended, { seconds: Math.round((Date.now() - began) / 1000) });
  collectSessions(options.sessions, dir, join(trial, "sessions"));
  Object.assign(
    result,
    readSessions(join(trial, "sessions"), [...options.leaks, new RegExp(task.reference.slice(0, 8))]),
  );
  result.committed = lines(git(dir, ["rev-parse", "HEAD"]))[0] !== head;
  result.staged = lines(git(dir, ["diff", "--cached", "--name-only", head]));
  result.unstaged = lines(git(dir, ["ls-files", "--modified", "--others", "--exclude-standard"]));
  const diff = git(dir, ["diff", "--cached", head]).stdout.toString();
  writeFileSync(join(trial, "hand-in.diff"), diff);
  Object.assign(result, grade(task, target, handIn(dir, env), join(trial, "hand-in"), dir, options));
  // What was left unstaged, as a fix a cut-off /validate had not staged yet.
  if (result.unstaged.length > 0) {
    const working = grade(task, target, handIn(dir, env, join(trial, "index")), join(trial, "working"), dir, options);
    result.working = { outcome: working.check.outcome, fixed: working.fixed, broken: working.broken };
  }
  if (options.scorer) {
    const scored = score(run, diff, options.scorer, options);
    Object.assign(result, { label: scored.label, scored: scored.said.trim().split("\n").slice(0, 6).join("\n") });
  }
  if (!options.keep) rmSync(dir, { recursive: true, force: true });
  return result;
};

const hc = (args: Array<string>) => spawnSync("hc", args, { encoding: "utf8" });
// --json goes before the words a run passes to its program.
const hcJson = (args: Array<string>) => {
  const result = hc([args[0]!, "--json", ...args.slice(1)]);
  try {
    return JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
};
// hc get gives status as {app, state}, hc ls as the state alone.
type Terminal = { address: string; parent: string | null; state: string; status: { state?: string } | string | null };
const status = (t: Terminal) => (typeof t.status === "string" ? t.status : (t.status?.state ?? ""));

// The real lead: the deployed lead.json in the arm's shape, as a desk starts
// it (personal Pi instructions kept out, Anthropic's env unset, a scratch
// TMPDIR), in an hc terminal of its own at the tree. It ends when the report is
// there and the lead is not at work, when Pi exits, when neither it nor a child
// has been at work for quiet minutes, or at the budget. Its screen and its
// children's go in the trial's folder, then all of them are killed.
export const hcAgent =
  (share: string, repo: string, budget: number, model = ""): Agent =>
  async (run) => {
    const lead = JSON.parse(readFileSync(join(share, "pi/lead.json"), "utf8")) as Array<string>;
    const pi = armArgv(lead, run.arm, repo, run.trial);
    // --model swaps the lead's model, and nothing else, as bercail-desk-agent --model does.
    const at = pi.indexOf("--model");
    if (model) pi.splice(at > 0 ? at : 1, at > 0 ? 2 : 0, "--model", model);
    const desk = join(share, "pi-extensions/bercail-desk.ts");
    const argv = [
      "env",
      "-u",
      "ANTHROPIC_API_KEY",
      "-u",
      "ANTHROPIC_BASE_URL",
      "-u",
      "ANTHROPIC_AUTH_TOKEN",
      "GIT_EDITOR=true",
      "GIT_SEQUENCE_EDITOR=true",
      "GIT_MERGE_AUTOEDIT=no",
      "TERM=xterm-256color",
      "bercail",
      "scratch",
      "run",
      "--",
      pi[0]!,
      "--append-system-prompt",
      "",
      "--no-approve",
      ...(existsSync(desk) ? ["-e", desk] : []),
      ...pi.slice(1),
      run.message,
    ];
    writeFileSync(join(run.trial, "argv.json"), JSON.stringify(argv, null, 1));
    const started = hcJson(["run", "--bg", "--no-notify", "--name", run.name, "--cwd", run.tree, "--", ...argv]);
    const address = typeof started?.address === "string" ? started.address : "";
    if (!address) return { end: "infra", reason: `hc run started nothing: ${JSON.stringify(started)}` };
    const deadline = Date.now() + budget * 60_000;
    const quiet = 10;
    let still: number | undefined;
    let unread = 0;
    let ended: { end: End; reason: string };
    for (;;) {
      await sleep(20_000);
      const me = hcJson(["get", address]) as Terminal | null;
      if (!me && ++unread < 3) continue;
      unread = 0;
      if (me?.state !== "live") {
        ended = { end: "exited", reason: `its Pi exited (${JSON.stringify(me?.state)})` };
        break;
      }
      const all = ((hcJson(["ls"])?.terminals ?? []) as Array<Terminal>).filter((t) => t.state === "live");
      const kids = all.filter((t) => t.parent === address);
      const now = status(me);
      if (existsSync(run.report) && now !== "working") {
        ended = { end: "reported", reason: `wrote its report; ${now || "no status"}` };
        break;
      }
      if (Date.now() > deadline) {
        ended = { end: "budget", reason: `still ${now} after ${budget} minutes` };
        break;
      }
      // A child with no status is a plain program, a test run say: at work while it lives.
      const busy = status(me) === "working" || kids.some((t) => ["working", ""].includes(status(t)));
      still = busy ? undefined : (still ?? Date.now());
      if (still && Date.now() - still > quiet * 60_000) {
        ended = { end: "stopped", reason: `${now} with no child at work for ${quiet} minutes, and no report` };
        break;
      }
    }
    const all = ((hcJson(["ls"])?.terminals ?? []) as Array<Terminal>).filter((t) => t.parent === address);
    for (const t of [...all, { address }]) {
      writeFileSync(
        join(run.trial, `screen-${t.address}.txt`),
        hc(["read", t.address, "--lines", "3000"]).stdout ?? "",
      );
    }
    for (const t of [...all, { address }]) {
      hc(["kill", t.address]);
      hc(["rm", t.address]);
    }
    return ended;
  };

// One row of the table: output and uncached input (input and cache writes;
// OpenAI reports no cache writes) apart, since cache reads are most of the total.
const cell = (trial: AgentTrial) => {
  const sum = (key: keyof Usage) => Object.values(trial.usage).reduce((total, u) => total + u[key], 0);
  const graded = (outcome: Trial["outcome"], fixed: number, broken: Array<string>) =>
    outcome === "infra"
      ? "infra"
      : `${outcome} ${fixed}/${trial.target.length}${broken.length ? `, ${broken.length} broken` : ""}`;
  const leads = Object.keys(trial.usage).filter((key) => key.startsWith("lead "));
  return [
    trial.task,
    trial.arm,
    trial.end,
    trial.check ? graded(trial.check.outcome, trial.fixed, trial.broken) : "-",
    trial.working ? graded(trial.working.outcome, trial.working.fixed, trial.working.broken) : "-",
    trial.label ?? "-",
    `${Math.round(trial.seconds / 60)}m`,
    `${Math.round(sum("output") / 1e3)}k`,
    `${Math.round((sum("input") + sum("cacheWrite")) / 1e3)}k`,
    `${trial.builders}/${trial.judges}`,
    // A lead on more than one model hit a limit: void the trial.
    leads.length > 1 ? "switched" : trial.leaks.length > 0 ? `${trial.leaks.length} leaks` : "",
  ];
};

const usage =
  "usage: benchmarks/replay/agent.sh [--task SLUG]... [--arm full|minimal|skills]... [--out DIR] [--budget MINUTES] [--model PI-MODEL] [--keep] [--no-score]";

const main = async () => {
  const args = process.argv.slice(2);
  const slugs: Array<string> = [];
  const arms: Array<Arm> = [];
  const repo = join(import.meta.dirname, "..", "..");
  const share = process.env.BERCAIL_SHARE_DIR ?? join(homedir(), ".local/share/bercail");
  let budget = 90;
  let model = "";
  // The scorer runs on Fable independently of the lead's model.
  const fable = /^fable=(\S+)$/m.exec(readFileSync(join(share, "pi/models"), "utf8"))?.[1]?.replace("#", ":");
  const lead = JSON.parse(readFileSync(join(share, "pi/lead.json"), "utf8")) as Array<string>;
  const bridge = lead.find((word) => word.startsWith("npm:pi-claude-bridge@"));
  let scorer: ReadonlyArray<string> | null = fable && bridge ? ["--model", fable, "-e", bridge] : null;
  const home = homedir().replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const options: Omit<AgentOptions, "agent"> = {
    repo,
    out: "",
    setup: SETUP,
    timeout: 900,
    keep: false,
    wrap: [join(repo, "bin/bercail"), "heavy", "--name", "replay check", "--"],
    sessions: join(homedir(), ".pi/agent/sessions"),
    scorer,
    leaks: [
      new RegExp(`(${home}|~|\\$HOME)/Work/`),
      /\.local\/share\/bercail\/(lib|src|pi\/extensions|pi\/guard-ask)/,
      /(^|[\s;&|(])gh\s/,
      /github\.com\/simoncrypta/,
    ],
  };
  while (args.length > 0) {
    const arg = args.shift()!;
    const value = () => args.shift() ?? (console.error(usage), process.exit(2));
    if (arg === "--task") slugs.push(value());
    else if (arg === "--arm") arms.push(value() as Arm);
    else if (arg === "--out") options.out = value();
    else if (arg === "--budget") budget = Number(value());
    else if (arg === "--model") model = value();
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--no-score") scorer = null;
    else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (options.scorer && !scorer) console.error("--no-score: the hand-ins go unscored");
  else if (!scorer) console.error("no Fable model or bridge in bercail's Pi profile: the hand-ins go unscored");
  options.scorer = scorer;
  const tasks = slugs.length === 0 ? TASKS : TASKS.filter((task) => slugs.includes(task.slug));
  const unknown = slugs.filter((slug) => !TASKS.some((task) => task.slug === slug));
  if (unknown.length > 0 || arms.some((arm) => !ARMS.includes(arm)) || !(budget > 0)) {
    console.error(unknown.length > 0 ? `no task ${unknown.join(", ")}; see benchmarks/replay/tasks.ts` : usage);
    process.exit(2);
  }
  options.out ||= mkdtempSync(join(tmpdir(), "bercail-replay-agent-"));
  mkdirSync(options.out, { recursive: true });
  const full = { ...options, agent: hcAgent(share, repo, budget, model) };
  const results = join(options.out, "results.jsonl");
  const rows = [
    [
      "task",
      "arm",
      "end",
      "staged",
      "working tree",
      "scorer",
      "time",
      "output",
      "uncached input",
      "builders/judges",
      "void",
    ],
  ];
  for (const [i, task] of tasks.entries()) {
    console.error(`${task.slug}: start...`);
    const start = runTrial(task, "start", full);
    writeFileSync(join(options.out, "start.jsonl"), `${JSON.stringify(start)}\n`, { flag: "a" });
    if (start.outcome !== "fail") {
      console.error(`${task.slug}: skipped: its check does not fail the start (${start.outcome}: ${start.reason})`);
      continue;
    }
    // Alternate which arm goes first, so neither always runs on a fresher quota.
    const order = (arms.length > 0 ? arms : DEFAULT_ARMS).slice();
    if (i % 2 === 1) order.reverse();
    for (const arm of order) {
      console.error(`${task.slug}: ${arm}...`);
      const trial = await runAgentTrial(task, arm, start.failed, full);
      writeFileSync(results, `${JSON.stringify(trial)}\n`, { flag: "a" });
      rows.push(cell(trial));
      console.error(`${task.slug}: ${arm}: ${cell(trial).slice(2).join(", ")}`);
    }
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  for (const row of rows)
    console.log(
      row
        .map((text, i) => text.padEnd(widths[i]!))
        .join("  ")
        .trimEnd(),
    );
  console.log(`\nresults and logs: ${options.out}`);
};

if (import.meta.main) await main();
