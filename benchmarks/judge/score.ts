// Scores a judge benchmark by scoring.md. `blind` writes every finding of the kept
// runs to blind.md, by case, under random ids and with no model named; the ids'
// key stays in key.json. Fill labels.json ({"id": "hit:a", …}) from blind.md, then
// `table` prints the report.
//   node benchmarks/judge/score.ts blind|table DIR
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { results, spending, type Case, type Finding, type Result } from "./run.ts";

export interface Key {
  model: string;
  case: string;
  run: number;
  severity: string;
}
const read = <T>(file: string, none: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : none);

// The first result of each model, case and run that is one.
export const kept = (all: ReadonlyArray<Result>) => {
  const seen = new Map<string, Result>();
  for (const r of all) {
    const name = `${r.model} ${r.case} ${r.run}`;
    if (r.status !== "infra" && !seen.has(name)) seen.set(name, r);
  }
  return [...seen.values()];
};

const LABEL = /^(hit:[a-z](,[a-z])*|unclear:[a-z]|other|false|doubt|note)$/;
// What a finding may be called: defects only where there are some, and `false` or
// `doubt` only for a blocking one on a clean case.
export const allowed = (label: string, it: Case, severity: string) => {
  if (!LABEL.test(label)) return false;
  const [kind, ids] = label.split(":");
  if (ids) return ids.split(",").every((id) => it.defects.some((d) => d.id === id));
  if (it.defects.length) return kind === "other";
  return severity === "blocking" ? kind === "false" || kind === "doubt" : kind === "note";
};

const share = (part: number, of: number) => (of ? `${part}/${of} (${Math.round((100 * part) / of)}%)` : "-");
const middle = (all: ReadonlyArray<number>) => {
  const sorted = all.toSorted((a, b) => a - b);
  return (sorted[Math.floor((all.length - 1) / 2)] + sorted[Math.floor(all.length / 2)]) / 2;
};

export const row = (
  model: string,
  runs: ReadonlyArray<Result>,
  cases: ReadonlyMap<string, Case>,
  labels: Readonly<Record<string, string>>,
  key: Readonly<Record<string, Key>>,
  // From the logs, not from the kept runs: an interrupted attempt still cost money.
  spent: { reported: number; unreported: number },
) => {
  const mine = runs.filter((r) => r.model === model);
  const hits = new Map<string, Set<number>>();
  const blocking = new Set<string>();
  const unclear = new Set<string>();
  const alarms = new Set<string>();
  const doubts = new Set<string>();
  let other = 0;
  for (const [id, at] of Object.entries(key)) {
    if (at.model !== model) continue;
    const [kind, ids = ""] = (labels[id] ?? "").split(":");
    const run = `${at.case} ${at.run}`;
    for (const defect of ids.split(",").filter(Boolean)) {
      const name = `${at.case} ${defect}`;
      if (kind === "unclear") unclear.add(`${name} ${at.run}`);
      else {
        hits.set(name, (hits.get(name) ?? new Set()).add(at.run));
        if (at.severity === "blocking") blocking.add(`${name} ${at.run}`);
      }
    }
    if (kind === "false") alarms.add(run);
    if (kind === "doubt") doubts.add(run);
    if (kind === "other") other += 1;
  }
  const defects = (r: Result) => cases.get(r.case)?.defects.length ?? 0;
  const chances = mine.reduce((sum, r) => sum + defects(r), 0);
  const found = [...hits.values()].reduce((sum, at) => sum + at.size, 0);
  const both = [...hits.values()].filter((at) => at.size > 1).length;
  const first = mine.filter((r) => r.run === 1);
  const known = [...new Set(mine.map((r) => r.case))].reduce(
    (sum, id) => sum + (cases.get(id)?.defects.length ?? 0),
    0,
  );
  const paired = first
    .filter((r) => mine.some((s) => s.case === r.case && s.run === 2))
    .reduce((sum, r) => sum + defects(r), 0);
  const maybe = [...unclear].filter(
    (name) => !hits.get(name.replace(/ \d+$/, ""))?.has(Number(name.split(" ").at(-1))),
  );
  const clean = mine.filter((r) => defects(r) === 0);
  return {
    model,
    runs: mine.length,
    found: share(found, chances),
    "with unclear": share(found + maybe.length, chances),
    blocking: share(blocking.size, chances),
    either: share(hits.size, known),
    both: share(both, paired),
    "false alarms": share(alarms.size, clean.length),
    doubt: String(doubts.size),
    other: String(other),
    "list cost": `$${spent.reported.toFixed(2)}`,
    unreported: `$${spent.unreported.toFixed(2)}`,
    "cost a run": mine.length ? `$${(spent.reported / mine.length).toFixed(3)}` : "-",
    "cost a defect": found ? `$${(spent.reported / found).toFixed(2)}` : "-",
    "median time": mine.length ? `${middle(mine.map((r) => r.seconds))} s` : "-",
  };
};

