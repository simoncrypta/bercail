#!/usr/bin/env bats
# Darwin stand-in and a real supported Bash for provisioning/discovery tests.
# tests/bash_floor.sh separately exercises re-exec under a real older Bash.

setup() {
  load test_helper
  isolate
  B="$BATS_TEST_TMPDIR/bin"
  export PATH="$B:$PATH"
  unset INSTALL_SRC BERCAIL_PACKAGED BERCAIL_LIB BERCAIL_REF BERCAIL_ARCHIVE_URL
  RUNTIME="$HOME/.local/share/bercail/bash"
  TREE="$BATS_TEST_TMPDIR/tree"
  # A release tree: this checkout's files, and a bash for each Mac.
  mkdir -p "$TREE"
  (cd "$ROOT" && git ls-files -co --exclude-standard \
    | while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf -) | tar -x -C "$TREE"
  bundle darwin-arm64 "$BASH"
  bundle darwin-x64 "$BASH"
  printf 'GPL\n' >"$TREE/libexec/bash/COPYING"
  printf 'source\n' >"$TREE/libexec/bash/source.tar.xz"
}

# A Mac: uname -s says Darwin, uname -m says $ARCH (arm64 unless set).
mac() {
  cat >"$B/uname" <<'EOF'
#!/bin/sh
case "$1" in
  -s) echo Darwin ;;
  -m) echo "${ARCH:-arm64}" ;;
  *) echo Darwin ;;
esac
EOF
  chmod +x "$B/uname"
  hash -r
}

# The tree's bash for PLATFORM: a copy of FILE.
bundle() {
  mkdir -p "$TREE/libexec/bash/$1/bin"
  cp "$2" "$TREE/libexec/bash/$1/bin/bash"
  chmod 755 "$TREE/libexec/bash/$1/bin/bash"
}

# An executable empty file exits zero via the calling shell's ENOEXEC fallback.
broken() {
  : >"$1"
  chmod 755 "$1"
}

# A runtime an earlier install left: a working bash, and the files beside it.
old_runtime() {
  mkdir -p "$RUNTIME/bin"
  cp "$BASH" "$RUNTIME/bin/bash"
  printf 'old GPL\n' >"$RUNTIME/COPYING"
  OLD_SUM="$(cksum <"$RUNTIME/bin/bash")"
}

# A script that prints the bash running it, its arguments, and the bash on PATH.
probe() {
  cat >"$BATS_TEST_TMPDIR/probe.sh" <<'EOF'
printf 'bash=%s\n' "$BASH"
for a in "$@"; do printf 'arg=[%s]\n' "$a"; done
printf 'path-bash=%s\n' "$(command -v bash)"
printf 'path-first=%s\n' "${PATH%%:*}"
EOF
}

@test "install on an Apple silicon Mac replaces its bash, the source and the license, before reading its arguments" {
  mac
  old_runtime
  inode="$(ls -i "$RUNTIME/bin/bash")"
  out="$(bash "$TREE/install.sh" --help 2>&1)" || fail "install --help: $out"
  # Renamed over, not written into: a process running the old one keeps it.
  [[ "$(ls -i "$RUNTIME/bin/bash")" != "$inode" ]] || fail "the old bash was written over in place"
  [[ "$out" == *"--client"* ]] || fail "no help: $out"
  cmp -s "$TREE/libexec/bash/darwin-arm64/bin/bash" "$RUNTIME/bin/bash" || fail "the arm64 bash is not in $RUNTIME/bin"
  [[ -x "$RUNTIME/bin/bash" ]] || fail "$RUNTIME/bin/bash is not executable"
  [[ "$(cat "$RUNTIME/COPYING")" == GPL && "$(cat "$RUNTIME/source.tar.xz")" == source ]] \
    || fail "the source and license are not beside it: $(ls -A "$RUNTIME")"
  [[ "$(ls -A "$RUNTIME")" == $'COPYING\nbin\nsource.tar.xz' ]] || fail "more than the runtime: $(ls -A "$RUNTIME")"
  [[ "$(ls -A "$RUNTIME/bin")" == bash ]] || fail "left in bin: $(ls -A "$RUNTIME/bin")"
}

