#!/usr/bin/env bash
# Builds the release archives packslip.toml lists into dist/ (release.yml runs
# it on a tag), all from HEAD's tree: the portable bercail.tar.gz, bash only,
# for any other host; per target, the same tree with the compiled bercail
# (src/main.ts) in libexec/, and on Windows the compiled bercail alone.
# Needs bun, and npm ci for the modules the binary bundles.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
targets=(linux-x64 linux-arm64 darwin-arm64 windows-x64)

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
tar -czf dist/bercail.tar.gz -C dist/stage -T dist/entries.txt
# List to a file first: grep -q exits on the first match, and under pipefail
# the SIGPIPE it leaves tar would fail the build.
tar -tzf dist/bercail.tar.gz >dist/bercail.txt
has dist/bercail.txt bin/bercail
has dist/bercail.txt install.sh

# The binary compiles from the archived src/; its modules resolve from this checkout.
for target in "${targets[@]}"; do
  out="dist/$target"
  if [[ "$target" == windows-* ]]; then
    bun build --compile --target="bun-$target" dist/stage/src/main.ts --outfile "$out/bin/bercail.exe"
    (cd "$out" && zip -q -r "../bercail-$target.zip" bin)
    unzip -Z1 "dist/bercail-$target.zip" >"$out.txt"
    has "$out.txt" bin/bercail.exe
  else
    bun build --compile --target="bun-$target" dist/stage/src/main.ts --outfile "$out/libexec/bercail"
    XZ_OPT="-T0" tar -cJf "dist/bercail-$target.tar.xz" -C dist/stage -T dist/entries.txt -C "$PWD/$out" libexec
    tar -tJf "dist/bercail-$target.tar.xz" >"$out.txt"
    has "$out.txt" bin/bercail
    has "$out.txt" libexec/bercail
  fi
done
rm -rf dist/stage dist/*.txt "${targets[@]/#/dist/}"
ls -l dist
