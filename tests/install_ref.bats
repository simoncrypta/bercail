#!/usr/bin/env bats
# bats file_tags=smoke
# A piped install.sh and a curl install's `bercail update` take every file from
# one tagged commit, as one archive: the latest release's bercail.tar.gz, never
# master unless BERCAIL_REF says so. curl is a stand-in that serves this
# checkout as that archive, and as GitHub's source archive of any ref, and logs
# each URL.

setup() {
  load test_helper
  isolate
  set -o pipefail
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  hash -r
  unset BERCAIL_REF BERCAIL_ARCHIVE_URL INSTALL_SRC
  ARCHIVE="https://github.com/simoncrypta/bercail/archive"
  ASSET="https://github.com/simoncrypta/bercail/releases/download"
  RELEASE="$HOME/.local/share/bercail/release"
  LOG="$BATS_TEST_TMPDIR/curl.log"
  OUT="$BATS_TEST_TMPDIR/out"
  # The tree under one top folder, as GitHub packs it.
  (cd "$ROOT" && git ls-files -co --exclude-standard \
    | while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\0' "$f"; done \
    | tar --null -T - --transform 's,^,bercail-9.9.0/,S' -czf "$BATS_TEST_TMPDIR/tree.tar.gz")
  # A release's bercail.tar.gz, as packaging/build.sh packs it: no top folder,
  # the marker that mise or packslip owns the command, and the compiled bercail.
  mkdir -p "$BATS_TEST_TMPDIR/asset"
  tar -xzf "$BATS_TEST_TMPDIR/tree.tar.gz" -C "$BATS_TEST_TMPDIR/asset" --strip-components=1
  : >"$BATS_TEST_TMPDIR/asset/.bercail-package"
  mkdir -p "$BATS_TEST_TMPDIR/asset/libexec"
  echo 'console.log("release bundle")' >"$BATS_TEST_TMPDIR/asset/libexec/bercail.mjs"
  (cd "$BATS_TEST_TMPDIR/asset" && ls -A | tar -czf "$BATS_TEST_TMPDIR/asset.tar.gz" -T -)
  # LATEST_TAG: where github.com redirects /releases/latest; empty fails the lookup.
  # BROKEN_ARCHIVE: the download ends early.
  cat >"$BATS_TEST_TMPDIR/bin/curl" <<EOF
#!/usr/bin/env bash
url="" out="" fmt=""
while [[ \$# -gt 0 ]]; do
  case "\$1" in
    -o) out="\$2"; shift ;;
    -w) fmt="\$2"; shift ;;
    http*) url="\$1" ;;
  esac
  shift
done
printf '%s\n' "\$url" >>"$LOG"
case "\$url" in
  https://github.com/simoncrypta/bercail/releases/latest)
    [[ -n "\${LATEST_TAG:-}" && "\$fmt" == '%{redirect_url}' ]] || exit 22
    printf 'https://github.com/simoncrypta/bercail/releases/tag/%s' "\$LATEST_TAG" ;;
  $ASSET/v9.9.0/bercail.tar.gz|$ASSET/v9.8.0/bercail.tar.gz|$ASSET/v0.14.0/bercail.tar.gz)
    if [[ -n "\${BROKEN_ARCHIVE:-}" ]]; then head -c 2000 "$BATS_TEST_TMPDIR/asset.tar.gz" >"\$out"; exit 18; fi
    cp "$BATS_TEST_TMPDIR/asset.tar.gz" "\$out" ;;
  $ARCHIVE/*.tar.gz|https://mirror.test/bercail.tar.gz)
    if [[ -n "\${BROKEN_ARCHIVE:-}" ]]; then head -c 2000 "$BATS_TEST_TMPDIR/tree.tar.gz" >"\$out"; exit 18; fi
    cp "$BATS_TEST_TMPDIR/tree.tar.gz" "\$out" ;;
  *) exit 7 ;;
esac
EOF
  printf '#!/bin/sh\necho glibc 2.35\n' >"$BATS_TEST_TMPDIR/bin/getconf"
  chmod +x "$BATS_TEST_TMPDIR/bin/curl" "$BATS_TEST_TMPDIR/bin/getconf"
}

# Pipe install.sh (or $1) to bash the way the one-liner does, with --help so it
# stops once every lib is loaded.
piped_install() {
  : >"$LOG"
  rm -rf "$RELEASE"
  bash -s -- --help <"${1:-$ROOT/install.sh}" >"$OUT" 2>&1
}

# The one archive fetched is $1, and it is unpacked as the release tree.
expect_tree_from() {
  local url="$1" label="$2" share="${RELEASE%/*}" tree
  [[ "$(grep -v 'releases/latest' "$LOG")" == "$url" ]] || fail "$label: fetched $(cat "$LOG"), not only $url"
  cmp -s "$ROOT/lib/shep.sh" "$RELEASE/lib/shep.sh" || fail "$label: the archive is not unpacked in $RELEASE"
  tree="$(readlink "$RELEASE")" || fail "$label: $RELEASE is not a link"
  tree="${tree##*/}"
  [[ "$tree" == .release-?????? && ! -L "$share/$tree" && "$RELEASE" -ef "$share/$tree" ]] \
    || fail "$label: $RELEASE does not name a private release folder"
  [[ "$(LC_ALL=C ls -A "$share")" == "$tree"$'\n'release ]] \
    || fail "$label: more than the release tree is left: $(ls -A "$share")"
}

