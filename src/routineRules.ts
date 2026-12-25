// The rules routine's query, run = "rules" (docs/routines.md#the-rules-routine).
// It only reads: Shep's standing rules, hc's terminals, and the question ledger.
// It prints a finding a line for each rule that no longer applies, with why;
// Shep asks before it forgets any (shep/SHEP.md). It keeps no state.
//
// A source that fails fails the run: a run that left its findings out would
// drop their hashes, and the next one would send them again as new.
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { at, compact, isJsonObject, jsonOf } from "./json.ts";
import { failed, localStamp, out } from "./routineList.ts";
import { now as wallClock } from "./routineRun.ts";
import { quiet, stateDir } from "./shep/context.ts";
import { hc } from "./shep/sources.ts";
import { savedRules } from "./shep/store.ts";
import { shepQuestion } from "./shepQuestion.ts";

interface Rule {
  readonly key: string;
  // The rule as bercail shep list prints it: DATE [SCOPE] RULE.
  readonly line: string;
  readonly date: string;
  readonly scope: string;
  readonly rule: string;
  readonly words: ReadonlySet<string>;
  readonly text: string;
  readonly reasons: Array<string>;
}

// The patterns came from jq, whose \w and \b know every letter, not only
// ASCII's: \w stands for them inside a class.
const WORD = String.raw`\p{Alphabetic}\p{M}\p{Nd}\p{Pc}¹²³¼½¾`;
const EDGE = `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`;
const re = (source: string, flags = "") =>
  new RegExp(source.replaceAll(String.raw`\w`, WORD).replaceAll(String.raw`\b`, EDGE), `${flags}su`);
const D = "[0-9]{4}-[0-9]{2}-[0-9]{2}";

const lower = (s: string) => s.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());
const listed = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const STOP = new Set(
  (
    "the and for that this with from when then than are was has have his her its not but can may any all each into " +
    "also too you your they them what which who will would should shep simon"
  ).split(" "),
);
const wordsOf = (text: string) =>
  new Set((lower(text).match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !/^[0-9]+$/.test(w) && !STOP.has(w)));

// When a day, a night or a weekend is over, as "YYYY-MM-DDTHH" on the local
// clock: a night at noon the next day, a weekend at noon on its Monday. A
// date that is none, 2026-13-45, has no end, and a year is not padded, as jq
// wrote it: 0026-01-01 is never past.
const span = (say: string, hour: string, days: (date: Date) => number) => (date: string) => {
  const end = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(end.getTime())) {
    return [];
  }
  end.setUTCDate(end.getUTCDate() + days(end));
  return [{ say: `${say} ${date}`, end: `${end.getUTCFullYear()}${end.toISOString().slice(-20, -14)}T${hour}` }];
};
const day = span("for", "00", () => 1);
const until = span("until", "00", () => 1);
const night = span("for the night of", "12", () => 1);
const weekend = span("for the weekend from", "12", (date) => 8 - (date.getUTCDay() || 7));

const GIVEN = re(String.raw`\([^()]*, (?:on )?${D}(?: night)?(?![0-9])`, "g");
const GOES_ON = re(String.raw`\b(?:then|after(?:wards?)?)\b|[.;,] (?:from|starting)\b`, "i");
const NIGHT_OF = re(String.raw`\bnight of (${D})(?![0-9])`, "gi");
const DATED_NIGHT = re(String.raw`(?:^|[^\w-])(${D})(?:/[0-9]{1,2})? night\b`, "gi");
const OVERNIGHT = re(String.raw`^overnight (${D})(?::| \()`, "gi");
const ON = re(String.raw`\bon (${D})(?![0-9])`, "gi");
const DATED = re(String.raw`^(${D})(?::| \()`, "g");
const REPO_DATED = re(String.raw`^([\w.-]+), (${D}):`);
const UNTIL = re(String.raw`^until (${D})(?:[:,]| \()`, "gi");
const WEEKEND = re(String.raw`^weekend from (${D})(?::| \()`, "gi");
const TONIGHT = re(String.raw`\b(?:tonight|going to sleep|during the night|for the night)\b`, "i");
const TODAY = re(String.raw`\b(?:for today|today only|just today)\b`, "i");

const dates = (text: string, pattern: RegExp) => Array.from(text.matchAll(pattern), (m) => m[1]);

