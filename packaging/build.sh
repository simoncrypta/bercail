#!/usr/bin/env bash
# Builds the release archives packslip.toml lists into dist/ (release.yml runs
# it on a tag), all from HEAD's tree: the portable bercail.tar.gz, bash and
# src/ bundled for the host's node, for any other host; per target, the same tree with the compiled bercail
# (src/main.ts) in libexec/, and on Windows the compiled bercail alone.
# The compiled bercail is a Node single executable: src/ bundled into one
# script (vp pack), built into the official Node of this node's version for
# each target, checked against nodejs.org's SHASUMS256.txt. The macOS one is
# signed ad hoc, which Apple Silicon needs to run it. Needs npm ci, curl,
# zip and rcodesign (apple-codesign).
# macOS's /bin/bash is 3.2, so the darwin-arm64 archive carries the GNU bash
# packaging/build-bash.sh built on a Mac, and the portable one both Macs' bash,
# in libexec/bash/ with its source and license (lib/bash-runtime.sh installs it).
#   bash packaging/build.sh BASH_DIR   (BASH_DIR: both Macs' build-bash.sh OUT)
set -euo pipefail
# target_node runs in $(...): without this, a failed checksum there would not stop the build.
shopt -s inherit_errexit

bash_in="$(realpath -m -- "${1:?usage: bash packaging/build.sh BASH_DIR (packaging/build-bash.sh output for darwin-arm64 and darwin-x64)}")"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
targets=(linux-x64 linux-arm64 darwin-arm64 windows-x64)
# A single executable must be built by the same Node version it is built into.
node_version="$(node --version)"
dist="https://nodejs.org/dist/$node_version"
for tool in curl jq zip rcodesign xz; do
  command -v "$tool" >/dev/null || { printf 'packaging/build.sh: needs %s on PATH\n' "$tool" >&2; exit 1; }
done

# The Macs' bash, checked before anything is downloaded: each arch's binary, and
# the source files build-bash.sh pins by SHA-256 and no others, so what ships
# is what was built.
for file in darwin-arm64/bin/bash darwin-x64/bin/bash build-darwin-arm64.txt build-darwin-x64.txt source.tar README; do
  [[ -f "$bash_in/$file" ]] || { printf 'packaging/build.sh: %s has no %s; build it on that Mac with packaging/build-bash.sh\n' "$bash_in" "$file" >&2; exit 1; }
done
source_check="$(mktemp -d)"
trap 'rm -rf "$source_check"' EXIT
tar -xf "$bash_in/source.tar" -C "$source_check"
# Every entry in it, hidden ones included: the pinned files in bash-source/, nothing else.
diff <({ grep -oE "[0-9a-f]{64}  bash[^']*" packaging/build-bash.sh | sed 's|  |  ./bash-source/|'; echo 'd ./bash-source'; } | LC_ALL=C sort) \
  <(cd "$source_check" && { find . -mindepth 1 -type f -exec sha256sum -- {} +; find . -mindepth 1 ! -type f -printf '%y %p\n'; } | LC_ALL=C sort) >&2 || {
  printf 'packaging/build.sh: %s/source.tar is not the bash source packaging/build-bash.sh pins by SHA-256\n' "$bash_in" >&2
  exit 1
}

# Fails the build when the archive lacks a file the install needs.
has() {
  grep -qx "$2" "$1" || { printf 'packaging/build.sh: %s has no %s\n' "${1%.txt}" "$2" >&2; exit 1; }
}