# install.sh with the line the Worker pins, so a test does not depend on another.
pinned_install() {
  sed 's/^BERCAIL_RELEASE=""$/BERCAIL_RELEASE="v9.8.0"/' "$ROOT/install.sh" >"$BATS_TEST_TMPDIR/pinned.sh"
  grep -q '^BERCAIL_RELEASE="v9.8.0"$' "$BATS_TEST_TMPDIR/pinned.sh" \
    || fail "install.sh has no BERCAIL_RELEASE=\"\" line for the Worker to pin"
}

# The download half of `bercail update` on a curl install, from the installed lib.
remote_update() {
  : >"$LOG"
  # shellcheck disable=SC2016
  bash -c 'source "$1/lib/common.sh"; fetch_release_tree' _ "$ROOT" >"$OUT" 2>&1
}

# This checkout committed in a repo of its own, with message $1, and its archives
# as git archive writes them, build-id filled in from .gitattributes: GitHub's
# source archive of any ref (tree.tar.gz) and the release's bercail.tar.gz
# (asset.tar.gz). Prints the commit.
archive_commit() {
  local repo="$BATS_TEST_TMPDIR/repo" stage="$BATS_TEST_TMPDIR/asset-stage"
  if [[ ! -d "$repo/.git" ]]; then
    mkdir -p "$repo"
    tar -xzf "$BATS_TEST_TMPDIR/tree.tar.gz" -C "$repo" --strip-components=1
    git -C "$repo" init -q
    git -C "$repo" add -A
  fi
  git -C "$repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m "$1"
  git -C "$repo" archive --prefix=bercail-9.9.0/ -o "$BATS_TEST_TMPDIR/tree.tar.gz" HEAD
  if [[ $1 != release ]]; then git -C "$repo" rev-parse HEAD; return; fi
  mkdir -p "$stage/libexec"
  git -C "$repo" archive HEAD | tar -x -C "$stage"
  : >"$stage/.bercail-package"
  (cd "$ROOT" && node_modules/.bin/vp pack src/main.ts --no-config -f esm --platform node -d "$BATS_TEST_TMPDIR/pack") >/dev/null 2>&1 || return 1
  cp "$BATS_TEST_TMPDIR/pack/main.mjs" "$stage/libexec/bercail.mjs"
  (cd "$stage" && ls -A | tar -czf "$BATS_TEST_TMPDIR/asset.tar.gz" -T -)
  git -C "$repo" rev-parse HEAD
}

