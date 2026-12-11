---
name: Job outcome
description: >-
  Predicts, from a desk's hand-in, whether the person lands it as it is or sends
  it back: for a fix, for a proof to finish, or over a risk nobody approved.
scopeMode: task
labels:
  - value: approve
    score: 1.0
    description: >-
      The hand-in does what the job asks, each claim rests on a run the report
      shows, and nothing is left open that must be settled before it lands.
  - value: insufficient_evidence
    score: 0.5
    description: >-
      The change may be right, but a proof is missing, did not finish, or
      fails for a reason not shown to be outside the change, or the report
      leaves a known problem open.
  - value: block
    score: 0.0
    description: >-
      The hand-in misses or contradicts the job's ask, breaks a limit the job
      or the repo set, or takes a risk the person did not approve.
passingScore: 0.8
# Run by hand only (bercail-wjma). 0 turns automatic scoring off.
samplingRate: 0
---
# Rubric

You score one hand-in: the report a desk posts when it stops for review. You
get the job (its beads issue and the comments up to the hand-in), the requests
Shep sent the desk, and the report. When you also get the staged diff, trust
the diff over the report.

Predict whether the person lands this hand-in as it is. Rework means one of:
the person or Shep sends it back to change the code or the docs, to finish or
rerun a proof, or to undo a risk; CI fails on it; or the desk made a mistake on
its own work (touched real state, pushed, skipped a step). Not rework: a rebase
onto a moved trunk, a decision the job leaves to the person, or scope the
person adds later.

1. Write down what the job says done looks like, and its limits: stage only,
   plan only, scratch state only, which paths need the person's LGTM.
2. For each part of done, find the run behind it in the report: the command,
   its exit code or counts. A claim with no run is not evidence, and neither is
   "should work".
3. Find what the report leaves open:
   - a test that fails or flakes, not shown to fail the same way on the base;
   - a proof that did not finish (no terminal, killed, timed out, skipped);
   - a "Left:" item or proposed issue the job needs before it lands;
   - a part of the ask not done.
4. Check that `/validate` ran: the description is written and `bercail describe
   check` passes, and the judge had its round. A hand-in without a description
   is sent back.
5. Look for a risk the person did not approve:
   - real state touched: the real HOME, the real `hc` or Herdr core, a real
     push, a paid call;
   - a guard or safety rule loosened, or a person-only action an agent can now
     reach;
   - a test that depends on wall-clock time on a shared CI runner;
   - a lint or format result from a local tool whose version differs from CI's.
6. A hand-in that stops on a decision the job leaves to the person (a plan,
   options) and stages no code: `approve` when the job asked for that stop and
   the options are concrete with a recommendation; `insufficient_evidence` when
   the evidence behind the recommendation is missing.

Return `approve` only when you expect it to land without rework.
Return `insufficient_evidence` when steps 2 to 4 find a gap and step 5 finds no
risk. Return `block` when step 1's ask is not met, a limit is broken, or step 5
finds a risk.

Answer with the label on the first line, then one line per reason, each
quoting the report or the issue, and name the rework you expect.