@test "install hands children to the private runtime after the package is retired" {
  mac
  # shellcheck source=/dev/null
  source "$ROOT/lib/bash-runtime.sh"
  export PATH="$TREE/libexec/bash/darwin-arm64/bin:$PATH"
  bash_runtime_install "$TREE" || fail "runtime setup failed"
  mv "$TREE/libexec/bash" "$BATS_TEST_TMPDIR/retired-bash"
  out="$(/bin/sh -c 'command -v bash')"
  [[ "$out" == "$RUNTIME/bin/bash" ]] || fail "child resolved $out instead of the private runtime"
}

@test "install on an Intel Mac copies the x64 bash" {
  mac
  broken "$TREE/libexec/bash/darwin-arm64/bin/bash"
  out="$(ARCH=x86_64 bash "$TREE/install.sh" --help 2>&1)" || fail "install --help: $out"
  cmp -s "$TREE/libexec/bash/darwin-x64/bin/bash" "$RUNTIME/bin/bash" || fail "the x64 bash is not in $RUNTIME/bin"
}

@test "a release bash that does not run stops the install and keeps the bash that does" {
  mac
  old_runtime
  broken "$TREE/libexec/bash/darwin-arm64/bin/bash"
  if out="$(bash "$TREE/install.sh" --help 2>&1)"; then fail "install went on: $out"; fi
  [[ "$out" == *"$TREE/libexec/bash/darwin-arm64/bin/bash"*"4.4"* ]] || fail "no reason given: $out"
  [[ "$out" != *"--client"* ]] || fail "it went on to the help: $out"
  [[ "$(cksum <"$RUNTIME/bin/bash")" == "$OLD_SUM" ]] || fail "the old bash was replaced"
  [[ "$(cat "$RUNTIME/COPYING")" == "old GPL" ]] || fail "the old license was replaced"
  [[ "$(ls -A "$RUNTIME/bin")" == bash ]] || fail "left in bin: $(ls -A "$RUNTIME/bin")"
}

@test "update copies the release bash, and a dry run only says it would" {
  mac
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  export INSTALL_SRC="$TREE"
  # shellcheck disable=SC2034 # read by lib/config.sh
  DRY_RUN=1
  out="$(deploy_bash_runtime 2>&1)" || fail "dry run: $out"
  [[ "$out" == *"[dry-run]"*"$RUNTIME"* ]] || fail "dry run says nothing: $out"
  [[ ! -e "$RUNTIME" ]] || fail "a dry run wrote $(ls -AR "$RUNTIME")"
  # shellcheck disable=SC2034 # read by lib/config.sh
  DRY_RUN=0
  out="$(deploy_bash_runtime 2>&1)" || fail "update: $out"
  cmp -s "$TREE/libexec/bash/darwin-arm64/bin/bash" "$RUNTIME/bin/bash" || fail "no bash in $RUNTIME/bin"
}

@test "an update from a release whose bash does not run fails and keeps the old one" {
  mac
  old_runtime
  broken "$TREE/libexec/bash/darwin-arm64/bin/bash"
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  export INSTALL_SRC="$TREE"
  if out="$(deploy_bash_runtime 2>&1)"; then fail "update went on: $out"; fi
  [[ "$out" == *"$TREE/libexec/bash/darwin-arm64/bin/bash does not run"* ]] || fail "no reason given: $out"
  [[ "$(cksum <"$RUNTIME/bin/bash")" == "$OLD_SUM" ]] || fail "the old bash was replaced"
}

@test "the deployed compiled bercail leaves the release's bash out" {
  need node
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"
  export INSTALL_SRC="$TREE"
  echo 'console.log("release bundle")' >"$TREE/libexec/bercail.mjs"
  out="$(deploy_compiled 2>&1)" || fail "deploy: $out"
  [[ "$(cd "$BERCAIL_SHARE_DIR/libexec" && find . -type f)" == ./bercail.mjs ]] \
    || fail "deployed: $(cd "$BERCAIL_SHARE_DIR/libexec" && find . -type f)"
}

