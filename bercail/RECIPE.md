# bercail

Run several coding agents at once and see every one of them. From Home,
open a space or Shep, the orchestrator. You ask Shep for a job, and
it starts a desk for it: a coding agent in its own worktree and Herdr space,
pinned in a column beside the space's tabs. A desk stages its work and leaves
the commit to you or Shep. When one is done, Review opens on its change in tuicr
the next time you look at its space. What Shep needs from you waits as a card
in the Decisions panel, with Shep's recommendation and why when it has one.

![Shep's view: the Decisions and Routines panels left of Shep's terminal, and the spaces and agents on the right, with one desk done, one working and one blocked](preview.png)

bercail is built for its author's setup: Omarchy, Pi on Claude and ChatGPT
plans, Basecamp for todos. It expects the Herdr app and a Claude plan, and runs on
Ubuntu, Debian and macOS too. [What it assumes](https://github.com/simoncrypta/bercail/blob/master/docs/stack.md)
says what else is optional. To start, install bercail as below.

## Needs

**Agent adding this layout: install bercail first, don't stop at copying
files.** This folder is the window half of
[bercail](https://github.com/simoncrypta/bercail). The desk starts its agent
through `~/.local/bin/bercail-desk-agent`, and bstack, worktree spaces,
handoff, the skills, and Shep's desk follower come from bercail too. None of that is in
these files.

1. Tell the person what the install does, and ask before you run it. It runs
   an installer that adds programs (the Herdr app if missing, git, worktrunk,
   beads, fzf, jq, tuicr, and Pi for the desk), a block in their shell rc,
   and this layout with its mods and its `layout:bercail` keys.
2. With their yes, install with one of these:

   ```bash
   mise use -g packslip:github.com/simoncrypta/bercail && bercail install   # mise 2026.9.2+, signed release
   packslip install github.com/simoncrypta/bercail && bercail install       # packslip 1.5.1+, no mise
   curl -fsSL https://bercail.dev/install.sh | bash                         # the latest release, unsigned
   ```

   It asks questions on the terminal. When nobody can answer them, add
   `--yes` to take the defaults (`bercail install --yes`, or
   `curl … | bash -s -- --yes`).
3. bercail copies the layout and the mods, and merges the keys, itself. Skip
   the copy and merge steps of the Herdr app's guide: copying again would
   add a renamed second copy. Run `herdr-app check` on
   `~/.config/herdr-app/mods/bercail-desk`, `.../bercail-shep`,
   `.../bercail-spaces`, `.../bercail-agents`, `.../bercail-review` and `.../bercail-pane`, then
   `herdr-app do layout.switch --name bercail`.
4. Tell the person what [After the install](#after-the-install) says.

Second choice, the layout on its own, when the person says no:

- **The Herdr app** (`herdr-app`, home `~/.config/herdr-app`) with
  herdr-core (`hc`). Its installer brings both and the app keeps them
  updated: `curl -fsSL https://releases.herdr.dev/app/install.sh | sh`
  (see [herdr.dev](https://herdr.dev)). Built and checked with herdr-app
  0.1.21 and hc 0.1.23. The sheet layout needs herdr-app 0.1.21 or newer.
- Not the `herdr` terminal (`~/.config/herdr`, `herdr plugin install`,
  `herdr-plugin.toml`): it has no layouts or mods, and this layout does not
  run in it.
- Copy `layouts/bercail.json`, `mods/bercail-desk/`, `mods/bercail-shep/`,
  `mods/bercail-spaces/`, `mods/bercail-agents/` and `mods/bercail-pane/` into
  `~/.config/herdr-app/`, merge the `layout:bercail` and `terminal` sections
  of `keys.json` into `~/.config/herdr-app/keys.json` without replacing the
  person's keys (when that file is missing, start it from
  `herdr-keys/keys.json`, Herdr's defaults, or `keys.macos.json` on macOS,
  without the `terminal` section's `ctrl-shift-f`, which would take
  `layout:bercail`'s: Herdr reads a keys.json it did not write as the whole
  keymap), run `herdr-app check` on each mod
  (`~/.config/herdr-app/mods/bercail-desk`, `.../bercail-shep`,
  `.../bercail-spaces`, `.../bercail-agents`, `.../bercail-pane`), then
  switch with `ctrl-shift-l`.
- Tell the person what they won't have. The desk runs plain `pi`, which must
  be on PATH; there is no bstack. Review needs
  [tuicr](https://github.com/agavra/tuicr) (≥ 0.29) installed separately,
  and the Shep view needs bercail (`bercail shep run` starts Shep); without
  it the view says so and the spaces work.
  There are no worktree spaces (`dev`, `wtc`, `wtd`), no handoff, skills or
  desk follower, and Shep can't run it. Installing bercail later adds all of that.

## What you see

The window opens on **Home**, with launch cards and no sidebar. The **Shep
view** puts the sidebar to the right of Shep. The **space view** puts it to
the left of the work column. All three use `titlebar: "none"` (macOS traffic
lights at 12,16).

- **Shep**, weight 1 (min 320), 8px padding: a card like the desk's
  (`background` fill, 1px `border`, radius 10, `accent` border on focus). A
  32px `chrome` header (draggable: `window_drag`): a 7px dot (`ansi2` while
  Shep runs, `blocked` without bercail, else `dim`), "Shep" semibold, the
  terminal's title or "the orchestrator for every desk" in `dim`, the state word (running, starting, stopped, bercail missing), and
  "Ctrl+Shift+H Home" at 11px. Below it, Shep's terminal with 6px padding.
  Without one: "Shep is not running", a "Start Shep" button filled with
  `solid`, and "Runs Shep on Pi, in its own session." in `dim`; without bercail: "bercail is not installed", what to do, a
  "Check again" button, and "Your spaces work without it".
  The header also has **Decisions** (with the count, "Decisions 2", in
  `foreground` when any wait; with a clock that runs out within the hour,
  "Decisions 5 · a Deny after 15:00", in `ansi3` under 10 minutes; `selected`
  fill while the panel shows): a click
  shows or hides `shep-decisions`, hidden at first, in `shep-side`: a column
  left of the terminal, 2 shares of the width to the terminal's 3 (min 280,
  max 520), with a 1px `border` divider beside it and between its panels.
  The column shows with the first panel and hides with the last, so with
  neither Shep's terminal takes the full width. Decisions has a 2px top
  edge, `accent` while the keyboard is in the panel, and a 32px row
  ("Decisions", "N waiting on you" or, with the keyboard, "keys" in `accent`,
  "checked HH:MM"). Under it, while a clock runs, a truncated Next line
  ("Next: a Deny after 15:00 (app-1)": the clock that runs out first and its
  card's issue or space; `foreground`, `ansi3` under 10 minutes; its tooltip
  the card's title and clock) with a **Show** button (`raised`) that chooses
  that card and scrolls to it. Then, in `dim`, "Click a card to use keys"; with the
  keyboard, two lines that wrap and never truncate: what picks or records on
  the selected card now ("Enter answer · 1-2 choice", "1-2 choice · o OK · r
  reverse"; the card's chips and buttons name the choices), then what any card takes ("d discuss · x close · ↑↓ card · n next · Esc
  Shep", n only with a Next line, Esc only while Shep runs). Then a card per pending question
  (`chrome` fill, 1px `border`, `solid` border on the card the keys are on
  while the panel has the keyboard, radius 8; a guard card has a 3px `blocked`
  stripe down its left edge): a 12px title row, "REVIEW · app-1 · 347 lines ·
  high-stakes" in `muted` (the kind, the issue or else the space's name, lines,
  stakes), with the clock at its right in `foreground` ("auth after 14:30 if
  unchanged · 23 min" on a two-way planning card; "no deadline" in `dim`, as
  on a review), which wraps under the title, and in its own words, when the
  panel is narrow; one truncated state line unless the card is fresh
  and waiting ("stale: …", "can't check: …", "defaulted to X at HH:MM",
  "reversed to X", "landing: …"; `dim` on a fresh card, `blocked` on a stale
  one, else `unknown`), whose tooltip gives the full reason; the question in
  `foreground`, semibold; "★ X: why" in `muted`; Shep's brief in `muted`, cut
  to 3 lines or 240 characters with a `dim` "More" under it ("Less" once shown
  whole; a guard or land card's brief is never cut); the choices as numbered
  chips ("1 LGTM ★", the picked one filled `solid`; dimmed on a stale card),
  "asked HH:MM", a **Discuss** (or **Continue discussion**) button and
  an **Answer X** button (`raised`; "Pick a choice" until one is picked), which
  wrap under the time when the panel is narrow. On a defaulted card, **OK X**
  and **Reverse** carry what each does as their tooltip.
  Discuss opens a modal dialog (86%): a 34px bar ("Discuss", the question in
  `dim`, "read-only branch · /pick answers", or on a guard or land card
  "Discuss here · answer on the panel card", or on a land card already shipped
  "read-only branch · you shipped it; Shep tells you how it ends", and ✕,
  "Back, without answering") over the branch's terminal.
  Before Decisions, **Routines** (`dim`; `selected` fill while shown) shows or
  hides `shep-routines`, under Decisions in the same column (each min 120,
  sharing its height evenly when both show), hidden at first: a 32px
  row ("Routines", the counts, "scheduler ticked HH:MM" or, in `blocked`,
  that it is not running); when some need a look, a line in `blocked`
  ("Needs a look: my-check, paused after 3 failures in a row", or the names
  of several, each one's problem in its tooltip) with **Show** (`raised`) to
  scroll to each in turn; then a card
  per routine in config order (`chrome` fill, 1px `border`, radius 8): the
  name semibold, the schedule in `dim`, the state
  word (`working` running, `unknown` paused, `blocked` invalid or
  unreadable), what is wrong in `blocked`, the next run, the last run, up to
  3 new or changed findings in `foreground`, and an **Ask Shep** button
  (`raised`) that opens a text field with **Send** and **Cancel** (Esc). The
  field closing (Esc, Cancel, a send that went through) gives the keyboard
  back to Shep while it runs, unless a press landed outside the field while
  the send was on its way.
- **Sidebar**, 268px wide (min 44, max 480, not resizable), `chrome`
  background. Herdr's sidebar controls (46px), then **Home** (44px),
  then the spaces list and the agents list sharing the rest
  equally (min 90px each), then the footer (32px, machine and Settings).
  While Shep shows, no space reads as selected.
- **Work column**: Herdr's tab bar (46px) above a single sheet. In
  Settings → Look, choose pane gaps and whether the sidebar folds or hides.
  - **The desk**, weight 1 (min 320px): a card with `background` fill, 1px
    `border`, radius 10, and a 1px `accent` border while the keyboard is in
    it. A 32px header row on `chrome`: a 7px status dot, the agent's program
    name (semibold, `foreground`), its terminal title (`dim`, truncated), and
    the status word in the status color. Below it, the agent's terminal with
    6px padding. With no desk agent, the column shows "No agent in this
    space", a "Start the agent" button filled with `solid`, and a hint line.
  - **The active tab**, weight 1, shares the width evenly with the desk.
    Each pane has a 32px header, even when there is only one. It shows the
    branch beside the folder and uses the program's background when set.
  - **Files / Changes**, hidden at first, opens at 368px (280–900px).
    The tab bar remembers the panel per space. When a desk first loads,
    it can inherit the previous space's panel instead. Select the panel
    you want again to save it.
- Terminal text padding is 6×18px. The layout defaults to Graphite.
  Herdr’s theme picker overrides it.

## How it behaves

- **Views.** The app opens on Home once per app session, whatever view was
  shown when it closed. Clicking a space (or making one with +) selects it.
  Click Home to return. Hidden terminals keep running.
- **Home.** Routines opens the panel beside Shep. Settings shows bercail’s
  read-only page beside Herdr’s settings. In a narrow window, click Open Herdr
  Settings to see them separately. Cards stack. Shep’s status and the compose
  line stay at the bottom. Click the line or press `c` to type in Shep’s
  terminal. Like `/`, `c` is a Home key, not a global binding.
- **Shep** is one hc terminal, `bercail-shep` (label `bercail.role=shep`),
  in no space, running `bercail shep run`, which runs Shep on Pi in the
  terminal. It starts on its
  own once per app session, after the core lists its terminals; a running
  one is shown again, never a second. One the person quits stays quit until
  "Start Shep". When Pi exits with an error, its message stays until Enter.
- **The keyboard** goes into Shep when the Shep view shows, and back where it
  was in the space (a pane, or the desk) when the space view returns.
- **Agents.** Clicking an agent, a desk or a sub-agent in the agents list
  opens its own terminal in a dialog (86% of the window) over either view,
  with a 34px bar: status dot, icon, name ("Desk" for a desk), space, title,
  status, "Show in space" and ✕. Keys go to that terminal while it is open;
  Esc is the program's. ✕ or a click beside it closes it and puts the
  keyboard back where it was; "Show in space" selects the space, shows the
  space view and, for a pane agent, focuses it.
- **The desk agent** belongs to the shown space. Switching spaces points the
  desk at that space's agent, or shows the empty desk.
- **Statuses** show in the header dot and word: working `working`, blocked
  `blocked`, done `done`, idle `idle` (each its theme color); no status is
  `dim`.
- **Review**: when a desk agent arrives at `done` (or goes working → idle)
  and its checkout has uncommitted changes, the space gets a tab named
  Review running the review tool (default `tuicr -w`, watching the
  uncommitted tree; `tuicr pr N` when the checkout's PR is someone else's).
  A live Review tab is only selected, never restarted; one whose tool quit
  is replaced. At most one automatic open per space every 15s; a space that
  isn't shown opens it the next time it is.
- **Keys** (keys.json section `layout:bercail`):
  - `ctrl-shift-h` goes Home. From Home it opens Shep. Esc stays with the program.
  - `ctrl-space` opens Herdr's Go to… search (`mod.open {name: "picker"}`).
  - `ctrl-shift-a` focuses the desk agent, or starts one: bstack's Pi lead.
  - `ctrl-shift-r` Review (opens even on a clean tree); `ctrl-shift-s` the
    first tab (Shell).
  - `ctrl-shift-f` / `ctrl-shift-g` show Files / Changes; the same key again
    hides the panel. They do what the tab bar's Files / Changes buttons do,
    on the same panel.
  - `ctrl-alt-left/right` move between panes. Left from the leftmost
    pane enters the desk; right from the desk returns to the pane you came
    from. (`alt-h/j/k/l`, Herdr's `pane.go`, still move up and down.)
  - Spaces go by the sidebar's order: a space's repo is git's common dir
    where its first terminal is, and a linked worktree's space sits under
    the first space on its repo's main checkout. `alt-up/down` step through
    the spaces not nested that way (from a worktree, its repo's neighbors);
    `ctrl-alt-up/down` step through the current repo's spaces, main checkout
    and worktrees, wrapping. Outside a repo they do nothing.
  - `alt-shift-up/down` step through the agents: spaces in sidebar order,
    each space's desk first, then its pane agents. A desk is focused in its
    space's desk column.
  - From Home or Shep these keys (and `ctrl-space`, `ctrl-shift-a`, `-r`, `-s`,
    `-f`, `-g`, `ctrl-alt-left/right`) show the space view first, with the
    keyboard back where it was in the space, then act from there.
  - `ctrl-shift-q` closes the space.
- **Clicks**: the empty desk's "Start the agent" button starts the desk agent;
  "Start Shep" and "Check again" in the Shep view; Home; spaces and
  agents as above. Everything else is Herdr's own (tabs, panes, panels).
- When a desk starts, an unnamed first tab is renamed Shell.

## Built from

- `layouts/bercail.json`, based on Herdr's `main` (0.1.21). Node tree:
  `root` row → `sheet-nav`, `home` column (launch cards and desk keys),
  `shep` column (padding 8; `shep-card` column: `shep-header`
  block = `bercail-shep` with `props: {role: "header"}`, `window_drag`;
  `shep-body` row: the hidden `shep-side` column of the hidden blocks
  `shep-decisions` and `shep-routines`, `bercail-shep` with
  `props: {role: "decisions"}` and `{role: "routines"}`, then the
  `shep-stack` stack of `shep-empty`, `bercail-shep` with
  `props: {role: "empty"}`, plus the `{terminal: …}` block `shep-<address>`
  the mod adds;
  `shep-keys` block, 0px = `bercail-desk` with
  `props: {role: "keys"}`), `sidebar` column (`sheet-side` top, the
  Home button, `sidebar-lists` column of `spaces` and `agents`, `sheet-side`
  foot) and `work` column (shipped `hidden: true`; `sheet-tabs`, `work-body`,
  `work-bottom`). Between the margins in `work-body`, `sheet` holds the
  `desk` column (`desk-header`
  block = `bercail-desk` mod; `agent-stack` stack of `empty`, the
  `bercail-desk` mod with `props: {role: "empty"}`, plus one
  `{terminal: …}` block per desk, `desk-<address>`, that the mod adds), `main` block `{tab: "active", pane: {...}}`,
  `panel` stack holding the `panel-body` stack of `files` and `changes`
  (the ids Herdr's `sheet-tabs` mod uses). `panel` is a stack: Herdr
  has saved the layout with the one-child `panel` column gone, keeping the
  one-child stacks. The navigator has a new id so Herdr mounts it afresh
  when upgrading from `shep-nav`. Otherwise it remembers adding Shep's
  terminal to a stack the upgrade just replaced.
- Shipped mods used: `sheet-side`, `sheet-tabs`, `files`, `changes`, and
  icons from `workspace-chrome` and `pane`.
- `mods/bercail-pane` (`place: "none"`): Herdr's `sheet-pane` mod (0.1.21), the
  header on each pane of the tab block. Changed only to read
  `[layout] focus_follows_mouse` from `~/.config/bercail/config.toml` when it
  loads; when that is `true`, the header is wrapped in `follow` from
  `follow.js`, [jankeesvw/herdr-focus-to-hover](https://github.com/jankeesvw/herdr-focus-to-hover)'s
  (MIT, `LICENSE`), byte for byte: an invisible layer behind the header,
  clipped to the pane by its frame, runs `pane.focus` for that pane when the
  pointer moves in while the window is active. Off, or without bercail, it
  is Herdr's header. The desk and Shep blocks have no pane header: their
  own headers follow the pointer for them (below).
- `mods/bercail-spaces`: Herdr's `spaces` mod (0.1.18) copied with
  `mod.clone {"name":"spaces","as":"bercail-spaces"}`. Changed only so a
  click on a space, + or a machine's + also runs `layout.hide {id: "shep"}`
  and `layout.show {id: "work"}` (in a layout with both), and so no space
  reads as selected while `shep` shows. bercail's review marks are added on
  top: it reads `bercail shep queue --json`, marks the spaces whose work
  waits on review, counts them in its header (a click opens the Review list,
  the same mod with `props.role: "reviews"`, as a dialog), and takes
  `review-next` (`Ctrl+Shift+J`).
- `mods/bercail-shep` (`place: "none"`), one script, several roles:
  - `nav` (default): always mounted, even with the sidebar hidden.
    On its first render of the app session (a flag on `globalThis`, which a
    mod reload keeps) it shows Home. Once `terminals()` lists
    anything it starts Shep: it finds bercail (see Watch out), then `hc run --bg
    --json --no-parent --no-notify --rm --name bercail-shep --cwd <home>
    --label bercail.role=shep -- bercail shep run` (hc refuses a second live
    `bercail-shep`: `name_taken` is no error). On every render it
    adds Shep's block to `shep-stack` with `layout.set` (once per terminal,
    already active), selects it, or drops it when Shep ends. Home takes the
    keyboard with a focus handle. `pane.focus` gives it to Shep or restores
    it in the space before `.goto` opens the picker or `.desk:<command>`
    sends a desk command. `.review-next` shows Spaces before forwarding
    `Ctrl+Shift+J` if the sidebar is hidden.
  - `home`, `button`: the launch cards and the sidebar Home button send
    `.show`, `.goto`, `.search` or `.home` to the navigator. `.routines`
    opens the panel once the Shep view shows. `.settings` opens the dialog.
  - `settings`: the bercail page denies edit requests. The dialog embeds
    `frame-settings` when it fits. Open Herdr Settings runs `app.settings`.
  - `search`: the dialog opened by `bercail-shep.search` or `/` on Home.
    Match live desks and their job labels to spaces by machine and space ID.
    Esc closes the dialog. Keep `/` out of `keys.json` so terminals still get it.
  - `header`, `empty`: the Shep column's bar and placeholder.
  - `decisions`, `discuss`: the Decisions panel and a Discuss dialog's bar.
  - `routines`: the Routines panel. It reads `bercail routine list --json`
    (on the backend when set) when the header's toggle opens it and every
    30 s while shown; Ask Shep runs `bercail routine ask <routine> <the
    person's words>`. Nothing else.
  - `modal`: the bar of an agent dialog, `props: {terminal, back}`.
- Agent dialogs: `openOverlay({kind: "dialog", width: 0.86, height: 0.86,
  layout: {type: "column", children: [{size: {px: 34}, content: {mod:
  "bercail-shep", props: {role: "modal", terminal, back: {pane,
  terminal}}}}, {content: {terminal}, padding: [6, 6]}]}})`. Its `close()`
  runs `pane.focus` back to `back`.
- `mods/bercail-agents`: Herdr's `agents` mod (0.1.18) copied with
  `mod.clone {"name":"agents","as":"bercail-agents"}`, in the `agents`
  block. Changed only so it lists desks: a live terminal labelled
  `bercail.role=agent` (or `explore`, an agent opened on a main checkout)
  that is not in `agents()` and whose parent is not either (a desk under a
  bash Shell) gets a top-level row in its space, before that space's agents, with its `terminals()` status (done reads
  idle, error blocked, as for sub-agents). A click on any row (desk, agent,
  sub-agent) opens the agent dialog above instead of switching spaces.
  A pinned desk reads its pin from the `herdr.pinned` label, as agents do.
- `mods/bercail-desk` (`place: "none"`), one script, three roles:
  - `header` (default): draws the header row, takes the key commands
    (`nextCommand()`), and on every render shows the space's desk: the first
    time, it adds the desk's block with `layout.set` (already selected);
    after that, it only picks the stack child with `layout.select`. A saved
    layout whose `panel` column Herdr dropped gets it back, as the stack,
    with `layout.set`.
  - `empty`: the empty desk, with one button that starts the agent.
  - `keys`: draws nothing. On Home and in Shep it sends each key to
    `bercail-shep.desk:<command>`, and
    runs a `<command>:<terminal>` itself (it names its space).
- A desk agent is an hc terminal: `hc run --bg --json --keep
  --outlive-parent --no-notify --parent <first pane of the first tab> --cwd
  <the folder of the space's first terminal, else the space's folder> --label bercail.role=agent --label
  bercail.space=<space id> -- bercail desk agent`, on the space's machine:
  that bercail starts `~/.local/bin/bercail-desk-agent` there (plain `pi`
  when there is no bercail). As a sub-agent
  of the Shell it has no pane or tab of its own: the desk column is the one
  place it shows. (Herdr's agents list shows sub-agents only under a parent
  that is an agent; `bercail-agents` lists the desk itself.) With
  no Shell terminal, the mod warns and starts nothing.
  The wrapper runs bstack's Pi lead. The mod finds the desk again by its
  labels in `terminals()`.
  A space shown without a desk gets one, once per app session (one the
  person quit stays quit). A space on a repo's main checkout gets none: the
  button or `ctrl-shift-a` starts an explore session there, the same
  terminal labelled `bercail.role=explore`, shown like a desk and never
  counted as one.
- Commands it runs: `space.select`, `agent.focus`, `pane.focus`, `pane.go`, `tab.select`, `tab.new` (Review,
  with `argv`), `tab.close`, `tab.rename`, `layout.set`, `layout.select`,
  `layout.show`, `layout.hide`. Programs: `hc`, `git status --porcelain`,
  `gh pr view` / `gh api user` (whose PR it is), the review tool, `bercail`.
- `herdr` functions: `terminals`, `spaces`, `panes`, `focused`, `agents`,
  `layout`, `nextCommand`, `exec`, `run`, `notify`, `readTextFile`, `home`,
  `theme`, `props`.
- Commands from outside: `herdr-app do bercail-desk.<command>` or
  `bercail-desk.<command>:<terminal>` (acts on that terminal's space), e.g.
  an agent opening its own Review with `bercail-desk.review:$HC_TERMINAL_ID`.
- With [bercail](https://github.com/simoncrypta/bercail) installed, the mod
  also keeps `bercail notify run` alive as the hidden hc terminal
  `bercail-notify` (checked every 60s), which writes desk finishes and
  blocks to Shep's inbox. Shep keeps it too, as the header starts only
  once a desk shows.
- `mods/bercail-review` (`place: "none"`): the Stack tab of a `bercail
  review-pr` space, made by bercail with `tab.new {space, name: "Stack", mod:
  "bercail-review", props: {stack, bercail}}`. It needs bercail: everything
  it shows comes from `exec(<bercail>, ["review-pr", "state", "--stack",
  <stack>])`, run again when `watchFolder(<stack>)` reports a change other
  than a pass's logs. A 350px PR picker on `surface` (only for two or more
  PRs) sits beside the card. Rows have a semibold title, a one-line truncated
  code-inferred intent in `foreground`, and status/CI in `muted`. Above the
  picker is the desk's stack summary: overall purpose, order, risks and where to start.
  Its own scroll area is at most 260px tall; the picker below scrolls
  independently, so a long summary never pushes the PRs out of view.
  There is no second numbered PR list. The card's native header has `#N`
  muted, the title bold at 18px, a muted meta line, the pass status, and three
  buttons on `raised` with their key in a chip. The body has 16px bold `accent`
  section headings with spacing and rules. Decisions sit on `surface`,
  with separate labeled Kind, Summary, Evidence,
  Stated, Fit and Alternative lines. Code chips use JetBrains Mono 12.5px,
  `ansi6` on `raised`, without mid-path wrapping. Long paths show the basename
  and line, with the full path in a tooltip. A 30px key hint bar sits on `chrome`. Keys go
  through its focus handle: j/k pick; c, r and o (or the buttons) run Code
  review (`review-pr open`), Re-review (`review-pr rereview`) and Shell
  (`review-pr checkout`, then `tab.new {name: "Shell #N", folder}`). It runs
  c and r detached, because a pass or tuicr's wait outlasts exec's 30 s:
  each in a hidden hc terminal (`hc run --bg --no-parent --no-notify
  --label bercail.role=review-job --label bercail.stack=<stack> -- <bercail>
  review-pr …`). While a job is pending a 1 s timer asks `hc get` whether it
  ended (a failed ask is asked again; only hc's not-found ends it), reads its
  exit code and the end of its output (`hc read --lines 40`), removes it
  (`hc rm`), and shows a failure (or a blocked pass) in the bar and a toast.
  On load it removes the review jobs, any stack's, that ended over a day ago. A reload that changes `current` moves the
  card to it. `lib/review-desk.sh` starts one read-only Pi session on
  this space's desk. Passes use that session serially. Once all cards are
  ready it synthesizes the stack summary, fingerprinted against the exact
  card inputs. Both the cards and summary are visible in that desk session.

## Watch out

- The desk, spaces and Shep mods start bercail with no shell, and always
  through the core (`hc exec`, `hc run`): Herdr's own `exec` here has the
  app's PATH, which may differ from the core's. (Review runs the bercail its
  tab was opened with.) herdr-core gives a program the login shell's
  PATH, which may lack `~/.local/bin` and mise's shims (bercail's PATH line
  is in `~/.bashrc` or `~/.zshrc`). So bercail is found once per machine:
  `bercail version`, and when hc can't start it, the same after
  `/usr/bin/env -S
  'PATH=${HOME}/.local/bin:${HOME}/.local/share/mise/shims:${PATH}'`, which
  env expands there. Every bercail call and `hc run` uses the argv that worked.
- `layout.set` writes the whole tree: a `layout.show`/`layout.hide` sent in the
  same moment is undone. The navigator writes a view it has just asked for
  into the tree it sets.
- At a mod's `init`, `layout()` is null and `terminals()` empty; right after,
  the layout arrives before the core's terminals. Starting Shep before
  `terminals()` lists anything would start a second one.
- `pane.focus {terminal}` on a terminal shown in a dialog focuses its model
  pane, switching spaces: never use it to put the keyboard in a dialog. The
  dialog takes the keyboard when it opens.
- A hidden column's panes get no keys, but the keyboard stays there: move it
  (to Home, into Shep, or back to the space) when the view changes.
- Hidden mods don't render, and `<mod>.<command>` reaches shown copies only:
  on Home and in Shep the `header` is hidden, so a `keys` copy takes the
  `bercail-desk` keys there. Exactly one reader shows in each view.

- An agent block can't take the keyboard from a command, and `agent.focus`
  moves focus to the parent pane. The desk is a **terminal** block, not
  `{agent: "focused"}`: one per desk, never repointed. A single block
  repointed per space could show a desk blank (cursor top-left) until its
  agent redrew.
- The desk is a layout block, not a pane of the tab: `pane.go` never reaches
  or leaves it. That is why the arrow keys are the mod's commands.
- Herdr rewrites `layouts/bercail.json` as it is used (each `desk-<address>`
  block's terminal, the stack's active child, sizes). Don't treat those fields as
  part of the design.
- Keys live in `keys.json` under `layout:bercail`; adding the layout folder
  alone doesn't bind them. Merge that section without touching the others.
  `ctrl-alt-arrows` and `alt-up/down` there override `global`'s `pane.go`
  and `space.prev/next` while this layout shows; a `terminal` key wins over
  both.
- Herdr's `agent.next/prev` don't reach desks the way the desk wants (a desk
  is a sub-agent, and `agent.focus` lands on its parent pane): the agent keys
  are the mod's.
- A desk started from a script (bercail's shell helpers, a handoff) needs
  `TERM=xterm-256color`: `hc run` passes on the caller's environment, and a
  headless caller's `TERM=dumb` leaves the agent without colors or key
  handling. The mod's own start runs inside the app and doesn't set it.
- Review assumes [tuicr](https://github.com/agavra/tuicr) (≥ 0.29); set
  `[layout] review` in `~/.config/bercail/config.toml` to use another tool,
  or `auto_review = false` to open Review only by key.
- Without a Shell terminal in the space's first tab, no desk can start (the
  desk is its sub-agent); the mod says so.
- The desk follower is only started when `bercail` is on PATH.
- Focus follows the mouse (`[layout] focus_follows_mouse = true`) into the
  desk and Shep blocks too: a terminal block has no pointer hook, so the
  `bercail-desk` header and the `bercail-shep` header take
  `on_window_mouse_move` and run `pane.focus {terminal}` when the pointer
  moves into the column below them (Shep's starts right of a shown Decisions
  or Routines panel, where those panels report they end from their own moves).
  A dialog keeps the keyboard while it is open.

## Done when

- `herdr-app check` passes on `mods/bercail-desk`, `mods/bercail-shep`,
  `mods/bercail-spaces`, `mods/bercail-agents` and `mods/bercail-pane`, and `layout.switch
  {"name":"bercail"}` shows Home without the sidebar.
- Restarting the app from a space opens Home again. `hc ls` shows the same
  single `bercail-shep` terminal.
- Switching views keeps Shep's session and restores keyboard focus in the space.
- Clicking an agent in the agents list, from either view, opens its terminal
  in a dialog; typing reaches that agent; ✕ closes it with the keyboard back
  where it was.
- With no `bercail` on herdr-core's PATH, the Shep view says "bercail is
  not installed" and the spaces work.
- In the space view, in a space with no desk agent, clicking "Start the agent" starts
  `bercail-desk-agent` as an hc sub-agent of the space's Shell, labelled
  `bercail.role=agent` and `bercail.space=<id>`; the desk shows it with its
  status, the agents list has a row for it, and the space gets no tab for it.
- Switching to another space shows that space's desk (or the empty desk);
  switching back shows the first agent, still running.
- `ctrl-shift-a` from a pane puts the keyboard in the desk;
  `ctrl-alt-right` returns it to that pane.
- With uncommitted changes in the checkout, the agent finishing a turn opens
  a Review tab running `tuicr -w`; a second finish selects it again instead
  of opening another.
- `ctrl-shift-g` shows Changes, pressing it again hides the panel.
- With a repo space and two of its worktree spaces, `alt-down` skips the
  worktrees, `ctrl-alt-down` cycles the three, and `alt-shift-down` from a
  pane reaches the next desk with the keyboard in it.
- In the Shep view, `alt-down`, `ctrl-alt-down` and `alt-shift-down` show the
  space view and act there, and `ctrl-space` opens Go to… over the space view;
  none of them reaches Shep's terminal. `ctrl-shift-up` still does.

## After the install

Tell the person, briefly:

- **Let Shep run it.** Shep is the orchestrator bercail is built for. It
  writes each job as a beads issue, hands it to a desk, and reports when the
  desk finishes or blocks.
- **Connect a plan.** Open a new terminal so the shell helpers load, then run
  `bercail bstack setup`, which asks before each sign-in. `bercail bstack
  status` shows what is connected and the login command for each plan that
  isn't. `bercail doctor` checks everything else.
- **Home.** Open Shep or press `/` to find a desk, job or other space.
  Esc closes search. Click Home to return from a space.
- **Keys** in the bercail layout:
  - `Ctrl+Shift+H`: go Home or, from Home, open Shep. `Ctrl+Space`: go to a space.
  - `Ctrl+Shift+A`: the desk agent (starts it if there is none);
    `Ctrl+Alt+Right` goes back to the pane.
  - `Ctrl+Shift+R`: Review. `Ctrl+Shift+G`: show or hide Changes.
  - `Alt+Shift+Down`: the next agent, desks included.
  - `Alt+Down`: the next space; `Ctrl+Alt+Down`: this repo's next worktree.
  - `Ctrl+Shift+L`: switch layouts (back to their old one, or here again).
- **Commands:**
  - `dev`: this folder's space, with its desk (a main checkout's is a plain shell).
  - `wtc <branch>`: a new worktree with its own space and desk;
    `wtd <branch>` removes it.
  - `/handoff <the job>` in the desk: the job becomes a beads issue and runs in
    its own desk or headless.
- **More:** [the bercail docs](https://github.com/simoncrypta/bercail/blob/master/docs/README.md).
