// The rules routine (src/routineRules.ts) on standing rules Simon gave Shep:
// which it finds past or ended by a later rule, and which it leaves. The rest
// of the routine is in routine_rules.bats. A stand-in for hc and for the
// clock; the real query, runner and question CLI, in a scratch HOME.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const GLKVM_WEEKEND =
  "2026-12-04 [all] Weekend from 2026-12-04: Simon is away from the GLKVM. Keep working on lesentiel work that does not need the GLKVM, and on open bercail issues, including the dependency-upgrade GitHub issues.";
const LEFTLANE =
  "2026-12-08 [repo] Leave leftlane desks as they are (Simon, 2026-12-08 night): no follow-ups, cleanups or new work on them until he says otherwise.";
const CLAUDE_OUT =
  "2026-12-15 [all] While Claude is out of capacity use no Claude models, including Fable judges. Use GPT for all roles, including builders and judges; keep reviews independent of the author. Simon switched the judge to GPT (2026-12-15).";
const OPUS_OUT =
  "2026-12-15 [all] While Opus is out of capacity, continue with GPT 6.3 Astra for Shep and all desks, including new desks (Simon, 2026-12-15).";
const CLAUDE_BACK =
  "2026-12-16 [all] Claude capacity has reset: return to default routing. GPT-only should guide Shep and desks to dispatch only GPT models, not prevent any model from working in a session.";
const UNTIL_23 =
  "2026-12-19 [all] Until 2026-12-23 (4 days from 2026-12-19), Claude usage is nearly out: desks use GPT Astra (continue the ts-effect desk on it), and Claude stays only for Shep.";
const UNTIL_23_OVER =
  "2026-12-20 [all] Claude usage has reset (Simon, 2026-12-20): the until-2026-12-23 'Claude only for Shep' limit is over, so Claude models (Fable judges included) may run again. Default routing still holds: desks on GPT Astra unless Simon names a model.";

const endedBy = (rule: string) => `A later rule of the same or wider scope says it is over: ${rule}`;

function rules(ctx: TestContext) {
  const { home, env, stub, run, need, needCompiled } = isolate();
  need(ctx, "jq", "flock", "sha256sum");
  needCompiled(ctx);
  const state = join(home, ".local/state/bercail/shep");
  const config = join(home, ".config/bercail");
  for (const path of [state, config]) mkdirSync(path, { recursive: true });
  writeFileSync(join(config, "config.toml"), '[routine.rules]\nrun = "rules"\nat = "12:30"\n');
  stub("hc", `[ "$*" = "ls --json" ] || exit 2\necho '{"terminals":[]}'`);
  env.HC_BIN = "hc";
  env.BERCAIL_ROOT = ROOT;

  const at = (now: string, list: string[]) => {
    stub("date", `[ "$1" = "+%s" ] && echo ${Date.parse(`${now}Z`) / 1000} || exec /bin/date "$@"`);
    writeFileSync(join(state, "preferences.md"), list.map((rule) => `- ${rule}\n`).join(""));
  };
  const checked = (argv: string[]) => {
    const { status, output } = run(argv, { cwd: home });
    expect(status, output).toBe(0);
    return output;
  };
  // What the query finds in LIST at NOW, as [rule, why].
  const finds = (now: string, list: string[]) => {
    at(now, list);
    return checked(["node", join(ROOT, "src/main.ts"), "routine", "query", "rules", "rules"])
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { title: string; detail: string })
      .map(({ title, detail }) => [detail, title]);
  };
  // The outcome line of a run the runner keeps.
  const routine = (now: string, list: string[]) => {
    at(now, list);
    return checked([join(ROOT, "bin/bercail"), "routine", "run", "rules"]);
  };
  return { finds, routine };
}

