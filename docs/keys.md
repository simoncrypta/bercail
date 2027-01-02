# keys

Keyboard and mouse both work: `Ctrl+Shift` keys like the rest of the Herdr app, a file tree you can click, and `j`/`k` in tuicr.

The window opens on **Home**. Press `/` to find a desk by name, job ID or title, or to find another space by name. Use `Up` and `Down` to choose a result, then `Enter` to open it. `Esc` closes search and leaves you on Home.

**Needs you** shows one card per decision, soonest default first, then the oldest waits. Press `n`, `↓` or `j` to highlight the next card, `↑` or `k` for the previous one. The list wraps at both ends. Press `d` or click **Discuss** to talk it over. If Home says decisions are unavailable, it keeps the last list until the next successful read.

[Answer on Home](shep.md#answering-on-home): pick with `1`–`9` or `←` `→`, then tap `Enter` to answer or `Esc` to clear the pick. With no pick, `Enter` opens the card, even when Shep recommends a choice. After answering, press `n` for the next card.

By mouse, click a choice, then **Answer**. On a timed card, **Answer** can take the ★ it names without a pick. Click the card body to open it.

A plan or write opens in its desk’s space without switching programs. If a sibling is showing, click **lead** to return to Pi. **Hide card** gives the space back. **Files** and **Changes** replace the card. **Show card** checks the desk again. Click the card to use `n` for the next decision or `c` for Shep. Typing in Pi stays outside Shep’s record. **Answer in Decisions** opens [that revision](shep.md#answering) without picking.

On a **Guard** card, `1` picks **Allow** and `2` picks **Deny**. Nothing starts selected. Losing focus clears your pick. If **Answer Allow** or **Answer Deny** is out of view, the first `Enter` scrolls to it without answering. Picking doesn’t stop the clock.

On a fresh **Shep picked** plan or plain commit, tap `o` (**OK**) to adopt the pick or, when offered, `r` (**Undo**) to ask Shep to undo its work. `n` skips **Undoing** cards. Use an arrow to highlight one for Discuss. To name a different choice, open Decisions and use **Reverse**.

Use Decisions for review, land and merge cards and writes Home can’t identify. In both views a plan or action with no deadline starts with nothing selected.

**Work in progress** groups the other live desks by project. Click a desk to visit its lead.

Click **Settings** for the named machine’s saved layout, model order and standing rules. **Ask Shep** sends a request about one row, not approval. Changes need your pick on a card. If Shep is offline, start it before sending. Herdr’s settings appear beside it when there’s room. Click **Open Herdr Settings** or press `Ctrl+,` to open Herdr’s settings separately.

Click **Without a desk** in the top bar to open Shep’s board filtered to those jobs. **Back to Home** returns to the cards. Home checks the board every 30 seconds while it shows. This view never types in Shep’s terminal.

If a live desk’s folder was deleted, the desk still counts for the job Shep can match it to. Run `bercail shep board` on Shep’s machine to see the orphaned session and its missing folder. If the count says **unknown**, run `bercail shep board --json` to check for a failed read. If that succeeds, Home may still be waiting for a desk’s project or machine.

Click **Routines** to open the panel beside Shep. The bottom line shows whether Shep is running. Press `c` or click the compose line to type in Shep’s terminal. Opening it sends nothing.

Home’s card, search and compose shortcuts pause while search, Settings, Herdr’s command palette or any other Herdr dialog or window is open. In a terminal those keys go to the program.

Press `Ctrl+Shift+H` on Home to open the **Shep view**: Shep's terminal (Pi) on the left and the navigator on the right.

```
┌──────────────────────────────────────────┬─────────────┐
│ Shep: bercail shep run (Pi)              │ Home        │
│                                          │ / Search    │
└──────────────────────────────────────────┴─────────────┘
```

If the installer kept a pre-Home `bercail.json`, `Ctrl+Shift+H` still switches between the space and Shep, where you can open Decisions. To get Home, back up your customizations before replacing the old layout with `bercail update --force`.

Choose a space in **/ Search** to open the **space view**: the navigator moves to the left, beside that space's desk, tabs and panels. Click **Home** to return without interrupting the desk.

```
┌─────────────┬─────────────────────────────────────────────────────┐
│ Home        │ tabs: Shell | Review* | …     Ctrl+Shift+S / R      │
│             ├──────────────┬────────────────────────┬─────────────┤
│ Desks       │ desk agent   │ the tab's panes        │ changes     │
│ Other spaces│ Ctrl+Shift+A │ (overview; r=tuicr)    │ or files    │
│             │              │                        │ +G / +F     │
└─────────────┴──────────────┴────────────────────────┴─────────────┘
```

Switching views starts and stops nothing. Shep, the desks and every shell keep running while hidden, and each view comes back as you left it, the keyboard included. Shep is one terminal for every desk, not part of any space; it is found again after a restart, so no second one starts. It starts on its own once per app session; quit it and it stays quit until **Start Shep**. See [Shep](shep.md#the-shep-view).

The desk (bstack's Pi lead) sits under the tab bar, beside the current tab's panes. It is an hc terminal, so it keeps running when the window closes or the Shell's program ends. Supported sessions [come back after a reboot](config.md#desks-after-a-reboot). Click a role above the terminal to type in that agent’s terminal.

Only a desk shows **Desks**. Click a row to visit its lead. Under each repo, the row shows the job, space and team. If any agent is blocked, the row says blocked. Otherwise it shows working, done or idle, in that order, or nothing until a state arrives. **Other spaces** includes main checkouts, plain shells and agents without a job. Click **/ Search** or press `/` with the sidebar focused to search as on Home.

**On a repo's main checkout** a space opens on a plain shell, with no agent, for as long as you leave it so. `Ctrl+Shift+A` there starts an *explore session*: the same Pi lead, to look around the trunk. It has no job and is not a desk. Shep's board and `bercail doctor` name it apart; the stale-code list, the desk count, the routines and Shep's notices leave it out. It ends when you quit it, and comes back after a reboot only if it holds a conversation. Work you find there becomes a job through Shep, in its own worktree.

In the bercail layout (`~/.config/herdr-app/keys.json`, section `layout:bercail`):

| Key | Action |
|-----|--------|
| `Ctrl+Shift+H` | Go Home from a space or Shep. From Home, open Shep's terminal |
| `Ctrl+Space` | Go to…: Herdr's search for a space, tab or agent |
| `Ctrl+Shift+A` | Focus the space's agent, or start it: a desk, or on a main checkout an explore session |
| `Ctrl+Shift+R` | Review |
| `Ctrl+Shift+S` | Shell tab |
| `Ctrl+Shift+I` | Bring the job view back on the Shell tab |
| `Ctrl+Shift+F` / `G` | Show or hide files / changes |
| `Ctrl+Alt+Left` / `Right` | Move between panes; left from the leftmost pane reaches the desk |
| `Alt+Up` / `Down` | Previous/next space: repos and other spaces, skipping worktree spaces nested under their repo's main checkout |
| `Ctrl+Alt+Up` / `Down` | Previous/next space of this repo: its main checkout and worktrees |
| `Alt+Shift+Up` / `Down` | Previous/next agent, desks included, in space order |
| `Ctrl+Shift+J` | Next space whose work waits on your review, in the review queue's order ([Review in the Herdr app](shep.md#review-in-the-herdr-app)) |
| `Ctrl+Shift+Q` | Close this space |

When you visit a desk with a job, its Shell tab shows a read-only summary. A split Shell or one running a command stays as it is. Click the summary or move right from Pi. Press `d` for details (request, report and proof), `u` to refresh, and `r` for Review in any state, including loading, error or details; use the wheel or `PgUp`/`PgDn` to scroll. Check **Decisions** for approvals.

The [review overview](review.md) leaves out the chart if it can't match the report to the staged change. The request and report draw fenced Mermaid charts. Press `d` to see a chart that wouldn’t fit in the summary. If labels overlap, read the transitions below the chart. If the chart is too wide, you’ll see its source instead. Widen the pane to try the drawing again.

Press `q` in the summary or `Ctrl+Shift+S` to use the same shell. The summary stays closed for that job until you press `Ctrl+Shift+I` on Shell or restart Herdr. One exception: a new staged version can bring the overview back once when you revisit with Pi focused. It won’t cover a Shell prompt in use or a running command.

From Home or Shep, `Ctrl+Space` and the desk shortcuts open the space view first. For example, `Alt+Down` opens the space after the last one you were in. In a terminal, `Esc` and `/` go to the program. `Esc` interrupts Pi's turn without leaving the desk or Shep.

The shortcuts in the table go to the layout, never to the program in Shep or the desk. If your input method switches on `Ctrl+Space` (fcitx5's default, macOS's input sources), rebind it in that section. `Ctrl+Up`/`Down` and `Ctrl+Shift+Up`/`Down` are not bercail's: they reach Shep or the desk, and Pi jumps between prompts with them.

`Alt+Up`/`Down` belong to the layout, so Pi never sees them. Pi uses them for two things, which bercail moves: restoring queued messages to the editor (`Alt+Up`) becomes `Alt+Q`, Pi's own on Windows, and reordering models in `/scoped-models` (`Alt+Up`/`Down`) becomes `Shift+Up`/`Down`. `bercail update` sets `app.message.dequeue`, `app.models.reorderUp` and `app.models.reorderDown` in `~/.pi/agent/keybindings.json` and keeps the rest of that file. A value you set there yourself stays, and the update says so; `bercail uninstall` takes back only the keys bercail added. `bercail doctor` lists each Pi `app.*` key the layout still takes, as `shadowed`, with the file where you can bind it elsewhere.

`bercail update` keeps the keys you changed or removed in that section and warns about each one, and about any `terminal` key that takes one of bercail's. `bercail doctor` lists them too.

The rest are the Herdr app's: `Ctrl+Shift+T`/`W` new/close tab, `Ctrl+Shift+O`/`E` split, `Ctrl+Shift+X` close pane, `Ctrl+Shift+Z` zoom, `Alt+1`…`9` spaces, `Ctrl+1`…`9` tabs, `Alt+H`/`J`/`K`/`L` panes, `Ctrl+Shift+B` sidebar, `Ctrl+Shift+L` layout, `Ctrl+Shift+?` all keys.

## Herdr's default keys

Herdr reads `keys.json` as the whole keymap. It writes its defaults there when the file is missing, and refreshes a file it wrote when it updates, but it adds nothing to a file that was edited or that something else wrote. So `bercail update` keeps Herdr's defaults in that file itself, from a copy of them in bercail (`bercail/herdr-keys/`, `keys.macos.json` on macOS), with `Ctrl+Shift+C`/`V` copy and paste in the `terminal` section on every OS. It treats them like the `layout:bercail` keys: a value you set stays, a key or section you removed after bercail shipped it stays removed (a removed `layout:bercail` comes back whole), and a default added since bercail last ran is added unless you bind that key already, in any spelling Herdr reads as the same (`shift-ctrl-t`, `ctrl-T`), or bind a key sequence that starts with it. A new release of Herdr's defaults reaches you with the bercail release that copies them. The first time it runs on a file bercail never shipped Herdr's keys to, it cannot tell a default you removed from one Herdr never wrote there, so it adds it.

It adds no `terminal` key that another section binds, since the `terminal` section would win over it. That leaves out Herdr's `Ctrl+Shift+F` terminal search, which would take the bercail layout's `Ctrl+Shift+F` files; if Herdr wrote it before bercail ran, it stays, and the update warns about it. `bercail uninstall` leaves Herdr's keys.

## Copy

Shep and the desks run Pi fullscreen, which holds the mouse: a plain drag selects in Pi, and Pi copies it on release (its `fullscreenCopyOnSelect`, on by default). bercail starts them with `PI_CLIPBOARD_OSC52=1`, so Pi sends that copy, and `Ctrl+X`'s, as OSC 52 as well as to its own machine's clipboard. The Herdr window showing it writes OSC 52 to its computer's clipboard while the app's `clipboard_write` is on (the default), so a window on a laptop, with bercail on [another machine](config.md#bercail-on-another-machine), gets it there. Pi skips OSC 52 for a copy over 75,000 bytes.

Hold `Shift` while you drag to select with the Herdr app instead. It copies on release while `copy_on_select` is on (the default), and `Ctrl+Shift+C` copies the selection either way; `Ctrl+Shift+V` pastes. `Ctrl+C` is not a copy key here: it goes to Pi, where a second quick press quits it. This copy is the Herdr window's, to its own computer's clipboard, apart from Pi's OSC 52 above.

bercail keeps `Ctrl+Shift+C` and `Ctrl+Shift+V` in `keys.json` with [Herdr's default keys](#herdrs-default-keys).

On Omarchy, `Super+C` and `Super+V` send `Ctrl+Shift+C` and `Ctrl+Shift+V` only to a window tagged as a terminal; any other window gets `Ctrl+C` and `Ctrl+V`, and `Ctrl+C` goes to Pi. The Herdr app is not tagged by default, and bercail does not add the tag, so add this line to `~/.config/hypr/hyprland.lua` yourself:

```lua
o.window("herdr-app", { tag = "+terminal" })
```

Then, in Pi in a Herdr window, `Shift`+drag to select and press `Super+C` to copy to that computer's clipboard, a laptop with bercail on another machine included. A plain drag is Pi's own select and copy (above).
