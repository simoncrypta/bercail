#!/usr/bin/env bash
# shellcheck shell=bash
# bercail review-pr: review someone else's PR stack by intent and decisions.
#
# One stack is one run dir, one detached sibling worktree of the source
# checkout, and one Herdr space named by the root (bottom) PR. The run dir is
#   ${XDG_STATE_HOME:-~/.local/state}/bercail/reviews/<host>/<owner>/<repo>/stack-<root>/
# with stack.json, stack.md, and per PR and head sha
#   pr-<n>/<sha>/ pr.json intent.md diff.patch ci.json source/ template.md review.json run.json
# The worktree is <main>.review-<root> (for example ~/Work/leftlane_app.review-123),
# registered to the source git dir. It is not under the state dir.
#
# No local checkout: a normal clone goes to $HOME/Work/<repo>, or
# $HOME/Work/<owner>-<repo> when that first path exists and is a different
# repo. Never overwrite. The review worktree is the sibling of that clone.
# A clone made here is not Graphite-initialized.
#
# Gather is plain gh and git. Diffs are git diff <parent>...<head>, not trunk.
# The decisions pass is one Pi reviewer turn per non-thin PR (bstack's
# review.json: the lead's model, read-only tools), serially in the visible desk
# (parallel and headless without Herdr).
# Each pass reads pr-<n>/<sha>/source/,
# a snapshot of the changed text files at that sha, and cannot see the worktree.
# Agents never post to GitHub.

# shellcheck source=lib/review-desk.sh
source "$(dirname "${BASH_SOURCE[0]}")/review-desk.sh"

review_usage() {
  cat <<'EOF'
Usage: bercail review-pr <command>

  <PR url or branch> [--no-run]
                        gather the whole stack into the root PR's run dir (named
                        on stderr first), one detached sibling worktree, and a
                        Herdr space. Thin PRs wait; the rest start. One line
                        of JSON lists thin flags and pass per PR. A single
                        thin PR still waits for: review-pr run. While the
                        stack gathers or a pass runs, it fails, naming the
                        stack dir, and prints the JSON of its last gather
  run [N]               N reviews that PR, even if thin. No N starts every
                        non-thin waiting pass in parallel (a stack of one runs
                        even if thin).
  card [N]              print the PR's card
  ui                    show the Stack tab (the bercail-review mod) in the
                        review space; needs the Herdr app
  state                 the stack, cards, and pass status as JSON (the mod's input)
  summarize             retry the desk's summary of an entirely ready stack
  select [N]            git switch --detach to that PR in the review worktree
  checkout [N]          the review worktree on that PR's branch (made at the head
                        if missing; never moves a branch of yours)
  rereview [N]          gather the stack again, then run that PR's pass again
  open [N]              a Review #N tab with tuicr pr N, seeded with the questions
  dir [N]               print the PR's run dir
  close [<PR url> | N] [--force]
                        remove the stack's worktree, run dir, and Herdr space
                        (desk and Stack tab). Refuses a worktree with local
                        changes unless --force. Nothing left to remove is fine.

run, card, ui, state, summarize, select, checkout, rereview, open, dir, and close take --stack DIR, or find the stack
from the review worktree they run in. N defaults to the stack's current PR;
close N finds the stack holding PR N for the checkout it runs in.
EOF
}

cmd_review_pr() {
  local sub="${1:-}"
  case "$sub" in
    ""|help|-h|--help) review_usage ;;
    select | checkout | open) exec_compiled review-pr "$@" ;;
    close) shift; exec_compiled review-pr close -- "$@" ;;
    ui | summarize | rereview) _review_take_over "$@" ;;
    # Theirs is not the parser's word for a wrong argument.
    run) shift; _review_take_over run -- "$@" ;;
    *) _review_take_over gather -- "$@" ;;
  esac
}