// Each day, night and weekend the rule is for. A date the rule gives wins
// over tonight or today, which count from the day it was remembered. A bare
// date is no cue, and neither is a today that starts something, nor a date
// that says when the rule was given: (Simon, 2026-12-08 night).
const cues = ({ date, rule }: Rule, repos: ReadonlySet<string>) => {
  const said = rule.replaceAll(GIVEN, "(");
  // What an overnight, until or weekend rule says of the time after it still
  // applies, and so does one that goes on: Overnight 2026-12-03 to 2026-12-30.
  const only = GOES_ON.test(said) ? "" : said;
  // bercail, 2026-11-25: a date after a word that is no repo is no cue.
  const [, repo, repoDate] = REPO_DATED.exec(said) ?? [];
  const given = [
    ...[...dates(said, NIGHT_OF), ...dates(said, DATED_NIGHT), ...dates(only, OVERNIGHT)].flatMap(night),
    ...[...dates(said, ON), ...dates(said, DATED), ...(repos.has(repo) ? [repoDate] : [])].flatMap(day),
    ...dates(only, UNTIL).flatMap(until),
    ...dates(only, WEEKEND).flatMap(weekend),
  ];
  return given.length > 0
    ? given
    : [...(TONIGHT.test(rule) ? night(date) : []), ...(TODAY.test(rule) ? day(date) : [])];
};

const HOLDS = re(String.raw`\buntil (?:[\w]+ ){1,3}says?\b`, "i");
// Past once all of them are, unless it holds until he says otherwise.
const past = (rule: Rule, repos: ReadonlySet<string>, now: string) => {
  const all = HOLDS.test(rule.rule) ? [] : cues(rule, repos);
  return all.length > 0 && all.every((cue) => cue.end <= now)
    ? [`${all.reduce((last, cue) => (cue.end >= last.end ? cue : last)).say}, now past`]
    : [];
};

const DESK = re(String.raw`\bdesks?\b`, "i");
const ELSEWHERE = re(String.raw`/t[0-9][0-9a-z]*\b`, "i");
const DESK_ID = re(String.raw`(?:^|[^\w/-])(t[0-9][0-9a-z]*)\b`, "gi");
// The desks it is for: its scope, and each id beside the word desk. A rule
// that also names a desk on another machine, vps/t1aa, is not looked up:
// hc may not list the desks of that machine, so it may be live.
const gone = ({ scope, rule }: Rule, desks: ReadonlySet<unknown>) => {
  const says = DESK.test(rule);
  if (says && ELSEWHERE.test(rule)) {
    return [];
  }
  const ids = [
    ...(/^t[0-9][0-9a-z]*$/i.test(scope) ? [scope] : []),
    ...(says ? Array.from(rule.matchAll(DESK_ID), (m) => m[1]) : []),
  ];
  const named = [...new Set(ids.map(lower))];
  return named.length > 0 && !named.some((id) => desks.has(id))
    ? [`for desk${named.length > 1 ? "s" : ""} ${listed(named)}, which hc no longer has`]
    : [];
};

const ONCE = re(
  String.raw`\bonce(?:$|[\p{P}\p{S}]| (?:only|on|for|per|more|again|without|as|and|or|to|in)\b)|\b(?:one-time|one time|single-use|a single)\b`,
  "i",
);
const CARD = re(String.raw`\bQ([0-9]+)(?:@([0-9]+))?\b`, "gi");
type Claim = { readonly id: string; readonly revision: number; readonly at: string };
// A permission for one use, and a card it names was claimed. "Once Q1@1 is
// claimed, ..." is a condition, not one use.
const used = ({ rule }: Rule, claims: ReadonlyArray<Claim>) => {
  for (const [, id, revision] of ONCE.test(rule) ? rule.matchAll(CARD) : []) {
    const claim = claims.find((c) => c.id === `Q${id}` && (!revision || String(c.revision) === revision));
    if (claim) {
      return [`names ${claim.id}@${claim.revision}, a once-only permission used on ${claim.at.slice(0, 10)}`];
    }
  }
  return [];
};

const RESET = re(String.raw`^([\w .-]+?)(?:['’]s)? (?:capacity|limit|usage) has reset(?: \([^()]*\))?(?=[.:;]|$)`, "i");
const OUT = re(String.raw`^while ([\w .-]+?) is out of capacity\b`, "i");
const CLAUDE = re(String.raw`^(?:opus|sonnet|haiku|fable)\b`);
const OVER = re(String.raw`(?:^|[.:;] )the until-(${D}) ([^.:;]*?) (?:is|are) over(?=[.,;]|$)`, "i");
const LIMITED = re(`^until (${D})(?![0-9])`, "i");
// Whether LATER says that RULE, an earlier one, is over: that the capacity
// RULE waits for has reset, with no "for Shep only" after it, or that the
// until-DATE limit is over, named in words RULE has. Opus is a Claude model, so
// a Claude reset ends its wait too.
const ends = (later: Rule, rule: Rule) => {
  const back = RESET.exec(later.rule)?.[1];
  const out = OUT.exec(rule.rule)?.[1];
  if (back !== undefined && out !== undefined) {
    const [reset, waits] = [lower(back), lower(out)];
    if (reset === waits || (reset === "claude" && CLAUDE.test(waits))) {
      return true;
    }
  }
  const [, date, subject = ""] = OVER.exec(later.rule) ?? [];
  const what = [...wordsOf(subject)].filter((w) => !["limit", "only", "rule"].includes(w));
  return (
    date !== undefined &&
    LIMITED.exec(rule.rule)?.[1] === date &&
    what.length > 0 &&
    what.every((w) => rule.words.has(w))
  );
};

