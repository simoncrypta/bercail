# Taking bercail decisions from a phone

> **Paused, 22 December 2026.** Phone work waits until the new
> [desktop layout](herdr-layout.md) is done. Simon tried the terminal picker
> from his phone and it did not work (`Q2389@1`), so `bercail shep pick`, and
> shape A below with it, is removed. His three reasons: the Herdr phone app
> has no notifications, the picker didn't work properly for the Inbox, and
> its UI is awkward, with information that is hard to parse. What follows is
> the plan as it stood on 21 December.

Plan only, 21 Dec 2026, for bercail-xq3o4, against bercail `61d25566`.
Nothing here installs, enables or sends anything.

The job: when Simon is away from omarchy, he sees what waits on him (review
and planning cards, LGTMs, guard Allow or Deny, land cards) and answers it from
his phone, with enough context to decide well. This plan compares four shapes,
lightest first, and recommends one path.

## What waits today

Read from the question ledger (`bercail shep questions --json --all`) for 3 to
21 December, the time since the terminal picker landed (`47fdabf4`):

- **About 60 cards a day.** 1,142 records: 682 guard cards, 264 planning,
  165 review, 31 action, no land cards (bercail's own policy has no
  `required_ci`, so it lands the old way).
- **Most guard cards are routine.** 375 of the 682 delete a landed CI ref and
  229 are cleanups; 256 defaulted to an Allow. 24 expired as a Deny with
  nobody answering: 15 commands and 9 pushes.
- **Long waits are nights.** Review cards asked between 08:00 and 23:00 were
  picked on the panel in 17 minutes at the median and 110 minutes at p90
  (102 cards). Those asked between 23:00 and 08:00 took 8 hours at the median
  (35 cards). Planning cards asked in the day: 7 and 172 minutes. Guard
  cards: 3 and 33 minutes (a guard card lives an hour).
