// The judge benchmark's own arithmetic (benchmarks/judge/): what a run spent, what
// it answered, how full the plan is, and the score. No model runs here.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { cost, worst } from "../benchmarks/judge/prices.ts";
import { answer, billed, spentIn, used, type Case, type Result } from "../benchmarks/judge/run.ts";
import { allowed, kept, row } from "../benchmarks/judge/score.ts";

const SOL = "openai/gpt-6.2-sol";
const tokens = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 };
const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "judge-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

it("prices an hour's cache write above a short one, and a worst case above the same tokens' real price", () => {
  const write = { ...none, cacheWrite: 1_000_000 };
  expect(cost("claude-bridge/claude-opus-5-6", write)).toBe(5);
  expect(cost("claude-bridge/claude-opus-5-6", { ...write, cacheWrite1h: 1_000_000 })).toBe(8);
  // The whole Sol input window at the highest cache price, plus 32K output.
  expect(worst(SOL)).toBe(1.68);
  expect(() => cost("openai/unknown", none)).toThrow("no list price");
});

it("keeps what a request without a token report could cost apart from what was reported", () => {
  const sent = { type: "request", most: 0.5 };
  const accepted = { type: "response", status: 200 };
  const reported = { type: "usage", usage: tokens, cost: 0.1 };
  const empty = { type: "usage", usage: none, cost: 0 };
  expect(spentIn([sent, accepted, reported])).toEqual({ reported: 0.1, unreported: 0 });
  expect(spentIn([sent, accepted])).toEqual({ reported: 0, unreported: 0.5 });
  expect(spentIn([sent, accepted, empty, sent, accepted, reported])).toEqual({ reported: 0.1, unreported: 0.5 });
  expect(spentIn([sent, { type: "response", status: 429 }, empty])).toEqual({ reported: 0, unreported: 0 });
  // An accepted request keeps its reservation even when its error reads like a refusal.
  const limited = { ...empty, refused: true };
  expect(spentIn([sent, accepted, limited])).toEqual({ reported: 0, unreported: 0.5 });
});

it("adds up the key's spend over every OpenAI run, one that left no result included, and no plan run", () => {
  const archive = scratch();
  const log = (model: string, dir: string, event: object) => {
    mkdirSync(join(archive, "runs", model, dir), { recursive: true });
    writeFileSync(join(archive, "runs", model, dir, "log.jsonl"), `${JSON.stringify(event)}\n`);
  };
  expect(billed(archive)).toBe(0);
  log("openai_gpt-6.2-sol", "a-1.1", { type: "usage", usage: tokens, cost: 1 });
  log("openai_gpt-6.2-sol", "a-1.2", { type: "request", most: 2 });
  log("claude-bridge_claude-opus-5-6", "a-1.1", { type: "usage", usage: tokens, cost: 4 });
  expect(billed(archive)).toBe(3);
});

