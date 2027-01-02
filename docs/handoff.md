# handoff

Handoff is parallel, not a chat fork: one beads issue per job, run headless or in a sibling worktree with its own desk.

The job lives in a [beads](https://beads.gascity.com/) issue. [Shep](shep.md), bercail's orchestrator, creates the issue (`bd create`), then uses [`shep task dispatch`](shep.md#dispatch) to resolve the original owner before a first visible handoff. Other callers can run the raw create-only `handoff-spawn` with the issue id and a stage. `--stage` and `--issue` are both required; bercail has no default stage and no fallthrough. Stages are `bstack` and `autopilot`. Both run Pi.

| Stage | Binary | Headless argv (the last word is the prompt) |
|-------|--------|-----------------------------------------------|
| `bstack` | pi | `pi -p --mode json --session-id <uuid> …` on the lead profile (asks are rejected: no push or merge; a commit runs with a guard warning) |
| `autopilot` | pi | the same argv with `BERCAIL_ROLE=autopilot` (commits and pushes a PR's fixes); with `--branch`, a desk on the PR's existing branch |

```bash
bd create "Fix the login timeout" --description "..."     # Shep writes the issue
~/.agents/skills/handoff/scripts/handoff-spawn --info      # facts as JSON, incl. beads

# headless: nothing opens in the Herdr app; result is <worktree>/.bercail/handoff-result.json
~/.agents/skills/handoff/scripts/handoff-spawn --stage bstack --issue ID --worktree PATH [--dry-run]
~/.agents/skills/handoff/scripts/handoff-spawn --stage bstack --issue ID --worktree PATH --resume SESSION
~/.agents/skills/handoff/scripts/handoff-spawn --stage autopilot --issue ID --worktree PATH

# sibling worktree with its own space; the desk runs Pi's lead
~/.agents/skills/handoff/scripts/handoff-spawn --branch NAME --stage bstack --issue ID [--dirty|--clean] [--space ID] [--base BRANCH]

# a desk on a branch origin already has (a PR's head), checked out at the fetched head
~/.agents/skills/handoff/scripts/handoff-spawn --branch NAME --existing-branch --stage bstack|autopilot --target pr:N --issue ID

# either, on another Pi model than the lead's
~/.agents/skills/handoff/scripts/handoff-spawn ... --model claude-bridge/claude-fable-5-2:high
```

Without `--base`, the desk branch is cut from the current base: handoff-spawn fetches origin's default branch first and starts from it when the local one is behind, so a desk never starts on a base that has moved. A local default branch with commits origin lacks stays the base, and so does main's HEAD for `--dirty`, since the copy is a patch on it. A failed fetch warns and uses the local branch. For a new branch the spawn JSON and `handoffs.jsonl` record the starting commit as both `base` and `cut`, without a `parent`. Reopening a kept branch doesn't record a new cut.

`--base BRANCH` cuts the desk branch from BRANCH instead of the default branch, so a dependent issue's desk stacks on its parent's branch. The [git backend](#git-backend) registers that parent with `gh stack`, `gt track`, or `origin stack track`. Only a local branch is a parent (`refs/heads/x` counts as `x`). A commit, a tag, or a remote ref such as `origin/master` is only where the branch starts: `gh stack` and `origin` record nothing, and `gt` tracks the branch on trunk, as it does without `--base`. It works only with `--branch`. With `--base`, the spawn JSON and `handoffs.jsonl` line keep `base` as given, `cut` (the commit the new branch starts at) and, for a local branch, `parent` (the resolved name, even for `--base HEAD`). Where the policy says `integrate = "direct"`, `bercail land` refuses such a desk until the trunk holds the parent's work at `cut`, when the job has no [dispatch stack record](shep.md#dispatch). For a line from before `cut` was kept, it takes the branch's `Created from` reflog entry when that is from a second before the line's `at`, and refuses when there is none: expired, a line with no `at`, or a branch made again since, even in the same second. Such a line does not say what a bare base name was, so land checks any base but the trunk, `refs/tags/…`, `refs/remotes/…` or a full commit id: an old desk cut from a tag the trunk lacks is refused, and needs a desk on a branch cut from the trunk. `--branch` needs bstack's Pi lead profile, which `bercail update` writes.

**An existing branch.** `--existing-branch` starts the desk on a branch that is cut already. From dispatch, for any target but `pr:N`, that is the job's own local branch if `bercail cleanup` kept it (otherwise dispatch cuts a fresh branch): `wt switch NAME` checks it out as it is, with no fetch. With `--target pr:N` it is a branch origin already has, an open PR's head: it fetches `origin/NAME` and runs `wt switch NAME`, never `--create`. A local branch that is behind origin's is fast-forwarded first, so the desk never starts on a stale local ref. A local branch with commits origin lacks, or one checked out in another worktree, is refused, and nothing is created. It takes no `--base` and does no stack tracking: the branch already has its place. Stage `autopilot` with `--branch` needs `--target pr:N` and `--existing-branch`: it starts an autopilot desk, `bercail-desk-agent --role autopilot`, which runs Pi's lead with `BERCAIL_ROLE=autopilot` and bstack's autopilot prompt, so the guard lets it commit and push that PR's branch. A `bercail desk restore` brings it back as a plain lead. Without `--branch`, autopilot runs headless on `--worktree`, the PR's checkout.

**Model.** `--model PROVIDER/MODEL[:thinking]` runs one agent, desk or headless, on that Pi model. Only the lead's `--model` changes; its extensions, guard, prompts, skills, and instructions stay. A desk gets it as `bercail-desk-agent --model`, which swaps the model in the lead's argv. A `:thinking` suffix (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) is kept as given; without one, the lead's level is added (`claude-bridge/claude-fable-5-2` becomes `claude-bridge/claude-fable-5-2:high` on a `:high` lead). Before anything starts, bercail runs `pi --offline --list-models` with the lead's extensions, since one of them can add the provider, and refuses a model Pi does not list, before any worktree, comment, or result file. A desk on another model is labelled `bercail.model=<model>`, and its spawn JSON and `handoffs.jsonl` line carry `model`, so `bercail shep brief` and `bercail shep board` show it. Its desk record keeps the swapped `--model`, so [`bercail desk restore`](config.md#desks-after-a-reboot) brings it back on the same model. To move a live desk to another model later, use [`bercail desk model`](config.md#a-desks-model). The builder, judge, and autopilot roles it starts keep their own models (`bercail bstack status`).

**Prompt.** One line pointing at the issue: ``Your job is beads issue <id>: <title>. Run `bd show <id>` (read its comments too) and do the work it describes.`` The title is the issue's, truncated to 60 characters. When bd has none, the sentence keeps the id only: ``Your job is beads issue <id>. Run `bd show <id>` (read its comments too) and do the work it describes.``

**Context.** Before it starts the agent, bercail adds a `bd comment` to the issue with the worktree and, headless, the result file and session id. A worktree's `.beads/redirect` points `bd` at the main checkout's database, so every comment lands in one store.

**Result.** A headless run leaves its CLI log in `<worktree>/.bercail/start.log` and `{status: ready|blocked|failed, summary, session_id}`, plus `issue` and, when known, `issue_title`, and an optional `verification` array of `{kind: test|verify-skill, command, exit_code, evidence}` from `/validate` (a malformed array is dropped; the rest of the result stands). A plan usage limit also sets `reason` to `usage-limit`. Provider failures expose a typed `provider_error.reason` (see [provider stops](bstack.md#provider-stops-and-incomplete-reviews)), with role, phase, candidate, episode/attempt identity and sanitized evidence references where available. A safety block sets `status: blocked`, `reason: provider_safety_block` and `completion: incomplete`, even when the agent wrote `ready` before its review stopped. Prior verification entries remain evidence for their original candidates, not approval of the unfinished judge. Notifications retain this reason data for the owning job. The runner does not switch or rerun; on a usage limit the loaded Pi profile pauses until the reset (the judge, and a role on Opus while Opus alone is limited, move to Fable), and a safety block never pauses or switches. Read that file, not terminal output. `--resume SESSION` continues the same Pi session (`pi --session-id`). The id is a uuid. `session_id` is the uuid bercail passed, or the session header's id when Pi reports a different one.

Before replacing a prior result or `start.log`, the runner moves it into `.bercail/handoff-history/`. A blocked provider result links the old result as `prior_result`; its earlier status is history, not current approval.

**Blocked, not switched.** Headless, if `pi`, `bd`, or the issue is missing, the result is `blocked` and nothing starts. Provider classification also requires the deployed helper and Node.js with built-in TypeScript support (22.19 or newer recommended). The runner checks the actual runtime before starting Pi; a missing or incompatible one blocks with a fix. So does a `bercail` that is not on `PATH` or cannot run `bercail job log`, which reads the run's session, outcome and plan limit from `start.log`; if any read of `start.log` fails after the run, the result is `failed`. With `--branch`, a missing lead profile makes `handoff-spawn` exit 1 before it makes a worktree. Bercail never falls through to another stage.

**Dry run.** `--dry-run` prints the exact argv even when `pi` is not installed, and does not check `--model`. A missing lead profile fails the dry run and writes no result.

Each `--branch` spawn appends one line to `${XDG_STATE_HOME:-~/.local/state}/bercail/handoffs.jsonl`: the spawn JSON, plus `v` (the record's version, `1`) and `at` (when, UTC). Records written before v1 have neither. Headless runs are not logged there. Follow a `--branch` desk through [Shep's desk events](shep.md#desk-events) or with `hc wait <desk>`; `desk`, `space`, and, when known, `issue_title` (and `base` and `model`, when set) are in the spawn JSON.

Raw visible creation refuses a prior handoff for this repo/issue/target and a
desk already occupying the resolved space. `--target pr:N|task:ID` records the
logical target; deliberate parallel exploration uses a separate issue and
`--fork-reason`. `--adopt-reason TEXT`, passed only by
[dispatch](shep.md#dispatch) once it has found
the original desk gone, skips step 2 and the dirty copy and stack tracking. It starts the desk,
with a new session, in the existing worktree of `--branch`, and puts TEXT in
the issue comment and the `handoffs.jsonl` line. When that worktree has staged
changes, the comment and the desk's prompt tell it to name them in its first
report and leave them staged unless the person asks. `--adopt-session FILE`,
the gone desk's Pi session, puts it in the prompt while it is readable: read its
tail first, and say in the first report what it found. `--reuse-worktree`, also from
dispatch only, finishes a creation that stopped before its desk: it starts the
desk in the existing clean worktree of `--branch`, with no dirty copy, and no
stack tracking on a PR's branch. For a stacked beads task, dispatch passes the
original branch, commit and parent issue (`--base`, `--base-head` and
`--base-task`). The retry checks local refs and the parent's recorded landing.
If the parent still points to the pin and hasn't landed, the retry tries to
restore missing tracking without moving the child. It keeps the partial
handoff's `cut` even when that commit is newer than the tracking pin. If setup
stopped before the handoff, the branch's creation entry supplies the cut.
Without either, the retry names the parent but no cut, so direct land stops.
Older retries could write the pin as the cut. When they match on a successful
handoff, land checks Git's branch creation entry. If it expired or doesn't
predate the handoff, land needs the parent issue's landing record instead.
If the parent moved, landed or disappeared, the desk starts with a warning
and no new link.
The retry goes past the partial line only while that
line's space is closed or holds only shells at their own prompt; the one space
still open gets the desk, never another. `--released ID` (dispatch only,
repeatable) names an issue closed with `bd supersede ID --with` this one, so its
`handoffs.jsonl` lines no longer hold the target. A repository/common-Git lock serializes reservations. The pinned
startup session is included in the result. `ok:true` requires a started agent,
space and desk. Partial creation reports nonzero with available facts; inspect
those facts, never retry into a replacement by hand. Background Sheps
cannot dispatch coding; Shep cannot bypass its original-owner dispatcher.

## What a `--branch` spawn does

For changing `handoff-spawn`; agents follow the [handoff skill](../skills/handoff/SKILL.md) and do not assemble these steps.

1. A space on the main checkout, when no space sits there: one made on that folder (on any machine), or one whose first terminal is there now. It is a plain shell named as `wts` names it (`<Branch>_<Repo>`), with no desk, and the person's shown space stays. The bercail-spaces mod nests the desk's space under it; when several spaces are there, under the one made on that folder. With no window here, see [No window on this machine](#no-window-on-this-machine).
2. `wt switch --create <branch> --no-cd --no-hooks` (`--base` when given), so no worktrunk hook runs and the space comes from step 6 alone. The path comes from `git worktree list`. Then the spawn runs what worktrunk's `pre-start` did, in order, before any space. First, a project `pre-start` hook that `wt config approvals list` shows unapproved in the new checkout stops the spawn. The spawn removes that checkout, and then the branch if it made it, and names whatever it could not remove. A wt with no JSON there (0.67) cannot say, and the hook fails later instead. Second, `wt step copy-ignored`. The spawn lists the untracked files and folders under `.beads/` and `.bercail/` before and after it, and removes the ones the copy added, whatever either checkout's config or ignore rules say. Third, when the approvals list, read again after the copy (which can bring an ignored `.config/wt.toml`), shows a project `pre-start` hook, `wt hook pre-start --foreground project:`, given `--var base=` and `--var base_worktree_path=` as `wt switch --create` sets them. `--base=` would also land in `{{ args }}`. A repo with none skips it: wt before 0.84.0 fails a `project:` run that finds no project hook while a user one is configured. A failed copy or hook stops the spawn before any space or desk, and its message gives the exact command that reruns it. Step 1 runs after this.
3. The dirty copy, when the main checkout is dirty or `--dirty` is given, and not with `--clean`: `git -C main diff HEAD --binary | git -C sibling apply` (no `--index`), then `cp -a` of each `git ls-files --others --exclude-standard` path. The sibling's index stays empty.
4. The branch is registered with the [git backend](#git-backend): `gt track`, or for a `--base` dependent `gh stack init`/`add` or `origin stack track --onto`.
5. The `bd comment` on the issue: the worktree, stage and do not commit, the backend and its stack commands.
6. The desk: `wt_herdr_handoff_agent` runs `hc run --bg --keep --outlive-parent` of `bercail-desk-agent --prompt <the one line>` under the space's first terminal, labelled `bercail.role=agent`, `bercail.space`, and the issue when known. It refuses a live desk in that space. A failed start keeps the worktree and reports partial facts.
7. The spawn JSON on stdout, appended to `handoffs.jsonl`.

Within the repository reservation, steps 1 and 6 share a checkout lock with the desk mod (`flock` on `bercail-space-<hash>.lock` in `~/.local/state/bercail`, keyed by the space's original folder). Both callers check for a live desk and start none if the lookup fails. If either lacks `flock`, it still checks but runs unlocked. Both can then see an empty space and start a desk.

### No window on this machine

When `herdr-app status` fails here but hc answers (a laptop's window shows this machine's spaces, or no window is open at all), `--branch` and worktrunk's hooks still make spaces, through hc alone. A space is then a kept Shell, `hc run --bg --keep --no-parent` in the checkout, labelled `herdr.space` and `herdr.tab` with new ids and `bercail.space_name=<Branch>_<Repo>`. The desk is started under it as above. Any Herdr window connected to this machine, now or later, adopts the Shell into a space without showing it. The bercail-spaces mod there names the space from `bercail.space_name` and its first tab `Shell`, until someone renames it.

Without a window here, a checkout's space is found through hc: the Shell bercail made there, else a desk there. A main checkout already has a space when a terminal of any space (they all carry `herdr.space`) or a desk is in it. `wt remove` does not close a space with no window here; close it from the window. With neither a window nor hc, the hook skips the space and `--branch` exits 1 before making a worktree.

## Git backend

`handoff-spawn --info` reports `"git": "gh"`, `"gt"`, `"origin"`, or `"entire"`,
and `"entire": true` where Entire captures the agents' sessions (see
[entire.md](entire.md)).
Use that backend throughout the job. The result of a `--branch` spawn carries
the same `git`.

Detection order is: a per-repo `[git]` override, real Graphite tracking, an
origin hosted on Entire (`entire://<host>/et/<project>/<repo>`), an Origin
repo, then `gh`. A GitHub repo mirrored on Entire (`entire://<host>/gh/...`)
stays `gh`: GitHub holds its PRs. Keys are main-checkout paths; linked worktrees share
the choice:

```toml
[git]
"~/Work/bercail" = "gh"
"~/Work/stacked-repo" = "gt"
"~/Work/origin-repo" = "origin"
```

Detection never runs `gt`.

Origin detection first checks the remote's exact host and repo path
(`origin.cursor.com` or `origin-<environment>.cursor.com`). Only those repos
get a bounded `origin repo view --json mirrorStatus` lookup: `no-mirror` and
`outbound` select Origin; other reported statuses select GitHub. A missing CLI
or failed lookup warns and falls back to `gh`; set `[git]` to settle an unknown
result before publishing. Ordinary GitHub repos make no Origin API call.

| Backend | Dependent branches and publishing |
|---------|-----------------------------------|
| `gh` | `gh stack init` adopts existing parent/child branches; `gh stack add` extends a stack. Publish with `gh stack submit`; update with `gh stack sync`. |
| `gt` | `gt create` or `gt track --parent` records branches; `gt submit` publishes and `gt get` fetches stack updates. |
| `origin` | `origin stack track --onto` records local parents. Publish child PRs with `origin pr create --stack-on <parent-PR> --status open`; update with `origin stack get`, `origin stack restack`, and `origin stack push --all`. |
| `entire` | No stacks. The child's trail names its parent branch (`entire trail create --no-auto-merge --base <parent>`); once the parent lands, `entire trail retarget --base <trunk>` moves it. |

Never hand-make a dependent PR that merely targets another PR's branch, and
never run `gt` in a `gh` repo. Handoff stages work without committing or
publishing; these commands do not authorize a push. Autopilot may commit and
push to its PR branch, never merge.

Check native publication feasibility before edits. Unknown effects or extra
stack members stop the job, with stage-only work only after an explicit fallback
pick. Do not substitute plain git for required native operations, and
`--resume` grants no authority.

### Graphite

With `--branch`, a repo that uses Graphite gets `gt track` on the new branch and a line in the agent's handoff comment telling it to use `gt`.

Any `gt` command initializes the repo it runs in, so a stray one must not turn this on. A repo counts as Graphite when `gt` tracks a branch other than trunk. A repo that only has Graphite's config file doesn't count. The spawn prints a note because a real Graphite repo looks the same once its last stack is merged. The check reads `.graphite_metadata.db` with `sqlite3`. Without `sqlite3`, or if the file can't be read, the spawn skips Graphite and warns. Install `sqlite3` or use the override below.

To decide for a repo yourself, add its main checkout to `~/.config/bercail/config.toml`. Linked worktrees follow it.

```toml
[git]
"~/Work/leftlane_app" = "gt"         # a Graphite repo with no stack right now
"~/Work/bercail" = "gh"              # gt once ran here, but you don't use it
```

Tracking can't stop a spawn. Each `gt` call is killed after 30 seconds (`HANDOFF_GT_TIMEOUT`). If `--base` is untracked, bercail tracks it on Graphite's configured trunk and retries. Only a new branch falls back to trunk. A retry with a pinned parent warns instead. On any other failure, such as a locked Graphite database, it changes nothing, so your stack stays as it was. If tracking still fails, or `gt` hangs, the spawn prints a warning with the `gt track` command to run, and the desk still starts.
