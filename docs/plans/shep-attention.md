# Shep's attention

Plan only, 2026-12-26. Code references checked at `0149568f7`.

Give Simon the next turn. Save picks immediately, but let Shep act on them and
other news together after he stops talking. Keep one session per day, with a
short list of conversations he can reopen. After a successful pick, show the
next card without waiting for Shep or moving the keyboard out of the panel.

## Today

- **One conversation, one run at a time.** `shep/pi/inbox.ts:825,855,867` gathers
  events and picks during a run, then sends one message as [Q260](one-pick-landing.md)
  intended. When idle, it schedules a drain after 200 ms, even while Simon types.
  Enter during a run steers Pi after the current tools finish.
- **Two resets at one limit.** With rollover on, `shep/pi/compaction.ts:257–259`
  defers a new session until idle at 250k tokens. If the run continues, Pi can
  compact on its next check, then discard that summary at rollover. A new day
  triggers rollover after a turn too (`:331`), even in an older resumed session.
- **Going back.** `src/shep/launch.ts:111–113` requests `--continue --name Shep`.
  Pi's `/resume` defaults to a tree by parent, showing name or first message
  (`session-selector.js:153,230,396`). Unnamed sessions look like rollover seeds.
  Resuming makes that session live: new events follow Simon into it.
- **Decisions.** `bercail/mods/bercail-shep/main.js:391–425` shares a panel reload
  and rechecks after a pick. `shep/pi/question-cli.ts:568` checks cards in series.
  Only the answered card waits for that refresh. When it disappears, no neighbour
  takes its keys. Arrows or `n` select again, Esc returns to Shep (`main.js:1858–1879`).

## A week of evidence

Local scripts read a private copy taken at 21:11 UTC on 26 December. For session
files dated 20–26 December UTC, join inbox IDs to saved messages, then count model
calls and tools until the next wake or typed message. Compare picker timestamps
in the ledger with matching turns. These timings include tools, not just Pi latency.

Events and picks took **1,469 turns and 6,694 calls**. Simon's 104 messages took
606 calls. The largest groups below count mixed turns separately.

| Wake | Turns | Calls |
|---|---:|---:|
| Desk finished | 677 | 2,993 |
| Green land CI, including stacks | 270 | 1,921 |
| Planning pick | 99 | 309 |
| Several kinds together | 86 | 313 |
| Night routine | 76 | 335 |
| Guard command succeeded | 61 | 79 |
| Review pick | 59 | 238 |
| Guard Allow | 37 | 60 |

**What needed a model?** I read the commands and replies of 60 random wakes:
40 needed judgment, 11 followed fixed steps, 9 needed nothing. Of all wakes,
111 used no tools and 471 used at most two. Even a short run could record a
choice or return a failure to a desk. Don't filter by tool count.

**Interruptions.** 39 messages arrived mid-run: 16 during Simon's own previous
turn, 23 during events or picks. Of those 23, the 20 with a text reply waited
a median 38 s for its first words, versus 16 s when idle. An event turn started
within 30 s of Shep finishing 46 of Simon's 104 turns.

**Finding a conversation.** All 69 sessions were parent-linked rollovers, not
69 manual forks. Only 17 had names and 38 had no typed message. Grouping typed
messages by gaps of at most 30 minutes gives 36 conversations, 9 split across
files. 22 rollovers came within 10 minutes of a message. Of 62 limit rollovers,
56 compacted first. Limit to new session took 58 s at the median, 156 s at p90.
Six messages arrived in those gaps.

**The load changed.** Mean tool output rose from 1,139 characters on Opus 5.5
to 4,216 on 5.6. The models alternated on 22–23 December. That association
alone can't separate a model effect from changes in the work.

| December | 20 | 21 | 22 | 23 | 24 | 25 | 26 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Mean characters per tool result | 939 | 1,221 | 1,286 | 2,890 | 4,061 | 3,820 | 5,026 |
| Token limit hits | 2 | 3 | 5 | 8 | 9 | 12 | 23 |
| New sessions | 3 | 4 | 6 | 9 | 10 | 13 | 24 |

**Picks.** The ledger suggests another card was open at 159 of 333 picks. In 151
pairs under a minute apart with the next card already up, the median gap was 7 s. For
321 matched picks, pick to Shep took 2.4 s (p90 67 s), pick to turn end 31 s
(p90 97 s). In 126 finish turns with a new non-guard card, the first appeared
21 s after the event (median, p90 50 s). That's a timing match, not proof each
card belonged to that desk. Cards Shep must write still wait for its turn.

## 1. Wake-ups: hold the turn, not the work

