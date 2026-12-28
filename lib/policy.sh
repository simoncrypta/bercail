#!/usr/bin/env bash
# shellcheck shell=bash
# A repo's git and release policy: .bercail/policy.toml in the repo, with a local
# override per main checkout under [policy."<path>"] in config.toml. A value
# that lets agents do more than the default counts only once the person trusts
# that exact file (bercail policy trust), so a cloned or edited policy cannot
# loosen bercail's guard on its own. src/policy.ts reads it and holds the defaults.
#
#   bercail policy show [--json] [repo]
#   bercail policy preview [repo]
#   bercail policy trust [repo]
#   bercail policy trust-pinned SHA256 MAIN REPO
#   bercail policy untrust [repo]
#   bercail policy init --repo DIR --profile PROFILE --backend BACKEND [--verify NAME] [--write]

cmd_policy() {
  local sub="${1:-show}"
  shift || true
  case "$sub" in
    # Keep dispatch with the libs: an update can replace them before the launcher.
    show | preview | untrust | trust | trust-pinned) run_compiled policy "$sub" "$@" ;;
    init)
      # Exporting SHELLOPTS would turn on nounset and errexit in Git wrappers.
      local mode=logical ctype=UTF-8
      # An unavailable locale can leave Bash quoting bytes as in C despite LC_ALL.
      [[ é == [[:print:]] ]] || ctype=C
      if shopt -q nocasematch; then mode=nocasematch
      elif [[ -o physical ]]; then mode=physical
      fi
      BERCAIL_INIT_SELECTORS="${GIT_DIR+x}${GIT_WORK_TREE+x}${GIT_COMMON_DIR+x}${GIT_INDEX_FILE+x}" \
        BERCAIL_INIT_MODE="$mode" BERCAIL_INIT_PWD="${PWD-}" BERCAIL_INIT_CTYPE="$ctype" \
        run_compiled policy init "$@" ;;
    *) usage "bercail policy: usage: bercail policy show [--json] [repo] | preview [repo] | trust [repo] | untrust [repo] | init --repo DIR --profile guarded|branch-pr|branch-trail --backend gh|entire [--verify NAME] [--write]" ;;
  esac
}
