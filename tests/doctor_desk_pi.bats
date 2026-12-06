#!/usr/bin/env bats
# The desk-pi Vitests use a stand-in shell. Here a real interactive Bash reads
# the private HOME's .bashrc; tests/doctor_stale.bats covers the installed CLI.

setup() {
  load test_helper
  isolate
  need jq setsid timeout
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/detect.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/desk.sh"
}

@test "a real interactive bash whose rc leaves only an old Pi on PATH: doctor names it and the line, with a quote in TMPDIR" {
  local out old="$HOME/.local/share/pi-node/bin" min
  mkdir -p "$old"
  # Pi 0.75 prints its version on stderr.
  printf '#!/bin/sh\n[ "$1" != --version ] || echo 0.75.5 >&2\n' >"$old/pi"
  chmod +x "$old/pi"
  # No bash on the shell's PATH: doctor asks with its own.
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'PATH="$HOME/.local/share/pi-node/bin"' >"$HOME/.bashrc"
  export TMPDIR="$BATS_TEST_TMPDIR/user's tmp"
  mkdir -p "$TMPDIR"
  min="$(dep_min pi)"
  out="$(SHELL="$(type -P bash)" doctor_desk_pi)"
  [[ "$out" == "  warning  bash's first pi $old/pi is Pi 0.75.5, older than the $min bercail needs; $old is on its PATH (see $HOME/.bashrc:1), and desks record that pi (put Pi $min or newer ahead of it)" ]] ||
    fail "output: $out"
}