@test "piped install.sh unpacks the latest release's archive and loads its libs from it" {
  LATEST_TAG=v9.9.0 piped_install || fail "unpinned install: $(cat "$OUT")"
  grep -q '^Install (curl' "$OUT" || fail "install.sh did not load its libs: $(cat "$OUT")"
  grep -qxF "bercail: installing from $ASSET/v9.9.0/bercail.tar.gz" "$OUT" || fail "no source line: $(cat "$OUT")"
  expect_tree_from "$ASSET/v9.9.0/bercail.tar.gz" "unpinned"
  [[ -f "$RELEASE/libexec/bercail.mjs" ]] || fail "install: no compiled bercail in $(ls -A "$RELEASE")"
  [[ ! -e "$RELEASE/.bercail-package" ]] || fail "install: the release tree still says mise or packslip owns the command"
}

@test "a curl update to a pinned release brings the bundle without handing the command to mise" {
  BERCAIL_REF=v9.9.0 remote_update || fail "update: $(cat "$OUT")"
  expect_tree_from "$ASSET/v9.9.0/bercail.tar.gz" "update BERCAIL_REF=v9.9.0"
  [[ -f "$RELEASE/libexec/bercail.mjs" && ! -e "$RELEASE/.bercail-package" ]] || fail "update: $(ls -A "$RELEASE")"
}

@test "install.sh pinned by bercail.dev reads only its own tag" {
  pinned_install
  LATEST_TAG=v9.9.0 piped_install "$BATS_TEST_TMPDIR/pinned.sh" || fail "pinned install: $(cat "$OUT")"
  expect_tree_from "$ASSET/v9.8.0/bercail.tar.gz" "pinned"
  if grep -q 'releases/latest' "$LOG"; then
    fail "a pinned install.sh looked the release up again: $(cat "$LOG")"
  fi
}

@test "BERCAIL_REF and BERCAIL_ARCHIVE_URL override the release for development" {
  pinned_install
  LATEST_TAG=v9.9.0 BERCAIL_REF=master piped_install "$BATS_TEST_TMPDIR/pinned.sh" \
    || fail "BERCAIL_REF: $(cat "$OUT")"
  expect_tree_from "$ARCHIVE/master.tar.gz" "BERCAIL_REF=master"
  BERCAIL_ARCHIVE_URL=https://mirror.test/bercail.tar.gz piped_install || fail "BERCAIL_ARCHIVE_URL: $(cat "$OUT")"
  expect_tree_from "https://mirror.test/bercail.tar.gz" "BERCAIL_ARCHIVE_URL"
}

