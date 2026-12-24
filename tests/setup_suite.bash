# shellcheck shell=bash
# Once per bats run: drop what ties the process to the desk it started from.
# Each @test then gets its own HOME (test_helper.bash).
setup_suite() {
  # A run started by hand holds no slot of the queue for heavy work, and bats
  # has no way back into it from here. TESTS_QUEUED: a suite a test starts,
  # whose BERCAIL_TEST_SLOT is dropped below.
  if [[ -z "${TESTS_QUEUED:-}" ]]; then
    # shellcheck source=lib/slots.sh
    (source "${BASH_SOURCE[0]%/*}/../lib/slots.sh" && slot_held) || {
      printf 'FAIL: this bats run is not in the queue for heavy work; run bash tests/run.sh, which passes options on (-f REGEX tests/land.bats)\n' >&2
      return 1
    }
    export TESTS_QUEUED=1
  fi
  # mise shims and command wrappers run mise, which reads HOME once it moves:
  # use the tools' own bin dirs, and drop both so a tool mise does not manage
  # here falls through to the system. isolate fails a test that has them back.
  local bins=""
  if command -v mise >/dev/null 2>&1; then
    bins="$(mise bin-paths 2>/dev/null | paste -sd:)"
  fi
  PATH="${bins:+$bins:}$(tr : '\n' <<<"$PATH" | grep -Ev '/mise/(shims|command-wrappers/bin)/?$' | paste -sd:)"
  unset BASH_ENV OPENCODE_CONFIG_DIR HYPRLAND_INSTANCE_SIGNATURE
  # A todo CLI the shell names by path would run in place of the tests' stand-in.
  unset BASECAMP_BIN FIZZY_BIN
  # The person's Exa key, which no test may carry or print.
  unset EXA_API_KEY
  # The same clock zone and collation on every machine.
  export TZ=UTC LC_ALL=C.UTF-8
  # The desk's variables, and every GIT_* one: a GIT_DIR, GIT_OBJECT_DIRECTORY
  # or GIT_CONFIG from the shell that started the run sends fixtures' writes to
  # the repo it names (bercail-m94t). Nor may git look above the dir the run's
  # temp root is in: a ceiling stops git only below it.
  local var
  while IFS= read -r var; do
    unset "$var"
  done < <(compgen -e | grep -E '^(HC|HERDR|BERCAIL|BEADS|BD|HANDOFF|GIT)_')
  export GIT_CEILING_DIRECTORIES="${BATS_RUN_TMPDIR%/*}"

  # These act on the live desktop whatever HOME is (omarchy restart xcompose
  # restarts the running fcitx5). Shadow the ones installed here with a stub
  # that logs the call, so detection is unchanged; teardown_suite fails on any.
  # A test that needs one puts its own stub first on PATH.
  export DESKTOP_CALLS="$BATS_RUN_TMPDIR/desktop-calls"
  local tool desk="$BATS_RUN_TMPDIR/desktop-bin"
  mkdir -p "$desk"
  for tool in omarchy omarchy-restart-app omarchy-hook-install hyprctl fcitx5 uwsm-app notify-send; do
    command -v "$tool" >/dev/null 2>&1 || continue
    # shellcheck disable=SC2016 # expands when the stub runs
    printf '#!/bin/sh\nprintf "%%s: %s %%s\\n" "$DESKTOP_TEST" "$*" >>"$DESKTOP_CALLS"\n' "$tool" >"$desk/$tool"
    chmod +x "$desk/$tool"
  done
  export PATH="$desk:$PATH" __MISE_BASH_ENV_LOADED=1
}

teardown_suite() {
  [[ -s "$DESKTOP_CALLS" ]] || return 0
  printf 'FAIL: tests reached the live desktop:\n' >&2
  cat "$DESKTOP_CALLS" >&2
  return 1
}
