// Judge benchmark: gives each model the same past changes to review, alone in a
// sandbox (contestant.ts), and keeps what it said, spent and took. Paid runs stop
// before the request that could pass the cap. The cases, with their known defects,
// and every raw run stay in a private folder, never in git: a public list of the
// answers would spoil the set. scoring.md has the rule, score.ts the table.
//   node benchmarks/judge/run.ts --archive DIR --model openai/gpt-6.2-sol --cap 25 --key op://…
//     [--model M]… [--case ID]… [--pilot ID]… [--jobs 3] [--calls 30] [--minutes 30] [--hold 0.75]
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { cost, isGo, PRICES, REFUSED, SOL, worst, type Usage } from "./prices.ts";

export interface Case {
  id: string;
  base: string;
  tree: string;
  goal: string;
  lines: number;
  finder: string;
  defects: Array<{ id: string; where: string; what: string; proof: string }>;
}
export interface Finding {
  file: string;
  line: number;
  severity: string;
  problem: string;
  evidence: string;
}
export interface Result {
  model: string;
  case: string;
  run: number;
  // done: a verdict; silent: no readable one, or out of time; infra: not a result.
  status: "done" | "silent" | "infra";
  reason: string;
  verdict: string;
  findings: Array<Finding>;
  cost: number;
  usage: Usage;
  calls: number;
  seconds: number;
}

interface Event {
  at?: number;
  headers?: Record<string, string>;
  type: string;
  most?: number;
  cost?: number;
  usage?: Usage;
  status?: number;
}
const lines = (file: string): Array<Event> =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Event)
    : [];

// What a run's log says it spent: the tokens it reported, and apart from them the
// most that requests without a report could have cost. A 429 cost nothing. An error's
// words do not prove that: one can end a request the API had already accepted.
export const spentIn = (events: ReadonlyArray<Event>) => {
  let reported = 0;
  let unreported = 0;
  let open = 0;
  for (const event of events) {
    if (event.type === "request") {
      unreported += open;
      open = event.most ?? 0;
    } else if (event.type === "response" && event.status === 429) open = 0;
    else if (event.type === "usage") {
      const u = event.usage;
      if (u && u.input + u.output + u.cacheRead + u.cacheWrite > 0) open = 0;
      reported += event.cost ?? 0;
    }
  }
  return { reported, unreported: unreported + open };
};

// The verdict in an answer: its last fenced json block.
export const answer = (text: string): Pick<Result, "verdict" | "findings"> | undefined => {
  const block = [...text.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)].at(-1)?.[1];
  if (!block) return undefined;
  try {
    const read = JSON.parse(block) as { verdict?: unknown; findings?: unknown };
    if (read.verdict !== "accept" && read.verdict !== "changes") return undefined;
    if (
      !Array.isArray(read.findings) ||
      !read.findings.every(
        (f) =>
          f &&
          typeof f.file === "string" &&
          Number.isInteger(f.line) &&
          (f.severity === "blocking" || f.severity === "minor") &&
          typeof f.problem === "string" &&
          typeof f.evidence === "string",
      )
    )
      return undefined;
    return { verdict: read.verdict, findings: read.findings as Array<Finding> };
  } catch {
    return undefined;
  }
};

const here = import.meta.dirname;
const repo = resolve(here, "../..");
const git = (cwd: string, args: ReadonlyArray<string>, extra: Record<string, string> = {}) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const ran = spawnSync("git", ["-C", cwd, ...args], { env: { ...env, ...extra }, maxBuffer: 1 << 30 });
  if (ran.status !== 0) throw new Error(`git ${args[0]} failed in ${cwd}: ${String(ran.stderr)}`);
  return ran.stdout;
};