it("finds an overnight rule from noon the next day", (ctx) => {
  const { finds } = rules(ctx);
  const first =
    "2026-12-03 [all] Overnight 2026-12-03: Simon is asleep; keep working on bercail and lesentiel through the night (start desks on ready work, land what the rules allow, queue his LGTMs and decisions as cards for the morning).";
  const last =
    "2026-12-20 [repo] Overnight 2026-12-20 (Simon asleep): once Gpt-lead-sol-judge_Bercail's Sol fix is in, keep going without him: get the GPT Astra desks reviewed on Sol, land what the rules allow, start desks on ready bercail work, queue his LGTMs and decisions as cards for the morning. ('make sure you have everything to continue... without me')";
  const past = (rule: string, day: string) => [rule, `For the night of ${day}, now past`];
  expect(finds("2026-12-21T11:59:00", [first, last])).toEqual([past(first, "2026-12-03")]);
  expect(finds("2026-12-21T12:00:00", [first, last])).toEqual([past(first, "2026-12-03"), past(last, "2026-12-20")]);
});

it("finds a weekend rule from noon on the Monday after it", (ctx) => {
  const { finds } = rules(ctx);
  expect(finds("2026-12-07T11:59:00", [GLKVM_WEEKEND])).toEqual([]);
  expect(finds("2026-12-07T12:00:00", [GLKVM_WEEKEND])).toEqual([
    [GLKVM_WEEKEND, "For the weekend from 2026-12-04, now past"],
  ]);
});

it("finds an until rule once its last day is over", (ctx) => {
  const { finds } = rules(ctx);
  expect(finds("2026-12-23T23:59:00", [UNTIL_23])).toEqual([]);
  expect(finds("2026-12-24T00:00:00", [UNTIL_23])).toEqual([[UNTIL_23, "Until 2026-12-23, now past"]]);
});

it("leaves an overnight, until or weekend rule that goes on past its date, or says what comes after", (ctx) => {
  const { finds } = rules(ctx);
  expect(
    finds("2026-12-24T12:00:00", [
      "2026-12-01 [all] Until 2026-12-10, merge nothing; after that, merge on green.",
      "2026-12-01 [all] Until 2026-12-10: desks use Astra. From 2026-12-11, desks use Opus.",
      "2026-12-01 [all] Until 2026-12-10 or the next release, merge nothing.",
      "2026-12-03 [all] Overnight 2026-12-03: leave the kvm repo alone. After that, its jobs may run again.",
      "2026-12-03 [all] Overnight 2026-12-03 to 2026-12-30: keep working on bercail.",
      "2026-12-04 [all] Weekend from 2026-12-04: no deploys, then deploy only on Mondays.",
    ]),
  ).toEqual([]);
});

it("finds a repo's one-day rule, and no rule whose date follows another word", (ctx) => {
  const { finds } = rules(ctx);
  const clearOut =
    "2026-11-25 [repo] bercail, 2026-11-25: only Focus-to-hover stays in progress. Every other pending or blocked desk is to be cleared: Simon LGTMs them (through their cards), and Shep gets nothing left pending or blocked.";
  expect(
    finds("2026-12-20T12:30:00", [
      "2026-11-12 [bercail] Merge finished desk work straight to master and push; only v* tags release, and tag only when Simon asks.",
      clearOut,
      "2026-11-25 [repo] Simon, 2026-11-25: never merge anything in leftlane_app.",
    ]),
  ).toEqual([[clearOut, "For 2026-11-25, now past"]]);
});

it("finds a while-out-of-capacity rule once a later rule says that capacity, or its family's, has reset", (ctx) => {
  const { finds } = rules(ctx);
  expect(finds("2026-12-20T12:30:00", [CLAUDE_OUT, OPUS_OUT])).toEqual([]);
  expect(finds("2026-12-20T12:30:00", [CLAUDE_OUT, OPUS_OUT, CLAUDE_BACK])).toEqual([
    [CLAUDE_OUT, endedBy(CLAUDE_BACK)],
    [OPUS_OUT, endedBy(CLAUDE_BACK)],
  ]);
});

it("leaves a while-out-of-capacity rule when the reset came before it, is of something else, is a condition, or is for another scope", (ctx) => {
  const { finds } = rules(ctx);
  expect(
    finds("2026-12-20T12:30:00", [
      CLAUDE_BACK,
      CLAUDE_OUT,
      "2026-12-17 [all] Opus capacity has reset: use it for Shep.",
      "2026-12-17 [all] GPT's limit has reset.",
      "2026-12-17 [all] Tell Simon once Claude capacity has reset.",
      "2026-12-17 [all] Claude capacity has reset for Shep only; desks stay on GPT.",
      "2026-12-18 [all] Claude usage has reset to 40%: still be frugal.",
      "2026-12-17 [lesentiel] Claude capacity has reset.",
    ]),
  ).toEqual([]);
});

