#!/usr/bin/env bats
# bats file_tags=smoke
# A deploy puts the compiled bercail beside the installed lib/, and the
# installed run_compiled runs it: a release's libexec/ as it is, else a bundle
# of a clone's src/. Each source tree here is a stand-in, vp and the compiled
# bercails too; each prints which one ran.

setup() {
  load test_helper
  isolate
  need node
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  # common.sh's run (dry-run aware) replaces bats' own: no `run` below.
  export INSTALL_SRC="$BATS_TEST_TMPDIR/src"
  DEST="$BERCAIL_SHARE_DIR/libexec"
  mkdir -p "$INSTALL_SRC/lib" "$INSTALL_SRC/skills/handoff/scripts"
  cp "$ROOT/lib/common.sh" "$INSTALL_SRC/lib/"
  touch "$INSTALL_SRC/skills/handoff/scripts/"{git-backend,pi-log,toml}.sh
}

# What the installed CLI runs for `bercail version`.
installed() {
  (source "$BERCAIL_SHARE_DIR/lib/common.sh" && run_compiled version) 2>&1
}

# An earlier install's compiled bercail, a host release's binary.
old_binary() {
  mkdir -p "$DEST"
  printf '#!/bin/sh\necho old binary\n' >"$DEST/bercail"
  chmod +x "$DEST/bercail"
}