// The case as its judge had it: the base as the only commit, the change staged.
const build = (cases: string, it: Case, work: string) => {
  mkdirSync(work);
  // Not git archive, which fills in build-id's export-subst.
  const index = { GIT_INDEX_FILE: `${work}.index` };
  git(repo, ["read-tree", it.base], index);
  git(repo, ["checkout-index", "-a", `--prefix=${work}/`], index);
  rmSync(index.GIT_INDEX_FILE);
  git(work, ["init", "-q", "-b", "master"]);
  git(work, ["config", "user.name", "base"]);
  git(work, ["config", "user.email", "base@localhost"]);
  git(work, ["add", "-A", "-f"]);
  git(work, ["commit", "-q", "-m", "base"]);
  git(work, ["apply", "--index", "--binary", join(cases, `${it.id}.patch`)]);
  const tree = git(work, ["write-tree"]).toString().trim();
  if (tree !== it.tree) throw new Error(`${it.id}: built tree ${tree}, not ${it.tree}`);
};

interface Setup {
  archive: string;
  calls: number;
  minutes: number;
  hold: number;
  key: string;
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const slug = (model: string) => model.replaceAll("/", "_");
const paid = (model: string) => model === SOL;

const contest = async (setup: Setup, model: string, it: Case, run: number, allowance: number) => {
  const { archive } = setup;
  const base = join(archive, "runs", slug(model), `${it.id}-${run}`);
  let attempt = 1;
  while (existsSync(`${base}.${attempt}`)) attempt += 1;
  const out = `${base}.${attempt}`;
  const scratch = mkdtempSync(join(tmpdir(), "judge-"));
  const work = join(scratch, "work");
  build(join(archive, "cases"), it, work);
  // A fresh agent dir cannot supply a plan login, models.json or other overrides.
  const agent = join(scratch, "agent");
  const desk = join(scratch, "empty");
  mkdirSync(agent);
  mkdirSync(desk);
  writeFileSync(
    join(agent, "settings.json"),
    JSON.stringify({ compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } } }),
  );
  writeFileSync(
    join(agent, "claude-bridge.json"),
    JSON.stringify({ provider: { systemPromptPreset: false, userSettings: false, disableAllHooks: true } }),
  );
  const log = join(out, "log.jsonl");
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin",
    HOME: homedir(),
    USER: process.env.USER ?? "",
    LANG: "C.UTF-8",
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
    JUDGE_WORK: work,
    JUDGE_MODULES: join(repo, "node_modules"),
    JUDGE_LOG: log,
    JUDGE_CALLS: String(setup.calls),
    JUDGE_MODEL: model,
    JUDGE_PROMPT: readFileSync(join(here, "judge.md"), "utf8").replace("{{calls}}", String(setup.calls)),
    ...((paid(model) || isGo(model)) && { JUDGE_KEY: setup.key }),
    ...(paid(model) && { JUDGE_ALLOWANCE: String(allowance) }),
  };
  const bridge = join(homedir(), ".pi/agent/npm/node_modules/pi-claude-bridge");
  const args = [
    "--agent-dir",
    agent,
    "--model",
    `${model}:high`,
    "--mode",
    "json",
    "--print",
    "--no-session",
    "--offline",
    "--no-builtin-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-approve",
    ...(model.startsWith("claude-bridge/") ? ["-e", bridge] : []),
    "-e",
    join(here, "contestant.ts"),
    "--tools",
    "bash",
    `The goal of the change: ${it.goal}\n\nReview the staged change.`,
  ];
  // Building a checkout can take longer than the meter's freshness window.
  if (isGo(model)) {
    try {
      await checkGo(setup.key, setup.hold);
    } catch (error) {
      rmSync(scratch, { recursive: true, force: true });
      console.error(`stop ${model}: ${String(error)}`);
      process.exit(2);
    }
  }
  mkdirSync(out, { recursive: true });
  const started = Date.now();
  const stdout = openSync(join(out, "events.jsonl"), "w");
  const stderr = openSync(join(out, "stderr.txt"), "w");
  const child = spawn("pi", args, { cwd: desk, env, stdio: ["ignore", stdout, stderr] });
  closeSync(stdout);
  closeSync(stderr);
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  }, setup.minutes * 60_000);
  const code = await new Promise<number | null>((done, fail) => child.on("error", fail).on("close", done));
  clearTimeout(timer);
  const seconds = Math.round((Date.now() - started) / 1000);
  rmSync(scratch, { recursive: true, force: true });

  let text = "";
  let error = "";
  let sandbox = "";
  let calls = 0;
  for (const line of readFileSync(join(out, "events.jsonl"), "utf8").split("\n")) {
    if (line.startsWith('{"type":"tool_execution_start"')) calls += 1;
    if (line.startsWith('{"type":"tool_execution_end"') && line.includes('"text":"bwrap: ')) sandbox = "bwrap failed";
    if (!line.startsWith('{"type":"message_end"')) continue;
    const { message } = JSON.parse(line) as {
      message: {
        role: string;
        content: Array<{ type: string; text?: string }>;
        stopReason?: string;
        errorMessage?: string;
      };
    };
    if (message.role !== "assistant") continue;
    text = message.content.map((part) => part.text ?? "").join("");
    error = message.stopReason === "error" ? (message.errorMessage ?? "error") : "";
  }
  const events = lines(log);
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  for (const event of events)
    if (event.usage)
      for (const name of ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h"] as const)
        usage[name] = (usage[name] ?? 0) + (event.usage[name] ?? 0);
  const said = answer(text);
  const broken =
    sandbox ||
    (code === 5 ? "project_spend_limit_exceeded" : error) ||
    (code !== 0 ? `pi exited ${code}` : !events.some((e) => e.usage) ? "no usage log" : "");
  const status = late ? "silent" : broken ? "infra" : said ? "done" : "silent";
  const result: Result = {
    model,
    case: it.id,
    run,
    status,
    reason: late ? "out of time" : broken || (said ? "" : "no json block"),
    verdict: said?.verdict ?? "",
    findings: status === "done" ? (said?.findings ?? []) : [],
    // A DeepSeek run can cross a peak-price boundary between requests.
    cost: isGo(model) ? spentIn(events).reported : cost(model, usage),
    usage,
    calls,
    seconds,
  };
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  return result;
};

