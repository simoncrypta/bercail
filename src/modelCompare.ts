// The models routine's comparison (docs/routines.md#the-models-routine): each
// role's model against the others Pi can run, by Artificial Analysis's
// Intelligence Index. No I/O. A finding's text is what the runner hashes, so it
// holds only what should wake Shep when it moves: the models, their scores and
// their costs, never a speed, a rank or a date.

import { modelFamily } from "../bstack/pi/extensions/model-pin.ts";

export const reviewRole = (role: string) => /^(judge|fallback-(judge-|sonnet|glm))/.test(role);

// When a model looks better, in one place. The index is in whole points, and
// one point is noise.
const CLEARLY = {
  // This many points above is a clearly higher score.
  higher: 3,
  // This many points below still counts as about the same score,
  same: 1,
  // and at most this share of the cost per task as clearly cheaper.
  cost: 0.5,
};
// The models one finding names, best first.
const NAMED = 3;

export const SOURCE = "https://artificialanalysis.ai/";

// A row of Artificial Analysis's list: one model at one effort, which its name ends in.
export interface Score {
  readonly name: string;
  readonly index: number | null;
  // Dollars per index task, at list price.
  readonly cost: number | null;
}

export interface Role {
  readonly role: string;
  // Pi's provider/model, and the effort the role runs it at.
  readonly model: string;
  readonly effort: string;
  // The providers another model may come from, or all of them.
  readonly providers?: ReadonlySet<string>;
}

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
// A model listed at no effort has one setting, whatever effort the role asks for.
const ANY = "";

type Listed = Pick<Score, "cost"> & { readonly index: number };
// Two digits, so a cent more on a price list is not a change.
const rounded = (cost: number) => Number(cost.toPrecision(2));
type Levels = Map<string, Listed>;

// "Claude Opus 5.6" and claude-opus-5-6 are one key. "Command A+" is not "Command A".
export const keyOf = (name: string) =>
  name
    .toLowerCase()
    .replaceAll("+", " plus ")
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
export const piKey = (id: string) => keyOf(id.slice(id.indexOf("/") + 1));

