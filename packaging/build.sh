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
set -euo pipefail
# target_node runs in $(...): without this, a failed checksum there would not stop the build.
shopt -s inherit_errexit

cd "$(dirname "${BASH_SOURCE[0]}")/.."
targets=(linux-x64 linux-arm64 darwin-arm64 windows-x64)
# A single executable must be built by the same Node version it is built into.
node_version="$(node --version)"
dist="https://nodejs.org/dist/$node_version"
for tool in curl jq zip rcodesign; do
  command -v "$tool" >/dev/null || { printf 'packaging/build.sh: needs %s on PATH\n' "$tool" >&2; exit 1; }
done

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
# The archived src/ in one script; its modules resolve from this checkout. The
# portable archive runs it on the host's node (run_compiled in lib/common.sh).
npm exec -- vp pack dist/stage/src/main.ts --no-config -f esm --platform node --target "node${node_version:1}" -d dist/bundle >&2
mkdir -p dist/portable/libexec
cp dist/bundle/main.mjs dist/portable/libexec/bercail.mjs
tar -czf dist/bercail.tar.gz -C dist/stage -T dist/entries.txt -C "$PWD/dist/portable" libexec
# List to a file first: grep -q exits on the first match, and under pipefail
# the SIGPIPE it leaves tar would fail the build.
tar -tzf dist/bercail.tar.gz >dist/bercail.txt
has dist/bercail.txt bin/bercail
has dist/bercail.txt install.sh
has dist/bercail.txt libexec/bercail.mjs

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
  fi
done
rm -rf dist/stage dist/bundle dist/portable dist/node dist/*.txt dist/*.sea.json "${targets[@]/#/dist/}"
ls -l dist