export const results = (archive: string): Array<Result> => {
  const runs = join(archive, "runs");
  if (!existsSync(runs)) return [];
  return readdirSync(runs).flatMap((model) =>
    readdirSync(join(runs, model))
      .map((dir) => join(runs, model, dir, "result.json"))
      .filter((file) => existsSync(file))
      .map((file) => JSON.parse(readFileSync(file, "utf8")) as Result),
  );
};

// The request log of every attempt in the model folders picked, one that left no result included.
const logs = (archive: string, pick: (folder: string) => boolean) => {
  const runs = join(archive, "runs");
  if (!existsSync(runs)) return [];
  return readdirSync(runs)
    .filter(pick)
    .flatMap((model) => readdirSync(join(runs, model)).map((dir) => lines(join(runs, model, dir, "log.jsonl"))));
};

// What the attempts in the model folders picked spent, interrupted ones too.
export const spending = (archive: string, pick: (folder: string) => boolean) => {
  const all = logs(archive, pick).map(spentIn);
  return {
    reported: all.reduce((sum, log) => sum + log.reported, 0),
    unreported: all.reduce((sum, log) => sum + log.unreported, 0),
  };
};

// Every OpenAI dollar in the archive, for the cap: what could have been billed counts.
export const billed = (archive: string) => {
  const { reported, unreported } = spending(archive, (folder) => folder.startsWith("openai_"));
  return reported + unreported;
};

// The fullest limit window a plan's last answer named, 0 to 1. Unknown reads as 0.
export const used = (archive: string, model: string) => {
  const last = logs(archive, (folder) => folder.startsWith(`${model.split("/")[0]}_`))
    .flat()
    .filter((event) => Object.keys(event.headers ?? {}).some((name) => name.endsWith("-utilization")))
    .toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0))
    .at(-1);
  const now = Date.now() / 1000;
  return Object.entries(last?.headers ?? {})
    .filter(([name]) => name.endsWith("-utilization"))
    .filter(([name]) => Number(last?.headers?.[name.replace("-utilization", "-reset")] ?? now + 1) > now)
    .reduce((most, [, value]) => Math.max(most, Number(value)), 0);
};