@test "an old bash runs the script again under the installed bash, with only its folder added to PATH" {
  mac
  old_runtime
  probe
  # shellcheck source=/dev/null
  source "$ROOT/lib/bash-runtime.sh"
  out="$(bash_runtime_exec "$BATS_TEST_TMPDIR/probe.sh" "$TREE" a 'b c' '' 2>&1)" || fail "$out"
  expected="bash=$RUNTIME/bin/bash
arg=[a]
arg=[b c]
arg=[]
path-bash=$RUNTIME/bin/bash
path-first=$RUNTIME/bin"
  [[ "$out" == "$expected" ]] || fail "got: $out"
}

@test "an empty installed executable falls back to the package runtime" {
  mac
  mkdir -p "$RUNTIME/bin"
  broken "$RUNTIME/bin/bash"
  probe
  # shellcheck source=/dev/null
  source "$ROOT/lib/bash-runtime.sh"
  out="$(bash_runtime_exec "$BATS_TEST_TMPDIR/probe.sh" "$TREE" 2>&1)" || fail "$out"
  [[ "$out" == *"bash=$TREE/libexec/bash/darwin-arm64/bin/bash"* ]] || fail "not the package's bash: $out"
  [[ "$out" == *"path-first=$TREE/libexec/bash/darwin-arm64/bin"$'\n'* || "$out" == *"path-first=$TREE/libexec/bash/darwin-arm64/bin" ]] \
    || fail "PATH does not start with its bin: $out"
  [[ "$(ls -A "$RUNTIME/bin")" == bash ]] || fail "wrote to HOME: $(ls -AR "$HOME/.local")"
  [[ ! -s "$RUNTIME/bin/bash" ]] || fail "discovery changed the installed runtime"
}

@test "with no bash of bercail's, an old bash stops with how to get one, and downloads nothing" {
  mac
  rm -rf "$TREE/libexec/bash"
  printf '#!/bin/sh\necho "$*" >>"%s/curl.log"\nexit 7\n' "$BATS_TEST_TMPDIR" >"$B/curl"
  chmod +x "$B/curl"
  probe
  # shellcheck source=/dev/null
  source "$ROOT/lib/bash-runtime.sh"
  status=0
  out="$(bash_runtime_exec "$BATS_TEST_TMPDIR/probe.sh" "$TREE" 2>"$BATS_TEST_TMPDIR/err")" || status=$?
  err="$(cat "$BATS_TEST_TMPDIR/err")"
  [[ "$status" -eq 1 && -z "$out" ]] || fail "exit $status, stdout: $out"
  [[ "$err" == "error: bercail needs bash 4.4 or later, and $BASH is bash $BASH_VERSION."* ]] || fail "$err"
  [[ "$err" == *"curl -fsSL https://bercail.dev/install.sh | bash"* ]] || fail "no way to get one: $err"
  [[ ! -e "$BATS_TEST_TMPDIR/curl.log" ]] || fail "downloaded: $(cat "$BATS_TEST_TMPDIR/curl.log")"
  [[ -z "$(ls -A "$HOME")" ]] || fail "wrote to HOME: $(ls -A "$HOME")"
}

@test "on Linux an old bash stops with the package manager way, not bercail's installer" {
  old_runtime
  probe
  # shellcheck source=/dev/null
  source "$ROOT/lib/bash-runtime.sh"
  if out="$(bash_runtime_exec "$BATS_TEST_TMPDIR/probe.sh" "$TREE" 2>&1)"; then fail "ran: $out"; fi
  [[ "$out" == *"package manager"* && "$out" != *bercail.dev* ]] || fail "$out"
}

@test "a bash 4.4 or later runs bercail as it is, whatever bash is installed" {
  mac
  mkdir -p "$RUNTIME/bin"
  broken "$RUNTIME/bin/bash"
  out="$(bash "$TREE/bin/bercail" help 2>&1)" || fail "help: $out"
  [[ "$out" == *"bercail update"* ]] || fail "no help: $out"
}