rm -rf dist
mkdir -p dist/stage
git archive --format=tar HEAD | tar -x -C dist/stage
# Tells install.sh and bin/bercail that mise or packslip owns the command.
: >dist/stage/.bercail-package
(cd dist/stage && find . -mindepth 1 -maxdepth 1 -printf '%P\n' | sort) >dist/entries.txt
# libexec/bash/ for the portable archive; the darwin-arm64 one drops darwin-x64.
# The artifact upload loses the executable bit. One xz thread: the same bytes each build.
mkdir -p dist/bash
cp -R "$bash_in"/darwin-arm64 "$bash_in"/darwin-x64 "$bash_in"/build-darwin-*.txt "$bash_in"/README dist/bash/
chmod 0755 dist/bash/darwin-*/bin/bash
xz -9 -T1 -c "$bash_in/source.tar" >dist/bash/source.tar.xz
tar -xzOf "$source_check/bash-source/bash-5.3.tar.gz" bash-5.3/COPYING >dist/bash/COPYING
cp dist/stage/packaging/build-bash.sh dist/bash/
# The archived src/ in one script; its modules resolve from this checkout. The
# portable archive runs it on the host's node (run_compiled in lib/common.sh).
npm exec -- vp pack dist/stage/src/main.ts --no-config -f esm --platform node --target "node${node_version:1}" -d dist/bundle >&2
mkdir -p dist/portable/libexec
cp dist/bundle/main.mjs dist/portable/libexec/bercail.mjs
cp -R dist/bash dist/portable/libexec/bash
tar -czf dist/bercail.tar.gz -C dist/stage -T dist/entries.txt -C "$PWD/dist/portable" libexec
# List to a file first: grep -q exits on the first match, and under pipefail
# the SIGPIPE it leaves tar would fail the build.
tar -tzf dist/bercail.tar.gz >dist/bercail.txt
has dist/bercail.txt bin/bercail
has dist/bercail.txt install.sh
has dist/bercail.txt libexec/bercail.mjs
for file in darwin-arm64/bin/bash darwin-x64/bin/bash source.tar.xz COPYING README build-bash.sh; do
  has dist/bercail.txt "libexec/bash/$file"
done

# The Node for TARGET, from nodejs.org, checked against its SHASUMS256.txt:
# prints the path of its executable.
target_node() {
  local name="node-$node_version-${1/windows/win}" file
  if [[ "$1" == windows-* ]]; then file="$name.zip"; else file="$name.tar.xz"; fi
  curl -fsSL "$dist/$file" -o "dist/node/$file"
  grep -F "  $file" dist/node/SHASUMS256.txt >"dist/node/$file.sha256" \
    || { printf 'packaging/build.sh: %s is not in SHASUMS256.txt\n' "$file" >&2; exit 1; }
  (cd dist/node && sha256sum -c --quiet "$file.sha256") >&2
  if [[ "$1" == windows-* ]]; then
    unzip -q "dist/node/$file" "$name/node.exe" -d dist/node
    printf '%s' "dist/node/$name/node.exe"
  else
    tar -xJf "dist/node/$file" -C dist/node "$name/bin/node"
    printf '%s' "dist/node/$name/bin/node"
  fi
}

mkdir -p dist/node
curl -fsSL "$dist/SHASUMS256.txt" -o dist/node/SHASUMS256.txt
for target in "${targets[@]}"; do
  out="dist/$target"
  exe="$out/libexec/bercail"
  [[ "$target" != windows-* ]] || exe="$out/bin/bercail.exe"
  mkdir -p "${exe%/*}"
  if [[ "$target" == darwin-* ]]; then
    cp -R dist/bash "$out/libexec/bash"
    rm -rf "$out/libexec/bash/darwin-x64" "$out/libexec/bash/build-darwin-x64.txt"
  fi
  node="$(target_node "$target")"
  # Built on another OS, so no code cache; NODE_OPTIONS from the user's shell
  # cannot change how it runs.
  jq -n --arg main dist/bundle/main.mjs --arg node "$node" --arg out "$exe" \
    '{main: $main, mainFormat: "module", executable: $node, output: $out,
      disableExperimentalSEAWarning: true, execArgvExtension: "none"}' >"$out.sea.json"
  node --build-sea "$out.sea.json" >&2
  [[ "$target" != darwin-* ]] || rcodesign sign "$exe" >&2
  if [[ "$target" == windows-* ]]; then
    (cd "$out" && zip -q -r "../bercail-$target.zip" bin)
    unzip -Z1 "dist/bercail-$target.zip" >"$out.txt"
    has "$out.txt" bin/bercail.exe
  else
    XZ_OPT="-T0" tar -cJf "dist/bercail-$target.tar.xz" -C dist/stage -T dist/entries.txt -C "$PWD/$out" libexec
    tar -tJf "dist/bercail-$target.tar.xz" >"$out.txt"
    has "$out.txt" bin/bercail
    has "$out.txt" libexec/bercail
    if [[ "$target" == darwin-* ]]; then
      for file in "$target/bin/bash" source.tar.xz COPYING README build-bash.sh; do has "$out.txt" "libexec/bash/$file"; done
    fi
  fi
done
rm -rf dist/stage dist/bash dist/bundle dist/portable dist/node dist/*.txt dist/*.sea.json "${targets[@]/#/dist/}"
ls -l dist
