#!/usr/bin/env bash
# shellcheck shell=bash
# Only unknown verbs reach cmd_describe.

_desc_err() {
  printf 'bercail describe: %s\n' "$*" >&2
}

_desc_root() {
  git -C "${1:-.}" rev-parse --show-toplevel 2>/dev/null \
    || { _desc_err "${1:-.} is not a git checkout"; return 1; }
}

# Option errors take precedence over the checkout and the unknown verb.
cmd_describe() {
  local dir="." out=""
  shift
  while (($#)); do
    case "$1" in
      --json) ;;
      --reviewed-by)
        [[ -n "${2:-}" && "$2" != *$'\n'* ]] || usage "bercail describe: --reviewed-by takes the reviewer's name"
        shift ;;
      --checkpoints)
        [[ -n "${2:-}" ]] || usage "bercail describe: --checkpoints takes the base ref, as in --checkpoints origin/main"
        shift ;;
      --out)
        out="${2:-}"
        [[ -n "$out" ]] || usage "bercail describe: --out takes the file to write the text to"
        shift ;;
      -*) usage "bercail describe: unknown option: $1" ;;
      *) dir="$1" ;;
    esac
    shift
  done
  [[ -z "$out" ]] || usage "bercail describe: --out goes with title, body or commit"
  _desc_root "$dir" >/dev/null || return 1
  usage "bercail describe: usage: bercail describe template|stamp|check [--json] [dir] | title|body|commit [--reviewed-by NAME] [--checkpoints BASE] [--out FILE] [dir]"
}
