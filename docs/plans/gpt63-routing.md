# GPT 6.3 Astra or Claude Opus 5.5, seat by seat

Proposed 12 Dec 2026 (bercail-cozv), for Simon to pick seat by seat on a
Decisions card.

## Simon's pick

On 12 Dec 2026, Simon picked "As recommended: background Shep moves, lead
trial, Shep stays on Opus" (Q1704):

- Background Shep runs on GPT-6.3 Astra ([background Sheps](../shep.md#background-sheps)).
- The lead trial runs through 2027-01-08, under the rule in [The lead
  trial](#the-lead-trial). The builder trial folds into it.
- Shep and Discuss stay on Opus. So do autopilot, the judge, `bercail
  review-pr` and the Fable stand-ins.

The sections below are the proposal as Simon read it, before the pick.

## The registration stays

Pi 1.9.0, the Arch package `pi-coding-agent 1.9.0-1` on Simon's machine, does
not list `gpt-6.3-astra` in its catalog. Its offline listing, with only Pi's
catalog cache in a scratch agent dir, stops at `gpt-6.2-astra`. The
`gpt-6.3-astra` line Simon saw in `pi --offline --list-models` comes from
`~/.pi/agent/models.json`, the entry `bercail update` wrote from
`bstack/pi-models.json` (bercail-vufw). That file is byte-for-byte bercail's.

Pi 1.10.0 (npm, 11 Dec) lists the model. Its `openai` entry has the same limits
as bercail's: a 272K window, 128K of output, efforts `low`,
`medium`, `high`, `xhigh` and `max` (`off` and `minimal` are unavailable), and
$8 / $40 / $0.40 cached per million tokens, with long-context rates above
272K. The `openai-codex` entry has the same limits, and maps `minimal` to
`low`. The drop the first job planned already happens: on Pi 1.10, `bercail
update` removes the entry from `models.json` (`lib/bstack.sh`
`_bstack_pi_models`, proved in `0154cf38` on real Pi 1.9.1 and 1.10.0). The
source entry stays because the minimum Pi is still 1.5.1, and older Pis
need it. Once Simon's Pi is 1.10.0, the next `bercail update` removes the
entry from his `models.json` on its own.

## What the benchmarks say

bercail runs both models at `high` (`[bstack] effort`). At that effort the gap
is wider than at `max`, the setting the launch tables use. Artificial
Analysis, which runs both models itself:

| Measure (Artificial Analysis) | GPT 6.3 Astra high | Opus 5.5 high | 6.3 max | Opus max |
|---|---|---|---|---|
| Intelligence Index v5.0.2 | 61 | 52 | 64 | 59 |
| Terminal-Bench 4.1, agentic coding in a terminal | 64.1% | 56.1% | 66.2% | 59.1% |
| FrontierCode-AA 2.0, repo software engineering | 45.0% | 35.9% | 48.4% | 46.9% |
| AutomationBench-AA, multi-step tool workflows | 74.1% | 63.2% | 76.2% | 69.5% |
| AA-Omniscience v1.1, knowledge without hallucinating | 43 | 42 | 43 | 48 |
| AA-Briefcase v1.1, agentic knowledge work (Elo) | 1646 | 1677 | 1753 | 1791 |
| Cost per task (API list prices) | $1.95 | $3.46 | $6.13 | $10.04 |
| Time per task | 4.1 min | 9.2 min | 12.5 min | 24.8 min |

Other sources:

- OpenAI's launch table: Code Migration 89.6% against Opus's 80.5%, Terminal-Bench
  4.1 67.3% against 65.8%, both at the vendors' own settings.
- Anthropic's system card for Opus 5.5 reports SWE-bench Pro 89.9% and
  Terminal-Bench 4.0 66.4%, with no 6.3 row: 6.3 came out after it.
- Against Fable 5.2, which runs background Shep and the stand-ins, OpenAI's
  table puts 6.3 level: AA Intelligence Index 64.0 against 64.8, FrontierCode
  48.4% against 48.8%, at $6.13 per task against $26.54.
- BenchLeader, which reconciles 19 sources: agents and tools 90 to 80 for
  6.3, reasoning 89 to 77, coding level (88 to 87), knowledge 81 to 74 for Opus.
- Instruction following and long context: no independent score for 6.3 yet.
  Artificial Analysis's IFBench has no 6.3 result, and BenchLeader marks both
  categories "not comparable". BenchLeader lists AA-LCR 84.7% for Opus.
- Behavior on the job, from each vendor: OpenAI says that "in some
  evaluations" 6.3 "was also more likely to continue past warnings or take
  actions beyond what the user had asked", mostly in lower-severity behaviors.
  Anthropic's audit gives Opus 5.5 its lowest scores yet for ignoring explicit
  constraints (1.69) and reckless tool use (1.82). Its card also says Opus
  sometimes asserts unverified inferences as fact.

Read together: 6.3 leads where the work is agentic coding and tool workflows,
and at `high` it does so in under half the time and at about half the API cost
per task. Opus leads on AA-Briefcase at both efforts, and on AA-Omniscience
only at `max` (48 against 43; at `high` they are level). No benchmark compares
the two on following instructions, which is what Shep and the lead rely on
most. The two vendor notes, which do not compare the models, lean toward Opus
(inferred), and bercail's own eval is mixed (below).

## What bercail has measured

- Shep shadow eval (bercail-vufw.3, [Shep's model](../shep.md#sheps-model)): over
  22 replayed Shep turns, 6.3 took Shep's next step in 10, did better in 1,
  did worse in 8 (4 of them against a standing rule), and varied between runs
  in 3. It matched Opus on the
  mechanical flows (land, act once on a pick, wait on a guard worker) and fell
  behind where a rule or judgment was needed. Opus broke a rule of its own in
  11 of the 22: it restated pending cards in its own words (bercail-70j3).
- Builder trial (bercail-vufw.2, to 2026-12-18): no data yet. Since it landed
  on 11 Dec, four low-stakes jobs posted a `Trial:` line, and none started the
  6.3 builder: three leads built the job themselves, and one started the old
  Fable builder. Across the 205 jobs with a `Trial:` line on record, 182 (89%)
  say no builder ran. The lead writes most of the code, so a builder trial says little about
  the seat that does the work.
- November (docs/plans/v0.18.md, section 4): Simon found GPT 6.2 (Astra and
  Sol) unusable for Shep and the lead when Claude's fallback moved them there.
  That was 6.2, before this release.
- In bercail's Pi, 6.3 has a 272K window, while Opus has 1M through the bridge.
  A long lead session would compact nearly four times as often on 6.3. Shep is
  not affected: it compacts at 250K on either model (`[shep] compact_at`).

## Plans and limits

Today the judge, `bercail review-pr`, and the trial builder that has not run
are the only seats on the ChatGPT plan. Every other seat draws on the Claude
plan's weekly limit, Fable included: on Claude's $200 plan (Max 20x, now
called Ultra: ten times Pro's weekly usage and no five-hour limit) Fable may
use up to half the weekly limit. ChatGPT Pro has no five-hour limit in Codex,
and 6.3 gets about three times 6.2's included usage on the same plan, though a
weekly limit may apply. bercail keeps no record of limits it hit (`fallback.ts`
logs only dead providers), so how close Simon runs to either weekly limit is
in each plan's Settings > Usage, not here.

Only the lead moves real load: it writes the code in 89% of jobs. Autopilot
is rare here, and background Shep mostly waits. Using both plans' limits
in earnest therefore depends on the lead trial.

## Seat by seat

| Seat | Today | Set in | The work | Recommendation |
|---|---|---|---|---|
| Desk lead | Opus 5.5 | `lib/bstack.sh` `_bstack_role_default` → `pi/lead.json` | plans, decides, builds most jobs itself, runs `/validate` | **Trial** ([below](#the-lead-trial)). That is where 6.3's coding lead would show. Shep's eval and November argue against moving without one. |
| Headless handoff (`pi -p`) | Opus 5.5 | `lead.json` | the lead, with no desk | **Follow the lead** |
| Builder | Opus 5.5; 6.3 on low-stakes jobs in the trial | `bstack-builder`, `bstack-builder-gpt` | code from a precise brief | **Decide on 12-18** (bercail-vufw.2). The benchmarks favor 6.3: Terminal-Bench 4.1 +8 points at `high`, Code Migration +9. The trial has no 6.3 run yet, so fold it into the lead trial. High stakes stays on Opus. |
| Judge | 6.3 | `[bstack] judge = gpt` | second opinion at `/validate` | **Keep**: another provider on purpose |
| `bercail review-pr` | 6.3 | `pi/review.json` (judge's model) | read-only PR review | **Keep** |
| Judge stand-in, trial judge | Fable 5.2 | `fallback.ts`, `bstack-judge-fable` | review while GPT is limited, or when 6.3 built | **Keep**: GPT cannot review GPT's work |
| Autopilot | Opus 5.5 | `lib/bstack.sh` (template on the lead's model) | CI fixes, review threads, push the PR branch | **Trial**: a terminal-and-CI loop, where 6.3 leads (Terminal-Bench, AutomationBench +11 at `high`). But it pushes with no judge, its brief is rule-dense, and the eval's CI-failure turn went worse. The guard blocks a merge or force push for any model. It launches three ways: the `hc` template, rendered at deploy on the lead's model, and `handoff --stage autopilot` and an autopilot desk, which take `--model`. Run it after the lead trial, on its result, with `--model` on the two that take one. |
| Background Shep | Fable 5.2 | `lib/shep.sh` `shep bg` (`fable=` line) | waits on CI, a desk or a trail, reports, stops | **Move to 6.3**: level with Fable on OpenAI's table at a quarter of the cost per task. Its work looks like the mechanical flows 6.3 matched in Shep's eval (inferred: the eval replayed Shep's turns, not a worker's). It moves that load off the Claude plan's Fable share. |
| Discuss | Opus 5.5 | `lib/shep.sh` (`lead.json`'s model) | read-only talk about a card | **Follow Shep's line**: same model, same context |
| Shep | Opus 5.5 | `lib/shep.sh` (`lead.json`'s model) | jobs, desks, cards, rules | **Simon decides**, below |
| Opus-limit stand-in | Fable 5.2 | `fallback.ts` | a role on Opus while only Opus is limited | **Keep**. 6.3 as a stand-in when the whole Claude plan is limited is the November fallback Simon rejected, on 6.2. Revisit after the lead trial. |
| Routines | none | `lib/routine.sh` | model-free queries, whose events Shep handles | none |

### Shep, for Simon

- For 6.3: it leads Opus on AutomationBench by 11 points at `high`, and takes
  under half the time per task. In the eval, it never restated cards in its
  own words, a rule Opus broke in 11 of 22 turns (bercail-70j3). It would move
  Shep's load to the ChatGPT plan, whose headroom is unknown until Simon reads
  Settings > Usage.
- For Opus: Shep's own eval, 8 of 22 worse and 4 against a rule. OpenAI's note
  that 6.3 acts past what it was asked in some evaluations. No public
  instruction-following score for 6.3.
- If Simon wants more evidence before moving it, the replay harness is in the
  archive (bercail-0209), and a third run after the 12-18 decision would cost
  a ChatGPT-plan afternoon.

### The lead trial

Shep dispatches about ten low-stakes jobs with `--model
openai/gpt-6.3-astra:high`, and the builder trial folds into it. The trial
paragraph in `bstack/pi/instructions.md` runs through 2027-01-08 (it ended on
2026-12-18 before). It has every lead start the GPT builder and the Fable
judge on a low-stakes job, whatever the lead's model, so both kinds of lead are
judged alike. A lead on GPT takes the Fable judge on every job, so 6.3 never
judges 6.3. Its `Trial:` line names the lead's model before the builder's.

Pass: judge rounds and mistakes on the 6.3 leads' `Trial:` lines no worse than
on Opus-led low-stakes jobs over the same weeks. Fail: a 6.3 lead breaks a rule
that Opus leads keep, such as committing instead of staging, or acting past a
guard card. Simon decides on the result, and autopilot's trial waits on it.

## Routing, as picked

```mermaid
flowchart LR
  seats[seats] --> gpt[GPT 6.3 Astra]
  seats --> opus[Claude Opus 5.5]
  seats --> fable[Claude Fable 5.2]
  seats --> trial[trial on 6.3]
  gpt --- g1[judge, review-pr, background Shep]
  opus --- o1[Shep, Discuss, autopilot, every other lead, high-stakes builder]
  fable --- f1[judge stand-in, trial judge, Opus-limit stand-in]
  trial --- t1[the leads Shep starts on 6.3, every low-stakes builder]
```

## Sources

- OpenAI, [Introducing GPT-6.3 Astra](https://openai.com/index/introducing-gpt-6-3-astra/), 11 Dec 2026.
- Anthropic, [Claude Opus 5.5 System Card](https://assets.claude.com/fc1b44717c85dc068bc6ba5024219938094694bd.pdf), 22 Sep 2026: table 8.1.A and section 6.4.2.
- Artificial Analysis, [GPT-6.3 Astra vs Claude Opus 5.5](https://artificialanalysis.ai/models/comparisons/gpt-6-3-astra-vs-claude-opus-5-5), read 12 Dec 2026.
- BenchLeader, [Claude Opus 5.5 vs GPT-6.3 Astra](https://www.benchleader.com/compare/claude-opus-5-5-vs-gpt-6-3-astra), 12 Dec 2026.
- The Aggregate, [AA IFBench](https://theaggregate.ai/benchmark?slug=aa-ifbench) (no 6.3 result).
- OpenAI Help Center, [Choosing a model](https://help.openai.com/en/articles/20001354-choosing-a-model-in-chatgpt) and [Managing usage with GPT-6 Astra](https://help.openai.com/en/articles/20001516-managing-usage-with-gpt-6-astra-in-work-and-codex): 3x usage, no five-hour limit on Pro.
- Anthropic, [Plans & pricing](https://claude.com/pricing): Max and Ultra limits, Fable up to half the weekly limit.