@test "a supported bash can install an older archive without a runtime helper" {
  git -C "$ROOT" rev-parse -q --verify refs/tags/v0.21.0 >/dev/null || fail "release tag v0.21.0 is missing: git -C $ROOT fetch --tags"
  git -C "$ROOT" archive --prefix=bercail-legacy/ -o "$BATS_TEST_TMPDIR/tree.tar.gz" v0.21.0
  BERCAIL_ARCHIVE_URL=https://mirror.test/bercail.tar.gz piped_install || fail "legacy archive: $(cat "$OUT")"
  grep -q '^Install (curl' "$OUT" || fail "no installer help: $(cat "$OUT")"
  [[ ! -f "$RELEASE/lib/bash-runtime.sh" ]] || fail "not the legacy fixture"
  grep -qx 'BERCAIL_VERSION="0.21.0"' "$RELEASE/lib/common.sh" || fail "not the legacy version"
  [[ "$(cat "$LOG")" == https://mirror.test/bercail.tar.gz ]] || fail "fetched $(cat "$LOG")"
}

# Branches here are named like v018-post-pi16: only vX.Y.Z is a release with an asset.
@test "a branch whose name starts with v installs and updates from its source archive, not a release" {
  BERCAIL_REF=v018-post-pi16 piped_install || fail "install: $(cat "$OUT")"
  expect_tree_from "$ARCHIVE/v018-post-pi16.tar.gz" "install BERCAIL_REF=v018-post-pi16"
  BERCAIL_REF=v018-post-pi16 remote_update || fail "update: $(cat "$OUT")"
  expect_tree_from "$ARCHIVE/v018-post-pi16.tar.gz" "update BERCAIL_REF=v018-post-pi16"
}

@test "no release found stops the install instead of reading master" {
  if LATEST_TAG="" piped_install; then fail "install went on without a release: $(cat "$OUT")"; fi
  grep -q 'BERCAIL_REF=<tag>' "$OUT" || fail "the error should name the override: $(cat "$OUT")"
  if grep -v 'releases/latest' "$LOG"; then fail "fetched an archive without a release"; fi
}

@test "a download that ends early stops the install and leaves no tree" {
  if LATEST_TAG=v9.9.0 BROKEN_ARCHIVE=1 piped_install; then fail "install went on: $(cat "$OUT")"; fi
  grep -q "could not download bercail from $ASSET/v9.9.0/bercail.tar.gz" "$OUT" || fail "no word on the download: $(cat "$OUT")"
  [[ -z "$(ls -A "$HOME/.local/share/bercail")" ]] || fail "left behind: $(ls -A "$HOME/.local/share/bercail")"
}

@test "install.sh refuses v0.14.0's archive, which it cannot install, and names that tag's own install.sh" {
  git -C "$ROOT" rev-parse -q --verify refs/tags/v0.14.0 >/dev/null || fail "release tag v0.14.0 is missing: git -C $ROOT fetch --tags"
  git -C "$ROOT" archive -o "$BATS_TEST_TMPDIR/asset.tar.gz" v0.14.0
  if BERCAIL_REF=v0.14.0 piped_install; then fail "install went on with v0.14.0: $(cat "$OUT")"; fi
  grep -qF 'raw.githubusercontent.com/simoncrypta/bercail/<tag>/install.sh' "$OUT" || fail "no way out named: $(cat "$OUT")"
  [[ -z "$(ls -A "$HOME/.local/share/bercail")" ]] || fail "left behind: $(ls -A "$HOME/.local/share/bercail")"
}

@test "bercail update on a curl install unpacks the latest release over the last one" {
  mkdir -p "$RELEASE/lib"
  : >"$RELEASE/lib/describe.sh"
  LATEST_TAG=v9.9.0 remote_update || fail "update: $(cat "$OUT")"
  expect_tree_from "$ASSET/v9.9.0/bercail.tar.gz" "update"
  [[ "$(grep -c 'releases/latest' "$LOG")" == 1 ]] || fail "update should look the release up once: $(cat "$LOG")"
  [[ ! -e "$RELEASE/lib/describe.sh" ]] || fail "the update kept the retired describe.sh"
  local previous
  previous="$(cd -P "$RELEASE" && pwd)"
  LATEST_TAG=v9.9.0 BERCAIL_REF=master remote_update || fail "update BERCAIL_REF: $(cat "$OUT")"
  expect_tree_from "$ARCHIVE/master.tar.gz" "update BERCAIL_REF=master"
  [[ ! -e "$previous" ]] || fail "the previous download is still at $previous"
}

@test "no release found, or a download that ends early, stops bercail update and keeps the tree it had" {
  mkdir -p "$RELEASE"
  : >"$RELEASE/the-last-release"
  if LATEST_TAG="" remote_update; then fail "update went on without a release: $(cat "$OUT")"; fi
  grep -q 'BERCAIL_REF=<tag>' "$OUT" || fail "update error should name the override: $(cat "$OUT")"
  if grep -v 'releases/latest' "$LOG"; then fail "update fetched an archive without a release"; fi
  if LATEST_TAG=v9.9.0 BROKEN_ARCHIVE=1 remote_update; then fail "update went on with half an archive: $(cat "$OUT")"; fi
  grep -q 'could not download bercail' "$OUT" || fail "no word on the download: $(cat "$OUT")"
  [[ "$(ls -A "$RELEASE")" == the-last-release ]] || fail "the tree it had is gone: $(ls -A "$RELEASE")"
  [[ "$(ls -A "$HOME/.local/share/bercail")" == release ]] || fail "left behind: $(ls -A "$HOME/.local/share/bercail")"
}

fake_herdr() {
  printf '#!/bin/sh\nexit 0\n' >"$BATS_TEST_TMPDIR/bin/herdr-app"
  printf '#!/bin/sh\nexit 0\n' >"$BATS_TEST_TMPDIR/bin/hc"
  chmod +x "$BATS_TEST_TMPDIR/bin/herdr-app" "$BATS_TEST_TMPDIR/bin/hc"
}

# Run B between A's lib copy and its copy of the helpers from skills/. Both
# archives have an unknown build-id. B's update stops before taking lib.lock.
overlap_update() {
  local share="${RELEASE%/*}" asset="$BATS_TEST_TMPDIR/asset" helper=skills/handoff/scripts/git-backend.sh
  fake_herdr
  BERCAIL_REF=master bash -s -- --yes --client box <"$ROOT/install.sh" >"$OUT" 2>&1 || fail "install: $(cat "$OUT")"
  echo '# before update' >>"$share/lib/git-backend.sh"
  echo '# release B' >>"$asset/$helper"
  printf '#!/bin/sh\necho "update B ran"\n' >"$asset/bin/bercail"
  (cd "$asset" && ls -A | tar -czf "$BATS_TEST_TMPDIR/asset.tar.gz" -T -)
  cat >"$BATS_TEST_TMPDIR/bin/cp" <<'EOF'
#!/usr/bin/env bash
set -e
command -p cp "$@"
if [[ $1 == -R && $2 == */lib/. ]]; then
  export BERCAIL_REF=v9.9.0
  if [[ $PEER == update ]]; then
    "$HOME/.local/bin/bercail" update
  else
    bash -s -- --help <"$ROOT/install.sh"
  fi
fi
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/cp"
  : >"$LOG"
  PEER="$1" BERCAIL_REF=master "$HOME/.local/bin/bercail" update >"$OUT" 2>&1 || fail "update: $(cat "$OUT")"
  [[ "$(cat "$LOG")" == "$ARCHIVE/master.tar.gz"$'\n'"$ASSET/v9.9.0/bercail.tar.gz" ]] || fail "downloads: $(cat "$LOG")"
  grep -qF "$2" "$OUT" || fail "peer did not run: $(cat "$OUT")"
  cmp "$asset/$helper" "$RELEASE/$helper" || fail "peer did not publish B"
  [[ "$(<"$share/lib/build-id")" == unknown ]]
  cmp "$ROOT/$helper" "$share/lib/git-backend.sh" || fail "update A did not deploy A's helper"
  [[ ! -e "$share/source-path" ]] || fail "curl update recorded a clone: $(cat "$share/source-path")"
}

@test "a second installed update during the lib copy cannot change the first update's source" {
  overlap_update update 'update B ran'
}

@test "a piped install during the lib copy cannot change the first update's source" {
  overlap_update install 'Install (curl'
}

@test "a curl install and its update each record the commit their archive was built from" {
  fake_herdr
  need_compiled
  local sha
  sha="$(archive_commit release)"
  LATEST_TAG=v9.9.0 bash -s -- --yes --client box <"$ROOT/install.sh" >"$OUT" 2>&1 || fail "install: $(cat "$OUT")"
  [[ "$("$HOME/.local/bin/bercail" help | sed -n 2p)" == "Build: $sha" ]] \
    || fail "install from the release: $("$HOME/.local/bin/bercail" help | sed -n 1,2p)"
  sha="$(archive_commit trunk)"
  BERCAIL_REF=master "$HOME/.local/bin/bercail" update >"$OUT" 2>&1 || fail "update: $(cat "$OUT")"
  grep -qxF "download: $ARCHIVE/master.tar.gz" <(sed 's/^→ //' "$OUT") || fail "not the source archive: $(cat "$OUT")"
  # A source archive has no compiled help, but still records its build.
  [[ "$(<"$HOME/.local/share/bercail/lib/build-id")" == "$sha" ]] || fail "wrong build after update"
  run "$HOME/.local/bin/bercail" help
  [[ "$status" == 1 && "$output" != *$'\n'* ]] || fail "$status: $output"
}
