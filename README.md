# bercail

**Run several AI coding agents in parallel and see where you’re needed.**

Tell Shep what you want to get done. Shep gives each job to a coding agent
in its own workspace, called a *desk*. From one screen, you can see who’s
working, who’s waiting for an answer, and which changes are ready to review.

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

## What you get

- **Keep working while agents work.** Each desk has its own copy of the code.
  Open any desk to follow along or give feedback without interrupting
  your own work.
- **Answer questions in one place.** Shep gathers decisions in a single panel
  with the options and, when it has a recommendation, the reasoning behind it.
  You can answer without reading through every agent’s conversation.
- **Review changes with context.** Each desk runs tests, describes what changed,
  and gets a second opinion. You can review the code and request changes
  before anything is committed.
- **Stay in control of what ships.** When you’re ready, Shep handles the commit,
  follows your project’s rules, and watches the checks in the background.
  Changes to files your project marks as high-stakes always wait for your
  explicit approval.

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
