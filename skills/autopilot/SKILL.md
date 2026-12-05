---
name: autopilot
description: >-
  Drives an open PR to green: watches CI and review comments, fixes what is real,
  answers what is not, merges the base on conflicts, and pushes each fix. Stops
  when checks pass and no thread waits on you, or when it needs a person. Use
  when asked to babysit, watch, or land a PR, fix CI, or answer review comments.
---

# autopilot

`scripts/pr-state.sh` and the handoff skill's `scripts/handoff-spawn` are bash
scripts. A desk with no bash (native Windows) cannot run them yet: say so in your
report and stop.

Asking for autopilot is the ask to commit and push to the PR's branch. That is
the exception to "stage, do not commit". It never force-pushes, never merges
the PR, never pushes to the base branch, and never passes `--no-verify`.

A headless autopilot run, or the `bstack-autopilot` sibling, may commit and
push; the guard blocks a push to main or master, a force-push, and a merge.

## 0. The backend and PR

Read `git` (`gh` | `gt` | `origin`) from the handoff skill's
`scripts/handoff-spawn --info` in this checkout. Never run `gt` to detect it.
Use the same backend for checkout, stack updates, and publication:

| Backend | Checkout and stack updates |
|---------|----------------------------|
| `gh` | For a stack, `gh stack checkout`, `gh stack sync`, and `gh stack submit`. Independent branches use `gh pr checkout` and `git push`. |
| `gt` | `gt get` to fetch the stack, then `gt submit` to publish fixes. Use `gt create` or `gt track` only when adding a branch. |
| `origin` | `origin stack get`, `origin stack restack`, and `origin stack push --all`. Local parents use `origin stack track --onto`; child PRs use `origin pr create --stack-on`, not just `--base`. |

Never hand-make a PR merely based on another PR's branch, and never run `gt`
in a `gh` or `origin` repo. Do not rewrite someone else's stack members. If
native sync/restack needs a force-push or an unauthorized branch update, stop
and report it (section 4 for a restack); autopilot's no-force-push and no-merge
rules still apply.

Before edits, prove that the native backend can honor the exact local and remote
effects. Graphite submit's implicit lease-force default is not fast-forward-only;
modify may restack children. If exact scope cannot be enforced, stop or obtain an
explicit stage-only fallback. A restack of the PR's own branch is the exception:
prove only that the local preparation touches nothing but that branch, then
follow section 4, which leaves publishing to the person. Never silently replace
the native workflow with raw git. A required high-stakes LGTM is the person's, separate from the role's
commit/push allowance, and replies/body edits need their existing authority.

The snapshot helper and GitHub commands below apply to `gh` and `gt` only.
For `origin`, use `origin pr view`, `origin pr checks`, `origin pr requirements`,
`origin pr thread`, and `origin pr watch` instead. Read `origin agent prompt ci`
and `origin agent prompt review` for this installed CLI's flags and JSON fields.
Apply the same fix/check/reply loop and stopping rules; do not call GitHub
GraphQL, `gh run`, or the GitHub snapshot helper for an Origin PR.

- `scripts/pr-state.sh [--pr N]` prints one JSON snapshot: `checks`, `failing`
  (with run ids), `pending`, `threads` (unresolved, last word not yours),
  `mergeable`, and `next`.
- No PR for this branch: stop and say so. Open one only when asked.
- Check out the PR's branch in this worktree through the backend above.
  Uncommitted work that is not yours: stop, do not stash it.

## 1. Loop on `next`

Run `pr-state.sh`, do what `next` says, push, then run it again.

| `next` | Do |
|--------|----|
| `conflicts` | For an independent `gh` branch, `git fetch origin <base> && git merge origin/<base>`; resolve from both sides' intent, test, commit, push. For a stack, use the backend's stack update commands above, not a plain merge into one layer. When publishing needs a force-push, section 4. |
| `fix-ci` | Take one failing check. `gh run view <run> --log-failed`. Reproduce locally with the same command. Fix the cause, run it again, commit, push. |
| `answer-threads` | Section 2. |
| `wait-ci` | `pr-state.sh --wait 900`. It returns when a check finishes, a thread arrives, or the head moves (exit 124 on timeout: run it again). |
| `green` | Stop. Section 3. |
| `merged`, `closed` | Stop and say so. |
| Exit 3 (no snapshot) | GitHub could not be read; run it again. Stop and report the error after three consecutive exit-3 runs. |

