# Work with the bstack agent

The bstack lead is the Pi on your desk. It reads your ask,
matches a playbook, copies its steps into the todo list, and hands each step to
the role that fits.

## The playbooks

| You say | Playbook | What it insists on |
|---------|----------|--------------------|
| how does X work, why is Y like this | investigation | evidence, no edits |
| X is broken | bug fix | a repro before a fix, the root cause |
| add or change behavior | feature | the data shape first, the real path proven |
| same behavior, better shape | refactor | behavior pinned before anything moves |
| review this | review | tests and the verify skill |
| the PR is open | ship | autopilot until green |
| several jobs at once | handoff | one beads issue per job |
| finish this branch | takeover | read the trail before touching it |

No match: the agent writes a five-step plan, each step ending in a check.

The playbooks live in the `bstack` skill (`~/.agents/skills/bstack/SKILL.md`).
Read it once. It is short.

## Proposing an optimization loop

A repeatable local metric and fixed correctness checks can make a bounded
[pi-autoresearch run](../plans/pi-autoresearch.md) worth proposing. The plan is
not implemented: it adds no automatic run to a playbook. The lead would report
the evidence and budget, Shep would ask on a Decisions card, and only Simon's
explicit pick would start a visible sibling desk. No answer would mean no run.
The winner would return as a verified staged patch, not the loop's experiment
commits. The proposal excludes high-stakes scope, flaky metrics, live state and
paid API workloads. The linked plan lists the safety gates and open questions.

## The roles

[GPT-only desks](08-make-it-yours.md#gpt-only-desks) skip the trial and the
mixed-provider defaults below.

Every role but the lead is an `hc` sibling agent the lead starts with
`bercail sibling ROLE`, from the role's argv in `~/.local/share/bercail/pi/roles.json`.

| Role | Name | Gets |
|------|----------|------|
| lead | the desk | your ask; plans, routes, checks, reports |
| build | `bstack-builder` | code from a precise brief |
| build, on GPT | `bstack-builder-gpt` | the same, on low-stakes jobs in the lead trial through 2027-01-08 |
| build, on Fable | `bstack-builder-fable` | the same, from the Fable builder trial that ended on 2026-11-30 |
| judge | `bstack-judge` | a second opinion on hard design calls, prose, and the intent and description check at `/validate`; the lead decides |
| judge, on Fable | `bstack-judge-fable` | the same, for low-stakes jobs with an Opus lead in the lead trial |
| judge, on Sol | `bstack-judge-sol` | the independent judge for GPT leads |
| autopilot | `bstack-autopilot` | an open PR to get green |

By default the lead, the builder and autopilot run on Claude Opus, and the judge
on GPT. The judge reviews from another provider; the lead, on Opus, makes the
call. A role names a plan (`claude`, `gpt`), `fable`, or a full Pi model id.
The judge runs on Fable, then Opus, until you sign in to ChatGPT; every other
role takes only Claude. A pinned model is used whether or not you are signed in to its plan.
With no sign-in at all, agents use Pi's default model.

A rate limit pauses a role until it resets, then the role goes on. Two move to
Claude Fable instead: the judge while GPT is limited, and a role on Opus while a
limit holds Opus alone ([how it runs](../bstack.md#how-it-runs)).

Through 2027-01-08 the lead trial runs some desks' leads on GPT-6.3 Astra,
started by Shep with `--model` on low-stakes jobs, to compare them with Opus
leads. On a job whose planned change touches no `high_stakes` path, every lead
starts `bstack-builder-gpt`. Opus leads use `bstack-judge-fable` for those jobs
and Fable leads use `bstack-judge`. GPT leads always need an independent
OpenAI Sol judge. If Sol cannot run, review stops without a Claude fallback. Every lead's report gets a `Trial:` line
(lead model, builder model, stakes, judge rounds, mistakes). Shep adds the
review outcome after you review it.

To run one desk's lead on another model, without changing the lead for every
desk, hand it off with `--model` ([handoff](../handoff.md)). Only that desk's
lead changes; the builder, judge, and autopilot it starts keep the
models above.

A sibling knows nothing you didn't put in its brief. The lead writes the
brief, then checks the result itself before passing it on.

## What goes in a prompt

Two things carry most of the weight:

- **What done looks like**, in a form that can pass or fail: a command, an
  output, a test, a screen.
- **What must not change**: an output format, an API, a file you care about.

Add what you already know when it saves a search: the file, the error, the
issue id. Leave out your theory of the cause until the agent has stated its
own. It will look wherever you point.

```text
users get two notifications after a retry. repro first, then fix and prove it.
```

```text
investigate why background jobs time out every few hours. what we know, what data you used, best hypotheses. no code changes yet.
```

"no code changes yet" keeps it in the investigation playbook.

## When the job is a beads issue

When a beads issue names the job, the issue is the spec. Say the id and nothing
else:

```text
your job is beads issue app-12a.
```

The agent reads it with `bd show`, does the work, and re-reads it before it
stops.

Next: [Understand the code](./03-understand.md).