it("finds an until rule a later rule ends early, by its date and subject", (ctx) => {
  const { finds } = rules(ctx);
  expect(
    finds("2026-12-20T12:30:00", [
      UNTIL_23,
      "2026-12-19 [all] Until 2026-12-23, only deploy on Fridays.",
      "2026-12-19 [all] Until 2026-12-30, Claude stays only for Shep.",
      UNTIL_23_OVER,
    ]),
  ).toEqual([[UNTIL_23, endedBy(UNTIL_23_OVER)]]);
});

it("leaves an until rule when a later rule only says what to do once it is over, or ends another limit of that date", (ctx) => {
  const { finds } = rules(ctx);
  for (const later of [
    "2026-12-20 [all] Once the until-2026-12-23 Claude limit is over, go back to Opus.",
    "2026-12-20 [all] Routing: the until-2026-12-23 Claude limit is over once Simon says so.",
    "2026-12-20 [all] The until-2026-12-23 Kitchen deploy freeze for desks is over.",
  ])
    expect(finds("2026-12-20T12:30:00", [UNTIL_23, later])).toEqual([]);
});

it("leaves a rule whose date says when it was given, and one that holds until he says otherwise", (ctx) => {
  const { finds } = rules(ctx);
  expect(
    finds("2026-12-24T12:30:00", [
      LEFTLANE,
      "2026-12-08 [repo] No new work on leftlane desks (Simon, 2026-12-08 night).",
      "2026-12-08 [repo] Tonight, start no leftlane desk, and none after until Simon says otherwise.",
      "2026-11-27 [repo] The GLKVM is offline for a few hours from 2026-11-27 ~21:15 (Simon took it with him). No device tests or sessions on it until Simon says it is back.",
      "2026-12-04 [/home/simoncrypta/Work/leftlane_app] Don't merge anything in leftlane_app (Simon, 2026-12-04).",
      "2026-12-12 [repo] Every night from 22:00 to 08:00 (Simon's local time): keep working on bercail where nothing needs a Windows machine or Simon: start desks on ready work as load allows, land what the rules allow, queue his LGTMs and decisions as cards for the morning. This replaces the dated overnight rules. (Simon, 2026-12-12)",
      "2026-12-22 [repo] Don't start building anything for the new Herdr layout / UI design (Simon, 2026-12-22): planning and decisions only; no slice desks until he says otherwise.",
    ]),
  ).toEqual([]);
});

it("still finds a night named in brackets beside when the rule was given", (ctx) => {
  const { finds } = rules(ctx);
  const tonight =
    "2026-12-21 [repo] Tonight (2026-12-22 night, Simon asleep): focus on closing open threads and desks, and finish the bash-to-Effect TS migration and its cleanup if not done yet. No other new work. (Simon, 2026-12-22)";
  expect(finds("2026-12-23T11:00:00", [tonight])).toEqual([]);
  expect(finds("2026-12-23T12:00:00", [tonight])).toEqual([[tonight, "For the night of 2026-12-22, now past"]]);
});

it("reads an accented letter as part of its word, so no desk is found inside one", (ctx) => {
  const { finds } = rules(ctx);
  expect(
    finds("2026-12-20T12:30:00", ["2026-12-19 [all] Rédesk t9zz first.", "2026-12-19 [all] Use a desk for ét9zz."]),
  ).toEqual([]);
  expect(finds("2026-12-20T12:30:00", ["2026-12-19 [all] Use desk t9zz."])).toHaveLength(1);
});

it("counts a rule found before as changed once it has a new reason, and quiet while its reasons hold", (ctx) => {
  const { routine } = rules(ctx);
  const list = [UNTIL_23, UNTIL_23_OVER];
  expect(routine("2026-12-20T12:30:00", list)).toContain("emitted, 1 found (1 new, 0 changed)");
  expect(routine("2026-12-21T12:30:00", list)).toContain("skipped (quiet), 1 found, nothing new or changed");
  expect(routine("2026-12-24T12:30:00", list)).toContain("emitted, 1 found (0 new, 1 changed)");
});
