# config

`~/.config/bercail/config.toml`:

```toml
[layout]
review = "tuicr"                     # or a command of yours
auto_review = true
focus_follows_mouse = false        # true: the terminal under the pointer gets the keyboard

[bstack]
claude = ""
gpt = ""
effort = "high"
lead = "claude"
build = "claude"
judge = "gpt"                        # GPT reviews; Fable stands in while it is limited
statechart = false                   # true: the statechart skill, with tla-ts and Lean 4

[git]                                # optional, one line per main checkout
"~/Work/some-repo" = "gh"              # gh | gt | origin | entire

[policy."~/Work/some-repo"]          # optional: your override of that repo's git policy
push = "branch"

[desk_secrets."~/Work/some-repo"]    # optional: a 1Password service account for that repo's desks
op_service_account = "~/.config/bercail/secrets/some-repo-agents.op"   # a path, never the token

[shep]                               # optional: Shep's compaction and dispatch
compact_at = 250000                  # context tokens at which Pi compacts Shep
keep_recent = 50000                  # recent tokens kept word for word
rollover = false                     # true: a fresh session instead, and each new day
spawn_timeout = 600                  # seconds task dispatch gives handoff-spawn to start a desk
decision_timeout = 30                # minutes a two-way door waits for you, then takes Shep's pick; 0: never

[tests]                              # optional: bercail's own test runs, in a checkout of it
slots = 2                            # tests/run.sh and verify-bercail runs at once; more wait for a slot

[routine.my-check]                   # optional: a routine, one table each
command = ["~/bin/my-check", "--json"]   # or run = "<built-in>"
every = "1d"                         # or at = "07:30"

[routine.issues]                     # optional: the issues built-in, with its defaults
run = "issues"
every = "4h"
repo = "~/Work/bercail"              # the main checkout whose issues it reads
label = "routine"                    # only issues with this label
source = "beads"                     # bd; or "command", with source_command = ["~/bin/my-issues"]

[herdr]                              # optional: bercail on another Herdr machine
backend = ""                         # its name in `hc machine ls`; empty: this computer
```

