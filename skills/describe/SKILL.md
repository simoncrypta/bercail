---
name: describe
description: >-
  Writes, checks and ships a change's description: the PR body, or the commit
  message where the repo commits straight to main. Follows standard.md and the
  repo's PR template, records what it describes so a stale one cannot ship, and
  gives each forge the text as written. Use at /validate, when autopilot changes
  a PR, when Shep commits or opens a PR, and to grade someone else's PR body.
---

# describe

Read [standard.md](standard.md) first: what a description answers, its shape,
the template rules, and what it never contains. This file is how to write one
and ship it.

## Files

Both live in the worktree's `.bercail/`, which git ignores (`bercail describe
stamp` adds it to `info/exclude` when the repo does not). They are never
committed.

- `.bercail/validate.json`: the checks /validate ran for the staged tree.

  ```json
  {"tree": "<git write-tree>", "checks": [{"kind": "test", "command": "bash tests/run.sh", "exit_code": 0, "evidence": "all passed"}]}
  ```

- `.bercail/description.md`: frontmatter, then the body that ships.

  ```markdown
  ---
  title: <the intent, 72 characters or fewer>
  ---
  <the body>
  ```

  Write the title unquoted, colon and all: `check` reads a quoted one as YAML
  and fails a subject that still starts and ends with a quote.

  `stamp` adds `tree` (the staged tree it describes), `base` (the commit it
  sits on, so the change keeps its size and stakes once committed),
  `template`, `agent` (the harness and model from this desk's record),
  `stakes` (`high` when a staged path matches the policy's `high_stakes`, else
  `low`) and `review` (`required` when the person reviews it before it lands).
  The style is `commit` when the policy integrates straight to main, else `pr`. When the repo has several
  templates, name yours with `template: <path>`.

## Write it

1. Stage the whole change first. The description describes the staged tree.
2. `bercail describe template`: the template to follow, `none`, or the
   choices. On a `commit` style repo there is no template: a subject in the
   repo's style (`git log --format=%s -20`), a blank line, then the body.
3. Write `validate.json` from the commands you ran on this tree, with
   `"tree": "$(git write-tree)"`. Only commands that ran: a check you skipped
   is not evidence. When a check's output is in a file, start its `evidence`
   with the path (absolute, or `.bercail/...` from the worktree), then `: ` and
   the result. `check` fails when that file does not exist. A check that exits
   nonzero warns, unless it is meant to: a red-first run of the new test, or a
   failure the base has too. Give that one `"expect": "fail"` and say why in
   its `evidence`.
4. Write `description.md` to the standard. Its validation names the commands in
   `validate.json` and their results.
5. `bercail describe stamp`, then `bercail describe check`. Fix every `fail:`.
   Read every `warn:` and fix the ones that are real. A change over the
   policy's `diff_budget` (lines added and removed, without lockfiles,
   generated and binary files) warns: split it, or say in the body why it is
   one change.

Any change to the staged tree after that makes the description stale: a tuicr
fix, a review fix, a rebase. Rerun the checks it touches, update
`validate.json` and the parts of the text it changed, then stamp and check
again.

## Ship it

Only when the person or the job asks, and the way the repo's git policy says.
Use the text as written: never write a body or a commit message from scratch,
and never patch the forge's copy by hand. `bercail describe title|body|commit`
prints it and refuses a stale or failing description. When it refuses, the
desk reruns /validate. A refusal prints nothing, and a shell drops its exit
status inside `--title "$(bercail describe title)"` or a pipe, so the forge
would get an empty title or body. So the commands below first write each text
to a file with `--out <file>`, which a refusal removes, and chain with `&&`:
a refusal stops them before the forge. The forge then reads only those files,
the title through `"$(cat <file>)"`. The `git`, `gh` and `origin` commands run
as written in bash and in PowerShell 7.3 or later, whose argument passing to
native programs keeps quotes (not `Legacy`, and not through a `.cmd` shim).
`body` and `commit` end with the provenance line (see
the standard). Pass `--reviewed-by "<name>"` only when that person reviewed
this exact change, for example in tuicr; otherwise it says not yet reviewed.
Where the repo commits straight to main, `commit` refuses a change whose
`review` is `required` until it gets `--reviewed-by`: the person gives their
LGTM first.

Each change lands on the trunk as one commit whose message is the
description. A direct-commit repo gets one commit per finished job. Graphite
amend/submit can rewrite or restack branches: check native feasibility before
edits, and stop when it cannot honor the job's scope, rather than switch silently
to plain git. On `gh` and
`origin`, a fix is a new commit on the PR branch. The PR lands by squash-merge
with the description as the squash commit's message. bercail never force-pushes there. On `entire`
(a repo hosted on Entire), the trail is the PR, and Entire writes the merge.
The person merges, or Shep when they ask and the guard's prompt gets their yes.
The guard stops every other agent at a merge, and everyone at a trail approval
or at switching auto-merge on. Where a repository switches auto-merge on by
default, `entire trail create` and `link` say so: unless the person asked for
it, run the switch-off command it prints at once, check in `entire trail show
<trail> --json` that the new change's `autoMerge.enabled` is false, and tell
them, saying so if a merge was already under way.

A squash or a reworded amend drops each commit's `Entire-Checkpoint` trailer,
the link to the agent sessions that wrote it. `--checkpoints <base>` carries
the trailers of `<base>..HEAD` into the text. It changes nothing where there
are none, so the commands below always pass it.

| Repo | Open the PR | After a review fix | Land it |
|------|-------------|--------------------|---------|
| direct | `bercail describe commit --out .bercail/commit.md && git commit -F .bercail/commit.md` | the next job is a new commit | the commit is on the trunk |
| `gh` | `bercail describe commit --out .bercail/commit.md && git commit -F .bercail/commit.md`, push, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && gh pr create --title "$(cat .bercail/title.txt)" --body-file .bercail/body.md` | commit the fix, push, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && gh pr edit <n> --title "$(cat .bercail/title.txt)" --body-file .bercail/body.md` | `bercail describe title --out .bercail/title.txt && bercail describe body --checkpoints origin/<base> --out .bercail/body.md && gh pr merge <n> --squash --subject "$(cat .bercail/title.txt)" --body-file .bercail/body.md` |
| `gh` stack | `gh stack submit --auto`, then the `gh pr edit` above in each layer's worktree | the same, in the layer's worktree | each PR squash-merged as above |
| `gt` | Stop unless the native path proves the exact authorized effects. Implicit lease-force submit is not fast-forward-only | Same preflight. Amend, restack and rewrite are not plain commits | The description must match the reviewed change |
| `origin` | as `gh`, with `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && origin pr create --title "$(cat .bercail/title.txt)" --body-file .bercail/body.md --status open` (`--stack-on <parent>` for a stack) | commit the fix, push, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && origin pr edit <n> --title "$(cat .bercail/title.txt)" --body-file .bercail/body.md` | `bercail describe title --out .bercail/title.txt && bercail describe body --checkpoints origin/<base> --out .bercail/body.md && origin pr merge <n> --squash --subject "$(cat .bercail/title.txt)" --body-file .bercail/body.md` (one PR at a time: a stack merge takes no message) |
| `entire` | `bercail describe commit --out .bercail/commit.md && git commit -F .bercail/commit.md`, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && entire trail create --title "$(cat .bercail/title.txt)" --body "$(cat .bercail/body.md)"`: it publishes the branch (`--base <parent>` for a stack). A trail job already has its trail: push, then `entire trail link <n> --branch <branch>`, and leave its title and body, which hold the ask and any `Blocked by:` line | commit the fix, push, then `bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && entire trail update --title "$(cat .bercail/title.txt)" --body "$(cat .bercail/body.md)"`, except on a trail job, whose body stays | the person, or Shep when they ask, merges once the trail's gates pass (Shep: `bercail job merge trail:<n>`, which closes a trail job once no change is open); it takes no message, so the trail carries the description |

- `entire` takes the body only as an argument, and PowerShell joins the lines
  of a `$(...)` with spaces. In PowerShell, pass `--body (Get-Content -Raw
  .bercail/body.md)` to `entire trail` in place of `--body "$(cat
  .bercail/body.md)"`.
- A stack layer describes its own diff against its parent. Each layer's
  worktree has its own description.
- Read the backend from the handoff skill's `handoff-spawn --info`, a bash
  script: a desk with no bash says so in its report and stops. Never run `gt`
  in a `gh`, `origin` or `entire` repo.

## Grade someone else's

bercail review-pr grades a PR's description against standard.md: missing parts
apart from claims that contradict the diff, with questions for the author. It
never blocks on style.