it("reads the fullest open window of a plan's last answer, whichever of its models got it", () => {
  const archive = scratch();
  const soon = String(Math.floor(Date.now() / 1000) + 3600);
  const answered = (at: number, five: string, reset: string) => {
    const headers = {
      "anthropic-ratelimit-unified-5h-utilization": five,
      "anthropic-ratelimit-unified-5h-reset": reset,
      "anthropic-ratelimit-unified-7d-utilization": "0.4",
      "anthropic-ratelimit-unified-7d-reset": soon,
    };
    return JSON.stringify({ at, type: "response", status: 200, headers });
  };
  const dir = join(archive, "runs/claude-bridge_claude-sonnet-5-6/a-1.1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "log.jsonl"), `${answered(2, "0.8", soon)}\n${answered(1, "0.1", soon)}\n`);
  expect(used(archive, "claude-bridge/claude-opus-5-6")).toBe(0.8);
  expect(used(archive, "opencode-go/glm-5.3")).toBe(0);
  writeFileSync(join(dir, "log.jsonl"), `${answered(3, "0.8", "1")}\n`);
  expect(used(archive, "claude-bridge/claude-opus-5-6")).toBe(0.4);
});

it("takes the last json block of an answer, and nothing when it holds no verdict", () => {
  const block = (text: string) => `\`\`\`json\n${text}\n\`\`\``;
  const last = answer(
    `${block('{"verdict":"accept","findings":[]}')}\nthen\n${block('{"verdict":"changes","findings":[]}')}`,
  );
  expect(last).toEqual({ verdict: "changes", findings: [] });
  expect(answer(block('{"verdict":"changes"}'))).toBeUndefined();
  expect(answer(block('{"verdict":"maybe","findings":[]}'))).toBeUndefined();
  expect(answer(block('{"verdict":"changes","findings":[null]}'))).toBeUndefined();
  expect(answer(block("{broken"))).toBeUndefined();
  expect(answer("no block")).toBeUndefined();
});

const theCase = (id: string, defects: Array<string>): Case => ({
  id,
  base: "",
  tree: "",
  goal: "",
  lines: 1,
  finder: "sol",
  defects: defects.map((name) => ({
    id: name,
    where: "",
    what: "",
    proof: "",
  })),
});
const result = (id: string, run: number, more: Partial<Result> = {}): Result => ({
  model: "m",
  case: id,
  run,
  status: "done",
  reason: "",
  verdict: "changes",
  findings: [],
  cost: 1,
  usage: none,
  calls: 1,
  seconds: 10 * run,
  ...more,
});

const spent = { reported: 4, unreported: 0 };

it("keeps one result a run, and never one the network or the cap ended", () => {
  const all = [result("a", 1, { status: "infra" }), result("a", 1, { cost: 2 }), result("a", 1), result("a", 2)];
  expect(kept(all).map((r) => [r.run, r.cost])).toEqual([
    [1, 2],
    [2, 1],
  ]);
});

const score = (verb: string, archive: string) =>
  spawnSync(process.execPath, [join(import.meta.dirname, "../benchmarks/judge/score.ts"), verb, archive], {
    env: { HOME: archive, TMPDIR: archive, PATH: archive },
    encoding: "utf8",
  });
const finding = { file: "x", line: 1, severity: "minor", problem: "p", evidence: "read only" };
// An archive with one defect case, and a way to add a review and its request log.
const played = () => {
  const archive = scratch();
  mkdirSync(join(archive, "cases"));
  writeFileSync(join(archive, "cases/a.json"), JSON.stringify(theCase("a", ["a"])));
  const add = (dir: string, it: Result, events: Array<object> = []) => {
    mkdirSync(join(archive, "runs/m", dir), { recursive: true });
    writeFileSync(join(archive, "runs/m", dir, "result.json"), JSON.stringify(it));
    writeFileSync(join(archive, "runs/m", dir, "log.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  };
  return { archive, add };
};

it.each(["absent", "empty", "scaffold"])("explains why there is no table when the runs directory is %s", (state) => {
  const { archive } = played();
  if (state === "empty") mkdirSync(join(archive, "runs"));
  if (state === "scaffold") mkdirSync(join(archive, "runs/m/a-1.1"), { recursive: true });
  const table = score("table", archive);
  expect(table.status).toBe(1);
  expect(table.stderr).toContain("no runs to score");
});

it("asks for a new blind batch when the reviews change, and blind then settles it", () => {
  const { archive, add } = played();
  add("a-1.1", result("a", 1, { findings: [finding] }));
  expect(score("table", archive).stderr).toContain("run blind again");
  expect(score("blind", archive).stdout).toContain("1 findings to label");
  add("a-1.1", result("a", 1));
  expect(score("table", archive).stderr).toContain("run blind again");
  expect(score("blind", archive).stdout).toContain("0 findings to label");
  expect(score("table", archive).status).toBe(0);
});

it("charges an interrupted attempt to the model, and shows an unreported request apart", () => {
  const { archive, add } = played();
  const paid = { type: "usage", usage: tokens, cost: 2 };
  add("a-1.1", result("a", 1, { status: "infra" }), [paid, { type: "request", most: 1.5 }]);
  add("a-1.2", result("a", 1), [paid]);
  const [names, , values] = score("table", archive)
    .stdout.split("\n")
    .map((line) => line.split(" | "));
  const cell = (name: string) => values[names.indexOf(name)];
  expect([cell("runs"), cell("list cost"), cell("unreported")]).toEqual(["1", "$4.00", "$1.50"]);
});

it("shows what a model cost when none of its attempts became a review", () => {
  const { archive, add } = played();
  const events = [
    { type: "usage", usage: tokens, cost: 2 },
    { type: "request", most: 1.5 },
  ];
  add("a-1.1", result("a", 1));
  const dir = join(archive, "runs/openai_gpt-6.2-sol/a-1.1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "log.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  const table = score("table", archive);
  expect(table.status).toBe(0);
  expect(table.stdout).toContain("| m | 1 |");
  expect(table.stdout).toContain(`| ${SOL} | 0 | - | - | - | - | - | - | 0 | 0 | $2.00 | $1.50 | - | - | - |`);
});

it("does not count an unplayed second review as a miss", () => {
  const cases = new Map([["a", theCase("a", ["a"])]]);
  expect(row("m", [result("a", 1)], cases, {}, {}, spent).both).toBe("-");
});

it("counts a case with only its second review among the chances to find a defect", () => {
  const cases = new Map([theCase("a", ["a"]), theCase("b", ["a"])].map((it) => [it.id, it]));
  const key = {
    k1: { model: "m", case: "a", run: 1, severity: "minor" },
    k2: { model: "m", case: "b", run: 2, severity: "minor" },
  };
  const runs = [result("a", 1), result("b", 2)];
  expect(row("m", runs, cases, { k1: "hit:a", k2: "hit:a" }, key, spent).either).toBe("2/2 (100%)");
});

it("takes only the labels the rule gives a case", () => {
  const defect = theCase("a", ["a", "b"]);
  const clean = theCase("c", []);
  for (const label of ["hit:a", "hit:a,b", "unclear:b", "other"]) expect(allowed(label, defect, "minor")).toBe(true);
  for (const label of ["hit:c", "hit", "false", "note", ""]) expect(allowed(label, defect, "blocking")).toBe(false);
  expect([allowed("false", clean, "blocking"), allowed("doubt", clean, "blocking")]).toEqual([true, true]);
  expect([allowed("false", clean, "minor"), allowed("note", clean, "blocking")]).toEqual([false, false]);
});

it("scores a defect once a run, leaves unclear matches out of it, and counts a clean run's alarms once", () => {
  const cases = new Map([theCase("a", ["a", "b"]), theCase("c", [])].map((it) => [it.id, it]));
  const runs = [result("a", 1), result("a", 2), result("c", 1), result("c", 2)];
  const at = (id: string, run: number, severity: string) => ({ model: "m", case: id, run, severity });
  const key = {
    k1: at("a", 1, "blocking"),
    k2: at("a", 1, "minor"),
    k3: at("a", 2, "minor"),
    k4: at("a", 2, "blocking"),
    k5: at("c", 1, "blocking"),
    k6: at("c", 1, "blocking"),
    k7: at("c", 2, "minor"),
  };
  const labels = { k1: "hit:a", k2: "hit:a", k3: "hit:a", k4: "unclear:b", k5: "false", k6: "false", k7: "note" };
  expect(row("m", runs, cases, labels, key, spent)).toMatchObject({
    found: "2/4 (50%)",
    "with unclear": "3/4 (75%)",
    blocking: "1/4 (25%)",
    either: "1/2 (50%)",
    both: "1/2 (50%)",
    "false alarms": "1/2 (50%)",
    "cost a defect": "$2.00",
    "median time": "15 s",
  });
});
