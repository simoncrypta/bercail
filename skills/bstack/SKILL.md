---
name: bstack
description: >-
  bercail's playbooks for rigorous work on Pi with your own Claude and GPT
  subscriptions: investigation, bug fix, feature, refactor, review, ship,
  handoff, and takeover. Routes code to the builder and hard calls to the judge,
  a second opinion on GPT; the lead decides. Use at the start of any
  non-trivial task, or when asked which bstack playbook or role fits.
---

# bstack

Pick the playbook that matches the task. Copy its steps into your todo list
before you start, then work through them in order. Roles and finishing rules are
in bstack's instructions, in your system prompt.

`bstack-*` subagents are `hc` sibling agents; your instructions show how to
start one. `bstack-judge` reviews and recommends; you make the call, and say why
when you go against it.

## Pick a playbook

| Task | Playbook |
|------|----------|
| How does X work, why is Y like this, are we sure | investigation |
| Something is broken | bug fix |
| New or changed behavior | feature |
| Same behavior, better shape | refactor |
| Review a diff, a branch, or a PR | review |
| A PR is open: get it green and answered | ship |
| Several independent jobs, or one that needs its own branch | handoff |
| Finish someone else's branch, PR, or agent session | takeover |

None fits: write a five-step playbook for this task in your todo list first,
each step ending in something you can check.

## Device sessions

Drive the harness from one list, one entry per attempt. Count setup and
cleanup, including a helper's own login for a read. Name each write by what
it changes. Use public labels, never secrets or commands. Disable automatic
retries. If you cannot account for a helper's effects, stop.

Use this skill's `scripts/device-scope` in the harness before first contact.
For example, from the job's checkout, with `run_step` doing one action:

```bash
scope=~/.agents/skills/bstack/scripts/device-scope
actions=(login read logout login read logout)
if [[ -z ${revision:-} ]]; then
  exec "$scope" plan dev-box "${actions[@]}"
fi
"$scope" check "$revision" "$job" dev-box "${actions[@]}" || exit 1
for action in "${actions[@]}"; do run_step "$action" || exit 1; done
```

1. Plan offline. End the turn with the printed line, what will happen, when
   and why. Ask Shep for a scope card.
2. Only after the person picks **Run once**, use the revision Shep sends
   (`Qn@rev`) and the job id (beads id or `trail:<n>`). Keep the job's other
   limits, including the time window. A **Stop** pick ends the run.
3. If the check fails or another action is needed, stop. Report what already
   ran and the new plan to Shep for a fresh card. Never reuse a pick, even
   for a retry. The check compares counts, not past runs.

## investigation

1. Restate the question in one sentence.
2. What the code does: the `how` skill. Why it is that way, or whether a reason
   still holds: the `why` skill. Both: `how` first.
3. Answer with `file:line` evidence. Say what you checked and what you did not.
4. Change nothing. When the findings point at a fix, start it as its own task.

## bug fix

1. Reproduce it. Write the exact command, input, and output. No repro: say so
   and stop at a diagnosis.
2. Find the first place the state goes wrong, not where it surfaces.
3. When there is a cheap test path, write the failing test first, following the
   `unit-testing` skill.
4. Fix at the root (`bstack-builder` for a mechanical fix, `bstack-judge` when the
   cause is subtle).
5. Rerun the repro and the tests. Both must change for the right reason.
6. Finish with `/validate`.

## feature

1. Name the data shape first: the types, the state, who reads and writes it.
2. A change to a lifecycle, retry or resume, lock or lease, queue, recovery, or
   concurrent writers: draw the flow as a chart (below) in your plan and your
   report, and get the owner's yes on it before you build. Model-check it
   with the `statechart` skill as well when the owner or the issue asks, when
   the repo already keeps a spec for that flow (rerun its `check.sh` and
   replay; never write a second model), or when correctness depends on event
   order or recovery and a failure could lose or duplicate durable work,
   break ownership or isolation, or do something irreversible. A `high_stakes`
   path is a reason to ask that last question, not a yes. Say in the plan
   which applied, or why none did. When a check is needed and you have no
   `statechart` skill (`[bstack] statechart` is off) or it cannot run the
   spec, report the check as blocked and ask the owner to turn it on or waive
   it: a hand-drawn chart is not a check.
