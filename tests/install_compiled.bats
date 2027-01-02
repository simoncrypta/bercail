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
  local -A tools=()
  for f in /bin/* /usr/bin/*; do
    name="${f##*/}"
    case "$name" in
      pi | tuicr | mise | enclos | curl | wget | sudo | brew | apt-get | pacman | herdr* | hc | wt | bd | fzf | node | npm | omarchy* | hyprctl) ;;
      *) tools[$name]="$f" ;;
    esac
  done
  ln -s "${tools[@]}" "$S/"
  need node
  for name in herdr-app wt bd fzf; do printf '#!/bin/sh\nexit 0\n' >"$B/$name"; done
  for name in hc mise curl sudo brew apt-get pacman; do
    printf '#!/bin/sh\nprintf "%s %%s\\n" "$*" >>"%s"\nexit 1\n' "$name" "$LOG" >"$B/$name"
  done
  printf '#!/bin/sh\ncase "$1" in -m) echo x86_64 ;; *) echo Linux ;; esac\n' >"$B/uname"
  printf '#!/bin/sh\necho glibc 2.36\n' >"$B/getconf"
  printf '#!/bin/sh\nif [ "$1" = --version ]; then echo git version 2.46.0; else exec "%s/git" "$@"; fi\n' "$S" >"$B/git"
  chmod +x "$B"/*
  export PATH="$B:$S"
  unset INSTALL_SRC BERCAIL_PACKAGED BERCAIL_LIB
}

@test "a Pi and tuicr declined in the compiled install are not installed by the deploy after, and nothing calls hc" {
  printf '#!/bin/sh\necho enclos 0.1.0\n' >"$B/enclos"
  chmod +x "$B/enclos"
  out="$(BERCAIL_NO_PROMPT=1 bash "$ROOT/install.sh" </dev/null 2>&1)" || true
  [[ "$out" != *"the compiled bercail does not run here"* ]] || fail "the compiled install did not run: $out"
  [[ "$out" == *"warning: missing pi: not installed"* && "$out" == *"warning: missing tuicr: not installed"* ]] \
    || fail "the compiled install did not ask: $out"
  [[ "$out" == *"missing tuicr (review tab needs it): bercail install asks for it"* ]] \
    || fail "the deploy did not run to its tuicr step: $out"
  [[ ! -s "$LOG" ]] || fail "something installed or asked hc after the decline: $(cat "$LOG")"
}

@test "a compiled install asks mise for the pinned enclos and stops before deployment when it fails" {
  run bash "$ROOT/install.sh" --yes
  [[ "$status" == 1 && ! -e "$HOME/.config/bercail" && ! -e "$HOME/.local/bin/bercail" ]] || fail "$output"
  grep -Fx 'mise use -g http:enclos[url=https://github.com/simoncrypta/enclos/releases/download/v0.1.0/enclos-0.1.0-linux-x64.tar.gz,checksum=sha256:31a14de2435e1745fd125fcbc0f442122285c98627a507ff407b1b18995102e6]@0.1.0' "$LOG"
  [[ "$output" == *'enclos 0.1.0'* ]] || fail "$output"
}

@test "update without a prompt leaves a missing enclos and the old deployment alone" {
  run env INSTALL_SRC="$ROOT" BERCAIL_NO_PROMPT=1 "$ROOT/bin/bercail" update
  [[ "$status" == 1 && "$output" == *'enclos 0.1.0'* && "$output" == *'PATH'* ]] || fail "$output"
  [[ ! -e "$HOME/.config/bercail" && ! -s "$LOG" ]]
}

@test "a Bash install rejects a bad enclos digest before extraction or publishing any config or command" {
  rm -f "$B/mise" "$B/node"
  mkdir -p "$HOME/.local/bin"
  echo old >"$HOME/.local/bin/bercail"
  printf '#!/bin/sh\necho extracted >>"%s"\nexit 1\n' "$LOG" >"$B/tar"
  printf '#!/bin/sh\necho "$*" >>"%s"\necho old >"$HOME/.local/bin/enclos"\necho corrupt >"$4"\n' "$LOG" >"$B/curl"
  chmod +x "$B/tar"
  run bash "$ROOT/install.sh" --yes
  [[ "$status" == 1 && "$output" == *'SHA-256'* ]] || fail "$output"
  grep -F 'enclos-0.1.0-linux-x64.tar.gz' "$LOG"
  ! grep -Fx extracted "$LOG" || fail 'unverified bytes reached tar'
  [[ "$(<"$HOME/.local/bin/bercail")" == old && "$(<"$HOME/.local/bin/enclos")" == old && ! -e "$HOME/.config/bercail" ]]
}

@test "without mise a verified archive puts the incoming pin on PATH" {
  local src="$BATS_TEST_TMPDIR/source" sha
  mkdir -p "$src" "$BATS_TEST_TMPDIR/archive"
  cp -R "$ROOT"/{install.sh,lib,bin,config,skills,bstack,shep,bercail,manifest.json} "$src/"
  rm -f "$B/mise" "$B/node"
  for name in pi tuicr; do printf '#!/bin/sh\nexit 0\n' >"$B/$name"; chmod +x "$B/$name"; done
  printf '#!/bin/sh\necho enclos 0.1.2\n' >"$BATS_TEST_TMPDIR/archive/enclos"
  chmod +x "$BATS_TEST_TMPDIR/archive/enclos"
  tar -czf "$BATS_TEST_TMPDIR/enclos.tgz" -C "$BATS_TEST_TMPDIR/archive" enclos
  sha="$(sha256sum "$BATS_TEST_TMPDIR/enclos.tgz")"
  jq --arg sha "${sha%% *}" '(.[] | select(.name == "enclos")) |=
    (.known = "0.1.2" | .artifacts["linux-x64"].sha256 = $sha)' "$ROOT/lib/deps.json" >"$src/lib/deps.json"
  printf '#!/bin/sh\ncp "$BATS_TEST_TMPDIR/enclos.tgz" "$4"\n' >"$B/curl"
  run bash "$src/install.sh" --yes
  [[ "$status" == 0 && -x "$HOME/.local/bin/bercail" && -x "$HOME/.local/bin/enclos" ]] || fail "$output"
  [[ "$("$HOME/.local/bin/enclos" --version)" == 'enclos 0.1.2' ]]
}

@test "update refuses a different enclos on PATH, even with --force" {
  printf '#!/bin/sh\necho enclos 0.1.1\n' >"$B/enclos"
  chmod +x "$B/enclos"
  run env INSTALL_SRC="$ROOT" BERCAIL_NO_PROMPT=1 "$ROOT/bin/bercail" update --force
  [[ "$status" == 1 && "$output" == *"$B/enclos"* && "$output" == *'0.1.0'* ]] || fail "$output"
  [[ "$("$B/enclos" --version)" == 'enclos 0.1.1' && ! -e "$HOME/.config/bercail" && ! -s "$LOG" ]]
}

@test "a failed libc probe cannot hide missing prerequisites on update" {
  printf '#!/bin/sh\nexit 127\n' >"$B/getconf"
  printf '#!/bin/sh\nexit 1\n' >"$B/ldd"
  chmod +x "$B/ldd"
  run env INSTALL_SRC="$ROOT" BERCAIL_NO_PROMPT=1 "$ROOT/bin/bercail" update
  [[ "$status" == 1 && "$output" == *'getconf'* && ! -e "$HOME/.config/bercail" ]] || fail "$output"
}

@test "a refused piped install or curl update keeps the release link and its previous target" {
  local share="$HOME/.local/share/bercail" old=.release-abcdef
  mkdir -p "$share/$old" "$HOME/.local/bin"
  echo 2147483647 >"$share/$old/.bercail-release"
  ln -s "$old" "$share/release"
  cp -R "$ROOT/lib" "$share/"
  cp "$ROOT/bin/bercail" "$HOME/.local/bin/"
  echo '# previous release' >>"$HOME/.local/bin/bercail"
  echo '# previous release' >>"$share/lib/common.sh"
  tar -czf "$BATS_TEST_TMPDIR/release.tgz" -C "$ROOT" install.sh lib bin config skills bstack
  rm -f "$B/mise" "$B/node"
  printf '#!/bin/sh\ncase "$2" in *bercail.tar.gz) cp "$BATS_TEST_TMPDIR/release.tgz" "$4" ;; *) echo corrupt >"$4" ;; esac\n' >"$B/curl"
  export BERCAIL_REF=v9.9.0 BERCAIL_NO_PROMPT=1
  run "$HOME/.local/bin/bercail" update
  [[ "$status" == 1 && "$output" == *'enclos 0.1.0'* && "$output" != *'bercail install --yes'* ]] || fail "$output"
  [[ "$(readlink "$share/release")" == "$old" && -d "$share/$old" && ! -e "$HOME/.config/bercail" ]]
  run bash -s -- --yes <"$ROOT/install.sh"
  [[ "$status" == 1 && "$output" == *'SHA-256'* ]] || fail "$output"
  [[ "$(readlink "$share/release")" == "$old" && -d "$share/$old" && ! -e "$HOME/.config/bercail" ]]
  grep -Fx '# previous release' "$HOME/.local/bin/bercail"
  grep -Fx '# previous release' "$share/lib/common.sh"
}

@test "update stops on old Git before offering enclos or replacing installed files" {
  printf '#!/bin/sh\necho git version 2.45.9\n' >"$B/git"
  run env INSTALL_SRC="$ROOT" BERCAIL_NO_PROMPT=1 "$ROOT/bin/bercail" update
  [[ "$status" == 1 && "$output" == *'Git 2.46.0'* && ! -e "$HOME/.local/bin/bercail" && ! -s "$LOG" ]] || fail "$output"
}
