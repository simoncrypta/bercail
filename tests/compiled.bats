#!/usr/bin/env bats
# bin/bercail hands the commands ported to TypeScript (src/main.ts) to the
# compiled bercail in libexec/, which only a host-specific release has. Each
# tree here holds bin/bercail and stand-ins only.

setup() {
  load test_helper
  isolate
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/bin" "$TREE/lib"
  cp "$ROOT/bin/bercail" "$TREE/bin/"
  # What an unknown command prints, as lib/help.sh does.
  printf 'help_commands() { echo "Post-install CLI (bercail):"; }\n' >"$TREE/lib/common.sh"
  # On PATH as mise and packslip put it: a link into the unpacked tree.
  ln -s "$TREE/bin/bercail" "$BATS_TEST_TMPDIR/bin/bercail"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  unset BERCAIL_LIB
}

@test "version runs the release's compiled bercail with its arguments" {
  mkdir -p "$TREE/libexec"
  printf '#!/bin/sh\necho "compiled $*"\n' >"$TREE/libexec/bercail"
  chmod +x "$TREE/libexec/bercail"
  run bercail version --help
  [[ "$status" -eq 0 ]] || fail "$output"
  [[ "$output" == "compiled version --help" ]] || fail "$output"
}

@test "version without a compiled bercail names the releases that have one" {
  run bercail version
  [[ "$status" -eq 1 ]] || fail "$output"
  [[ "$output" == *"bercail version needs the compiled bercail, and $TREE has none"* ]] || fail "$output"
  [[ "$output" == *"windows-x64 releases have it: mise use -g packslip:github.com/simoncrypta/bercail"* ]] || fail "$output"
}
