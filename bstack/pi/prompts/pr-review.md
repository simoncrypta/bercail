---
description: Manual PR prompt on the current model. Use bercail review-pr for the assigned reviewer
---
@gpt_only@
Do not review the PR in this turn. This prompt cannot start an independent Sol reviewer or change your role. Tell the operator to use `bercail review-pr <url>` for a Sol pass. Do not switch models.
@mixed@
Read `@pi_dir@/agents/bstack-pr-review.md` and follow it. It replaces your usual rules for this turn. Do not edit files or run commands that change anything.

The run dir to review: $ARGUMENTS

If no run dir is given, use the current PR's run dir in this stack. `bercail review-pr <url>` makes it.
@end@
