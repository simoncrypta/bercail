# Entire

[Entire](https://docs.entire.com) records the agent sessions behind each commit
(a checkpoint) and hosts repos whose changes are trails instead of PRs. In
bercail it is two things:

- **Capture**, on any backend: Entire's git hooks plus its Pi extension. A
  repo where it is on reports `"entire": true` in `handoff-spawn --info`.
- **A git backend**, `entire`, only for a repo hosted on Entire
  (`origin` is `entire://<host>/et/<project>/<repo>`). A GitHub repo mirrored on
  Entire (`entire://<host>/gh/...`) stays `gh`: its PRs, CI and merges are
  GitHub's.

## Turn it on in a repo

These are your commands; agents suggest them and the guard stops them running
them.

```sh
entire enable --agent pi        # git hooks in the shared git dir, .entire/, .pi/extensions/entire/
entire configure --checkpoint-remote github:<owner>/<repo>-checkpoints   # a public repo: keep transcripts private
```

Then set these in `.entire/settings.json` and commit it with `.entire/.gitignore`
and `.pi/extensions/entire/index.ts`, so every worktree has them:

```json
{ "commit_linking": "always", "telemetry": false, "redaction": { "pii": { "enabled": true } } }
```

Entire ignores `.entire/settings.local.json` if Git tracks it. An untracked
one stays in this worktree, so anything desks need goes in `settings.json`.
`entire enable --local` writes only the local file. bercail counts Entire as on in
that checkout, as `entire status` does, and doctor warns that new worktrees go
uncaptured.

bercail's roles start Pi with `--no-extensions`, and Entire's is the one project
extension their launchers add back (`-e`). They add it only when Entire is on,
the file is committed, Pi trusts the folder (`/trust`, or
`~/.pi/agent/trust.json`) and it is not a review worktree. The compiled bercail
checks all four. Whatever it cannot read is a no. When the check cannot run, a
desk still starts, without the extension. Then run `bercail doctor` from the checkout. Its
Entire section checks:

- the CLI, the hooks, and that the extension is committed,
- Pi's trust,
- these settings, and your login,
- whether checkpoints go somewhere public. They are full transcripts, so a
  public destination is a warning and a private checkpoint repo is ok.

The section never fails doctor: someone who clones the repo may not use Entire.
It reads visibility from GitHub only. For a repo hosted on Entire, it says
unknown.

## What is captured

| Who | Captured |
|-----|----------|
| A desk's lead | yes |
| Builder and judge siblings | each as its own session. Pi has no subagent tree in Entire. A read-only session changes no tracked files, so it never lands in a checkpoint. |
| Headless stages and autopilot | yes, even when a desk starts them: `handoff-spawn` drops the desk's `ENTIRE_PI_NESTED`, which would make Entire record nothing |
| Background Shep | no: it loads nothing from a project (`--no-approve`) |
| Shep | no: its workspace is not a repo |
| review-pr's reviewer | no: it never loads a project's `.pi/` (`--no-approve`) |
| A desk, sibling or Shep in a review worktree (`<repo>.review-<n>`) | no: the launchers skip Entire's extension there, and bercail's guard answers Pi's trust question no, so a PR head's extensions never load. A plain `pi` you start there follows your own trust settings. |

A commit links the sessions that changed files in its worktree. Shep's commits
link without a prompt, because Pi marks its commands as an agent's. A person's
commit asks first, unless `commit_linking` is `always`.

## Squash merges and amends

A squash or a reworded amend drops each commit's `Entire-Checkpoint` trailer,
and with it the link to the sessions. `bercail describe body|commit
--checkpoints <base>` carries the trailers of `<base>..HEAD` into the text. The
describe skill's commands always pass it.

## Repos hosted on Entire (`git = entire`)

The trail is the PR.

| Step | Command |
|------|---------|
| Open | `bercail describe commit --out .bercail/commit.md && git commit -F .bercail/commit.md`, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && entire trail create --no-auto-merge --title "$(cat .bercail/title.txt)" --body "$(cat .bercail/body.md)"`, which publishes the branch |
| Update | commit, `git push`, then `bercail describe body --out .bercail/body.md && entire trail update --body "$(cat .bercail/body.md)"` |
| Ready for review | `entire trail ready` |
| Merge | you, or Shep when you ask: `bercail job merge trail:<n>`, once the trail's gates pass on a head that holds its base's tip (a change behind its base is refused: merge the base in, or `entire trail update-branch`, and let the gates run again); once no change is open the trail's phase reads `complete` (Entire never closes a trail with changes), and it retires the trail's desk where `shep_may_run` lists `cleanup`. Entire merges a trail with every trail beneath it in its stack; Shep's card names them, and such a merge never runs without your Allow |

entire takes the body only as an argument, and PowerShell joins the lines of a `$(...)` with
spaces: in PowerShell, pass `--body (Get-Content -Raw .bercail/body.md)` in
place of `--body "$(cat .bercail/body.md)"`.

Supported so far:

- **Stacks:** A dependent's trail names its parent
  (`entire trail create --no-auto-merge --base <parent>`), and `entire trail retarget` moves it
  once the parent lands. `handoff-spawn --base` tells the desk so.
  After a stack merge, `bercail job merge` names the changes Entire merged
  beneath the requested one and reports which jobs still have open changes.
  It never closes those jobs or retires their desks. If it cannot tell what
  else landed, it says so. The merge stands.
- **CI:** the trail's gates decide the merge, and `entire trail show` reads
  them. Autopilot does not watch a trail yet.
- **review-pr:** it reviews GitHub and Origin PRs. It refuses a branch in an
  Entire repo.
- **Trails next to GitHub PRs** for a mirrored repo: not built yet. It will be
  opt-in per repo.
- **Jobs:** in an Entire repo the job is a trail, `trail:<n>`, not a beads
  issue: Shep creates it with `--no-branch`, dispatches it, links the pushed
  branch to it (`entire trail link`, not a second `trail create`), and merging
  completes it. See [trails as jobs](shep.md#trails-as-jobs).
- **A change after the trunk moves:** a change is its branch, and a trail
  keeps every change linked to it. Entire 0.14.1 has no command that closes
  or replaces one: `trail unlink` is refused (409, `Change must belong to a
  project Trail; reparent it instead`), `trail retarget` moves only the base,
  and `trail update-branch` merges the base in on the server. The API's
  `PATCH /repos/{repo_id}/changes/{number}` takes `status: closed` or a new
  `branch`, but it is an internal endpoint that bercail does not call. So a
  linked branch is never rebased: the desk merges the trunk's tip into it and
  pushes, or runs `entire trail update-branch <repo>/<n>`, as a
  [land card](shep.md#a-trail-repos-land-card) does. A restack made anyway
  goes out on the same branch, through Shep's [lease push](shep.md#guard-asks)
  card. Either way the change is expected to follow the branch's new head
  (not yet seen on entire.com for a lease push). A new branch would open a
  second change and leave the first open, so Shep's link of one neither runs
  under [shep_may_run](shep.md#where-the-repo-opts-in) nor defaults on its
  card. A land card is your pick and only warns that the other change stays
  open. A stale change already open is yours to close on entire.com.

## Brain

[Brain](https://docs.entire.com/guides/brain/overview.md) is an Entire plugin:
a local memory of the repo built from checkpointed sessions, docs, git history,
and Graph's code index. There is one store per repository, keyed by its origin,
so every worktree and desk shares it. Pi uses it through the CLI alone; setup's
agent hooks are Claude Code's. Brain also manages a Git pre-push hook for
hosted sync. These are your commands, in a clean main checkout:

```sh
entire plugin install brain --yes       # installs entire-graph too
ENTIRE_BRAIN_NO_EGRESS=1 entire brain setup --no-backfill --no-daemon --no-agent-hooks --local-only
entire graph setup --repo . --no-claude-hook
echo '.entire/agent-guide.md linguist-generated=true' >> .gitattributes
git add AGENTS.md CLAUDE.md .entire/agent-guide.md .gitattributes && git commit
```

Setup writes a managed block into `AGENTS.md`, a `CLAUDE.md`, and
`.entire/agent-guide.md`. Commit them on main, on their own: they are
working-tree files, so a worktree sees them only once its branch has the commit.
Setup does not need a clean tree, and in a desk's worktree its files would land
in the review diff. `linguist-generated` keeps the guide's regenerations out of
the diff budget.

When upgrading to [0.7.0](https://github.com/entireio/entire-brain/releases/tag/v0.7.0),
rerun Brain setup in each repo to refresh the instructions and Git hook.
Existing memories stay put. If you roll back to 0.6.0, rerun setup with
that version: it cannot use the new hook.

For local use, run the setup line above. Since 0.6.0, `--local-only` skips
hosted sync for that run only. Omit it on 0.5.1. To stop uploads, use
`entire brain disconnect`. It removes the Brain hook and records an opt-out
that stops even a leftover hook. It does not erase earlier uploads. Keep
bercail disconnected: its private checkpoints must not feed a public repo.

Check `hosted.repo_state` in `entire brain status --json`. For a repo you
already sync with your team, keep `ENTIRE_BRAIN_NO_EGRESS=1` during setup
but omit `--local-only` so setup can restore a missing hook. Check setup's
push hook result too: `connected` alone doesn't mean the hook runs. Setup
won't replace another tool's hook or install into a shared hooks directory.
`setup --uninstall-daemon` can remove the Brain hook without disconnecting.

Backfill sends transcript chunks to a model on your tokens. On 0.7.0 it
imports past sessions once. `--no-backfill` skips it and `setup --backfill`
resumes an incomplete import.
The watcher now updates local indexes only. `watch --distill` has no effect.
On older versions the watcher can also spend tokens on new sessions.

Pi loads `AGENTS.md` but not the guide it imports, so bstack's instructions
tell each desk to run `entire brain brief` at the start of a job and `recall`
before it changes a rule. A desk proposes a memory in its report, and Shep
records it with `entire brain remember` without asking you. On 0.7.0, Shep
waits for the final commit and records the lesson before the push when
possible. In a connected repo, the hook checks that the commit is on
`origin` before uploading its memory. A lesson saved after the push waits
for another push or your `entire brain memories sync`.

When the plugin is installed, `bercail doctor`'s Entire section also checks
Brain's and Graph's versions, that the guide and the `AGENTS.md` block are
committed, that no watcher is installed, and that a public repo's memories are
not synced to Entire.

## Research

Where capture is on, the `how` and `why` skills start from Entire's record:
`why` from the checkpoint behind a line (`entire why`, `checkpoint explain`,
`entire search`, `brain recall`), and `how` from Graph's `query`, `neighbors`
and `impact`. Their commands are reads for the guard, except
`checkpoint explain --generate` and `brain recall --expand`, which spend
tokens.

## The guard

On top of the repo's policy, for every role:

- **Read:** status, why, search, `checkpoint list|explain` (not
  `--generate`), `session list|info|current|tokens|intents`,
  `trail show|list|help`, the findings list, `trail comment list|show`, `trail attachment list`, `brain memories
  list|tree`, `agent-help` alone or with a name entire, Brain or Graph has
  (another name may run an `entire-<name>` plugin from PATH, so it is not a read),
  and the leaves of your commands that only read:
  `repo view|list`, `repo grant|mirror|protection list`, `repo visibility get`,
  `org|project|service-account list|get`, `org|project grant list`,
  `org|project|repo invite list`, `org team list`, `org team member list`,
  `project agent list`, `project agent run list|show`,
  `service-account bindings|grants|providers`, `service-account secret list`,
  `cluster list`, `agent list`, and `auth status|contexts`. Anyone may run
  these. Every other subcommand of those stays yours, an unknown one included.
- **Help:** a last `--help` with no flag before it is a read for entire's own
  commands, Brain and Graph (`entire trail link --help`,
  `entire brain remember --help 2>&1 | head`), when the words are bare, with
  no wrapper, quote, backslash, substitution, or redirect other than one fd
  joined to another. So is a last `-h`, on entire's own commands run as
  `entire` itself, which all take `-h` as their help flag, and on a Brain or
  Graph command the guard lists, other than setup
  (`entire brain remember -h`). A Brain or Graph setup or model-spending
  command (`setup`, `connect`, `init`, `publish`, `distill`, …) reads as
  itself with `--help` or `-h` too: one that ignores the flag would set up or
  spend for real, and `entire agent-help` lists no plugin command as read-only.
  `entire repo`'s help and `entire agent-help repo …` run with a warning that
  says how a create or grant reaches you (below). Another plugin is its own program, so its
  `--help` is not. Anywhere else, `--help` and
  `--dry-run` are not reads: a flag takes the next word as its value, so
  `trail approve 3 -m --help` approves.
- **Publish:** `trail create`, `trail link`, `trail ci-pr`, `trail update-branch`
  and `checkpoint push` count as pushes. The policy's `push` decides, and the
  question names the command (`Allow this push by entire trail create?`). A
  link written as `entire trail link <n> --no-auto-merge --branch <b> [--base <b>] [--json]`,
  as `entire` itself in plain words, with no wrapper, in a checkout the guard
  can place, is decided as a push of
  `<b>`, not of the checkout's current branch: under `push = "branch"` a link
  of a desk's branch from the main checkout runs, and Shep's runs with the
  trail warning. Any other shape, and autopilot's link, is decided as before.
- **Intent-only trail:** `trail create --no-branch` pushes no branch. Shep's
  runs with a warning. A desk's follows the policy's `push`, and where that
  asks, the question is `Create a trail on entire.com?`; a headless run is
  refused. The judge, Discuss and background Shep are refused.
- **Trail writes:** `trail update`, `trail ready`, `trail comment`, and finding
  replies or resolves are allowed, except for read-only roles. Shep's
  `trail update` runs with a warning. `bercail job supersede` is a trail
  update to the guard, and `bercail job merge` a trail merge.
- **Dismissing a finding:** only you. It can clear a merge gate, so the guard
  blocks it for every role, through the CLI or `entire api`, as it blocks an
  approval.
- **Merging a trail:** you, or Shep when you ask. Shep's
  `bercail job merge trail:<n>`, or a plain `entire trail merge [<trail>]`,
  goes to a guard card for your Allow, and the trail's gates decide
  the rest. It asks rather than following the repo's policy, because a project
  trail can merge a change in another repo. Shep's merge is blocked with
  `--force`, which skips the gates, or with a flag before `merge` that bercail
  does not know. Every other role is blocked: the lead, its siblings,
  autopilot, headless runs, and background Shep.
- **Auto-merge** (entire 0.14.1): only you switch it on. With it on, Entire
  merges the change once its blocking gates pass, so the guard blocks `trail
  auto-merge` and `trail create|link --auto-merge` for every role, as it
  blocks a merge. Only `trail auto-merge [<trail>] --off`, in literal words
  with only the flags it takes, is a trail write. A repository's admins can
  switch it on for each new change by default, so the guard refuses, for every
  role, a `trail create` or `link` that makes a change unless bash passes it
  `--no-auto-merge` as the guard reads it: as `entire` itself with no
  wrapper, not after a flag bercail does not know (right after `create` or a
  link's trail number avoids that), with no later `--no-auto-merge=false`,
  and in words bash passes as written: each unquoted letters, digits and
  `./:@=,+%-` (but no `name=value`, which `set -k` takes as an assignment),
  one quoted string with no expansion, or only a whole `"$( )"`, which
  counts only as a flag's value (`--body "$(cat .bercail/body.md)"`). Any
  other word, such as one with an escape, a line continuation, a tilde, a
  glob or a variable to expand, or a process substitution, leaves it
  unread. `--no-branch` counts the same way. Every create and link bercail writes that makes a change passes it,
  and bercail needs entire 0.14.1, the first that takes it.
  Shep's queue and trail wait add `auto-merge is on` to the change's gates.
- **A new repository or grant:** `entire repo create <name> --project <project>
  --visibility public|private [--json]` and `entire repo grant add
  et/<project>/<repo> <provider>:<handle> --role reader|writer|admin [--json]`
  (or `/et/<project>/<repo>`, as entire before 0.13.7 writes it)
  ask you, whatever the policy: Shep's go to a guard card that shows those
  words and never defaults, a desk's to its dialog. Any other shape is
  blocked, so nothing is left to a default or a wizard: a visibility, project
  or role left out, `--context`, `--no-wait`, a `--repo`, a path to `entire`,
  a wrapper, or a substitution. Headless runs, the judge and background Shep
  are refused. A `team:<name>` grantee, which grants a whole team from entire
  0.13.5 on, stays yours. From 0.13.5 an account outside the repo's org with
  no grant on the repo or its project is invited instead, with no access until
  it accepts, and the question says so.
- **Blocked:** `trail approve`, `trail finding dismiss`, `entire api` calls
  whose path or fields name a merge, an approval or a dismissal, setup
  (`enable`, `configure`, `agent`, `login`, any other `repo …` change), and commands that
  amend, reset or delete (`session attach --force`, `checkpoint delete`).
- **A flag bercail does not know** may take the next word as its value, the way
  cobra reads it, so `entire --json 3 trail merge` merges trail 3.
  `--repo` is one of entire's own value flags and can itself be another
  flag's value, so the guard reads entire's words with it in place.
  The guard decides both readings and takes the stricter.
- **Brain and Graph**, as `entire brain|graph` or as `entire-brain|entire-graph`:
  - Reads (`brief`, `recall`, `query`, `status`, `inspect`, Graph's queries,
    `entire plugin list|info`) are open to anyone.
  - A local refresh (`refresh`, `graph index`, `repair`) is allowed, except for
    read-only roles.
  - `remember` with `--path` and `memories retract` are Shep's alone.
  - Model calls (`distill`, `recall --expand`, `remember` without `--path`,
    `refresh … --agent`) ask where there is a UI, saying they spend your
    tokens, and are refused headless.
  - `workspace add`, `workspace remove`, and `setup --uninstall-daemon` with
    no other flag call no model and upload no Brain data, so they ask you: a
    desk in its dialog, Shep on a guard card that never defaults. Only in
    the shape a [command card](shep.md#guard-asks) runs: `entire` or
    `entire-brain` by name, after at most one `cd <absolute dir> &&`, in
    words bash passes as written. A variable, substitution, unquoted glob,
    path, runner such as `npx`, wrapper, or earlier `export` or `PATH=` could
    change what runs, and an empty repo key deletes the whole workspace, so
    those stay blocked. Headless runs (autopilot in the background included),
    the judge and background Shep are refused.
  - `entire brain disconnect`, in those words with nothing added, asks the
    same way. It ends a repo's hosted sync from this machine, and deletes no
    memory already uploaded.
  - The rest of setup, `connect`, sync, the watcher, `plugin install|upgrade`,
    and any flag that names a binary to run are blocked.
  - A flag before a subcommand, or a subcommand bercail does not know, asks a
    desk and is blocked elsewhere.
  - `graph verify --test|--setup` commands are checked like `bash -c`, in its
    `--repo`.
- **Other entire commands:** a desk asks, and a headless run is blocked.
- **`git push --all`** (or `--branches`, or a glob refspec) is blocked in an
  Entire repo. It would also push Entire's shadow branches, which hold
  unredacted snapshots. Worktrees share branches, so the guard blocks these
  pushes from every worktree if even one has Entire on, including through
  `settings.local.json` or an uncommitted `settings.json`.
  The guard treats every repo as captured when Entire's user settings turn
  on `global_enable` or any entry in `repos`, or when it cannot read them.
  It reads `~/.config/entire/settings.json` and the `settings.json`
  in `ENTIRE_CONFIG_DIR`. It does not try to match Entire's repo, folder or org
  rules.

The pre-push hook sends checkpoints with any push the guard allows, so where
they go is a setting, not a guard decision: see `bercail doctor`.
