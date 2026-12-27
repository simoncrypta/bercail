# Running work from Shep’s space

Launch on Home. Answer a decision right on its card, or open it beside the
work. Esc comes straight back to Home without stopping the desk.

Simon’s [decisions](herdr-layout-decisions.md) include his 22 December review
and the 27 December answers. Build alongside the installer migration (Q2526).
Use only visible [Polish](https://www.figma.com/design/eoClTLVKALSAof3ozE4EVq?node-id=215-2565)
frames for appearance. Node IDs refer to snapshot `2435664224574053887`.
The decisions take precedence over example content, clicks and timers.

## Home

**Launch and navigation** (`232:3203`). Keep the existing Shep session
running behind the card grid. No sidebar, Spaces or Agents menus, review
meter or machine meter. Keep the bercail mark, Routines and Settings at the
top. The bottom line holds Shep’s status, the composer and key hints.
Desktop first: fold to one column in a narrow window. Drafts and what Simon
has seen stay local to each machine (D4, D5).

**Needs you** comes first. A decision card is a thread. If a job has an open
decision, show it here, not again below. For several decisions on one job,
show one card per decision tagged with the job (D3). Sort by soonest default,
then oldest first among those without a default. Show time left or Waiting.
`n` follows the displayed order, including a change of sort (Q2309, Q2313,
Q2329, Q2363).

**Work in progress** groups live desks’ job cards by project. Show a desk’s
other agents on its Home card too. No progress line or step count on cards
or in desk reports. Jobs without desks stay on `bercail shep board` for Shep
to propose or save follow-up plans. A top-bar count opens that board. Simon’s
todos stay in Fizzy. A decision can still reach Needs you without a desk
(Q2314, Q2315, Q2327, Q2534).

**Look and controls** (`295:2566`). Ship the dark theme with cyan accents and
amber warnings as bercail’s default. Follow Herdr’s colors, fonts and zoom.
Use the primary, secondary, quiet and warning button states, with a distinct
focus ring and gap. Mark focus, recommendation, urgency and destructive
actions by more than color (Q2351).

## Opening a card

Click the card body, Open, Expand or press Enter on the card. With a desk,
go straight to its regular Herdr space: Pi and a shell, with tuicr when the
work is ready for review. The card opens in a side panel with the brief,
choices, history, chat and **Ask the desk**. The terminal narrows to make
room. Hide the card to get the width back. There’s no intermediate page,
second live-desk button or separate terminal preview. Without a desk, the
card itself fills the page (D14).

### Opening and answering from Home

Proposed, drawn by hand, not model-checked. Picking a choice is distinct
from opening the card. The chart ends at submission, before any worker acts.

```mermaid
stateDiagram-v2
    direction TB
    Home --> BesideDesk: Open with desk
    BesideDesk --> Desk: Hide card
    Desk --> BesideDesk: Show card
    BesideDesk --> Home: Esc
    Desk --> Home: Esc
    Home --> Page: Open without desk
    Page --> Home: Esc
    Home --> Selected: Pick on card
    Selected --> Submitted: Answer
```

- Home → BesideDesk: open the space with the card visible.
- BesideDesk → Desk and Desk → BesideDesk: hide or show it in the same space.
- BesideDesk → Home and Desk → Home: Esc leaves even with terminal focus.
- Home → Page and Page → Home: open a deskless card and return with Esc.
- Home → Selected: pick on the small card without opening it or answering.
- Selected → Submitted: Answer sends the pick for the revision Simon saw.
  Reject a superseded revision or changed approval target and show why.

### Inside a desk

**Desks** replaces the separate Spaces and Agents lists beside the agent
and shell or review panes. Each desk gets one row combining job, space and
agents with one state. Group worktrees under their repo. Put main checkouts,
plain shells and other spaces without a job in **Other spaces** at the bottom.
`/` opens a search window by name for desks, jobs and these spaces from Home
or a focused sidebar. In a terminal `/` goes to the program (D4).

**Agent strip** (D16). One line above the terminal shows only this desk’s
agents, each with role and state: working, done or blocked. Hide the strip
when the desk is alone. Clicking an agent goes to its terminal in place,
not a pop-up. Keep the desk writable. Warn in one line that typing there
is outside Shep’s record and point to the thread and Ask the desk (Q2348).

**Desk layout** (`338:2566`, D17). Start from Herdr’s current `main`, not
[bercail’s 0.1.6 copy](../../bercail/layouts/bercail.json). Check `sheet-side`,
`sheet-tabs` and `sheet-pane` first (Herdr 0.1.21). Replace the two lists,
not the rest of the upstream UI. Carry over only missing behavior: a row for
every desk, repo grouping, bercail space names, optional focus follows mouse
and lighter Git checks. Drop the review marks and count. Home shows reviews.

### Keys and focus

`n`, Enter and `c` mean next, open and compose on Home or with card focus,
not while typing or operating a picker. Esc in a desk always returns to Home,
including from Pi, the shell or review. It neither answers nor withdraws a
question. Ctrl+Shift+H opens Shep’s terminal. **Shep keeps today’s keys**,
including Esc to interrupt Pi (D1).

**Proposed: F8 stops the current turn in the focused desk Pi.** Show
**Esc Home (keeps running) · F8 Stop Pi** at the top of the focused Pi pane,
even when the card and agent strip are hidden. Don’t advertise a stop key on
other panes.

Pi 1.11.0 binds `app.interrupt` to Escape and `app.clear` to Ctrl+C (clear,
then quit), not stop. The local `~/.pi/agent/keybindings.json` changes
neither. In Herdr 0.1.21, Alt+Esc closes a pane. Neither F8 nor F6 is bound
in `~/.config/herdr-app/keys.json` (global, terminal and `layout:bercail`)
or Pi’s defaults. Use `terminal.send_key` (`herdr.d.ts:80`) to send Escape
to the focused desk Pi on F8. Leave Pi’s global keymap alone. Check focus
and user overrides before routing. Pass ordinary keys through outside the
desk, especially Esc in Shep. Prove the shortcut interrupts a running turn
without quitting Pi or leaving the space. See the
[open key choice](#open-questions).

## One conversation, one decision

**Composer** (`313:2565` through `313:3891`). Starting a conversation starts a
thread. `@project` picks a repo and `#desk` ties it to a live desk. Both are
optional. Shep proposes missing targets in the choices. Sending the prompt
neither files work nor starts a desk (Q2337, Q2338).

**Thread** (`326:2565`). Shep writes the title, brief and two or three
propositions, recommends one and gives each a line saying what it does and
what it costs (Q2319, Q2329). Extend `shep_question` and the
[question ledger](../../shep/pi/questions.ts) so that the conversation
survives changes of revision and desk. A recommendation is not a pick.

Shep answers chat with the desk’s report and state in view. **Ask the desk**
opens the [read-only discussion](../../shep/pi/discuss.ts) for code questions.
In Ask the desk, even Discuss’s existing `/pick` must not act. Only Simon’s
resolving answer goes on to the desk (Q2330, Q2339). A Shep response opens
a thread only when Simon needs to answer. A report adds one line to its
thread (Q2328). If the premise changes, reopen the thread with a line saying
what changed. Keep the old answer but never reuse it (Q2332).

**Unassigned agent** (`334:2566`). Shep may read agent terminals in known
repos’ spaces to propose filing a job or adopting the work. The proposal is
a thread. Neither action happens before Simon’s answer (Q2349).

**History** (`340:2565`, `345:2635`). Expand once to see the normally hidden
events and thinking. Job history spans all its cards, desk reports, guard
and land events across desks and sessions. Show recorded events and label
scheduled ones, such as the default time, as scheduled (Q2323, Q2331, Q2335).
Read an old answer frozen at decision time. Compare with now only while both
versions exist. Undo belongs only to the current eligible answer (Q2336).

## What a pick can do

The small card takes every choice the [Decisions panel](../shep.md#the-decisions-panel)
takes, including Guard, push and land. Use the same trusted controls on Home,
in the side panel and on the deskless page. Pick, then **Answer**. No extra
confirmation. Show the full brief on every hard-to-undo card, even if that
makes it taller, and start with nothing selected. Keep the live checks on
the exact revision and target. Neither chat nor terminal input grants approval
(D15). On guard and land cards, **Shep suggests** is separate advice, never
a worker recommendation, selection or default (D6).

**Plan** (`271:2565`) puts the question, brief, choice explanations and reason
for the recommendation together. Show the default consequence and clock when
there is one (Q2313, Q2319). After a reversible default, show **Shep picked**.
OK adopts the pick. Undo requests Reverse. Keep the card until Shep undoes
only what it did, then ask again (Q2316).

**Guard** (`273:2565`) shows the operation, target and consequences. Give
Allow and Deny equal weight. Use the worker’s actual eligibility check: a
qualifying local or private step counts down to Allow after an hour. Otherwise
show that it waits for Simon and expires without Allow. A policy exemption
that needs no card is not a pick (Q2317).

A push beyond the desk’s job goes to a [desk-prompt guard](../shep.md#a-desks-guard-prompt).
This guard never defaults, even for a local or private target. Simon’s Allow
grants one push only, leaving the job unchanged (Q2321). Until B11 changes the
[Shipping instructions](../../shep/SHEP.md) and desk-prompt path, Shep still
answers No to an out-of-scope request.

**Review** (Polish Home `232:3203`, small card `232:3283`). The snapshot
shows the ship question, high-stakes warning, Open and Approve and ship.
No active expanded Review frame was available to check on Polish. Its
appearance is unverified. Proposed from the brief in Q2320: a diff excerpt
and totals, with test, `/validate` and judge evidence.

**Open full review** opens tuicr in the desk’s space and approves nothing
(Q2320). For a changed screen the desk can render, show the before and after
captured during verification. Store them in the private archive, never Git
(Q2354).

Before the pick show the exact tree, high-stakes paths, CI and policy the
[land card](../shep.md#one-land-card) pins. Keep **Not yet** beside
**Approve and ship**. Selecting Approve and ship and pressing Answer records
Simon’s LGTM and starts eligible landing in one pick, even on Home (Q2318,
Q2529).

**After the pick** (`336:2566`, `336:2884`, `336:3202`). Show shipping and
CI while landing runs. If it stops short, show why. A new decision returns
the job to Needs you. A delay alone doesn’t. Only a recorded `landed`
outcome counts, never a commit or green CI alone. Show **landed** and the
commit until Simon sees it on his next Home open or cleanup removes the
desk, whichever comes first. If cleanup wins, the night summary and job
history still show the landing. Animate removal and reflow. Never remove
on a timer. After an unexplained loss, keep **desk gone** until Shep
explains it, then move the job to Shep’s board (Q2326, Q2350, D2).

## Morning, Routines and Settings

**Morning count** (`328:3296`, `264:2565`). The first open after a night is
Home with a one-line summary. Dismiss it until the next night or open the
full count: Needs you, Shep picked, Landed and Still working. Keep it live
from the *previous* Home open, whatever the hour (Q2340, Q2341).

**Routines** (`278:2565`). The top-bar entry replaces the panel with a full
page. The dot means failed or paused. Show runs, health, schedule and Ask
Shep, including the request and receipt (`288:2565`, `288:2771`). Night,
cleanup, deps, issues, rules, mistakes and entire-dispatch have their own
details. Findings stay here unless Simon needs to answer, in which case
Shep opens a thread (Q2342, Q2343).

**Settings** opens Herdr’s settings. Its bercail section shows configuration,
routing and standing rules. Every edit goes through a guard card (Q2353).

## Shep’s terminal and mark

**Shep** (`328:3619`, `328:3931`). Ctrl+Shift+H opens the existing terminal,
the debug view with events and tool calls (Q2344). A refusal Shep can retry
or reroute appears on the Home status line and clears on success. A refusal
needing Simon becomes a thread. Click the status to open its thread if it has
one, otherwise scroll the live session to that event (Q2345, Q2346).

The mark (`367:2952`) reflects only Shep’s recorded bercail state: idle,
dispatching, needs you or landed. Show a still frame offline or with motion
off (Q2352). D11 covers overlapping events.

## Delivery boundaries

**Start B2 now and B4 alongside it once Simon picks the stop key. Build
B19 after B4.** B2 changes the question tool and ledger, not the mod that
displays them. It can overlap either UI slice. B4 establishes Home, focus
and search before B19 replaces the desk sidebar. Don’t run those two in
parallel: they edit the same layout, keys, Shep navigation, desk key relay
and `tests/shep_mod.test.ts`. Today the
always-visible `nav` runs launch and focus, and the desk’s `keys` copy relays
commands from Shep. Keep that logic reachable when Home has no sidebar.
Coordinate B19’s mod file list with the installer migration in `lib/config.sh`.
B5 uses B19’s desk and sibling grouping rather than inventing its own.

B7 puts the shared picker on Home as soon as B5 has cards. B10 uses it for
Guard without waiting for B6’s chat. B6 reuses it in the panel and page.
Keep the existing Decisions panel available until the new controls cover it.

Proposed file boundaries: **Layout** = `bercail/layouts/bercail.json`,
**keys** = `bercail/keys.json`.
**Shep**, **Desk**, **Spaces**, **Agents** and **Pane** in the files column
mean `bercail/mods/bercail-<name>/main.js` (lowercase). `pi/` below means
`shep/pi/`. B slices belong to bercail. H paths are in `herdrdev/herdr-app`.
Decisions already made are listed as inputs, not outstanding work.

| Slice | Work | Main files | Waits for |
|---|---|---|---|
| B1 | Dropped: no desk progress | None | None |
| B2 | Durable threads, explanations and separate advice | `pi/question-commands.ts`, `pi/questions.ts`, `pi/question-cli.ts` | D6 |
| B4 | Home at launch, focus, theme, search window and desk key routing | Layout, keys, Shep, Desk, `tests/shep_mod.test.ts` | D1, D4, D5, stop key choice |
| B19 | Current upstream desk, Desks sidebar, sidebar search and agent strip | Layout, keys, Shep, Desk, Spaces, Agents, Pane, `bercail/mods/bercail-pane/follow.js`, `lib/config.sh`, `tests/shep_mod.test.ts` | B4, D16, D17 |
| B3 | Job history and frozen answers | `pi/questions.ts`, `pi/inbox.ts`, `src/shep/brief.ts` | B2, D7 |
| B5 | Needs you, live job groups and sibling agents on cards | Shep, `src/shep/views.ts`, `src/shep/sources.ts` | B2, B4, B19, D3 |
| B7 | Small-card picker, Plan answers, OK and Undo | Shep, `pi/question-cli.ts` | B5, D15 |
| B10 | Guard answers on cards and worker clocks | Shep, `pi/question-cli.ts`, `bstack/pi/guard-ask.ts` | B7, D6, D15 |
| B6 | Card panel or page, chat, history and desk navigation | Layout, Shep, Desk, `pi/discuss.ts`, `src/shep/discuss.ts` | B3, B7, D1, D14 |
| B8 | Composer and proposals | Shep, `pi/question-commands.ts`, `pi/inbox.ts` | B6, D13 |
| B9 | Unassigned agent proposals | `src/shep/sources.ts`, `pi/inbox.ts`, `shep/SHEP.md` | B6, D10 |
| B11 | One out-of-scope push | `shep/SHEP.md`, `src/commands/desk.ts`, `bstack/pi/extensions/guard.ts`, `bstack/pi/guard-ask.ts` | B10 |
| B12 | Private screen pairs at verification | `bstack/pi/prompts/validate.md`, `skills/describe/SKILL.md`, `src/describe.ts` | D12 |
| B13 | Review on cards, tuicr and one land pick | Shep, Desk, `pi/question-cli.ts`, `src/landCard.ts` | B6, B12, D15 |
| B14 | Landing visibility and desk loss | Shep, `pi/inbox.ts`, `src/shep/views.ts` | B13, D2 |
| B15 | Live Morning count | Shep, `src/routineNight.ts`, `src/shep/store.ts` | B14, B7, D8 |
| B16 | Routines page and decision routing | Shep, `src/routineList.ts`, `src/routineShow.ts`, `pi/inbox.ts` | B6, D9 |
| H1 | Host a bercail section in Settings | `defaults/frame/settings/main.js`, `api/herdr.d.ts` | No slice |
| B17 | Settings data and guarded edits | Shep, `src/commands/config.ts`, `bstack/pi/extensions/guard.ts` | H1, B10 |
| H2 | Reveal a retained terminal event | `api/herdr.d.ts`, `crates/herdr-shell/src/action.rs`, `src/terminal.rs` | D11 |
| B18 | Shep status, mark and terminal destinations | Shep, `src/shep/status.ts`, `pi/inbox.ts` | B6, H2 |

Check existing Herdr UI support before changing H1 or H2. For H2, prove the
right occurrence survives reflow and report pruned history as unavailable.
A saved row number won’t do (`herdr.d.ts:272–284`). Request a Herdr core
change only with a failing case. Before implementing a changed flow, confirm
it with Simon. Model-check and replay changes where event order could
duplicate work, reuse an approval or lose ownership.

## Open questions

**Stop key (B4).** Use the proposed F8 or another free key such as F6?
Simon decided where Esc goes, not the replacement shortcut.

Ask [D7–D13](herdr-layout-decisions.md#still-open) when their respective
slices start (Q2361). Keep what `bercail shep question` already does and
ask only where the layout changes it (Q2373).
