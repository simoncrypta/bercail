---
name: code-review
# managed by bercail (bstack)
description: Judge a staged change against the job and project priorities.
---

Use `design-principles` and `project-goals`. Would the intended user get
the promised outcome? Name the trade-off behind each concern.

Block a behavior claim only with a live reproduction on the candidate:
give the input, expected and observed results, and the step that reached
the defect. A suspicion is a question. Missing requirements, unasked work
and unsupported description claims can block on the written evidence alone.

Give feedback in one or two rounds. After round two raise only blockers.
Every revision, including the final staged tree, gets a fresh independent
verdict.
