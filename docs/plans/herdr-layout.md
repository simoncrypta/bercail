# Running work from Shep’s space

Launch on Home. Answer a decision right on its card, or open it beside the
work. Click Home or press Ctrl+Shift+H to leave the desk running.

Simon’s [decisions](herdr-layout-decisions.md) include his 22 December review
and his answers through 30 December. Build alongside the installer migration (Q2526).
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
`n`, ↓ and `j` follow the displayed order, even after a change of sort.
↑ and `k` go back. Wrap at either end (Q2309, Q2313, Q2329, Q2363).
Highlight a card to read its effects, warnings and keys. `d` opens Discuss.

**Answer on Home** (B7 parts 3–4, Q2685, Q2686). Accept answers on plan cards
and on write cards with a known action. Review (including LGTM commits),
land and merge cards say **Answer in Decisions**. On a fresh
**Shep picked** plan or plain commit, `o` adopts the pick. `r` requests
Undo without another choice, only on the current card for that topic.
**Undoing** stays visible but no longer counts as waiting on Simon.
`n` skips it. Arrows and `j` or `k` still reach it for Discuss.

On Home, Enter opens the card until Simon picks with `1`–`9`,
← → or a click. Then Enter answers and Esc clears the pick. Only the
**Answer** button can take the ★ without a pick, and only when it names
the choice on a card with a deadline. After an answer, clear the highlight
and let `n` continue from that card.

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

Click the card body, Open, Expand or press Enter with no choice selected.
With a desk, go to its regular Herdr space: Pi and a shell, with the review
overview when the work is ready. Press `r` to open tuicr (Q2779).
The card opens in a side panel with the brief,
choices, history, chat and **Ask the desk**. The terminal narrows to make
room. Hide the card to get the width back. There’s no intermediate page,
second live-desk button or separate terminal preview. Without a desk, the
card itself fills the page (D14).

B6 part 1 is read-only. Opening a card moves once. Before the move, missing desks and old layouts go to Decisions with a reason. After it, the space keeps its program and a failed check changes only the panel. **Answer in Decisions** opens that revision. Guard, review, merge and land cards keep opening in Decisions.

### Opening and answering from Home

Proposed, drawn by hand, not model-checked. Picking a choice is distinct
from opening the card. The chart ends at submission, before any worker acts.

```mermaid
stateDiagram-v2
    direction TB
    Home --> BesideDesk: Open with desk
    BesideDesk --> Desk: Hide card
    Desk --> BesideDesk: Show card
    BesideDesk --> Home: Home / Ctrl+Shift+H
    Desk --> Home: Home / Ctrl+Shift+H
    Home --> Page: Open without desk
    Page --> Home: Home
    Home --> Selected: Pick on card
    Selected --> Home: Esc
    Selected --> Submitted: Enter or Answer
    Home --> Submitted: Answer with ★
```

- Home → BesideDesk: open the space with the card visible.
- BesideDesk → Desk and Desk → BesideDesk: hide or show it in the same space.
- BesideDesk → Home and Desk → Home: click Home or press Ctrl+Shift+H.
- Home → Page and Page → Home: open a deskless card and click Home to return.
- Home → Selected: pick on the small card without opening it or answering.
- Selected → Home: Esc clears the pick without leaving the card.
- Selected → Submitted: Enter or Answer sends the pick for the revision Simon saw.
- Home → Submitted: Answer sends the ★ it names on a timed card.

Reject a superseded revision or changed approval target. Keep the reason
visible even if the card leaves.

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

`n` and `c` mean next and compose on Home or with card focus, not while
typing or operating a picker. Put a Home button in every desk.
Ctrl+Shift+H goes Home from a desk and opens Shep’s terminal from Home.
Ctrl+Space goes to a space. Leaving a card neither answers nor withdraws it.

Esc never changes screens (D1). It goes to the focused program: it interrupts
Pi’s current turn in a desk or in Shep and keeps its usual meaning in a shell,
editor or tuicr. Use Esc in bercail only to dismiss a small control, such as
search or a text field. Verify that Esc stops a running turn in place and that
both ways Home leave it running.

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

