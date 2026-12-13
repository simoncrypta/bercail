# bercail

**Run several AI coding agents in parallel and see where you’re needed.**

## The bigger idea

Five agents can write code at once. You still have to understand what
you’re shipping, one change at a time.

Bercail is built around that constraint. You define what a good result looks
like. Agents work in parallel and bring back changes you can inspect, along
with the evidence that they work. Shep, your coordinator, keeps track of
who’s working, who needs a decision, and what’s ready for review.

You spend your time deciding what to build, weighing trade-offs, and
reviewing the result. **You should be able to explain why a change belongs
in your project, even if you didn’t write a line of it.**

## Quick start

```bash
curl -fsSL https://bercail.dev/install.sh | bash
```

Bercail runs on [Herdr](https://herdr.dev) with a ChatGPT plan, a Claude plan, or both.

[Finish setup](#finish-setup) · [See what the installer changes](docs/install.md)

<a id="or-install-it-yourself"></a>
<details>
<summary>Install with mise or packslip</summary>

Current release: [v0.22.3](https://github.com/simoncrypta/bercail/releases/tag/v0.22.3).

```bash
mise use -g packslip:github.com/simoncrypta/bercail   # mise 2026.9.2+
bercail install
```

mise waits 24 hours before it takes a new release. Can't wait? Pin it: `mise use -g packslip:github.com/simoncrypta/bercail@0.22.3`.

With packslip alone, run `packslip install github.com/simoncrypta/bercail`.

</details>

![Shep's view: the Decisions and Routines panels left of Shep's terminal, and the spaces and agents on the right, with one desk done, one working and one blocked](bercail/preview.png)

## How it works

1. **Describe the outcome.** Tell Shep what you want in your own words.
   Shep writes down what counts as done and how to check it.
2. **Work in parallel.** Shep assigns the job to a *desk*, a
   coding agent with its own checkout. You can open any desk to follow
   along without disturbing your own work.
3. **Make decisions in one place.** When an agent needs your input, Shep
   brings you the question, the options, and a recommendation when it has
   one. You can answer without reading through every agent’s conversation.
4. **Review the result.** The desk runs tests, describes the change, and
   gets a second opinion. It leaves the code uncommitted so you can read
   the diff and ask for revisions.
5. **Ship when you’re ready.** Shep commits the change, watches the checks
   in the background, and follows your project’s merge rules. Changes to
   files marked as high-stakes always wait for your explicit approval.

## The tech behind it

| Tool | What it does |
| --- | --- |
| [Herdr](https://herdr.dev) | Shows Shep, your decisions, and all your desks in one window. |
| [Pi](https://pi.dev) | Runs Shep and the coding agents using your ChatGPT plan, Claude plan, or both. |
| Git worktrees | Give each desk its own checkout so agents can edit the same project in parallel. |
| [Beads](https://beads.gascity.com/) or [Entire](docs/entire.md) | Keep the job description and acceptance criteria with the project. |
| [tuicr](https://github.com/agavra/tuicr) | Opens each change for review in the terminal. |

## Finish setup

1. Run `bercail bstack setup` to connect ChatGPT, Claude, or both.
2. In Herdr, press `Ctrl+Shift+L` and select **bercail**.
3. Run `dev` in your project directory and tell Shep what you want to do.

If something is missing, run `bercail doctor`.

## Learn more

[Follow a job from request to review](docs/workflow.md) ·
[Check requirements](docs/stack.md) · [Keyboard shortcuts](docs/keys.md) ·
[All documentation](docs/README.md)

## Credits and license

bercail ships copies of [pi-emphasis](https://github.com/johnlindquist/pi-emphasis), pstack's statechart skill, [herdr-focus-to-hover](https://github.com/jankeesvw/herdr-focus-to-hover) and Herdr's own mods, each under its license, and borrows from pstack and gstack. [Credits](docs/credits.md) has the list.

[MIT license](LICENSE).
