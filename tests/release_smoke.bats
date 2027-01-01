#!/usr/bin/env bats
# bats file_tags=smoke
# release.yml's smoke: on each Mac target, packaging/smoke.mjs first checks that
# the bash it and hc run find is macOS's own 3.2, and the matrix runs only the
# archives packaging/build.sh makes. bercail, bash and hc are stand-ins.

setup() {
  load test_helper
  isolate
  need node
  FAKE="$BATS_TEST_TMPDIR/fake"
  mkdir -p "$FAKE"
  # A newer bash first on PATH, as on a runner with Homebrew's.
  printf '#!/bin/sh\necho "5.3.0(1)-release"\n' >"$FAKE/bash"
  # bercail answers for the target the test names.
  printf '#!/bin/sh\necho "bercail 1.0 $SMOKE_TARGET"\n' >"$FAKE/bercail"
  # hc run -- CMD: runs CMD here, as a terminal would.
  printf '#!/bin/sh\n[ "$1" = run ] && [ "$2" = -- ] || exit 9\nshift 2\nexec "$@"\n' >"$FAKE/hc"
  chmod +x "$FAKE"/{bash,bercail,hc}
}

@test "on each Mac target, the smoke fails when a bash other than macOS's 3.2 comes first" {
  local target
  for target in darwin-arm64 darwin-x64; do
    SMOKE_TARGET="$target" PATH="$FAKE:$BATS_TEST_TMPDIR/bin:/usr/bin:/bin" \
      run node "$ROOT/packaging/smoke.mjs" "bercail 1.0 $target"
    [[ "$status" -eq 1 ]] || fail "$target: exit $status: $output"
    [[ "$output" == *"FAILED  /bin/sh -c command -v bash"*"$FAKE/bash"* ]] || fail "$target: no bash check: $output"
    [[ "$output" == *"FAILED  hc run -- /bin/sh -c command -v bash"* ]] || fail "$target: no bash check in hc: $output"
    [[ "$output" == *"ok  bercail version"* ]] || fail "$target: the stand-ins did not answer: $output"
  done
}

@test "the smoke wants doctor's whole report on every target, header to last line" {
  local target sweep="  none  no sweep yet (each desk's start runs one; so does bercail scratch sweep)"
  cat >"$FAKE/bercail" <<'SH'
#!/bin/sh
case "$1" in version) echo "bercail 1.0 $SMOKE_TARGET" ;; doctor) printf '%s\n%s\n' "bercail doctor (v1.0)" "$SMOKE_LAST"; exit 1 ;; esac
SH
  for target in linux-x64 darwin-arm64 darwin-x64; do
    SMOKE_TARGET="$target" SMOKE_LAST="$sweep" PATH="$FAKE:$BATS_TEST_TMPDIR/bin:/usr/bin:/bin" \
      run node "$ROOT/packaging/smoke.mjs" "bercail 1.0 $target"
    [[ "$output" == *"ok  bercail doctor"* ]] || fail "$target: a whole report failed: $output"
    SMOKE_TARGET="$target" SMOKE_LAST="Scratch:" PATH="$FAKE:$BATS_TEST_TMPDIR/bin:/usr/bin:/bin" \
      run node "$ROOT/packaging/smoke.mjs" "bercail 1.0 $target"
    [[ "$status" -eq 1 && "$output" == *"FAILED  bercail doctor"* ]] || fail "$target: a cut report passed: $output"
  done
}

@test "the release workflow creates from the tag's notes and leaves them alone on rerun" {
  cd "$BATS_TEST_TMPDIR"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" TAG=v1.2.3
  mkdir -p dist docs/releases
  touch dist/bercail.tar.gz
  cat >bin/gh <<'SH'
#!/bin/sh
if [ "$2" = view ]; then test -f published; exit; fi
printf '%s\n' "$*" >>writes
SH
  chmod +x bin/gh
  # Run the publication step, not the build or signing jobs.
  awk '/^  release:$/ { job=1 } job && /^        run: \|$/ { body=1; next }
       body && /^      - / { exit } body { print }' "$ROOT/.github/workflows/release.yml" >publish.sh

  run bash publish.sh
  [[ "$status" -ne 0 && ! -e writes ]] || fail "released without notes: $output"
  printf '\n' >"docs/releases/$TAG.md"
  run bash publish.sh
  [[ "$status" -ne 0 && ! -e writes ]] || fail "released with blank notes: $output"

  printf 'Update instructions\n' >"docs/releases/$TAG.md"
  bash publish.sh
  [[ "$(<writes)" == "release create $TAG dist/bercail.tar.gz --verify-tag --notes-file docs/releases/$TAG.md" ]] \
    || fail "wrong release arguments: $(<writes)"

  touch published
  : >writes
  bash publish.sh
  [[ "$(<writes)" == "release upload $TAG dist/bercail.tar.gz --clobber" ]] || fail "rerun: $(<writes)"
}

@test "the smoke matrix runs only archives packslip.toml lists, and Intel Macs the portable one" {
  local workflow="$ROOT/.github/workflows/release.yml" archive archives
  archives="$(sed -n 's/^ *- { runner: .*, archive: \([^ ]*\) }$/\1/p' "$workflow")"
  [[ -n "$archives" ]] || fail "no smoke matrix in $workflow"
  for archive in $archives; do
    grep -qx "path = \"dist/$archive\"" "$ROOT/packaging/packslip.toml" || fail "$archive is not a release archive"
  done
  grep -qE '^ *- \{ runner: macos-[0-9]+-intel, target: darwin-x64, archive: bercail\.tar\.gz \}$' "$workflow" \
    || fail "no darwin-x64 smoke of bercail.tar.gz on an Intel Mac: $(grep 'runner: ' "$workflow")"
}