The goal: every [Decisions panel](../shep.md#the-decisions-panel) choice on
the small card, including Guard, push and land. Use the same trusted controls
on Home, in the side panel and on the deskless page. Pick, then **Answer**. No extra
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

**Guard** (`273:2565`, B10 parts 1–2, Q2763). Home shows the worker’s full
brief, both consequences and any **Shep suggests** line before highlight.
Nothing starts selected. Pick **Allow** or **Deny**, then submit the named
choice through the [same recorder and worker as Decisions](../shep.md#answering-on-home).
A pick doesn’t stop the clock. A qualifying local or private step counts
down to Allow after an hour (Q2317). Other new cards
wait for Simon without a deadline (Q2591). Older cards keep their original
expiry. A policy exemption that needs no card is not a pick.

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

**Settings** on Home opens bercail’s own window (Q2616@1). Show Herdr’s
unmodified `frame-settings` beside the bercail page. Keep a button to open
Herdr Settings separately for narrow windows or if an update breaks the
embedded page. Ctrl+, still opens Herdr Settings directly.

The bercail page shows configuration, routing and standing rules. Every
bercail edit goes through a guard card (Q2353@1). Until B17, show empty
sections and turn down edit requests without writing anything.

## Shep’s terminal and mark

**Shep** (`328:3619`, `328:3931`). From Home, Ctrl+Shift+H opens the terminal,
the debug view with events and tool calls (Q2344). A refusal Shep can retry
or reroute appears on the Home status line and clears on success. A refusal
needing Simon becomes a thread. Click the status to open its thread if it has
one, otherwise scroll the live session to that event (Q2345, Q2346).

The mark (`367:2952`) reflects only Shep’s recorded bercail state: idle,
dispatching, needs you or landed. Show a still frame offline or with motion
off (Q2352). D11 covers overlapping events.

## Delivery boundaries

**Build B2 and B4 in parallel. Build B19 after B4.** B2 changes the question
tool and ledger, not the mod that displays them. B4 establishes Home, focus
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
`shep/pi/`. H1 and the B slices belong to bercail. H2 paths are in `herdrdev/herdr-app`.
Decisions already made are listed as inputs, not outstanding work.

| Slice | Work | Main files | Waits for |
|---|---|---|---|
| B1 | Dropped: no desk progress | None | None |
| B2 | Durable threads, explanations and separate advice | `pi/question-commands.ts`, `pi/questions.ts`, `pi/question-cli.ts` | D6 |
| B4 | Home at launch, focus, theme, search window and desk key routing | Layout, keys, Shep, Desk, `tests/shep_mod.test.ts` | D1, D4, D5 |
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
| H1 | Open bercail’s Settings window from Home and deny edits | Shep, `tests/shep_mod.test.ts` | B4 |
| B17 | Populate configuration, routing and standing rules and send edits to Guard | Shep, `src/commands/config.ts`, `bstack/pi/extensions/guard.ts` | H1, B10 |
| H2 | Reveal a retained terminal event | `api/herdr.d.ts`, `crates/herdr-shell/src/action.rs`, `src/terminal.rs` | D11 |
| B18 | Shep status, mark and terminal destinations | Shep, `src/shep/status.ts`, `pi/inbox.ts` | B6, H2 |

Check existing Herdr UI support before changing H2. Prove the
right occurrence survives reflow and report pruned history as unavailable.
A saved row number won’t do (`herdr.d.ts:272–284`). Request a Herdr core
change only with a failing case. Before implementing a changed flow, confirm
it with Simon. Model-check and replay changes where event order could
duplicate work, reuse an approval or lose ownership.

## Open questions

Ask [D8–D13](herdr-layout-decisions.md#still-open) when their respective
slices start (Q2361). Keep what `bercail shep question` already does and
ask only where the layout changes it (Q2373).
