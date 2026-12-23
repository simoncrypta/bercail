# bercail's git forge: GitHub, Entire, or a thin forge on Cloudflare Artifacts

Status: paused by Simon on 2026-12-21. He will come back with a plan for CI
on a machine on the local network instead of Cloudflare. Nothing here is
decided.

Written 2026-12-21 against `baec8c6e` for bercail-1yjsg. Plan only: no account
was made, nothing was bought, nothing moved. bercail stays on GitHub while
Simon decides. Prices are list prices read on 2026-12-21.

Simon wants a git forge he can run on Cloudflare: fast, agentic first, solid,
simple, and as flexible for bercail as beads is. GitHub works, but it has been
unreliable this year and he has little trust in Microsoft. Cursor Origin (now
Grok) ties bercail to one vendor's tools, so it is out. He is unsure whether to
invest more in Entire's forge.

## Recommendation

Make Cloudflare Artifacts the lead option, and commit only to a shadow spike
now: copy bercail to Artifacts and run land CI there on each push event, next
to GitHub's run, for about a week. Nothing in the land chain changes. The
spike's numbers decide what comes next:

- **Standby CI**: GitHub Actions stays the land gate. When its run has not
  started or has no result after a set time, the land wait asks Cloudflare
  for the same commit and takes its Linux verdict instead. One land in ten
  keeps running on both to keep the standby honest. It costs about $15 to $25
  a month, and it is insurance against a day like November 9, when Actions
  failed while git still worked.
