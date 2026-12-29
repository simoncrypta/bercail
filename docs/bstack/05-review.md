# Review it

bstack proves a change by running it. `/validate` runs tests and the repo's
verify skill, writes the change's description, and has the judge check both.

## `/validate`

```text
/validate
```

The finish line for any build playbook:

1. Re-read the job and check each part is done.
2. Run the tests that cover the diff, without repeating the verify skill's tests.
3. Follow the repo's `.agents/skills/verify-<repo>` skill, when it has one.
4. Run `/unslop` on the diff.
5. Stage everything. Desks stage for your review; you or Shep commit it the way
   the repo's [git policy](../config.md#git-policy-per-repo) says, so it does
   not commit even when the policy would let it.
6. Finish checks that need the staged tree. Write the change's description
   with the `describe` skill and check it (see below).
7. In an interactive desk, the lead starts a fresh [judge](02-the-bstack-agent.md#the-roles)
   in its own space for each revision. Does the diff do what the issue asks (or,
   with no issue, what the description says it is for), is every claim in the
   description backed by the diff or the recorded checks, and what in the diff
   could be removed? The last is a finding to weigh, not a failure, unless it
   is work nobody asked for. The judge also holds the diff to the `bstack`
   skill's design review list.
8. Report what changed, the lines added and removed, each check with its exit
   code and evidence path, the judge's answer, the description, and what is
   left.

If the desk has no eligible judge, review stays blocked. Shep reports the gap
once and asks the same desk to resume only after verifying the judge and the
live owner. There is no separate review desk or decision per retry. A judge's
verdict never replaces your LGTM.

`/validate` never commits to or publishes the work branch or opens a PR.
For bercail itself, desks run [affected tests locally](../development.md#ci).
When authorized, they push and delete a temporary verify ref for a full run
and record the GitHub URL. A headless run also records the checks
in the result file's `verification` array ([handoff](../handoff.md)).

### The change description

Every change ships with a description: the PR body, or the commit message in a
repo that commits straight to main. The reader understands the intent, why, how
(with the options not taken), how it was validated, and what is risky or left,
whether you review it first, nobody does, or someone else does. The standard is
the `describe` skill's `standard.md`, the one source for `/validate`, the judge,
and [review-pr](../review.md#someone-elses-pr-bercail-review-pr).

`/validate` writes two files in the worktree's `.bercail/`, which git ignores:

- `validate.json`: the checks it ran, each with its command, exit code and
  evidence, for the staged tree. Evidence that starts with a path names the
  file holding the check's output. A check meant to fail (a red-first run, or
  a failure the base has too) carries `"expect": "fail"`; `check` warns on
  every other nonzero exit.
- `description.md`: a `title:` line in its frontmatter, then the body. It
  follows the repo's PR template (`.github/`, the root, then `docs/`, or the
  policy's `pr_template`).

`bercail describe stamp` records the staged tree it describes; `bercail describe
check` fails on a stale description, a missing or empty template section, an
empty label line such as `Loom:`, a leftover template comment, a title over 72
characters or in quotes (the commit subject would keep them), a beads id (they
mean nothing outside your machine), no checks for that tree, or an evidence
file that does not exist. When you or
Shep commit or open the PR, `bercail describe commit`, `body` and `title` print
the text as written and refuse a stale one.
`body` and `commit` end with a provenance line: `Written with bercail (Pi,
claude-opus-5-5); reviewed by Simon`, or `not yet reviewed` without
`--reviewed-by`. It names each model that answered the desk's lead, stand-ins
included, from the lead's own `bercail.worked` label on its terminal. That label
covers the desk's whole life, not one change, and a builder's model is left out.
Without the label, the line names the model the desk started on. The policy's
`provenance` key picks `line`, `trailer` (`Assisted-by:` and `Reviewed-by:`),
or `none`.

The check warns when the base moved: when origin's default branch, as last
fetched, or the local one has commits that neither HEAD nor a merge under way
(`MERGE_HEAD`) is on. Bring the branch onto it
(rebase, restack a stack, or merge it into a pushed PR branch) and rerun
/validate, since doing that at merge would make the description stale. The
check never fetches. Where the policy says `integrate = "direct"`, `bercail land`
refuses such a change before it commits; a PR branch keeps the warning.

The check also weighs the change for you. It warns when the change is over the
policy's `diff_budget` (400 lines by default, lockfiles and generated files
left out), so the desk splits it or says why it is one. It marks the change
high-stakes when a changed path matches the policy's `high_stakes`.

A staged patch is measured from HEAD. Once you commit it, `check` and
`stamp` keep its base, even if you amend a stack layer on the same parent.
During a merge of the fetched trunk they measure from the trunk side, so
its own edits don't count. Edits on local main ahead of origin still count.

If you first stamp after committing, they use the merge base with
`origin/<trunk>` as last fetched. Without that ref they warn and count
only staged changes. A direct merge of either the local or fetched trunk
after a stamp replaces the saved base. They still compare with the fetched
trunk when available, otherwise with the local one. If Git can't read the
base or find a single merge base, they stop.

Merging a stack parent that synced with trunk doesn't replace the saved
base. If that merge changes the stamped tree and the layer base is unclear,
stage just the layer on its parent and rerun `/validate`.

With `review = "by-stakes"` (the default) a high-stakes change waits for your LGTM, and in
a repo that commits straight to main `bercail describe commit` refuses it
without `--reviewed-by`. See [review by stakes and size](../config.md#review-by-stakes-and-size).

Each change lands as one commit whose message is the description. On Graphite
a fix after review amends the PR's commit (`gt m -a`); on GitHub and Origin it
is a new commit, and you squash-merge with the description as the message.
bercail never force-pushes and never merges. See [commands](../cli.md).

## tuicr: your review

When the desk goes `done`, tuicr opens on the uncommitted change (how and when:
[review](../review.md)). Leave comments on lines, export them (tuicr copies them to
the clipboard) and paste them to the agent; it fixes them and stages again.

You commit and open the PR. That is the line bstack does not cross without
being asked. After it, autopilot takes over.

**Pitfall:** accepting every finding. Reviewers, human or model, mix real
catches with noise. Ask for the run that shows a finding before you act on it.

Next: [Ship with autopilot](./06-autopilot.md).
