#!/usr/bin/env bats
# packaging/build.sh builds the compiled bercail into Node binaries it
# downloads: one whose checksum is not nodejs.org's must stop the build before
# anything is built into it. A temp repo holds the script; curl, node, npm and
# rcodesign are stand-ins.

setup() {
  load test_helper
  isolate
  need jq zip
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/packaging" "$REPO/bin" "$BATS_TEST_TMPDIR/serve"
  cp "$ROOT/packaging/build.sh" "$REPO/packaging/"
  : >"$REPO/bin/bercail" && : >"$REPO/install.sh"
  git -C "$REPO" init -q
  git -C "$REPO" add -A
  git -C "$REPO" -c user.name=t -c user.email=t@t commit -q -m tree
  # What nodejs.org serves: a Node archive, and SHASUMS256.txt naming another hash.
  local name=node-v26.0.0-linux-x64
  mkdir -p "$BATS_TEST_TMPDIR/node/$name/bin"
  : >"$BATS_TEST_TMPDIR/node/$name/bin/node"
  tar -cJf "$BATS_TEST_TMPDIR/serve/$name.tar.xz" -C "$BATS_TEST_TMPDIR/node" "$name"
  printf '%064d  %s.tar.xz\n' 0 "$name" >"$BATS_TEST_TMPDIR/serve/SHASUMS256.txt"
  local bin="$BATS_TEST_TMPDIR/bin"
  # curl URL -o FILE: the served file by name.
  printf '#!/bin/sh\nfor a; do case "$a" in https://*) url=$a ;; esac; done\nexec cp "%s/${url##*/}" "$4"\n' \
    "$BATS_TEST_TMPDIR/serve" >"$bin/curl"
  # node: this version; a --build-sea is logged, which must not happen.
  printf '#!/bin/sh\n[ "$1" = --version ] && { echo v26.0.0; exit 0; }\necho "node $*" >>"%s/built"\n' \
    "$BATS_TEST_TMPDIR" >"$bin/node"
  # npm exec -- vp pack: the bundle the portable archive carries.
  printf '#!/bin/sh\nmkdir -p dist/bundle && : >dist/bundle/main.mjs\n' >"$bin/npm"
  printf '#!/bin/sh\necho "rcodesign $*" >>"%s/built"\n' "$BATS_TEST_TMPDIR" >"$bin/rcodesign"
  chmod +x "$bin"/{curl,node,npm,rcodesign}
  export PATH="$bin:$PATH"
}

@test "a Node archive whose checksum is not in SHASUMS256.txt stops the build before it is built into" {
  run bash "$REPO/packaging/build.sh"
  [[ "$status" -ne 0 ]] || fail "the build went on: $output"
  [[ "$output" == *"node-v26.0.0-linux-x64.tar.xz: FAILED"* ]] || fail "$output"
  [[ ! -e "$BATS_TEST_TMPDIR/built" ]] || fail "it built into the archive: $(cat "$BATS_TEST_TMPDIR/built")"
}
