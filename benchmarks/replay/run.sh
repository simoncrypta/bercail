#!/usr/bin/env bash
# shellcheck shell=bash
# Replays the pilot's historical jobs (run.ts) as one job in the machine's queue
# for heavy work (bercail heavy), as tests/run.sh does: each trial installs and
# runs a test file.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# A GIT_DIR from the calling shell would point git at another repo.
unset "${!GIT_@}"
# shellcheck source=lib/slots.sh
source "$repo/lib/slots.sh"
slot_enter benchmarks/replay/run.sh "$@"
exec node "$repo/benchmarks/replay/run.ts" "$@"
