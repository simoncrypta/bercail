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

# This checkout's wrapper, java shim and pi-chart beside a stand-in for upstream's
# command, which records its environment and, given --out, writes CHART there as chart.mmd.
wrapper() {
  # As in a checkout, so $BIN is the bin/ it looks in for bercail.
  W="$BATS_TEST_TMPDIR/skills/statechart/scripts"
  mkdir -p "$W"
  cat >"$BIN/bercail" <<'SH'
#!/bin/sh
[ "$2" != --help ] || exit "${NO_HEAVY:-0}"
[ "$1" != version ] || exit "${NO_COMPILED:-0}"
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/bercail.log"
while [ "$1" != -- ]; do shift; done
shift
"$@"
SH
  chmod +x "$BIN/bercail"
  cp "$ROOT/skills/statechart/scripts/statechart-bstack" "$ROOT/skills/statechart/scripts/tla-ts-java" \
    "$ROOT/skills/statechart/scripts/pi-chart.mjs" "$W/"
  cat >"$W/statechart" <<'SH'
#!/bin/sh
printf 'TLA2TOOLS=%s JAVA=%s TLA_TS=%s\n' "${TLA2TOOLS:-}" "${JAVA:-}" "${TLA_TS:-}" >"$BATS_TEST_TMPDIR/upstream.env"
printf 'LEAN_SYSROOT=%s %s\n' "${LEAN_SYSROOT:-}" "$*" >"$BATS_TEST_TMPDIR/upstream.lean"
[ -z "${UPSTREAM_SLEEP:-}" ] || sleep "$UPSTREAM_SLEEP"
out=""
while [ $# -gt 0 ]; do
  case "$1" in --out) out=$2 ;; --out=*) out=${1#--out=} ;; esac
  shift
done
if [ -n "$out" ] && [ -n "${CHART:-}" ]; then mkdir -p "$out" && cp "$CHART" "$out/chart.mmd"; fi
exit "${UPSTREAM_EXIT:-0}"
SH
  chmod +x "$W/statechart"
}

# A tla-ts CLI (cli.js), and a TLC jar and java for the reference runs.
tools() {
  TLA_TS="$BATS_TEST_TMPDIR/cli.js"
  : >"$TLA_TS"
  : >"$BATS_TEST_TMPDIR/tla2tools.jar"
  printf '#!/bin/sh\n' >"$BIN/java"
  chmod +x "$BIN/java"
}

# A Lean toolchain: bin/lean and bin/lake.
lean_root() {
  LEAN="$BATS_TEST_TMPDIR/lean-4.34.1"
  mkdir -p "$LEAN/bin"
  printf '#!/bin/sh\n' >"$LEAN/bin/lean"
  cp "$LEAN/bin/lean" "$LEAN/bin/lake"
  chmod +x "$LEAN/bin/lean" "$LEAN/bin/lake"
}

# A chart.mmd as upstream writes it, with N states in a row, the first two on the
# path to the Rule bug and the last one breaking it.
chart_of() {
  local n="$1" i
  {
    printf 'stateDiagram-v2\n  direction LR\n  state "Legend" as legend {\n    lg0: Breaks Rule\n    lg1: Path to the Rule bug\n  }\n'
    printf '  class lg0 breaks\n  class lg1 bugPath\n'
    for ((i = 0; i < n; i++)); do printf '  s%d: state #34;%d#34;\n' "$i" "$i"; done
    printf '  [*] --> s0\n'
    for ((i = 1; i < n; i++)); do printf '  s%d --> s%d: step %d\n' "$((i - 1))" "$i" "$i"; done
    printf '  classDef breaks fill:#ffecee\n  class s%d breaks\n  class s1 bugPath\n  class s0 bugPath\n' "$((n - 1))"
  } >"$BATS_TEST_TMPDIR/chart.mmd"
}
