#!/usr/bin/env bats
# packaging/build.sh builds the compiled bercail into Node binaries it
# downloads: one whose checksum is not nodejs.org's must stop the build before
# anything is built into it. It also packs the macOS bash packaging/build-bash.sh
# built on each Mac, with its source. A temp repo holds the scripts; curl, node,
# npm and rcodesign are stand-ins, and the Macs' output a fixture.

setup() {
  load test_helper
  isolate
  need jq zip unzip xz
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/packaging" "$REPO/bin" "$BATS_TEST_TMPDIR/serve"
  cp "$ROOT/packaging/build.sh" "$ROOT/packaging/build-bash.sh" "$REPO/packaging/"
  : >"$REPO/bin/bercail" && : >"$REPO/install.sh"
  # GNU bash's source, at the commit build-bash.sh pins: here, this repo's.
  SRC="$BATS_TEST_TMPDIR/gnu-bash"
  mkdir -p "$SRC" && echo 'GNU GENERAL PUBLIC LICENSE' >"$SRC/COPYING"
  commit_all "$SRC"
  sed -i "s/^commit=.*/commit=$(git -C "$SRC" rev-parse HEAD)/" "$REPO/packaging/build-bash.sh"
  commit_all "$REPO"
  # What each Mac's build-bash.sh uploads; the upload drops the executable bit.
  MACS="$BATS_TEST_TMPDIR/macs"
  local target
  for target in darwin-arm64 darwin-x64; do
    mkdir -p "$MACS/$target/bin"
    echo "bash for $target" >"$MACS/$target/bin/bash"
    echo "built on $target" >"$MACS/build-$target.txt"
  done
  git -C "$SRC" archive --format=tar --prefix=bash/ HEAD >"$MACS/source.tar"
  echo 'how to rebuild' >"$MACS/README"
  # What nodejs.org serves: each target's Node, and SHASUMS256.txt naming another
  # hash for linux-x64's.
  local name
  for name in node-v26.0.0-linux-x64 node-v26.0.0-linux-arm64 node-v26.0.0-darwin-arm64; do
    mkdir -p "$BATS_TEST_TMPDIR/node/$name/bin"
    : >"$BATS_TEST_TMPDIR/node/$name/bin/node"
    tar -cJf "$BATS_TEST_TMPDIR/serve/$name.tar.xz" -C "$BATS_TEST_TMPDIR/node" "$name"
  done
  mkdir -p "$BATS_TEST_TMPDIR/node/node-v26.0.0-win-x64"
  : >"$BATS_TEST_TMPDIR/node/node-v26.0.0-win-x64/node.exe"
  (cd "$BATS_TEST_TMPDIR/node" && zip -q -r "$BATS_TEST_TMPDIR/serve/node-v26.0.0-win-x64.zip" node-v26.0.0-win-x64)
  printf '%064d  %s.tar.xz\n' 0 node-v26.0.0-linux-x64 >"$BATS_TEST_TMPDIR/serve/SHASUMS256.txt"
  local bin="$BATS_TEST_TMPDIR/bin"
  # curl URL -o FILE: the served file by name, logged.
  printf '#!/bin/sh\nfor a; do case "$a" in https://*) url=$a ;; esac; done\necho "$url" >>"%s/fetched"\nexec cp "%s/${url##*/}" "$4"\n' \
    "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR/serve" >"$bin/curl"
  # node: this version; a --build-sea is logged, and writes the executable its config names.
  printf '#!/bin/sh\n[ "$1" = --version ] && { echo v26.0.0; exit 0; }\necho "node $*" >>"%s/built"\n: >"$(jq -r .output "$2")"\n' \
    "$BATS_TEST_TMPDIR" >"$bin/node"
  # npm exec -- vp pack: the bundle the portable archive carries.
  printf '#!/bin/sh\nmkdir -p dist/bundle && : >dist/bundle/main.mjs\n' >"$bin/npm"
  printf '#!/bin/sh\necho "rcodesign $*" >>"%s/built"\n' "$BATS_TEST_TMPDIR" >"$bin/rcodesign"
  chmod +x "$bin"/{curl,node,npm,rcodesign}
  export PATH="$bin:$PATH"
}

commit_all() {
  git -C "$1" init -q
  git -C "$1" add -A
  git -C "$1" -c user.name=t -c user.email=t@t commit -q -m tree
}

