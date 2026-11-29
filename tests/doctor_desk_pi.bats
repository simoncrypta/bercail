#!/usr/bin/env bats
# bercail doctor's check of the pi an interactive shell finds first: the one a
# new desk records. The shell is a real bash reading the test HOME's .bashrc,
# or a zsh stand-in; the Pis are stand-ins that answer --version.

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
  SHELL="$(type -P bash)"
  OLD="$HOME/.local/share/pi-node/bin"
  # Pi 0.75 prints its version on stderr.
  fake_pi "$OLD/pi" '0.75.5 >&2'
  MIN="$(dep_min pi)"
}

fake_pi() { # path 'version [redirect]'
  mkdir -p "${1%/*}"
  printf '#!/bin/sh\n[ "$1" != --version ] || echo %s\n' "$2" >"$1"
  chmod +x "$1"
}

old_warning() { # pi folder-and-hint
  printf "  warning  %s's first pi %s is Pi 0.75.5, older than the %s bercail needs; %s, and desks record that pi (put Pi %s or newer ahead of it)" \
    "${SHELL##*/}" "$1" "$MIN" "$2" "$MIN"
}

@test "an rc line that puts an old Pi first: doctor names the pi, its version, its folder and the line" {
  local out
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'export PATH="$HOME/bin:$PATH"' 'export PATH="$HOME/.local/share/pi-node/bin:$PATH"' \
    '# export PATH="$HOME/.local/share/pi-node/bin:$PATH"  # the old line' >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH (see $HOME/.bashrc:2)")" ]] || fail "output: $out"
}

@test "an old Pi no rc line names: doctor names its folder and no line" {
  local out
  : >"$HOME/.bashrc"
  out="$(PATH="$OLD:$PATH" doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH")" ]] || fail "output: $out"
}

@test "another shell's old Pi: doctor reads the rc of zsh, and of no shell it does not know" {
  local out
  # A zsh stand-in that runs its command line with the old Pi first, as its rc would.
  printf '#!/bin/sh\nPATH="%s:$PATH"; eval "$2"\n' "$OLD" >"$BATS_TEST_TMPDIR/bin/zsh"
  chmod +x "$BATS_TEST_TMPDIR/bin/zsh"
  SHELL="$BATS_TEST_TMPDIR/bin/zsh"
  printf 'path=(%s $path)\nexport PATH\n' "$OLD" >"$HOME/.zshrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH")" ]] || fail "output: $out"
  printf 'export PATH="%s:$PATH"\n' "$OLD" >"$HOME/.zshrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH (see $HOME/.zshrc:1)")" ]] || fail "output: $out"
  # Fish reads config.fish, not a ~/.fishrc: no line from a file it never reads.
  mv "$SHELL" "$BATS_TEST_TMPDIR/bin/fish"
  SHELL="$BATS_TEST_TMPDIR/bin/fish"
  printf 'export PATH="%s:$PATH"\n' "$OLD" >"$HOME/.fishrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH")" ]] || fail "output: $out"
}

@test "the shell's pi is found and asked from the folder its rc leaves it in, not where doctor runs" {
  local out
  fake_pi "$HOME/work/bin/pi" '0.75.5'
  fake_pi "$HOME/bin/pi" '99.0.0'
  mkdir -p "$BATS_TEST_TMPDIR/here"
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'cd "$HOME/work"' 'export PATH="bin:$PATH"' >"$HOME/.bashrc"
  out="$(cd "$BATS_TEST_TMPDIR/here" && doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$HOME/work/bin/pi" "$HOME/work/bin is on its PATH")" ]] || fail "output: $out"
}

@test "the shell's pi is asked in the environment its rc exports" {
  local out dir="$HOME/shims"
  # A shim whose version an exported setting picks, as a version manager's does.
  mkdir -p "$dir"
  printf '#!/bin/sh\n[ "$1" != --version ] || echo "${FAKE_PI_VERSION:-99.0.0}"\n' >"$dir/pi"
  chmod +x "$dir/pi"
  printf 'export PATH="%s:$PATH" FAKE_PI_VERSION=0.75.5\n' "$dir" >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$dir/pi" "$dir is on its PATH (see $HOME/.bashrc:1)")" ]] || fail "output: $out"
}

@test "a TMPDIR with a quote in its name still gets an answer" {
  local out
  export TMPDIR="$BATS_TEST_TMPDIR/user's tmp"
  mkdir -p "$TMPDIR"
  printf 'export PATH="%s:$PATH"\n' "$OLD" >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH (see $HOME/.bashrc:1)")" ]] || fail "output: $out"
}

@test "a shell that finds no pi: doctor says desks started from it have none" {
  local out
  mkdir -p "$HOME/empty"
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'PATH="$HOME/empty"' >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "  warning  an interactive bash finds no pi: a desk started from it has none" ]] || fail "output: $out"
}

@test "a pi function the rc exports is not taken for the file on PATH" {
  local out
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'export PATH="$HOME/.local/share/pi-node/bin:$PATH"' 'pi() { :; }' 'export -f pi' >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH (see $HOME/.bashrc:1)")" ]] || fail "output: $out"
}

@test "a PATH with nothing but the old Pi on it still gets its version asked" {
  local out
  # shellcheck disable=SC2016 # the rc's own words
  printf '%s\n' 'PATH="$HOME/.local/share/pi-node/bin"' >"$HOME/.bashrc"
  out="$(doctor_desk_pi)"
  [[ "$out" == "$(old_warning "$OLD/pi" "$OLD is on its PATH (see $HOME/.bashrc:1)")" ]] || fail "output: $out"
}

@test "a job the rc leaves running neither holds doctor nor outlives it" {
  local out new="$HOME/new/bin"
  fake_pi "$new/pi" '99.0.0'
  printf 'export PATH="%s:$PATH"\nsleep 30 & echo $! >"$HOME/job.pid"\n' "$new" >"$HOME/.bashrc"
  SECONDS=0
  out="$(doctor_desk_pi)"
  [[ "$SECONDS" -lt 5 ]] || fail "doctor took ${SECONDS}s"
  [[ "$out" == "  ok  bash's first pi $new/pi (desks record it)" ]] || fail "output: $out"
  ! kill -0 "$(<"$HOME/job.pid")" 2>/dev/null || fail "the rc's job outlived the check"
}

@test "an rc that never finishes: doctor says unchecked after the wait and ends it" {
  local out
  # shellcheck disable=SC2034 # read by lib/desk.sh
  DESK_SHELL_WAIT=1
  printf '%s\n' 'sleep 30 & echo $! >"$HOME/job.pid"; wait' >"$HOME/.bashrc"
  SECONDS=0
  out="$(doctor_desk_pi)"
  [[ "$SECONDS" -lt 5 ]] || fail "doctor took ${SECONDS}s"
  [[ "$out" == "  unchecked  an interactive bash's pi: $SHELL -ic gave no answer within 1 s" ]] || fail "output: $out"
  ! kill -0 "$(<"$HOME/job.pid")" 2>/dev/null || fail "the rc's sleep outlived the check"
}

@test "a first pi new enough for the lead is ok" {
  local out new="$HOME/new/bin"
  fake_pi "$new/pi" '99.0.0'
  printf 'export PATH="%s:$PATH"\n' "$new" >"$HOME/.bashrc"
  out="$(PATH="$OLD:$PATH" doctor_desk_pi)"
  [[ "$out" == "  ok  bash's first pi $new/pi (desks record it)" ]] || fail "output: $out"
}
