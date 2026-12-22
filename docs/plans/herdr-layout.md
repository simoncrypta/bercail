# Running work from Shep’s space

Open Home, see what needs an answer, and open a card to talk it through.
Only a decision needs a thread. A desk can report progress, pass CI and land
without asking Simon to acknowledge three messages.

This is a plan for review. The decisions are Simon’s answers on
`herdr-layout-design` (22 December 2026). Read one with
`bercail shep question get Q2308@1`. They take precedence over prototype
clicks, example numbers and timers. For the remaining visuals use
[Polish](https://www.figma.com/design/eoClTLVKALSAof3ozE4EVq/bercail-redesign-%E2%80%94-wireframes?node-id=215-2565)
first, Wireframes only to fill gaps (Q2355). The green marks keep Plan and
Guard. Use the unmarked Review, `7:389` (Q2356, Q2357). Node numbers below
refer to the inventory snapshot, Figma version `2435664224574053887`.

## Home

**Launch and navigation** (`232:3203`). Today the [layout](../../bercail/layouts/bercail.json)
opens on a live terminal with panels beside it. Launch on Home instead.
Keep that session running. Every screen has top-bar menus for Spaces and
Agents, plus Routines and Settings. No meters (D4). The bottom
line holds Shep’s status, the composer and key hints (Q2308, Q2312).

**Needs you** comes first. A decision card is a thread. If a job has an open
decision, show it here, not again below. For several decisions on one job,
show one card per decision tagged with the job (D3). Sort by soonest default,
then oldest first among those without a default. Show time left or Waiting.
`n` follows the displayed order, including a change of sort (Q2309, Q2313,
Q2329, Q2363).

**Work in progress** groups live desks’ job cards by project. In each report
the desk supplies a status line and step count. Show the latest with its age,
not a guess from the terminal (Q2315). Jobs without desks and Simon’s todos
live on `bercail shep board`. A small top-bar count for each opens that board
(Q2314, Q2327). A thread can exist without a desk. The job-card rule does
not require starting a desk to ask a question.

**Opening a card** by click, Open, Expand or Enter brings up its full view
with read-only discussion open. The live desk takes an explicit button
(Q2310). Only Home and card views have `n` next, Enter open and `c` compose.
`/` searches only on Home (D4). Esc backs out one level without answering or
withdrawing. A focused terminal owns every key except Ctrl+Shift+H (Q2322).
On the desk screen, Esc always returns to the card, even with focus (D1).

**Look and controls** (`295:2566`). Ship the dark theme with cyan accents and
amber warnings as bercail’s default. Follow Herdr’s colors, fonts and zoom.
Use the primary, secondary, quiet and warning button states, with a distinct
focus ring and gap. Mark focus, recommendation, urgency and destructive
actions by more than color (Q2351).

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
thread (Q2328).

**Unassigned agent** (`334:2566`). Shep may read agent terminals in known
repos’ spaces to propose filing a job or adopting the work. The proposal is
a thread. Neither action happens before Simon’s answer (Q2349).

**History** (`340:2565`, `345:2635`). Expand once to see the normally hidden
events and thinking. Job history spans all its cards, desk reports, guard
and land events across desks and sessions. Show recorded events and label
scheduled ones, such as the default time, as scheduled (Q2323, Q2331, Q2335).
Read an old answer frozen at decision time. Compare with now only while both
versions exist. Undo belongs only to the current eligible answer (Q2336).

### Thread lifecycle

Proposed, drawn by hand, not model-checked. This shows a conversation once
opened, including the reversible Plan case (Q2316, Q2328, Q2329, Q2332).

```mermaid
stateDiagram-v2
    direction TB
    Open --> Open: chat or report
    Open --> Resolved: answer
    Open --> Picked: plan default
    Picked --> Resolved: OK
    Picked --> Reversing: Undo
    Reversing --> Open: reversed
    Resolved --> Open: premise changed
```

- Open → Open: chat and informational reports don’t answer the question.
- Open → Resolved: Simon answers the current revision.
- Open → Picked: a reversible Plan reaches its default. Show **Shep picked**.
- Picked → Resolved: OK makes the default Simon’s own pick.
- Picked → Reversing: Undo requests Reverse. Keep the card visible.
- Reversing → Open: Shep undoes only what it did and asks again.
- Resolved → Open: a changed premise brings the same thread back with a line
  saying what changed. Keep the old answer, never reuse it for the new call.

## What a pick can do

Only a **Plan without a write** can take an inline answer, including OK or
Undo. For commits, merges, pushes, deletions and guard answers, the small
button opens the full view. Confirm there, against the current revision
(Q2311, Q2316). Only the trusted full-view panel controls can record Simon’s
push approval, guard answer or land pick. Neither chat nor a terminal picker
can supply that authority.

**Plan** (`271:2565`) puts the question, brief, choice explanations and reason
for the recommendation together. Show the default consequence and clock when
there is one (Q2313, Q2319).

**Guard** (`273:2565`) shows the operation, target and consequences. Use the
worker’s actual eligibility check: a qualifying local or private step shows
a countdown to Allow after an hour. Other guards wait for Simon, with no
automatic Allow (Q2317). A policy exemption that needs no card is not a pick.
On guard and land cards, “Shep suggests” is advice only. Preselect nothing
and give Allow and Deny equal weight (D6).

A push beyond the desk’s job goes to a full [desk-prompt guard](../shep.md#a-desks-guard-prompt).
This guard never defaults, even for a local or private target. Simon’s Allow
grants one push only, leaving the job unchanged (Q2321). Until B11 changes the
[Shipping instructions](../../shep/SHEP.md) and desk-prompt path, Shep still
answers No to an out-of-scope request.

**Review** (`7:389`). Show the diff excerpt and totals, test, `/validate` and
judge evidence. **Open full review** opens tuicr in the desk’s space and
approves nothing (Q2320). When a change touches a screen the desk can render,
its verify step captures before and after. Show the pair on Review, stored in
the private archive, never Git (`19:389`, `19:451`, Q2354).

Before the pick show the exact tree, high-stakes paths, CI and policy that the
[land card](../shep.md#one-land-card) pins. **Approve and ship** is one full-view
pick: Simon’s LGTM and the start of landing. **Not yet** stays beside it
(Q2318). Neither a click to open Review nor a green check means landed.

### Card lifecycle to landed

Proposed, drawn by hand, not model-checked. These are placements of one job,
not separate copies (`336:2566`, `336:2884`, `336:3202`, Q2309, Q2326, Q2350).

```mermaid
stateDiagram-v2
    direction TB
    Working --> NeedsYou: decision
    NeedsYou --> Working: work resumes
    NeedsYou --> Shipping: ship accepted
    Shipping --> NeedsYou: new call
    Shipping --> Landed: land recorded
    Landed --> History: seen or cleaned up
    Working --> DeskGone: desk lost
    DeskGone --> ShepBoard: explained
```

- Working → NeedsYou: a thread needs an answer. Remove the job row below.
- NeedsYou → Working: work resumes with a live desk and no open decision.
- NeedsYou → Shipping: the land pick takes effect. Show progress, including CI.
- Shipping → NeedsYou: a new decision needs Simon. A delay alone isn’t a call.
- Shipping → Landed: the land result supplies the commit. Show **landed** and
  that commit. A failed check or a missing result cannot make this transition.
- Landed → History: keep the commit until Simon sees it on his next Home open
  or cleanup removes the desk, whichever comes first. If cleanup wins, only
  the night summary and job history show the landing (D2). Animate the exit
  and reflow when the card leaves. The animation never sets the removal time.
- Working → DeskGone: on unexplained loss, keep the card marked **desk gone**.
- DeskGone → ShepBoard: once Shep explains the loss, move it to Shep’s board.
  Normal cleanup after landing follows the landing path instead.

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

## Live sessions and the Shep mark

**Shep** (`328:3619`, `328:3931`). Ctrl+Shift+H opens the existing terminal,
the debug view with events and tool calls (Q2344). A refusal Shep can retry
or reroute appears on the Home status line and clears on success. A refusal
needing Simon becomes a thread. Click the status to open its thread if it has
one, otherwise scroll the live session to that event (Q2345, Q2346).

**Desk** (`338:2566`). Keep the writable terminal. Add a thin header with
branch, idle or working, staged lines and Open review. Warn in one line that
typing here is outside Shep’s record and point to the thread and Ask the desk.
Esc returns from the desk screen to the originating card (Q2347, Q2348, D1).

**Desk space on current Herdr.** bercail’s layout is a copy of Herdr’s
`main` at 0.1.6. Herdr’s `main` has since changed to a newer UI. Build the
desk space view on that upstream layout, sidebar included, not on the old
copy (Simon, 22 December, [the record](herdr-layout-decisions.md#shep-and-desk-screens)).

### Shep status mark

Proposed, drawn by hand, not model-checked. The mark reflects Shep’s recorded
status in bercail only (`367:2952`, Q2352). D11 covers overlapping events.

```mermaid
stateDiagram-v2
    direction TB
    Read --> Idle: idle
    Read --> Dispatching: dispatching
    Read --> NeedsYou: needs you
    Read --> Landed: landed
    Read --> Still: offline
    Read --> Still: motion off
```

- Read → Idle: Shep records idle.
- Read → Dispatching: Shep is dispatching work.
- Read → NeedsYou: Shep needs an answer.
- Read → Landed: Shep reports a landing.
- Read → Still: Shep is offline.
- Read → Still: motion is off, regardless of the recorded activity.

## Delivery boundaries

The codes below are the prefixes of the filed issues. Each slice waits for
its listed inputs and, through them, review of this plan. The issues carry
the acceptance criteria and proof. Get Simon’s agreement on the flows before
building. Model-check changes where event order could duplicate work, reuse
an approval or lose ownership, then replay them on the implementation.

Bercail owns the layout, mods and work records. Use the existing Herdr
terminal, machine and focus facilities. Two requests go to **Herdr UI**:
its Settings frame owns the sections, and the mod API’s terminal rows can
move on reflow or pruning (`herdr.d.ts` in Herdr app 0.1.21, lines 88 and
272–284). H2 must demonstrate reliable event navigation, not save a row
number. **Herdr core** already runs sessions and exposes terminal reads and
live events. No new core service is established as necessary. If H2 needs a
missing core guarantee, document the failing case before requesting one.

| Slice | Owner | Deliverable | Waits for |
|---|---|---|---|
| B1 | bercail | Desk progress in reports and briefs | Plan review |
| B2 | bercail | Durable thread revisions and choice explanations | D6 |
| B3 | bercail | Whole-job history and frozen answers | B2, D7 |
| B4 | bercail | Home shell, menus, focus and theme | D4, D5 |
| B5 | bercail | Needs you and live job groups | B1, B2, B4, D3 |
| B6 | bercail | Full cards, chat, history and desk navigation | B3, B5, D1 |
| B7 | bercail | Plan picks, OK and Undo | B6 |
| B8 | bercail | Composer and proposals | B6, D13 |
| B9 | bercail | Unassigned agent proposals | B6, D10 |
| B10 | bercail | Full Guard confirmation and clocks | B6 |
| B11 | bercail | One out-of-scope push | B10 |
| B12 | bercail | Private screen pairs at verification | D12 |
| B13 | bercail | Review, tuicr and one-pick landing | B6, B12 |
| B14 | bercail | Landed visibility and desk loss | B13, D2 |
| B15 | bercail | Live Morning count | B14, B7, D8 |
| B16 | bercail | Routines page and decision routing | B6, D9 |
| H1 | Herdr UI | Host a bercail section in Settings | Plan review |
| B17 | bercail | Settings data and guarded edits | H1, B10 |
| H2 | Herdr UI | Reveal a retained event in a live terminal | D11 |
| B18 | bercail | Shep status, mark and terminal destinations | B6, H2 |
| B19 | bercail | Desk space on Herdr’s current `main` layout | D16, D17 |

## Open questions

Simon [decided D1–D6](herdr-layout-decisions.md#decided-points). His review
of that record then reopened D1 and D4, added D14 to D17 and changed answers
this plan still describes: what a card opens, small-card choices, the desk
sidebar, todos, progress status and the Wireframes page. Read
[the record](herdr-layout-decisions.md) first where the two differ. Ask
D7–D13 when their slices start (Q2361).

- **D7**: Which chat controls, references and records survive? How are gaps,
  sensitive details and premise-changing reports identified?
- **D8**: What triggers the next night’s banner? How do overlapping outcomes,
  ongoing waits and Morning row actions work?
- **D9**: What does each routine detail retain, and where do run links,
  drafts, retries and receipts lead?
- **D10**: How does Shep establish that an agent is eligible before reading it
  and avoid competing claims on the same work?
- **D11**: Which simultaneous status wins, for how long, and what appears
  when the session or event is unavailable?
- **D12**: What makes evidence comparable and safe to display? What happens
  with stale proof, partial publication or an interrupted landing?
- **D13**: How does the composer handle ambiguous targets, interrupted drafts
  and missing receipts?
