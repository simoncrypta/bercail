# Desks on other machines, with Shep at home

**Status: paused.** Simon paused this plan on 2026-12-21. He will come back
with a more detailed plan of what he wants. Nothing in it is decided.

Written 2026-12-21 against `baec8c6e` for bercail-4yg2e. Plan only: nothing
here is built, bought or installed.

Goal: Shep on omarchy sends a job to a desk on another machine (more room than
omarchy's memory allows, or another OS such as Windows for Lesentiel), then
follows it, reviews it and lands it as it does a desk on omarchy.

**Recommendation: home and satellites.** omarchy stays home: Shep, beads, the
question ledger, landing, and every forge and 1Password credential stay there.
A satellite is a machine that only runs desks. It has its own bercail install,
with the guard and its own policy trust. Home reaches it over ssh on the
tailnet, through hc and through git, and the satellite reaches nothing at home.
Home asks the satellite about its desks by running bercail commands there
(`hc exec --on`). Dispatch sends the job as files with the code. After each
finish, home fetches the desk's staged tree and posts its report to beads.
Landing then runs from home through today's chain, which also checks that
the satellite's staged tree has not moved. The first satellite is the
ThinkPad X1: it is already on the tailnet and costs nothing. More capacity is
Simon's call once the X1 has given numbers, and only if those numbers show
omarchy is the limit.

## What exists

Herdr already reaches other machines, and bercail already uses that in two
places. Most of bercail's desk logic still reads files on the machine it runs
on.

- **hc machines.** `hc machine add` adds a machine reached over ssh, or over a
  `--via` command. `hc run|exec|file --on <m>` work there. `hc ls` and `hc events`
  list this machine's terminals, then each connected machine's as `m/t7`
  (`hc schema`: `ListResult.terminals`, `SubscribeResult.terminals`). Each
  machine has a permanent core id. A machine whose login fails shows
  `needs_login`. Every byte path is capped at 8 MB (`file.write`, `terminal.put`,
  exec input and output), so code cannot travel through hc. `hc machine ls` is
  empty on omarchy today.
- **A laptop window on bercail's machine.** `[herdr] backend` lets a laptop's
  window drive bercail on another machine (`docs/config.md:355`). That is the
  opposite of this plan: there, everything runs on one machine, and the laptop
  only shows it.
- **A desk in a remote space.** The desk mod starts a space's desk on that
  space's machine with `hc run --on` (`bercail/mods/bercail-desk/main.js:589`),
  and opens Review in that space. It starts only by hand (Ctrl+Shift+A).
  `docs/config.md:370` says handoff-spawn opens spaces only on bercail's
  machine.
- **Dispatch runs everything here.** It runs handoff-spawn from this machine's
  skills (`src/dispatch/create.ts:154`), under `timeout --kill-after`, so
  nothing is still starting once a creation turns UNKNOWN (`create.ts:173`). It
  reads free memory here (`create.ts:204`). It verifies an owner from this
  machine's desk record, `/proc` start ticks, open-session claims and the Pi
  session file (`src/dispatch/owner.ts:121`). It writes follow-ups under this
  machine's `desk-follow-ups/<desk>/` (`src/dispatch/queue.ts:57`).
- **Records hold local facts.** The job record (`bercail_task`, or a trail's
  `jobs/<n>.json`) keeps the desk's address, pid, start ticks and session file.
  `docs/shep.md:91` says "a desk's address means nothing on another machine".
  `handoffs.jsonl`, `retired.jsonl` and `desk-sessions/` sit in each machine's
  state folder.
- **The follower would see a remote desk but misread it.** `bercail notify run`
  follows `hc events --label bercail.role=agent` (`src/notify/follow.ts:585`),
  so an `m/t7` status arrives. Its lookups then read the space, the handoff
  result and the Pi session from the desk's cwd on this machine
  (`src/notify/lookups.ts:90`, `:181`, `:214`).
- **The guard knows `--on`.** A command run `--on` another machine borrows
  nothing from this one: a path it names is not local, and a script it runs
  asks (`guard.ts:453`, `:4186`, `:4521`).
- **Cleanup refuses unreviewed work.** `bercail cleanup` refuses a worktree with
  a changed or untracked file (`src/cleanup.ts:466`), and picks only this
  machine's spaces (`src/cleanupLook.ts:86`).
- **Trust is per machine.** `policy-trust.json` is in each machine's state
  folder (`policyTrustFile` in `src/policy.ts`).
- **Jobs without bd exist.** A trail job's desk reads its job with
  `bercail job show` and reports with `bercail job comment`, into a comments
  file on its own machine (`docs/shep.md:92`, `:94`). handoff-spawn and the
  desk's prompt use `bd` for every other job
  (`skills/handoff/scripts/handoff-stages.sh:63`, `:134`, `:182`;
  `bstack/pi/instructions.md:8`).
- **Windows.** Native Windows desks are bercail-6t53.12, now with another
  maintainer (gh-111). That issue waits on 6t53.4, 6t53.9, 6t53.10 and 6t53.11.
  The one Windows machine on the tailnet was last seen 316 days ago.
- **The 5-desk cap** in the issue is not in `docs/`, `lib/`, `src/` or Shep's
  rules. The only gate dispatch has is the `No room:` warning, of tokens,
  memory and the test queue. Omarchy had 17 of 30 GiB available with 15 Pi processes on 2026-12-21.

## Choices for Simon

Each choice names its pick first. The slices assume the picks.

1. **Shape: home and satellites.** The alternatives:
   - Move all of bercail to one bigger box and make omarchy a client with
     `[herdr] backend`. That needs no code, but it gives no second OS, and Shep
     leaves omarchy.
   - Run a Shep on each machine. That makes two ledgers, two Decisions panels,
     and two places to say LGTM.
2. **First, find out what limits desks.** The X1 spike also records how often
   omarchy warned `No room:`, how often a Claude or ChatGPT plan limit
   stopped a desk, and how often the review queue was full.
   Every machine shares the same plans, and more desks reach their limits
   sooner. If memory is not the limit and there is no Windows machine, stop
   after slice 0.
3. **Code moves with git over ssh.** `hc machine add` already needs ssh from
   home to the satellite. Home pushes the trunk to a bare mirror
   on the satellite. The satellite's clone uses that mirror as `origin`, so it
   needs no forge credential. Home fetches the desk's staged tree back as a
   commit on a ref, into `refs/bercail/sat/<machine>/<branch>` only, never into
   a home branch. A `--via` machine with no ssh is out of scope.
4. **The job travels as files, not as a beads connection.**
   Dispatch writes the issue (`bd show` and its comments) into the satellite's
   job record. The desk reads it with `bercail job show <id>` and reports with
   `bercail job comment <id>`, as a trail job's desk does today. Home posts each
   new report to beads with `bd comment` when it fetches. `Todo:` and `Memory:`
   lines travel inside the report, as now. This puts no beads listener on
   omarchy and does not wait on bercail-u7i64. Home takes the issue it posts
   to from its own job record, never from the satellite's output. Its cost:
   - `bd` on a satellite must fail loudly, not answer "Issue not found" from a
     store of its own;
   - handoff-spawn and the desk's prompt learn a third job kind, beside beads
     and trails (slice 4);
   - a satellite desk cannot file a beads issue. It proposes them in its
     report, so a job like this plan's, which filed seventeen, stays home.

   The alternative, `bd serve`
   on home's tailnet address, gives each satellite a token that can rewrite any
   job's spec, its `bercail_task` record, and the memories `bd prime` puts in
   every desk's context. A scratch bd 1.4 store showed this, and also that
   `bd connect` rewrites the tracked `.beads/metadata.json`.
5. **Simon reviews in the desk's space, as today.** Review already opens
   there, on the satellite. So `land ask` takes a fresh snapshot and fetch
   itself, and refuses unless the fetched commit's tree is the tree the
   snapshot printed and its parent is home's trunk tip. The card pins that one
   tree. The chain compares the satellite's staged tree with it again before
   the commit and before the trunk push, and stops at `changed` when it
   differs or the satellite does not answer. Today the chain reads the desk's
   own worktree; a home worktree nobody edits would always pass. The cost: the
   satellite must stay up until the trunk push, through a CI wait of up to
   two hours, and the X1 is a laptop. The other way is review at home, in a
   second space with a second copy of the job.
6. **What a satellite holds.** The model logins (Claude plan, ChatGPT plan),
   because the desk's Pi runs there. It holds no forge credential, no 1Password
   and no desk secret. What it cannot do then:
   - autopilot, and repos that integrate through a PR;
   - verify-bercail's `github.sh`;
   - `gh` reads of private issues, PRs and CI logs, and private dependencies;
   - trail jobs (Entire's login);
   - Entire checkpoints of the desk's session, since the commit is made at home.
   So v1 takes beads jobs that land straight to the trunk and need no secret.
7. **Placement: Shep picks, per dispatch.** Dispatch takes a `machine`
   field, and Shep picks it by standing rules ("overflow to x1 when home warns
   No room"). Dispatch never picks a machine itself.
8. **Where machines come from:** the X1 now, at $0. After the spike, either a
   server Simon owns or exe.dev Personal at 8 vCPU / 16 GiB, $75 a month.
9. **Windows for Lesentiel** is its own decision, and v1 does not serve it,
   for two reasons: there is no Windows machine, and Lesentiel is an Entire
   repo whose jobs are trails, which choice 6 keeps home (bercail-30pow.12).

## Where machines come from

| | ThinkPad X1 | exe.dev VM | A server you buy |
|---|---|---|---|
| On the tailnet | yes: 2 to 4 ms direct from omarchy (`tailscale ping`, 2026-12-21) | through Tailscale WIF: a 5-minute token, no auth key on the VM | once added |
| Cost per month | $0 | Personal: $15 (2 vCPU / 4 GiB), $35 (4/8), $75 (8/16), $155 (16/32), $315 (32/64); 7-day trial | hardware, then power |
| Desks it holds (estimate) | 2 to 4 | 8/16: about 6 | depends |
| Up when | the lid is open; hc warns `stops at logout` without linger | always | always |
| Who else has root | nobody | exe.dev (KVM-isolated VM) | nobody |

omarchy-tp, a second Linux machine, is on the tailnet too, offline for 14
days. Prices are from exe.dev's pricing page on 2026-12-21. Windows is not in
the exe.dev pages read. The desk counts are estimates: a desk's Pi peaked at
416 to 473 MB in a turn (`docs/bstack.md:146`), so about three times that with
its builder and judge, 1 to 1.5 GiB, with 4 GiB kept free. The spike
measures them.

**Tailscale.** The Personal plan is free, with unlimited user devices and 50
tagged resources, for non-commercial use. Lesentiel has a customer, which may
move this tailnet to Standard, at $8 per user per month.

**Latency.** Inside the house the tailnet is direct, at 2 to 4 ms. An exe.dev
region near Simon would add tens of milliseconds (an estimate). A model turn
takes seconds, so neither matters for the desk itself. What could add up is
a dispatch that makes several `hc exec --on` calls, and the follower's
snapshot and fetch on each finish. The spike times both.

## Security

- **Home.** A satellite reaches nothing at home. Home opens every connection,
  over ssh: hc's line and git. With this pick, nothing at home listens for
  satellites.
- **Reverse sends.** hc lets another core that dials in make its terminals
  parents of terminals here, and hear from them (`hc schema`, `hello`). Home
  never makes a home terminal the parent of anything on a satellite: it uses
  `hc exec`, or a desk under the satellite's own Shell, as the desk mod does.
  No ssh agent is forwarded. The spike checks from the X1 that `hc ls`,
  `hc send` to a home address, and `hc exec --on` home each fail.
- **The rest of the tailnet.** This tailnet's policy, as applied on
  2026-11-27, has an allow-all grant (`*` to `*`) and one ssh rule, `check`
  mode to `autogroup:self`. Lesentiel's GLKVM, gateway and runner are on it.
  Tailscale grants only add access, so tagging a satellite restricts nothing
  while the allow-all stays. Keeping a satellite from dialing the tailnet
  means rewriting the shared policy, which changes access for every device.
  A tagged X1 also leaves `autogroup:self`. If it uses Tailscale SSH, home's
  ssh to it needs a rule of its own, not `check` mode, which asks for a
  browser login that an unattended hc line or `git fetch` cannot give; with
  OpenSSH, it needs a grant for port 22 from omarchy. Writing that policy is Simon's
  step, before the first satellite joins.
- **Its own disk.** It holds the repos it was sent, the model logins, and the
  desks' sessions. On exe.dev these sit on a vendor's VM. exe.dev keeps its
  integrations' secrets off the VM, but a Claude or ChatGPT plan login is a
  file Pi reads.
- **The guard stays on every desk.** The guard is a seatbelt, not a sandbox
  (bercail-ep39). That is why the credentials stay home: a satellite holds
  less to steal than omarchy does.

## The data

A remote job records one new fact, the machine: hc's permanent core id, and
the name it has now for display. The desk keeps its own address on that
machine (`t7`). bercail joins the two (`x1/t7`) only when it calls hc,
never in a file name. Without a machine, a job is a home job, so today's
records read as they do now. The fact goes into:

- the dispatch request (`"machine": "x1"`), the job's `owner` and `creation`;
- the desk event (`agent.machine`);
- home's own `handoffs.jsonl` line, written only when `land ask` builds the
  home worktree. Every reader of that file at home takes `path` as a folder
  here, and dispatch and the ready routine drop a line without one
  (`src/land.ts:515`, `src/shep/sources.ts:177`, `src/cleanup.ts:260`,
  `src/notify/lookups.ts:118`, `src/dispatch/history.ts:104`,
  `lib/routine/ready/common.sh:93`), and the guard and dispatch match its
  `desk` against home's own terminals (`guard.ts:4843`,
  `src/dispatch/owner.ts:339`). So its `path` is the home worktree, the
  satellite's worktree goes under `satellite_path`, and it has no `desk`. The
  next `land ask` replaces both the worktree and the line. A job with a
  machine always reads its history from the satellite, with `desk spawned`,
  and dispatch skips a home line that has `satellite_path`. The ready routine
  reads the job record's machine.

A job is `Gone`, and its checkout may be adopted, only when the same core id
answers and no desk of it is live.

A satellite keeps its own `handoffs.jsonl`, `desk-sessions/`, `retired.jsonl`
and policy trust. Home never reads them as files. It runs one seam, "run this
bercail command on the job's machine, read its JSON". With no machine, the
seam runs the command locally, so home jobs and remote jobs share one owner
check. A reply cut at hc's 8 MB limit (`truncated`) is an error. So is a
satellite whose bercail build id (`tree_build_id`, `lib/common.sh:221`) is
not home's: every trunk commit prints the same version, and the seam's
commands land on the trunk first. A build id of `dirty` or `unknown` on
either side is the same error. Home's reads `dirty` today, so slice 0
reinstalls home from a clean commit. The error names the fix: install both
from one commit, the satellite through the mirror. The commands it runs, new
and compiled, on Effect:

| On the job's machine | Does |
|---|---|
| `bercail desk verify <address> --issue <id> --json` | dispatch's owner check (`owner.ts` `verify`) |
| `bercail desk memory --json` | the free memory behind `No room:` |
| `bercail desk deliver <address>` (request on stdin) | writes a follow-up into that machine's `desk-follow-ups/` |
| `bercail desk snapshot <worktree> --json` | writes the staged tree as a commit on `refs/bercail/snapshot/<branch>`; prints its tree, the description, `validate.json` and new report lines |
| `bercail desk spawned <issue> --json` | the satellite's handoff lines for the job: dispatch's history for adoption, retirement and the retry of an UNKNOWN creation (`src/dispatch/history.ts:93`, `create.ts:52`) |
| `bercail desk prompt`, `desk answer`, `desk restore` | as today |
| `bercail cleanup --landed <commit> <worktree>` | cleanup that refuses unless the staged tree is the landed commit's tree, with nothing unstaged or untracked. That check is its pin: the chain calls it with no `guard decide`, since home's guard cannot read a satellite's worktree |

## The flow

Drawn by hand, not model-checked. The first chart is dispatch and events
across machines. The second is a remote desk's states.

```mermaid
sequenceDiagram
  participant S as Shep, home
  participant D as dispatch, home
  participant X as satellite bercail
  participant K as satellite desk
  participant F as follower, home
  S->>D: dispatch, machine x1
  D->>X: git push trunk to mirror (ssh)
  D->>X: job files (hc exec --on)
  D->>X: handoff-spawn (hc exec --on, timeout)
  X-->>D: spawn JSON: t7, sp
  D->>X: desk verify (hc exec --on)
  D->>D: job record with machine
  K->>K: bercail job show, then work
  K-->>F: hc events: x1/t7 done
  F->>X: desk snapshot (hc exec --on)
  F->>X: git fetch snapshot ref (ssh)
  F->>F: bd comment the new report
  F->>S: inbox event, agent.machine x1
  S->>X: land ask: snapshot, fetch
  S->>S: land card, chain from home
  S->>X: tree check before commit, push
  S->>X: cleanup --landed (hc exec --on)
```

```mermaid
stateDiagram-v2
  direction TB
  [*] --> Spawning
  Spawning --> Working: desk up
  Spawning --> Unknown: spawn timed out
  Unknown --> Spawning: retry request
  Working --> Blocked: guard prompt
  Blocked --> Working: answer on it
  Working --> Finished: done, fetched
  Finished --> Working: follow-up
  Working --> Unreachable: line down
  Unreachable --> Working: line back
  Unreachable --> Lost: Pi gone
  Lost --> Working: desk restore
  Lost --> Gone: no desk there
  Gone --> Spawning: adopt, same id
  Finished --> Landing: land card pick
  Landing --> Working: trunk or tree moved
  Landing --> Landed: trunk push
  Landed --> Working: tree moved there
  Landed --> Retired: cleanup --landed
  Retired --> [*]
```

- `[*] -> Spawning`: dispatch with `machine` pushes the trunk, writes the job
  files, and runs handoff-spawn there with `hc exec --on --timeout`. That call
  ends everything it started when time runs out, as `timeout` does here.
  hc's limit is 600 s, the same as `spawn_timeout`'s default, so there is no
  headroom; the spike drops the line mid-spawn to see what is left.
- `Spawning -> Working: desk up`: the spawn JSON names `t7`, and
  `desk verify` there passes. Dispatch writes the job record with the
  machine, and the desk reads its job with `bercail job show`.
- `Spawning -> Unknown: spawn timed out` and `Unknown -> Spawning: retry
  request`: as today, a retry of the same request finishes the creation, with
  its checks run on the satellite.
- `Working -> Blocked: guard prompt` and `Blocked -> Working: answer on it`:
  Shep reads the prompt and answers it through the seam.
- `Working -> Finished: done, fetched`: the follower gets `x1/t7` from
  `hc events`, runs `desk snapshot`, fetches the ref, and posts the new report
  with `bd comment`. Then Shep gets the event. The brief reads the diff from
  the fetched ref. The fetch has a timeout: a slow satellite must not hold up
  home desks' events, so the event goes out marked not fetched.
- `Finished -> Working: follow-up`: `bercail desk deliver` there. A review
  comment Simon pastes in the desk's space does the same.
- `Working -> Unreachable: line down`: hc shows the machine as not connected
  or `needs_login`. The board says so, and nothing is adopted.
- `Unreachable -> Working: line back`: the follower's snapshot reconciles, as
  after any follower gap.
- `Unreachable -> Lost: Pi gone`, `Lost -> Working: desk restore` and
  `Lost -> Gone: no desk there`: after a reboot or suspend, the desk's
  terminal came back as a kept shell; `desk restore` through the seam brings
  it back, else it is gone.
- `Gone -> Spawning: adopt, same id`: adoption in the recorded worktree, on
  the machine with the same core id. A checkout never moves between machines.
- `Finished -> Landing: land card pick`: `land ask` snapshots and fetches,
  checks that the fetched tree is the satellite's and its parent is home's
  trunk tip, and builds the home worktree. The card pins that one tree.
- `Landing -> Working: trunk or tree moved`: a moved trunk stops the chain at
  `behind`; home pushes the new trunk to the mirror, then sends a rebase
  follow-up. A moved satellite tree, or a satellite that does not answer,
  stops it at `changed`.
- `Landed -> Working: tree moved there`: the chain's cleanup step runs
  `cleanup --landed` on the satellite, which refuses, because the desk staged
  more after the trunk push. The chain ends `landed` with a warning, the job
  stays open as it does today when cleanup does not hold, and the new work is
  a new change.
- `Landing -> Landed: trunk push` and `Landed -> Retired: cleanup --landed`:
  today's chain, from home. In its cleanup step, the satellite's worktree goes
  first, then the home worktree, and only then does the close step run. Each
  machine writes its own `retired.jsonl`. `Retired -> [*]`: the job is
  closed.

A line can drop in any state, not only `Working`; the model check takes the
others. The tree check in the chain keeps what lands equal to what Simon
reviewed in the desk's space. The cleanup check keeps what the desk stages
after that. Slice 2 checks both with the statechart skill before anything
remote is built.

## Herdr core or bercail

| Need | Where | State |
|---|---|---|
| Terminals, exec and events on another machine; a machine's core id | Herdr | exists |
| Spaces on another machine in the window | Herdr | exists |
| A space made headless on another machine | Herdr | unverified: the spike tries it |
| Moving code | git over ssh | exists |
| The machine in records, the seam, its commands, snapshot and fetch | bercail | this plan |

No slice needs a change to the Herdr core. Anything the spike finds missing
goes to Herdr as an issue, not into a bercail workaround.

## Slices

Each slice is one desk and one staged change, in TypeScript on Effect under
`src/`. Each ends green. Each behavior change gets a test that fails without
it, with `hc` and `ssh` as stand-ins, never a real machine. bercail's land
chain is already compiled (`src/land*.ts`). So is cleanup (`src/cleanup*.ts`), which slice 7
changes. `handoff-spawn` is still bash, so slice 4 ports the part it changes
first, or makes the smallest bash change if Simon prefers to wait for its port.

0. **Spike on the X1, by hand.** Simon does the steps first: the tailnet
   policy, home reinstalled from a clean commit, the X1 added as an hc
   machine, bercail installed there from the same commit, and the model
   logins. The spike measures memory per desk, `hc exec --on` round
   trips, the remote event at home, a headless remote space, a line dropped
   mid-spawn, and the reverse-send checks. It also records what binds on
   omarchy (choice 2). The gate is this slice's report.
1. **The follower reads a remote desk right.** `agent.machine` in the event,
   and no local lookups for `m/t7`.
2. **Model check** of the second chart with the statechart skill. The rules:
   one desk per checkout; what lands is the satellite's staged tree at the
   trunk push, or the chain stopped; cleanup never deletes what the desk
   staged after it; the job's status as well as the desk's.
3. **The seam and the satellite commands:** `desk verify`, `desk memory`,
   `desk spawned`, the build id check, and `job show` and `job comment` for a
   beads job's files. Home jobs go through the same seam.
4. **Remote creation.** The `machine` field, the trunk push, the job files,
   handoff-spawn through `hc exec --on` with the job file as a third job kind
   (its `bd` steps, the open check and the handoff note, run at home), the
   desk prompt's line for it, and dispatch's history and the ready routine
   reading a remote job from the satellite and the job record.
5. **Bring it home.** `desk snapshot`, the follower's fetch with a timeout and
   `bd comment`, and the brief and queue reading the fetched ref.
6. **Land from home.** `land ask` snapshots and fetches, checks the tree and
   its parent, builds or replaces the home worktree, and writes home's
   handoff line, which the guard reads too (`guard.ts:4835`). The
   card pins the remote desk through `desk verify` and the one tree, which the
   chain compares with the satellite's staged tree before the commit and the
   trunk push. Its cleanup and close steps change as above. The card's pins
   live in `shep/pi/question-cli.ts` and `question-target.ts` as well as
   `src/`. This changes the land chain: Simon's LGTM before it lands.
7. **Cleanup on both machines.** `cleanup --landed` on the satellite, called
   by the chain's cleanup step through the seam with no `guard decide`: the
   land card covers it, and its tree check is the pin home's guard cannot
   take on another machine.
8. **Follow-ups and prompts.** `desk deliver`, `desk prompt`, `desk answer`
   and `desk restore` through the seam, and the trunk push before a rebase.
9. **Shep and docs.** Placement rules in SHEP.md. `docs/shep.md`,
   `docs/config.md` (its "Not yet" line), `lib/help.sh`, and a satellite setup
   checklist in `docs/install.md` with doctor lines on both sides.

Slice 0 waits on Simon's picks and his steps; the rest wait on slice 0's
gate.

## Issues

The epic is bercail-30pow. Simon's picks are bercail-30pow.1, and slices 0
to 9 are bercail-30pow.2 to bercail-30pow.11. Slices 1 and 2 wait on slice 0,
slice 3 on 2, each of 4 to 7 on the one before it, slice 5 also on 1, slice
8 on 4, and slice 9 on 7 and 8. Open questions:

- bercail-30pow.12: a Windows machine for Lesentiel, and a WSL satellite or
  native Windows desks.
- bercail-30pow.13: whether Lesentiel's commercial use moves the tailnet off
  Tailscale's free plan.
- bercail-30pow.14: model logins on an exe.dev VM, or its LLM integration.
- bercail-30pow.15: Pi Roam machines as satellites.
- bercail-mo1v1: `high_stakes` names `lib/land.sh`, but the land chain runs
  from `src/land*.ts`, so slice 6 would not be measured high-stakes.
