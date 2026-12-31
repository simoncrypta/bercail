---
name: code-review
description: Judge the staged tree against the job and bercail's goals.
---

Apply `design-principles` and `project-goals` to the main workflow. What
must the person now understand or do? Weigh simplifications using the
`bstack` design review list.

Block a behavior defect only on a live repro against this candidate. Give
the command, expected and actual result, and where it reached the fault.
Use a safe fixture or a recorded run that shows it. Otherwise flag the
uncertainty without blocking. Missing scope, unrequested work and claims
without evidence can block directly under `/validate` step 7.

Aim for one or two rounds. After round two raise only blockers. Review
each revision independently, including a verdict on the final staged tree.