// Maybe covered by a later rule of its scope or of all: one that says the
// same, or shares most of its words. That only names the pair: Shep judges.
// Of those, the one sharing the most, and the earliest of them.
const covering = (rule: Rule, wider: ReadonlyArray<Rule>) =>
  wider
    .flatMap((later) => {
      const shared = [...rule.words].filter((w) => later.words.has(w)).length;
      const same = later.text === rule.text || (shared >= 4 && shared * 5 >= 3 * rule.words.size);
      return same && later.reasons.length === 0 ? [{ later, shared }] : [];
    })
    .sort((a, b) => b.shared - a.shared)[0]?.later;

const RULE = re(String.raw`^(${D}) \[([^\]]*)\] (.*)$`);

export const routineRules = Effect.gen(function* () {
  const now = localStamp(yield* wallClock)
    .slice(0, 13)
    .replace(" ", "T");

  // The desks hc has, and each card whose approval was claimed: by a push, by a
  // guard card's worker, or by a land chain.
  const terminals = at(
    yield* hc(["ls", "--json"]).pipe(
      Effect.flatMap(jsonOf),
      Effect.orElseSucceed(() => undefined),
    ),
    "terminals",
  );
  if (!Array.isArray(terminals) || !terminals.every(isJsonObject)) {
    return yield* failed("hc did not list its terminals (hc ls --json)");
  }
  const desks = new Set(terminals.map((terminal) => terminal.address));
  const asked = yield* shepQuestion(["json"]).pipe(quiet);
  const questions = at(asked.code === 0 ? yield* jsonOf(asked.stdout) : undefined, "questions");
  if (!Array.isArray(questions) || !questions.every(isJsonObject)) {
    return yield* failed("the question ledger could not be read (bercail shep questions --json --all)");
  }
  const claims = questions.flatMap(({ id, revision, pushed, guardClaim, landing }) => {
    const claimed = at(pushed, "at") ?? at(guardClaim, "at") ?? at(at(landing, "claim"), "at");
    return typeof id === "string" && typeof revision === "number" && typeof claimed === "string"
      ? [{ id, revision, at: claimed }]
      : [];
  });
  const prefs = `${yield* stateDir}/preferences.md`;
  const lines = yield* savedRules.pipe(Effect.mapError(() => failed(`could not read ${prefs}`)));

  // In the order bercail shep list numbers them. The key is a hash of the
  // rule's text, never its number: a number shifts when an earlier rule is forgotten.
  const rules = lines.flatMap((saved): Array<Rule> => {
    const line = saved.slice(2);
    const [, date, scope, rule] = RULE.exec(line) ?? [];
    return rule === undefined
      ? []
      : [
          {
            key: createHash("sha256").update(line).digest("hex").slice(0, 12),
            line,
            date,
            scope,
            rule,
            words: wordsOf(rule),
            text: lower(rule).replace(/\.$/, ""),
            reasons: [],
          },
        ];
  });
  const repos = new Set(rules.map(({ scope }) => scope.slice(scope.lastIndexOf("/") + 1)));
  for (const rule of rules) {
    rule.reasons.push(...past(rule, repos, now), ...gone(rule, desks), ...used(rule, claims));
  }
  // From the last rule back, so the covering rule is one that stays, with no
  // reason of its own.
  for (const [i, rule] of [...rules.entries()].reverse()) {
    const wider = rules.slice(i + 1).filter(({ scope }) => scope === rule.scope || scope === "all");
    const over = wider.find((later) => ends(later, rule));
    const covers = covering(rule, wider);
    rule.reasons.push(
      ...(over ? [`a later rule of the same or wider scope says it is over: ${over.line}`] : []),
      ...(covers ? [`may be covered by a later rule of the same or wider scope: ${covers.line}`] : []),
    );
  }
  // A line there twice has one key, and the runner refuses a key twice.
  const found = new Map<string, string>();
  for (const { key, line, reasons } of rules) {
    if (reasons.length > 0 && !found.has(key)) {
      const why = reasons.join("; ");
      found.set(key, `${compact({ key: `rules:${key}`, title: why[0].toUpperCase() + why.slice(1), detail: line })}\n`);
    }
  }
  yield* out([...found.values()].join(""));
});
