# Herdr layout decisions, 22 December 2026

**Building is on hold.** Simon approved the [layout plan](herdr-layout.md),
which landed as `359b75b8`. His instruction for the [slices](#slices):
“only plan for now”. [D2, D3, D5 and D6 are decided](#decided-points).
[D1, D4 and D7–D17 are open](#still-open).

Simon then reviewed this record in tuicr the same day. An entry marked
**Review:** carries what he changed, quoted where his note leaves room for
doubt. Those notes have no token. An entry the review didn’t touch stands
only as far as D1, D4, D14 and D15 leave it, where it mentions the full
view, Esc on the desk screen, or the menus and search. The
[plan](herdr-layout.md) still says what it said before the review.

These are Simon’s answers, grouped by screen. Each stands unless the entry
names a later change. To read an original, run `bercail shep question get`
with the token beside the question. The topic is `herdr-layout-design`
except for Figma access (`herdr-layout-figma`). The meters answer came in chat.

## Foundations

**How should bercail read Figma?** `Q2304@1` Use a read-only Figma token
in the Agents vault. Ask Simon what each new or unclear detail means.

**What opens at launch?** `Q2308@1` Home, the card grid. Ctrl+Shift+H opens
Shep’s terminal.

**What does a card represent?** `Q2309@1` Decisions go in Needs you. Jobs go
on the board. A job awaiting a decision appears only in Needs you. Q2363
refines “once”: one card per decision, no second listing on the board.
A job doesn’t always have a desk or a Herdr space. It’s a beads issue or a
trail first and gets a desk when Shep dispatches it. Only a job with a live
desk has a card on the board (Q2314).

**What opens when I click a card?** `Q2310@1` **Review:** “actully I should
open the regular herdr view with pi of the desk and shell, tuicr when ready
for review”. The card opens the desk’s own Herdr space: its Pi and a shell,
with tuicr once the work is ready for review. This replaces the original
answer, a full view with read-only Discuss open and a separate button for
the live desk. [D14](#still-open) asks what is left of that full view.

**Which choices can I make on the small card?** `Q2311@1` **Review:** “not
sure about that, all choices that our currently in our decision pane should
be able to make it in the small card”. Today’s
[Decisions panel](../shep.md#the-decisions-panel) answers every kind of
card, guard and land included. The original answer allowed only Plan
choices that write nothing and sent the rest to the full view. Simon isn’t
sure yet, so this is [D15](#still-open).

## Home

**Where do the sidebar controls go?** `Q2312@1` Top-bar menus for Spaces
and Agents on Home, no sidebar there. Simon dropped the review and machine
meters in chat (`Q2364@1`). **Review:** the desk view keeps its sidebar.
It also needs “a better way to show sibilling agents of the current desk”
([D16](#still-open)).

**What comes first in Needs you?** `Q2313@1` First the cards with a
default, the one that defaults soonest on top. Then the cards without a
default, oldest first. `n` follows the displayed order, even after a change
of sort.

**Which jobs and todos appear?** `Q2314@1` The board on Home shows jobs
with live desks. Jobs without desks live on Shep’s board. Q2326 covers
sudden desk loss. **Review:** a job without a desk is there only so Shep
can propose or save a follow-up plan. Simon’s todos belong in Fizzy, not in
Herdr.

**Who supplies progress?** `Q2315@1` **Review:** “remove progress status”.
No status line and no step count, in desk reports or on cards. The original
answer asked for both.

**What do OK and Undo mean on “Shep picked”?** `Q2316@1` OK makes the
default Simon’s pick. Undo means Reverse: Shep undoes only what it did.
Keep the card until that finishes.

**What if the desk disappears?** `Q2326@1` After landing, animate the card
out on cleanup, even if unseen (Q2360). After a crash or unexplained loss,
keep it marked “desk gone” until Shep explains why, then move it to Shep’s board.

**How do I find the work off Home?** `Q2327@1` A small top-bar count for
jobs without a desk opens Shep’s board. The answer also had a count for
todos. Todos are out of Herdr since the review (Q2314).

## Plan, Guard and Review

**Can a guard default?** `Q2317@1` Keep the existing rule. An eligible
local or private step counts down to Allow after an hour. Other guards wait
for Simon. Q2366 adds advice without changing defaults.

**What does Approve and ship do?** `Q2318@1` One pick in full Review gives
Simon’s LGTM and starts landing. Show the exact tree, high-stakes paths, CI
and policy first. Keep Not yet alongside it.

**What explains the choices?** `Q2319@1` Shep writes a brief, recommends
one choice and gives each choice a line saying what it does and costs.
Q2366 separates that advice from authority on guard and land cards.

**Where does Open full review go?** `Q2320@1` To tuicr in the desk’s own
space. The card’s excerpt and badges give the quick look.

**Can a desk ask to push beyond its job?** `Q2321@1` Yes, through a full
Guard card. Allow covers just that push and leaves the job unchanged.
The [plan](herdr-layout.md#what-a-pick-can-do) rules out a default here.
Until B11, Shep still answers No.

**Where do shortcuts work?** `Q2322@1` Card keys (`n`, Enter, `/`, `c`)
belong on Home and card views. Q2368 narrows `/` search to Home. Esc backs
out one level without answering or withdrawing. A focused terminal keeps
every key but Ctrl+Shift+H, except that Q2359 reserves Esc on desk screens.

## Threads and history

Simon used “thread” in chat to mean a durable conversation, with or without
a desk. The agent writes its title and brief. Offer two or three choices,
recommend one and keep events and thinking out of the way. The later picks
narrowed “Each response is a thread” to responses that need an answer.

**What does the history rail cover?** `Q2323@1` The whole job: every card,
desk report, landing and guard event across desks and sessions. This answer
still describes history, not the scope of a conversation.

**Which Shep replies start threads?** `Q2328@1` Only those that need Simon’s
answer. A report such as “CI passed” adds one line to its thread.

**Is a decision card a thread?** `Q2329@1` Yes. Open a Needs you card for
the brief, two or three proposals and chat. Answer to resolve it.

**Who answers chat about a desk?** `Q2330@1` Shep, using the desk’s report
and state. Shep sends Simon’s resolving answer to the desk. Q2339 keeps a
separate way to ask the desk directly.

**Where are events and thinking?** `Q2331@1` Collapsed in their thread,
one click to expand. The debug view shows them all (Q2344).

**When does a resolved thread return?** `Q2332@1` When its premise changes,
for example after a new desk finding, a change to the work or a reversed
default. Say what changed in one line. Keep the old answer, never reuse it.

**Does history predict what comes next?** `Q2335@1` No. Show recorded events
and mark scheduled ones, such as a default time, as scheduled. This replaces
`Q2324@1`, withdrawn when Simon redefined “thread”.

**What can I do with an old answer?** `Q2336@1` Read it as it was decided.
Compare with now only if both versions exist. Undo applies only to the
current answer, never from history. This replaces the withdrawn `Q2325@1`.

**What does a new conversation start?** `Q2337@1` The `c` composer opens a
thread. Shep writes the title and brief and offers two or three proposals.
Nothing gets filed or started until Simon answers.

**Must I choose a target?** `Q2338@1` No. `@project` picks the repo and
`#desk` ties the thread to a live desk. Shep proposes any missing targets.

**Does desk-side Discuss stay?** `Q2339@1` Yes, as Ask the desk for code
questions in a desk thread. It stays read-only. Only Simon’s answer to the
thread acts.

## Morning, Routines and the Shep screen

**What opens after a night?** `Q2340@1` Home with a one-line summary at
the top. Open it for the full Morning count or dismiss it until next night.

**What does the summary count?** `Q2341@1` Everything since the previous
Home open, kept live, whatever the hour.

**Where do routines live?** `Q2342@1` A full page from the top bar replaces
the panel. Show runs, health, schedule and Ask Shep. The alert dot means a
routine failed or paused.

**Which findings reach me?** `Q2343@1` Only those that need an answer open
a thread. The rest stay on the Routines page.

**What is the Shep screen?** `Q2344@1` Ctrl+Shift+H opens Shep’s unchanged
live terminal. The full session, including events and tool calls, is the
debug view.

## Shep and desk screens

**What if dispatch fails?** `Q2345@1` If Shep can retry or reroute, show a
Home status line that clears on success. If Simon must decide, open a thread.

**Where does clicking Shep’s status go?** `Q2346@1` To the thread about it,
if there is one. Otherwise scroll Shep’s terminal to the event.

**What opens from the live desk button?** `Q2347@1` The existing terminal
with a thin header: branch, idle or working, staged lines and Open review.
Esc returns to the originating card, even with input focused (Q2359).
The review puts the button, the header and that Esc under [D14](#still-open).

**Which Herdr UI does the desk space use?** Simon, in the desk’s chat after
the review, no token: “for the desk space view use the updated herdr ui from
the upstream layout”. bercail’s [layout](../../bercail/layouts/bercail.json)
is a copy of Herdr’s `main` layout at 0.1.6, with copies of the `spaces`,
`agents` and `pane` mods from 0.1.18. Herdr 0.1.21’s `main` has since moved
to the `sheet-side`, `sheet-tabs` and `sheet-pane` mods. Rebuild the desk
space on that layout (B19). Which of bercail’s changes to the copies carry
over is [D17](#still-open).

**Can I type there?** `Q2348@1` Yes. Warn in one line that typing there is
outside Shep’s record. Point to the thread and Ask the desk.

**Can Shep take over an unassigned agent?** `Q2349@1` Shep may read agent
terminals in known repos’ spaces and propose filing a job or adopting the
work in a thread. Neither happens before Simon answers.

**When does a landed card leave Home?** `Q2350@1` Show “landed” and the
commit until Simon sees it on his next Home open. Keep it in thread history.
Q2360 limits “until seen” to desks that still exist: cleanup wins.

## Look and feel

**Whose theme applies?** `Q2351@1` Follow Herdr’s colors, fonts and zoom.
Ship the designer’s dark theme with cyan and amber as bercail’s default.

**What does the animated sheep mean?** `Q2352@1` Shep’s recorded state in
bercail only: idle, dispatching, needs you or landed. Show a still frame if
motion is off or Shep is offline.

**What opens from Settings?** `Q2353@1` Herdr’s settings with a bercail
section for configuration, routing and standing rules. Every edit goes
through a guard card.

**When does Review show screenshots?** `Q2354@1` When the change touches
a screen the desk can render. The desk captures before and after during
verification. Keep them in the private archive, not Git, and show them on
the card.

**Which Figma page wins?** `Q2355@1` Polish. **Review:** never use the
Wireframes page, not even where Polish draws nothing.

**What do the five circles mean?** `Q2356@1` **Review:** not relevant.
The circles sit on the Wireframes page. The plan’s Plan, Guard and Review
frames came from that reading and need Polish frames instead.

**Keep any hidden explorations or archived wireframes?** `Q2357@1` No.
Leave them out of the plan.

## Open points

**When should Shep ask?** `Q2361@1` Ask now about what blocks the first
slices. Ask the rest when their slice starts. **Review:** “mostly all what
already exist with bercail shep question”. Asked what he meant, Simon picked (`Q2373@1`): “The remaining open points
mostly keep what bercail shep question already does; ask only where the new
layout changes it”.

### Decided points

**D1. Who gets Esc with desk input focused?** `Q2359@1` The card wins.
Esc always returns to it. The desk terminal never gets Esc. This overrides
Q2322 for that key and leaves Pi’s stop action needing another route.
The review reopens it: a card now opens the regular Herdr view (Q2310),
where Esc belongs to Pi today. It’s part of [D14](#still-open).

**D2. What if cleanup comes before the next Home open?** `Q2360@1`
Remove the card even if unseen. The landing then appears only in the night
summary and job history. This settles Q2326 versus Q2350.

**D3. Several decisions on one job?** `Q2363@1` Give each its own Needs you
card tagged with the job. `n` visits them in displayed order. This refines
Q2309 without adding a job row below.

**D4. What do the menus and search do?** `Q2368@1` Spaces groups Herdr
spaces by repo and marks the current one. Click to switch. Agents lists live
desks and helpers with their job and state. Click to open the desk screen.
`/` searches card and job titles on Home only. Forget the search between opens.
**Review:** “not sure about this, may come back later”. D4 is open again.

**D5. What about other widths and devices?** `Q2365@1` Desktop first.
Home folds to one column in a narrow window. Each machine tracks drafts and
what Simon has seen separately. Push, guard and land answers still require
the panel. **Review:** “I don't even think that herdr mobile app can have custom
layout”. Today the phone app shows a plain terminal, not the
[Decisions panel](../shep.md#the-decisions-panel). The original answer kept
the terminal picker, `bercail shep pick`, “until the mobile roadmap item”.
Simon had it removed early, on 22 December, after trying it from his phone
(`Q2389@1`). [Phone work is paused](phone-decisions.md) until the new desktop
layout is done. Simon’s note is a doubt, not a new answer.

**D6. How do guard and land cards give advice?** `Q2366@1` Show “Shep
suggests”. Give Allow and Deny equal weight and preselect nothing. B2 must
carry advice separately because the worker records forbid a recommendation.
It changes neither the timer nor who can answer (Q2317, Q2319).

### Still open

D14 to D17 come from the review.

| Point | Ask when | What still needs Simon’s answer? |
|---|---|---|
| D4 | Simon comes back to it | What do the Spaces and Agents menus and `/` search do? |
| D7 | B3 | Which chat controls, references and records survive? How do we show gaps, redact details and tell when a report changes the premise? |
| D8 | B15 | When does the next night start? How do overlapping outcomes, ongoing waits and Morning row actions work? |
| D9 | B16 | Which routine details and receipts survive? Where do links, drafts and retries lead? |
| D10 | B9 | How does Shep identify agents it may read and avoid competing claims? |
| D11 | H2 | Which status wins, for how long, and what if the session or event is gone? |
| D12 | B12 | What makes screenshots comparable and safe? What if proof is stale or landing stops partway? |
| D13 | B8 | How does the composer handle ambiguous targets, interrupted drafts and missing receipts? |
| D14 | B6 | A card opens the desk’s Herdr space. What is left of the full view, the live desk button and thin header (Q2347), Esc back to the card (D1) and Ask the desk (Q2339)? What opens for a card with no desk? |
| D15 | B7 | Does the small card take every choice the Decisions panel takes today, guard and land included? What then needs a second confirmation? |
| D16 | B4 | How does the desk view show the current desk’s sibling agents? |
| D17 | B19 | Which of bercail’s changes to its copies of Herdr’s `spaces`, `agents` and `pane` mods carry over to the current upstream layout, and how? |

## Slices

**Land the plan on master?** `Q2358@1` “LGTM, ship it” applied to the plan
alone.

**Land the already built B1?** `Q2369@1` “Drop it.” It never landed.
Commit `ddd2e097` remains on `herdr-b1-desk-progress`. Don’t reuse it
without Simon’s say.

B1 is dropped. The other slices remain open. B denotes bercail, H denotes Herdr UI. See the
[delivery plan](herdr-layout.md#delivery-boundaries) for dependencies.

| Slice | Work | State on 22 December |
|---|---|---|
| B1 | Desk progress in reports | Dropped in review: no progress status |
| B2 | Durable decision threads and choice explanations | Stopped, no edits |
| B3 | Job history and frozen answers | On hold |
| B4 | Home shell, menus, focus and theme | Stopped, no edits |
| B5 | Needs you and the live desk board | On hold |
| B6 | Full cards, discussion and live desks | On hold |
| B7 | Plan picks, OK and Undo | On hold |
| B8 | Composer and new conversations | On hold |
| B9 | Proposals for unassigned agents | On hold |
| B10 | Full Guard confirmation and clocks | On hold |
| B11 | One push outside desk scope | On hold |
| B12 | Private before-and-after screenshots | On hold |
| B13 | Review, tuicr and one-pick landing | On hold |
| B14 | Landing visibility and desk loss | On hold |
| B15 | Live Morning count | On hold |
| B16 | Routines page and decision routing | On hold |
| H1 | Host a bercail section in Settings | On hold |
| B17 | Settings data and guarded edits | On hold |
| H2 | Reveal a recorded terminal event | On hold |
| B18 | Shep status, mark and terminal | On hold |
| B19 | Desk space on Herdr’s current `main` layout | New, on hold |
