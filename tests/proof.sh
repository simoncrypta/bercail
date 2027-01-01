#!/bin/sh
# Start in sh: a noninteractive Bash would already have read BASH_ENV.
set -eu
if [ -n "${BASH_ENV:-}" ]; then
  echo 'proof.sh: BASH_ENV can put shims ahead of fakes. Run env -u BASH_ENV tests/proof.sh ...' >&2
  exit 1
fi
if [ "$#" -lt 4 ] || [ "$2" = -- ]; then
  echo 'usage: tests/proof.sh DIR FAKE... -- CMD [ARGS...]' >&2
  exit 2
fi
box=$1
shift
here=$(dirname "$0")
# shellcheck source=tests/tool_path.sh
. "$here/tool_path.sh"
# Prepare only the launcher tools before HOME moves. The proof can bring
# extra tools in DIR/bin, but none of them should run during sandbox setup.
case ${TMPDIR:-} in
  '' | *:* | [!/]*) echo 'proof.sh: set TMPDIR to an absolute path without colons' >&2; exit 1 ;;
esac
tools=$(mktemp -d "$TMPDIR/proof.XXXXXXXX")
trap 'rm -rf "$tools"' EXIT
tool_path "$tools" bash sh dirname mkdir chmod find grep

env -i HOME="$HOME" PATH="$tools" "$here/../bin/bercail" sandbox "$box" -- bash -c '
  bin=${HOME%/*}/bin
  if [[ -L $bin || $bin == *:* ]]; then
    echo "proof.sh: use a plain bin directory without colons: $bin" >&2
    exit 1
  fi
  export PATH="$bin:$PATH"
  while (($#)) && [[ $1 != -- ]]; do
    fake=$bin/$1
    if [[ $1 == */* || ! -f $fake || ! -x $fake || -L $fake || $(command -v -- "$1") != "$fake" ]]; then
      echo "proof.sh: $1 must resolve to an executable fake at $fake" >&2
      exit 1
    fi
    shift
  done
  if (($# < 2)); then
    echo "usage: tests/proof.sh DIR FAKE... -- CMD [ARGS...]" >&2
    exit 2
  fi
  shift
  # A nested scratch sweep must not fall back to the shared roots after env -i.
  export BERCAIL_SCRATCH_ROOT=$TMPDIR BERCAIL_TMP_ROOT=$TMPDIR/tmp BERCAIL_PROOF_DIR=$XDG_RUNTIME_DIR
  exec -- "$@"
' proof "$@"
