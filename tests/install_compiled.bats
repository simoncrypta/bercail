#!/usr/bin/env bats
# bats file_tags=smoke
# install.sh hands the tools to the compiled install (src/commands/install.ts),
# and what the person declined there stays declined through the deploy after.

setup() {
  load test_helper
  isolate
  B="$BATS_TEST_TMPDIR/bin" S="$BATS_TEST_TMPDIR/sys" LOG="$BATS_TEST_TMPDIR/calls.log"
  mkdir -p "$S"
  # The system's commands, less every tool the install looks for or installs
  # with: Pi and tuicr are missing, and nothing reaches a network or a core.
  local f name
  for f in /bin/* /usr/bin/*; do
    name="${f##*/}"
    case "$name" in
      pi | tuicr | mise | curl | wget | sudo | brew | apt-get | pacman | herdr* | hc | wt | bd | fzf | node | npm | omarchy* | hyprctl) ;;
      *) [[ -e "$S/$name" || -L "$S/$name" ]] || ln -s "$f" "$S/$name" ;;
    esac
  done
  need node
  for name in herdr-app wt bd fzf; do printf '#!/bin/sh\nexit 0\n' >"$B/$name"; done
  for name in hc mise curl sudo brew apt-get pacman; do
    printf '#!/bin/sh\nprintf "%s %%s\\n" "$*" >>"%s"\nexit 1\n' "$name" "$LOG" >"$B/$name"
  done
  chmod +x "$B"/*
  export PATH="$B:$S"
  unset INSTALL_SRC BERCAIL_PACKAGED BERCAIL_LIB
}

@test "a Pi and tuicr declined in the compiled install are not installed by the deploy after, and nothing calls hc" {
  out="$(BERCAIL_NO_PROMPT=1 bash "$ROOT/install.sh" </dev/null 2>&1)" || true
  [[ "$out" != *"the compiled bercail does not run here"* ]] || fail "the compiled install did not run: $out"
  [[ "$out" == *"warning: missing pi: not installed"* && "$out" == *"warning: missing tuicr: not installed"* ]] \
    || fail "the compiled install did not ask: $out"
  [[ "$out" == *"missing tuicr (review tab needs it): bercail install asks for it"* ]] \
    || fail "the deploy did not run to its tuicr step: $out"
  [[ ! -s "$LOG" ]] || fail "something installed or asked hc after the decline: $(cat "$LOG")"
}
