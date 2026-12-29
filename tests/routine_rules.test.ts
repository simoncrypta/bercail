// The rules routine (src/routineRules.ts) on standing rules in a scratch
// preferences.md: which it finds, names reasons for, leaves and fails on, as
// bercail routine run runs it. A stand-in for hc and for the clock; the real
// query, runner and question CLI, in a scratch HOME, each test its own.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const DAY = 1795478400; // 2026-11-24 00:00 UTC

function rules(ctx: TestContext) {
  const { dir, home, env, stub, need, needCompiled } = isolate();
  need(ctx, "jq", "flock", "sha256sum");
  needCompiled(ctx);
  // stdout only, as a Bats substitution captures it; stderr stays in detail for failures.
  const run = (argv: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
    const result = spawnSync("bash", ["-c", 'exec "$@"', "run", ...argv], {
      cwd: opts.cwd ?? home,
      env: { ...env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      output: result.stdout,
      detail: result.stderr ? `${result.stdout}\n${result.stderr}` : result.stdout,
    };
  };
  const state = join(home, ".local/state/bercail/shep");
  const config = join(home, ".config/bercail");
  const prefs = join(state, "preferences.md");
  const desks = join(dir, "desks");
  for (const path of [state, config, join(state, "inbox")]) mkdirSync(path, { recursive: true });
  writeFileSync(join(config, "config.toml"), '[routine.rules]\nrun = "rules"\nat = "07:45"\n');
  // hc: ls --json, and nothing else, lists the addresses in $HC_DESKS, one a
  // line. $HC_FAIL: it fails, or as "shape" prints something else.
  stub(
    "hc",
    `[ "$*" = "ls --json" ] || exit 2
case "\${HC_FAIL:-}" in
  "") jq -Rn '{terminals: [inputs | {address: ., state: "live"}]}' "$HC_DESKS" ;;
  shape) echo '[]' ;;
  *) exit 1 ;;
esac`,
  );
  writeFileSync(desks, "");
  env.HC_BIN = join(dir, "bin/hc");
  env.HC_DESKS = desks;
  // clock EPOCH: date +%s says EPOCH from now on.
  const clock = (epoch: number) => {
    stub("date", `[ "$1" = "+%s" ] && echo ${epoch} || exec /bin/date "$@"`);
  };
  clock(DAY + 36000);
  // rule LINE: a standing rule, "DATE [SCOPE] RULE", as bercail shep remember writes it.
  const rule = (line: string) => {
    if (!existsSync(prefs)) writeFileSync(prefs, "# Standing rules the person gave Shep.\n\n");
    appendFileSync(prefs, `- ${line}\n`);
  };
  // found TITLE LINE: a rule the next run must find, new, for TITLE.
  let want = "";
  const found = (title: string, line: string) => {
    rule(line);
    want += `  new      rules:${createHash("sha256").update(line).digest("hex").slice(0, 12)}  ${title}\n`;
    want += `           ${line}\n`;
  };
  const at = (now: string, list: string[]) => {
    clock(Date.parse(`${now}Z`) / 1000);
    writeFileSync(prefs, list.map((rule) => `- ${rule}\n`).join(""));
  };
  const checked = (argv: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
    const { status, output, detail } = run(argv, { cwd: home, ...opts });
    expect(status, detail).toBe(0);
    return output;
  };
  const queryArgv = ["node", join(ROOT, "src/main.ts"), "routine", "query", "rules", "rules"];
  // What the query prints, run as the runner runs it: from HOME, nothing on stdin.
  const query = () => checked(queryArgv, { env: { BERCAIL_ROOT: ROOT } });
  // What the query finds in LIST at NOW, as [rule, why].
  const finds = (now: string, list: string[]) => {
    at(now, list);
    return query()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { title: string; detail: string })
      .map(({ title, detail }) => [detail, title]);
  };
  // What the last run found, as bercail routine show prints it.
  const shown = () => {
    const runs = readFileSync(join(home, ".local/state/bercail/routines/rules/runs.jsonl"), "utf8");
    const id = (JSON.parse(runs.trimEnd().split("\n").at(-1)!) as { id: string }).id;
    return checked([join(ROOT, "bin/bercail"), "routine", "show", "rules", "--run", id], { cwd: ROOT })
      .split("\n")
      .slice(1)
      .join("\n")
      .replace(/\n+$/, "");
  };
  const runArgv = [join(ROOT, "bin/bercail"), "routine", "run", "rules"];
  // The first run finds the rules given to found, and no other.
  const findsThem = () => {
    const { status, output, detail } = run(runArgv, { cwd: ROOT });
    expect(status, `run: ${detail}`).toBe(0);
    expect(output.startsWith("rules: emitted, "), `the run: ${detail}`).toBe(true);
    const got = shown();
    expect(got, `expected:\n${want}\ngot:\n${got}`).toBe(want.slice(0, -1));
  };
  // The outcome line of a run the runner keeps.
  const routine = (now: string, list: string[]) => {
    at(now, list);
    return checked(runArgv, { cwd: ROOT });
  };
  // A run of the rules routine, or one that fails with EXTRA in its environment.
  const runRules = (extra: NodeJS.ProcessEnv = {}) => run(runArgv, { cwd: ROOT, env: extra });
  return { clock, rule, found, findsThem, shown, run, env, state, finds, routine, query, runRules };
}

it("the rules routine finds a rule for a day or night now past, a night only from noon the next day, and none for a bare date", (ctx) => {
  const { clock, rule, found, findsThem, run, shown } = rules(ctx);
  clock(DAY + 43140); // 11:59
  found(
    "For the night of 2026-11-22, now past",
    "2026-11-22 [all] Night of 2026-11-22/23: Shep may land reviewed jobs without asking.",
  );
  found("For the night of 2026-11-21, now past", "2026-11-21 [app] 2026-11-21 night: keep every builder on Opus.");
  found("For 2026-11-14, now past", "2026-11-14 [app] On 2026-11-14, Shep may restart the staging box.");
  found("For 2026-11-23, now past", "2026-11-23 [all] 2026-11-23: Work through the review queue before any new job.");
  // No date in the rule: tonight and today are the day it was remembered.
  found(
    "For the night of 2026-11-22, now past",
    "2026-11-22 [all] Simon is going to sleep: tonight, answer reversible cards without him.",
  );
  found("For 2026-11-23, now past", "2026-11-23 [all] No release for today.");
  found("For 2026-11-22, now past", "2026-11-22 [app] Today only: the importer may run without its smoke checks.");
  found("For 2026-11-21, now past", "2026-11-21 [all] Just today, answer the kvm cards for Simon.");
  // Remembered after midnight: the night it names counts, not tonight from its date.
  found(
    "For the night of 2026-11-22, now past",
    "2026-11-23 [all] Night of 2026-11-22: Simon is going to sleep, answer guard cards with Deny.",
  );
  // Last night ends at noon, and today is not over.
  rule("2026-11-23 [all] Night of 2026-11-23: leave the kvm repo alone.");
  rule("2026-11-24 [all] Hold every push to kvm, for today.");
  // It starts that day: it is not for that day only.
  rule("2026-11-23 [all] Starting today, never push master without a review.");
  // One of its two nights is still ahead.
  rule("2026-11-20 [all] Night of 2026-11-22 and night of 2026-11-30: no deploys.");
  // A date that says when, not until when; one in a branch name; one that is no
  // date; and a line that is no rule.
  rule("2026-11-23 [all] The GLKVM is back online (2026-11-23), so its jobs may run.");
  rule("2026-11-23 [all] Release plans (2026-11-23): ship kvm on Fridays only.");
  rule("2026-11-14 [app] Drills run on branch rwx-drill-2026-11-14.");
  rule("2026-11-20 [all] On 2026-13-45, a date that is none, nothing is due.");
  rule("Tonight only, a line with no date or scope.");
  findsThem();
  clock(DAY + 43200); // 12:00
  const { status, output } = run([join(ROOT, "bin/bercail"), "routine", "run", "rules"], { cwd: ROOT });
  expect(status, `run: ${output}`).toBe(0);
  expect(output.startsWith("rules: emitted, 10 found (1 new, 0 changed); run "), `the run at noon: ${output}`).toBe(
    true,
  );
  const atNoon = shown();
  expect(atNoon, `last night, at noon: ${atNoon}`).toMatch(
    /new      rules:[^\n]*  For the night of 2026-11-23, now past\n           2026-11-23 \[all\] Night of 2026-11-23: leave the kvm repo alone\./,
  );
});

it("the rules routine finds a rule for desks hc no longer has, and none while hc has one of them", (ctx) => {
  const { rule, found, findsThem, env } = rules(ctx);
  writeFileSync(env.HC_DESKS!, "t1aa\nt2wr\nvps/t9aa\n");
  rule("2026-11-20 [t1aa] Answer its guard cards with Allow.");
  found("For desk t9zz, which hc no longer has", "2026-11-20 [t9zz] Stage nothing until the judge has replied.");
  found(
    "For desk t1d7, which hc no longer has",
    "2026-11-20 [app] On desk t1d7 (the importer), never restart the worker.",
  );
  rule("2026-11-20 [app] On Lesentiel desks t2wp, t2wr, t2wv and t2wx, skip the describe step.");
  found(
    "For desks t3aa, t3ab and t3ac, which hc no longer has",
    "2026-11-20 [all] On desks t3aa, t3ab and t3ac, the builder runs on Opus.",
  );
  // A desk on another machine, which hc lists under its whole address.
  rule("2026-11-20 [app] On desk vps/t9aa, never restart the database.");
  // One gone here, one on another machine that may be live.
  rule("2026-11-20 [app] On desks t1d7 and vps/t9aa, do not restart the worker.");
  // t4zz is not said to be a desk, and this desk rule names none.
  rule("2026-11-20 [app] Build t4zz first, then the importer.");
  rule("2026-11-20 [all] A done desk waits for review before its worktree goes.");
  findsThem();
});

it("the rules routine finds a one-use rule whose card was claimed, and none for a card unclaimed, of another revision, or a condition", (ctx) => {
  const { rule, found, findsThem, run, state } = rules(ctx);
  // A scratch ledger, as the question store keeps it, of four cards on one repo:
  // Q1@1, a push the guard claimed on 2026-11-16; Q2@1, the same push, which
  // nobody answered; Q3@1, a guard card whose Allow its worker claimed on
  // 2026-11-17; and Q4@1, a land card whose chain its worker claimed on 2026-11-18.
  const ledger = run(
    [
      "jq",
      "-n",
      String.raw`("a" * 40) as $sha | ("b" * 64) as $hash
    | def card($n; $kind; $options; $target): {id: "Q\($n)", revision: 1, status: "pending", createdAt: "2026-11-15T08:00:00.000Z",
          proposals: [], kind: $kind, prompt: "Card \($n)?", options: $options, origin: {event: "chat", session: "shep-1", entry: null},
          target: ({repo: "/srv/app", issue: null, topic: "card-\($n)", worktree: null, desk: null, space: null, session: null,
            action: null, head: null, stagedTree: null, base: null, baseRef: null} + $target)};
      def picked($at): . + {status: "answered",
          answer: {requestId: "pick-\(.id)", choice: .options[0], source: "panel picker", at: $at, head: null, stagedTree: null}};
      def push($n): card($n; "review"; ["Push it", "Not yet"]; {issue: "app-1", worktree: "/srv/app", action: "stage-only review",
            head: $sha, stagedTree: $sha, base: $sha, baseRef: "master"})
          + {push: {approves: "Push it", remote: "origin", refs: ["refs/heads/master"], url: "/srv/origin.git"}};
      {version: 1, selected: null, requests: [], questions: [
        (push(1) | picked("2026-11-16T09:00:00.000Z")
          + {pushed: {at: "2026-11-16T09:30:00.000Z", remote: "origin", refspecs: ["\($sha):refs/heads/master"]}}),
        push(2),
        (card(3; "guard"; ["Allow", "Deny"]; {})
          + {guard: {ticket: "0123456789ab", worker: "guard-ask-0123456789ab", op: {kind: "push"}, facts: {},
              expires: "2026-11-17T09:00:00.000Z"}}
          | picked("2026-11-17T07:59:00.000Z") + {guardClaim: {at: "2026-11-17T08:00:00.000Z"}}),
        (card(4; "land"; ["Ship it", "Not yet"]; {issue: "app-2", worktree: "/srv/app.importer", desk: "t1d7", space: "sp1",
            session: "s1", action: "land", head: $sha, stagedTree: $sha, base: $sha, baseRef: "master", branch: "refs/heads/importer"})
          + {land: {url: "/srv/origin.git", github: "acme/app", ciRef: "refs/heads/bercail-land/importer/0123456789ab",
              policyTrust: null, registered: true, clean: true, handoffBranch: "importer", description: {tree: $sha, message: $hash},
              policy: {file: $hash, trusted: true, hash: $hash}, requiredCi: [{path: ".github/workflows/ci.yml", id: 1}],
              bercail: "/usr/bin/bercail", review: {required: false, highStakes: []}, reviewer: null}}
          | picked("2026-11-18T10:00:00.000Z") + {landing: {starts: [], claim: {at: "2026-11-18T10:01:00.000Z"}, steps: []}})]}`,
    ],
    { cwd: ROOT },
  );
  expect(ledger.status, ledger.output).toBe(0);
  writeFileSync(join(state, "questions.json"), ledger.output);
  // The real question CLI reads it: four cards, three of them claimed.
  const read = run([join(ROOT, "bin/bercail"), "shep", "question", "json"], { cwd: ROOT });
  expect(read.status, read.output).toBe(0);
  const cards = (
    JSON.parse(read.output) as {
      questions: Array<{ pushed?: { at: string }; guardClaim?: { at: string }; landing?: { claim?: { at: string } } }>;
    }
  ).questions;
  expect(
    cards.map((card) => (card.pushed ?? card.guardClaim ?? card.landing?.claim)?.at.slice(0, 10) ?? null),
    "the scratch ledger does not read as four cards",
  ).toEqual(["2026-11-16", null, "2026-11-17", "2026-11-18"]);
  found(
    "Names Q1@1, a once-only permission used on 2026-11-16",
    "2026-11-16 [app] Shep may push master once on Q1@1 without asking again.",
  );
  found("Names Q1@1, a once-only permission used on 2026-11-16", "2026-11-16 [all] Skip the judge once, for q1.");
  found("Names Q1@1, a once-only permission used on 2026-11-16", "2026-11-16 [app] Q1@1 permits a single push.");
  found(
    "Names Q3@1, a once-only permission used on 2026-11-17",
    "2026-11-17 [app] The Allow on Q3@1 was single-use, for the tag.",
  );
  found(
    "Names Q4@1, a once-only permission used on 2026-11-18",
    "2026-11-18 [app] Q4@1 is a one-time go-ahead to land the importer.",
  );
  found(
    "Names Q4@1, a once-only permission used on 2026-11-18",
    "2026-11-18 [all] Ship the importer one time, on Q4@1.",
  );
  // The claim is its condition, not its one use.
  rule("2026-11-16 [app] Once Q1@1 is claimed, deny every subsequent push.");
  rule("2026-11-16 [app] Rebuild the site once, when Q2@1 is answered.");
  rule("2026-11-16 [app] Q1@2 allows one more push, once.");
  rule("2026-11-16 [app] Q1@1 settled how master is pushed.");
  rule("2026-11-16 [all] Run the migration once for Q9@1.");
  rule("2026-11-20 [all] Once every open job is done, tidy the worktrees.");
  findsThem();
});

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

it("a capacity reset cannot end a replacement remembered after it", (ctx) => {
  const { rule, run, query } = rules(ctx);
  rule(CLAUDE_OUT);
  rule(CLAUDE_BACK);
  const merged =
    "While Claude is out of capacity, use GPT for desks (Simon, 2026-12-17). Keep reviews independent (Simon, 2026-12-15).";
  const result = run([join(ROOT, "bin/bercail"), "shep", "remember", "--replaces", `1. ${CLAUDE_OUT}`, merged]);
  expect(result.status, result.detail).toBe(0);
  expect(query()).toBe("");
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

it("the rules routine names the later rule of the same or wider scope that says the same or shares most of a rule's words, the one sharing the most", (ctx) => {
  const { rule, found, findsThem } = rules(ctx);
  const all = "2026-11-18 [all] Always run the unit tests and the lint before staging any change.";
  found(
    `May be covered by a later rule of the same or wider scope: ${all}`,
    "2026-11-10 [app] Always run the unit tests before staging a change.",
  );
  // Its later rule is narrower, or for another repo.
  rule("2026-11-12 [all] Never restart the database during business hours.");
  rule("2026-11-12 [app] Keep the changelog entry short and in the past tense.");
  // Its later rule is itself for a day now past.
  rule("2026-11-13 [app] Restart the staging box after lunch on Fridays.");
  found("For 2026-11-14, now past", "2026-11-14 [app] On 2026-11-14, restart the staging box after lunch.");
  // Four words shared of nine, and three of three: too few.
  rule("2026-11-15 [app] Deploy the worker from master after the smoke checks pass on staging and production.");
  rule("2026-11-15 [app] Squash merge commits.");
  // Only filler words, numbers, and words under three letters shared.
  rule("2026-11-15 [app] Shep should not land this for Simon.");
  rule("2026-11-15 [app] Ports 8080, 8081, 8082 and 8083 stay closed.");
  rule("2026-11-15 [app] If CI is red, do not go on to QA.");
  // It says the same as a later rule of all, in three words.
  found(
    "May be covered by a later rule of the same or wider scope: 2026-11-21 [all] never push tags",
    "2026-11-15 [app] Never push tags.",
  );
  // It shares five of the first rule's seven words, and the [all] one all seven.
  rule("2026-11-16 [app] Run the unit tests before staging, then time them, log failures and page nobody.");
  rule(all);
  rule("2026-11-19 [app] Never restart the database during business hours or a deploy.");
  rule("2026-11-20 [kvm] Keep the changelog entry short and in the past tense.");
  rule("2026-11-21 [app] Deploy the worker from master after lunch.");
  rule("2026-11-21 [all] Squash merge commits on master.");
  rule("2026-11-21 [all] never push tags");
  rule("2026-11-21 [all] Shep should not push that for Simon.");
  rule("2026-11-21 [all] Ports 8080, 8081, 8082 and 8083 are the proxy's.");
  rule("2026-11-21 [all] If CI is up, do not go on to PR.");
  findsThem();
});

it("the rules routine names a covering rule that stays, never one it finds covered itself", (ctx) => {
  const { found, rule, findsThem } = rules(ctx);
  const last = "2026-11-18 [all] Always encrypt private database backups and archives.";
  found(
    `May be covered by a later rule of the same or wider scope: ${last}`,
    "2026-11-10 [app] Always encrypt private database backups.",
  );
  found(
    `May be covered by a later rule of the same or wider scope: ${last}`,
    "2026-11-12 [all] Always encrypt private database backups.",
  );
  rule(last);
  findsThem();
});

it("the rules routine names each reason a rule has, in order", (ctx) => {
  const { found, rule, findsThem } = rules(ctx);
  const later = "2026-11-20 [all] Any desk may skip the describe step and the judge.";
  found(
    `For 2026-11-19, now past; for desk t9zz, which hc no longer has; may be covered by a later rule of the same or wider scope: ${later}`,
    "2026-11-19 [t9zz] On 2026-11-19, this desk may skip the describe step and the judge.",
  );
  rule(later);
  findsThem();
});

it("the rules routine finds a line that is there twice once", (ctx) => {
  const { found, rule, findsThem } = rules(ctx);
  found("For the night of 2026-11-22, now past", "2026-11-22 [all] Night of 2026-11-22: no deploys.");
  rule("2026-11-22 [all] Night of 2026-11-22: no deploys.");
  findsThem();
});

it("the rules routine is quiet about a rule it found before, also once an earlier rule is forgotten and the numbers shift", (ctx) => {
  const { rule, found, findsThem, run, runRules } = rules(ctx);
  rule("2026-11-20 [all] Never push a tag without asking.");
  found("For 2026-11-14, now past", "2026-11-14 [app] On 2026-11-14, Shep may restart the staging box.");
  found("For desk t9zz, which hc no longer has", "2026-11-20 [t9zz] Stage nothing until the judge has replied.");
  findsThem();
  let out = runRules();
  expect(out.status, `run: ${out.detail}`).toBe(0);
  expect(
    out.output.startsWith("rules: skipped (quiet), 2 found, nothing new or changed; run "),
    `a second run: ${out.detail}`,
  ).toBe(true);
  const forgot = run([join(ROOT, "bin/bercail"), "shep", "forget", "1"], { cwd: ROOT });
  expect(forgot.status, `forget: ${forgot.detail}`).toBe(0);
  expect(forgot.output.replace(/\n+$/, ""), `forget 1: ${forgot.detail}`).toBe(
    "forgot: 2026-11-20 [all] Never push a tag without asking.",
  );
  out = runRules();
  expect(out.status, `run: ${out.detail}`).toBe(0);
  expect(
    out.output.startsWith("rules: skipped (quiet), 2 found, nothing new or changed; run "),
    `the run after forget 1: ${out.detail}`,
  ).toBe(true);
});

it("the rules routine fails when hc fails or lists no terminals, so the next good run sends nothing again", (ctx) => {
  const { found, findsThem, runRules } = rules(ctx);
  found("For desk t9zz, which hc no longer has", "2026-11-20 [t9zz] Stage nothing until the judge has replied.");
  findsThem();
  let out = runRules({ HC_FAIL: "1" });
  expect(out.status, `a run whose hc failed passed: ${out.detail}`).not.toBe(0);
  expect(
    out.output.startsWith("rules: failed: exit 1: error: hc did not list its terminals (hc ls --json)"),
    `hc failing: ${out.detail}`,
  ).toBe(true);
  out = runRules({ HC_FAIL: "shape" });
  expect(out.status, `a run whose hc listed no terminals passed: ${out.detail}`).not.toBe(0);
  expect(
    out.output.startsWith("rules: failed: exit 1: error: hc did not list its terminals (hc ls --json)"),
    `hc printing something else: ${out.detail}`,
  ).toBe(true);
  const good = runRules();
  expect(good.status, `run: ${good.detail}`).toBe(0);
  expect(
    good.output.startsWith("rules: skipped (quiet), 1 found, nothing new or changed; run "),
    `the next good run: ${good.detail}`,
  ).toBe(true);
});

it.skipIf(process.getuid?.() === 0)(
  "the rules routine fails when preferences.md cannot be read, so the next good run sends nothing again",
  (ctx) => {
    const { found, findsThem, runRules, state } = rules(ctx);
    found("For desk t9zz, which hc no longer has", "2026-11-20 [t9zz] Stage nothing until the judge has replied.");
    findsThem();
    const prefs = join(state, "preferences.md");
    chmodSync(prefs, 0o000);
    const out = runRules();
    expect(out.status, `a run that could not read preferences.md passed: ${out.detail}`).not.toBe(0);
    expect(
      out.output.startsWith(`rules: failed: exit 1: error: could not read ${prefs}; run `),
      `an unreadable preferences.md: ${out.detail}`,
    ).toBe(true);
    chmodSync(prefs, 0o600);
    const good = runRules();
    expect(good.status, `run: ${good.detail}`).toBe(0);
    expect(
      good.output.startsWith("rules: skipped (quiet), 1 found, nothing new or changed; run "),
      `the next good run: ${good.detail}`,
    ).toBe(true);
  },
);

it("the rules routine fails when the question ledger cannot be read", (ctx) => {
  const { rule, runRules, state } = rules(ctx);
  rule("2026-11-20 [all] Never push a tag without asking.");
  writeFileSync(join(state, "questions.json"), "not a ledger\n");
  const out = runRules();
  expect(out.status, `a run with an unreadable ledger passed: ${out.detail}`).not.toBe(0);
  expect(
    out.output.startsWith(
      "rules: failed: exit 1: error: the question ledger could not be read (bercail shep questions --json --all)",
    ),
    `an unreadable ledger: ${out.detail}`,
  ).toBe(true);
});

it("the rules routine finds nothing with no preferences.md", (ctx) => {
  const { runRules, query } = rules(ctx);
  const out = runRules();
  expect(out.status, `run: ${out.detail}`).toBe(0);
  expect(
    out.output.startsWith("rules: skipped (quiet), 0 found, nothing new or changed; run "),
    `no preferences.md: ${out.detail}`,
  ).toBe(true);
  const printed = query();
  expect(printed.replace(/\n+$/, ""), `the query printed: ${printed}`).toBe("");
});