- **Primary CI**: the land wait reads only Cloudflare's result, for about $120
  to $185 a month (see [cost](#cost)).
- **Trunk of record on Artifacts**, later and only if GitHub keeps blocking
  lands: the trunk is pushed to Artifacts first and then mirrored to GitHub, so
  landing goes on while github.com is down.

Every next step needs three things from the spike: every Linux verdict agrees
with GitHub's, or each disagreement is explained; p90 wall time at or under
GitHub's 12.8 minutes; and a cost per run under $0.20 (the estimate is $0.11
to $0.17). It also needs a count, over the 30 days Shep keeps delivered
events (`shep/pi/inbox.ts:25`), of bercail's land waits that ended with no
result or took over 30 minutes, from the land commit's committer time to the
event, each matched against GitHub's status page. A wait gives up after 120
minutes, so a 52-minute Actions incident never shows as a timeout. Standby is
worth it once that count shows GitHub costing lands. Primary CI or a trunk
move needs it to show that often enough to be worth $1,450 to $2,200 a year.
In the 30 days before this plan, 1 of bercail's 665 land waits ended with no
CI result, and its note found no run at all and asked whether the branch was
pushed. 14 took over 30 minutes and 5 over 60, an upper bound, since a desk
may commit well before Shep pushes. None is matched to GitHub's status page
yet. Leaving Microsoft, whatever the count, is also a fair reason, and choice
1 lists it.

Why Artifacts: it is the only candidate that runs on Cloudflare, and it is the
part of a forge bercail cannot build itself, durable git hosting. bercail
already has the rest: tuicr for review, beads for issues, cards for decisions,
and the land chain for merging. Why not Entire: its server is closed for now,
its free pricing is not bercail's to keep, it needs a third CI vendor at about
twice Cloudflare's CI cost, and its docs show no way to read CI results for a
land ref that has no trail. GitHub alone keeps the 2026 record Simon named,
but the spike, not that record, decides whether bercail pays to leave.

## What bercail needs from a forge

Read from the code. Review (tuicr), issues (beads), decisions (cards) and
merging (the land chain or a direct push) are bercail's own, so they are not on
this list.

| Need | Where bercail uses it | On GitHub today |
|---|---|---|
| A git remote that desks, Shep and the land worker fetch from and push to, plus a read of one ref to see whether the trunk moved | `_land_remote` (`lib/land.sh:889`), the trunk push and its check (`lib/land.sh:1017-1045`) | `git push`, `git ls-remote` |
| A push that the remote refuses when its old value is stale, for the trunk push and the lease delete | `lib/land.sh:1018`, `1031-1036`, `1054-1055` | git's usual non-fast-forward and lease checks |
| CI on the exact commit, pushed to a land-only ref, `bercail-land/<branch>/<sha>` | `_land_full` (`lib/land.sh:46`), the chain's push step (`lib/land.sh:989`) | `ci.yml` runs on every branch push |
| A result for that commit, ref and workflow, read by a waiter | `_land_ci` (`lib/land.sh:468`), `_land_gate` (`lib/land.sh:900`), `src/landWait.ts`, Shep's background waits (`shep/pi/background.ts`) | `gh run list`, `gh api .../actions/runs` |
| The master push skipping the tests of a commit that already passed on its land ref | `.github/scripts/test-plan.sh:24` | `gh api .../actions/runs` |
| Linux runners for lint, Bats and Vitest in four shards, with master's full history and the release tags | `.github/workflows/ci.yml` (`fetch-depth: 0` for the plan's diff and `desk_upgrade.bats`) | `ubuntu-latest`, free on a public repo |
| A Windows runner for the compiled bercail's Vitest, in the land gate whenever the plan holds one of its files | `ci.yml` `windows` job (it ran on 151 of the 160 land runs below) | `windows-latest` |
| macOS runners to build and sign releases | `release.yml` | `macos-latest`, `macos-15-intel` |
| Trunk protection: who can move master, and how | the `main` ruleset (no deletion, no force push, linear history); the guard's push rules (`bstack/pi/extensions/guard.ts`) | today any push as Simon can move master; the guard is a seatbelt, not a gate |
| Whether a repo is private, for an unanswered card's default | `repoOfUrl` and `privateRepo` (`guard.ts:6827`, `6843`), `landDeleteDefault` (`guard.ts:6920`) | `gh repo view --json visibility` |
| Releases and the install path | `release.yml`; `install.sh:20`; `lib/common.sh:259`; `site/github.ts:18` (bercail.dev); mise's `packslip:github.com/...` | GitHub Releases, `/releases/latest` |
| A full suite from a desk, outside land | `.agents/skills/verify-bercail/github.sh` (`bercail-verify/<branch>/<sha>`) | `ci.yml` on that ref |
| The dependency tracker's issues | `lib/routine/deps.sh:48`, `deps.yml` | `gh issue list` |
| PRs, for repos whose policy says so (not bercail's own) | `lib/describe.sh`, `lib/review.sh` (review-pr), `src/reviewStack.ts`, autopilot | `gh pr`, `gh stack` |
| Public read: anyone clones and browses bercail | the README, the curl install | a public repo |

The suite needs no real `hc` or Pi: its tests use stand-ins, and the live
proofs run only locally (`tests/run.sh --live`). So any CI candidate needs
only Linux with the pinned tools, plus Windows for the compiled bercail.

The main workflow needs the remote, exact-commit CI and its result, the
runners and trunk protection: Shep lands a desk's change with CI on the exact
commit and a trunk push. Collaborators need public read. The rest can stay on
GitHub for a long time.

## Today's numbers

- **CI volume** (`gh run list` on `ci.yml`, the 300 runs from 2026-12-17
  08:56 to 2026-12-21 23:56 UTC): 160 ran on `bercail-land/` refs, so about
  35 land CI runs a day or 1,000 a month. Of those 160, 141 passed, 17 failed
  and 2 were cancelled. Wall time was 8.4 minutes at the median and 12.8 at
  p90. Across the 160, a run used 25.7 Linux job-minutes on average (the
  `check` job and, on most runs, four shards).
- **CI cost:** $0. Standard runners are free on a public repo, and this one is
  public (15 MB on GitHub).
- **Land waits with no result:** 1 of bercail's 665 in the 30 days before
  this plan (above).
- **GitHub's 2026 record:** GitHub reported 52 incidents from January to
  September, against 22 in the same months of 2025, and 157 hours of
  incidents against 96 ([summary of GitHub's availability
  reports](https://theuptimereport.com/github-outages/)). On August 17 an
  outage took github.com, Actions and the API down for 7 hours 47 minutes
  ([GitHub](https://github.blog/news-insights/company-news/the-august-17-outage-and-the-work-ahead/)).
  On November 9 Actions failed or stalled up to 65% of workflow runs for about
  52 minutes, and runs kept holding their concurrency groups after it ended
  ([November report](https://github.blog/news-insights/company-news/github-availability-report-november-2026/)).
  The move to Azure is still going on: the last database, the one behind Git
  storage, moves in January.

## The candidates

### GitHub as is

Everything above works today, and none of it needs building. What Simon pays
for is reliability and trust: an Actions outage stops every land, and a
github.com outage stops trunk pushes, releases and installs. Lock-in is
moderate. Git leaves cleanly, but `ci.yml`, the release workflow, the URLs in
the install path and the run readers in the waiter are all GitHub's.

### Entire

A hosted forge (launched 2026-10-26) on EntireDB, cells in several regions,
free for hosting, trails, session storage and memory. Review agents use
prepaid credit ([pricing](https://entire.com/pricing)). bercail already has
an `entire` git backend, and lesentiel uses it with trails, gates and Brain.

- **Git and trunk protection:** strong. A native repo has [branch
  rules](https://docs.entire.com/guides/repositories/branch-rules): "block
  force pushes", which still takes a direct push, or "server-side merge
  only", which lets only trail merges move the trunk. A gittuf Reference
  State Log records each ref change. Service accounts give a CI job or a
  machine its own scoped identity.
- **CI:** Entire runs none. A [CI
  plugin](https://docs.entire.com/guides/ci/overview) (Depot, Buildkite,
  Dagger, RWX) runs it and reports to the trail's gates. Depot runs GitHub
  Actions syntax, so `ci.yml` would port nearly as it is. A direct push to a
  land ref has no trail, and the docs show no other way to read its result.
- **Landing:** bercail already lands trails in Entire repos (`bercail job
  merge`), with [known gaps](../entire.md#repos-hosted-on-entire-git--entire):
  `entire trail merge` takes no expected head (`docs/shep.md:641`), autopilot
  does not watch a trail, and review-pr refuses an Entire branch. Closing the
  first is Entire's to do.
- **Mirror mode** does not fix GitHub's reliability for landing: "A push to a
  mirror stores the objects in the cell, forwards the push to GitHub, and
  updates the local refs only if GitHub accepts the push"
  ([EntireDB](https://entire.com/blog/a-git-forge-without-a-center)). It
  speeds up clones and keeps reads up during an outage. Only
  `entire/unmirrored/` branches skip GitHub.
- **Exit:** git and checkpoints (git refs) leave cleanly. Trails, findings and
  gates are reachable through the API and the MCP server. EntireDB is closed
  for now ("We will open source EntireDB in the coming months"), and
  `git-sync` is open source. The company, founded in February 2026 on venture
  capital, could reprice free hosting, and bercail has no say in that.

### Cloudflare Artifacts as a thin forge

[Artifacts](https://developers.cloudflare.com/artifacts/) became generally
available on 2026-12-10. It is git storage on Workers and Durable Objects,
replicated across data centers. It is a primitive, not a forge.

- **Git:** a standard smart-HTTP remote
  (`https://<account>.artifacts.cloudflare.net/git/<namespace>/<repo>.git`).
  Push uses protocol v1 only. A repo can be created by importing a public
  HTTPS remote, which works for bercail.
- **Access:** tokens are scoped to one repo, either `read` or `write`, and
  last from 60 seconds to a year. There are no branch rules: a write token
  can push any ref. The docs do not say whether it can force-push or delete
  one, and the spike checks it. There is no anonymous read: every clone needs
  a token, so a public face needs GitHub as a mirror, or a Worker that serves
  reads.
- **Events and CI:** a push emits `cf.artifacts.repo.pushed` with `ref`,
  `before` and `after`. A trigger on that event starts a Workflow, which runs
  steps through [`@cloudflare/ci`](https://developers.cloudflare.com/artifacts/guides/build-and-deploy-on-push/)
  in Linux containers (largest type `standard-4`: 4 vCPU, 12 GiB). Installs
  are cached as sandbox snapshots, which are in beta. There are no Windows or
  macOS containers.
- **Limits** that matter: 64 MiB per push, 1 GB per repo, and 2,000 git
  requests per 10 seconds per repo. bercail is 15 MB.
- **Exit:** plain git, plus a second copy on GitHub. The CI pipeline is
  TypeScript tied to Cloudflare, but each step is `tests/run.sh`, so it
  ports. The status record is bercail's own.
- **Reliability:** too new to have a record of its own. Cloudflare is not
  outage-free: on 2025-11-18 its core proxy failed for about six hours, and
  Workers KV, Access and dashboard login went with it
  ([postmortem](https://blog.cloudflare.com/18-november-2025-outage/)).

#### What bercail would build and keep

1. **Two repos per project.** `bercail-land` takes land refs; desks and remote
   machines get short-lived write tokens for it. `bercail` holds master and
   the tags; desks get read tokens, and only the land worker holds a write
   token. A machine that never holds that token cannot move the trunk, which
   is what remote desks need (bercail-4yg2e). On omarchy it is weaker: the
   land worker runs as Simon, like every local desk, so a desk that reads the
   token can push. Only a trunk push made by a Worker that reads the status
   record keeps the token off every machine (an option in bercail-74xyx).
2. **A git credential helper** that serves the token from 1Password or a 0600
   file. A token never goes in argv or a remote URL, which rules out the
   docs' own `git -c http.extraHeader=...` example (the repo's secrets rule).
3. **Token minting and rotation** for desks, remote machines and the land
   worker (bercail-74xyx).
4. **The CI Worker:** a Workflow on `pushed` for `bercail-land`, a container
   image with the pinned tools (Node, mise tools, `bd`, shellcheck), then the
   plan in `tests/plan.sh` and four shards. The plan diffs the candidate
   against its base, so whoever pushes a candidate pushes the land's base
   beside it (`bercail-base/<sha>`), which also keeps each push thin. The run
   fetches the release tags from `bercail` with a read token, for
   `desk_upgrade.bats`. Until the trunk moves, whoever pushes GitHub's master
   pushes `bercail`'s too.
5. **A CI status record** keyed by repo, commit, ref and workflow, in D1 or a
   Durable Object, read through a Worker endpoint. The land wait
   (`_land_ci`, `_land_gate`, `src/landWait.ts`) and Shep's background waits
   read it beside GitHub's runs. `test-plan.sh`'s master skip does not: a
   commit that passed only on Cloudflare gets the full suite on master. This
   is the part that replaces GitHub's Checks, and the part bercail keeps
   longest.
6. **The guard:** the Artifacts URL shape in `repoOfUrl`, privacy (no
   anonymous read, but the guard still has to confirm the account and
   namespace), and land ref deletes on `bercail-land`.
7. **The GitHub mirror**, only with a trunk move: after the trunk push, the
   land worker pushes the same commit to GitHub's master. GitHub's master then
   takes pushes only from the mirror's identity, or one push from anywhere
   else makes every later mirror push fail. A late mirror push does not hold
   the land. The next land's mirror push carries it, since it pushes the
   trunk's tip, and doctor warns when GitHub's master is behind or has moved
   apart. Tags go to GitHub too, so `release.yml` keeps building and signing
   releases.

Windows stays on GitHub Actions in every stage. A land that standby or
primary CI passes on Cloudflare is gated on Linux only. Its Windows tests then
run after the land, in the full suite GitHub runs on the master push of a
commit with no green land run (`test-plan.sh:22-28`). Two things there are to
build: nothing reads master's push run for Shep today, and a newer master push
cancels the older run (`ci.yml` concurrency), so a watcher has to rerun a
cancelled one. The verdict that landed it counts: a later red on master
reaches Shep through that watcher, and its fix lands as a new change. The
other way, a land waits on GitHub for its
Windows job, which brings back the dependency the move was for. That choice
blocks primary CI (bercail-55sgg).

## Compared

| | GitHub as is | Entire | Artifacts thin forge |
|---|---|---|---|
| Reliability | poor in 2026 and getting worse; one vendor for git, CI and releases | young; regional cells; a mirror still pushes through GitHub | new; on Cloudflare's network, which had a 6-hour outage in 2025; GitHub stays a second copy and the Windows runner |
| Exit path | git yes; CI, releases and run readers are GitHub's | git and checkpoints yes; trails via the API; server closed for now | git yes; the CI pipeline is Cloudflare's code; the status record is bercail's |
| Speed for agents | slowest pushes by Entire's benchmark (4.7 a second), which five desks do not feel; its run search can lag a finished run for hours (`lib/land.sh:605-617`) | fastest pushes by its own benchmark (418 a second) | unmeasured; the spike measures it from omarchy |
| CI for the suite | built; free Linux, Windows and macOS runners | a vendor such as Depot; Linux and macOS | Linux only; Windows and macOS stay on GitHub |
| Cost (list) | $0 | $0 hosting, plus about $315 a month for Depot CI | standby about $15 to $25 a month; primary about $120 to $185 |
| Security | today's ruleset blocks force push, not a direct push from any desk | branch rules, server-side merge only, service accounts, the gittuf log | per-repo tokens, no branch rules; the two-repo split keeps the trunk token off remote machines |
| What bercail builds | nothing | a CI vendor, a waiter source for land refs | items 1 to 6 above, and 7 with a trunk move |

### Cost

At today's volume, about 1,000 land runs a month at 25.7 job-minutes each, or
about 25,700 job-minutes on 4 vCPUs:

- **Cloudflare, primary CI:** Workers Paid is $5 a month. A `standard-4`
  container costs $0.0018 a minute for its 12 GiB of memory, plus up to
  $0.0048 for 4 busy vCPUs (CPU is billed only while busy), plus about
  $0.0001 for disk
  ([Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/)).
  With half the vCPUs busy that is $0.0043 a job-minute, and with all of them
  $0.0067, so about $110 to $175 a month. Artifacts includes 10,000
  operations, then charges $0.15 per 1,000
  ([Artifacts pricing](https://developers.cloudflare.com/artifacts/platform/pricing/)).
  Landing alone makes about 7,000 a month (a push, up to five clones and a
  trunk push each), and with desks' fetches, 50,000 a month would cost $6.
  Storage stays inside the free 1 GB. In all, about $120 to $185 a month.
  Those job-minutes are what five GitHub jobs use with their setup. A
  cached snapshot and per-10 ms billing should cut it, and the spike measures
  by how much.
- **Cloudflare, standby CI:** the $5 plan, a shadow sample of one land in ten
  (about $11 to $17), and the rare land GitHub cannot answer.
- **Depot**, for Entire: $0.00005 a second per vCPU, so $0.012 a minute on 4
  vCPUs: about $295 a month after the included minutes, plus $20 for the
  Developer plan
  ([pricing](https://depot.dev/pricing)).
- **GitHub:** $0 while bercail is public. Its larger runners need an
  organization and are billed even on a public repo
  ([pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)).

## Fit with the roadmap

- **Several Herdr machines** (bercail-4yg2e): a remote desk clones and pushes.
  On Artifacts, each machine gets a read token for `bercail` and a write token
  for `bercail-land` that it can lose without risk to the trunk. Revoking one
  is a single API call, and `token.created` and `token.revoked` events give
  an audit trail. Entire's service accounts do the same job. On GitHub, a
  machine's token with write access can push master under today's ruleset.
- **bercail share** (bercail-eczqf, Pi Roam): showing a landed diff to someone
  not on GitHub needs a read token and a page, which the Artifacts SDK's Kumo
  component renders. Not needed while GitHub stays the public mirror.

## Land flow with the trunk on Artifacts

Drawn by hand, not model-checked. It is the land chain of `lib/land.sh:930`
with its CI read and trunk push moved. The guard cards, the lock, the second
CI read under the lock and the cleanup stay as they are. The chain's other
stops (`changed`, `refused`, `push-failed`, `unknown`) are left out. It is
not the standby flow, which keeps today's chain on GitHub and pushes to
`bercail-land` for one land in ten and for each land GitHub has no answer
for.

```mermaid
stateDiagram-v2
  direction TB
  [*] --> Picked
  Picked --> Committed: commit pinned tree
  Committed --> Candidate: push land ref
  Candidate --> Running: pushed event
  Running --> Failed: a step fails
  Running --> TimedOut: no result
  Running --> Green: status green
  Green --> Behind: trunk moved
  Green --> OnTrunk: push trunk
  OnTrunk --> Landed: clean up, close
  Landed --> Mirrored: push to GitHub
  Landed --> MirrorLate: GitHub down
  MirrorLate --> Mirrored: next land
  Failed --> [*]
  TimedOut --> [*]
  Behind --> [*]
  Mirrored --> [*]
```

- `Picked -> Committed: commit pinned tree`: Simon's pick on the land card
  starts the worker, which commits the pinned tree with its pinned text
  (`lib/land.sh:967`, unchanged).
- `Committed -> Candidate: push land ref`: the worker pushes the commit to
  `bercail-land/<branch>/<sha>` on the `bercail-land` repo (today on GitHub,
  `lib/land.sh:989`).
- `Candidate -> Running: pushed event`: Artifacts emits `pushed`. The
  Workflow checks out `after`, plans it against `bercail-base/<sha>`, fetches
  the tags, and runs the shards.
- `Running -> Failed: a step fails`: the Workflow writes a failed status, and
  the wait stops with `ci-failed` (today `lib/land.sh:1005`).
- `Running -> TimedOut: no result`: no status within `BERCAIL_LAND_TIMEOUT`,
  and the wait stops with `ci-timeout`.
- `Running -> Green: status green`: the status record says every required
  step passed on that commit and ref.
- `Green -> Behind: trunk moved`: under the lock, the trunk on `bercail` is no
  longer the card's base (today `lib/land.sh:1022-1023`).
- `Green -> OnTrunk: push trunk`: the worker, holding the `bercail` write
  token, pushes the commit to master, then reads it back.
- `OnTrunk -> Landed: clean up, close`: delete the land ref, retire the desk,
  sync the main checkout, close the job (today `lib/land.sh:1047-1103`).
- `Landed -> Mirrored: push to GitHub`: the same commit goes to GitHub's
  master, so the public face and `release.yml` follow.
- `Landed -> MirrorLate: GitHub down` and `MirrorLate -> Mirrored: next land`:
  the land is already done. The next land's mirror push carries the trunk's
  tip, and doctor shows a mirror that stays behind.

The chain rests on two reads this flow keeps: CI is green on the exact commit
and ref, and the trunk is still the base at push time, under the lock. Neither
changes shape, so there is nothing new to model check. The mirror stays
one-way only while GitHub's master takes no other pusher (item 7).

## The spike

bercail-gofs4. What it proves: that Cloudflare can run bercail's land CI on
the exact commit with the same Linux verdicts as GitHub, in the same time or
less, at a known cost, without a token reaching argv or a log.

- Make one Artifacts namespace (its jurisdiction is fixed at creation) with
  `bercail`, imported from GitHub, and `bercail-land`.
- A Worker with a Workflow on `pushed` for `bercail-land/` refs only: the
  container image, the tags fetched from `bercail`, `tests/plan.sh` against
  `bercail-base/<sha>`, four shards, and a status row per run.
- Shadow mode: when Shep pushes a land ref to GitHub, a script outside the
  land chain pushes the same commit and its base (GitHub's master at that
  moment, as `bercail-base/<sha>`) to `bercail-land` in one push, so the run
  plans the same tests GitHub's did. With no base, the plan would run
  everything and look like a slow run, not an error. The script also keeps `bercail` at GitHub's
  master and tags. GitHub stays the source of every decision.
- Measure, over at least 50 land commits: whether the Linux verdicts agree (a
  disagreement is a bug or a flake to explain), wall time against GitHub's
  p90 of 12.8 minutes, billed cost per run, clone and push latency from
  omarchy, and cold starts.
- Check: whether a write token can force-push and delete refs, that a push
  with a stale old value is refused, whether a `bercail-land` token can reach
  `bercail` (it should not), and that the credential helper keeps every token
  out of argv, `ps` and the Workflow's logs.
- Count, from Shep's land events over 30 days, bercail's land waits that
  ended with no CI result or took over 30 minutes from commit to event, and
  match each against GitHub's status page.
- It needs Workers Paid ($5 a month) and capped container use: one week at
  today's volume, about 6,400 job-minutes, is $28 to $43. Simon's OK comes
  first.

## Simon's choices

1. **The lead option**, one of four:
   - Artifacts, with the spike's numbers and the outage count deciding each
     next step (recommended).
   - Artifacts on principle: leaving Microsoft is worth the money whatever
     the count, so the go/no-go weighs verdicts, speed and cost only.
   - Entire native with Depot: less to build, free hosting, trails.
   - GitHub as is.

   Under any of them, Entire stays for capture and for lesentiel.
2. **The spike's spend**, with Artifacts: Workers Paid ($5 a month) plus $28
   to $43 of capped container use for a week. Yes or no.
3. **The jurisdiction** of the Artifacts namespace, with Artifacts:
   unrestricted, EU or US. It cannot change later. I'd pick unrestricted:
   bercail is public code.

## Open questions

Each depends on the spike.

- bercail-55sgg: where Windows and macOS CI runs if GitHub Actions stops
  gating lands. Blocks primary CI.
- bercail-74xyx: who mints and holds Artifacts tokens: the Cloudflare API
  token in 1Password, a minting Worker behind Cloudflare Access, or a Worker
  that makes the trunk push itself; TTLs, rotation and revocation. Blocks
  primary CI.
- bercail-11npi: where releases and the install path live if the trunk moves:
  GitHub Releases stay (the default here), or archives move to R2 behind
  bercail.dev. Blocks a trunk move.