| Option | Opportunity in this history | Signal or time at risk | Decision |
|---|---|---|---|
| Skip lands already on master | 1 of 297 notices | CI ref cleanup | Keep |
| One notice per stack | 8 extra notices across 39 stacks | Early green lower in the stack | Keep both |
| Skip handled finishes | 4 unnecessary finishes in the sample of 60 | A genuine second finish | No reliable test |
| One pending group per desk | 21 repeat finishes within 2 min by wake time, 3 already together | Last-write-wins hides earlier work | No extra grouping |
| Skip repeated night findings | 42 of 76 used ≤2 tools, 85 calls, repeats unknown | Needed reminders | Inspect first |
| Skip successful guard results | 61 turns, 79 calls | Follow-up work, 12 used tools | Keep |
| Pair Allow with its result | 37 standalone turns, 60 calls | Missing worker report | Yes, bound the wait |
| Batch desk news for 60 s | 13% fewer replay wakes | Up to a minute on finishes and green CI | No |
| Hold during talk | 133 → 1 replay wakes within 3 min of talk | Delayed picks and failures | Yes |
| Worker pushes green lands | 573 candidate calls by command match | Superseded work may land | No (part 3) |

Unlike [one pending entry per key](https://github.com/tobi/pi-herdr-workers/blob/73b5893cdbe0f8216372c0f0ebb20edc7c85d15e/loop/notification-reducer.ts),
keep every ID in today's batch. Keep each event in bercail's existing
inbox or claim store until Pi saves it. Show the waiting count.

- **Talk first.** Send one batch after 3 quiet minutes since the last editor
  change, typed message or reply to Simon. An untouched draft doesn't extend it.
  A pick during his turn records immediately but normally reaches Shep **3 minutes
  after the reply**. Even blocked desks and failed lands wait. At 10 minutes from
  the oldest event, send at the first idle opportunity. Outside talk, drain as now
  except for the guard pairing below. A pending typed message goes first.
- **Guard Allow.** Delay only the notification, never the worker. All 96 sampled
  Allows matched a report by ticket within 20 s by event time, two with nonzero
  exits. Wait up to 30 s from the pick's stored `at`, then release it under the
  talk rule. A claimed worker can disappear (`shep/pi/guard-sweep.ts:83`).
  Approval alone doesn't prove execution. Check the target, never retry.
- Pair only validated, eligible, unsent records without receipts. Show the actual
  outcome instead of the instruction to wait (`shep/pi/inbox.ts:77–81,842–852`).
  Don't hold results or unrelated work for a pair. If either half already has a
  receipt, send only the other once, without a pairing delay. Keep late results,
  Deny and defaults. Preserve `bercail-desk-event` and each ID in `details.events`
  for receipt checks (`:609–617`). Never reset either timer on restart.

**Replay, not a forecast.** Feed 2,127 arrivals to one queue. Sum merged run times
(capping each original event run at 15 min), use typed turns, not unlogged edits,
and approximate pairing by omitting the 96 Allows but keeping their results.
Today's simulation gives 1,652 wakes, not the observed 1,469. With both changes
it gives 1,524 (8% fewer), and messages behind event runs fall from 21 to 14.
For the same 774 urgent events (other picks, blocks, failures and root requests),
**p90 delay rises from 29 to 102 s**. This estimates interruptions, not calls
saved, guard timeout behaviour or recovery. Remeasure before adding a fixed delay.

## 2. Sessions: compact during the day

**First bound tool output.** Show the beginning and end, 10,000 characters total,
with an omission marker and a local reference to the saved Pi result. Shorten
only the model's view, never errors or approval details. If the full result
isn't retrievable, leave it intact. A flat cap would have shortened 313 of
2,027 results on the 26th, removing 32% of tool text, not 32% of context. Count
rereads and missed evidence before changing the session policy.

| Option | Benefit | Cost |
|---|---|---|
| **A. Compact in place, start fresh daily** | One place for a day's talk, even after lunch | Larger context and repeated summaries |
| B. Roll at the limit only when quiet, compact meanwhile | Smaller fresh context | Many files on busy days, even between related chats |
| C. Separate talk and events | No shared turn queue | Two agents must agree on work, holds and approvals |

**Choose A.** Simon picked it on 2026-12-31 ("Once a day", Q2681): summarize a full
chat in place, and start a new session only once a day, after 30 quiet minutes. Keep
Q589's daily reset, rule pruning and compaction fixes. Reverse only the mid-day
rollover bundled with that setting. For A and B, wait until idle, no unanswered
message from Simon and 30 minutes of quiet before a reset, including in a resumed
session. Keep draining events while waiting. Recheck after reading the board, just
before switching (`shep/pi/compaction.ts:289–311`). Keep manual `/shep-rollover`.

Q589 followed **54 compactions in one 55 MB session**. Repeated summaries come
back, though each day starts clean. Skipped threshold to summary took 31 s median,
45 s p90, including ongoing work, not measured downtime. First calls started near
55k tokens after rollover and 138k after compaction: 195k versus 112k of room.
At equal growth, A alone suggests about 4 compactions on an early day and 40 on
the 26th. Reducing `keep_recent` from 50k to 20k gives roughly 3 and 32 if it
frees 30k each time, before any tool savings. **Switch to B** above 15 per day
on average for a week after rollout. That's a proposed limit, not a measured cost.

- After the model summary and in the daily seed, copy up to five recent human
  exchanges verbatim, newest complete pairs fitting 8k tokens. Skip synthetic
  seeds and already retained entries. Mark as history. Only the ledger grants
  card authority. The board still needs to remember held changes.
- A day may span topics. Name the session by date and put the topic in a local
  `bercail shep chats` list: date, first words Simon typed and message count.
  Preserve the date on relaunch. Group across old files too, newest first.
  Hide event-only files and Discuss forks. Keep previews local.
- Open a stable conversation ID as a passive transcript, not an interactive
  [Discuss](../shep.md#discuss) fork. No new Pi session, `--continue` change or
  inbox switch. Keep all 143 files (210 MB) for older links and Discuss.

## 3. Decisions: advance after a recorded answer

- **Choose the next card, never its answer.** Advance on `accepted: true`
  (`main.js:2167–2208`), not disappearance, an uncertain reply or a reload.
  Show the next available card before the full refresh only if focus and intent
  still match the submitted revision. Otherwise leave selection to Simon. Never
  steal his draft's focus. Keep errors visible, all checks and confirmations,
  and a fresh press and release on the same visible revision (`:1889–1933`).
  Compare keys per pick and acceptance to next-ready time. The precheck remains.
- **Leave landing with Shep.** Here, without `required_ci`, review picks still
  need a turn. Enabling [Q260's worker](one-pick-landing.md) would pin the base
  and rule out stacks. Of 1,921 calls on green CI, 573 matched Git checks, pushes
  or sync. A worker could take some of those steps, not the whole turn. Shep checks
  current jobs against the stack and trunk (`shep/SHEP.md:912–913`). A rebuild doesn't
  revoke the old waiter. It could land a removed job. Don't change that authority.

## Recommended path

Drawn by hand, not model-checked.

```mermaid
stateDiagram-v2
  direction TB
  Event --> Inbox: save
  Pick --> Ledger: record
  Ledger --> Panel: next card
  Ledger --> Inbox: notify
  Ledger --> Worker: guard Allow
  Worker --> Inbox: result
  Inbox --> Waiting: talk or pair
  Waiting --> Inbox: ready or timeout
  Inbox --> Shep: one idle batch
  Typed --> Shep: steer first
  Shep --> Shep: compact at 250k
  Shep --> NewDay: quiet daily reset
```

Event → Inbox saves news. Pick → Ledger → Panel advances after recording.
Ledger → Inbox queues the pick. Ledger → Worker → Inbox runs an Allow and reports.
Inbox → Waiting → Inbox holds until quiet, paired or due. Inbox → Shep delivers
one batch. Typed → Shep steers directly. Shep → Shep compacts. Shep → NewDay resets.

**Unchanged:** one run at a time, durable receipts, deadlines and defaults. Only
Simon gives his approval. Defaults never count as his LGTM, still required for
high stakes. No phone picker
(Q2389, Q2390), no work on the [future layout](herdr-layout-decisions.md).

## Ordered slices

Target under 400 lines each including tests. No planned path is high stakes.
Restart refers to a running Shep. Ask Simon before 1 and 4 (5a: answered, Q2681).

| # | Change | Main files | Restart |
|---|---|---|---|
| 1 | Advance after a successful pick | `bercail/mods/bercail-shep/main.js` | Mod reload only |
| 2 | Bound tool text, measure rereads | `shep/pi/`, `lib/shep.sh`, `src/shep/launch.ts` | Yes |
| 3 | Pair guard Allow and result, time out safely | `shep/pi/inbox.ts` | Yes |
| 4 | Talk hold, oldest-event timer and waiting count | `shep/pi/inbox.ts` | Yes |
| 5a | Copy recent exchanges | `shep/pi/compaction.ts` | Yes |
| 5b | Compact at limit, lower default `keep_recent` | `shep/pi/compaction.ts`, `src/shep/settings.ts` | Yes |
| 6 | Delay daily reset and name by date | `shep/pi/compaction.ts`, `src/shep/launch.ts` | Yes |
| 7 | List conversations | `lib/shep.sh`, `src/shep/` | No |
| 8 | Open one read-only | `src/shep/` | No |

[Model-check](../../skills/statechart/SKILL.md) 3 and 4 before building: both
arrival orders, late results, crash with uncertain receipt (hold visibly), restart,
no missed or duplicate IDs and no eligible idle wait past the cap. Check new input
during reset in 6. Repeat the week's measurements after 4 and 6. Slices 2–6 and
the conversation index carry over. Durable threads (Q2319, Q2324, Q2328–2339) may
replace the commands and panel code, not the rule about when focus can move.
