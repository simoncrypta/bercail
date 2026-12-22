# Make it yours

bstack is opinions in files. Change the ones that don't fit.

## GPT-only desks

A handoff's `--model` changes one lead. To exclude Claude from bercail's
routing, set `gpt_only = true` under `[bstack]`, run `bercail reconfigure`,
then check `bercail bstack status` and `bercail doctor`. Reconfigure does
not replace the code in a running Pi. If an older Shep reports `GPT-only
requires …`, wait until it is idle, quit its terminal and choose **Start
Shep** after deploying the fix. See [stale code](../shep.md#stale-code)
for restarting desks on the same session.

This overrides the pins, role choices and lead trial below. One signed-in
provider (`openai`, then `openai-codex`) must list both `gpt-6.3-astra` for
work and `gpt-6.2-sol` for `bstack-judge` and `review-pr`. Launchers refuse
an old mixed profile or an incomplete GPT-only install, even if reconfigure
could not replace the old files. Check `/login` in Pi, `pi --offline --list-models`
and the reported install error, then reconfigure again.

`bercail sibling` starts the builder on Astra and the independent judge on
Sol through `hc`. If Sol is unavailable, review stays blocked. An old
[review desk](../review.md) must match the published model and pin before
bercail sends it another pass or summary. Switching back to Sol cannot turn
another model's work into independent review.

**GPT-only guides dispatch, not the session.** Pi can resume a saved model
or use one you pick. A limit pauses the run without an automatic Claude
fallback. You can use [`bercail desk model`](../config.md#a-desks-model)
to continue on another available model without resending the request.
Even an export-only `/bug` report can send conversation content directly
to the selected model for a summary.

To restore the normal routing below, set `gpt_only = false`, reconfigure
and start fresh sessions.

## Models and roles

Everything lives under `[bstack]` in `~/.config/bercail/config.toml`:

```toml
[bstack]
# Empty: auto, the newest model of that plan. A Pi model id pins one.
claude = ""
fable = ""
gpt = "openai/gpt-6.3-astra"
# Reasoning effort of auto models: low, medium, high (default), xhigh, max, none.
effort = "xhigh"
# A plan (claude, gpt), fable, or a full model id.
lead = "gpt"
build = "gpt"
judge = "gpt"
```

Then `bercail bstack setup` or `bercail update`. `bercail bstack status` shows
each model as `auto` or `pinned`. A pin stays until you clear it, is used even
when you are not signed in to its plan, and skips every new release;
auto picks again on every update.

Older configs may set `lead` or `build` to `claude` explicitly. To use the
new defaults, remove those lines and run `bercail reconfigure`. Without a GPT
pin or login, the default lead and builder leave the choice to Pi. A GPT lead
requires a Sol judge ([the roles](./02-the-bstack-agent.md#the-roles)). Higher
effort reasons longer and spends more of each plan; a model without the level
you ask for gets the next one down.

### Rate limits

When a role hits a limit after Pi's own retries, it pauses until the limit
resets and then goes on with the same request, on the same model. The desk
shows the reset time and reports itself blocked; Esc stops waiting. Claude
Fable (the `fable` model) is the one stand-in: while GPT is limited, it judges,
so `/validate` still finishes without spending Opus; and while a limit holds
Opus alone, a role on Opus goes on with Fable. Each goes back to its own model
once that limit lifts. A Claude plan window limits Fable too, so then the role
pauses. [How it runs](../bstack.md#how-it-runs)
has the details. A `fallback` key from an older release is ignored with a
warning.

Claude IDs use `claude-bridge/`, for example
`claude-bridge/claude-opus-5-5:high`, as `pi --list-models` and
`handoff-spawn --model` write it. The bridge uses `claude auth login`, not
Pi's Anthropic login. Status and doctor count a subscription only when
`claude auth status` reports `authMethod` `claude.ai` or `oauth_token`.
Run `bercail update` after changing model pins. `bercail doctor` flags stale
profile data and lists the providers found dead in the last day. See
[How it runs](../bstack.md#how-it-runs) for installation and role launches.

## What bstack sets up in Pi

- **The lead on the desk**, on the lead's model, with bercail's instructions
  (`pi/instructions.md`), its prompt templates (`/validate`, `/handoff`, ...), and
  bercail's skills.
- **The roles** in `pi/roles.json`: the argv `hc` runs for each, with no shell,
  each with its own model and brief. `bstack-judge-sol` and `bstack-judge-claude`
  stand in for a judge on the lead's own model
  ([how](../bstack.md#roles-and-models)).
- **A guard** that blocks force-push, `--no-verify`, and `gh pr merge` for every
  role, and autopilot's push to `main` or `master`. Other commits, pushes, and
  tags follow the repo's trusted [git policy](../config.md#git-policy-per-repo):
  what it allows goes through and is logged; the rest asks on a desk and is
  blocked in a headless run. Each agent gets that policy in its prompt.
- **The rate-limit pause** above, and the Fable stand-in.
- **review-pr's reviewer** (`pi/review.json`): the judge's model with only Pi's
  read tools, kept inside the review's stack dir.

Pi's own settings and logins stay yours: bstack passes everything with flags
and adds only the bridge package to Pi's settings, plus a 40k compaction
reserve for each `claude-bridge` model so Pi compacts before Claude Code
refuses the prompt ([why](../bstack.md#how-it-runs)). A larger reserve you set
stays. A model bstack picks that Pi's catalog does not list yet goes into Pi's
`models.json` with its limits, until the catalog lists it.

## Your own files

Older releases wrote the roles as herdr-core templates in
`~/.config/herdr-core/templates/bstack-*.md`, each with a
`managed by bercail (bstack)` line, and before v0.18 the council seats
(`bstack-council-*.md`). An update removes each one that still has that line,
and leaves a template without it, which `bercail sibling` does not start.
`~/.local/share/bercail/pi/` has no line: it belongs to bercail, and every
update rewrites it.

## Skills

bstack's skills are in `~/.agents/skills` ([the list](../cli.md#skills)), with
a link in `~/.pi/agent/skills` for each. Every bstack role also loads them with
`--skill`, so Pi's settings cannot filter them out. An update removes the
`council` and `review` skills releases before v0.18 installed, and their links,
when a skill's `SKILL.md` is one bercail shipped. It removes only the files
bercail shipped, byte for byte: a file you added or edited there stays.

Add your own skill next to them. Write one when you have corrected the same
mistake twice, not before. Better still, when a lint, a test, or a type can
catch the mistake, add that, so nothing depends on an agent reading a rule.

Next: [Recipes and pitfalls](./09-recipes-and-pitfalls.md).