export const SKIP_RULE =
  /^(provider:)?([A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)(?::except=(shep|lead|builder|judge|fallback-(?:gpt|claude|sonnet|glm|(?:shep|lead|builder|judge)-[1-9]\d*)))?$/;

const skips = (rule: string) => {
  const [, provider, name = "", except] = SKIP_RULE.exec(rule) ?? [];
  if (provider) {
    return (role: string, id: string) => role !== except && id.startsWith(`${name}/`);
  }
  const family = keyOf(name);
  return (role: string, id: string) => {
    // A route may include a vendor between the provider and the model.
    const model = keyOf(id.slice(id.lastIndexOf("/") + 1));
    return role !== except && (model === family || model.startsWith(`${family}-`));
  };
};

// The model and effort a row's name gives, or undefined when its brackets say
// something else, such as a date: that is another release, never guessed at.
const parsed = (name: string) => {
  const [, model = "", brackets = ""] = /^(.*?)(?:\s*\(([^()]*)\))?$/.exec(name) ?? [];
  const said = brackets
    .toLowerCase()
    .split(", ")
    .filter((part) => part !== "default fallback");
  const [word = ""] = said;
  const level = word === "non-reasoning" ? "off" : word === "reasoning" ? ANY : word;
  return said.length <= 1 && (level === ANY || LEVELS.includes(level)) ? { key: keyOf(model), level } : undefined;
};

// Each model's scores by effort. A name listed with no score is there, empty.
const listed = (scores: ReadonlyArray<Score>) => {
  const models = new Map<string, Levels>();
  const twice = new Set<string>();
  const byEffort = new Set<string>();
  for (const { name, index, cost } of scores) {
    const row = parsed(name);
    if (row === undefined) {
      continue;
    }
    const levels = models.get(row.key) ?? (new Map() as Levels);
    models.set(row.key, levels);
    if (row.level !== ANY && row.level !== "off") {
      byEffort.add(row.key);
    }
    if (index !== null) {
      if (levels.has(row.level)) {
        twice.add(row.key);
      }
      // A cost of 0 is one it does not know.
      levels.set(row.level, { index, cost: cost ? rounded(cost) : null });
    }
  }
  // Two scores for one model at one effort: which is Pi's is a guess.
  for (const key of twice) {
    models.delete(key);
  }
  // Listed by effort too, so a row that names none is not its one setting.
  for (const key of byEffort) {
    models.get(key)?.delete(ANY);
  }
  return models;
};

// Both models' scores at one effort: the role's where both list it, else the
// nearest both do, the lower on a tie. One with a single setting has that
// score at any effort but off, and the text says so. None in common is no comparison.
const pairAt = (now: Levels, other: Levels, effort: string) =>
  LEVELS.flatMap((level, i) => {
    const rest = level === "off" ? level : ANY;
    const mine = now.get(level) ?? now.get(rest);
    const its = other.get(level) ?? other.get(rest);
    const single = now.has(level) && other.has(level) ? "" : " (one is listed at a single setting)";
    return mine && its ? [{ level: level + single, away: Math.abs(i - LEVELS.indexOf(effort)), mine, its }] : [];
  }).toSorted((a, b) => a.away - b.away)[0];

const dollars = (cost: number | null) => (cost === null ? "unknown" : `$${cost}`);

const why = (mine: Listed, its: Listed) => {
  if (its.index >= mine.index + CLEARLY.higher) {
    return "scores clearly higher";
  }
  const cheaper = mine.cost !== null && its.cost !== null && its.cost <= mine.cost * CLEARLY.cost;
  return cheaper && its.index >= mine.index - CLEARLY.same ? "scores about the same for much less" : undefined;
};

// A finding for each role another model looks better for, and one for what could not
// be compared: a role's model with no score, and each of RUNNABLE that has no name there.
export const compareModels = (
  version: number,
  scores: ReadonlyArray<Score>,
  roles: ReadonlyArray<Role>,
  runnable: ReadonlyArray<string>,
  skip: ReadonlyArray<string> = [],
  context?: (role: string, current: string, others: ReadonlyArray<string>) => string,
) => {
  const excluded = skip.map(skips);
  const lead = roles.find(({ role }) => role === "lead");
  if (lead) {
    excluded.push((role, id) => reviewRole(role) && modelFamily(id) === modelFamily(lead.model));
  }
  const models = listed(scores);
  const from = `Artificial Analysis Intelligence Index ${version}, ${SOURCE}`;
  const findings: Array<{ key: string; title: string; detail: string; context?: string }> = [];
  const unscored: Array<string> = [];
  for (const { role, model, effort, providers } of roles) {
    const key = piKey(model);
    const now = models.get(key);
    if (!now?.size) {
      unscored.push(`${role} (${model})`);
      continue;
    }
    // One model from two providers is named once, from the first by name.
    const seen = new Set([key]);
    const better = runnable
      .filter((id) => !excluded.some((skip) => skip(role, id)))
      .toSorted()
      .flatMap((id) => {
        const other = piKey(id);
        if (seen.has(other) || (providers && !providers.has(id.split("/", 1)[0] ?? ""))) {
          return [];
        }
        seen.add(other);
        const pair = pairAt(now, models.get(other) ?? new Map(), effort);
        const reason = pair && why(pair.mine, pair.its);
        return pair && reason ? [{ id, reason, ...pair }] : [];
      })
      .sort(
        (a, b) =>
          b.its.index - a.its.index || (a.its.cost ?? Infinity) - (b.its.cost ?? Infinity) || (a.id < b.id ? -1 : 1),
      )
      .slice(0, NAMED);
    const [best] = better;
    if (best) {
      const ids = better.map(({ id }) => id);
      findings.push({
        key: `model:${role}`,
        ...(context && { context: context(role, model, ids) }),
        title: `${role}: ${best.id} looks better than ${model}`,
        detail: [
          `${role} runs ${model} at ${effort}`,
          ...better.map(
            ({ id, reason, level, mine, its }) =>
              `${id} ${reason} at ${level}: ${its.index} against ${mine.index}, ${dollars(its.cost)} against ${dollars(mine.cost)} a task`,
          ),
          from,
        ].join("; "),
      });
    }
  }
  const unmatched = runnable.filter((id) => !models.has(piKey(id))).sort();
  if (unscored.length > 0 || unmatched.length > 0) {
    findings.push({
      key: "models:not-compared",
      title: `${unscored.length} roles and ${unmatched.length} models not compared`,
      detail: [
        ...(unscored.length > 0 ? [`no score for the model of ${unscored.join(", ")}`] : []),
        ...(unmatched.length > 0 ? [`no model of that name for ${unmatched.join(", ")}`] : []),
        from,
      ].join("; "),
    });
  }
  return findings;
};