3. Settle the interface from the caller's side before the inside, and check the
   plan against the [design review list](#design-review-list). On a hard design
   fork, ask `bstack-judge`, or sketch two versions and compare.
4. Build it in small steps that each end green (`bstack-builder`, with a brief per step).
   New behavior gets tests that follow the `unit-testing` skill.
5. Drive the real path the user takes: the CLI, the app, the endpoint.
6. Finish with `/validate`.

### Charts

A stateful flow you plan, change or explain gets a Mermaid chart in Pi's
chat, and in the plan or report on the issue:

- `stateDiagram-v2`, `direction TB`, 20 states or fewer, one region, edge
  labels under 20 characters, no classes, colours or Legend.
- Under it, every arrow in words (`Idle -> Running: start`), with the
  `file:line` that makes it when it is current code.
- Keep current code and the proposal in separate charts, and say "drawn by
  hand, not model-checked" unless the statechart skill made it.
- A model check's `chart.pi.md` takes the place of yours only when it draws
  the flow. A bug path, a text-only result or no chart leaves yours in place.

## refactor

1. Pin the current behavior: run the tests, or add one where coverage is thin.
2. Before you remove something whose reason is unclear, run `why` on it.
3. Move callers to the new shape and delete the old one in the same change. No
   compatibility layer unless the issue asks for one.
4. Prefer a script or codemod over hand edits for anything repeated.
5. The same tests pass, unchanged. Finish with `/validate`.

## review

1. Get the target: the uncommitted diff, `git diff <base>...HEAD`, or `gh pr diff <n>`.
2. Prove it: run the tests that cover the diff, then the repo's `verify-<repo>`
   skill when `.agents/skills/` has one. Check the diff's tests against the
   `unit-testing` skill's review list.
3. Report only findings a run shows, worst first, with `file:line` and the command.
4. Post to GitHub only when asked.

## ship

The person reviewed in tuicr, committed, and opened the PR with the description
/validate wrote (the `describe` skill). Stacks use the backend's stack commands
(the `handoff` skill's `resources/git-workflow.md`). Now:

1. Run the `autopilot` skill on the PR. It is the ask to commit and push fixes.
2. It loops on CI and review threads until the PR is green or it needs a person.
3. Report the state and stop. Never merge.

## handoff

1. One beads issue per job (`bd create`). The issue is the spec; it says what
   done looks like.
2. Run the `handoff` skill. Stage `bstack` runs the lead on Pi. `--branch NAME`
   opens a sibling desk; without it the run is headless and single-agent.
3. Report the spawn JSON and stop. Follow a desk with `hc wait <desk>`; read a
   headless run's `.bercail/handoff-result.json`.

## takeover

1. Read everything first: the issue, the PR and its threads, the branch's
   commits, the last agent's result file or transcript.
2. Rebase on the current base. Drop work that is already merged or no longer needed.
3. Finish the remaining part with the playbook that fits it.
4. Keep the original author's credit (`Co-authored-by:` when you commit, if asked to).

## Design review list

Rules a reviewer can check on a plan or a diff, from ESR's
[The Art of Unix Programming, ch. 1](https://cscie28.dce.harvard.edu/reference/programming/unix-esr.html).
A finding names the rule, the `file:line` or plan step, and the smaller or
plainer shape. It is a finding to weigh, not a failure.

1. **Smallest change that does the job.** Look for an option, flag, layer,
   wrapper, config key or file the issue does not ask for and no caller or
   test uses, and code kept in case. The fix is to delete it.
2. **Data over logic.** Look for three or more branches on one key that differ
   only in values, where a table, map or `jq` lookup would do, and a constant,
   list or rule written in two places with nothing that fails when they drift.
3. **Least surprise.** Look for a flag, name, output or exit code that differs
   from the same thing in the repo's other commands, then git's: a usage error
   in another shape or exit code, machine output without the repo's flag for
   it, output on success that nobody reads, a word the repo uses for something
   else.
4. **Fail visibly and safely.** Look for a silent fallback, a `|| true`,
   `2>/dev/null` or catch on a failure the caller needs to see, and a default
   that hides missing input. An error says what failed and what to do. When a
   read fails or state is unknown, the code stops before it writes.
5. **Measure before optimizing.** Look for a cache, a parallel path or a
   rewrite for speed with no before and after numbers, taken the same way, in
   the report. A plan names the measurement it will take.
6. **Small pieces, clean interfaces.** Look for a function or file whose
   one-line description needs "and", a caller that reads another module's
   private names or file format, or a decision (which, when, how many) fixed
   inside a helper whose callers need it to differ.
7. **Text a person can read and grep.** Look for opaque state where lines of
   text, TSV or JSON would do, colour, prompts or progress in piped output,
   and a name built at runtime or shortened so a search for the word misses it.
