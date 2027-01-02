# install

## Install it yourself

The current release and its version pin are in the [README](../README.md#or-install-it-yourself). Below, `<version>` stands for that release.

On macOS, release archives include GNU bash for Apple silicon and Intel Macs, with its source and license. The curl install, `bercail install` and `bercail update` set it up in `~/.local/share/bercail/bash/`. You keep your own shell: no separate Bash installation, `chsh` or PATH edit is needed. The CLI can run from Zsh, Bash or Fish.

When `$SHELL` is Fish, the installer sets up `PATH` in `~/.config/fish/conf.d/bercail.fish` (under `$XDG_CONFIG_HOME` if set). Open a new Fish shell and run `bercail help`. Fish ignores `~/.fishrc`, so the installer leaves any copy from an older release alone.

macOS's `/bin/bash` is 3.2, but bercail needs 4.4 or later. v0.21.0 stops before it can update under `/bin/bash`: run the curl install below once to recover. A branch or commit in `BERCAIL_REF` has no bundled runtime, so install a release first on a Mac without a supported Bash.

## mise + packslip (recommended for a manual install)

[mise](https://mise.jdx.dev) + [packslip](https://github.com/jdx/packslip). Each `v*` release publishes an archive per host (linux-x64, linux-arm64, darwin-arm64 and windows-x64, each with the compiled `bercail` for the commands ported to TypeScript), the portable `bercail.tar.gz` for any other host, and a signed `packslip.sigstore.json`. mise checks that signature against this repository and the archive digest before it unpacks anything, and it runs no downloaded code. The windows-x64 archive holds only `bercail.exe`, which runs `bercail version` and the first part of `bercail doctor` (dependencies and config.toml), and nothing else yet.

```bash
mise use -g packslip:github.com/simoncrypta/bercail   # mise 2026.9.2+
bercail install                                       # full install from that release
```

Without mise, the packslip CLI installs the same release and links `bercail` into `~/.local/bin`:

```bash
packslip install github.com/simoncrypta/bercail      # packslip 1.5.1+
bercail install
```

mise holds back each new release for its first 24 hours (`minimum_release_age`), so right after a release `mise use` and `mise up` still install the previous one. To take bercail's releases the day they come out, exclude it from the hold once:

```bash
mise settings add minimum_release_age_excludes packslip:github.com/simoncrypta/bercail
```

Or pin one release: `mise use -g packslip:github.com/simoncrypta/bercail@<version>`. The tools bercail installs through mise (worktrunk, tuicr, beads, pi, jq, fzf, bgrep) skip the hold: a minimum in `lib/deps.json` can move the day a release comes out.

The first install trusts the repository's signer, and later installs must match it. `bercail install` runs the release's own `install.sh`. mise or packslip keeps the `bercail` command, so the installer does not copy a second one into `~/.local/bin`. Upgrade with `mise up` (or `packslip install` again), then `bercail update`.

## curl

curl is still supported. bercail.dev serves `install.sh` from the latest release's tag. The installer downloads that release's portable `bercail.tar.gz`, compiled `bercail` included. Each install or update unpacks its own copy and points `~/.local/share/bercail/release` at it:

```bash
curl -fsSL https://bercail.dev/install.sh | bash
```

`--yes` is non-interactive (`bercail install --yes` too; through curl, `| bash -s -- --yes`). From a clone: `./install.sh`. The installer's flags are in [cli](cli.md#install--cli).

master is unreleased trunk; neither the curl install nor its `bercail update` reads it. To install another tag, a branch, or a commit, set `BERCAIL_REF` and take `install.sh` from the same ref (`curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/master/install.sh | BERCAIL_REF=master bash`). A branch or a commit has no release, so it installs GitHub's source archive, without the compiled `bercail`. Install a release for [`shep status` (also the default for `bercail shep`), `shep diagram`, `doctor`, `todo`, `config get` and the other compiled commands](development.md#the-compiled-bercail). `BERCAIL_REF=<tag> bercail update` works for a release after v0.14.0; for v0.14.0 or older, use that tag's own `install.sh` the same way.

## What the installer does

Bercail runs on the Herdr app. When it is missing, the installer runs [herdr.dev](https://herdr.dev)'s own installer (`~/.local`, no sudo), which brings herdr-core (`hc`); the app keeps both updated after that. The installer copies the bercail layout and its mods into `~/.config/herdr-app`: `bercail-desk` (the desk and Review), `bercail-shep` (the Shep view), `bercail-spaces` (Desks and Other spaces), `bercail-agents` (for older layouts), `bercail-review` (the Stack tab of a `bercail review-pr` space), and `bercail-pane` (Herdr's pane header, which can make [focus follow the mouse](config.md#focus-follows-the-mouse)). It adds its keys to the `layout:bercail` section of `keys.json`, beside [Herdr's default keys](keys.md#herdrs-default-keys). Switch to it once with `Ctrl+Shift+L` → bercail.

It also installs what bercail needs, and does a little extra on Omarchy, Linux, and macOS. See [development](development.md#dependencies) for the list and [platforms](development.md#platforms) for the details. Every file it writes is listed in [config](config.md#files-bercail-manages).

On **Linux x86-64 with glibc 2.36 or later**, a full install and `bercail update` require Git 2.46.0 or later and exactly [enclos 0.1.0](https://github.com/simoncrypta/enclos/releases/tag/v0.1.0). Both check before deploying bercail's files. If `getconf GNU_LIBC_VERSION` fails and `ldd --version` doesn't identify musl, fix `getconf` and retry. Worktrunk stays installed. Clients and other targets skip enclos.

The curl installer and updater check before switching the `release` link. An older updater can still switch that link before it starts the new code. If enclos is missing, the installer asks once. With mise it uses the http backend. Without mise it uses curl and installs to `~/.local/bin/enclos`. Both verify the archive against the SHA-256 in `lib/deps.json`. If the check fails, retry the download. Don't change the pin to match a failed download.

`bercail doctor` checks the versions on `PATH`. If your enclos differs, put the pinned version first or move yours aside and run `bercail update` interactively. Even `--yes` won't overwrite it. If mise or packslip has already switched bercail and you need to go back, select the previous package version and run `bercail install` from it.

The installer and `bercail update` replace a changed copy of the CLI and its Pi modules by writing the new file beside it and renaming it over, so a `bercail` command or Pi that already opened it finishes reading the old file. Where a deploy keeps a symlink you put in place of a file, it writes through it, so the target (your dotfiles, say) is rewritten in place; bstack's and Shep's Pi folders replace such links with files.

The libraries go in whole. `~/.local/share/bercail/lib` is a link to a `lib-XXXXXX` folder beside it that no deploy changes, holding the libs, the release's `build-id` and its compiled bercail (an empty `libexec/` when it has none). When the release changed, the deploy fills a new folder and points the link at it in one rename. A `bercail` resolves the link once as it starts, so one that starts, loads a lib late, or runs the compiled bercail late during an update gets one release. Two updates fill and publish their folders one at a time: a lock on `lib.lock` beside the folders, which goes when its update ends however it ends; the second says it is waiting. If the source's `build-id` changes during the copy, the update stops before publishing the folder and asks you to try again. The folder an update replaced is stamped as it is replaced and stays a day; after that, a later deploy removes it.

What this does not cover:

- A `bercail` that runs on more than a day past an update can find a lib it loads late gone.
- `~/.local/bin/bercail` itself is a separate file, replaced in the same update just after the libraries (before them on the first update onto this layout). The files an update deploys after the libraries (skills, Pi modules) are not part of the folder.
- The first update onto this layout, the one that turns the older `lib` folder into the link, cannot pin a `bercail` started before it is done. If it stops between its two renames and leaves no `lib`, `bercail` takes the newest folder until the next update links one.
- `bercail update` to a release from before this layout first makes `lib` a folder again, a copy, since that release deploys through it; that release's piped `install.sh` writes into the folder `lib` names.
- Each curl install or update now deploys from its own download. That keeps another download from replacing its source, but the library lock doesn't cover the whole install. Run installs and updates one at a time. If you deploy from a clone, don't edit it during the copy: a `dirty` or `unknown` build id can hide a mix of files.

## Local Dolt for Beads

With many desks, even `bd show` can time out waiting for the embedded database. On a copy of a 1,249-issue store, ten concurrent readers hit a two-second limit on all 90 `show`, `list` and `comments` calls. With one warm server per repo, none timed out (p95 by command: 325, 860 and 524 ms). Ten full `list --all --limit 0` calls at once still took 2.19 s at p95. Full GC halved the embedded store but left the queue. Don't compact as part of the switch: it rewrites history, and the default replay failed on an older schema change in this store.

**Install the tool first.** For bd 1.4, use Dolt ≥ 2.6.0 (tested with 2.8.6). With mise, set `dolt = true` under `[beads]` in [config.toml](config.md) and run `bercail reconfigure`. Install and update use the same tested version for a missing binary: `mise use -g github:dolthub/dolt@2.8.6`. Without mise, install [Dolt](https://github.com/dolthub/dolt/releases) yourself. Check `bd --version` and `dolt version` on the machine running the desks. This setting never changes a database, starts a server or upgrades an existing binary.

It also puts bercail's launcher at `~/.local/bin/dolt`. bd starts its long-lived server from whichever client comes first, with that client's environment. An agent's `TMPDIR` is a scratch folder that bercail removes when the agent ends, and from then on every backup and push of that server fails. The launcher drops a scratch `TMPDIR` for `dolt sql-server` only, then runs the next `dolt` on your PATH. Agents get it first on PATH; a shell they start that puts another `dolt` before it goes past it. If you keep your own `dolt` in `~/.local/bin`, bercail leaves it and says so; move it to another folder on PATH. `bercail doctor` looks at a server that bd started on this machine and that answers on a local TCP port: it fails when the server's temp folder is gone, and warns when it is an agent's.

**Switch one main checkout at a time.** These steps are for bd 1.4's default local `embeddeddolt` layout only. The mode in `.beads/metadata.json` wins over `config.local.yaml`. If tracked, coordinate the edit with every clone: checking out the new mode without moving that clone's data can open an empty store. Don't switch modes by changing branches.

1. Pause Shep, routines, desks and other bd clients in every worktree. Confirm `bd dolt status --json` names this checkout's `.beads/embeddeddolt`, with no server, shared store or overrides. Save `bd list --all --limit 0 --json`, `bd dolt remote list` and a full private copy of `.beads` outside the repo. Verify the backup before proceeding.
2. From the main checkout, move the existing data, including its history and remotes. Don't run `bd init`, import JSONL or start over an empty directory. Stop on any error; if interrupted between renames, restore the matching directory name and mode before any bd call.

   ```sh
   (
     set -eu
     cd .beads
     test ! -e dolt && test ! -L dolt || exit 1
     db=$(jq -er 'select(.dolt_mode == "embedded") | .dolt_database' metadata.json)
     test -d "embeddeddolt/$db/.dolt"
     next=$(mktemp metadata.XXXXXX)
     jq '.dolt_mode = "server"' metadata.json > "$next"
     mv embeddeddolt dolt
     mv "$next" metadata.json
   )
   ```

3. Run `bd dolt start`, then `bercail doctor`. Compare the issues and remotes with the saved results. In a linked worktree check `COLUMNS=32768 bd dolt status --json` for the **same data directory, PID and port**, and read a known issue. Only then resume clients. `bd dolt push` and `bd dolt pull` still use the existing remote; no sync is part of the switch.

**Backups and sync are separate.** In server mode bd 1.4 defaults to no automatic backups. This repo sets `backup.enabled: true`, `backup.git-push: false` and `backup.git-repo: ""` to keep backups in `.beads/backup/`.

For private issues, use a private Git repo for Dolt, separate from the public code repo. Dolt 2.8.6 needs an existing branch there, even if the first commit contains no files. Before pushing, verify the repo is private and that `bd dolt remote list` and `bd config get sync.remote` both point to it. `bd dolt push --no-adopt origin` uses the configured Dolt `origin` without adopting the code repo.

bd's [sync setup guide](https://beads.gascity.com/getting-started/sync-setup) makes the code repo's `origin` the Dolt remote. Don't follow that default when the code repo is public: `bd dolt push` would publish every issue and comment there.

### Moving a store to bd 1.5

Use [bd 1.5.1](https://github.com/gastownhall/beads/releases/tag/v1.5.1) for every client of a shared store to prevent lockouts when clients use different home directories. From 1.5.0, replace the binaries only. From 1.4 or earlier, the migration below is one-way: bd 1.4 refuses the store afterwards, and only a backup takes you back. bercail never upgrades a bd that is there and never migrates a store: both are yours to do, for all of a store's machines and clones together.

1. Pause Shep, routines, desks and other bd clients. If the store has a Dolt remote, use the old bd to run `bd dolt pull`, then `bd dolt push`, in every clone. Finish with the clone that will migrate, so it has everyone's work.
2. In each clone, stop the server if there is one (`bd dolt stop`), then keep a full private copy of `.beads` outside the repo.
3. Install bd 1.5 everywhere that uses the store. `which -a bd` finds a second copy. Keep the old bd binary until step 6 passes in every clone: step 5 can need it, and so does going back to the backup. Every other store on that machine now needs these steps too, so do step 1 in those first.
4. In that one clone, run `bd migrate schema`. Add `--force` only if bd stops and names it for your case. Then run `bd dolt push` if the store has a remote.
5. In each other clone, run `bd dolt pull` and don't migrate: two clones migrated separately can lose the ability to sync. If bd 1.5 refuses the pull, that clone still had unpushed work: run `bd dolt pull` there once with the old bd, then go back to 1.5.
6. Check that `bd list` and a `bd comment` both work, then resume.

Test with a write, because reads can mislead. Before the migration, bd 1.5 refuses to read or write issues in an embedded store. In a server-mode store it still reads them and refuses only writes, so a handoff starts without its comment on the issue. On a store with a remote, bd can print that it is "auto-applying" the migration when it has changed nothing.

Even bd 1.4 can pull a migration that leaves it unable to open the clone. The guard asks before each standalone `bd dolt pull` in a desk and refuses other agent pulls. It also refuses writes it recognizes to `.beads/.env`. Before running bd, check that file yourself. Remove `BD_ALLOW_MIGRATE` and `BD_ALLOW_REMOTE_MIGRATE`, or even `bd list` could migrate the store. The [release notes](https://github.com/gastownhall/beads/releases/tag/v1.5.0) cover shared servers and Gas City.

### A daily private copy

`bercail beads-copy <repo> <owner/name>` pushes a repo's beads to one private GitHub repo. Run it as a [routine](routines.md) in `~/.config/bercail/config.toml`:

```toml
[routine.beads-copy]
command = ["bercail", "beads-copy", "~/Work/my-repo", "me/my-repo-beads"]
at = "13:00"
```

Use one routine per target, from the main checkout. The target must be private and have a branch: create it with a README. Keep it private, as each push publishes every issue and comment to whoever can read it. The command needs `gh` signed in with write access.

Each run checks the name and private visibility on github.com before fetching and again just before pushing. The live server writes a filesystem snapshot, not a Git remote. A separate Dolt process restores the snapshot and converts it to Git using only local files. bercail pushes `refs/dolt/data` from a fresh bare repo to `https://github.com/<owner/name>.git` without redirects. Neither bd's `origin` and `sync.remote` nor your Git settings choose the destination.

Allow room under `~/.local/state/bercail/beads-copy` for the snapshot, restore, Git mirror and a clone of the published copy. The command fetches the whole published copy each day and removes the run folder on exit. A hard kill can leave a folder behind.

The command stops if a branch on GitHub has commits missing from the snapshot. That can happen when another machine pushed there or after a local rollback. Inspect the private copy first. With `sync.remote` and `origin` on the private repo, `bd dolt pull` merges its main branch. Recover any other branches you need, then retry with `bercail routine run beads-copy`.

A routine sends Shep an event for each finding, once a day while a copy stays behind:

- `beads-copy:<repo>:private`: today's push did not happen or did not work. It gives the reason.
- `beads-copy:<repo>:local`: `.beads/backup/manifest` is missing, or over an hour older than the last commit, or bd did not say when that was. With no new commits an old backup is still current. `bd backup status` shows a new time after a failed backup too, so don't judge by it; the reason is in `.beads/dolt-server.log`.

`bercail routine run beads-copy --dry-run` asks GitHub whether the repo is private and checks the local backup without starting a stopped server or running a backup. If the server is stopped, the preview reports that it can't check the last commit. bd's own `dolt.auto-push` doesn't check that its remote is private and doesn't report a failure to Shep. Leave it off.

### Restore from the private copy

The copy has every issue, comment and commit as of the snapshot in the last successful run. Writes during the upload go into the next snapshot. Try it in an empty folder first, which touches no live data:

```sh
dolt clone git+https://github.com/me/my-repo-beads.git beads-check
cd beads-check && dolt sql -q 'select count(*) from issues'
```

- **On a new machine,** clone the code repo. Check that `sync.remote` in its `.beads/config.yaml` names the private repo, and set it if not: without it, bd looks for issues in the code repo's `origin`. Run `bd bootstrap --dry-run`. Go on with `bd bootstrap` only if the plan says `clone from remote` with the private URL.
- **In a checkout whose database is lost or damaged,** pause every bd client and run `bd dolt stop`. Move `.beads/dolt` to a private folder outside the repo; don't delete it, as it may hold newer issues. Then preview and run `bd bootstrap` as above. It keeps the server mode in `.beads/metadata.json`.

Compare `bd list --all --limit 0 --json` with what you expect, and check `bd dolt remote list`, before you resume clients. If `.beads/backup` is newer than the private copy, start from it instead: see `bd backup restore --help`.

### The server's port and process

bd binds `dolt sql-server` to `127.0.0.1` on a free port recorded in `.beads/dolt-server.port`. Use this only on a trusted machine: other local users can reach that listener. No fixed port, shared server or systemd unit is needed. For explicit server mode, `bercail doctor` runs `BEADS_DOLT_AUTO_START=false bd dolt status --json` in the main checkout. With auto-start off, bd 1.4 pings SQL without waking the server. `bd dolt test` alone can pass on an unrelated open port. A normal bd read can auto-start the server. Once you've checked the data is in place, you can warm it with `bd dolt start`. If that fails, inspect `.beads/dolt-server.log` before retrying.

**A live server but missing or stale pointers.** Never run managed bd commands on a host store from a private PID namespace. In bd 1.4.0, 1.4.2 and 1.5.0, `bd dolt status` can mistake an invisible host PID for a dead server and delete both files. If the network is isolated too, even `bd list` can do this after a failed connection. A temporary HOME doesn't isolate a checkout. The verify-bercail CLI drive substitutes an offline bd for doctor and Shep.

On Linux, a narrow exported `COLUMNS` can also cut `sql-server` out of `ps` output and trigger the same cleanup. bercail gives its bd reads and writes a wide `COLUMNS`. This doesn't change an agent's shell. On the host, use `COLUMNS=32768 bd …` for direct calls (omit the prefix to undo). It can't make a hidden PID visible.

For the default local layout above, `bercail doctor` uses `lsof` and `ps` when available. It changes neither file. If the server is still listening, **don't start or stop a server**. Each failed start can replace the port in `dolt-server-config.yaml`.

1. Pause bd clients in all worktrees. From the main checkout, run doctor again. Check `ps -ww -p PID -o args=`, `lsof -a -p PID -d cwd -Fn` and `lsof -nP -a -p PID -iTCP -sTCP:LISTEN`. Require one `dolt sql-server` using this checkout's generated config, working in its `.beads/dolt`, with one loopback listener. Stop on any ambiguity or override.
2. Substitute that port in `BEADS_DOLT_SERVER_PORT=PORT BEADS_DOLT_AUTO_START=false bd dolt status --json`. Require `running: true` and the expected database. With the same two variables, read a known issue. This also gives temporary access without repairing the files.
3. Keep each file that matches. Set a wrong `.pid` aside privately only after verifying that PID is gone. Set a wrong `.port` aside only after verifying nothing listens there. If uncertain, stop and use the temporary access above. Never overwrite a file or follow a symlink.
4. With clients still paused, recheck the live PID, cwd and port. Create only absent files, one decimal number per file, mode 600: `.beads/dolt-server.port` first, then `.beads/dolt-server.pid`. Stop if anything changes. Drop the two `BEADS_` overrides and verify `bercail doctor` and `COLUMNS=32768 bd show ID` before resuming clients.

**Roll back the switch to server mode:** pause clients again. Run `bd dolt stop` and verify `bd dolt status --json` reports it stopped. With no `embeddeddolt` already there, move `.beads/dolt` back to `.beads/embeddeddolt` and restore `"dolt_mode": "embedded"` before using bd. Recheck issues and remotes. Keep the current data, not a pre-switch backup missing newer writes.

## From herdr.dev

The layout is also shared on its own at [herdr.dev/layouts](https://herdr.dev/layouts/): [`bercail/`](../bercail) holds the layout, its mods, its keys, and a [RECIPE.md](../bercail/RECIPE.md). When you ask your agent to add it, the recipe tells it to ask you, install bercail with the commands above, switch to the layout, and then tell you the keys and commands to start with.

If you'd rather add only the layout, you get the desk and Review, but the desk runs plain `pi` instead of bstack, Review needs tuicr installed separately, and there are no worktree spaces, handoff, skills, or Shep. It needs the Herdr app (`herdr-app`, `~/.config/herdr-app`), not the `herdr` terminal and its `herdr plugin` system.

## Updating from an older release

**From v0.22.3.** If you used Basecamp, move any open todos to Fizzy before updating. `bercail update` doesn't move them. [Replace the old targets and routes](config.md#moving-from-basecamp) after the update. Run `bercail doctor` to check the boards.

For a curl install, run `bercail update` on its own. This first update uses v0.22.3's downloader. Subsequent updates use a separate folder for each download. For mise or packslip, [upgrade the package first](#mise--packslip-recommended-for-a-manual-install).

Run `bercail bstack status` to check the models for new desks. The lead and `bstack-builder` now default to GPT instead of Claude. Explicit [role settings](bstack/08-make-it-yours.md) still win. [Shep and Discuss](shep.md#sheps-model) now choose their model separately from the lead and default to Opus.

The update doesn't upgrade an existing `bd` or migrate your issues. If you also plan to upgrade Beads, [back up the store first](#moving-a-store-to-bd-15).

**Older installs.** `bercail update` reaches this release from v0.15.0 or later. An install at v0.14.0 or older cannot update in place. v0.14.0's `bercail update`, for one, stops on `bin/agentic-dev`, a file this release no longer ships, after it has copied the new `bercail` command and shell files. Reinstall instead, with any install above (from a clone, `./install.sh`). It keeps your `config.toml`.

A reinstall over v0.14.0 or older leaves two things behind: the `agentic-dev` command in `~/.local/bin` (it runs `bercail`) and `~/.local/state/agentic-dev`, where those releases kept the handoff log. bercail reads neither; delete them once nothing of yours uses them.

An update moves `[graphite]` entries in `config.toml` to `[git]` (`true` becomes `"gt"`, `false` becomes `"gh"`).

If a script reads `handoff-spawn`'s JSON, use `git` (`gh`, `gt`, `origin` or `entire`) instead of `graphite`, `herdr` instead of `socket`, and `space` instead of `workspace`. Pass `--space` instead of `--workspace`.

bstack is always on: `bercail bstack on` and `off`, `./install.sh --no-bstack`, and `[bstack] enabled` are gone. The first update removes `enabled` from `config.toml`. If it was `false`, or the install was made with `--no-bstack`, that update sets up bstack's Pi profile and says so: the desk then runs bstack's lead with bercail's [guard](config.md#git-policy-per-repo), where it ran plain `pi`. Restoring an old plain-Pi desk also loads the current lead, keeping its session and any saved model or tool flags. Desks that already recorded the guard or the read-only review profile keep that profile.

The shell block no longer defines `t` (open the Herdr app) and `d` (short for `dev`), and no longer removes an alias of yours by those names. If you used them, add `alias t=herdr-app` or `alias d=dev` to your own shell rc, after bercail's block.

From 0.8 (the Herdr terminal and its layout plugin), the full install above also adds the Herdr app. bercail no longer touches `~/.config/herdr`, the old plugin, or the `herdr` binary; remove them when you no longer need them.

## A laptop, with bercail on another machine

A Herdr window on a laptop can drive bercail on another machine (here `box`): Shep, the desks, repos, Pi and its logins, beads, tuicr and worktrunk all stay on `box`, and the laptop gets only the Herdr app half. [bercail on another machine](config.md#bercail-on-another-machine) says what the mods then do, and what does not work across machines yet.

1. On `box`, install bercail as above, if it is not there yet.
2. On the laptop, install the [Herdr app](https://herdr.dev) and add `box`: `hc machine add box` (any target ssh reaches, `--name box` to choose the name). `hc machine ls` shows it. Herdr puts `hc` on `box` if it has none.
3. On the laptop, get bercail's files at the version `box` runs, and install the client half from them:

   ```bash
   git clone https://github.com/simoncrypta/bercail ~/Work/bercail
   git -C ~/Work/bercail switch --detach v<version>   # or the commit box runs
   ~/Work/bercail/install.sh --client box
   ```

   Or from the release `box` runs: `curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/v<version>/install.sh | BERCAIL_REF=v<version> bash -s -- --client box`, or `mise use -g packslip:github.com/simoncrypta/bercail@<version> && bercail install --client box`. Without the version, both take the latest release.
4. `bercail doctor` on the laptop checks the Herdr app, the layout, mods and keys, that `hc` reaches `box`, and that `box` runs the same bercail version, at the same commit when both name one. Open the window, switch to the bercail layout (`Ctrl+Shift+L`), and `box`'s spaces, Shep and desks are there.

`--client box` installs the `bercail` command (`~/.local/bin/bercail` and its `lib/`), the layout, the five mods, the `layout:bercail` keys, and `[herdr] backend = "box"` in `~/.config/bercail/config.toml`, keeping anything else in that file. It installs the Herdr app and `jq` if they are missing, and nothing else: no shell block, worktrunk hooks, skills, Pi, bstack, Shep, tuicr or Omarchy extras. It removes nothing an earlier full install left, and a client doctor does not look at those parts: on a laptop that had one, run `bercail uninstall` first (answer no to removing `~/.config/bercail`), then `--client`.

It records the mode in `~/.local/share/bercail/install-mode`. From then on, `bercail update`, `install.sh` without `--client`, and `bercail dry-run` stay client-only, `bercail doctor` checks only the above, and `bercail reconfigure` refuses (it belongs on `box`). `--client <other>` points the laptop at another machine. To make the laptop a full install, delete that file and `[herdr] backend` from `config.toml`, then install again.

Update both together: `bercail update` on `box`, then on the laptop. The laptop's mods call `box`'s bercail, so a version apart can break them. Doctor reports version skew first. If the versions match, it compares the deployed client's commit with the backend's `Build:` line from `bercail help`. Activating a new mise or packslip package changes the client command, but not the deployed mods until you run `bercail update`. If the two commits differ, doctor prints both without guessing which is older. If either commit is unavailable (`dirty`, `unknown`, or no `Build:` line from an older backend), doctor checks only the version.

On a laptop installed from a clone, `bercail update` first fetches the latest release's tag from github.com/simoncrypta/bercail (never the clone's `origin`, which may be a fork, and never `box`). It deploys only when the clone is checked out at that tag's commit with no changes. When a clone with no changes sits elsewhere and the update runs in a terminal, it asks `[y/N]` whether to check the release out there (a detached HEAD, no branch moves) and, on yes, does so and deploys it. A checkout git stops (an ignored file of yours that the release tracks is kept) or one that leaves changes in the clone deploys nothing. Otherwise (no, changes in the clone, no terminal, or `BERCAIL_NO_PROMPT=1`) it deploys nothing, exits 1, and prints the command that checks the release out:

```bash
git -C ~/Work/bercail fetch --no-tags https://github.com/simoncrypta/bercail refs/tags/v<version> && git -C ~/Work/bercail switch --detach FETCH_HEAD
```

`BERCAIL_REF=v<version> bercail update` checks the clone against that release instead, for a `box` that runs an older one; it takes a tag only. `BERCAIL_REF=HEAD bercail update` deploys the clone as it sits, with a warning that it is a dev build. A clone deploy records `dirty` if it has changes or untracked files that Git does not ignore. A laptop running a bercail older than the clone update check still copies its clone as it sits: check out the release once with the command above, then run `bercail update`.

**Why a clone, not a copy from `box`.** The laptop could copy bercail's files from `box` over `hc`, and always match it. Then `box` would choose the code the laptop runs: the mods are unrestricted code with the laptop's access to every machine it added. Today trust goes one way, the laptop runs things on `box` and nothing on `box` reaches the laptop; a copy from `box` would turn that around. Get both copies from the same upstream. Doctor checks whether they match.

## First run

In Bash or Zsh, run this shortcut in a repo:

```bash
dev          # this directory's space
```

A repo's main checkout opens on a plain shell; `Ctrl+Shift+A` starts [an agent there](keys.md). A worktree's space starts its desk as [bstack](bstack.md)'s Pi lead on its own, shown in the desk column. Quit it and it stays quit until `Ctrl+Shift+A` or `dev`, even across a reboot; one still running at shutdown [comes back](config.md#desks-after-a-reboot).
