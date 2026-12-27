# bercail

An agentic development environment on the Herdr app: one worktree per space, one
desk agent per space, review in tuicr. Bash CLI plus Herdr mods, skills, and docs.

## Layout

- `bin/bercail`: the CLI entry point. It sources `lib/*.sh`, one file per area
  (`desk.sh`, `bstack.sh`, `routine.sh`, …).
- `install.sh`: installer and deploy; `manifest.json` holds the version.
- `src/`: the compiled bercail (TypeScript on Effect, a Node single executable per OS); `bin/bercail`
  forwards the commands ported to it (`docs/development.md#the-compiled-bercail`).
  `packaging/`: the release archives (`build.sh`) and their packslip manifest.
- `config/`: files deployed under `~/.config` (shell, worktrunk, pi, …).
- `bercail/`: the Herdr layout and mods (`bercail/mods/*`).
- `skills/`: skills deployed to `~/.agents/skills`. `bstack/` is the bstack Pi setup.
- `tests/*.test.ts`: Vitest unit tests for the Pi extensions and the Worker (`vp test`).
  `tests/*_live.ts`: the real-Pi live proofs, run by their `live`-tagged bats test.
- `tests/*.bats`: one bats-core file per area, one `@test` per case, each in its own
  temp HOME with stand-ins (`hc`, `curl`, `pi`, …). `.agents/skills/verify-bercail/`
  drives the CLI end to end.
- `.agents/behaviors/`: Shep's behavior specs, for reviewing its traces; not
  loaded into its prompt.
- `benchmarks/replay/`: replays past bercail jobs against their landed tests, and has a lead work them under two arms of instructions (`agent.sh`; `docs/bstack.md#benchmarks-replaying-past-jobs`).
- `benchmarks/judge/`: has several models review the same past changes and counts the known defects each finds (`docs/bstack.md#benchmarks-which-model-reviews-best`). The cases stay in a private archive, never in Git.
- `docs/`: the reference (`docs/README.md` is the index). `site/` is the bercail.dev
  site and its Worker.

## Commands

```bash
bin/bercail <cmd>                         # this checkout's CLI; a bare `bercail` runs the installed copy
npm ci                                    # once: bats-core and vite-plus are pinned devDependencies
bash tests/run.sh tests/land.bats tests/land.test.ts   # one area, Bats and Vitest files alike
bash tests/run.sh --affected origin/master   # the desk's local selection (tests/plan.sh)
bash tests/trace.sh tests/x.bats          # after adding or moving a test, record its reads in tests/readers/x.bats.reads
bash tests/run.sh -f 'regex' tests/land.bats          # the tests whose names match
bash tests/run.sh --live                  # the real-Pi live proofs, tagged live
npm exec -- vp test -t 'regex'            # the TypeScript tests whose names match
bash tests/lint.sh                        # shellcheck -S warning and the printf | grep -q check on every shell file, vp check, src/'s stricter lint and Effect diagnostics, the mods' lint (CI runs this)
npm exec -- vp check --fix                # format, lint and type-check the TypeScript and JavaScript
herdr-app check bercail/mods/bercail-desk # each mod you touch
.agents/skills/verify-bercail/run.sh      # throwaway-HOME drive; evidence in .bercail/verify/
.agents/skills/verify-bercail/github.sh   # the full suite on GitHub, for your staged tree
```

At `/validate`, verify-bercail runs `--affected origin/master` for you. Never run
the full suite locally. When CI needs it, the desk runs the lightest affected
tests here, and uses the skill's `github.sh` for the staged tree. A pure
replay of a verified patch needs only affected tests. Land gates the exact commit.

A desk may see `waiting for a heavy-work slot`: the machine runs at most `[tests]
slots` heavy jobs at once. The test scripts, `vp test`, lint and statechart checks
queue by themselves; put `bin/bercail heavy --` before any other heavy command, a
mutation run or a build. `verify-bercail` releases its slot before the CLI drive.
Let it wait; another HOME or state dir to skip the line only brings back the load
that fails timing tests (`docs/development.md#heavy-work`).

There is no build step for the CLI. The site build needs `npm ci` first (see
`docs/development.md`).

## Conventions

- Match the code beside you: small bash functions with a one-line comment on why,
  `local` everything, `jq` for JSON, errors on stderr with a fix in the message.
- Secrets never go in argv or output. Pass them on stdin, in a 0600 file, or through
  a curl header file (`-H @file`). Tests grep argv logs and output for the secret.
- A code behavior change comes with a test in `tests/` that fails without it,
  written to `skills/unit-testing`. A prose-only change, prompts and skills
  included, needs none (`docs/development.md#tests`). Each file's `setup` calls
  `isolate`; put stand-ins in `$BATS_TEST_TMPDIR/bin`, never the real HOME,
  Herdr core, or network. No `@test` may lean on another's state.
- A harness or scratch proof that runs under `env -i` or a scratch HOME takes its
  tools from `tool_path DIR TOOL...` (`tests/tool_path.sh`), before HOME moves, and
  runs with `PATH=DIR`: real binaries, never a mise or vite-plus shim (they read
  your config past the scratch HOME), and, listed, a `mise` and `hc` that fail
  when called. Never link `$(command -v node)`.
- Docs speak plainly and match the code; update `docs/` and the help text in
  `lib/help.sh` together.
- A research job's lasting findings go into the doc that owns the topic, in a
  sentence or two; its open questions and follow-ups become proposed beads issues.
  There is no `docs/investigations` folder. Raw reports, logs and artifacts go to a
  private archive under `~/Work/worktree-archives/bercail/`, with a manifest, not Git.
- `.bercail/policy.toml` is this repo's git and release policy (`bin/bercail policy show`);
  Pi desks get it in their prompt and the guard enforces it once trusted. It is
  the one versioned file under `.bercail/`.
- master is unreleased trunk; a `v*` tag is the release. Only a tag deploys bercail.dev,
  and the curl install and its `bercail update` read the latest release's tag, never
  master (`docs/development.md#releasing`).
- Leave changes staged and uncommitted for review in tuicr. Use `gh` and `gh stack`
  for git hosting; never `gt`.

## Principles

bercail follows the [No AI Slop manifesto](https://www.slopmanifesto.com/):
slop is putting less effort into producing something than the reader must
spend understanding it. Each value, and what enforces it here:

- Outcomes over output: `diff_budget` and `review_budget` in the policy; /validate
  warns on an oversized change, and Shep warns before a desk when the review queue
  is full.
- Understanding over speed: every change ships a description (`skills/describe`),
  checked against the staged tree it describes.
- Our own thinking over a model's first draft: the issue is the spec, and review is
  by stakes. A change to a `high_stakes` path in `.bercail/policy.toml` waits for
  the person's LGTM before it lands.
- Better work over easier work: /validate runs `unslop` and asks the judge what
  could be removed, and a behavior change needs a test that fails without it.
- Improving the system over patching the output: a mistake seen twice gets a
  guardrail (a lint rule, a test, the guard, or a doctor check), not another fix
  by hand. Shep keeps the ledger (`bercail shep mistake`).

<!-- entire-agent:begin -->
Read .entire/agent-guide.md for this repository's workflow, source inspection, and verification guidance.
@.entire/agent-guide.md
<!-- entire-agent:end -->
