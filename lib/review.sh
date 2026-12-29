#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck source=lib/review-desk.sh
source "${BASH_SOURCE[0]%/*}/review-desk.sh"

# An update can replace the launcher or lib/ first. Both launchers call this
# function, so the pinned library always supplies its own compiled argv.
cmd_review_pr() {
  case "${1:-}" in
    dir | card | state) run_compiled review-pr "$@" ;;
    select | checkout | open | close) exec_compiled review-pr "$@" ;;
    *) _review_take_over "$@" ;;
  esac
}
