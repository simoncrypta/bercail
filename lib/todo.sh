#!/usr/bin/env bash
# shellcheck shell=bash
# Writers replace the shell so a signal to the public PID reaches the command.
TODO_USAGE='usage: bercail todo add "TITLE" [--notes TEXT] [--from-doc FILE#STEP] [--due YYYY-MM-DD] [--issue ID] [--repo DIR] [--target NAME] | step FILE#STEP [--repo DIR] | list [--target NAME] [--json] | show ID [--target NAME] | done ID [--target NAME] | supersede ID (--by ID | --reason TEXT | both) [--target NAME] | target add|list|show|rm | route REPO TARGET'
# Seconds a backend call may take.
TODO_TIMEOUT=30

cmd_todo() {
  local op="${1:-}"
  shift || true
  case "$op" in
    add) exec_compiled todo add -- "$TODO_TIMEOUT" "$TODO_USAGE" "$@" ;;
    step) run_compiled todo step -- "$@" ;;
    list | show) run_compiled todo "$op" -- "$TODO_TIMEOUT" "$@" ;;
    done | supersede | target | route) exec_compiled todo "$op" -- "$TODO_TIMEOUT" "$@" ;;
    *) usage "bercail todo: $TODO_USAGE" ;;
  esac
}
