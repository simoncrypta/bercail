#!/bin/sh
# Build a private GNU Bash on each macOS architecture, without Homebrew libraries.
#   sh packaging/build-bash.sh OUT
# Ship the exact source and build recipe alongside the signed binary (GPLv3).
# POSIX sh: the runner's /bin/bash is 3.2.
set -eu

url=https://git.savannah.gnu.org/git/bash.git
# bash-5.3 patch 20. Fetched by its full hash, which git checks the objects against.
commit=9c465866b7d849378369ef700cbe2965aa9691e3
# Bash's own readline and termcap, the system's ncurses and iconv; no gettext.
flags='--without-bash-malloc --disable-nls'
export MACOSX_DEPLOYMENT_TARGET=11.0

die() { printf 'packaging/build-bash.sh: %s\n' "$*" >&2; exit 1; }

[ "$#" -eq 1 ] || die 'usage: sh packaging/build-bash.sh OUT'
[ "$(uname -s)" = Darwin ] || die 'builds the macOS bash, so it runs on macOS'
case "$(uname -m)" in
  arm64) target=darwin-arm64 arch=arm64 ;;
  x86_64) target=darwin-x64 arch=x86_64 ;;
  *) die "no bercail target for $(uname -m)" ;;
esac
# Apple's compiler and tools only: nothing from Homebrew or MacPorts gets in.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CPATH C_INCLUDE_PATH LIBRARY_PATH CPPFLAGS CFLAGS LDFLAGS PKG_CONFIG_PATH
mkdir -p "$1"
out="$(cd "$1" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git init -q "$work/git"
git -C "$work/git" fetch -q --depth 1 "$url" "$commit"
git -C "$work/git" archive --format=tar --prefix=bash/ "$commit" >"$out/source.tar"
# Built from the archive it ships, not from the checkout.
tar -xf "$out/source.tar" -C "$work"
cd "$work/bash"
# shellcheck disable=SC2086 # one word per flag
./configure $flags >"$work/configure.log" 2>&1 || { tail -n 50 "$work/configure.log" >&2; die 'configure failed'; }
make -j "$(sysctl -n hw.ncpu)" >"$work/make.log" 2>&1 || { tail -n 50 "$work/make.log" >&2; die 'make failed'; }

[ "$(lipo -archs bash)" = "$arch" ] || die "built $(lipo -archs bash), not $arch"
# Every library it loads must come with macOS.
load_commands="$(otool -L bash)" || die "could not inspect bash's linked libraries"
libs="$(printf '%s\n' "$load_commands" | awk 'NR > 1 {print $1}')"
[ -n "$libs" ] || die "no linked libraries reported for bash"
for lib in $libs; do
  case "$lib" in
    /usr/lib/*|/System/Library/*) ;;
    *) die "bash links $lib, which macOS does not ship" ;;
  esac
done
# What bercail's shell code needs: 4.4+, associative arrays, [[ -v ]], mapfile, compgen.
./bash -c '((BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4))) &&
  declare -A seen=([a]=1) && [[ -v seen[a] ]] && mapfile -t -d "" lines < <(printf "1\0002\000") &&
  ((${#lines[@]} == 2)) && compgen -e | grep -qx PATH' || die "the built bash cannot run bercail"
codesign --force --sign - bash
codesign --verify --strict --verbose=2 bash

mkdir -p "$out/$target/bin"
cp bash "$out/$target/bin/bash"
chmod 0755 "$out/$target/bin/bash"
{
  printf 'GNU bash %s for %s, built by packaging/build-bash.sh\n' "$(./bash -c 'echo "$BASH_VERSION"')" "$target"
  printf 'source: %s commit %s\nconfigure: %s\nMACOSX_DEPLOYMENT_TARGET=%s\n' "$url" "$commit" "$flags" "$MACOSX_DEPLOYMENT_TARGET"
  sw_vers
  printf 'SDK %s\n' "$(xcrun --show-sdk-version)"
  cc --version
  printf 'links:\n%s\n' "$libs"
  shasum -a 256 bash
} >"$out/build-$target.txt"
cat >"$out/README" <<EOF
GNU Bash for bercail on macOS

macOS ships bash 3.2 as /bin/bash; bercail needs 4.4 or later, so its macOS
archives carry GNU Bash, built unmodified from the source in source.tar.xz:
$url, commit $commit (bash-5.3 patch 20).
Bash is free software under the GNU General Public License, version 3 or later
(COPYING). build-bash.sh is the script that built it; build-darwin-*.txt names
the Mac, SDK and compiler of each build.

To rebuild it on a Mac with Apple's command line tools:

  tar -xf source.tar.xz
  cd bash
  MACOSX_DEPLOYMENT_TARGET=$MACOSX_DEPLOYMENT_TARGET ./configure $flags
  make
  codesign --force --sign - bash
EOF
