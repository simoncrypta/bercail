---
description: Prove the current work with tests and the repo's verify skill, write its description, stage it, and report without publishing the work branch
---
Validate the current work for my review in tuicr. $ARGUMENTS

Start by running `git status --short`, then look for this repo's verify skill: a `SKILL.md` directly inside a `verify-*` folder of `.agents/skills/` at the top of the checkout (`git rev-parse --show-toplevel`), a linked folder included.

Fix failures and rerun the step. Log each command, exit code and evidence path in `$TMPDIR/validate-notes.md` as you go in case of compaction.

Check claims in the description and report against the source and run output. Trace each regression claim to the launch path taken and the assertion reached in that run. If the run stopped short, say where instead.

1. Re-read the job (the beads issue when there is one) and check each part of it is done.
2. If `bercail catch-up` reports `added and removed lines: unchanged` for an already verified patch, skip local retests. Carry the results into step 6. Otherwise test each revision without duplicating the verify skill's tests. In bercail, never run the full suite locally. Check new and changed tests against `unit-testing`: each fails without the change and touches no real state. Prose needs no new test. Never pin its wording.
   In bercail, put executable fakes in `$box/bin` under `TMPDIR`. Run one-off probes and harnesses with `env -u BASH_ENV tests/proof.sh "$box" gh bd -- CMD`, naming each fake.
3. Follow the verify skill's schedule. Leave staged-tree checks until after step 5.
4. Run the `unslop` skill on the diff: debug output, dead code, narrating comments, unrelated edits.
5. Stage everything with `git add`. Desks stage their work for the person's review; Shep or the person commits and integrates it the way the repo's git policy says. So stage, and do not commit, even when the policy lets agents commit.
6. Finish staged-tree checks. For catch-up, reuse a pass only if `bercail catch-up` succeeded on the tree that passed, nothing else was edited since and the final verdict was exactly `added and removed lines: unchanged` or, in bercail, `added and removed lines: rebuilt reader rows only`. For rebuilt rows, run local checks as usual but keep the original green GitHub run URL, exit code and tree ID. If unsure, treat it as `changed`: fresh review and, in bercail, a full GitHub run.
   Follow `describe`: update `.bercail/validate.json` for the staged tree (include any GitHub run URL and exit code) and `.bercail/description.md`, then run `bercail describe stamp` and `bercail describe check`. Fix failures. Read size and stakes on `the change:`. Over budget is a warning: split unrelated changes or explain why they belong together.
7. In a desk, if the independent review passed and the catch-up meets step 6's conditions, keep the review. Go straight to step 8 and report the reviewed and caught-up tree IDs. This never carries a person's LGTM. In bercail, GitHub's landing checks must still pass on the exact commit.
   Otherwise, start the independent judge your instructions name with `bercail sibling` in your own `hc` space. Use a fresh sibling for each revision. Before each round, check that the installed role is guarded, read-only and meets the job's model, login and fallback restrictions. If no eligible judge can run, report what's missing once and leave review blocked. Never install the change to enable its own review.
   Pass `--candidate TREE` with the staged tree ID from `validate.json`. If OpenAI blocks that judge, bercail starts the one GLM review itself and the stop notice names it: wait for its report. Before counting its verdict, check that the model did none of the work and `bercail describe check` still passes for the original tree. If GLM reviewed it, name the exact blocked OpenAI model and GLM model in the description and report, then stamp and check the description again. This is not a human `--reviewed-by`.
   Tell the judge the round number and ask it to read `code-review`, `design-principles` and `project-goals`.
   Give the judge the staged diff (`git diff --cached`), `.bercail/description.md`, `.bercail/validate.json`, and the beads issue when there is one. Does the diff do what the issue asks, or, without an issue, what the description's intent says? Is every claim in the description backed by the diff or by `validate.json`? What in the diff could be removed or is not needed: a new abstraction, option, wrapper or file nothing requires? It changes nothing. Fix what is missing, never asked for, or not backed, then redo the steps it touches. What could be removed is a finding to weigh, not a failure, unless it is work the job never asked for. The judge reviews; you decide what to fix, and say why when you do not follow it.
   Never ask Shep to launch a reviewer or count a verdict as the person's LGTM.
8. Finish any post-judge verification before reporting. Report what changed, size and stakes (`the change:`), whether a person must review it before it lands, each check's exit code and evidence path, the judge's answer, the output of `bercail describe title` and `bercail describe body`, and what's left. Name each affected test file skipped locally that covers a command you changed. In a headless handoff, also put the checks in the result file's `verification` array.

/validate never commits to a branch, publishes the work branch or opens a PR. Only when the job authorizes verification on a temporary CI ref, follow the repo's policy and guard for both push and cleanup.