After you edit it, `bercail reconfigure` re-reads it, refreshes the skills and bstack, and installs Pi and the review tool if they are missing, and tla-ts and Lean 4 when `statechart` is on. The desk always runs bstack's Pi lead. What the `[bstack]` keys do (pins, `effort`, roles) is in [Make it yours](bstack/08-make-it-yours.md#models-and-roles), and `statechart` in [statecharts](bstack.md#statecharts); `review` and `auto_review` in [review](review.md), `focus_follows_mouse` in [focus follows the mouse](#focus-follows-the-mouse); `[git]` in [handoff](handoff.md#git-backend); `[policy."<path>"]` in [git policy per repo](#git-policy-per-repo); `[desk_secrets."<path>"]` in [a desk secret per repo](#a-desk-secret-per-repo); `[shep]` in [Shep's compaction](shep.md#compaction), read at Shep's next start, except `spawn_timeout`, read by each [task dispatch](shep.md#dispatch), and `decision_timeout` in [reversible questions](shep.md#reversible-questions), read by Shep at its next start and by each `bercail shep question`; `[tests] slots` in [test slots](development.md#test-slots), read by each test run; `[routine.<name>]` in [routines](routines.md), read by each `bercail routine` command; the old `[todo]` in [todos](#todos); `[herdr]` in [bercail on another machine](#bercail-on-another-machine), read by the layout's mods when the window opens.

Those are all the keys bercail reads. `bercail doctor` names any other key in the file (`unknown  [shep] session (nothing reads it)`), a `[git]` value that is not a backend, and a line it cannot read; none of them counts as a failure. `bercail config get <section> <key>` prints one value as bercail reads it. `bercail config set <section> <key> <value>` and `unset <section> <key>` change one of those keys and print the lines they changed ([cli](cli.md)); Shep's goes to a [guard card](shep.md#guard-asks) that waits for your Allow, and other agents may not run them. bercail itself writes only from a terminal or with the card's `--expect`, so from a shell with no terminal, such as an agent's, a command an older guard let through prints its diff and changes nothing. That stops a mistake, not an agent set on it: `--expect` pins the diff, not who runs it. The file is read as a subset of TOML: quoted and `"""` strings, `true` and `false`, whole numbers, and one-line arrays.

## Git policy per repo

Each repo can say how its agents push and release, in `.bercail/policy.toml`, committed so the team shares it. bercail's own is in this repo:

```toml
push = "main"               # ask | branch (any branch but main/master) | main (main too)
integrate = "direct"        # pr (a PR the person reviews) | direct (straight to main)
pr_draft = false            # open PRs as drafts
release = "Bump the version in lib/common.sh, ..., then tag it v<version> and push the tag."
agent_may_release = false   # may an agent tag and release without a prompt
merge_reversible = false    # is a merge or land here a two-way door: may Shep's question about it default
rebase_keeps_pick = true    # may a commit, merge or land card keep its pick when the same patch moves onto the trunk tip
shep_may_run = []           # any of "cleanup", "trail link", "trail merge": Shep runs them here with no guard card, while the repo reads private
production_scripts = []     # scripts that change production or read its secrets (["scripts/seed-prod.ts"]): the guard asks before one runs
pr_template = ""            # the PR template to follow, or "none"; empty finds .github/, the root, then docs/
provenance = "line"         # line | trailer (Assisted-by:, Reviewed-by:) | none: the "written with" line on each description
review = "by-stakes"        # always | by-stakes | none: which changes wait for your LGTM before they land
# git glob pathspecs, one a line (or a one-line array): what makes a change high-stakes
high_stakes = """
lib/policy.sh
workers/
"""
diff_budget = 400           # lines one change adds and removes before /validate warns
review_budget = 1000        # lines waiting on your review before Shep warns at a new desk
required_ci = [".github/workflows/ci.yml"]  # the workflows whose push runs must pass before one pick lands a change
rules = """
Free text: commit style, gh or gt, who merges.
"""
```

`required_ci` is a one-line array of workflow files under `.github/workflows/`, each once; anything else is ignored with a warning. It is empty by default. Once it names a workflow in a trusted policy that says `push = "main"` and `integrate = "direct"`, Shep lands a desk's change from [one land card](shep.md#one-land-card), and the card waits for those workflows' push runs to pass. A workflow left out of it can be red and the change still lands, and a workflow that runs only on pull requests cannot be in it.

With no file, the guard asks before a push and no agent releases, as before policies existed. A commit has no key: it is local, so in every repo the guard lets it run with a warning (see [warnings and refusals](#warnings-and-refusals)). An old `commit` key is ignored with a warning, as any unknown key is.

- **Effective policy.** `bercail policy show [repo]` prints each value and where it came from: your override, the repo file, or the default. `--json` is what the guard and handoff read. A linked worktree reads its own copy of the file, and its main checkout's override and trust.
- **Your override.** `[policy."<main checkout>"]` in `config.toml`, keyed like `[git]`. It wins over the repo file and needs no trust: it is your file.
- **Trust.** A repo value that lets agents do more (`push = "branch"` or `"main"`, `agent_may_release = true`, `merge_reversible = true`, `rebase_keeps_pick = true`) counts only after you run `bercail policy trust [repo]`, like `mise trust`. So does `review = "none"`, a `diff_budget` or `review_budget` above the default, any `required_ci`, since naming the workflows lets a change land from one pick, and any `shep_may_run`, which lets Shep run those [with no card](shep.md#where-the-repo-opts-in). bercail stores the file's sha256 per main checkout in `~/.local/state/bercail/policy-trust.json`. Any edit to the file, including one a desk makes on its branch, changes the hash, and those values go back to the default until you trust it again. `bercail policy preview [repo]` shows what trust would trust: the file's sha256, the main checkout, the file, and its diff against the version you last trusted, found by its hash in the file's history on HEAD (the whole file when no version was trusted, or no commit holds it). It refuses a linked file or folder. When Shep runs `bercail policy trust [repo]`, it goes to a [guard card](shep.md#guard-asks) that shows that preview, never defaults, and on your Allow runs `bercail policy trust-pinned <sha256> <main checkout> <repo>`, which trusts only that file for that repo; any other agent is refused, and no agent may run `trust-pinned` itself. `bercail policy untrust [repo]` forgets it. A change to the file that lands from [one land card](shep.md#one-land-card) is trusted by that pick, for exactly the hash the card showed. Values that loosen nothing (`integrate`, `pr_draft`, `release`, `rules`, `pr_template`, `provenance`, `review = "always"`, `high_stakes`, `production_scripts`, smaller budgets) apply as soon as the file is there.
- **A pick through a rebase.** `rebase_keeps_pick` is off by default. Turn it on to keep a [commit, merge or land card](shep.md#targeted-questions) fresh when one patch rebases cleanly onto the trunk, including a staged patch on a desk that was already behind the asked base. It must be on both when Shep asks and when it checks. The patch's paths and patch-id must match, and Git must reproduce the exact live tree without a conflict or a custom merge driver. Before the desk rebases, a card whose trunk moved ahead stays answerable, shown as behind with no overlap, when the trunk's change touches none of the patch's paths and Git replays the patch unchanged. A series of commits, a whitespace edit, a reworded commit message, or a base other than the trunk does not qualify. It never extends a push, a guard card, a land card from `bercail land ask`, or an unconfirmed default.
- **What the guard does with it.** On a desk, Shep, a sibling, or a headless run, the guard lets a push through without a prompt when the trusted policy allows it, and asks (or, headless, blocks) otherwise. A commit runs everywhere with a warning, except from the judge, Discuss and background Shep, which it refuses. A push under `push = "branch"` goes through unless it may reach `main` or `master`: a push there, `--all`, a glob refspec, or a bare push after a `checkout`, `switch`, or `rebase` in the same command. A tag (`git tag v1.2.0`, a pushed `v1.2.0` or `refs/tags/…`, `--tags`, `--follow-tags`), `gh release create`, or a `gh api` write to releases or tag refs goes through only with `agent_may_release = true`; otherwise it asks on a desk, where you can say yes, and blocks autopilot and headless runs. A push's question names what it sends and where (`Allow this push to origin: feature?`), not the commit beside it in the same command. `--delete` (or `-d`) deletes every ref it lists, wherever it stands, so `git push --delete origin master` is refused like `:master`. `gt create` and `gt modify` are commits, as are Graphite's other names for them (`gt c`, `gt m`, and the old `gt branch create`, `gt commit create`, `gt commit amend` and `gt branch edit`). `gt submit` and its other names (`gt s`, the default alias `gt ss`, and the old `gt branch`, `stack`, `upstack` and `downstack submit`), `gh stack submit`, `gh pr create`, `origin stack push`, and `origin pr create` follow push policy, using the current branch for the branch check. An alias in Graphite's `aliases` file (`~/.config/graphite/aliases`, such as the legacy preset's `bs submit` or `dsm merge`) is read as the command it runs, flags included, as the file stood before the command; the guard also reads the words as Graphite's own names, and the stricter reading wins, so an alias never loosens a check. The guard reads the alias file that Pi's own `HOME` and `XDG_CONFIG_HOME` name, before the command runs: an alias written in the same command, or in another config folder the command points gt at, is not seen. The guard does not inspect which other branches a stack publisher sends. No `gt` flag limits a submit to one ref either, by Graphite 1.8.6's help and docs (read, not run): `gt submit` force-pushes with a lease by default, `--no-stack` still sends the branch's ancestors, and `gt modify` restacks its descendants. A desk's push of its own branch to `origin`, the one its handoff record names, asks nothing under any policy ([a desk's guard prompt](shep.md#a-desks-guard-prompt)). A push to a scratch repo on this machine runs with a warning, for any role that may push: the guard reads where it goes before it runs (the remote's one push URL, or the word itself when no remote has that name), and that must be a git dir itself, as a bare repo is, whose git common dir (through links) is in bercail's scratch folder (`~/.cache/bercail/scratch`, where each agent's `$TMPDIR` is). It may not start with `~`, which git reads as a home folder. No `url.*.insteadOf` rule may rewrite it, and no remote group (`remotes.*`), `remote.*.vcs`, `remote.*.receivepack`, `push.recurseSubmodules` or `submodule.recurse` may be set. A relative path counts only from the worktree's top, where git reads it from. Only as a plain `git push` or `git -C <absolute folder> push`, the whole command and the only tool call of its message, with no flag but `-u`, `-q`, `-v`, `-n`, `--porcelain` or `--progress`; inside a longer command, where an earlier part could make the repo or move its remote, it asks as before. Force pushes and `--no-verify` stay refused. A repo under `/tmp` is not scratch to this rule: anything on the machine writes there. What is inside the scratch repo is trusted: its hooks, or a `refs/` folder linked elsewhere. Autopilot keeps its own rules: it commits and pushes its PR branch, never main, and a push from a branch the guard cannot read asks (headless, it is refused). The judge and Discuss stay read-only: they edit no file and change no git state, and their write tool and the judge's shell writes (the same ones listed under protected files) reach only `/tmp`, `$TMPDIR`, a `mktemp -d` dir, and new files under the worktree's `.bercail/`. Both the path as written and the file it lands on, through symlinks, must be one of those. `description.md`, `validate.json`, `handoff-result.json` and `policy.toml` are not among them, even when absent and even in a worktree under `/tmp`: bercail trusts the first three as the desk's own, and a policy's rules apply without trust. A worktree under `/tmp` is still the one under review, so the rest of it, the worktree itself and a folder holding it are not scratch either. A shell write the guard cannot place (a `$VAR` it does not know, or a relative path after a `cd` it could not follow) goes through, as do writes it does not parse and the tracked files of another checkout under `/tmp`. From a function definition to the end of the command, the judge's and Discuss's relative writes are refused, since a call may `cd` anywhere; and once `cd`s leave more than 8 folders the shell may be in, the guard stops tracking them and, for every role, to the end of the command, refuses a write whose target is not absolute as written (starting with `/`, with no `$` or backtick), and a file writer (`cp`, `mv`, `tee`, `sed -i`, …) given a `$( )`: write the target as an absolute path. The guard follows the symlinks already on disk, not one made earlier in the same command, one already inside a `cp` destination folder, or a hard link.
- **CLI help.** A direct, unquoted `git <builtin> --help` or `git <builtin> -h`, with no other arguments, is a read for `add`, `commit`, `push`, `restore`, `clean`, `rm`, `mv`, `merge`, `rebase`, `reset`, `checkout`, `switch`, `branch`, `tag`, `config`, `init` and `worktree`. The same applies to `gt create --help`, `gt modify --help`, `gt submit --help` and `gt merge --help` only when the guard can read Graphite's alias configuration and the command name is not overridden (Graphite documents no `-h`). A missing alias file uses Graphite's defaults. Unknown alias state, a relative or empty `XDG_CONFIG_HOME`, or an earlier command that could change the configuration keeps the existing write checks. Unquoted static directory changes, `git status`/`diff`/`log`/`show` with no arguments or only `--oneline`, `--stat`, `--short` and a count such as `-1`, and other recognized help retain that knowledge. These are narrow forms, not a general `--help` or `-h` exemption: wrappers, selectors, extra arguments (including empty ones), substitutions, flag values and text after `--` do not qualify. A backslash anywhere in the bash body disables the new help exemption for that body. Background execution, a redirect to a file or from a named fd (`{name}>&1` sets `$name`), a pipe into anything but a plain `grep`, `egrep`, `fgrep`, `head`, `tail`, `wc` or `cat` with no backtick or expanding `$` in its words, or a `sed -n 1,80p` that prints a line range, and unquoted heredocs with a `$` or backtick in their body also leave Graphite's alias state unknown; `2>&1` does not, so `gt submit --help 2>&1 | grep force | head` is help. Shell-script bodies are still checked recursively, but gain no new help exemption. Other commands in a bundle still receive their normal checks, and help does not bypass file or secret protections. `entire`'s own commands, Brain and Graph read a last `--help` with no flag before it as help, and a last `-h` on entire's own commands run as `entire` itself or on a listed Brain or Graph command other than setup, in a bare form that allows `2>&1` and a backslash in another command ([Entire's guard](entire.md#the-guard)). So is `bercail cleanup --help`, which prints its usage and asks nothing, and `gh <command> --help` for gh's own `pr create`, `pr merge`, `pr checkout`, `repo sync` and `release create`, `edit`, `delete`, `upload` and `delete-asset`, typed as `gh`: gh runs those before an alias of the same name, but another name under `pr` may be a shell alias. `origin` help handling is unchanged. A dry run of a push runs unasked in the same bare form: `git push -n` or `--dry-run` with no global option and only `-u`, `-q`, `-v`, `--porcelain`, `--progress` or their long forms beside it, and `gt submit --dry-run` with only `--stack` (`-s`), `--no-stack`, `--no-interactive`, `--no-edit` or `--draft`, under the same alias proof as its help. git only simulates its own ref update: the pre-push hook still runs, and can write or upload (git-lfs's uploads objects), so read-only roles may not run a dry run, nor Graphite's.
- **Checks no policy loosens.** In recognized commands, the guard blocks force-push flags (including `gt submit --force`, `gt ss -f` or a bundle such as `gt ss -nf`, and `gh repo sync --force`; Shep's one exception is a desk's [restack push](shep.md#guard-asks), which goes to a guard card), `gt --ignore-out-of-sync-trunk` (it skips Graphite's check that local trunk matches origin; run `gt sync` first), git `+` refspecs, `--mirror`, deleting `main` or `master` (`--delete` or `:main`), `--no-verify`, and PR merges (`gh pr merge`, `gt merge` or its other names `gt mg` and `gt downstack merge`, `gh api` writes to `/pulls/N/merge`). It also blocks setting the git config that changes what a later push or commit does (`core.hooksPath`, `remote.*.push`, `remote.*.mirror`, `push.*`, `alias.*`, `include.*`, through `git config`, `git -c`, or `GIT_CONFIG_*`), `bercail policy trust` (Shep's goes to a guard card), and writes to the protected files below. For every role, it blocks a command that could run on an empty 1Password secret: `op read`, `op inject`, or `op item get --fields` (or `--otp`, `--reveal`) piped into another command (alone, in a `{ }` group, or from `sh -c`) or read through `<( )`, a `$(op read …)` used directly as an argument or with `2>&1` (its error text would pass as the secret), and a variable filled by one that is used, or exported, before the same command stops on an empty value. The checks it recognizes are `${pw:?}` outside a pipe or `&`, `[ -n "$pw" ] || exit` (also after `&&`), and, not after `&&`, `[ -z "$pw" ] && exit` and `if [ -z "$pw" ]; then …; exit; fi`. `[[ ]]` and `test` work too, and the exit may sit in a `{ …; }` body. `[` and `test` need the variable quoted, and `return` does not count, since at a script's top level it does not stop the shell. A use later in a `[ -n "$pw" ] && …` chain is allowed, and op's own `--help` (before any `--`) prints no secret, so it is not checked. pipefail does not help a value that comes back empty, so a pipe is blocked even with it. This is a seatbelt, not a sandbox: it checks the command text passed to Pi's bash tool, not everything an agent running as you can do. Trust only repos whose agents you would let commit anyway.
- **Cleanup.** `bercail cleanup <worktree>` deletes a worktree, so the guard asks you before it runs, whatever the policy says (Shep's, on a [guard card](shep.md#guard-asks)). Where there is no one to ask (a headless run, autopilot in the background), it is blocked, and the judge and Discuss cannot run it. `bercail cleanup --check <worktree>` only reads, so it runs unasked.
- **Production and root.** The guard asks before a command shaped like a production change: `wrangler` acting on Cloudflare (`deploy`, `publish`, `rollback`, `secret`, `versions deploy`, a `delete`, or any command with `--remote`, which Wrangler 4 needs for `d1`, `kv` and `r2` to leave the local store; its `--help` asks too, since the guard does not read wrangler's options), a script run with `--remote`, and a script listed in `production_scripts` by the checkout that holds it (the file the command names, or the one a symlink opens), from any folder, `env -C`, `sudo -D`, `pnpm -C` and `bun --cwd` included. A `wrangler deploy --dry-run` runs unasked in one shape: its only other words are `--config` (`-c`) and `--outdir`, each with a plain path or one under `"$TMPDIR/"`, typed first in its command or after a bare `npx`, in words the shell passes as written, and with no `export` or `set -a` earlier in the command. Anything else asks, `--dry-run false`, `$X`, a `$( )` in it or around it, an assignment or wrapper before it, another runner, and a shell body such as `sh -c` or `entire graph verify --test` included. Wrangler then skips the Worker upload, though it still runs the config's build command and sends its usage metrics where they are on; the guard trusts the desk's own environment, a variable the command sets that the desk already exports included (it does not know which those are), and takes `$TMPDIR` to be its scratch folder. `wrangler dev` without `--remote` runs unasked too, though a binding its config marks remote still reaches Cloudflare. `cf` (or `cloudflare`, the same program), whose commands act on the Cloudflare account unless told otherwise, asks for all but a local command (`build`, `migrate`, `init`, `cli`, `schema`, `docs search`, `workers types`, `workers check`), `dev` with only `--port`, `--ip`, `--host` and `--mode` (`-m`), each with a value (it passes its words on to wrangler, so `cf dev --help` asks too), a read on the guard's list (`auth whoami`, `workers list` and `get`, `d1 list`, `dns records list` and a few more, each a whole command of cf 1.0 whose handler only reads and returns no credential; not `d1 migrations list`, which creates its table first), and `--help`, `--dry-run` or `--local` as cf reads them: typed as is, with no `false` after it, no `--no-` or `=` form, and no short `-h` in any form. So `cf deploy`, `cf previews deploy`, `cf workers versions create`, `cf workers triggers deploy`, any secrets command, a delete, a read off the list (such as `cf tunnels token get`) and every other change ask, and `cf deploy --prebuilt --dry-run` runs. `--remote` and the hidden `--temporary-account` ask in any command, and so does any cf command with a `"$X"`, an unquoted glob or brace, a `$( )`, an assignment or export before it, or a runner other than a bare `npx`. A script is a file named like one (`.ts`, `.js`, `.sh`, `.py`, …), a path (`bin/x`, `./x`, `/srv/x`), or the file `node`, `tsx`, `bash`, `sh` or `python` is given; any other bare name is a program on `PATH`, never matched. A script asks wherever the guard cannot check the list: in a checkout whose policy `bercail policy show` cannot read, and under `npm -w`, `npm --prefix` or `pnpm --filter`, whose folder it does not place. Not matched against the list: a relative script after a `cd` the guard cannot follow. The `--remote` rule counts an absolute path with no script ending only when an interpreter runs it, so `/usr/bin/git … --remote` is a program. On a desk, it asks before a command runs as root too: `sudo`, `sudoedit`, `doas`, `pkexec` or `run0`, by any path or behind a wrapper. The command that `op run … --`, `hc run`, `hc exec`, `npx`, `bunx`, `vpx`, `npm exec`, `pnpm exec` or `dlx`, `bun`, `node`, `tsx`, and `bash`, `sh` or `python` given a file start is checked as a command of its own, a push or a force push included. `op run` itself does not ask: without a [desk secret](#a-desk-secret-per-repo), 1Password's app asks you for each `op` call from an agent, and a desk secret is a dev-only token you gave desks to use unasked. Where no one can say yes (a headless run, autopilot in the background), these are refused, and the judge, Discuss and background Shep cannot run them. Shep's production command goes to a [guard card](shep.md#guard-asks) that waits for your Allow, when it is written as one command after at most one absolute `cd`, with no `~` or `..`. No card is offered for a `git`, `bercail` or `entire` command, or a shell, that `op run` or a runner starts, since the card would not pin what it acts on. Shep's command as root is refused, not carded: a card's worker runs detached, with no terminal for your password or key, so Shep gives you the command to run yourself.
- **Closing a space.** `herdr-app do space.close` ends every terminal in the space, so the guard asks first and blocks it in the same places. Shep's goes to a guard card that waits for your Allow: no default, and no `shep_may_run` opt-in.
- **Protected files.** The guard blocks writes to `config.toml`, the trust file, `todo.json`, the handoff records and retired checkouts a [lease push card](shep.md#guard-asks) pins on (`handoffs.jsonl`, `retired.jsonl`), and Shep's state folder (`~/.local/state/bercail/shep`, its question ledger included), through the edit tools or a shell write, symlinks followed. A shell write is a redirect's target (`>`, `>>`, `>|`, `2>`, `&>`, `<>`, `>&file`), wherever it stands in the command (`echo hi>file`), what `tee`, `rm`, `mv`, `unlink`, `shred`, `touch`, `truncate` or `chmod` names, the destination of `cp`, `ln` or `install` (each dir of `install -d`), `dd`'s `of=`, and the files of `sed -i` or `perl -i`, but not a flag's value (`touch -r`, `truncate -s`, `sed -e`), a `sed` or `perl` script, or a `chmod` mode. Reading one of these files is not a write (`cat`, `jq`, `sed -n`, the source of a `cp`), and neither is `2>&1` or `2>/dev/null`. A relative path is checked from each folder the shell may be in: after `A && cd X;`, both X and the folder before, and past a function definition, every folder it was in, since a call may move it. When the guard cannot place a path (a `$VAR` it does not know, or a relative path after a `cd` it could not follow, such as `cd $(pwd)`), it goes by the name: a write to a file named `config.toml`, `policy-trust.json`, `todo.json`, `handoffs.jsonl`, `retired.jsonl`, `questions.json` or `questions.lock`, or to a path holding the last two parts of one (`bercail/config.toml`), is blocked, and any other write goes through. Writes the guard does not parse go through too: `sed`'s `w` command, code in `perl -e`, and `rsync`. It is not a full shell parser: a `<` or `>` inside `[[ ]]` or `(( ))` still reads as a redirect, so `[[ a > b ]]` counts as a write to `b`. A file tool's path is taken as Pi takes it: `~` expands, a `$VAR` does not.
- **Which repo.** The guard checks the repo each git command runs in: `git -C <dir>` and a `cd <dir> &&` before it count. When it cannot tell (a `cd "$VAR"` other than a `mktemp -d` dir held in a variable set once, a `cd $(…)`, a `cd` in a pipe or in the background, a `cd` after `&&` once that chain ends, anything after a `( )` subshell, `--git-dir`, or a `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` set or exported anywhere in the command), it uses the default. Explicit forge repo or host selectors (`-R`, `--repo`, `--hostname`) and directory selectors (`-C`, `--cwd`, `--directory`) also use the default, not the current folder's trust.
- **Other tools.** The guard checks Pi's `bash`, `edit` and `write`, and lets through the tools that take no command: `read`, `grep`, `find`, `ls` and `tool_search` (a tool it finds reaches the guard when it is called), Omarchy's `web_fetch` and `web_search`, and bercail's `shep_wait`, `shep_question` and `shep_question_withdraw`. Any other tool, Pi's `powershell` and every MCP or extension tool included, could run a command the guard never reads, so on a desk it asks before the call runs, and the judge, Discuss, Shep, background Shep and headless runs are refused. A desk's prompt shows the PowerShell command or the other tool's input; the guard's log keeps the PowerShell command and only the other tool's name, since its input may hold a token. Pi's `codemode` is off for every agent: [scripts that combine calls](#scripts-that-combine-calls). The guard knows these tools by name: a tool an extension registers under one of these names is treated as the one it replaces.
- **Known gaps.** Pushing a tag that already exists under a name that does not look like a version (`git push origin stable`) counts as a branch push. `gh workflow run` is not treated as a release. Commands launched inside another program (`python -c`, a script file) are not seen. A command word the shell computes (`$(command -v git) push --force`, `bercail $P trust`) is not recognized at all. Shell keywords and common wrappers (`if`, `then`, `else`, `while`, `until`, `do`, `{`, `!`, `time`, `exec`, `nohup`, `setsid`, `nice`, `timeout`, `xargs`, `env`, `sudo`, `doas`, `pkexec`, `run0`) do not hide a literal command, nor do the runners under production and root. Nor do these shapes, each tested: a `case` arm, wherever a command may start, its selector a word, a quoted word or a `$( )`, with `in` on the same or the next line; a function's body after `f()`, `f ()` or `function f`; a `<( )` or `>( )`; a `$( )` or backtick in a word, read both as a word of unknown value and as printing a space or nothing, the stricter reading winning (`git -C "$(pwd)" push`, `git $(true) push`); options before a `bash`, `sh` or `dash` `-c` script (`-euo pipefail`, `+o`, `-O`, `-noprofile`, `+c`), past which every word that is no option is checked as the script; a `#` comment that starts a word; heredoc bodies; and `$'…'` quoting, of which the guard decodes only `\\`, `\'`, `\"`, `\n` and `\t`. A `case` header it cannot read leaves the rest unchecked, like a `$(` it cannot close. This is not a complete shell parser. `eval`, `source`, a git alias, or a branch switch earlier in the same command make the guard treat the repo and branch as unknown, so a push asks. An `eval`'s words are joined and checked like a `bash -c` script.
- **The log.** Every command the guard lets through on a policy or autopilot's role is appended to `~/.local/state/bercail/guard-approvals.jsonl` with the time, terminal, role, folder, command (URL credentials masked), and why: `jq . ~/.local/state/bercail/guard-approvals.jsonl`. Warnings and refusals have their own log, below.
- **What agents read.** Every Pi agent that loads the guard gets the effective policy of its folder, rules included, as a `bercail_git_policy` section of its system prompt, refreshed at the start of each run. Text from a file you have not trusted is labeled as the repo's, not yours. The handoff comment names the policy in one line. Agents still stage and leave work uncommitted for review; the policy says how to commit, push, or release once someone asks.

### Warnings and refusals

Where a rule is a parse aid or guards something local and reversible, the guard lets the command run and adds a line to the top of its result, starting `bercail guard warning:`. The agent repeats it in its report. It warns on:

- a commit (`git commit`, `gt create`, `gt modify`) in any repo, from a desk, Shep, a sibling or a headless run. A desk's warning says desks stage, Shep or the person lands, and Review shows only uncommitted changes. The judge, Discuss and background Shep (`shep-bg`) are refused.
- a `$(` or backtick whose end the guard cannot find, or a `case` header it cannot read, when the text, quotes and backslashes left out, names nothing the guard refuses or asks about (`git`, `gh`, `gt`, `entire`, `push`, `op`, `basecamp`, `question answer`, `shep pick`, `policy trust`, `bercail todo`, typing for the person, or a protected file's name). Otherwise it is refused.
- `basecamp` with a flag the guard does not know before its command, when both readings of that flag (a switch, or taking the next word) are reads. Otherwise the worse reading's refusal applies.
- a headless `entire` command bercail does not know, when `entire agent-help --json` lists it as read-only. Anything else stays refused, and with a UI the guard asks.
- Shep's `entire trail create --no-branch` and `entire trail update`: the trail is on entire.com, where your team sees it. A desk's intent-only create follows push policy, asking `Create a trail on entire.com?`.
- Shep's push of the answered commit that your pick on a Decisions panel card approved (not a Discuss pick), once, naming the question ([A push your answer approves](shep.md#a-push-your-answer-approves)). Without that answer it asks as any push.
- a relative write target after a `cd` the guard could not follow: it was checked by name only.
- a write under `/tmp`, while the agent's `TMPDIR` is elsewhere (a desk's, a role's or Shep's scratch folder): the write tool's absolute path, a shell write's target (a redirect, `tee`, `cp`, `mv`, …), and what a command makes at a path it is given: `mkdir`'s folders, `mktemp`'s template or `-p` dir (`$(mktemp -d -p /tmp)` too), `git clone`'s and `git worktree add`'s folder, `tar -x -C`, `rsync`'s and `scp`'s destination and `unzip -d`. It is a heuristic: other writers' flags (`sort -o`) are not read. The warning names `$TMPDIR`. A removal's operands are not writes, its redirects are, and a read-only role may still write there.

These ask with a UI and are refused headless: a Brain command that spends your tokens (`distill`, `recall --expand`, …), a push from a branch the guard cannot read, and a command that touches more repos than it looks up. For that last one the guard first decides the repos it did not look up on worst-case facts (an unread branch, the default policy in an Entire repo), so a rule that refuses still refuses.

Every warning and every refusal, a "no" from you included, is appended to `~/.local/state/bercail/guard-warnings.jsonl`, beside the approvals: time, terminal, role, folder, tool, command (URL credentials masked), `kind` (`warning` or `refusal`) and `reasons`. `bercail doctor` counts the last week's. A warning seen often is evidence for a fix: `jq -r 'select(.kind == "warning") | .reasons[]' ~/.local/state/bercail/guard-warnings.jsonl | sort | uniq -c`.

### Scripts that combine calls

Pi's built-in `codemode` tool runs a model's JavaScript in a QuickJS sandbox. The guard turns it off for every agent that loads it, even when your own or a project's `defaultTools`, or `--tools`, turns it on: it takes `codemode` out of the active tools at the start of each run, so the model is neither offered it nor shown Pi's `codemode` prompt section, and refuses a `codemode` call that arrives anyway, for every role. Each tool call a script makes, such as `tools.bash({ command })`, would reach the guard as a nested call, but that check is not a boundary. A script also reaches decision and image models on the session's credentials through `models`, which makes no tool call, so the guard never sees it, and it can cost money. And bash's structured result, which a script reads, leaves out the warning the guard puts at the top of the call's text: the warning is logged, but the script and the model never see it.

A spike in November 2026 (djs 0.2.0 on Pi 1.6.1) judged [djs](https://earendil-works.github.io/djs/), a JavaScript engine in WebAssembly whose scripts reach only the host functions they are given, for four uses:

- **A script tool for Shep and desks: go, as a fixed set of named reads on djs.** Each read (`bd.show(id)`, `git.log(n)`, …) builds its own argv from typed arguments and runs it through Pi's bash tool, so the guard still decides each call for the caller's role. A script can call nothing else: no shell text of its own, no models, no other tool. A first version would add the tool as an extension for Shep and desks and to the guard's known tools, carry a nested call's warnings to the top of the tool's result (on a failed script too), refuse a nested ask so a script never waits on a confirm, and let `SHEP.md` allow that tool while it still bans a script file, `python -c` and codemode. Stock codemode is a no-go for this, for the reasons above.
- **Routines: not now.** A command routine is your own code, declared only in your `config.toml`. A djs routine whose host functions only read would make a dry run that cannot act, but no one has asked for a second routine format.
- **A cross-platform bercail: no-go.** djs makes a script portable, not the commands it calls or the guard that checks them.
- **Long waits: no-go.** Background Shep already waits inside one `shep_wait` call, which spends no tokens and reports back to Shep. A snapshot resumes a script, and what follows a wait is a model's step, not a script's.

djs's risks: it is experimental, and its 2.2 MB unpacked package would be the first npm dependency of bercail's own Pi extensions, which deploy would install and doctor check. Its API also moves: 0.2.0 writes a waiting run with `run.dump()`, and only with `frozenBuiltins`, where the site's docs already describe `snapshot()`.

### Prepare a policy and verification starter

`policy init` is a fixed file generator, not an installer or trust command. All
three choices are required; without `--write` it only previews:

```sh
bercail policy init --repo /path/to/checkout --profile guarded --backend gh
bercail policy init --repo /path/to/checkout --profile branch-pr --backend gh --verify my-repo --write
bercail policy init --repo /path/to/entire-checkout --profile guarded --backend entire
bercail policy init --repo /path/to/entire-checkout --profile branch-trail --backend entire --verify my-repo --write
```

It shows the exact target paths, proposed new-file diffs and SHA-256 hashes. Its
only destinations are `.bercail/policy.toml` and, with `--verify NAME`,
`.agents/skills/verify-NAME/SKILL.md`, under the **selected checkout's root**.
A subdirectory resolves to that root. In a linked worktree it writes there,
not in the main checkout or another desk. Names use lowercase letters, digits
and single hyphens, without leading/trailing hyphens; `verify-NAME` must fit
within 64 characters.

| Profile | Proposed repo-file settings |
| --- | --- |
| `guarded` (either backend) | `push = "ask"`, `review = "always"`, `agent_may_release = false` |
| `branch-pr` (`gh` only) | `push = "branch"`, `integrate = "pr"`, `pr_draft = true`, `review = "always"`, `agent_may_release = false` |
| `branch-trail` (`entire` only) | `push = "branch"`, `review = "always"`, `agent_may_release = false`; no `integrate` or `pr_draft` keys |

GitHub profiles retain their rule to use `gh`. Both Entire profiles prescribe
integration through a **project-level Trail**, which may contain multiple branches
and repositories. Reuse the appropriate Trail; ask the person when that is unclear.
Create one only when asked. Use each change's true parent/base branch, not an
assumed main branch (`entire trail create --base`, `entire trail retarget --base`).
Keep the description current with `entire trail update` and reference full Trail
and change URLs. Stage and leave work uncommitted until asked to commit or publish.
Do not publish directly to main or master. Desks must not approve or merge Trails.
Only the human, or Shep explicitly asked to merge, may merge after git permission,
actual validation evidence and required human review pass independently. There is
no GitHub PR or gh-stack workflow for Entire.

**The Trail workflow is rules text, not a new policy enum or runtime enforcement.**
The existing schema has only `pr` and `direct` integration values; Entire scaffolds
omit `integrate` and `pr_draft` rather than inventing an enum. General scaffolds use
`review = "always"`; they do not replace a repo's separately reviewed by-stakes policy.

**`--backend gh|entire` declares scaffold intent, not runtime backend configuration.**
No backend key is added to the policy and no global `[git]` entry changes. The
existing override keyed by the canonical main checkout takes precedence when it
matches the requested backend, even if offline evidence differs. A supported but
mismatched override refuses. Multiple matching entries refuse, including duplicate
keys or canonical aliases, rather than silently choosing one. Unknown or malformed
matching `[git]` values also refuse rather than falling back; parser errors in `[git]` or unreadable table
headers conservatively refuse because they cannot be safely matched.

Without an override, offline Origin hosting or a Graphite config refuses for
either backend. `entire` additionally requires an origin URL shaped like
`entire://HOST/et/PROJECT/REPO`. A GitHub host, an Entire GitHub mirror
(`entire://HOST/gh/OWNER/REPO`), capture settings alone or no hosting evidence is
not enough for Entire setup. `gh` retains its no-evidence fallback, including
GitHub mirrors, but refuses Entire `et/` hosting. Init never runs backend tools,
network/ownership probes or initialization. A stale Graphite config can therefore
refuse even when Graphite tracks nothing: use manual setup, or have the owner
review their existing backend choice separately. Init never creates an override.

Before writing anything, init checks **all** requested destinations. Existing
byte-identical files are left untouched, including metadata. Any different file
conflicts, even a policy with malformed or unknown schema; there is no merge,
normalization, `--force`, custom output path or overwrite. Symlink components
(including dangling links), hardlinked targets, non-regular files and
non-directory parents refuse. Repo inputs through symlinks or containing control
characters also refuse. Unset `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` and
`GIT_INDEX_FILE` before using init so they cannot redirect the explicit repo.

Writes use no-clobber creation. Preexisting conflicts leave every destination
unchanged, but this is **not a multi-file transaction**: an I/O failure or
concurrent creator can leave partial output. Inspect it and retry; identical
files are skipped. The path checks do not protect against a hostile same-user
process replacing parent directories during the write.

The starter is deliberately **INCOMPLETE**. Its normal skill frontmatter and
repo-local location let Pi auto-discover it once the owner permits Pi project
resources; `/validate` can locate it too. **Pi project-resource trust is separate
from bercail policy trust; init grants neither.** Its first instruction
stops validation until reviewed repo-specific commands and acceptance criteria
replace the placeholders. No executable script, test result or validation
description is generated, and init runs no checks.

After preparation, keep the three gates separate:

1. Review and deliberately adopt only the generated policy and optional skill.
   Init does not stage them or change ignore rules; an ignored target still needs
   deliberate adoption. A file on this branch is not installed or adopted on
   every desk.
2. Inspect effective permissions with `bercail policy show --json /path/to/checkout`.
   Init **never creates or changes trust**. Existing matching main-checkout trust
   and local overrides may already apply, so proposed settings are not a promise
   of effective permissions. Only the owner, after reviewing the target bytes,
   may separately run `bercail policy trust /path/to/checkout`, in their own shell or on Shep's Decisions card.
3. Complete and review the verification skill, run real repo checks and keep
   their output. Then obtain the required human review. Permission to publish
   is neither validation evidence nor approval.

There are no self-trust flags, grants, credential/model calls, global skill
writes, installs, deployment, commits, pushes, releases or approvals in init.

## A desk secret per repo

1Password's app approves `op` per terminal, for ten minutes, on the screen of the machine it runs on. Pi's bash tool has no terminal of its own, so every `op` call from a desk asks you again, and from a [laptop window](#bercail-on-another-machine) nobody can answer it. A repo can instead give its desks a read-only [service account](https://developer.1password.com/docs/service-accounts/) limited to one vault that holds only dev secrets, while your other secrets keep asking.

```toml
[desk_secrets."~/Work/some-repo"]    # the main checkout, as in [policy."<path>"]
op_service_account = "~/.config/bercail/secrets/some-repo-agents.op"
```

```sh
mkdir -m 700 ~/.config/bercail/secrets
(umask 077 && wl-paste >~/.config/bercail/secrets/some-repo-agents.op)   # the token, copied from 1Password
bercail doctor                                                             # ok  desk secret for ~/Work/some-repo: present, 0600, service account
```

- **The file.** It holds the token and nothing else. It must be a regular file you own, with no group or other access, in a folder you own with none either (0600 in a 0700 folder), outside every repo and worktree, and not empty. A file that fails it is not used, and the desk says why when it starts; `op` then asks the app as before. A name ending in `.cred` is a `systemd-creds encrypt --user - <file>.cred` credential, which bercail decrypts as you each time. That protects a backup or a stolen disk, not a process of yours.
- **Who gets it.** A desk's lead, a builder sibling, autopilot, and a headless handoff whose folder is that main checkout or one of its worktrees. Shep, a background Shep, Discuss and the judge do not. The guard puts bstack's `op` shim (`~/.local/share/bercail/pi/op-shim/op`) first on PATH, with the file's path in `BERCAIL_OP_SERVICE_ACCOUNT`. Each time `op` runs, the shim reads the file and gives `OP_SERVICE_ACCOUNT_TOKEN` to op's own environment only. It runs `/usr/bin/op`, `/usr/local/bin/op` or `/opt/homebrew/bin/op`, never an `op` found on PATH, and only one you cannot write and whose folder you cannot write, so a script cannot put its own `op` in place and receive the token. On a Mac, Homebrew usually makes `/opt/homebrew/bin` (and on Intel, `/usr/local/bin`) yours, and then the shim refuses to run op from it; `bercail doctor` says so. `op` 2.42 hands its whole environment to `op run`'s command, so the shim removes the token there and in `op plugin run`; `op run` without `--` is refused. A Pi in another role started from a desk's shell drops the shim it inherited. bercail never puts the token in the desk's environment, a command line, a template, an `hc` label, the desk record, the screen, a log, or an Entire checkpoint. `/usr/bin/op` skips the shim and keeps the app's prompt, for what only you should read.
- **What the guard blocks**, for every role in that repo, the judge's and Shep's included:
  - a command or a `read`, `edit`, `write`, `grep`, `find` or `ls` call that names the file or its folder (`~/…`, `$HOME/…` and the full path all count), or `$BERCAIL_OP_SERVICE_ACCOUNT`, a `grep` call on a folder above it below HOME (`~/.config`), and any `systemd-creds decrypt`;
  - `$OP_SERVICE_ACCOUNT_TOKEN` anywhere, `printenv` of it, a bare `env`, `printenv`, `set`, `export`, `declare` or `typeset` (they print the environment), and `/proc/*/environ`;
  - `op item list`, `op vault list`, `op item get` with `--reveal` or as JSON, `op run --no-masking`, `op service-account …`, and `op read` or `op inject` that prints to the screen: not inside a `$( )`, with no `-o` file, or an `-o` inside the worktree, `/dev` or `/proc`. `pw="$(op read 'op://…')"; : "${pw:?op read failed}"` and `op read -o /tmp/k op://…` still work, and so does `>/dev/null`. Only op's own `--help`, before `--`, skips these checks.
- **Known gaps.** A `grep -r` or `rg` in bash over a folder above the secret's, the `grep` tool on HOME itself, an `OP_FORMAT=json` exported in an earlier command, and `op document get` are not blocked.
- **The limit.** This is a seatbelt. A desk runs as you and can read the file from a script the guard never sees. What contains a leak is the token itself: read-only, one vault of dev secrets and never a production one, an expiry, and revoking it in 1Password the moment you need to.

## Todos

`bercail todo` puts what only you can do on a to-do list of yours ([how Shep uses it](shep.md#todos-for-the-person)). You can have several, one per project or repo. Each is a **target**: a name for one list. A **route** sends a repo's todos to a target, and the **default** target takes the rest. Shep sets them from the CLI when you name a list, so you never paste numbers into a file:

```sh
bercail todo target add lesentiel https://app.basecamp.com/1234567/buckets/7654321/todolists/1111111
# added lesentiel: basecamp, to-do list "Lesentiel" in Show the vision · https://3.basecamp.com/…
bercail todo route ~/Work/lesentiel lesentiel   # todos for jobs in that repo go there
bercail todo route --default home               # and the rest to home
bercail todo target list                        # every target, the default, and each one's routes
```

- **Adding a target** reads the list first, so a typo or a list your login cannot see fails before anything is kept. Paste the list's URL from either Basecamp host (`3.basecamp.com` or `app.basecamp.com`). A project's To-dos URL (`…/buckets/<project>/todosets/<id>`, or `…/projects/<project>`) is not one list: the error lists that project's lists with their URLs, and `--create "<list name>"` makes a new one there instead. Adding a name again points it at the new list and keeps its routes. `target rm` drops its routes, and the default if it was. `route --rm <repo>` sends a repo back to the default.
- **Which target a todo goes to.** `bercail todo add --target <name>`, else the route of the job's repo (`--repo`, or the checkout of `--issue`), else the default. With none, it fails and says which of those to run. A route names the repo's main checkout, so its worktrees route with it. `show`, `done` and `supersede` find the target bercail added a todo to; `--target` names another.
- **Where they live.** `~/.config/bercail/todo.json`, written only by `bercail todo target` and `route`. It is not in `config.toml` because Shep sets targets and the guard keeps Shep out of `config.toml`, rightly: that file decides what the guard lets through. A target does not. It decides which of your lists Shep writes to, with the Basecamp login you gave it, which can already write to every list it sees. So Shep may run `target` and `route`; every other role is blocked from them, Discuss runs no commands, and no role, Shep's included, may write `todo.json` by hand, which would skip the read that checks the list.
- **Backends.** The backend comes from the URL, or `--backend`. Basecamp is the only one for now. A backend is one file, `lib/todo/<name>.sh`, that defines `todo_<name>_owns` (is this URL mine), `_target` (read the list a URL names, or make one), `_check`, `_add`, `_list`, `_show`, `_complete` and `_supersede` (take a todo off the list with a note, not done), and reads its target's fields from `TODO_TARGET_JSON`. Adding one changes no caller.
- **Before targets.** A `[todo]` table in `config.toml` still works: it is the target `config`, and the default when `todo.json` names none. `bercail doctor` prints a hint to move it: `target add` its list's URL under a name, `route --default` that name, then delete `[todo]` and `[todo.basecamp]`. Todos bercail added before targets count as `config`'s.

  ```toml
  [todo]
  backend = "basecamp"
  [todo.basecamp]          # https://3.basecamp.com/<account>/buckets/<project>/todolists/<todolist>
  account = "1234567"
  project = "2345678"
  todolist = "3456789"
  ```

For Basecamp, bercail runs the `basecamp` CLI (0.30.0; on Omarchy it comes with the system's mise tools). Todos land on the list unassigned, so read the list, not My Assignments. Log in once, as yourself, in your own shell:

```sh
basecamp auth login --device-code   # prints a link and a one-time code; approve it in any browser
bercail doctor                      # ok  todos lesentiel: basecamp, logged in; to-do list "Lesentiel" in Show the vision
```

`bercail doctor` prints one line per target: `ok` when its list answers, `--` when you are logged out, `unreachable` with Basecamp's error when the list does not answer. It never prints the token.

- **From your laptop, over a remote Herdr shell.** That works. The shell runs on the machine bercail runs on, so the login is stored there, where Shep and the desks use it. `--device-code` never opens a browser on that machine; open the printed link on your laptop or phone. Without the flag, the CLI may open a browser on the machine's own screen when the shell has a display.
- **Where the login goes.** The basecamp CLI keeps it in the system keyring when one answers, else in `credentials.json` (mode 0600) in its config folder. bercail never reads, prints or passes it. `bercail doctor` asks `basecamp auth status`, which reads only what is stored, then reads each target's list, and prints `logged in` or `not logged in`, never the token.
- **Who may use it.** Shep adds and completes todos, and sets targets and routes. Desks, builders, the judge, autopilot and background Sheps may only read; Discuss runs no commands. In every role, Shep's included, the guard blocks basecamp's login, logout and token commands; it does not stop a command that reads the keyring or `credentials.json`. [What the guard counts as a read](shep.md#todos-for-the-person).

## Review by stakes and size

A swarm of desks can stage more in a day than you can review. Four policy keys say which changes wait for you and how much you take on at once.

- **Stakes.** `high_stakes` lists git glob pathspecs (`lib/policy.sh`, `workers/`, `site/worker*`; `*` stays inside a folder, `**` crosses folders, a folder name covers what is under it). A change that stages a matching path is high-stakes, and so is any edit to `.bercail/policy.toml` itself, staged or not, so a desk cannot lower its own change's stakes by editing the list on its branch. With `review = "by-stakes"` (the default) a high-stakes change waits for your LGTM before Shep commits or merges it, even in a repo that integrates straight to main; the rest keep their usual flow. `"always"` makes every change wait; `"none"` makes none wait, and needs trust. With no `high_stakes`, nothing is high-stakes. `/validate` records `stakes:` and `review:` in `.bercail/description.md`, `bercail describe check` prints them (measured from the commit the stamp saw, so a committed change keeps them, and for a merge of the trunk from the trunk's side, so the trunk's own files do not count), and in a repo that commits straight to main `bercail describe commit` refuses a change that waits for you until it gets `--reviewed-by`.
- **Size.** `diff_budget` is how many lines one change may add and remove before `bercail describe check` warns (400 by default, past what a reviewer reads well in one sitting). Lockfiles (by name: `package-lock.json`, `yarn.lock`, `Cargo.lock`, `go.sum`, …), binaries, and files `.gitattributes` marks `linguist-generated` are left out. It is a warning, never a failure: the desk splits the change, or its description says why it is one.
- **Queue.** `review_budget` is how many lines may wait on your review in the repo before Shep warns at a new desk there (1000 by default, about two hours of review). What waits: staged changes in worktrees whose desk is not working (done, idle, blocked, or gone), and, on GitHub, open PRs that ask you for a review or come from a handoff branch, not drafts and not approved. A worktree whose issue is [superseded](shep.md#briefs-and-the-board), or that no open Herdr space has (stale), is listed but does not count. `bercail shep queue [--repo DIR]` lists them; `bercail shep board` ends with the same list. Shep tells you what waits and asks; it never refuses.

## bercail on another machine

A Herdr window on one computer (a laptop) can use bercail on another, added there with `hc machine add`. Shep, the desks, repos, logins, beads and bercail's state stay on that machine. In the laptop's `config.toml`, `[herdr] backend` names it as `hc machine ls` does. Empty, or no `[herdr]`, means this computer: bercail on its own machine works as before. `bercail install --client <machine>` sets it, and installs nothing else bercail runs; [install](install.md#a-laptop-with-bercail-on-another-machine) walks through the laptop's setup.

With a backend, the layout's mods:

- find Shep there and start it there, in that machine's home, and keep the notifier (`bercail-notify`) and the [routine loop](routines.md#the-scheduler) (`bercail-routines`) running there, whichever window is open;
- read the review queue (`bercail shep queue`) there, and match its items to that machine's spaces;
- read the [Decisions panel](shep.md#the-decisions-panel)'s questions (`bercail shep question panel`) there every 30 seconds instead of watching the ledger, record its answers (`bercail shep question answer`) there, and run its Discuss branch (`bercail shep discuss`, in an hc terminal) and the close's event there;
- run the Stack tab's `bercail review-pr` and its jobs there, and read its run dir every 5 seconds instead of watching it.

With or without one, a space's desk (`Ctrl+Shift+A`, Start the agent) starts on the space's machine, under its Shell, and git and gh for a space run there too. For copying from Shep or a desk, see [Copy](keys.md#copy).

A desk's labels are written on its own machine and name that machine's ids: `bercail.space=sp1` on `box` is the space `box/sp1` in the laptop's window. The mods add and remove only that machine's prefix, and never run on the laptop a path that came from the other machine.

Not yet: the worktrunk hook and `handoff-spawn --branch` open a new space only in a window on bercail's machine; a desk does not start on its own in a space on another machine; and `bercail review-pr` needs a window on bercail's machine.

## Omarchy colors in Pi and Herdr

On Omarchy, Shep and Pi desks start with `omarchy-system` when their Pi profile uses Omarchy's published themes directory (`~/.pi/agent/themes`). Pi reloads the palette when Omarchy updates it. Independent Pi profiles keep their own theme, and a desk's explicit `--use-theme` or `--no-themes` still wins. This does not change the saved Pi theme. To use the same palette in a plain terminal, run `pi --use-theme omarchy-system`, or select it in Pi's `/settings` if you want to keep it.

Herdr draws the pane background separately. To select Omarchy's palette there, run `omarchy-theme-set-herdr-app --activate` with Herdr open. If Herdr already shows the Omarchy theme but the pane still has an old background, check the `colors` overrides in Herdr's `settings.json`. An older Omarchy hook wrote its palette there, and those overrides win over `themes/omarchy.json`. Back up the file and remove only the stale palette entries, keeping any colors you chose yourself.

## Focus follows the mouse

`[layout] focus_follows_mouse = true` gives the keyboard to the terminal under the pointer, like Hyprland's `follow_mouse`, without a click: the desk, Shell, Review and any split of them in a space, and Shep in the Shep view. It is off by default.

```sh
bercail config set layout focus_follows_mouse true
```

The layout's mods read it when they load, so it takes effect when the app restarts. Two hooks do it:

- **Panes** (Shell, Review): the pane header, `bercail-pane`, runs [jankeesvw/herdr-focus-to-hover](https://github.com/jankeesvw/herdr-focus-to-hover)'s `follow.js`, vendored at a commit (`bercail/mods/bercail-pane/UPSTREAM.md`), in bercail's copy of Herdr's own pane header.
- **The desk and Shep** are terminal blocks, which have no header and no pointer hook of their own. The header above each (`bercail-desk`, `bercail-shep`) watches every pointer move in the window (Herdr's `on_window_mouse_move`) and gives the keyboard to its block when the pointer moves into the column below it. For Shep, the column starts right of a shown Decisions or Routines panel. For the desk, it runs to the window's bottom edge, so the status bar under the desk counts as the desk.

What it does and does not do:

- Only a real pointer move counts, and only while Herdr is the active window. A terminal chosen with the keyboard, or one that grows under a still pointer, keeps the keyboard until the mouse moves again, so the desk mod's own focus changes (a space switch, the agent keys) are not undone.
- An open dialog or popup (Go to…, Add machine, an agent opened from the list) keeps the keyboard while it is open.
- It types nothing. It runs `pane.focus`, as a click does: a program that asked for focus reports (Pi does) gets the same focus-in and focus-out events it gets on a click, and no key.
- The Decisions and Routines panels and the sidebar take the keyboard only on a click.
- Dragging a selection from one pane into another moves the keyboard to that pane: the pane header cannot see a held button. The desk and Shep ignore a move with a button held.

## Files bercail manages

- `~/.config/herdr-app/layouts/bercail.json`, `mods/bercail-desk/`, `mods/bercail-shep/`, `mods/bercail-spaces/`, `mods/bercail-agents/`, `mods/bercail-review/` and `mods/bercail-pane/` (the app rewrites the layout as you use it, so `bercail update` replaces it only when bercail ships a new one, and then keeps the desks' blocks and your toast mod, the `toast` key on the layout's root; bercail ships none), and in `keys.json` the `layout:bercail` section, Herdr's own default keys and the `terminal` section's `Ctrl+Shift+C`/`V` (see [keys](keys.md#herdrs-default-keys)).
- `~/.config/bercail/` (`config.toml`, `shell/`, `config.toml.example`), and the marker block in your `~/.bashrc` or `~/.zshrc` that sources the shell helpers.
- worktrunk hooks (`~/.config/worktrunk/config.toml`, `herdr-layout.sh`).
- `~/.local/bin/{bercail,bercail-desk-agent}` (a mise or packslip install keeps its own `bercail`), and `~/.local/share/bercail/` (in it, `release/` is the release a curl install unpacked).
- `~/.agents/skills/{handoff,bstack,autopilot,how,why,unslop,desk-restore,unit-testing,describe}`, with a link to each in `~/.pi/agent/skills`.
- bstack's Pi profile in `~/.local/share/bercail/pi/` and role templates in `~/.config/herdr-core/templates/` (see [Make it yours](bstack/08-make-it-yours.md#your-own-files)). bstack installs `npm:pi-claude-bridge@0.13.3` into Pi's package settings, and a 40k compaction reserve for each `claude-bridge` model in `compaction.modelOverrides` there ([why](bstack.md#how-it-runs)). A model it picks that Pi's catalog does not list yet, `gpt-6.3-astra` today, goes into `~/.pi/agent/models.json` with its limits until the catalog lists it ([why](bstack.md#how-it-runs)). It sets Pi's restore-queued key, `app.message.dequeue`, to `alt+q` and its model reorder keys, `app.models.reorderUp`/`reorderDown`, to `shift+up`/`shift+down` in `~/.pi/agent/keybindings.json`, each only when you have not set it, and records them in `~/.local/state/bercail/pi-keybindings.json` so uninstall takes back only those keys ([why](keys.md)).
- The Pi extension `~/.local/share/bercail/pi-extensions/bercail-desk.ts` that every Pi desk loads with `-e`.
- `diff_watch_interval_ms` in `~/.config/tuicr/config.toml`, unless you set it already.
- On Linux and Omarchy, the extras in [platforms](development.md#platforms).

A client install (`--client`) writes only the layout, mods and keys above, `~/.local/bin/bercail` with `~/.local/share/bercail/lib/`, `[herdr] backend` in `config.toml`, and `~/.local/share/bercail/install-mode`, which keeps later updates client-only.

## Desks after a reboot

With herdr-core 0.1.23 or newer, Herdr can restart a kept Pi desk through `bercail-desk-agent` (OSC 7577). The wrapper reopens the recorded session file, or uses the session ID if no file exists. It refuses a file that now names a different session. It keeps the model, issue, and desk environment, renews the record and watcher, and sends no first prompt. A desk launched with `--role autopilot` keeps that role on native resume. Manual restore and `bercail desk restart` still bring it back as a plain lead.

- **The record.** `~/.local/state/bercail/desk-sessions/<address>.json` holds the session, checkout, Pi path, issue, space, role, resume flags, and PID. The flags keep the `--model` of a desk [handed off on another model](handoff.md) or [switched](#a-desks-model). The `bercail-desk` Pi extension tracks the current session, and a watcher touches the file every minute while the desk lives. Headless runs get no record.
- **Bare-shell restore.** A record fresh within ten minutes of shutdown (the last journal line of the previous boot), on a desk at a bare shell, in a folder that still exists, whose session is not already open. Records written since shutdown also qualify for a manual restore after a core stop/start. A desk you quit has finished, so it stays quit. Older records stay shells. A restored desk runs the `pi` its record names, not the first one the new shell's PATH finds, which may be an older install; when that `pi` is gone, fails on `--version`, or is older than `lib/deps.json`'s minimum (Pi 0.75, for one, has no `--session-id`), or the record is from before `pi` was recorded, the desk resumes on the first `pi` on bercail's own PATH and the restore says so. When that one will not do either, the desk stays a shell with both reasons, and its session stays free for another desk that names it. `bercail desk restart` picks its Pi the same way, and refuses before it ends the desk's Pi when neither will do. `bercail doctor` warns when an interactive shell's first `pi`, the one new desks record, is that old, with its folder and, as a hint, the line of the shell's rc file that names that folder. A resumed desk loads the pi-claude-bridge the deployed lead pins, not the one recorded at its start: Pi installs every `-e npm:` package into one shared folder, so desks resumed together on two pins reinstall it over each other, and a Pi loading mid-install can mix the two versions' files.
- **Duplicate checks.** Restore checks process arguments, all live Herdr terminals' status records, and the Pi extension's runtime claims in `$XDG_RUNTIME_DIR/bercail/open-sessions/`. Claims include idle sessions, and count only while their original process is alive. A Pi started before the extension was installed may have no claim: check those manually before restoring. `bercail desk restore --dry-run` lists nothing, and says why, when `hc` or `ps` does not answer, or when a fact it needs is missing, ambiguous, or more than bash could read whole: an `hc` list that is not one of terminals, a terminal with no state, one whose answer names another address than the one asked, or none (listed by `hc ls` or named by a record's file), one with a PID that is not plain digits, or that jq would stop on, a record that is not one JSON object, is for another terminal, has no space, or names its session, space or folder other than as text, or a Pi as anything but text, nothing or `false`, a claim file that is not one JSON object, a live claim with no list of sessions, a record, claim or terminal that is not UTF-8 or holds a lone surrogate (`\udc00`), a session (in a record or a live claim) with a line break, a folder or Pi name that ends in one, or a record, a terminal's state, pids, labels and records, or the live claims past 128 KiB, Linux's limit for one argument. `bercail desk restore` stops on the same: on what it finds when it first looks, before it types into any desk; on what it finds when it looks again just before a desk's line, before that desk.
- **Resume lines.** A restore builds every desk's resume line before it types the first. A desk whose recorded transcript now holds another session (checked as Pi opens the path, a `..` resolved before any link, a byte order mark refused as Pi refuses it; a path with a line break is skipped), whose record has no transcript to reopen and a session Pi would not take as an id (a file name such as `notes.jsonl`, a path), whose shell is not bash while its line is not all plain ASCII words (on such a shell even a space or a non-ASCII letter in a path or flag, as in `café`, skips the desk; so do a quote, a backslash, a `$`, or a leading `%`, `~` or `=`, as fish reads `%self` as its pid), whose flags would pass an API key (the deployed lead's included), whose flags pick another session after its own (`--session`, `--session-id`, `--fork`, `--continue`, `--resume`, `--no-session`, `--session-dir`; restart refuses the same), a word of whose line (a flag, the lead's included, or its transcript's path) holds a NUL, which no argument can carry, or whose line is past that 128 KiB limit, is skipped with its reason, in the dry run too. So is a desk whose fresh record names another harness than `pi`; a record that names none, from before records did, still comes back. When it would otherwise have come back, its session stays held: no other desk is resumed onto it. The 128 KiB limit is measured on the line as typed, in UTF-8, whatever bercail's locale: `é` counts its two bytes. Bash in the C locale wrote it as `$'\303\251'`, so it refused some lines a restore now types. A missing deployed lead (`~/.local/share/bercail/pi/lead.json`, which `bercail update` writes) stops a restore, and its dry run, when a desk's line needs it: a plain record's, not a guarded lead's or reviewer's. So do flags, the lead's included, with a word that is not text. Found when the lines are first built, either stops the restore before anything is typed; found when a desk's line is built again, it stops the restore at that desk, after the desks before it. A dry run lists the desks this pass would try to type into; the live pass still looks again before each line. A desk started with `--session` and an id, or a prefix of one, records no session until Pi's desk extension names the one Pi opened, since a prefix after `--session-id` would open a new, empty session; until then the desk is skipped, as `no session yet`, even when its id was whole. A desk whose flags hold `--no-session` is skipped, as a flag that picks its session.
- **The live pass.** Just before it types into a desk, the restore asks `hc` for that terminal again: one that got busy or ended since is skipped, one `hc` recovers again waits, and an answer past 128 KiB, whole, stops the restore. Then it reads the desk's record again: one that is gone, or names another space, harness, session, transcript, folder, Pi or flags, is skipped (`its record changed since bercail first looked`), its session still held. One it cannot read, or one that now names another address than its file's, stops the restore, as at the first look. It reads the process arguments and the live claims again too, and counts every session `hc` has shown open in a terminal this pass, when it first looked or when it looked again at an earlier desk (a running desk's record as read then included), and every session this restore has typed, in any pass: a session any of them names is open elsewhere, and the desk is skipped. It checks the desk's folder and picks its Pi again: a folder gone, or no Pi fit to start, skips it as at the first look, and a Pi other than the one its line names changes the line. It takes the record's age as read then: one older than the window by now stays a shell. A heartbeat is no change: the mtime, the old Pi's pid and start ticks, and the issue and title the restore prints. Then it builds the line again: one that changed since (a transcript that now holds another session) is skipped the same way. It types into the address `hc`'s answer named, which must be the one asked. It removes the record of a terminal that had ended when it first looked; one that ends only by the second look keeps its record. It looks again every five seconds (`DESK_RESTORE_POLL`, whole seconds) until no desk waits for `hc`, for up to two minutes, and types into each desk once. Nothing is typed after the two minutes, whatever the poll. It fails when a desk still waits then, a line cannot be typed (`could not type into it`), or `hc` stops answering. One restore or `bercail desk restart` types into desk shells at a time: each takes `flock -n` on `bercail-desk-restore.lock` in `XDG_RUNTIME_DIR`, and a restore that finds it held says `another desk restore is running`. With no `flock` on PATH neither types anything and each says it needs flock; `--dry-run` takes no lock.
- **At boot.** bercail runs nothing at boot: Herdr's resume brings back the desks and the [routine loop](routines.md#the-scheduler). `bercail update` removes the Omarchy post-boot hook or systemd user unit (`bercail-desk-restore`) that bercail installed before. On a core older than 0.1.23, desks come back as bare shells; `bercail doctor` warns when the installed `hc` is that old. It does not ask the running core, whose version may differ, since asking would start a core. On any core, if a desk stays at a bare shell, wait for Herdr to finish recovering, then run `bercail desk restore --dry-run` before `bercail desk restore`.
- **After updating.** An already-running Pi may still have reported itself to Herdr. Restart eligible idle desks with `bercail desk restart DESK` before reboot to register the new wrapper. A Pi with `--no-session` has nothing to resume, and restore does not replay `--api-key` flags. The `desk-restore` skill can find a session for a desk with no usable record.
- **A desk secret.** A desk in a repo with a [desk secret](#a-desk-secret-per-repo), lead or autopilot, keeps it on native resume: the guard in the resumed Pi puts the `op` shim back on PATH and names the file again. Herdr keeps only the wrapper and `--resume` as the command to run, and the token was in neither Herdr's state, Pi's argv, nor the environment of Pi and its bash tool. The guard finds the secret by running `bercail policy show` (`BERCAIL_BIN`, else `bercail` on PATH): a Pi that cannot run it starts without the shim and without the repo's policy, and says nothing.

## A desk's model

`bercail desk model DESK PROVIDER/MODEL[:thinking]` switches a live Pi desk to another model, for example `bercail desk model t1c3 claude-bridge/claude-fable-5-2:high`. DESK is the terminal's address or name.

- **The channel.** The command writes a request to `~/.local/state/bercail/desk-commands/<address>.json` (0600) for the Pi process the desk's record names, and the `bercail-desk` Pi extension takes it. It is not a message: `hc send DESK "/model ..."` reaches the desk as chat from another agent, which it ignores, and no chat text switches the model.
- **When.** Only when the desk is idle: a run in flight finishes on the model it started with. An idle desk switches within a second or two and the command prints `switched to <model> (was <model>)`. A busy one prints that it switches when its current run ends.
- **Checks.** The terminal must be a live desk (`bercail.role=agent`) whose record names a running Pi. Before anything is written, `pi --offline --list-models` with the lead's extensions must list the model; the desk checks again against its own models and logins. A refusal while the command waits fails it with the reason; a later one shows in the desk and in the answer file below.
- **Thinking.** A `:thinking` suffix sets the level. Without one the desk keeps its own level, clamped to what the model supports.
- **What it updates.** Pi's footer and session (a `model_change` entry, then a `bercail-desk-model` entry naming both models), the `--model` in the desk's record so [a restore](#desks-after-a-reboot) brings it back on the new model, and the `bercail.model` label that `bercail shep brief` and `board` show. The desk's answer is in `desk-commands/<address>.done.json`. A desk started before `bercail update` brought this extension never answers: restart it, then switch again.

## A desk's guard prompt

When a desk's guard asks the person to confirm a command, the question waits in the desk's confirm dialog. `bercail desk prompt DESK` prints it, and `bercail desk answer DESK yes|no --prompt ID [--reason TEXT]` answers it, so Shep can answer for you without typing into the desk. DESK is the terminal's address or name.

- **The files.** While it asks, the guard writes the prompt to `~/.local/state/bercail/desk-prompts/<address>.json` (`id`, `pid`, `tool`, `command`, `reason`). `desk prompt` prints it as JSON with the desk record's `issue` and `issue_title`, only when the Pi that wrote it is the one the desk's record names. `desk answer` holds `<address>.answer.lock` (it needs `flock`), so one answer to a desk waits at a time; a second fails. It writes `<address>.answer.json` (0600) with a fresh nonce and waits up to `BERCAIL_DESK_ANSWER_WAIT` whole seconds (5) for the guard's receipt for that nonce, `<address>.done-<nonce>.json`. The guard acts on an answer only once that receipt is written.
- **Checks.** The words go in that order only, the one the guard reads too. `--prompt` must be the `id` of the prompt waiting now: a prompt that closed or changed since you read it is not answered. A `no` needs a `--reason`; the desk's agent sees it.
- **Outcome.** A taken answer prints `<address> answered Yes|No: <command>` and goes on the desk's issue as a comment (`bd comment`, or the trail's comments for `trail:<n>`). An answer the guard refuses fails with its reason. One it never takes in time is withdrawn and nothing is answered; one it took without saying what came of it fails as unknown, and `hc read <address>` shows the desk.
- **The card.** `--dry-run` writes nothing and prints the answer's text: the desk, its issue, the prompt, the command, and for a no the reason. Shep's Yes goes to a [guard card](shep.md#a-desks-guard-prompt) with that text, and runs on your Allow; its No runs, and no other agent may answer.
- **Secrets.** A credential in a URL (`https://user:token@host`) in the command, its question or a `--reason` prints, logs and reaches the desk as `https://***@host`. The card shows the whole command; the output line and the issue's comment cut one longer than 500 characters.
