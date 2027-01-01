#!/bin/sh
# Build a private GNU Bash on each macOS architecture, without Homebrew libraries.
#   sh packaging/build-bash.sh OUT
# Ship the exact source and build recipe alongside the signed binary (GPLv3).
# POSIX sh: the runner's /bin/bash is 3.2.
set -eu

# The GNU Bash it builds, <release>.<patch level> as BASH_VERSION reads; sums
# below pin that release and each of its patches (lib/deps.json tracks it).
version=5.3.20
release=${version%.*}
level=${version##*.}
prefix=bash$(printf '%s' "$release" | tr -d .)
# GNU's server, then its mirror redirector: static files, safe from either
# because each must match its SHA-256 below.
mirrors='https://ftp.gnu.org/gnu/bash https://ftpmirror.gnu.org/bash'
# The release and its official patches, in the order they apply.
sums='0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba  bash-5.3.tar.gz
1f608434364af86b9b45c8b0ea3fb3b165fb830d27697e6cdfc7ac17dee3287f  bash53-001
e385548a00130765ec7938a56fbdca52447ab41fabc95a25f19ade527e282001  bash53-002
f245d9c7dc3f5a20d84b53d249334747940936f09dc97e1dcb89fc3ab37d60ed  bash53-003
9591d245045529f32f0812f94180b9d9ce9023f5a765c039b852e5dfc99747d0  bash53-004
cca1ef52dbbf433bc98e33269b64b2c814028efe2538be1e2c9a377da90bc99d  bash53-005
29119addefed8eff91ae37fd51822c31780ee30d4a28376e96002706c995ff10  bash53-006
c0976bbfffa1453c7cfdd62058f206a318568ff2d690f5d4fa048793fa3eb299  bash53-007
097cd723cbfb8907674ac32214063a3fd85282657ec5b4e544d2c0f719653fb4  bash53-008
eee30fe78a4b0cb2fe20e010e00308899cfc613e0774ebb3c8557a1552f24f8c  bash53-009
cf76f1cce2ea300c18bff9f002d21f280cc931acd17c28518110b93fe6e72569  bash53-010
0298df8f5ea2a31d3be43ed7d269c5b3c7c342dd5b570bea7f64d66dcbbe7531  bash53-011
d71379b39bebaedaf123414414e77fb458a0a43b9ad3116594c6df7ca6754573  bash53-012
042f9cda967e24bf4211944697441e93d06ff42b4b998629a98a1b249279f200  bash53-013
bd4360b401d38507e358783dcad8536a99c6789f0d3a5bd0cfb8c4a34144696c  bash53-014
55b79ceee2fc27f6767eed697e939a7eb2fe2a28c01556bd75f18d581014f46e  bash53-015
9ea29b266b7d24cb34d0ff3f1c4631e4d527bfe2d1ef15d17cdb924bf31ef767  bash53-016
443b927b45c1558ca72052410f8b8f6e5152b617ed707061a2781d4375b0d1c3  bash53-017
ae715d76c50341d7d7095e9a8d2eeed1ca9546152c2ac7289206f90cf30ac697  bash53-018
a25c581e4d0057dea3833918438a930e2e86ee4c6dc17fe15267b7f04cbc4e3d  bash53-019
df217ed3a9122aa2286d9b67bbe348661b6a9db262b580c29150dae55d532896  bash53-020'
# Bash's own readline and termcap, the system's ncurses and iconv; no gettext.
flags='--without-bash-malloc --disable-nls'
export MACOSX_DEPLOYMENT_TARGET=11.0

die() { printf 'packaging/build-bash.sh: %s\n' "$*" >&2; exit 1; }

[ "$#" -eq 1 ] || die 'usage: sh packaging/build-bash.sh OUT'
files="$(printf '%s\n' "$sums" | awk '{print $2}')"
last="$(printf '%03d' "$level")"
[ "$files" = "$(awk -v r="$release" -v p="$prefix" -v n="$level" \
  'BEGIN { print "bash-" r ".tar.gz"; for (i = 1; i <= n; i++) printf "%s-%03d\n", p, i }')" ] \
  || die "the SHA-256 list is not bash-$release.tar.gz and its patches 001 to $last: move version and sums together"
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

mkdir "$work/bash-source"
for file in $files; do
  case "$file" in "$prefix"-*) path="bash-$release-patches/$file" ;; *) path="$file" ;; esac
  for mirror in $mirrors; do
    curl -fsSL --retry 3 --connect-timeout 20 -o "$work/bash-source/$file" "$mirror/$path" && continue 2
  done
  die "could not download $path from $mirrors"
done
printf '%s\n' "$sums" | (cd "$work/bash-source" && shasum -a 256 -c -) >"$work/sums.log" 2>&1 \
  || { cat "$work/sums.log" >&2; die 'a download does not match its pinned SHA-256'; }
# Ships the checked upstream files as they are, and builds from them.
COPYFILE_DISABLE=1 tar -cf "$out/source.tar" -C "$work" bash-source
tar -xzf "$work/bash-source/bash-$release.tar.gz" -C "$work"
cd "$work/bash-$release"
for file in $files; do
  case "$file" in "$prefix"-*) patch -s -p0 <"$work/bash-source/$file" || die "$file does not apply" ;; esac
done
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
  ((${#lines[@]} == 2)) && compgen -e | grep -x PATH >/dev/null' || die "the built bash cannot run bercail"
built="$(./bash -c 'echo "${BASH_VERSION%%(*}"')"
[ "$built" = "$version" ] || die "built bash $built, not $version"
codesign --force --sign - bash
codesign --verify --strict --verbose=2 bash

mkdir -p "$out/$target/bin"
cp bash "$out/$target/bin/bash"
chmod 0755 "$out/$target/bin/bash"
{
  printf 'GNU bash %s for %s, built by packaging/build-bash.sh\n' "$(./bash -c 'echo "$BASH_VERSION"')" "$target"
  printf 'source:\n%s\nconfigure: %s\nMACOSX_DEPLOYMENT_TARGET=%s\n' "$sums" "$flags" "$MACOSX_DEPLOYMENT_TARGET"
  sw_vers
  printf 'SDK %s\n' "$(xcrun --show-sdk-version)"
  cc --version
  printf 'links:\n%s\n' "$libs"
  shasum -a 256 bash
} >"$out/build-$target.txt"
cat >"$out/README" <<EOF
GNU Bash for bercail on macOS

macOS ships bash 3.2 as /bin/bash; bercail needs 4.4 or later, so its macOS
archives carry GNU Bash $release patch $level, built unmodified from the source in
source.tar.xz: GNU's release bash-$release.tar.gz and its official patches
$prefix-001 to $prefix-$last, as published on https://ftp.gnu.org/gnu/bash/
(SHA-256 in build-bash.sh).
Bash is free software under the GNU General Public License, version 3 or later
(COPYING). build-bash.sh is the script that built it; build-darwin-*.txt names
the Mac, SDK and compiler of each build.

To rebuild it on a Mac with Apple's command line tools:

  tar -xf source.tar.xz
  tar -xzf bash-source/bash-$release.tar.gz
  cd bash-$release
  for p in ../bash-source/$prefix-*; do patch -p0 <"\$p"; done
  MACOSX_DEPLOYMENT_TARGET=$MACOSX_DEPLOYMENT_TARGET ./configure $flags
  make
  codesign --force --sign - bash
EOF