- **The terminal picker recorded no answer.** All picks but one were on the
  panel (1,787 ever; the other was in Discuss), and none came from
  `terminal picker`. Why is not known. Nothing tells Simon a card waits
  unless a picker is left open, the Herdr phone app shows a banner only
  while it is open ([Herdr for phones](https://herdr.dev/mobile/)), and the
  phone's Inbox listing of a picker was never seen on a phone (`47fdabf4`'s
  message).

Simon's phone is an iPhone on the tailnet, with the Home Assistant companion
app registered to Home Assistant on omarchy. omarchy's tailnet HTTPS
certificates are on, and `tailscale serve` already fronts two other local
services there. None of the phone side was tried on the phone.

## What a phone answer may do

The issue sets the line: an answer from a new surface carries no more power
than the terminal picker. Today that is:

| Card | Terminal picker | Only the panel |
|------|-----------------|----------------|
| review, planning, action | pick, an LGTM included (`y` to confirm a review not known to be low stakes) | |
| a default | OK, Reverse | Close |
| a stale card | | Ask again |
| a push the answer approves | answers it, approves no push | the approving pick |
| guard card | not listed at all (`shep/pi/picker.ts:59`) | Allow, Deny |
| land card | listed, no pick (`shep/pi/picker.ts:51`) | Ship it |

The ledger enforces the right-hand column: a guard or land card answered from
any source but `panel picker` is refused (`shep/pi/questions.ts:1344`), and
only the panel closes a card (`shep/pi/questions.ts:1305`). The reason is
input: an agent can type into a terminal with hc, while Herdr's scripted
paths never reach the panel, and the guard refuses agents synthetic input
there (`docs/shep.md`, Answering).

The picker has a gap today. The guard limits `hc send`, `keys` and
`interrupt` to terminals the agent started, except for Shep, who may type
into any terminal (`bstack/pi/extensions/guard.ts:2764`). It reads no other hc
verb (`bstack/pi/extensions/guard.ts:2738-2742`), so `hc attach`, which types
unless `--observe`, and `hc connect`, which speaks hc's whole API, pass any
role. So an open picker can take a review pick, an LGTM included, from an
agent as Simon. A phone surface must not widen that, and slice A1 narrows it.

Two things in the main workflow sit above the line: guard Allow or Deny, and
a land card's Ship it. No shape below answers them from a phone. Each shows
them, says they wait on the panel, and shows their clock and what nobody
answering counts as. Lifting that needs an input path only a person can use
(bercail-7k7nj).

Every shape keeps the rest as it is: picks are local records in
`questions.json`, made through the panel's own `pick` and `settle`
(`shep/pi/discuss.ts:209`, `:239`), so the live check, the stale and replay
refusals, the LGTM wording and the decision event to Shep are unchanged, and
guard-card workers never see a phone.

## Context to decide well

Every shape reads the same card: what `bercail shep question panel` gives
today (kind, where, Shep's question, recommendation and why, brief, choices,
state and clock, warnings, and the change's lines and stakes), plus:

- `change.high_stakes`, the high-stakes paths it touches, and the number of
  files, from `bercail describe check --json`, which the panel already runs
  for the size (`shep/pi/question-cli.ts:575`).
- The title and first paragraph of the desk's `.bercail/description.md`, read
  from the card's worktree, shown only when that check reports it not stale.
  That is the diff summary a desk writes at /validate, checked against the
  tree the card asks about.

A guard card's brief already names its command and every pinned fact, and a
land card's names each effect. The full diff fits only a web page
([shape C](#c-a-page-on-the-tailnet)).

## The shapes

### A. The Herdr Inbox and the terminal picker, finished

What exists, made to work end to end:

1. The guard refuses typing into a picker to every role, Shep included. It
   knows a picker by what runs in the terminal: `argv` or `foreground.argv`
   in `hc get`, which the guard's lookup already runs
   (`bstack/pi/extensions/guard.ts:4808`), matched by `runsPicker` (`:2779`).
   So a picker Simon starts in his own shell counts, and no label an agent
   could change is involved. A lookup that fails counts as a picker. It
   also refuses agents `hc connect`, whose target it cannot read, and any
   `hc attach` that types; no role uses either.
2. The picker shows everything that waits on Simon: guard cards that count
   as a Deny if nobody answers, and land cards, as read-only lines (what, its
   clock, "on the panel"), one line counting the guard cards that will
   default, and each review card's high-stakes paths and description, through
   the picker's sanitizer as briefs are (`shep/pi/picker.ts:61-63`).
3. One picker always open: the Shep view starts `bercail shep pick` in a
   terminal of its own, so the phone's Inbox lists it as needing Simon
   whenever a card waits.
4. A count-only push: when the count of cards the phone can answer goes up,
   outside quiet hours, a Home Assistant automation sends
   `2 Decisions wait for you` to the companion app. No card text, no job
   name. Guard cards do not count: the phone cannot answer them, and most
   default.

**Safety:** the picker's power, with the typing gap narrowed. The guard is a
seatbelt: a script it never sees can still type. An always-open picker is
exposed all day where today one is open only when Simon opens it, so it
starts only once A1's rule is in, and
[choice 3](#choices-for-simon) asks whether it takes reviews not known to be
low stakes. The push carries a count through Home Assistant's push relay and
Apple's push service. bercail calls a Home Assistant webhook, whose id can
trigger that one automation and nothing else; a long-lived Home Assistant
token could do anything in the house.
**Cost:** small bercail slices; the guard rule is `high_stakes`. Upkeep is the
picker and one push: v0.18 removed the old notify sinks because nobody used
them (`docs/plans/v0.18.md`, S5).
**Latency:** a push in seconds, then open Herdr, the decisions terminal, a
card number, a choice, and `y` on a weighty one: about five taps and three
typed keys.
**Herdr:** nothing needed. A link that opens one terminal would save a tap;
none is documented.

### B. A push with pick buttons

As bercail-tgx0 first proposed: each card is a notification with one button
per choice, and a tap records the pick. iOS notifications show a few lines,
so the choice is made on a card's title, not its brief. A button tap reaches
bercail through whatever relays the notification (Home Assistant's event bus,
or an endpoint the tap calls), so anything that can fire that event or call
that endpoint picks as Simon, and the card text leaves the tailnet to show.
**Not recommended:** it decides on less context than the picker, and adds a
second way in.

### C. A page on the tailnet

`bercail decisions serve`: an Effect HTTP server behind `tailscale serve`, a
page that lists the cards and shows one with its brief, recommendation,
description, files and full diff (escaped, per file), with pick buttons for
what the picker can answer and the picker's confirm step on the same picks,
recorded as a new source, `phone page`, with the picker's weight. Guard and
land cards read-only, as in A.

It reuses the [share plan](share.md)'s server pieces once they are built
(bercail-iage2): the Unix socket in a 0700 folder, Tailscale's
login header as identity, the `Host` check, no-store and no-script headers.
Its own command, socket and `tailscale serve` port, not share's: a
collaborator that node sharing lets reach share's port must not reach a pick
route, and the tailnet policy can keep them to share's port. It takes one
login, Simon's, from config. A pick is an HTML form POST with an `Origin`
check, so the page needs no script.

**Safety:** the picker's power. Any process running as Simon, on omarchy or
on another of his devices, can reach the page and carry his login, as one can
type into a picker; the guard refuses agents the socket and the page's
address, a seatbelt over any HTTP client and Pi's fetch tools. The new
source touches `shep/pi/questions.ts` (`high_stakes`).
**Cost:** the biggest bercail piece short of an app, after share's server
(bercail-iage2, blocked by bercail-vpo1) and the tailnet checks of
bercail-509tx. Upkeep is one more server and page.
**Latency:** with A's push opening the page: a tap, a pick and a confirm,
with the diff to read.
**Herdr:** nothing.

### D. A native app

An iPhone app needs an Apple developer account ($99 a year), TestFlight or the
App Store, APNs, and a Swift codebase bercail does not have. It gives nothing
C cannot, except Face ID, which a web page gets through passkeys.
**Not recommended.**

### Side by side

| | Power | Builds in | Waits on | Away to answered | Herdr change |
|-|-------|-----------|----------|------------------|--------------|
| A | the picker's, typing gap narrowed | bercail, small slices | step 0, Simon's OK on the push | push, then ~5 taps | none (a link helps) |
| B | more: any relay of the tap picks | bercail and Home Assistant | | 1 tap, on a title | none |
| C | the picker's | bercail, 1 large slice | share's server, bercail-vpo1 | push, then 3 taps | none |
| D | the picker's | a new Swift app | $99 a year | 2 taps | none |

## Recommendation

**Try the picker from the phone first, then finish A, then decide on C from
use.**

0. Step 0 needs no code (bercail-2lr8x). Simon runs `bercail shep pick` in
   his own shell, opens the Herdr app on his phone, and checks that the Inbox
   lists it and that he can answer a card. He says why he did not use it
   since 3 December. Each answer points at a slice: nothing told him (A4), no
   picker was open (A3), typing on a phone (C, which has buttons), or he was
   rarely away while cards waited (nothing to build).
1. A1, the guard rule, and A2, what the picker shows, now: the first narrows
   a gap that exists today and the second helps any picker, whatever the
   phone path becomes.
2. A3 and A4 once step 0 says the Herdr path works and points at them. If
   the Inbox does not list the picker, or Simon cannot answer from it, they
   wait, and the question goes to Herdr.
3. After two weeks of A, read the ledger again. Count answers from
   `terminal picker`, and the p90 of review cards asked between 08:00 and
   23:00, which is 110 minutes now. Picks from the picker and a shorter day
   wait: stop there. Picks from the picker, but Simon says he cannot judge a
   review without the diff: build C on share's server once it lands. No
   picks from the picker: build nothing more, and ask Simon again.

Do not build B or D.

## The answer flow

With A, drawn by hand, not model-checked:

```mermaid
flowchart TB
  asks["Shep or a guard worker asks"] --> ledger["questions.json"]
  ledger --> counter["count of cards the phone answers"]
  counter -->|"rose, not quiet hours"| ha["Home Assistant webhook"]
  ha -->|"count only"| phone["iPhone notification"]
  phone -->|"open Herdr"| inbox["Herdr Inbox: decisions needs you"]
  ledger --> picker["bercail shep pick, always open"]
  picker -->|"OSC 7501 blocked"| inbox
  inbox --> picker
  picker -->|"pick, OK, Reverse"| check["live check and ledger rules"]
  check -->|"fresh"| recorded["recorded as terminal picker"]
  check -->|"stale, guard, land"| refused["Not recorded, and why"]
  recorded --> event["decision event to Shep's inbox"]
  picker -.->|"guard, land: read-only"| panel["panel at omarchy"]
```

The arrows from the picker on are today's code: the picker reports `blocked`
with the count over OSC 7501 (`shep/pi/picker.ts:236`), records through
`pick` or `settle` (`shep/pi/picker.ts:218`), the ledger refuses a stale,
guard or land answer (`shep/pi/questions.ts:1338-1352`), and an accepted pick
writes one decision event (`shep/pi/discuss.ts:232`). The count, the webhook
and the always-open picker are new. No model check is planned: A adds no
state to the ledger, and C adds one answer source with the picker's weight.

## Slices

Each slice is one desk.

**A1: the guard keeps agents' keys out of a picker.** bercail-g7o1l. The
rule in [shape A](#a-the-herdr-inbox-and-the-terminal-picker-finished), item
1. Touches `bstack/pi/extensions/guard.ts` (`high_stakes`). Done looks like:
guard tests that refuse Shep's and a desk's `hc send`, `keys` and
`interrupt` into a terminal whose argv or foreground runs the picker,
refuse Shep when it names a target the guard cannot read (a substitution)
or one on another machine (`machine/t7`), refuse a typing `hc attach` and
`hc connect`, refuse when `hc get` fails, still let Shep type into another
terminal, and fail with the rule removed.

**A2: the picker shows what waits.** bercail-n1fpi. Shape A, item 2. Done
looks like: tests in `tests/shep_picker.test.ts` that list a guard card that
waits with its clock and take no key on it, count one that defaults, and
show a review card's high-stakes paths and its description's title, but not
a stale description.

**A3: one picker always open.** bercail-f5z95, after step 0 and A1. Done
looks like: the mod's check passes; a drive in a sandbox HOME shows one
picker terminal after Shep starts and one again after it is killed; `hc get`
on it shows `blocked` while a card waits.

**A4: a count-only push.** bercail-sp24e, after step 0 and Simon's pick of
channel. A second fiber in the notify follower's process (`bercail notify
run`, Effect, which already runs all day under two keepers) reads
`bercail shep question panel` each minute, which runs each card's live
check; the follower's own `hc events` stream sees only desk agents
(`src/notify/follow.ts:585`). It posts the count of cards the phone can
answer, as the picker's status counts them
(`shep/pi/picker.ts:237`), when it rises, outside quiet hours (23:00 to 08:00
by default). The webhook id is in a 0600 file named in config. Simon makes
the automation in Home Assistant. Done looks like: a test with a stand-in
webhook that sees one post per rise, none on a fall, none in quiet hours,
none for a guard card, a body with the count only, and the id in no argv or
log.

**C: the decisions page.** bercail-i7xvp, shape C as above. Waits on
bercail-iage2, and on step 0 or the two-week read pointing at it.

## Choices for Simon

0. **Step 0:** try the picker from your phone and say why it went unused.
   A3 and A4 wait on it.
1. **Path:** A, then C only if step 0 or the two-week read calls for it
   (recommended), or C as soon as share's server lands.
2. **Push channel:** a Home Assistant webhook to the companion app, carrying
   only a count (recommended); none, and you open Herdr yourself; or ntfy,
   which on an iPhone relays through ntfy.sh, a new outside service.
3. **Reviews in an always-open picker:** take reviews not known to be low
   stakes, with `y` to confirm, as the picker does now (recommended); or
   leave those on the panel until a person-only input path exists. About six
   in seven bercail review cards since 3 December touch a `high_stakes` path
   (134 of 154 staged trees, matched as `describe check` matches them), so
   leaving them would leave the phone about one LGTM in seven. Once A1 is
   in, the picker's typing paths are under the guard as the panel's
   synthetic input already is (`docs/shep.md`, Answering). The panel keeps
   one more wall, no hc path at all, and neither proves a person. A3 waits
   on A1 for that reason.
4. **Guard and land cards:** stay on the panel, shown read-only on the phone
   (recommended); or open a plan for a person-only input path.

## Open questions

- bercail-2lr8x: step 0, above.
- bercail-7k7nj: a person-only input path (choice 4). Herdr marking input
  from a person's client apart from `hc send` and `hc keys`, or a passkey
  with Face ID signing the card's token and choice on the page. Either
  changes the ledger's `panel picker` rule (`shep/pi/questions.ts:220`).

## Not in this plan

- Fewer cards. 375 of the guard cards delete landed CI refs and now default
  (bercail-3cyq). Cards that need no person at all are their own job.
- Close and Ask again in the picker, left open in bercail-tgx0: nothing here
  needs them.
- Collaborators answering cards: the share plan keeps it out.