One failure per commit. Re-run `pr-state.sh` after every push: a new head
starts new checks, and a fix can fail a different job.

The PR's description lands as one commit (the `describe` skill). Graphite's
amend/restack/submit workflow remains blocked when its effects conflict with the
job's no-rewrite or exact-ref limits. Omitting a force flag does not settle that.
On independently authorized `gh` and `origin` paths, push each fix as a new
commit; the person squash-merges with the description as the message.

After each fix, keep the description true. Rerun the checks the fix touched
into `.bercail/validate.json` for the new tree, update the parts of
`.bercail/description.md` the fix changed, run `bercail describe stamp` and
`bercail describe check`, then update the PR body:
`bercail describe title --out .bercail/title.txt && bercail describe body --out .bercail/body.md && gh pr edit <n> --title "$(cat .bercail/title.txt)" --body-file .bercail/body.md`
(`origin pr edit` on `origin`). With no description in the worktree, leave
the body alone and say so in the report.

A failure is a flake only when the log shows it (a timeout, a network error, a
runner that died) and the same check passed on a recent run of this code. Rerun
it once with `gh run rerun <run> --failed`. A second failure is real.

## 2. Review threads

Each thread is a claim. Check it like a judge's finding: read the code at its
`path:line`, run it when it is about behavior.

- **Right and clear:** fix it, push, then reply in the thread with what changed
  and the commit (`addPullRequestReviewThreadReply`). Resolve it
  (`resolveReviewThread`) only when a bot opened it; a person resolves their own.
- **Wrong or already handled:** reply with the evidence (`file:line`, the run,
  the test). Do not change code to quiet it.
- **Needs a person** (product calls, scope, taste, a question to the author):
  do not guess. Leave it, list it in the report.

Replies go through `gh api graphql`, the reply's text written to a file in your
`TMPDIR` folder first, so no shell reads it:

```bash
gh api graphql -f query='mutation($t: ID!, $b: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $t, body: $b}) { comment { url } }
}' -F t=<thread id> -F 'b=@<reply file>'
gh api graphql -f query='mutation($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { id } } }' -F t=<thread id>
```

Group the fixes from one review into one commit when they touch the same code.
Write replies and commit messages with the `unslop` skill: short, plain, no
thanks-for-the-catch.

## 3. Stop

Stop and report when `next` is `green`, `merged`, or `closed`, or:

- the same check fails after two real fix attempts,
- a fix needs a change the PR is not about (say what, do not do it),
- every open thread needs a person,
- 10 pushes in one run.

Report in five lines or fewer: the PR, the state (`green` or what blocks it),
what you pushed (commit subjects), the threads you answered, whether the PR
body is current, and what waits on a person. Do not merge. Say "ready to merge" when it is.

## 4. A restack the person publishes

Autopilot never publishes a rewritten branch: the person does, from their own
terminal or on Shep's guard card. When the PR's own head branch must be
restacked or rebased onto its base, prepare it and stop:

1. Before you restack, fetch and pin the PR head the restack starts from, in
   full (`git rev-parse <remote>/<branch>`).
2. Restack, resolve, and run the checks on the result, as for `conflicts`.
3. Read where a push goes: `git remote get-url --push --all <remote>`. More
   than one URL, or one that is not the PR's repository: stop and report that,
   with no push command. Read the branch's head there again
   (`git ls-remote <push url> refs/heads/<branch>`). When it is not the pinned
   head, someone pushed meanwhile: stop and report that, not the restack.
4. Stop and report the branch, the push URL, the pinned head, the new head
   (`git rev-parse HEAD`), the checks you ran, and the command for the person:

```bash
git push --no-follow-tags <push url> --force-with-lease=refs/heads/<branch>:<pinned head> <new head>:refs/heads/<branch>
```

Do not try `gt submit`, `gh stack submit`, a force flag, or a `+` refspec in
its place: the guard blocks a force-push for autopilot. The lease makes the
push fail if the branch there no longer equals the pinned head when it runs.

## Inside bercail

- Watch from a desk, or hand it off as its own job (a beads issue that names
  the PR, then `handoff-spawn --stage autopilot --issue <id> --worktree <the
  PR's checkout>`). That headless stage runs Pi. The `bstack` stage cannot
  push; `autopilot` can, and the guard still blocks a push to main or master.
- The person's tuicr review comes before the PR, not after: autopilot answers
  GitHub, not tuicr.
