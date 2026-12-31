---
name: design-principles
description: Weigh design choices against the person's review burden.
---

Start with `AGENTS.md` → Principles and `bstack` → Design review list.
Which choice makes the change easier for one person to explain? Sketch
the data and its owner first. Try removing a moving part before adding one.
If a mistake keeps recurring, prefer a check at its source to another
reminder in a prompt.

For Shep, use `.agents/behaviors/`: can the person tell what Shep just
verified, what changed since their decision and what still needs their say?
Push back if a shortcut makes those answers harder to find.
