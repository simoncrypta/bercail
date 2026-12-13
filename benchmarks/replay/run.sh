#!/usr/bin/env bash
# shellcheck shell=bash
# Replays the pilot's historical jobs (run.ts) in one of the machine's test
# slots (lib/slots.sh), as tests/run.sh does: each trial installs and runs a
# test file.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# A GIT_DIR from the calling shell would point git at another repo.
unset "${!GIT_@}"
# shellcheck source=lib/slots.sh
source "$repo/lib/slots.sh"
if ! slot_held; then
  slot_run benchmarks/replay bash "$repo/benchmarks/replay/run.sh" "$@"
  exit
fi
exec node "$repo/benchmarks/replay/run.ts" "$@"
