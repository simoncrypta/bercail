# shellcheck shell=bash
# shellcheck disable=SC2034 # DRY_RUN and friends are read by the sourced libs and cases.
# shellcheck disable=SC2329 # stubs replace lib functions the libs call.

statechart_setup() {
  BIN="$BATS_TEST_TMPDIR/bin"
  CONFIG="$HOME/.config/bercail/config.toml"
  ENV_FILE="$HOME/.local/share/bercail/statechart.env"
  STATECHART_DIR="$HOME/.local/share/bercail/statechart"
  CLI="$STATECHART_DIR/node_modules/tla-ts/dist/cli.js"
  mkdir -p "${CONFIG%/*}" "${ENV_FILE%/*}"
  # The only commands the functions under test may find: no system npm.
  SYS="$BATS_TEST_TMPDIR/sys"
  mkdir -p "$SYS"
  for cmd in bash sh sed head dirname mkdir awk jq rm cat cp cmp mv readlink tail chmod; do
    ln -s "$(command -v "$cmd")" "$SYS/$cmd"
  done
  # npm: logs each call; ci makes the CLI the lockfile would install.
  cat >"$BIN/npm" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/npm.log"
[ "$1" = ci ] || exit 1
if [ -n "${NPM_FAIL:-}" ]; then
  echo "npm error code E404 tla-ts not found" >&2
  exit 1
fi
prefix=""
while [ $# -gt 0 ]; do
  [ "$1" = --prefix ] && prefix=$2
  shift
done
mkdir -p "$prefix/node_modules/tla-ts/dist" && : >"$prefix/node_modules/tla-ts/dist/cli.js"
printf '{"version": "0.0.10"}\n' >"$prefix/node_modules/tla-ts/package.json"
if [ -n "${NPM_FAIL_AFTER:-}" ]; then
  echo "npm error code EINTEGRITY fflate" >&2
  exit 1
fi
SH
  chmod +x "$BIN/npm"
}

# bercail's libs, for the tests of its functions. lib/common.sh's run() replaces
# bats' run, so those tests capture output themselves.
libs() {
  local lib
  for lib in common detect deps config skills; do
    # shellcheck disable=SC1090
    source "$ROOT/lib/$lib.sh"
  done
  info() { :; }
  export INSTALL_SRC="$ROOT"
  DRY_RUN=0
}

statechart_on() {
  printf '[bstack]\nstatechart = true\n' >"$CONFIG"
}

# mise: logs each call; install unpacks a Lean (bin/lean, bin/lake) where
# where then finds it.
mise_stub() {
  LEAN="$BATS_TEST_TMPDIR/mise/lean"
  cat >"$BIN/mise" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/mise.log"
root="$BATS_TEST_TMPDIR/mise/lean"
case "$1" in
  where)
    [ -x "$root/bin/lean" ] || { echo "mise ERROR $2 not installed" >&2; exit 1; }
    echo "$root"
    ;;
  install)
    [ -z "${MISE_FAIL:-}" ] || { echo "mise ERROR HTTP 404 lean-4.34.1-linux.zip" >&2; exit 1; }
    mkdir -p "$root/bin" && printf '#!/bin/sh\n' >"$root/bin/lean" && cp "$root/bin/lean" "$root/bin/lake"
    chmod +x "$root/bin/lean" "$root/bin/lake"
    ;;
  *) exit 1 ;;
esac
SH
  chmod +x "$BIN/mise"
}