// Go shares all three windows across models. Check them once per review, not per tool turn.
const checkGo = async (key: string, hold: number) => {
  if (!(hold > 0 && hold <= 1)) throw new Error("Go needs --hold above 0 and at most 1");
  const response = await fetch("https://opencode.ai/inference/go/v1/usage", {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
  if (!response?.ok) throw new Error("Go usage unavailable");
  type Meter = { status: string; percent: number; resetsAt: string };
  const data = (await response.json().catch(() => null)) as { usage?: Record<string, Meter> } | null;
  const now = Date.now();
  const date = Date.parse(response.headers.get("date") ?? "");
  const age = Number(response.headers.get("age"));
  if (!(Math.abs(now - date) <= 30_000 && age >= 0 && age <= 30)) throw new Error("missing or stale Go usage date");
  for (const name of ["rolling", "weekly", "monthly"]) {
    const m = data?.usage?.[name];
    if (!m || m.status !== "ok" || !Number.isInteger(m.percent) || m.percent < 0)
      throw new Error(`missing, invalid or limited Go ${name} window`);
    if (
      typeof m.resetsAt !== "string" ||
      !/^\d{4}-\d\d-\d\dT/.test(m.resetsAt) ||
      !(Date.parse(m.resetsAt) > Math.max(date, now))
    )
      throw new Error(`missing or expired Go ${name} reset`);
    if (m.percent / 100 >= hold) throw new Error(`Go ${name} is ${m.percent}% used, at or above --hold ${hold}`);
  }
};

const main = async () => {
  const { values } = parseArgs({
    options: {
      archive: { type: "string" },
      model: { type: "string", multiple: true },
      case: { type: "string", multiple: true },
      pilot: { type: "string", multiple: true, default: [] },
      jobs: { type: "string", default: "3" },
      calls: { type: "string", default: "30" },
      minutes: { type: "string", default: "30" },
      cap: { type: "string", default: "0" },
      hold: { type: "string", default: "0.75" },
      "go-balance-off": { type: "boolean" },
      "go-balance-ok": { type: "boolean" },
      key: { type: "string" },
    },
  });
  if (!values.archive || !values.model) throw new Error("give --archive DIR and at least one --model");
  const archive = realpathSync(values.archive);
  if (archive === repo || archive.startsWith(`${repo}/`))
    throw new Error("keep the archive outside the checkout: it holds the answers");
  for (const model of values.model) {
    if (!Object.hasOwn(PRICES, model) || (!paid(model) && !isGo(model) && !model.startsWith("claude-bridge/")))
      throw new Error(`no approved login for ${model}`);
  }
  if (values.model.some(isGo) && !values.model.every(isGo)) throw new Error("run Go separately from other providers");
  const cases = readdirSync(join(archive, "cases"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(archive, "cases", name), "utf8")) as Case)
    .filter((it) => !values.case || values.case.includes(it.id))
    // An order that says nothing about a case, since a cut takes the last ones.
    .toSorted((a, b) => (digest(a.id) < digest(b.id) ? -1 : 1));
  const cap = Number(values.cap);
  const setup: Setup = {
    archive,
    calls: Number(values.calls),
    minutes: Number(values.minutes),
    hold: Number(values.hold),
    key: "",
  };
  if (cases.some((it) => !/^[a-z0-9_-]+$/.test(it.id))) throw new Error("invalid case id");
  for (const id of values.pilot) {
    if (values.case && !values.case.includes(id)) throw new Error(`--case excludes --pilot ${id}`);
    if (!cases.some((it) => it.id === id)) throw new Error(`unknown --pilot case: ${id}`);
  }
  const pending = () => {
    const have = new Set(
      results(archive)
        .filter((r) => r.status !== "infra")
        .map((r) => `${r.model} ${r.case} ${r.run}`),
    );
    return [...new Set(values.model)]
      .flatMap((model) =>
        // Twice each, which is what the table's "either" and "both" compare.
        [1, 2].flatMap((run) => cases.map((it) => ({ model, it, run }))),
      )
      .filter((t) => !have.has(`${t.model} ${t.it.id} ${t.run}`));
  };
  let todo = pending();
  const go = todo.some((t) => isGo(t.model));
  if (go) {
    if (values["go-balance-off"] === values["go-balance-ok"])
      throw new Error(
        "give exactly one: --go-balance-off if Use balance is off or --go-balance-ok if the person accepts possible charges",
      );
    if (!process.stdin.isTTY) setup.key = (await text(process.stdin)).trim();
    if (!setup.key) throw new Error("supply the Go key on stdin");
  }
  const paying = todo.some((t) => paid(t.model));
  if (paying) {
    if (!(cap > 0 && cap <= 25) || !values.key?.startsWith("op://"))
      throw new Error("Sol needs --cap DOLLARS (at most 25) and --key op://…");
    if (cap - billed(archive) < worst(SOL)) throw new Error("not enough budget for one Sol request");
  }
  // One budgeted worker per archive. If the parent dies, do not resume over a live Pi.
  const lock = join(archive, "paid.lock");
  if (paying || go) {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    process.on("exit", (code) => {
      if (code === 0 || (go && code === 2)) rmSync(lock);
    });
    // Another runner may have finished while this one waited for stdin.
    if (go) todo = pending();
  }
  if (paying && values.key) {
    // The real op, which asks the person on screen: held here and in the paid Pi only.
    const read = spawnSync("/usr/bin/op", ["read", "--no-newline", values.key], { encoding: "utf8" });
    if (read.status !== 0 || !read.stdout.startsWith("sk-")) {
      rmSync(lock);
      throw new Error("1Password did not supply an OpenAI API key");
    }
    setup.key = read.stdout;
  }

  const first = todo.filter((t) => t.run === 1 && values.pilot.includes(t.it.id));
  let rest = todo.filter((t) => !first.includes(t));

  const refused = new Set<string>();
  const drain = async (queue: Array<(typeof todo)[number]>) => {
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { model, it, run } = next;
        if (refused.has(model)) continue;
        let allowance = 0;
        if (paid(model)) {
          const spent = billed(archive);
          allowance = cap - spent;
          if (allowance < worst(model)) {
            refused.add(model);
            console.log(`skip ${model} ${it.id} ${run}: $${spent.toFixed(2)} spent of $${cap}`);
            continue;
          }
        } else if (!go && used(archive, model) >= setup.hold) {
          // The plan is the person's, for their other work too.
          console.log(`skip ${model} ${it.id} ${run}: the plan is ${Math.round(used(archive, model) * 100)}% used`);
          continue;
        }
        const r = await contest(setup, model, it, run, allowance);
        if (r.status === "infra" && (paid(model) || REFUSED.test(r.reason))) refused.add(model);
        console.log(
          `${r.status} ${r.model} ${r.case} ${r.run}: ${r.verdict || r.reason}, ${r.findings.length} findings, ` +
            `$${r.cost.toFixed(3)}, ${r.calls} calls, ${r.seconds} s`,
        );
        if (go && r.status === "infra") {
          console.error(`stop ${model}: ${r.reason}`);
          process.exit(2);
        }
      }
    };
    await Promise.all(Array.from({ length: paying || go ? 1 : Number(values.jobs) }, worker));
  };

  await drain([...first]);
  for (const model of values.model) {
    const seen = results(archive).filter(
      (r) => r.model === model && values.pilot.includes(r.case) && r.status === "done",
    );
    if (!seen.length) {
      if (values.pilot.length) refused.add(model);
      continue;
    }
    const mean = seen.reduce((sum, r) => sum + r.cost, 0) / seen.length;
    const left = rest.filter((t) => t.model === model).length;
    const total = mean * left + (paid(model) ? billed(archive) : seen.reduce((sum, r) => sum + r.cost, 0));
    console.log(`estimate ${model}: $${mean.toFixed(3)} a run, ${left} runs left, about $${total.toFixed(2)} in all`);
    // Cut whole cases, both runs of each, until the rest fits under the cap.
    const room = cap * 0.9 - billed(archive);
    while (paid(model) && mean * rest.filter((t) => t.model === model).length > room) {
      const last = rest.findLast((t) => t.model === model);
      if (!last) break;
      rest = rest.filter((t) => t.model !== model || t.it.id !== last.it.id);
      console.log(`cut ${last.it.id} for ${model}: the full run would pass 90% of the $${cap} cap`);
    }
  }
  await drain(rest);
  if (paying) console.log(`OpenAI spend including unresolved reservations: $${billed(archive).toFixed(2)}`);
};

if (import.meta.main) await main();
