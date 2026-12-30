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
provider (`openai`, then `openai-codex`) must list a GPT Astra for
work and a GPT Sol for `bstack-judge` and `review-pr`; an update takes the
newest of each. Launchers refuse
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
# Only the web reader uses this step in mixed mode. Empty: the newest Kimi Pro.
opencode = ""
# Reasoning effort of auto models: low, medium, high (default), xhigh, max, none.
effort = "xhigh"
# A plan (claude, gpt), a family (opus, sonnet, fable, astra, sol), or a full model id.
lead = "gpt"
build = "gpt"
judge = "gpt"
# Context tokens at which a desk or a builder compacts; 0: when the window is nearly full.
compact_at = 220000
```

Then `bercail bstack setup` or `bercail update`. `bercail bstack status` shows
each model as `auto` or `pinned`. A pin stays until you clear it, is used even
when you are not signed in to its plan, and skips every new release;
auto picks again on every update.

In mixed mode, setup and updates also pick the newest plain DeepSeek Flash
that Pi lists on `opencode-go` with a ready login. This separate builder takes
[small, well-defined briefs](02-the-bstack-agent.md#the-roles). Without the
model or login, the lead uses `build`. Neither `build` nor `opencode` pins Flash
for this role. Run `bercail reconfigure` after changing logins.

If Pi lists models but not one you configured, `bercail reconfigure` and
`bercail bstack setup` name the setting and stop before replacing the profile.
`bercail update` reports the same error and continues the rest of the update.
An empty or unavailable catalog skips this check.

A plan or family name takes a level, as in `judge = "sonnet:medium"`. `claude`,
`fable` and `gpt` use their pin above when it is set, with the pin's own level.
The other names always take the newest release.
[Shep's model](../shep.md#sheps-model) takes the same names, ignores those
pins, and is picked again at each launch.

Older configs may set `lead` or `build` to `claude` explicitly. To use the
new defaults, remove those lines and run `bercail reconfigure`. Without a GPT
pin or login, the default lead and builder leave the choice to Pi. A GPT lead
requires a Sol judge ([the roles](./02-the-bstack-agent.md#the-roles)). Higher
effort reasons longer and spends more of each plan; a model without the level
you ask for gets the next one down.

### Launch pins

Every role checks the exact `--model` it was given once Pi and bercail's
extensions have started. The launch ends with an error, before the prompt
reaches a provider, when Pi does not have that model, matches the name to
another one, or an extension selects its own. A model with `free` in its name
is refused at launch and at any later prompt. You can still switch to any other
model with `/model`.

No role loads your own Pi extensions, so they cannot swap its model or block its
tools. `bercail doctor` still names each global one whose source can replace
providers, select a model, or intercept `tool_call`: a `pi` you start loads it.

### Rate limits

After Pi's retries, a plan usage limit in mixed mode moves desks from Astra
to Opus and the judge from Sol to Sonnet to GLM. Shep and Discuss wait on
Opus, background Shep on Astra. The DeepSeek builder starts on Flash before
trying Astra and Opus. With [Use balance](https://opencode.ai/docs/console/go/#usage-beyond-limits)
on, OpenCode can charge your balance instead of reporting a plan limit, so
bercail stays on Flash.

A step with no model, no login or `free` in its name is skipped. When every
step is limited the desk waits for the first reset and reports itself
blocked. Esc stops waiting. See [How it runs](../bstack.md#how-it-runs).
A `fallback` key from an older release is ignored with a warning.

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
  stand in for a judge on a model that worked on the change
  ([how](../bstack.md#roles-and-models)).
- **A guard** that blocks force-push, `--no-verify`, and `gh pr merge` for every
  role, and autopilot's push to `main` or `master`. Other commits, pushes, and
  tags follow the repo's trusted [git policy](../config.md#git-policy-per-repo):
  what it allows goes through and is logged; the rest asks on a desk and is
  blocked in a headless run. Each agent gets that policy in its prompt.
- **The rate-limit pause** above, and the chains.
- **review-pr's reviewer** (`pi/review.json`): the judge's model with only Pi's
  read tools, kept inside the review's stack dir.
- **The web reader** (`pi/web-reader.json`): the GPT model at low effort, else
  the `opencode` line's, for one question, with only `web_search`, `web_fetch`
  and `answer`. Nothing starts it yet
  ([the plan](../plans/web-reader.md)).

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
