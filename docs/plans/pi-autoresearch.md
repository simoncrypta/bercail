# pi-autoresearch in bstack: proposal

Plan only, 30 Nov 2026. Nothing here enables, installs or authorizes a run.
The lead decides whether to propose a bounded optimization job. Shep asks Simon
on a Decisions card. Only Simon's explicit panel pick starts it. Silence never
starts or resumes a loop, and accepting this plan is not accepting a run.

## What upstream actually does

Reviewed the [v2 release](https://davebcn87.github.io/pi-autoresearch/simpler-cheaper-faster-stronger.html)
and the published `pi-autoresearch@2.0.0` tarball, whose npm `gitHead` is
[`4a82acab`](https://github.com/davebcn87/pi-autoresearch/tree/4a82acab036604f48dd7f71eb4f262dca720801d).
Source links below use that commit. This was source inspection, not a live run.

- [`run_experiment`](https://github.com/davebcn87/pi-autoresearch/blob/4a82acab036604f48dd7f71eb4f262dca720801d/extensions/pi-autoresearch/index.ts#L1956-L2572)
  runs a shell benchmark and optional checks, parses `METRIC name=number`, and
  keeps the first successful baseline or a strictly better result. Ties lose
  unless `keep_on_tie` is true. Make checks mandatory and ties losing in bercail.
- A keep can make **two commits**: code, then `.auto/`. A discard, crash or
  failed check attempts to revert tracked changes and clean untracked files
  outside `.auto/`, then commits `.auto/` anyway. A successful command missing the metric
  leaves edits alone and is not logged. Git/log failures can be warnings rather
  than failed tools. Neither the log nor a KEEP label proves a durable winner.
- [`maxIterations`](https://github.com/davebcn87/pi-autoresearch/blob/4a82acab036604f48dd7f71eb4f262dca720801d/extensions/pi-autoresearch/index.ts#L1983-L2001)
  caps logged results **per segment**. `init_experiment` resets that segment.
  It is not a lifetime attempt, time or token budget.
- Existing `.auto/prompt.md` or logs can activate the loop. Commands, skills and
  [hooks](https://github.com/davebcn87/pi-autoresearch/blob/4a82acab036604f48dd7f71eb4f262dca720801d/extensions/pi-autoresearch/hooks.ts)
  can run outside `run_experiment`. The package has full user permissions.
  Do not globally load it in ordinary desks or Shep.
- Esc pauses, preserving unfinished edits. Reload preserves an explicit pause.
  Resume is explicit. Exhausted Pi retries pause, and deterministic compaction
  rebuilds context from `.auto/`. The upstream finalize command stops the loop
  **and loads a skill that creates multiple committed branches**. That is not
  bercail's stage-only finish. Do not use its finalize skill or script here.
- Node >=22 is declared. Pi 1.7 is the tested target and the package's development
  dependency floor, but its wildcard peers do not enforce that floor.
  bercail must enforce Pi >=1.7.0 itself for this feature.

## When the lead proposes it

Use it after a job exposes an optimization opportunity, not as a new default
playbook. Read the issue's objective, benchmark output or profiler, current
checks, and the trusted repo policy. Propose only if repeated local measurements
show an avoidable cost or score gap worth spending plan capacity on.

| Candidate | Primary metric | Correctness check that must stay fixed |
|---|---|---|
| Local performance | median latency or throughput | same inputs and outputs, regression suite |
| Bundle size | bytes of the same production artifact | build and behavior tests, same features |
| Test/build time | elapsed seconds for the same workload | same test inventory/assertions, build outputs |
| Offline eval | score on a fixed local dataset/seed | held-out cases and regression thresholds |

Before a proposal, measure the unchanged baseline at least five times with warmup,
fixed inputs, seeds, toolchain and concurrency. Record range/MAD and a minimum
useful gain outside that noise. Make `measure.sh` aggregate repeats (for example,
a median), rather than relying on the dashboard's advisory confidence. Recheck
baseline versus winner with the same repeated measurement before export.

Do not propose when there is no numeric objective or adequate correctness check,
when the benchmark remains flaky, or when a gain comes from dropping tests,
features or eval cases. No optimization scope may match `high_stakes`. No live
service, real user data, production state, credentials, deployment or paid API in
the workload. An offline eval is eligible, a remote model-as-judge eval is not.
An exception is a separately reviewed plan, not a larger run card.

## Proposal and card

Add one report line, with a linked evidence section in the issue. Proposed
convention, not an existing parser:

```text
Autoresearch: "<id>: <title>" --proposal <issue-comment-or-report-reference>
```

Unlike `Todo:`, this asks Shep to consider a run card, not add a personal todo.
The evidence carries metric/name/unit/direction, baseline and noise, expected
useful gain, exact measure/check commands, fixed harness and dataset digests,
allowed edit paths, forbidden paths, base commit, model/provider, and requested
attempt/time limits. If the evidence is insufficient, Shep returns the missing
facts to the desk instead of asking Simon to approve an unspecified run.

Shep validates the proposal and asks an **action** question, action
`autoresearch` (proposed integration), with **Run this budget** and **Not now**.
Its brief shows the metric/baseline, scope, correctness checks, model/plan limits,
rollback behavior, budget, stop rule and evidence link. Recommend a first pilot
of **10 attempted experiments or 30 elapsed minutes, whichever comes first**.
Count the baseline, crashes, missing metrics and interruptions as attempts.
Include startup, model retries, reasoning, checks and pauses in the deadline.
These are proposed pilot values, never silent defaults authorizing a run.

Bind a revision to repo/job, source checkout and base, source tree fingerprint,
proposal digest and runner identity when created. The digest covers the harness,
edit scope, metric, model and all limits. No `reversible`, timeout default, guard
card default or standing cleanup permission applies. Only a fresh **panel picker**
Run answer can be claimed once. Discuss, chat, `hc send`, a default, a sibling's
report and a copied token cannot authorize it. A changed bound fact needs a new
revision. Existing questions pin git state, but do not yet provide this run
claim/digest/budget contract (`shep/pi/questions.ts`, `shep/pi/question-target.ts`).

Model generation should use a logged-in subscription, not per-token billing.
Any proposal for billable model generation needs a separate Simon-approved
currency cap and provider limit before a run. A run card cannot override the
standing rule against unapproved spending. A paid benchmark remains ineligible.

## Where it runs and how it comes back

Choose a **visible sibling desk with a clean dedicated worktree and disposable
local branch**, cut from the proposal's exact source HEAD. Not the source desk's
working tree: upstream stages and reverts broadly, and its commits would hide
that desk's review diff. No other writer may use the runner worktree.
For the first version, refuse a dirty source (index, worktree or untracked
files), an existing `.auto/`/legacy session, or a source with unfinished work.
Finish that job first and propose a separate optimization job instead of making
a hidden snapshot commit. Use the existing worktree lifecycle, not a worktree
under a process scratch directory that gets swept on exit.

The explicit run pick grants only the runner's local experiment commits and
rollback of its disposable edits. It grants no source-desk commit, push, release,
merge, branch fan-out or deletion of pre-existing work. Ordinary desks remain
stage-only. Keep hooks off, prohibit `workingDir` redirects, and keep the
benchmark, correctness suite, fixtures and run configuration out of edit scope.
Audit git hooks too: commit hooks (including automatic Entire capture) still run.
Do not disable hooks or create manual checkpoints to make experiments pass.

At stop, pause and stop the runner session without loading upstream's finalize
skill. Reconcile the log with actual git trees and completed checks. Exclude
unfinished edits and any uncommitted or failed commit from winner selection.
If no improvement clears the declared noise/usefulness threshold, return a
no-gain report and no patch. Otherwise export the **cumulative winning code tree
minus the recorded base**, restricted to the approved edit paths, excluding
`.auto/` and legacy session artifacts. Do not cherry-pick all experiment commits
or squash them onto the source branch.

Recheck the exported candidate against its clean base in isolation before import.
The source desk owns import exclusively. At handoff, recheck candidate digest and
the source's pinned HEAD and clean index/worktree/untracked fingerprint. Changed
facts preserve the winner and require a new base and validation. Apply the patch,
rerun the fixed checks and repeated metric with the same execution isolation,
and run normal `/validate`. Recheck the exact imported tree/index before declaring
success. Only then leave the winning patch staged and uncommitted for tuicr.

Failed checks, lost gain, interruption or concurrent edits make import incomplete,
not an accepted winner. Remove only task-owned staging/edits whose exact state
still matches the recorded import. If ownership or disposition is uncertain,
preserve the state and recovery evidence and pause for reconciliation. Never
reset over user edits or report a successful finish with an unverified candidate.
Shep or Simon lands **one commit for the job**, with the ordinary description/
review rules. The run pick is not an LGTM or shipping permission.

Preserve `.auto/`, logs, baseline/winner hashes, package pin and session references
in a private `~/Work/worktree-archives/bercail/` archive with a manifest before
cleanup. Collect automatic Entire checkpoint trailers from the runner's recorded
base-to-winner history and carry them into the final description. The existing
`describe --checkpoints` reads base..HEAD: on the source desk it cannot see the
unimported experiment history. The return path must handle that explicitly and
prove it on real hooks. Cleanup is a separate authorized action, not a run side
effect. A crash or stopped desk retains its worktree and evidence.

## Guard, budgets and recovery: build gates

Today the guard asks about an unknown custom tool in an interactive desk, refuses
it headlessly, and refuses it in Shep (`bstack/pi/extensions/guard.ts:298-318`,
`:3840-3867`). It sees the outer tool call, **not** each internal `spawn` or
`pi.exec`, nor command/skill callbacks. A generic Allow for `run_experiment`
is not approval for all the shell, git and hook work it can do. Do not add its
tool names to `knownTools` as the integration.

Before enabling it, prove a narrow authorized-run adapter or upstream execution
gate that checks **all** entry paths, not only the experiment tool: activation,
commands, skills, hooks, init/reset, tools and continuation/recovery. Freeze the
reviewed harness/configuration and reject command overrides, missing checks,
redirects, hooks, ties, scope escape and high-stakes edits before execution.
Recheck scope and frozen files after each attempt and before export. After every
discard/crash/check failure, verify code tree, index and non-session untracked
paths equal the last accepted state before another attempt. Upstream ignores
the rollback command's result, so its "reverted" message is not that proof.

A frozen benchmark still executes edited candidate code. Prove candidate
processes cannot reach host credentials, the source checkout/shared git refs,
the grant ledger or external services, including during final remeasurement.
The trusted controller may still use subscription auth and authorized commit
hooks. A linked worktree or environment-variable scrub alone is not this
boundary. The guard remains a seatbelt, not a sandbox. If the execution boundary
or gates need an upstream change, request it and keep the feature off.

Keep a durable run record outside agent-editable `.auto/`: card revision and
claim, identities, base/harness/scope digests, attempts reserved before execution,
absolute deadline, status and last completed winner. Counts survive segment
resets, compaction, reload, process death and resume. An external watchdog stops
model generation, benchmark/check children and continuation at the deadline,
even during reasoning, retry or quota wait. Native `maxIterations` is an extra
cap, not the authority. Pause on Esc, provider safety/auth/billing stop, exhausted
retries, changed scope/harness, or git/log failure. Do not select a winner while
an experiment is uncertain. Restart never means resume: reconcile first, then
ask a fresh run card for the remaining budget. Never rerun an uncertain attempt
automatically or silently enlarge a budget.

## Install, update and models

After the safety proof, add an exact `npm:pi-autoresearch@2.0.0` pin to a managed
runner-only package profile and a `lib/deps.json` entry (`source:
npm:pi-autoresearch`, `known: 2.0.0`, `pinned_in` naming the actual pin). The deps
tracker already handles npm sources (`docs/development.md#dependency-tracker`).
Review each upgrade as code with new gate proofs, not `latest` at launch.

`bercail update` should prefill/check the exact cache pin once, avoiding concurrent
Pi npm installs, preserve unrelated settings/auth, and report readiness in
bstack status/doctor. Install availability must not load the extension/skills
in ordinary lead, builder, judge, Shep or Discuss sessions. No global `pi install`
that auto-enables this package everywhere. Enforce Pi >=1.7.0 before runner
launch, leaving older Pi usable for ordinary desks. Node >=22 is already below
bercail's documented Node 26. Nothing is installed in this job.

Use the bstack **Claude build model on Claude Max** for the pilot, with GPT's
ordinary final judge on **ChatGPT Pro**. Report actual provider/model and any
stand-in, since model choice spends shared plan capacity even without dollars.
A separately requested GPT runner spends ChatGPT Pro limits, not Claude Max.
Do not infer billing from the model name: check the provider/login, strip API
key routes as bstack does, and stop rather than fall back to paid credits.
Prove that current fallback cannot continue this loop after a safety stop or
route to a provider outside the card's allowance. A stand-in outside that
allowance needs another card.

Pi owns transient recovery. Keep `retry.maxRetries = 3` and
`retry.provider.maxRetries = 0` for the pilot (Pi's documented defaults).
For an explicitly approved overnight budget, propose a finite session-local
increase, for example `retry.maxRetries = 8`, on the card. Do not raise global
settings or treat more retries as more experiments/time. The watchdog's deadline
still wins over retries and bstack's quota-reset pause. Compaction must retain
the authorization/budget record, not rebuild permission from `.auto/prompt.md`.

## Proposed flow

Drawn by hand, not model-checked. This is proposed behavior, not current code.
The build needs a model check and real replay: event order and recovery can
spend a grant twice or overwrite durable work.

```mermaid
stateDiagram-v2
    direction TB
    [*] --> Assess
    Assess --> ReportOnly: ineligible
    Assess --> Proposed: evidence ready
    Proposed --> AwaitingPick: Shep asks
    AwaitingPick --> ReportOnly: not now
    AwaitingPick --> AwaitingPick: stale or silence
    AwaitingPick --> Ready: fresh panel Run
    Ready --> Running: claim and preflight
    Ready --> Paused: facts changed
    Running --> Running: logged attempt
    Running --> Paused: abort or fault
    Running --> Stopped: budget or target
    Paused --> AwaitingPick: reconcile and ask
    Paused --> Stopped: finish run
    Stopped --> Verified: winner rechecked
    Stopped --> ReportOnly: no proven gain
    Verified --> Paused: source changed
    Verified --> Paused: import failed
    Verified --> Staged: import and validate
    Staged --> [*]: tuicr next
    ReportOnly --> [*]: record evidence
```

Every arrow in words: Assess -> ReportOnly rejects an ineligible job;
Assess -> Proposed records evidence; Proposed -> AwaitingPick asks the card;
AwaitingPick -> ReportOnly declines; AwaitingPick -> AwaitingPick waits or revises;
AwaitingPick -> Ready records Simon's fresh panel Run; Ready -> Running claims
once and passes preflight; Ready -> Paused rejects changed facts;
Running -> Running completes another counted attempt; Running -> Paused stops
on abort/fault; Running -> Stopped reaches a cap or the agreed target;
Paused -> AwaitingPick reconciles and asks anew; Paused -> Stopped ends the run;
Stopped -> Verified rechecks a durable winner; Stopped -> ReportOnly records no
gain; Verified -> Paused preserves a winner when the source changed or import
failed; Verified -> Staged imports and validates; Staged -> end waits for tuicr;
ReportOnly -> end records why nothing was staged. Start -> Assess reads the job.

## Build jobs to propose after Simon reviews

No follow-up issues are created yet. Build in this order, keeping the feature
off until all gates pass:

1. **Safety/compatibility spike.** On the exact package/Pi/provider pins, prove
   the execution gate, pause/finalize separation, commits/rollback and Entire
   hooks in throwaway repos. Prove candidate isolation from host capabilities,
   including at final remeasurement, and plant a failed rollback leaving an
   in-scope edit: no next attempt or export may proceed. Plant a failure of each
   gate. If not feasible, stop here and propose the upstream change. No default
   deployment.
2. **Proposal and explicit card.** Add the report convention, evidence validation,
   non-defaulting panel-only run action and once-only bound claim. Model-check
   approval/claim/recovery and replay on the real ledger. Cover no answer,
   Discuss/chat/defaults, stale revisions, duplicate delivery and unavailable
   policy/ledger: none starts a run. Approval replay starts at most once.
3. **Bounded visible runner and pinned deploy.** Add the isolated desk lifecycle,
   durable attempt/deadline record, watchdog, runner-only package cache, Pi floor,
   status/doctor, model/retry settings and update/uninstall behavior. Unit tests
   isolate HOME/PATH. Real-Pi proofs show concurrent cold starts do not race
   installation, ordinary desks with `.auto/` cannot auto-start, budget survives
   re-init/reload/compaction, and Esc/kill/reboot/quota wait/retries leave no active
   child after stop. Include missing metric, failed checks and git/log warnings.
4. **Winner return and end-to-end proof.** Test lower/higher/tie/noisy metrics,
   fixed checks and out-of-scope edits, clean/no-gain finishes, cumulative export,
   changed/dirty source refusal, failed/interrupted import and concurrent edits,
   archive recovery and automatic checkpoint provenance. Prove failed import
   leaves no accepted winner and never resets user edits. Show a real panel
   pick -> visible bounded run -> verified staged
   winner -> `/validate` with no source commit or publication. Run the unit
   suite, verify-bercail and relevant live proofs. Guard/card changes are
   high-stakes and require Simon's LGTM independently of a run pick.

## Open questions for Simon

1. Accept the visible sibling/disposable branch and its narrowly approved local
   commits, keeping the source desk stage-only? Recommended over in-place runs.
2. Accept the pilot cap of 10 attempts/30 minutes and five baseline repeats?
   Longer/overnight budgets would always get their own card.
3. Start with the Claude Max build model and GPT final judge, or explicitly use
   a ChatGPT Pro runner? Recommend Claude first, no paid API workload.
4. Which first low-stakes local benchmark is worth the pilot, and what minimum
   gain matters? No candidate is authorized by approving the architecture.
5. Accept the `Autoresearch:` proposal line and a non-defaulting panel-only card,
   with a fresh card after interruption? Recommend this over a Todo or a generic
   unknown-tool Allow.
