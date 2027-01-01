---
name: verify-bercail
description: >-
  Use at /validate or to verify bercail CLI, deploy, handoff, desk restore, or
  bstack changes. Run the full suite only on GitHub.
---

# verify-bercail

At `/validate`, use `.agents/skills/verify-bercail/run.sh DIR FLAG` with a
fresh evidence folder under `.bercail/verify/` for each pass:

- `--tests-only` on each revision: the local plan and `bash tests/lint.sh`.
  Follow `/validate` for unchanged catch-ups.
- `--drive-only` once per job, after independent review, on the tree going
  to human review. Check that `git write-tree` matches `validate.json` and
  there are no unstaged edits. Record the result in the receipt and description,
  then stamp and check again. Fix failures before handoff. On later revisions
  cite the original drive, not a new run.

Each pass prints its evidence folder. Without a flag the script runs both,
even if tests or lint fail. Each queued step prints its log path before
waiting for a [slot](../../../docs/development.md#heavy-work).

Keep tracked files still. Each pass compares their names, inodes, change
times and regular-file contents at the start and end.
It names changed files and fails even if you restored the bytes and mtime.
Run again after the edits stop. This is a pair of reads, not a watcher: a swap
that leaves no trace between them (for example, within one filesystem clock
tick) can go unseen. Untracked files and Git's index refresh don't count.

## Tests

The test pass runs `bash tests/run.sh --affected origin/master`. Don't repeat
it. A small selection runs locally. When the plan calls for the full suite on
[GitHub](#the-whole-suite-on-github), run only new or modified test files and
any [offline Pi checks](#pi-extensions) the change requires. If there are
none, only lint runs. While working, you can still name a test file directly:
`bash tests/run.sh tests/plan.test.ts`.

If Git can't list the changes, only `tests/suite.bats` runs. Fetch a missing
`origin/master` and run again. A test that writes real state or leaves a process running fails the run.
The live proofs (`tests/run.sh --live`) are separate.

Run it from the checkout you are proving, or a `git clone --no-local` of it
with the diff applied. Not a `cp -a`: a worktree's `.git` is a pointer to the
real repo. Not with `GIT_DIR` pointed at another checkout: the suite drops
every `GIT_*` variable it inherits, but what you run beside it does not.

## Pi extensions

Changes to Pi extensions, the bstack profile, the desk launcher or the
files that call `deploy_bstack` keep these offline checks in the local
plan even when CI needs the full suite:

- Standalone `bstack setup`, `reconfigure` and partial installs, including
  failures while withdrawing old launchers and publishing new ones.
- Custom and resumed desks: compare launch flags with runtime parsing. Keep
  extension discovery off. The only project extension allowed alongside
  bercail's own is a trusted repo's Entire extension.
- Model pins on reload, reviewer reuse, compaction and branch summaries.
  Queued reviews and summaries must stop when the reviewer changes.
  They still run with an unchanged profile, including Pi's default model.

## The whole suite on GitHub

Require a passing `github.sh wait` for the staged tree on each revision,
at any stakes, even when no tests were skipped locally. Only reuse a green
run when `/validate` allows it: `bercail catch-up` succeeded on the verified
tree, its `added and removed lines` verdict was `unchanged` or `rebuilt reader rows only`,
and nothing else was edited. Record the original tree, run URL and exit code.
Land CI still gates the exact commit.

Q2573@1 lets every bercail desk run only the `bercail-verify/` push and delete that `github.sh` prints
without asking per job. Check the staged diff first. The guard still decides each command.
`github.sh` snapshots the index without moving the branch. It refuses unstaged or untracked files.

```bash
.agents/skills/verify-bercail/github.sh          # prints the push, then the wait
git -C <checkout> push origin <sha>:refs/heads/bercail-verify/<branch>/<sha>
.agents/skills/verify-bercail/github.sh wait bercail-verify/<branch>/<sha>
git -C <checkout> push origin --delete refs/heads/bercail-verify/<branch>/<sha>
```

Run each command as it prints it, each as a tool call of its own, so the guard
sees the push and the delete. `wait` exits 0 only when `ci.yml`'s run on that
ref succeeded, and prints the run's URL. Delete the ref whatever the result;
the run stays on GitHub. Record it in `.bercail/validate.json` as a test check:
the `wait` command, its exit code, and the run's URL as its evidence.

## Launch

The CLI drive makes a temp directory and points `HOME`, the `XDG_*` dirs and
`INSTALL_SRC` at it, with this checkout as the source. It clears the desk's
`HC_*` variables, writes a `config.toml` with an Astra lead and an Opus builder,
and runs `bercail reconfigure` to deploy into that HOME.

The CLI drive shadows `bd` with an offline stand-in. Doctor and Shep can
find the real main checkout through Git despite the temporary HOME. In a
private PID and network namespace a real `bd list` can delete that checkout's
Dolt PID and port files.

`herdr-app` reports no window, both on `PATH` and through `HERDR_APP_BIN`.
The drive clears `HERDR_APP_CONFIG_DIR` and `ENTIRE_PLUGIN_DIR`. Stand-ins for
`claude`, `entire`, `entire-brain`, `entire-graph`, `gh` and `origin` keep
account, plugin and repo checks offline. A `tuicr` stand-in keeps `reconfigure`
from trying to install it. The drive stops if any of these tools, `bd` or
`herdr-app` resolves elsewhere.
`hc` answers for one live desk at a bare shell, accepts `run`, and logs every
call; the real `hc` would start or reach a Herdr core. `pi` reports the real
Pi's version, a catalog with Opus and Astra and no login, and installs
nothing, so the deploy fetches no bridge from npm.

## Doctor

`bercail doctor` on that HOME. Exit 1 is expected, because the temp HOME has no
Herdr layout or shell block. Pass means it reached its bstack section. Exit 2 or
higher is a crash.

## Drive

| Step | Proves |
|------|--------|
| `bercail desk restore --dry-run` on a seeded record | says `would resume`, sends no `hc send`, leaves the record unchanged |
| a desk session (`bercail-desk-agent` on a stand-in `pi`) | its `TMPDIR` is its scratch folder, in the real `/var/tmp/bercail-<uid>` (the throwaway HOME does not move it); the stand-in's `mktemp` file and folder, and Node's temp dir and compile cache when there is a Node, all land in it; with a Node, a socket binds at Chromium's `org.chromium.Chromium.XXXXXX/SingletonSocket` under a launcher's `mktemp -d` folder in it, so a nested launcher's socket still fits; no `verify-desk.*` appears in `/tmp` (only that name is looked for); and the folder is gone once the desk exits. The run's sweeps take `$box/system-tmp` as `/tmp` (`BERCAIL_TMP_ROOT`), so it removes nothing from the real one |
| `handoff-spawn --info` | prints JSON |
| `bercail bstack status` | reports the profile, models and logins |
| deployed files | the lead's `lead.json` loads the guard, review-pr's `review.json` has only read tools and the description standard, `/validate` is there and `/ready` is not, the `describe` skill is installed |
| `bercail describe template` on this checkout | the command loads and finds no PR template here |
| `bercail policy show --json` on this checkout | reads `.bercail/policy.toml`, and a fresh HOME has not trusted it, so push stays `ask` |
| the pinned Claude model | the `bstack-builder` role in `roles.json` runs it |
| `bercail routine run`, `run --dry-run`, `list` on a `[routine.verify]` command routine | its one finding is emitted as one event in Shep's inbox, the same finding again is quiet, a dry run prints the changed finding, and `list` shows the last outcome |
| `bercail routine enable deps`, `config get`, `routine disable deps` | enable prints the lines it adds, at the deps built-in's documented `08:00`, bercail reads that back, and disable takes the entry out |
| `bercail routine run --dry-run` on a `[routine.tidy]` of the cleanup built-in | it runs from this checkout, finds nothing on a fresh HOME, and writes no `seen-done.json` |
| `bercail routine tick` twice, `shep status`, `routine start` | the tick starts the routine that never ran and not the one that ran today, its run writes its line, a second tick starts nothing, `shep status` says the loop is not running and when it last ticked, and `start` asks the stand-in `hc` for the hidden `bercail-routines` terminal |
| `bercail shep remember`, `repos --json`, `run` | `repos` finds this checkout's main repo from Shep's extras file; Shep starts on Opus despite the Astra lead and writes `.pi/settings.json` with Opus at 250k of its 1M window and a start context without a copy of the saved rule |

## Evidence

`.bercail/verify/<timestamp>/` (gitignored):

- `summary.tsv`: step, exit code, command.
- `tests.out`: local test output. For a full plan, it says why, lists every file left to GitHub and flags the affected ones when the reader table and weights are available.
- `checks.tsv`: `ok` or `FAIL` for each claim about the state the run left.
- `<step>.out`: each step's output.
- `hc-calls.log`: every call to the stand-in.
- `config.toml`: the config the run ended with.

Quote each pass's `summary.tsv` exit codes and folder in the `/validate` report,
and the GitHub run's URL when there was one.

## Cleanup

The script's trap removes the temp directory, on failure too. It starts no
daemons, and evidence stays. Prune old `.bercail/verify/` folders by hand.

## Not proven here

A real Herdr core, a real resume typed into a desk, and connected plans. For
those, run `bercail desk restore --dry-run` and `bercail doctor` on the real HOME.