# A clone with a fake vp. VP_EXTERNAL leaves a missing import in the bundle,
# as vp does with stale node_modules. VP_FAILS simulates a pack error.
clone() {
  mkdir -p "$INSTALL_SRC/src" "$INSTALL_SRC/node_modules/.bin"
  : >"$INSTALL_SRC/src/main.ts"
  echo '{"packages":{"node_modules/effect":{"version":"4.2.2"}}}' >"$INSTALL_SRC/package-lock.json"
  cp "$INSTALL_SRC/package-lock.json" "$INSTALL_SRC/node_modules/.package-lock.json"
  cat >"$INSTALL_SRC/node_modules/.bin/vp" <<'EOF'
#!/bin/sh
[ "$1" = pack ] && touch "$INSTALL_SRC/packed"
[ -z "$VP_FAILS" ] || { echo "vp: src/main.ts: syntax error" >&2; exit 1; }
while [ $# -gt 0 ]; do [ "$1" = -d ] && out=$2; shift; done
[ -z "$VP_EXTERNAL" ] || echo 'import "@bercail-test/missing";' >"$out/main.mjs"
echo 'console.log("bundle of the clone", process.argv[2])' >>"$out/main.mjs"
EOF
  chmod +x "$INSTALL_SRC/node_modules/.bin/vp"
}

@test "a portable release's bundle runs, not the binary an earlier install left" {
  old_binary
  mkdir -p "$INSTALL_SRC/libexec"
  echo 'console.log("release bundle", process.argv[2])' >"$INSTALL_SRC/libexec/bercail.mjs"
  deploy_lib >/dev/null
  [[ "$(installed)" == "release bundle version" ]] || fail "$(installed)"
}

@test "a clone's src/ is bundled, and runs, not the binary an earlier install left" {
  old_binary
  clone
  deploy_lib >/dev/null
  [[ "$(installed)" == "bundle of the clone version" ]] || fail "$(installed)"
}

@test "a clone with stale node_modules skips vp pack, leaves no compiled bercail and says npm ci" {
  old_binary
  echo 'console.log("old bundle")' >"$DEST/bercail.mjs"
  clone
  echo '{"packages":{"node_modules/effect":{"version":"4.2.0"}}}' >"$INSTALL_SRC/node_modules/.package-lock.json"
  out="$(deploy_lib 2>&1 >/dev/null)" || fail "$out"
  [[ ! -e "$INSTALL_SRC/packed" ]] || fail "vp pack ran with stale node_modules"
  [[ ! -e "$DEST/bercail" && ! -e "$DEST/bercail.mjs" ]] || fail "a compiled bercail was left behind"
  [[ "$out" == *"warning:"*"$INSTALL_SRC"*"run npm ci"* ]] || fail "$out"
  [[ "$out" == *"effect"*"4.2.0"*"4.2.2"* ]] || fail "$out"
}

@test "without jq the clone cannot be checked and asks for jq, not npm ci" {
  clone
  tool_path "$BATS_TEST_TMPDIR/tools" bash dirname node rm touch mktemp find mkdir cp chmod mv
  out="$(PATH="$BATS_TEST_TMPDIR/tools" deploy_compiled 2>&1)" || fail "$out"
  [[ "$out" == *"install jq"* && "$out" != *"npm ci"* && ! -e "$INSTALL_SRC/packed" ]] || fail "$out"
}

@test "a missing npm lock stops a clone bundle but not its dry run" {
  old_binary
  clone
  rm -f "$INSTALL_SRC/node_modules/.package-lock.json"
  out="$(DRY_RUN=1 deploy_compiled 2>&1)" || fail "$out"
  [[ "$out" == *"would bundle"* && "$out" != *"npm ci"* ]] || fail "$out"
  [[ -x "$DEST/bercail" && ! -e "$INSTALL_SRC/packed" ]] || fail "$out"
  out="$(deploy_compiled 2>&1)" || fail "$out"
  [[ "$out" == *"node_modules/.package-lock.json"*"npm ci"* ]] || fail "$out"
  [[ ! -e "$DEST/bercail" && ! -e "$INSTALL_SRC/packed" ]] || fail "$out"
}

@test "a tree with no compiled bercail and no npm ci leaves none, and says how to get one" {
  old_binary
  out="$(deploy_lib 2>&1 >/dev/null)" || fail "$out"
  [[ "$out" == *"npm ci in $INSTALL_SRC, then install again"* ]] || fail "$out"
  [[ "$(installed)" == *"bercail version needs the compiled bercail"* ]] || fail "$(installed)"
}

@test "a curl install's release tree with no compiled bercail leaves none, and says bercail update gets one" {
  old_binary
  mkdir -p "$BERCAIL_RELEASE_DIR"
  cp -R "$INSTALL_SRC/lib" "$INSTALL_SRC/skills" "$BERCAIL_RELEASE_DIR/"
  out="$(INSTALL_SRC="$BERCAIL_RELEASE_DIR" deploy_lib 2>&1 >/dev/null)" || fail "$out"
  [[ "$out" == *"run bercail update again without BERCAIL_REF or BERCAIL_ARCHIVE_URL, which downloads the latest release's bercail.tar.gz"* ]] || fail "$out"
  [[ "$(installed)" == *"bercail version needs the compiled bercail"* ]] || fail "$(installed)"
}

@test "a bundle that fails to build leaves none, and shows why" {
  old_binary
  clone
  out="$(VP_FAILS=1 deploy_lib 2>&1 >/dev/null)" || fail "$out"
  [[ "$out" == *"could not bundle"*"syntax error"* ]] || fail "$out"
  [[ "$(installed)" == *"bercail version needs the compiled bercail"* ]] || fail "$(installed)"
}

@test "a bundle that cannot load a dependency leaves none, and says npm ci" {
  old_binary
  echo 'console.log("old bundle")' >"$DEST/bercail.mjs"
  clone
  out="$(VP_EXTERNAL=1 deploy_lib 2>&1 >/dev/null)" || fail "$out"
  [[ ! -e "$DEST/bercail.mjs" ]] || fail "a compiled bundle was left behind"
  [[ "$out" == *"warning: could not bundle"*"npm ci in $INSTALL_SRC, then install again"* ]] || fail "$out"
  [[ "$out" == *"Cannot find package '@bercail-test/missing'"* ]] || fail "$out"
  [[ "$(installed)" == *"bercail version needs the compiled bercail"* ]] || fail "$(installed)"
}

@test "deploying the same release again keeps its bundle, with a find that has no -printf (BSD)" {
  mkdir -p "$INSTALL_SRC/libexec"
  echo 'console.log("release bundle", process.argv[2])' >"$INSTALL_SRC/libexec/bercail.mjs"
  printf '#!/bin/sh\nfor a; do [ "$a" = -printf ] && { echo "find: -printf: unknown primary" >&2; exit 1; }; done\nexec %s "$@"\n' \
    "$(command -v find)" >"$BATS_TEST_TMPDIR/bin/find"
  chmod +x "$BATS_TEST_TMPDIR/bin/find"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" deploy_lib >/dev/null
  before="$(stat -c %i "$DEST/bercail.mjs")"
  out="$(PATH="$BATS_TEST_TMPDIR/bin:$PATH" deploy_lib 2>&1)" || fail "$out"
  [[ "$out" != *"unknown primary"* ]] || fail "$out"
  [[ "$(stat -c %i "$DEST/bercail.mjs")" == "$before" ]] || fail "the bundle was removed and copied again"
  [[ "$(installed)" == "release bundle version" ]] || fail "$(installed)"
}

@test "a release libexec/ that cannot be listed fails the deploy and keeps the bundle that runs now" {
  mkdir -p "$INSTALL_SRC/libexec" "$DEST"
  echo 'console.log("release bundle", process.argv[2])' >"$INSTALL_SRC/libexec/bercail.mjs"
  echo 'console.log("installed bundle", process.argv[2])' >"$DEST/bercail.mjs"
  mkdir -p "$BERCAIL_SHARE_DIR/lib" && cp "$ROOT/lib/common.sh" "$BERCAIL_SHARE_DIR/lib/"
  printf '#!/bin/sh\necho "find: .: Permission denied" >&2\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/find"
  chmod +x "$BATS_TEST_TMPDIR/bin/find"
  out="$(PATH="$BATS_TEST_TMPDIR/bin:$PATH" deploy_compiled 2>&1)" && fail "the deploy went on: $out"
  [[ "$out" == *"cannot list $INSTALL_SRC/libexec"* ]] || fail "$out"
  [[ "$(installed)" == "installed bundle version" ]] || fail "$(installed)"
}
