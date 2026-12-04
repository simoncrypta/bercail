---
description: Check bstack's Pi logins and model roles, and walk through fixing what is missing
---
Help me set up bstack on Pi. Start by running `bercail bstack status 2>&1`.

Explain in a few lines which logins are ready, which model each role uses, and what is missing. For each provider that is not logged in, give me the one line to type in this Pi session (logins are interactive, so do not try to run them yourself):

- Claude: `claude auth login`, in a terminal (the bridge runs Claude Code on the Claude plan)
- ChatGPT: `/login openai` (choose Sign in with ChatGPT)

Then tell me to run `bercail update`, which picks the newest model of each logged-in provider and rewrites the bstack profile. To pin a model instead, I run `bercail config set bstack claude <Pi id>` (or `gpt`), with a Pi id such as `claude-bridge/claude-opus-5-5#high`. Do not edit bercail or Pi config files yourself, or run that command.
$ARGUMENTS
