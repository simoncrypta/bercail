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

# shellcheck source=lib/git-backend.sh
source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh"
# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

POLICY_FILE=".bercail/policy.toml"

_policy_err() {
  printf 'bercail policy: %s\n' "$*" >&2
}

# sha256 of a file, or of stdin with no file, hex. macOS has shasum, not sha256sum.
# Read from stdin either way: given a name with a backslash or a line break,
# sha256sum writes a \ before the hash.
_policy_hash() {
  if (($#)); then
    _policy_hash <"$1"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  else
    shasum -a 256 | cut -d' ' -f1
  fi
}

cmd_policy() {
  local sub="${1:-show}"
  shift || true
  case "$sub" in
    # Keep dispatch with the libs: an update can replace them before the launcher.
    show | preview | untrust | trust | trust-pinned) run_compiled policy "$sub" "$@" ;;
    init)
      # shellcheck source=lib/policy-init.sh
      source "$(dirname "${BASH_SOURCE[0]}")/policy-init.sh"
      _policy_init "$@" ;;
    *) usage "bercail policy: usage: bercail policy show [--json] [repo] | preview [repo] | trust [repo] | untrust [repo] | init --repo DIR --profile guarded|branch-pr|branch-trail --backend gh|entire [--verify NAME] [--write]" ;;
  esac
}
