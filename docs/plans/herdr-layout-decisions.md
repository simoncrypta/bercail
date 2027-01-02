# Herdr layout decisions, 22–30 December 2026

**Build alongside the installer migration** (`Q2526@1`). Simon’s 22 December
tuicr notes (**Review:**) amend the earlier answers. His 27 December picks
settle D1, D4 and D14–D17. See the [plan](herdr-layout.md) for the resulting
screens and [slice order](herdr-layout.md#delivery-boundaries).

[D1–D7 and D14–D17 are decided](#decided-points). [D8–D13](#still-open)
wait for their slices.
Read an original with `bercail shep question get` and its token. The review
notes and the meters decision in chat have no answer token.

## Foundations

**How should bercail read Figma?** `Q2304@1` Use a read-only Figma token
in the Agents vault. Ask Simon what each new or unclear detail means.

**What opens at launch?** `Q2308@1` Home, the card grid. From there,
Ctrl+Shift+H opens Shep’s terminal.

**What does a card represent?** `Q2309@1` Decisions go in Needs you. Jobs go
on the board. A job awaiting a decision appears only in Needs you. Q2363
refines “once”: one card per decision, no second listing on the board.
A job doesn’t always have a desk or a Herdr space. It’s a beads issue or a
trail first and gets a desk when Shep dispatches it. Only a job with a live
desk has a card on the board (Q2314).

**What opens when I click a card?** `Q2310@1` **Review:** “actully I should
open the regular herdr view with pi of the desk and shell, tuicr when ready
for review”. `Q2779@1` replaces automatic tuicr with the review overview.
D14 puts the card beside the work or on its own page if there’s no desk.

**Which choices can I make on the small card?** **Review:** Simon questioned
the limit to Plans without writes (`Q2311@1`). D15 allows every choice the
[Decisions panel](../shep.md#the-decisions-panel) offers, guard and land included.

## Home

**Where do the sidebar controls go?** **Review:** keep the sidebar inside
a desk and make its sibling agents easier to see. D4 replaces the menus
(`Q2312@1`) with Desks and search. D16 adds the agent strip. Home shows siblings
on cards, no sidebar. Simon dropped the review and machine meters in chat
(after closing `Q2364@1`).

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

**What does Approve and ship do?** `Q2318@1` One recorded pick gives
Simon’s LGTM and starts landing. Show the exact tree, high-stakes paths, CI
and policy first. Keep Not yet alongside it. D15 allows this on Home too.

**What explains the choices?** `Q2319@1` Shep writes a brief, recommends
one choice and gives each choice a line saying what it does and costs.
Q2366 separates that advice from authority on guard and land cards.

**Where does Open full review go?** `Q2320@1` To tuicr in the desk’s own
space. Opening it approves nothing.

**Can a desk ask to push beyond its job?** `Q2321@1` Yes, through a Guard
card with its full brief, including on Home (D15). Allow covers just that
push and leaves the job unchanged.
The [plan](herdr-layout.md#what-a-pick-can-do) rules out a default here.
Until B11, Shep still answers No.

**Where do shortcuts work?** `Q2322@1` Use `n`, Enter and `c` on Home or
with card focus, not in terminal input. D4 scopes `/` to Home and the
focused sidebar. D1 leaves Esc with the focused program. Leaving a card
neither answers nor withdraws it.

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

**What is the Shep screen?** `Q2344@1` From Home, Ctrl+Shift+H opens
Shep’s unchanged live terminal. The full session, including events and tool
calls, is the debug view.

## Shep and desk screens

**What if dispatch fails?** `Q2345@1` If Shep can retry or reroute, show a
Home status line that clears on success. If Simon must decide, open a thread.

**Where does clicking Shep’s status go?** `Q2346@1` To the thread about it,
if there is one. Otherwise scroll Shep’s terminal to the event.

**Is there a separate live desk button?** **Review:** D14 replaces the
`Q2347@1` preview and its thin header with the desk’s own space. Click Home
to return (D1). Open full review still goes to tuicr (Q2320).

**Which Herdr UI does the desk space use?** Simon, in the desk’s chat after
the review, no token: “for the desk space view use the updated herdr ui from
the upstream layout”. bercail’s [layout](../../bercail/layouts/bercail.json)
is a copy of Herdr’s `main` layout at 0.1.6, with copies of the `spaces`,
`agents` and `pane` mods from 0.1.18. Herdr 0.1.21’s `main` has since moved
to the `sheet-side`, `sheet-tabs` and `sheet-pane` mods. Rebuild the desk
space on that layout (B19), with D4’s merged list and D17’s carry-overs.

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

**What opens from Settings?** `Q2616@1` replaces the placement in `Q2353@1`:
bercail owns the window, rather than adding a page to Herdr’s Settings list.
The rest of `Q2353@1` stands: show configuration, routing and standing rules.
Every bercail edit goes through a guard card.

**When does Review show screenshots?** `Q2354@1` When the change touches
a screen the desk can render. The desk captures before and after during
verification. Keep them in the private archive, not Git, and show them on
the card.

**Which Figma page wins?** `Q2355@1` **Review:** use only Polish, even
where it draws nothing. Ignore the circles (`Q2356@1`). Plan `271:2565`
and Guard `273:2565` have expanded frames. Review is visible as a small
card `232:3283` on Home. No active expanded Review frame was available in
the [plan’s snapshot](herdr-layout.md#what-a-pick-can-do).

**Keep any hidden or archived designs?** `Q2357@1` No.
Leave them out of the plan.

## Open points

**When should Shep ask?** `Q2361@1` Ask now about what blocks the first
slices. Ask the rest when their slice starts. **Review:** “mostly all what
already exist with bercail shep question”. Simon clarified (`Q2373@1`):
“The remaining open points mostly keep what bercail shep question already
does; ask only where the new layout changes it”.

### Decided points

**D1. Who gets Esc?** `Q2538@1` The focused program. Esc interrupts Pi in
both a desk and Shep. It keeps its usual job in a shell, editor or tuicr.
Bercail uses Esc only to dismiss small controls like search or a text field,
never to navigate. No separate stop key. Click Home in any desk or press
Ctrl+Shift+H to go Home without stopping the turn. From Home, Ctrl+Shift+H
opens Shep’s terminal. Ctrl+Space goes to a space. This replaces `Q2528@1`
and `Q2359@1`.

**D2. What if cleanup comes before the next Home open?** `Q2360@1`
Remove the card even if unseen. The landing then appears only in the night
summary and job history. This settles Q2326 versus Q2350.

**D3. Several decisions on one job?** `Q2363@1` Give each its own Needs you
card tagged with the job. `n` visits them in displayed order. This refines
Q2309 without adding a job row below.

**D4. Where are desks and other spaces?** `Q2534@1`, `Q2535@1` One Desks
sidebar, only inside a desk, beside the agent and shell or review panes.
One row per desk combines job, space and agents with one state. Put spaces
without jobs in Other spaces at the bottom. `/` opens a window to search
desks, jobs and those spaces by name on Home or with sidebar focus. In a
terminal `/` still goes to the program. These replace `Q2368@1` after the
review. Simon closed `Q2532@1` without a pick.

**D5. What about other widths and devices?** `Q2365@1` Desktop first.
Home folds to one column in a narrow window. Each machine tracks drafts and
what Simon has seen separately. Push, guard and land answers require trusted
panel controls, now also on the small card (D15). **Review:** “I don't even
think that herdr mobile app can have custom layout”. Today the phone app
shows a plain terminal, not the
[Decisions panel](../shep.md#the-decisions-panel). The original answer kept
the terminal picker, `bercail shep pick`, “until the mobile roadmap item”.
Simon had it removed early, on 22 December, after trying it from his phone
(`Q2389@1`). [Phone work is paused](phone-decisions.md) until the new desktop
layout is done. Simon’s note is a doubt, not a new answer.

**D6. How do guard and land cards give advice?** `Q2366@1` Show “Shep
suggests”. Give Allow and Deny equal weight and preselect nothing. B2 must
carry advice separately because the worker records forbid a recommendation.
It changes neither the timer nor who can answer (Q2317, Q2319).

**D7. Which history and chat details can I recover?** `Q2679@1` “Show what's
kept.” Build a job’s history from what bercail keeps today: the question
ledger, the job’s reports and comments, and the guard, land and desk notices
until their 30-day cleanup. Keep no new permanent log. Where older events are
gone, say so in one line and never fill the gap. Old answers stay read-only,
Ask the desk can’t record a pick, and a thread returns only when its premise
changes, with one line saying what changed.

**D14. What opens with a card?** `Q2527@1` Open the desk with the card in
a side panel. It narrows the terminal until hidden. Include the brief,
choices, history, chat and Ask the desk. A card without a desk opens as a
full page. On a ready desk, press `r` in the overview to open tuicr.

**D15. What can I answer on Home?** `Q2529@1` Every Decisions panel choice.
Pick, then Answer. Guard, land and other hard-to-undo cards start with
nothing selected and show their full brief. No extra confirmation.

**D16. Where are the desk’s other agents?** `Q2530@1` A thin strip above
the terminal shows only this desk’s agents by role and state (working,
done or blocked). Click to open that agent’s terminal. Hide the strip when
the desk is alone. `Q2534@1` also puts siblings on the desk’s Home card.

**D17. What carries over?** `Q2531@1` Check Herdr’s current sheet mods
first. Keep only what Herdr and Home lack: every desk gets a row, worktrees
group under their repo, spaces keep bercail’s names, focus follows mouse
remains optional and Git checks stay light. Drop review marks and count.
Agent clicks go to the pane, not a pop-up. D4 replaces both lists.

### Still open

Ask at the start of the named slice (Q2361, Q2373).

| Point | Ask when | What still needs Simon’s answer? |
|---|---|---|
| D8 | B15 | When does the next night start? How do overlapping outcomes, ongoing waits and Morning row actions work? |
| D9 | B16 | Which routine details and receipts survive? Where do links, drafts and retries lead? |
| D10 | B9 | How does Shep identify agents it may read and avoid competing claims? |
| D11 | H2 | Which status wins, for how long, and what if the session or event is gone? |
| D12 | B12 | What makes screenshots comparable and safe? What if proof is stale or landing stops partway? |
| D13 | B8 | How does the composer handle ambiguous targets, interrupted drafts and missing receipts? |

## Slices

**Land the plan on master?** `Q2358@1` “LGTM, ship it” applied to the
original plan alone (`359b75b8`).

**Land the already built B1?** `Q2369@1` “Drop it.” It never landed.
Commit `ddd2e097` remains on `herdr-b1-desk-progress`. Don’t reuse it
without Simon’s say.
