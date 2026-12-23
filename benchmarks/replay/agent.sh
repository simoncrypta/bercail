#!/usr/bin/env bash
# shellcheck shell=bash
# Has a bercail lead work the replay's tasks, once per arm of instructions
# (agent.ts). It holds no slot of the queue for heavy work while the agents
# work, since their own suites take one; each check of a tree takes one.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# A GIT_DIR from the calling shell would point git at another repo.
unset "${!GIT_@}"
exec node "$repo/benchmarks/replay/agent.ts" "$@"
