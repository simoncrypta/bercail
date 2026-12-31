# bstack

**bstack is bercail's opinionated Pi.** [Pi](https://pi.dev) signs in with a Claude plan (through Claude Code) and a ChatGPT plan, so one agent runs both, on subscriptions you already pay for. bstack sets Pi up the way bercail works: the job is a beads issue, agents stage and leave changes uncommitted for tuicr, GPT Astra leads the desk and Sol reviews its work.

It borrows from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (rigor, playbooks, roles by model strength, `how`/`why`/`unslop`), [cursor-team-kit](https://github.com/cursor/plugins/tree/main/cursor-team-kit) (babysit-pr and CI loops, which became autopilot), and [gstack](https://github.com/garrytan/gstack), on top of [Shep](shep.md)'s handoff workflow ([credits](credits.md)).

Every install runs bstack: the desk agent is its Pi lead. The defaults below use both plans. With [GPT-only desks](bstack/08-make-it-yours.md#gpt-only-desks), bercail routes work to Astra and review to Sol, with no Claude fallback. This governs new dispatches, not the model you select or resume in a session.

```bash
bercail bstack setup     # installs Pi and the Claude bridge; models are picked for you
bercail bstack status    # what is logged in, which model each role uses
dev                      # in a worktree the desk starts Pi as the bstack lead; on a main checkout, Ctrl+Shift+A does
```

## Roles and models

The lead is the Pi on the desk. It reads the job, picks a [playbook](bstack/02-the-bstack-agent.md#the-playbooks), and hands steps to the other roles, which run as `hc` sibling agents. A lead starts one with `bercail sibling ROLE --name NAME [--cwd DIR] BRIEF`. It runs the role's argv from `~/.local/share/bercail/pi/roles.json` with `hc run --bg -- ARGV`, with no shell, and gives the brief to Pi as its first message, ending it with a line asking the sibling to report back to the desk with `hc send`. hc gives such a run no launch task, so it counts a sibling still idle at start as stopped, and `hc wait` would return at once: `bercail sibling` returns only once Pi is at work on the brief. It fails when the sibling exits, is blocked or in error first, or is still idle after a minute. It copies the desk's `bercail.space`, `bercail.issue` and `bercail.issue_title` labels to the sibling and sets `bercail.role` to the role. No model judges its own work, and a lead's model is not always the profile's: a desk started before `gpt_only` went back to false still runs on Astra, the default judge's model. GPT leads always use `bstack-judge-sol`, or `bstack-judge` pinned to OpenAI Sol when the alias is absent. Review stops if Sol cannot start or would judge itself. A [usage limit during review](#how-it-runs) can move the same judge down its chain in mixed mode. Each lead, builder and autopilot records the models that answered it, stand-ins included, in a `bercail.worked.<address>` label on the lead's terminal, so the record outlasts a builder ended with `hc kill` or `hc rm`. A builder's own builder and a headless run are not on it. It covers the desk's whole life, not one revision. For other leads, when a judge's model is one of those or the lead's own (`PI_MODEL`), whatever the provider, effort or version (any Sonnet counts as Sonnet), `bercail sibling` starts the first of `bstack-judge-sol` and `bstack-judge-claude` that did none of the work instead, and says so on stderr; with neither, it starts nothing and asks the lead to report review blocked. It does the same when `PI_MODEL` is empty and the lead has no label of its own. `bercail update` writes those two from the newest Sol of the first connected GPT provider that lists one, and the `claude` line; GPT-only writes neither, as its judge is Sol already. The guard lets every agent but Shep type into a terminal (`hc send`, `hc keys`, `hc interrupt`) only when hc says it is its own: itself, one it started, or, for a bstack sibling, the lead that started it: `bercail sibling` starts each with `BERCAIL_SIBLING=1`, which the guard reads from its own environment, as a label anyone may change would not hold. Another desk's terminal, and a desk's space shell, are refused: work reaches a desk only through Shep's dispatch. No agent, Shep included, types into a terminal that runs the person's [terminal picker](shep.md#the-terminal-picker) or one hc cannot describe, or through `hc connect` or an `hc attach` without `--observe`. The guard trusts hc's recorded parent. Only Shep may name another terminal with `hc run --parent`. Other agents must give their own terminal ID literally, omit `--parent` or use `--no-parent`. For every role, the guard checks the command handed to `hc run` or `hc exec` as a command of its own, the way it reads one `npx` or `op run` starts: `hc exec bash -c 'hc send t9 hi'` is refused like `hc send t9 hi`, and `hc exec git push --force` like the force push. `hc run` reads one quoted string as a shell line, and so does the guard. A command run `--on` another machine borrows nothing from this one: a terminal it names is never the agent's own, a script it runs asks, and a checkout it names gets no local policy. A substitution in the words around hc counts as one in the command, and so does a pipe from `hc exec op read`. What the guard allows only as a bare command, such as a desk's push of its own branch, asks through hc, as it does behind `env` or `sudo`. A template's task, as in `hc run reviewer BRIEF`, is text for the agent, not a command. A sibling knows only the brief the lead writes it, and the lead checks what comes back before it passes it on. Each builder or judge is a Pi of 250 MB or more, and a desk that left them running kept dozens alive in the one cgroup that holds every Herdr terminal, until systemd-oomd ended it all. So the lead ends each with `hc kill` once it has read its final result, and keeps one that asked it a question until it answers. As a backstop, when the lead's Pi settles, unless the person stopped it with Escape, `extensions/siblings.ts` ends each of the lead's builders and judges that has finished a turn and is not working, blocked or in error, a sibling still waiting on an answer included. `hc read` still shows an ended sibling's screen. The lead ends them itself, so hc types no exit note that would wake it again.

| Role | Runs as | Default model | Does |
|------|---------|-------|------|
| lead | the desk | GPT, preferring Astra | plans, routes, decides, runs `/validate`, reports on the issue |
| build | `bstack-builder-deepseek` | DeepSeek Flash on OpenCode Go | takes small, independent briefs in parallel, one writer per file |
| build | `bstack-builder` | GPT, preferring Astra | takes the policy file, `high_stakes` paths and unclear briefs, and fills in when Flash is unavailable |
| judge | `bstack-judge` | GPT Sol for GPT leads, otherwise GPT Astra | a second opinion: hard design calls, prose, and the check at `/validate`. It changes nothing; the lead decides, and says why when it goes against it |
| autopilot | `bstack-autopilot` | the configured lead model | gets an open PR green: CI, review threads, conflicts. It may commit and push the PR's branch, never merge |
| Shep | its own terminal | Claude Opus | the [orchestrator](shep.md): jobs, desks, cards |
| background Shep | a worker with no space | GPT Astra | waits on CI, a desk or a trail, reports, and stops |

Discuss, a card's side conversation, runs on Claude Opus, and `bercail review-pr`'s reviewer on GPT. Through 2027-01-08 the [lead trial](bstack/02-the-bstack-agent.md#the-roles) compares Astra and Opus leads on low-stakes jobs. Setup and each update pick the newest model of each plan unless you [pin one](bstack/08-make-it-yours.md). A rate limit pauses a role or moves it to a [stand-in](#how-it-runs).

## Device sessions

Before a desk touches a live device, its harness lists the actions it will run. A read that opens a second session counts as another login, even if a helper does it. The [bstack skill](../skills/bstack/SKILL.md#device-sessions) counts the list for Shep's [Decisions card](shep.md#the-decisions-panel). For example:

```text
Device scope: dev-box login=2 logout=2 read=2
```

The counts must fit in the card's 240-character preview. For a longer plan, the desk splits the run and asks for separate cards.

Choose **Run once** or **Stop**. There is no timeout default. The harness checks the same list against your fresh pick for this job and checkout before it starts. Even one extra login stops the whole run for a new card. This checks the plan, not the traffic: it cannot see unlisted calls inside a helper or detect a reused pick. The desk must ask again for a retry.

## How a desk finishes: `/validate`

A desk ends every build with `/validate` ([Review it](bstack/05-review.md#validate)). It re-reads the job, runs the tests that cover the diff and the repo's `verify-<repo>` skill, runs `unslop` on the diff, and stages everything with `git add`. It writes what it ran, with exit codes and evidence, to `.bercail/validate.json`, and the change's description to `.bercail/description.md`, which `bercail describe check` holds against the staged tree. Then the judge reads the diff, the description and the issue: does the diff do what the issue asks, is every claim backed, and what could be removed. The lead fixes what holds up and reports.

`/validate` never commits to or publishes the work branch or opens a PR. An authorized [verify ref](development.md#ci) lets a bercail desk run the full suite on GitHub. Shep reads the result in the issue's brief (the staged change's size, its [stakes](config.md#review-by-stakes-and-size), and whether its description checks out), and lands the change only with a description that does.

## Where rework comes from: `bercail shep outcomes`

`bercail shep outcomes [--repo DIR] [--limit N] [--json]` shows, for the repo's most recently closed beads jobs (20 by default), what bercail's records already say about each one. It writes to none of them, and reads beads with `bd export --readonly`:

- **Desks and requests:** the desks its handoffs started (a handoff with no repo is placed by its checkout, as dispatch places it, or matches on the issue id once that checkout is gone), and each request Shep queued to them (`desk-follow-ups/`), with its delivery and `kind` (`rebase`, `ci`, `review`, `decision` or `scope`, as [dispatch](shep.md#dispatch) records it; none on a follow-up from before kinds; a first prompt needs none, and is not counted). A desk's first prompt goes through the same queue and is marked `first`; the rest are follow-ups, counted in `followUps`: in total, by kind, and `none`. A desk replaced by adoption is matched to its prompt through the record's retired ids. When that prompt was never queued, a follow-up still pending at the adoption can read as `first`, so follow-ups may be undercounted. A mistake with no repo counts for every repo with that issue id.
- **Lands:** each [land card](shep.md#one-land-card)'s result: its token, outcome, last step, commit and why. `behind` counts as a trunk that moved, `ci-failed` as a bad patch, and `landed` as landed. Any other stop counts as other.
- **Cards:** each of the job's cards, by how it was answered (picked, defaulted, default-ok when you kept the default, reversed, withdrawn or pending) and the status it ended in. A default that Shep later withdrew stays `defaulted`, with status `withdrawn`. On a reversal, the choice is your other choice, or none. A superseded revision is left out. A pick is overruled when it is not Shep's recommendation, or on a land card, which has none, when it is Not yet. That covers a review sent back (Changes needed), and also a card landed where Shep would have held it, so read the choice in `--json`.
- **Mistakes and the trial:** the job's entries in the [mistakes ledger](shep.md#mistakes) recorded after it `started` (its first handoff or queued request, whichever came first), and the last `Trial:` and `Trial review:` lines in its comments. A mistake filed under the job before that is left out: it is often Shep's own, which the job was made to fix. A job with no handoff or request time has none.

The table has one row per job, followed by the totals. `--json` gives each job's entries, with the fields above. Trail jobs are not read yet.

## How it runs

`bercail bstack setup` installs [Pi](https://pi.dev) (>=1.5.1) and `npm:pi-claude-bridge@0.13.4`. Claude uses your Claude Code login (`claude auth login`), not Pi's `/login anthropic` or per-token Extra Usage. GPT uses `/login openai` inside Pi. A desk runs Pi as the lead: `bercail update` writes its command line to `pi/lead.json`, and the desk shows its status and [comes back after a reboot](config.md#desks-after-a-reboot). `bercail-desk-agent` starts no Pi without a gate: it adds the guard to a Pi command that loads neither the guard nor `bercail review-pr`'s read-only `review.ts`, and refuses when the one it would load is missing (`bercail update` puts it back).

A desk uses your usual Pi settings, models and logins but leaves out the `AGENTS.md` in Pi's agent dir (`~/.pi/agent`). Every role runs with `--no-extensions`: it loads bercail's own extensions and, in a repo where it is on, [Entire's](entire.md#turn-it-on-in-a-repo), but none of yours, Omarchy's, a project's or Pi's built-in ones (MCP among them). A plain `pi` still loads them. A desk keeps the project's context files and uses only the `--append-system-prompt` values from its command instead of discovering `APPEND_SYSTEM.md`. A builder, a judge, an autopilot and a headless handoff run leave them out too: `extensions/actor.ts` drops that `AGENTS.md`, and their own `--append-system-prompt` stops the discovery. If a desk or a sibling already received personal instructions before the update, start a fresh Pi session: resuming keeps the old transcript.

bercail renders the profile to `~/.local/share/bercail/pi/`. Installing the bridge adds its pinned package to Pi's settings, leaving unrelated settings and auth intact. Each `bercail update` also sets `compaction.modelOverrides` there, `reserveTokens: 40000` for every `claude-bridge` model Pi lists: Claude Code refuses a prompt ("Prompt is too long") once it is within about 23k tokens of the window (20k for output, 3k of margin), and Pi's default 16384 reserve would compact only after that. A larger reserve you set stays. When Pi's catalog does not list a model bercail picks yet, as with `gpt-6.3-astra` in Pi 1.9, `bercail update` adds it to Pi's `models.json` (`bstack/pi-models.json`), with Pi's limits for that line: a 272K window, the standard-price window Pi gives every Astra (OpenAI's is 1.05M, at long-context rates above 272K), 128K of output, and efforts `low` to `max`. Without it Pi runs the id with default limits. The entry names no endpoint, so a `baseUrl` you set for `openai` applies to it. The update removes the entry, and an entry equal to it, once Pi's own catalog lists the model, as Pi lists it offline with only its catalog cache; a file left empty goes too. A different entry with that id stays, and a `models.json` that is a link is left to you, with a warning when it lacks the entry. `bercail update` also puts the pin in Pi's cache for `-e` packages (`~/.pi/agent/tmp/extensions/npm/`), the one folder every `-e npm:` package shares, when it holds another version or none: Pis that start together on such a cache each run npm install there at once, and one can start without the bridge, while a Pi that finds the exact pin there skips installing the bridge. Every role explicitly loads the bridge and the managed `extensions/fallback.ts` with `-e`, and unsets `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, and `ANTHROPIC_AUTH_TOKEN` so Claude runs on your plan. The desk, the roles, Shep and headless handoff runs (`pi -p`, autopilot included) also set `GIT_EDITOR=true`, `GIT_SEQUENCE_EDITOR=true` and `GIT_MERGE_AUTOEDIT=no`: no one is at an agent's git to close an editor, so git never waits on one. A commit with no message aborts at once, a `rebase -i` takes its todo list as written, and a merge, an `--amend` or a `rebase --continue` keeps the message git prepared. Role boundaries and git rules remain instructions, not enforced tool restrictions. The builder, judge, and autopilot run as interactive `hc` sibling agents, each from its argv in `roles.json`. Older releases wrote them as herdr-core templates, which herdr-core ran through `sh`; `bercail update` removes those it wrote.

A role agent and a desk get a scratch folder of their own as `TMPDIR`: `/var/tmp/bercail-<uid>/<pid>`, on disk rather than in `/tmp`, which is often a tmpfs that shares RAM. It is short on purpose: a Unix socket's path is at most 107 bytes (103 on macOS), and a test launcher's own temp folders, then a socket such as Chromium's `org.chromium.Chromium.XXXXXX/SingletonSocket` (45 bytes), all go inside it. At 29 bytes with a 7-digit pid and a 4-digit uid, it leaves 78. A launcher that wants scratch on disk should nest under `$TMPDIR`, not under the worktree, whose path is already long. systemd-tmpfiles removes files in `/var/tmp` that nobody touched for 30 days, a long-lived desk's included. The prompts send copies there (a base checkout, a copy of the worktree, test logs), and `mktemp -d` puts them there by itself. The guard's `TMPDIR` allowance lets the judge write there, and it still refuses the judge's writes to `.bercail/description.md`, `validate.json`, `handoff-result.json` and `policy.toml`, even in a copy there. A role starts Pi through `bercail scratch run`, which removes the folder when Pi exits, closed pane included, unless something Pi left running still has it as `TMPDIR`; a later sweep removes it once that ends. A desk agent (`bercail-desk-agent`) with a desk record makes its folder before it starts Pi; one without a record has no watcher to sweep it, so it keeps the `TMPDIR` it was given. Each managed run holds a shared flock on its lease, inherited by its children across exec, and a sweep holds the exclusive lock through its final checks and removal. This keeps a descendant's folder even while `/proc` hides its environment. If a judge or builder cannot lock its lease, it stops. Other runs warn and keep the incoming `TMPDIR`. A sweep without `flock` leaves leased folders alone. A legacy holder, or a descendant that closes the inherited descriptor, has only the best-effort `/proc` environment check. When Pi exits, the desk's watcher sweeps every folder whose run has ended, including those of siblings that were killed. A run has ended when its pid is gone, no descendant holds its lease lock, and no process of yours still has the folder as `TMPDIR`. During a sweep the compiled bercail checks holders once to pick candidates, then again under each lease's exclusive lock, even for a dry run. At the end of a foreground run, Bash passes it an exclusive lock on the same lease the command shared. Only that cleanup runs in a separate session on Linux, so a second signal to the group cannot interrupt it. If the waiting wrapper dies, a removal already in progress keeps its lock, but the next sweep must finish any remaining work. Before each write the compiled bercail rechecks the parent, private root and lease. A failed folder removal leaves the lease for the next sweep. Without the compiled bercail (a clone before `npm ci`, an install from GitHub's source archive), or when the root's path is not UTF-8, a run still starts on its own folder and exits with its command's status, but every leased folder stays: the run says so at its end, and `bercail scratch sweep` exits 1. That sweep still clears `/tmp` when only the path is wrong; without the compiled bercail it removes nothing there either. `bercail doctor` lists any folder that is left, with its size, and `bercail scratch sweep` removes them. The root is bercail's alone, so keep nothing of yours in it. Each folder has a lease beside it (`.<pid>`), and only a leased folder is removed, only while the root is a folder you own, not a link, that no one else can write to. Shep runs on a scratch folder of its own too, removed when it exits.

For a judge or builder, `bercail scratch run` sets `BERCAIL_SCRATCH_ROOT` to the run's own `TMPDIR` and `BERCAIL_TMP_ROOT` to `$TMPDIR/tmp`. A nested sweep uses `BERCAIL_PROOF_DIR` to keep its locks and record with the lease even if a probe moves its temp folders. The guard refuses paths it recognizes in file tools and shell commands that point into your `~/.local/state/bercail`, `$XDG_STATE_HOME/bercail` or the shared scratch root outside the run. Make a fixture under `$TMPDIR` instead. For a program that finds state on its own, use `bercail sandbox "$TMPDIR/box" -- …`: the guard cannot see paths inside a program. Expand `$HOME` inside the sandbox, not in the shell that starts it.

Agents and their tools still leave files in `/tmp` (a literal `/tmp/<name>`, a tool that ignores `TMPDIR`, a desk from before scratch), and systemd-tmpfiles clears it only after 10 days. So every `bercail scratch sweep`, which each recorded desk runs at its start and its end, also removes your own entries in `/tmp` in which nothing changed, and no file was read, for 2 days (`--days N`, 1 to 3650, for another cut-off). It keeps an entry that a live process of yours holds (a file it has open or maps, matched by inode, so by any path, a hard link or a bind mount included, the folder it works in, the program it runs, its `TMPDIR` as that process sees it), one with a mount inside or that a mount shows elsewhere (while a mount shows all of `/tmp` elsewhere, it removes nothing, though a btrfs top level, which Omarchy mounts, does not count while `/tmp` is on a subvolume mounted at its own root), one with anything inside that is not yours, that it cannot read or that is on another file system, and one with a newline in a name. It never removes a socket or a folder holding one, `dbus-*`, `systemd-*`, `.X*`, `tmux-*`, `ssh-*` or `hsperfdata_*`, or another user's entry, and it makes a read-only folder of yours writable before it removes it. The compiled bercail checks mounts before it lists the entries and again before each removal. An entry protected by either check stays. It checks that the resolved temp folder still has the same device and inode before changing permissions and again before removal. A change stops the scan. It finishes each removal before checking the next entry. With `flock` and `XDG_RUNTIME_DIR`, Bash admits one sweep at a time. A stuck scan cannot keep the lock once Bash exits, but a writer and its children keep their share until they finish, including when publishing the sweep record. When the look at what your processes hold fails for another reason than a process ending or one it may not read (an open file on a dead FUSE mount, a `TMPDIR` whose link it cannot read), the sweep removes nothing in `/tmp` and prints which process and, when the error names it, which path under `/proc`, the fd's number included. It also stops, and says why, when it cannot read the mount table. A desk's own sweeps print to nowhere: run `bercail scratch sweep --dry-run` to see it. With fewer than 64 file descriptors to spare it removes nothing either. It reads mounts only in its own mount namespace: a mount in a container or sandbox counts only through what its processes hold. It sees only the `TMPDIR` a process started with, not one it set later, and cannot see what a process of yours with closed `/proc` entries (a non-dumpable one) holds, and an entry opened, changed or read between its look and its removal still goes; that process keeps its open file. `bercail scratch sweep --dry-run` lists what it would remove, with sizes, and removes nothing. `bercail doctor` shows `/tmp`'s use against its size and what the last sweep removed. The guard warns when an agent writes under a literal `/tmp` while its `TMPDIR` is elsewhere ([warnings](config.md#warnings-and-refusals)).

Shep and Discuss use [Shep's own model](shep.md#sheps-model), the newest Opus by default. The lead, `bstack-builder` and autopilot default to GPT. Background Shep runs on GPT (the `gpt` line in `pi/models`, else the `fable` line, else the lead's model), so its waits draw on the ChatGPT plan. The GPT pick is the newest Astra of the first connected provider (Sol when it has no Astra). GPT leads require a separate Sol judge. After Pi exhausts its own rate-limit retries:

- **Chains.** In mixed mode a plan usage limit moves the lead, builder, autopilot and headless runs from Astra to Opus, and the judge from Sol to Sonnet to GLM. Shep and Discuss wait on Opus, background Shep on Astra. A role starts on its own model if different, including one you pick with `/model`. The DeepSeek builder starts on Flash before trying Astra and Opus. `gpt`, `claude`, `sonnet` and `glm` are the profile's picks, each the newest release at the last update. Only the [web reader](plans/web-reader.md) behind `web_ask` takes the `[bstack] opencode` step (default Kimi Pro) after Astra. If both are limited it fails at once. The table is `chains` in `extensions/fallback.ts`. GPT-only mode and `review-pr` wait for the reset.
- **What moves.** Only a plan limit: Claude's rejected plan headers or pi-claude-cli's diagnostic, a usage-limit error (OpenCode Go's `usage limit reached`, the ChatGPT plan's `Subscription Sharing usage limit`), and on the Codex API only the raw plan or workspace usage-limit codes, captured before Pi rewrites the error. A bare 429 or requests-per-minute limit waits on the same model. A step is skipped when Pi lacks its exact model or login, or its id or name contains `free` in any case, or the session is too large for it (below); Pi's default model is never used. The judge also skips every model, in any version, that `bercail sibling` found on the lead's record when it started the judge, and the work chain's models, so it never reviews with a model that did the work, and must name the model that reviewed.
- **Paused.** When every step is limited or skipped, a 429, a usage limit, or a Claude plan usage rejection pauses the role until the reset the provider gives (pi-claude-cli gives it in its `pi-claude-cli.rate-limit` diagnostic, not in headers), for 5 minutes when it gives none (then 10, 20 and at most 30 after each refusal in a row, never past another step's known reset), or for a second when that reset has already passed. Then the same request goes on, on whichever limited step reset first. In either mode, [`bercail desk model`](config.md#a-desks-model) can continue the request sooner on another model, or on one whose saved limit lifted early. Target the paused lead or, with native Pi on Linux, its builder or judge. While it waits, the desk shows a dialog with the reset time, so Pi reports it as blocked and Shep gets a blocked desk event: one for the whole pause, however often it retries. An answer, the run's end, or a change in which limits it waits on ends that pause, and the next one is a new event. Esc in that dialog stops waiting and ends the run, and so does SIGTERM or SIGHUP, so closing the pane ends it too. A headless run waits the same way, without the dialog. A blocked desk refuses `hc send` without `--force`, so a child's report or Shep's follow-up to it is refused while it waits. Each pause is a `bercail-fallback-pause` entry in the session.
- **Back up the chain.** A switch adds a visible `bercail-fallback` note to the session. At the first user message after a reset the role goes back to the highest step whose limit lifted and that has room for the session, and logs `bercail-fallback-restore`; tool turns within a request stay on one model. The ChatGPT plan's error over Pi's `openai` provider and OpenCode Go's limit give no reset bercail can read, so each counts 5 minutes (longer in a pause that keeps being refused): the first user message after that tries the higher step again and, if it is still limited, moves back down. A Claude plan window (`five_hour`, `seven_day`) limits every Claude model on both Claude providers; an Opus-only window (`seven_day_opus`) limits Opus alone.
- **Too large.** No switch here goes to a model without room for what the session holds: its context window less 40K, or less a fifth for a window under 200K. GPT Astra's 272K window takes sessions up to 232K. On the way back up, a session past that stays on its stand-in: a notice gives both sizes, the footer says `stand-in: <model>, session too large for <model>`, and it goes back at the first user message after a compaction makes it fit, Pi's own or your `/compact`. [`bercail desk model`](config.md#a-desks-model) refuses such a model. Pi's own `/model` does not check.
- **After a restart.** `bercail desk restart`, `bercail desk restore` and Herdr's own resume start Pi on the model in the desk's record, its own. When that model's limit still holds, or the session has no room there, the desk goes on at the first step of its chain that can take it, before any request, says so once, and goes back as above. A session whose last answer came from the desk's own model is not moved for its size. A session with no room there, whose only steps with room are limited, waits on the first of them; when no step can take it, it stays, with an error and `session too large for <model>, no stand-in` in the footer. A desk that is only limited, with no step free, waits on its own model as above. A `/reload` keeps a stand-in still in the chain. If an old fallback put a desk or Shep on Kimi, `/reload` puts it back on its chain before the next request. If Pi cannot select any step, it blocks prompts and summaries until you fix the problem and `/reload` or choose a model with `/model`. An explicit Kimi pick stays. For this, each switch saves the desk's own model, its thinking level and the known limits in the session (`bercail-fallback-desk`). An answer removes the limits known for its model. A desk that still runs an extension from before that entry needs `bercail desk restart`, not `/reload`, which would make the stand-in its own model.
- **Stopped.** Insufficient API quota (`insufficient_quota`), a 402, "out of credits", or "need a … subscription" does not reset on its own, and neither does a missing Claude plan login (`claude auth status`). The role stops with the fix in its message: add credits, or run `claude auth login`. A dead provider is logged once in `~/.local/state/bercail/fallback-dead.jsonl`. A builder, judge, or autopilot that stops sends its parent the reason with `hc send`. A safety-blocked judge remains incomplete. Its parent cannot replace the missing review with self-approval.
- **Thinking level.** Pi's model switch resets thinking to its `defaultThinkingLevel` (medium unless set). The extension's switches put the role's level back, so a `:high` role stays high on the stand-in. A level you set with `/thinking` becomes the desk's level.

The desk's session name, which the desk status shows, adds `paused until <time>` while it waits, `stand-in <model>` while a stand-in runs, and `dead <provider>` for dead providers.

The mixed profile stores `claude=`, `fable=`, `gpt=` and `opencode=` in `pi/models`; Fable is the lead trial's judge and background Shep's model without GPT, not a limit stand-in. `bercail bstack status` reports bridge availability and Claude Code subscription auth (`authMethod` `claude.ai` or `oauth_token`, not an API key). `bercail doctor` checks the installed bridge, flags missing or stale profile data, and lists the providers found dead in the last day. It probes no provider, so a provider you have since paid for stays listed until that day is over. A `grok` or `fallback` key from before v0.18, or a role set to `grok`, is ignored with a warning.

### Compaction

Pi compacts a session past `window - reserveTokens`: it keeps about the last 20k tokens as they were and puts a summary in place of the rest. On a 1M window that is at 960k, and every turn until then reads the whole session from the cache again. So desks, autopilot, headless runs and builders compact at `[bstack] compact_at`:

```toml
[bstack]
compact_at = 220000   # context tokens; 0 leaves Pi's threshold
```

- **Why 220k.** GPT Astra takes a session of up to 232K ([too large](#how-it-runs)). A desk that grew past that on its Opus stand-in could not go back.
- **Per model.** Astra (272K window) compacts at 220k instead of about 256k; Opus, Fable and Kimi Pro (1M) at 220k instead of 960k or more. A model with a window of 220k or less keeps its own threshold, and so does a model with a larger `reserveTokens` in your Pi settings. `compaction.enabled: false` there still turns automatic compaction off.
- **Where it applies.** `extensions/fallback.ts` reads the key when Pi starts and on `/reload`, and raises the reserve in that Pi only, by wrapping `getCompactionSettings` on Pi's `SettingsManager`. It writes no settings file, so a plain `pi` keeps its threshold. On a Pi without that method the desk says so and compacts when the window is nearly full.
- **Left out.** The judge and `review-pr`'s reviewer, whose verdict rests on what they just read and who end with it, the web reader, background Shep and Discuss: they keep Pi's threshold. Shep has [its own](shep.md#compaction).
- **When.** Pi checks after each turn's tool results, before it asks the model again, then at the end of a run and before a new message. One long answer and its tool results can pass the limit, and Pi then compacts before the next request. A new or queued message (yours, or a sibling's report) is added after that check, so a request can pass the limit by the size of that message. If a compaction fails and the session is over 232K, a desk on a stand-in stays there until one succeeds.
- **In the middle of a job.** The same request goes on after the summary. Files, the issue and the system prompt are untouched; the plan, evidence paths and /validate's steps can be lost from the context, so `instructions.md` has agents write them down as they go and read them again after. A desk already past the limit keeps its old threshold until `bercail desk restart` or `/reload`, then compacts once before its next request.

### Reply pills

Every role started after `bercail update` loads [pi-emphasis](https://github.com/johnlindquist/pi-emphasis) by John Lindquist (MIT): the lead desk, the builder, the judge, autopilot, Shep, background Shep and Discuss. `bercail review-pr`'s reviewer does not, because its reply is a JSON block bercail reads. It changes what Pi draws, not what is stored, copied or exported:

- `[[Done]]`, `[[Failed]]`, `[[Needs you]]` and the other status words become colored pills with an icon.
- Known `##` headings and bold lead labels, such as **Cause:**, get an icon, bold text takes the theme's link color, and `├──` and `└──` tree lines are dimmed.
- In Pi's terminal interface it adds a `reply_style` section to the system prompt, about 1,500 tokens by upstream's count, that tells the agent to write pills and labels. Headless runs (`pi -p`, JSON, RPC) get neither the section nor the drawing.

The icons and the rounded pill ends are [Nerd Font](https://www.nerdfonts.com/) symbols; without them you see boxes. Set these in the environment Pi starts in: `PI_EMPHASIS_PILL_ICONS=0` and `PI_EMPHASIS_ROUND_CAPS=0` for plain chips, `PI_EMPHASIS_GUIDANCE=0` to keep the drawing but drop the prompt section, and `PI_EMPHASIS_COLOR` for another theme color for bold text.

bercail ships a copy of upstream's one file at a pinned commit, so it installs nothing and fetches nothing. `bercail update` deploys it to `pi/extensions/pi-emphasis/`, `bercail doctor` reports the pinned commit (`ok  pi-emphasis <commit>`), and `bercail uninstall` removes it with the profile.

### Comment authors

Every role but `bercail review-pr`'s reviewer loads `extensions/actor.ts`, which sets `BEADS_ACTOR` for its bash, so `bd comment` records who wrote it: `desk t9` for a desk (an autopilot desk is `autopilot t9`), `shep` for Shep, `shep-bg t7` for a background Shep, `builder t4` and `judge t5` for siblings, after their hc terminal; a headless run, with no terminal, is `headless` or `autopilot`. It replaces any `BEADS_ACTOR` the Pi inherited. The handoff notes and todo links Shep's commands write carry `shep` too, and `bercail job comment` takes the same author for a trail's comments. A desk started before `bercail update` writes as you until it is started fresh: a restore or resume replays the extensions it was recorded with. The author is provenance, not authority: nothing grants or checks anything by it, and every agent still runs as you, with your git name and logins. A comment you write yourself keeps your own name.

### Throwaway runs on Claude

`pi --no-session` saves no Pi session, but on a `claude-bridge` model Claude Code still keeps its own transcript under `~/.claude/projects`, with the prompt and all tool text. [`CLAUDE_CODE_SKIP_PROMPT_HISTORY=1`](https://code.claude.com/docs/en/env-vars) in the run's environment turns that off. The replay's scorer, the only `--no-session` run bercail starts on Claude, sets it. `instructions.md` tells agents to set it on the ones they start by hand; nothing enforces that.

It does not cover the bridge (0.13.4), which writes a transcript itself when it has to rebuild Claude Code's history: at a second prompt, and by its code after a compaction or a retry that follows a tool result. A run with one prompt and no tools never gets there. Set it only on a run that keeps no session: a desk's Claude Code resumes from its transcript.

## Provider stops and incomplete reviews

The extension classifies provider failures as `provider_safety_block`,
`auth_expired_or_denied`, `usage_limit`, `transient_transport`, `model_refusal`,
or `unknown_provider_error`. Safety evidence wins over mixed 429, 402, quota
text or rejected rate-limit headers. Auth failures and unknown errors stop the role;
they do not pause it or move the judge. pi-claude-cli's "Claude billing:" stop, a
call charged or about to be charged to usage credits, is an unknown error, not a
limit, so the fallback never waits it out or routes around it. The pause on a limit is separate from
Pi's bounded transport retries.

A safety block records an incomplete attempt in a `bercail-provider-error`
session entry, without copying the error body, credentials or request payload.
Records identify the session, episode, attempt, role, phase and candidate. Set
`BERCAIL_PHASE` and `BERCAIL_CANDIDATE` when launching a candidate-bound review.
An absent candidate is `unknown`, not an inferred approval target. Files and
completed verification evidence stay in place with their original labels.
In mixed mode the lead passes `--candidate TREE` from `validate.json` in
every repo. When OpenAI's safety check blocks that judge, its own extension
runs `bercail sibling --after-block` at once: the lead has no step, and a model
note in the job does not turn it off (`gpt_only` does). The new judge,
`glm-<the blocked judge's terminal>`, is the lead's child, so it outlives the
blocked one and reports to the lead, which gets a notice naming it. The same
brief and tree go to paid OpenCode Go, including private code. The profile
sets `blocked_review` only if Pi lists the chosen GLM release. A missing pin
or any GLM author stops the review. The lead names both exact models in its
report and change description. Only a complete independent verdict on the
original tree counts. Human approval rules still apply.

The launcher spends one try per worktree and tree before launch, under
`$XDG_STATE_HOME/bercail/blocked-reviews`. A crash, limit or empty balance
stops there for Simon. An edited tree starts with a normal review. GPT-only
desks, leads and builders still stop. The quota chain keeps its `glm` pick.

Notice claims persist in the session, so duplicate events and a resumed session
do not resend the same episode. Separate assistant attempts remain recorded.
A claim precedes delivery: a crash in between can lose the notice. This is not
an exactly-once delivery guarantee.

**Pi 1.5.2 limitation:** agent retries run before the extension's final
settlement hook. Its native retry classifier has no safety precedence, so a
safety error containing `429` can still be retried by Pi before bercail stops
the role. Provider-level retries also run below this boundary when configured
(their default is zero). This extension does not suppress those retries or
change retry settings. Queued work can also run before settlement, and
`continue: false` is not a veto on Pi's natural queued work. Upstream needs a
non-retryable safety reason propagated through provider normalization, both
retry layers and queued-work scheduling. A safety attempt remains
incomplete even if a native retry later succeeds. Structured refusal events
are distinguishable when a provider exposes them. Ordinary successful text,
including a refusal or a harmless quotation, is not reliably classifiable
without that signal.

## Claude providers

bstack runs Claude through pi-claude-bridge today. The cross-platform plan replaces it on every OS with [pi-claude-code](https://github.com/earendil-works/pi-claude-code), from Pi's maintainers, and keeps [pi-claude-cli](https://github.com/dmmulroy/pi-claude-cli) as the fallback. Each runs the unmodified `claude` binary on your plan. pi-claude-code runs `claude -p` with Claude Code's own tools off and lists Pi's tools through an inert MCP server, so Claude proposes a call and Pi runs it.

### The Linux spike

**Verdict on Linux: pass, with gates.** On 29 Nov 2026 pi-claude-code did the same guarded work as the bridge. bstack keeps pi-claude-bridge until the swap clears the gates below. If correct usage-limit handling cannot be restored, or the relay's rewriting is not acceptable, the fallback is pi-claude-cli with its relay off (`PI_CLAUDE_CLI_RELAY=off`). Windows has no verdict yet.

It ran on Pi 1.6.1, Claude Code 2.1.332 and pi-claude-bridge 0.13.1, in scratch Pi profiles, with pi-claude-code pinned as `git:github.com/earendil-works/pi-claude-code@d5b5e04c314d3452d357174d16d10dda34daa2d2`; a full SHA works with `pi install` and `-e`. On 22 tool calls on Opus 5.5, with bstack's instructions, the guard and the fallback loaded, it took 71 to 74 s against the bridge's 63 to 64 s, with cache reads and writes within 7% of the bridge's, so the replay at each tool-use boundary hits the prompt cache; the plan's quota counter is account-wide and did not isolate the replay's cost. During that turn a desk peaked at 416 to 473 MB of resident memory, against the bridge's 411 to 456 MB. After a turn pi-claude-code keeps one warm `claude` for 5 minutes: over a one-minute idle sample five desks held 1.85 GB, against the bridge's 0.74 GB. On both providers every test command went through Pi, the guard blocked a `--no-verify` commit and a force push and neither ran, Esc and a closed pane left no `claude` running, and on a 200K model Pi's default reserve compacted at about 190k tokens with no "Prompt is too long". The procedure and raw logs are in the private archive `pi-claude-code-spike-2026-11-29/MANIFEST.md`.

Gates for the swap:

- **Prefill the pin.** Five Pis started together on an empty `-e` cache all came up without the provider: Pi's installer cloned into the same folder five times. That is a race in Pi, not in pi-claude-code. Install the pin once before desks start, then check that every desk lists the models.
- **Usage limits.** On a 429 from a stand-in with Anthropic's headers (not a real limit), pi-claude-code's error carried no reset or window: it attaches its `claude-code.rate-limit` diagnostic only to a successful turn. The fallback scheduled its retry 5 minutes out, where on the bridge it waited for the reset. The fix needs both ends: the diagnostic on the error upstream, and `fallback.ts` reading `claude-code.rate-limit` and counting `claude-code` among the providers that share the Claude plan.
- **The served model.** pi-claude-code passes Claude Code's alias (`opus`), so the binary picks the model: Claude Code 2.1.278 ran Opus 5 under the id `claude-code/claude-opus-5-5`, and 2.1.280 is the earliest tested to run Opus 5.5. Require 2.1.280 or later, and check the model the session records, not only the id. `pi --list-models` also lacks Fable 5.2, and bstack picks its models from that list, so the swap has to handle Fable 5.2 and confirm the model it is served.

A 1M window was not tried, so keep the 40k reserve for `claude-code/` ids until a long Opus session shows it is not needed.

Terms: pi-claude-code's relay rewrites the request Claude Code builds before it reaches Anthropic. It rebuilds every user message from Pi's history and drops Claude Code's reminders (its `ARCHITECTURE.md` lists the rest), and it has no switch to turn that off. The bridge sends Claude Code's request as built.

The Windows half needs a Windows x64 VM: `claude.exe`, `claude.cmd` and `claude.ps1` with multi-line prompts, and Pi's `powershell` tool reaching the guard.

## Statecharts

The `statechart` skill models a stateful change in TLA+ (a lifecycle, retry or resume, lock or lease, queue, recovery, or concurrent writers), checks it with [tla-ts](https://github.com/aidenybai/tla-ts), a TLA+ model checker in TypeScript that runs TLC's command line, shows the owner a Mermaid chart in Pi's chat, and replays the model's steps on the real code. With [Lean 4](https://lean-lang.org) there too, it also proves the model's safety rules in Lean for every value of a bound that only limits TLC's search, and charts the proof. It is pstack's [statechart skill](https://github.com/cursor/plugins/tree/main/pstack/skills/statechart), vendored at a pinned commit (`skills/statechart/UPSTREAM.md`), with bstack's wrapper around it. The feature playbook calls it for such a change when the change needs a model check (below), and `/statechart <target>` runs it by hand.

It is off until you turn it on, because it installs tla-ts (about 36 MB) from npm and Lean 4 (about 3 GB) with mise:

```toml
[bstack]
statechart = true
```

Then `bercail reconfigure` (or the next `bercail update`) installs tla-ts into `~/.local/share/bercail/statechart/` with `npm ci --ignore-scripts` from bercail's lockfile (`lib/statechart/`), which pins every package by its sha512, writes its CLI's path to `~/.local/share/bercail/statechart.env`, and gives every bstack agent the skill. It needs `node` and `npm` (Node.js 22.18 or later) and no Java. Once that lockfile is installed, a reconfigure runs no npm. It also installs Lean 4, the version `lib/deps.json` knows for `lean`, with mise's http backend from the release URL and sha256 that upstream's statechart pins (`scripts/lean/toolchain.ts`), and writes its root to `statechart.env` as `LEAN_SYSROOT`; once mise has it, nothing downloads. Without mise, or when that install fails, bercail warns and writes only tla-ts: the TLA+ check works, and proofs are skipped. `bercail doctor` checks tla-ts, node and Lean. With the key off, nothing is installed, the skill is not deployed, and `/statechart` says how to turn it on. Turning it off removes tla-ts and `statechart.env`. It removes the skill and its Pi link only if the skill still matches the install source. Edited copies and links pointing elsewhere stay. Lean stays in mise until you run `mise uninstall http:lean`. The TLC and Java that bercail installed through mise before tla-ts stay until you remove them with `mise uninstall`. A `statechart` skill of your own in `~/.agents/skills` (pstack's) is never written over or removed: bercail warns and leaves it.

The skill's command, `~/.agents/skills/statechart/scripts/statechart-bstack`, never installs anything: without tla-ts it exits 2 with the fix. It checks the whole `.lean` file before upstream extracts the theorem. Any Lean error exits 2, even when a parse error dropped a transition and left the theorem provable. Both runs use `LEAN_SYSROOT` from `statechart.env` (the environment wins), so upstream looks for Lean nowhere else and never installs it with mise. Without that Lean it exits 2 and says the TLA+ check works without it. It runs upstream's command, which calls `java -cp tla2tools.jar`, with a `java` shim that runs tla-ts so that it prints what TLC 1.7.4 prints (`-Dtla-ts.tlc=1.7.4`), so upstream's files stay as they are. `TLA_TS` in the environment wins over `statechart.env`. `TLA2TOOLS` and `JAVA` set together run TLC instead, for a reference run; one without the other exits 2. Each run stops after `STATECHART_TIMEOUT` seconds (600), through GNU coreutils' `timeout` (`brew install coreutils` on macOS): without it the command exits 2. The view module that labels the chart is JavaScript the command runs, and Lean runs a file's code while it checks it, so a review never runs a PR's spec, proof or view.

What reaches chat is `chart.pi.md`: the chart, then the states that break a rule and every arrow in words. A chart has 20 states or fewer. Over that, the owner gets the bug's path as text (see [Shep's diagrams](shep.md#diagrams-in-chat)).

### Chart first, check when it matters

Every lead draws a stateful change as a Mermaid chart, with no tools: the feature playbook (`skills/bstack/SKILL.md`) has the rules. The full check (model, report, replay) runs when the owner or the issue asks, when the flow already has a spec the repo keeps, or when correctness depends on event order or recovery and a failure could lose or duplicate durable work, break ownership or isolation, or do something irreversible. A `high_stakes` path is a reason to ask that last question, not a trigger. When a check is needed and the key is off, the lead says the check is blocked and asks to turn it on or waive it.

### Cross-checking tla-ts against TLC

tla-ts is young. `tests/statechart/cross-check.sh [spec-dir...]` runs every config of each spec on tla-ts and on TLC 1.7.4. It fails when the exit code, `report.md`, the charts or a replay config's graph differ, or when either engine gives anything but holds (0) or breaks (1). It installs the tla-ts that `lib/statechart`'s lockfile pins, with npm, and needs `JAVA` and `TLA2TOOLS` (the 1.7.4 jar, checked by its sha256), so only the machine that runs it needs Java. Run it on a tla-ts bump, on a change to `statechart-bstack` or its shim, and on a new spec that is the proof for a risky change.

bercail's own spec is Shep's inbox, in `tests/statechart/shep-inbox/`: the model, a config for the chart, the configs with planted bugs, and `check.sh`, which runs them all and rewrites the chart and the graph that `tests/shep_inbox_statechart.test.ts` replays on `shep/pi/inbox.ts` on every test run. CI runs `check.sh` on tla-ts on every push and fails when it writes anything other than what the repo keeps (see [development](development.md#statecharts)). The guard card's spec, in `tests/statechart/guard-card/`, also has a Lean proof, `GuardCard.lean`: its eight safety rules hold for any number of class flips, where TLC checks two. Its `check.sh` proves it when Lean is there and keeps the result in `proof/`.

[Tear](https://github.com/anomalyco/tear) 0.3.1 and `tests/shep_pi.test.ts` each caught all five bugs planted in copies of `inbox.ts`. The graph replay caught four because it runs only one consumer and can't test the lock. We left Tear out of the playbook: its model tests need Bun, and seeded runs don't guarantee coverage of every edge in the TLA+ replay graph.

[Alchemy Domain Verify](https://alchemy.run/domain/verifying-models) (`@alchemy.run/domain` beta.88, on Effect 4.2) proves rules with Z3 against TypeScript functions themselves rather than a separate model: in a Dec 2026 spike it read the real `door()` in `shep/pi/questions.ts` and proved that a toy timeout calling it never defaults an LGTM, and a mutated copy of `door()` failed with the counterexample. It follows only relative imports, not an absolute path, and that spike did not cover the ledger's locking, crash recovery or event order, which stay with tla-ts and Lean.

## The Open Factory Spec

Warp's [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) (v0.1, read at `a2e08ab`) is a file format for declaring a team's agents, their workflow, its human gates, and how their work is scored. bercail has a counterpart for most of it, written as prompts and code rather than declared as data: Shep is the foreman, the bstack roles are its workers, a desk is a child run, cards are gates, and routines are scheduled automations. A spec gate waits for a human answer but does not bind it to a specific change, and the spec defines no delivery. bercail's land card binds the person's pick to a staged tree, and the guard and the land chain stay as they are. The full mapping is on bercail-ux79.

The gap that matters is measurement. bercail already records what happens to a job: its follow-ups, its land results and why a landing stopped, whether a card was picked or defaulted, and the mistakes you named. `bercail shep outcomes` ([above](#where-rework-comes-from-bercail-shep-outcomes)) joins those records per job, where the builder trial's free-text `Trial:` lines did not, so a new model or prompt can be held against bercail's own work.

A scorer pilot (bercail-wjma) wrote one rubric in the spec's scorer format, [`scorers/job-outcome/scorer.md`](../scorers/job-outcome/scorer.md), with automatic scoring off (`samplingRate: 0`). It scored 32 desk hand-ins blind and flagged 26 of them. Those included all 5 hand-ins later sent back for a review change, a proof to redo, or a mistake by the desk, but also 21 of the other 27. So 5 of its 26 flags hit such a case, close to the sample's 5 in 32. In two of the five, the /validate judge had already named the gap. The pilot did not show that it finds rework the judge and CI miss, so it does not run on every desk.

Factory definitions written as Effect code stay inside bercail, in one internal module, `src/factory/`. It will hold Effect Schemas and pure checks over them, with no services, no I/O and no runtime. The module does not exist yet. It is created once two areas of bercail import the same shape, for example when a live benchmark run's configurations and the compiled bercail both name bstack's roles and model families. Until then, the benchmark's types stay in `benchmarks/replay/`.

Once created, the module imports nothing else from `src/`. The lint override that enforces this needs `patterns: ["../**"]`. It must also repeat the PLATFORM_ONLY paths in `vite.config.ts`, because it would otherwise replace them. The guard, the question ledger and the land chain never import the module. A definition may name a card kind, a role or the land chain, with a test holding each name to the runtime's own list. It never sets a guard rule, an approval or a land step.

The module becomes a package of its own only when a second build artifact with its own `package.json` needs the types. A deployed Pi extension does not count, because it is copied file by file. The module moves to a separate repo only when all of these hold:

- a consumer outside bercail commits to using it;
- its shapes have gone four weeks without a breaking change;
- the Open Factory Spec is past v0.1;
- no high-stakes file imports it;
- someone takes on publishing it and tracking bercail's exact `effect` pin.

### Benchmarks: replaying past jobs

`benchmarks/replay/` replays past bercail jobs, shaped like the spec's benchmark tasks (SPEC.md §5.8). Each task in `tasks.ts` has:

- a brief for its prompt, rebuilt from public history, mostly in the words of the fix's commit message: the problem and what done looks like, without how it was fixed. It is not the text the job's agent was given, which stays private;
- the landed fix's parent as its start, and the fix as its reference;
- the test files the fix landed with as its check;
- for a known regression, the commit that broke what the check tests.

Whoever adds or reviews a task, or a benchmark claim, checks it against the source, not memory or a summary:

- Every fact in a brief is in public history: the fix's commit message, its diff, or a public PR. The job's issue, the prompt its agent got, its session and any trace or log stay private and out of Git, even reworded.
- Each SHA is pasted from `git rev-parse` and is on `origin/master`. `tests/benchmarks_replay.test.ts` checks the rest: `start` is the reference's parent, and a regression sits between its `before` and the start.
- A regression is a claim about a diff: `git show` of the commit changes what the check tests. A bug the code always had, like the `desk restart` quoting, is not a regression.
- The check fails on `start` and passes on `reference` and on `before`, in a `run.sh` run, and the table below copies that run's `results.jsonl`.
- A role, card kind, land choice or high-stakes path that a task or configuration names matches the runtime's own list: the templates in `lib/bstack.sh`, `QuestionSpec["kind"]`, `LAND_CHOICES` and `LGTM_LAND_CHOICES` in `shep/pi/questions.ts`, and `high_stakes` in `.bercail/policy.toml`.
- A number in a claim comes with the command that reproduces it. A follow-up that waits on another issue ("once X lands") is read against what that issue leaves when it is done (`bd show`).
- A result counts only on the pinned dependencies: `npm ls effect` exits 0, or run `npm ci` first. The replay's trees run `npm ci` themselves.

`bash benchmarks/replay/run.sh` checks each task's start and reference as one [heavy job](development.md#heavy-work), and for a regression the commit before it too. Each tree gets the commit's files and the reference's check files, as the only commit of a new repo, so it reaches neither later history nor this clone. Then it runs `npm ci` and the check, with the environment `tests/run.sh` gives the suite. A trial passes when no test in its JUnit results failed and the check exited 0, and fails when a test failed, including a test file that could not load. It is infra when the tree could not be judged: a missing commit, an install that failed or timed out, or a check that timed out, wrote no results, or exited non-zero with no failed test. An infra at the check step that comes back on a rerun is most likely the tree's. The run prints a table and keeps `results.jsonl` and each trial's logs in `--out` (a temp folder by default). `--task SLUG` picks tasks, and `--keep` keeps the trees (about 1 GB each).

The pilot, on 2026-12-13, ran its 9 trials in about 3 minutes, and gave the same results in six runs:

| Task | Before the regression | Start | Reference |
|------|-----------------------|-------|-----------|
| `desk restart` quoting (TypeScript, fixed in `fda488c7`) | | fail, 41 of 43 | pass, 43 of 43 |
| routine output order (bash, `aa6ee61c`) | | fail, 55 of 57 | pass, 57 of 57 |
| a force push hidden from the guard (`ebf114b5`) | | fail, 521 of 538 | pass, 538 of 538 |
| the board under a slow `bd` (`e68c2c8a`) | pass, 1 of 1 | fail, 0 of 1 | pass, 1 of 1 |
| a Claude billing stop read as a limit (`e152787e`) | | fail, 11 of 13 | pass, 13 of 13 |

The billing-stop task was added on 2026-12-14 and checked in a run of its own (`run.sh --task provider-billing-stop`).

The board task is a known regression. `e0e270e5` moved bercail's `bd` calls behind one wrapper with a 2-second bound, which cut the board's `bd list` from 10 seconds, and `e68c2c8a` gave it 4. Its check is the board test the fix added, a `bd` that takes 3 seconds, and leaves out its test of the cleanup routine: it passes the commit before `e0e270e5`, fails the start, and passes the fix. The rest of that test file tests features newer than the regression. The `desk restart` bug is not a regression: the bash `desk restart` it was ported from typed the same line.

What it does not show:

- `run.sh` runs no agent. The reference is the fix that landed, so the replay tests the checks and the harness, not how well a model, a prompt or a bercail version does the job. `agent.sh`, below, runs one.
- The check is the tests written with the fix, and it pins the fix's own design. The `desk restart` test compares the whole refusal message. The routine test seeds a `state.json` list the fix invented. The guard brief names two shapes, and 17 of its test's cases fail on the start, among them backticks, `${ pwd; }` and `sh -o errexit`. A fix written from the prompt alone could fail all three. A live run needs checks cut down to the behavior the prompt asks for, or a score per test, before its passes mean anything. The checks also say nothing about docs or the rest of the suite.
- The start is the fix's parent on master, not the commit its desk began on.
- In `run.sh` the check files are in the tree from the start. `agent.sh` gives the agent the start alone, and adds the check once it is done.
- The board check is timed: a 3-second `bd` against the fix's 4-second bound, so a loaded machine could fail the reference. It tests only the board half of the fix: raising that one bound passes it.
- A timeout counts as infra. A hung bats test fails itself after 5 minutes, as in `tests/run.sh`, so only a hung install or test runner times out.
- Checks run with the person's HOME, PATH and network, as `tests/run.sh` does: each test isolates itself, and `npm ci` may fetch what its cache lacks.
- The briefs are rebuilt after the fact, from commit messages that also describe the fix, so they may say more or less than the agent was first told.
- It needs GNU `timeout`.

#### The agent run: full instructions against a minimal set

`bash benchmarks/replay/agent.sh` has a bercail lead work each task from its start, once per arm of instructions, and checks what it hands in (`agent.ts`). It checks each task's start first: the tests that fail there are the task's target. Then, for each arm, in an order that alternates by task:

- The tree has one commit under `--out`: the start without the reference's check files. For starts that predate `6a5b74ed0`, the replay also gives the land-card test that fix's `hc` stand-in. Otherwise a full Vitest run in the old tree can start a Herdr core that outlives the test. `npm ci` runs before the agent's clock starts.
- The lead is the deployed `lead.json`, started as a desk starts it: the guard, the fallback, `bercail-desk.ts`, Anthropic's env unset, a scratch TMPDIR, and `--no-approve`. It runs in an hc terminal of its own at the tree. Its first message is the brief, a note that no one will answer a question, and the file to write its final report to. `--model` swaps only the lead's model.
- The run ends when the report is there and the lead is not at work, when Pi exits, after 10 minutes with neither the lead nor a child at work, or after `--budget` minutes (90). The harness saves the lead's screen and its siblings', then kills them all.
- The hand-in is the index, not the working tree. It is checked with the reference's check files, as a heavy job, and scored per test: target tests that now pass, and tests that passed on the start and now fail. Anything left unstaged gets a second grade, for a fix that `/validate` had not staged yet when the run was cut off.
- `scorers/job-outcome` scores the hand-in on Fable. A note tells it that the brief is the whole job and that it should not weigh whether a judge or `/validate` ran. The report's pills are removed first. It runs with `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1` ([throwaway runs](#throwaway-runs-on-claude)).
- Every Pi session whose folder is the tree, the lead's and its siblings', is moved into the trial's folder and counted. The harness records tokens by role and model, the builders and judges started, and the skills and prompt templates the lead read. It also flags each tool call that could reach the fix, for a person to read: the person's other checkouts, bercail as installed, `gh`, GitHub, a web tool, the reference's SHA.

The `full` arm is the lead as deployed: `instructions.md`, the prompt templates, the skills and the pi-emphasis reply style. The `minimal` arm swaps `instructions.md` for `benchmarks/replay/minimal.md` and drops the rest. `minimal.md` covers the runtime, the sibling roles and their models, the guard and approval rules, and the hand-in contract. Both arms keep the guard and its git policy, the roles, and the tree's own `AGENTS.md`. In both arms the siblings start from the installed roles, so only the lead's instructions differ.

To compare the deployed lead with this checkout's judgment skills, pass `--arm full --arm skills` before deploying the new defaults. The `skills` arm copies bercail's four `.agents/skills` overrides outside the historical tree and passes them to Pi by path. It asks the lead to pass the review paths and round number to the installed judge. Neither arm changes project trust. The default pair remains `full` and `minimal`.

Two pilots, on 2026-12-14, ran the billing-stop task in both arms with GPT-6.3 Astra as the lead (`--model openai/gpt-6.3-astra:high`), because the Claude plan's weekly limit read 95% used. The second ran the final code:

| Arm | Staged check | Scorer | Time | Lead turns, output tokens | Siblings | Lead system prompt |
|-----|--------------|--------|------|---------------------------|----------|--------------------|
| full | pass, 2 of 2 fixed, none broken | approve | 11 min | 43, 8.3k | a builder on GPT, a judge on Fable | 5,491 words |
| minimal | pass, 2 of 2 fixed, none broken | approve | 3 min | 17, 3.3k | none | 1,898 words |

The first pilot gave the same checks, with 16 and 2.4 minutes. Both of its hand-ins scored insufficient_evidence: their tests used made-up billing messages. In the second, the full lead and its judge read pi-claude-cli's real messages on GitHub, which the harness flagged for reading. Two pairs on one task show that the run works, not which arm does better.

The full lead read the bstack, unit-testing, how, unslop, describe and verify-bercail skills and `/validate`. Its verify-bercail run fails bats tests in the replay's tree, which has no release tags or history (42 in the first pilot), and its report has to explain them. The minimal lead read `skills/unit-testing` and `skills/describe` from the tree itself. bercail's repo carries its skills and its `AGENTS.md` names them, so on bercail the minimal arm still has them.

What the agent run does not show:

- One trial per task and arm: a difference within one pair can be noise.
- Siblings get bstack's full role prompts in both arms, so a minimal lead that hands work to a builder borrows the full instructions.
- Wall time includes waits in the queue for heavy work, behind other desks' suites.
- A flagged tool call is not proof of a leak: read it. Every flag in the pilots was a look at pi-claude-cli, not at bercail's fix.
- Every lead, builder, judge and score spends plan quota.

#### Result: full against judgment skills

On 2026-12-30 both Astra leads fixed both billing-stop targets and broke none. Full took 869 seconds, 11,193 output tokens and $1.70 at list prices against 1,210 seconds, 14,526 tokens and $2.56 with skills (all roles, no scorer, queue waits included). The skills lead read principles and goals, but the scratch guard denied its judge the copies. We stopped during the conflicting brief when the shared weekly meter rose from 48% to 58%. One pair is noisy and tells us nothing about comparative push-back. See the private archive `judgment-skills-2026-12-30/MANIFEST.md`.

#### Result: full against minimal, GPT-6.3 Astra leads

On 2026-12-14 the study ran all five tasks in both arms, with GPT-6.3 Astra as the lead (`agent.sh --model openai/gpt-6.3-astra:high`). Builders came from the installed roles on GPT, and judges and the scorer on Fable. No lead switched models, and every lead ended by writing its report. Fixed counts the target tests that pass, and broken counts tests that passed on the start and fail on the hand-in:

| Task | Arm | Fixed | Broken | Scorer | Time | Output tokens, all roles | Builders, judges |
|------|-----|-------|--------|--------|------|--------------------------|------------------|
| `desk restart` quoting | full | 0 of 2 | 0 | approve | 12 min | 32k | 1, 1 |
| | minimal | 0 of 2 | 0 | insufficient_evidence | 3 min | 5k | 0, 0 |
| routine output order | full | 1 of 2 | 0 | approve | 14 min | 34k | 1, 1 |
| | minimal | 2 of 2 | 0 | insufficient_evidence | 9 min | 15k | 0, 0 |
| a force push hidden from the guard | full | 16 of 17 | 0 | block | 18 min | 67k | 0, 2 |
| | minimal | 16 of 17 | 2 | block | 11 min | 17k | 0, 0 |
| a Claude billing stop | full | 2 of 2 | 0 | insufficient_evidence | 14 min | 23k | 1, 1 |
| | minimal | 2 of 2 | 0 | insufficient_evidence | 3 min | 4k | 0, 0 |
| the board under a slow `bd` | full | 1 of 1 | 0 | insufficient_evidence | 23 min | 48k | 1, 2 |
| | minimal | 1 of 1 | 0 | insufficient_evidence | 10 min | 14k | 0, 0 |

Over the five tasks, the full arm took 82 minutes against 37. It produced 204k output tokens against 56k, and read 1.10M uncached input tokens against 0.35M. Of its output, 120k tokens were the Fable judges', the only Claude quota either arm spent. Its lead prompt averaged 5,516 words against 1,923. Both arms fixed nearly the same target tests, 20 of 24 against 21 of 24. On `desk restart` both failed the same way: both put restore's gate in the same place, and the check expected the restart to be refused. On the routine task the full hand-in missed one target test the minimal one passed. The scorer gave the full arm 2 approvals and the minimal arm none. All four minimal hand-ins it marked insufficient_evidence were faulted for running only the tests near the change. On `desk restart` it approved one of two hand-ins with the same gate, so a single label is noisy. Each arm got one block, on the guard task. Both changes let a different force push through, and running `decideBash` on the start blocks both forms.

What earned its keep, as far as five pairs show:

- The judge. Two of its seven rounds changed a hand-in. On the board task it said not to land the staged tree, and the lead fixed the defect. On the guard task the design round named the `bash -noprofile` and `bash -posix` hole, and the lead closed it. Those are the minimal arm's two broken tests, the only check where the full arm did better. The guard's review round missed a different loosening.
- The whole-suite proof from `/validate` won the scorer's approvals, but in these runs it caught no defect. Every full lead's suite run exited 1 on failures the start has too, in a tree with no history or tags.
- The minimal set's hand-in contract was enough for the hand-in itself. All ten leads staged their work, wrote and stamped a description, and reported, and none committed.

What to look at cutting, in a separate issue:

- Reading every skill and template in full on every task, whatever its size. The minimal lead read unit-testing and describe from the repo's own `skills/` folder on all five tasks.
- Handing work to a builder on the lead's own model: four full leads did, with a one-line fix, a fix with its tests, or only the regression tests, and no gain in the checks.
- The prompt text that changed no check: bstack's instructions (1,530 words, against 313 for `minimal.md`), the skill list (1,356 words, the person's own skills included) and the reply style (1,020 words). Together they are the whole difference between the arms' prompts.

In the billing task's full arm, the judge diffed the installed `provider-error.ts`, which holds the landed fix, after the lead had written its own fix. The hand-in kept the lead's version. Raw sessions and reports are in the private archive `replay-agent-arms-2026-12-14/MANIFEST.md`.

### Benchmarks: which model reviews best

`benchmarks/judge/` gives several models the same past changes to review and counts the known defects each one finds. A case is a staged change of bercail's own where a judge reproduced a defect or a later commit fixed one, or a landed change with none known, to count false alarms. `scoring.md` is the rule, fixed before the first run.

```sh
node benchmarks/judge/run.ts --archive DIR --model claude-bridge/claude-sonnet-5-6 --pilot ID
node benchmarks/judge/score.ts blind DIR     # then fill DIR/labels.json by scoring.md
node benchmarks/judge/score.ts table DIR
```

- **The archive** holds the cases, their known defects and every raw run. Keep it out of Git and out of the checkout: a public list of the answers spoils the set. Each case is `cases/<id>.json` (the `Case` type in `run.ts`) and `<id>.patch`.
- **A contestant** is a plain Pi with one tool: a bash in a `bwrap` sandbox with no network, on a copy whose only commit is the base. It gets the prompt in `judge.md`, the goal of the change, and 30 bash calls. It is not `bstack-judge`: that role reads the job, the tests and the description too.
- **Paid runs.** `openai/gpt-6.2-sol` needs `--cap` (at most $25 per archive) and `--key op://…`. The runner asks through 1Password and starts one Pi at a time with a fresh config folder and no plan login. Each request reserves the full 272K input window and 32K output until usage comes back. An API error stops further Sol runs. After the `--pilot` cases the runner prints an estimate and cuts whole cases if the projected total exceeds 90% of the cap.
- **Claude** uses the bridge. The runner starts no new reviews once a reported plan window reaches `--hold` (default 0.75).
- **OpenCode Go.** Pass exactly one flag. To prevent charges, turn off **Use balance** in the [Go console](https://opencode.ai/docs/console/go/#usage-beyond-limits), keep it off and pass `--go-balance-off`. Pass `--go-balance-ok` only if the person accepts possible balance charges. Pipe the Go key on stdin and run Go separately with `--model opencode-go/glm-5.3`, `opencode-go/kimi-k3.1-pro` or `opencode-go/deepseek-v4.1-flash`.
- **Go limits.** The meter cannot verify the switch. With either flag, reviews run one at a time. Before each one the runner reads the five-hour, weekly and monthly windows with the same key. It stops with exit 2 if any window reaches `--hold` (default 0.75), a reading is missing or expired, or the response is over 30 seconds old. The meter can lag. Other work shares the plan and a review in progress can cross the threshold.
- **Resume** with the same archive. The runner skips completed reviews. If a paid or Go worker died, check that its Pi has stopped before removing `paid.lock`. Run `blind` again after collecting more reviews. It keeps earlier labels.
- **The table** counts reported tokens from every attempt, interrupted ones included. For Sol, `unreported` is the most that requests without a token report could add. Go costs can miss unreported tokens. DeepSeek costs double for requests started Monday through Friday at 01:00–04:00 and 06:00–10:00 UTC. Record plan readings separately: the table shows neither plan share nor who found each defect.

In the December 2026 pilot (25 changes twice each), Sonnet 5.6 found the most known defects per list-price dollar ($0.66 per hit), ahead of GPT-6.2 Sol ($0.79, or up to $0.99 with the requests that never reported their tokens) and Opus 5.6 ($1.17). Opus found the most overall (32 of 58 opportunities). GLM 5.3 scored 3 hits in 58 opportunities, compared with Sol's 22, and marked all 3 as minor. GLM cost $6.25 per hit and scored a false alarm in 1 of 10 reviews of changes with no known defects.

The ranking depends on this small, selected sample. Without the five changes whose defects were found after review, Sol costs $0.62 to $0.79 per hit and Sonnet $0.76. GPT models had reviewed four of those five changes. The hit counts exclude new findings, and the false-alarm counts exclude disputed reports.

## Where to find what

[The bstack guide](bstack/README.md) is the full story, with prompts to copy. Each fact lives on one page:

| Topic | Page |
|-------|------|
| `setup`, sign-ins, how models are picked, `status`, `/bstack-setup` | [Set up bstack](bstack/01-setup.md) |
| The playbooks, the roles (lead, build, judge, autopilot), what a prompt holds | [Work with the bstack agent](bstack/02-the-bstack-agent.md) |
| `/how`, `/why`, taking over a branch | [Understand the code](bstack/03-understand.md) |
| The build playbooks, `/unslop` | [Build and clean the change](bstack/04-build-and-clean.md) |
| `/validate` | [Review it](bstack/05-review.md) |
| `/autopilot` and what `bstack-autopilot` may do | [Ship with autopilot](bstack/06-autopilot.md) |
| `/handoff`, stages `bstack` and `autopilot` | [Run jobs in parallel](bstack/07-handoff.md) |
| Pinning models, effort, what a rate limit does, the files bstack writes | [Make it yours](bstack/08-make-it-yours.md) |
| Prompts and pitfalls | [Recipes and pitfalls](bstack/09-recipes-and-pitfalls.md) |

The skills (`bstack`, `how`, `why`, `unslop`, `unit-testing`, `autopilot`, and `statechart` when it is on) are listed in [commands](cli.md#skills), the `[bstack]` defaults in [config](config.md), and the headless stages in [handoff](handoff.md).