const main = () => {
  const [verb, dir] = process.argv.slice(2);
  if (!dir || (verb !== "blind" && verb !== "table")) throw new Error("usage: score.ts blind|table DIR");
  const archive = resolve(dir);
  const runsDir = join(archive, "runs");
  const folders = verb === "table" && existsSync(runsDir) ? readdirSync(runsDir) : [];
  const models = folders.filter((model) => {
    const dir = join(runsDir, model);
    return readdirSync(dir).some((run) => ["result.json", "log.jsonl"].some((f) => existsSync(join(dir, run, f))));
  });
  if (verb === "table" && !models.length) throw new Error(`no runs to score in ${archive}`);
  const cases = new Map(
    readdirSync(join(archive, "cases"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => read<Case>(join(archive, "cases", name), {} as Case))
      .map((it) => [it.id, it]),
  );
  const runs = kept(results(archive));
  const keys = join(archive, "key.json");
  const key = read<Record<string, Key & { text: string }>>(keys, {});
  const labels = read<Record<string, string>>(join(archive, "labels.json"), {});
  const text = (r: Result, f: Finding) => JSON.stringify([r.model, r.case, r.run, f]);
  const expected = new Set(runs.flatMap((r) => r.findings.map((f) => text(r, f))));

  if (verb === "blind") {
    for (const [id, at] of Object.entries(key)) if (!expected.has(at.text)) delete key[id];
    const known = new Set(Object.values(key).map((at) => at.text));
    for (const r of runs)
      for (const f of r.findings)
        if (!known.has(text(r, f))) {
          const id = randomBytes(8).toString("hex");
          known.add(text(r, f));
          key[id] = {
            model: r.model,
            case: r.case,
            run: r.run,
            severity: f.severity,
            text: text(r, f),
          };
        }
    writeFileSync(keys, JSON.stringify(key, null, 1));
    const out = [...cases.values()].flatMap((it) => [
      `\n# ${it.id}\n${it.goal}`,
      ...it.defects.map((d) => `**${d.id}** ${d.where}: ${d.what}`),
      ...Object.entries(key)
        .filter(([id, at]) => at.case === it.id && !labels[id])
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, at]) => {
          const f = (JSON.parse(at.text) as [string, string, number, Finding])[3];
          return `- ${id} [${f.severity}] ${f.file}:${f.line} ${f.problem}\n    evidence: ${f.evidence}`;
        }),
    ]);
    writeFileSync(join(archive, "blind.md"), `${out.join("\n")}\n`);
    console.log(`${Object.keys(key).filter((id) => !labels[id]).length} findings to label in ${archive}/blind.md`);
    return;
  }
  const known = new Set(Object.values(key).map((at) => at.text));
  if (known.size !== expected.size || [...expected].some((t) => !known.has(t)))
    throw new Error("runs changed: run blind again before scoring");
  const bad = Object.entries(key).flatMap(([id, at]) => {
    const it = cases.get(at.case);
    return it && allowed(labels[id] ?? "", it, at.severity) ? [] : [`${id} (${at.case}): ${labels[id] ?? "no label"}`];
  });
  if (bad.length) throw new Error(`fix these labels first:\n${bad.join("\n")}`);
  // A model's folder, not its kept runs, puts it in the table: attempts that all broke still cost money.
  const rows = models.map((dir) =>
    row(
      dir.replace("_", "/"),
      runs,
      cases,
      labels,
      key,
      spending(archive, (folder) => folder === dir),
    ),
  );
  const names = Object.keys(rows[0]) as Array<keyof (typeof rows)[number]>;
  console.log(`| ${names.join(" | ")} |\n|${names.map(() => "---").join("|")}|`);
  for (const r of rows) console.log(`| ${names.map((name) => r[name]).join(" | ")} |`);
};

if (import.meta.main) main();