# SHASUMS256.txt with each served Node's real hash.
good_checksums() {
  (cd "$BATS_TEST_TMPDIR/serve" && sha256sum node-*) >"$BATS_TEST_TMPDIR/serve/SHASUMS256.txt"
}

@test "a Node archive whose checksum is not in SHASUMS256.txt stops the build before it is built into" {
  run bash "$REPO/packaging/build.sh" "$MACS"
  [[ "$status" -ne 0 ]] || fail "the build went on: $output"
  [[ "$output" == *"node-v26.0.0-linux-x64.tar.xz: FAILED"* ]] || fail "$output"
  [[ ! -e "$BATS_TEST_TMPDIR/built" ]] || fail "it built into the archive: $(cat "$BATS_TEST_TMPDIR/built")"
}

@test "a Mac's bash missing stops the build before anything is downloaded" {
  good_checksums
  rm "$MACS/darwin-x64/bin/bash"
  run bash "$REPO/packaging/build.sh" "$MACS"
  [[ "$status" -ne 0 ]] || fail "the build went on: $output"
  [[ "$output" == *"$MACS has no darwin-x64/bin/bash; build it on that Mac with packaging/build-bash.sh"* ]] || fail "$output"
  [[ ! -e "$BATS_TEST_TMPDIR/fetched" ]] || fail "it downloaded: $(cat "$BATS_TEST_TMPDIR/fetched")"
  [[ ! -e "$REPO/dist" ]] || fail "it built: $(ls "$REPO/dist")"
}

@test "bash source from another commit than build-bash.sh pins stops the build" {
  good_checksums
  local pinned
  pinned="$(git -C "$SRC" rev-parse HEAD)"
  echo changed >>"$SRC/COPYING"
  git -C "$SRC" -c user.name=t -c user.email=t@t commit -q -am other
  git -C "$SRC" archive --format=tar --prefix=bash/ HEAD >"$MACS/source.tar"
  run bash "$REPO/packaging/build.sh" "$MACS"
  [[ "$status" -ne 0 ]] || fail "the build went on: $output"
  [[ "$output" == *"source.tar is commit $(git -C "$SRC" rev-parse HEAD), not $pinned that packaging/build-bash.sh pins"* ]] || fail "$output"
  [[ ! -e "$REPO/dist" ]] || fail "it built: $(ls "$REPO/dist")"
}

@test "the portable and darwin archives carry the Macs' bash with its source and license, the others none" {
  good_checksums
  run bash "$REPO/packaging/build.sh" "$MACS"
  [[ "$status" -eq 0 ]] || fail "$output"
  local dist="$REPO/dist" listing file
  listing="$(tar -tvzf "$dist/bercail.tar.gz")"
  for file in darwin-arm64/bin/bash darwin-x64/bin/bash source.tar.xz COPYING README build-bash.sh \
    build-darwin-arm64.txt build-darwin-x64.txt; do
    [[ "$listing" == *" libexec/bash/$file"* ]] || fail "portable has no libexec/bash/$file: $listing"
  done
  grep -E '^-rwxr-xr-x .* libexec/bash/darwin-x64/bin/bash$' <<<"$listing" || fail "the bash is not executable: $listing"
  mkdir "$BATS_TEST_TMPDIR/portable"
  tar -xzf "$dist/bercail.tar.gz" -C "$BATS_TEST_TMPDIR/portable"
  xz -dc "$BATS_TEST_TMPDIR/portable/libexec/bash/source.tar.xz" | cmp - "$MACS/source.tar" || fail "source.tar.xz is not the source the Macs built"
  cmp "$SRC/COPYING" "$BATS_TEST_TMPDIR/portable/libexec/bash/COPYING" || fail "COPYING is not bash's"
  cmp "$REPO/packaging/build-bash.sh" "$BATS_TEST_TMPDIR/portable/libexec/bash/build-bash.sh" || fail "the recipe is not build-bash.sh"

  listing="$(tar -tJf "$dist/bercail-darwin-arm64.tar.xz")"
  for file in darwin-arm64/bin/bash source.tar.xz COPYING README build-bash.sh; do
    grep -qx "libexec/bash/$file" <<<"$listing" || fail "darwin-arm64 has no libexec/bash/$file: $listing"
  done
  ! grep -q 'libexec/bash/.*darwin-x64' <<<"$listing" || fail "darwin-arm64 carries the Intel bash: $listing"
  ! tar -tJf "$dist/bercail-linux-x64.tar.xz" | grep -q '^libexec/bash' || fail "linux-x64 carries a bash"
}
