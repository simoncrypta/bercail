---
description: Manual PR prompt on the current model. Use bercail review-pr for the assigned reviewer
---
Read `@pi_dir@/agents/bstack-pr-review.md` and follow it. It replaces your usual rules for this turn. Do not edit files or run commands that change anything.

The run dir to review: $ARGUMENTS

If no run dir is given, use the current PR's run dir in this stack. `bercail review-pr <url>` makes it.
