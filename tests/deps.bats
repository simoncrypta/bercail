#!/usr/bin/env bats

# shellcheck disable=SC2016 # single-quoted text is literal stub and installer code.
# shellcheck disable=SC2030,SC2031 # env set in a subshell stays there on purpose; helpers set out and rc.
# shellcheck disable=SC2034 # YES, DRY_RUN and friends are read by the sourced libs.
# shellcheck disable=SC2329 # stubs replace lib functions the libs call.

setup() {
  load test_helper
  isolate
  # shellcheck source=lib/detect.sh disable=SC1091
  source "$ROOT/lib/detect.sh"
  # shellcheck source=lib/deps.sh disable=SC1091
  source "$ROOT/lib/deps.sh"

  log() { printf '%s\n' "$*"; }
  info() { :; }
  warn() { printf '%s\n' "$*" >&2; }
  has_brew() { return 1; }
  has_mise() { return 1; }
  run() { "$@"; }
  export DRY_RUN=0
}

assert_eq() {
  local expected="$1" actual="$2" label="$3"
  [[ "$actual" == "$expected" ]] || fail "$label (expected '$expected', got '$actual')"
}

assert_contains() {
  local haystack="$1" needle="$2" label="$3"
  [[ "$haystack" == *"$needle"* ]] || fail "$label (missing '$needle')"
}

# check_herdr_app with only the named commands on PATH (plus the system). Sets out and rc.
check_herdr_app_with() {
  local bin="$BATS_TEST_TMPDIR/herdr-app-bin" cmd
  mkdir -p "$bin"
  for cmd in "$@"; do ln -s /bin/true "$bin/$cmd"; done
  if out="$(PATH="$bin:/usr/bin:/bin" check_herdr_app 2>&1)"; then rc=0; else rc=$?; fi
}

# install_herdr_app with none, the app, or both the app and hc already in
# ~/.local/bin. The curl stub logs each URL to $out/curl.log. Sets out and rc.
install_herdr_app_with() {
  local mode="$1" cmd
  out="$BATS_TEST_TMPDIR/install-herdr-app/$mode"
  mkdir -p "$out/home/.local/bin" "$out/sys"
  ln -s "$(command -v bash)" "$out/sys/bash"
  for cmd in sh mkdir touch chmod cat; do ln -sf "$(command -v "$cmd")" "$out/sys/$cmd"; done
  [[ "$mode" == none ]] || ln -s /bin/true "$out/home/.local/bin/herdr-app"
  [[ "$mode" != both ]] || ln -s /bin/true "$out/home/.local/bin/hc"
  [[ "$mode" != core ]] || ln -s /bin/true "$out/home/.local/bin/herdr-core"
  (
    export HOME="$out/home" PATH="$out/sys" DRY_RUN=0
    dep_present() { command -v "$1" >/dev/null 2>&1 || [[ "$1" == curl ]]; }
    # Stub: log the URL and print an "installer" that makes what it would.
    curl() {
      local url="${*: -1}"
      printf '%s\n' "$url" >>"$out/curl.log"
      case "$url" in
        */app/install.sh) printf 'touch "$HOME/.local/bin/herdr-app" "$HOME/.local/bin/hc"; chmod +x "$HOME/.local/bin/"*\n' ;;
        */core/install.sh) printf 'touch "$HC_INSTALL_DIR/hc"; chmod +x "$HC_INSTALL_DIR/hc"\n' ;;
      esac
    }
    install_herdr_app
  ) >"$out/output" 2>&1 && rc=0 || rc=1
}

# Bash's doctor on a host with herdr (the terminal) but no Herdr app. Sets out and rc.
top_level_doctor() {
  local case_dir="$BATS_TEST_TMPDIR/top-level-doctor" cmd
  mkdir -p "$case_dir/bin" "$case_dir/home"
  for cmd in herdr git wt bd fzf jq tuicr; do
    ln -s /bin/true "$case_dir/bin/$cmd"
  done
  if out="$(HOME="$case_dir/home" SHELL=/bin/bash \
    PATH="$case_dir/bin:/usr/bin:/bin" \
    bash_doctor 2>&1)"; then
    rc=0
  else
    rc=$?
  fi
}

# worktrunk's last fallback downloads its GitHub release. Upstream ships
# .tar.xz archives (musl on Linux) with wt inside worktrunk-<target>/.
worktrunk_release_fallback() {
  local archive
  wt_out="$BATS_TEST_TMPDIR/wt-fallback"
  mkdir -p "$wt_out/bin" "$wt_out/build/worktrunk-x86_64-unknown-linux-musl"
  printf '#!/bin/sh\necho wt-stub\n' >"$wt_out/build/worktrunk-x86_64-unknown-linux-musl/wt"
  chmod +x "$wt_out/build/worktrunk-x86_64-unknown-linux-musl/wt"
  archive="$wt_out/release.tar.xz"
  tar -cJf "$archive" -C "$wt_out/build" worktrunk-x86_64-unknown-linux-musl
  url_log="$wt_out/urls"
  (
    LOCAL_BIN="$wt_out/bin" DRY_RUN=0
    dep_present() { [[ "$1" == curl ]]; }
    maybe_mise_install() { return 1; }
    has_brew() { return 1; }
    detect_os() { printf linux; }
    detect_arch() { printf x86_64; }
    ensure_dir() { mkdir -p "$1"; }
    # Stub for: curl -fsSL URL -o FILE
    curl() {
      printf '%s\n' "$2" >>"$url_log"
      [[ "$3" == -o ]] && cp "$archive" "$4"
    }
    install_worktrunk_binary
  ) 2>/dev/null
}

# tuicr's installer prompts on /dev/tty unless TUICR_INSTALL_YES is set.
# bercail --yes must answer it so an unattended install does not stall.
# $1: YES. The stub installer writes what it saw to $tuicr_out/seen-$1.
tuicr_installer_under_yes() {
  local mode="$1"
  tuicr_out="$BATS_TEST_TMPDIR/tuicr-yes"
  mkdir -p "$tuicr_out"
  (
    DRY_RUN=0 YES="$mode"
    dep_present() { [[ "$1" == curl ]]; }
    maybe_mise_install() { return 1; }
    has_brew() { return 1; }
    ensure_mise_shims() { :; }
    # Stub: the "installer" records whether the prompt would be skipped.
    curl() { printf 'printf "%%s" "${TUICR_INSTALL_YES:-prompt}" >"%s/seen-%s"\n' "$tuicr_out" "$mode"; }
    install_tuicr_binary
  ) >/dev/null 2>&1 || true   # tuicr stays "missing": the stub installs nothing
}

@test "version parser rejects glob-like malformed output" {
  local case_dir="$BATS_TEST_TMPDIR/glob-version" rc
  mkdir -p "$case_dir/0.9.0"
  if (cd "$case_dir" && parse_version '*') >/dev/null 2>&1; then
    rc=0
  else
    rc=$?
  fi
  assert_eq "2" "$rc" "version parser rejects glob-like malformed output"
}

@test "comparator: 0.100.0 exceeds 0.20.0" {
  local rc
  if version_at_least 0.100.0 0.20.0; then rc=0; else rc=$?; fi
  assert_eq "0" "$rc" "comparator: 0.100.0 exceeds 0.20.0"
}

@test "comparator: malformed input is rejected" {
  local rc
  if version_at_least garbage 0.20.0; then rc=0; else rc=$?; fi
  assert_eq "2" "$rc" "comparator: malformed input is rejected"
}

# doctor_dependencies with a wt that reports version $1. Sets out and rc.
doctor_with_wt() {
  local bin="$BATS_TEST_TMPDIR/wt-bin"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho "wt v%s"\n' "$1" >"$bin/wt"
  chmod +x "$bin/wt"
  if out="$(PATH="$bin:$PATH" doctor_dependencies 2>&1)"; then rc=0; else rc=$?; fi
}

@test "doctor flags a worktrunk older than the shell block can read" {
  doctor_with_wt 0.79.9
  grep -q "^  outdated  wt (.*; found 0.79.9, required >=0.80.0)$" <<<"$out" || fail "an old wt must be outdated: $out"
  [[ "$rc" -ne 0 ]] || fail "an old wt must count as a failure"
}

@test "doctor accepts worktrunk at its minimum" {
  doctor_with_wt 0.80.0
  grep -q "^  ok  wt (.*; found 0.80.0, required >=0.80.0)$" <<<"$out" || fail "wt 0.80.0 must be ok: $out"
}

# doctor_dependencies with a tuicr that reports version $1. Sets out and rc.
doctor_with_tuicr() {
  local bin="$BATS_TEST_TMPDIR/tuicr-bin"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho "tuicr %s"\n' "$1" >"$bin/tuicr"
  chmod +x "$bin/tuicr"
  if out="$(PATH="$bin:$PATH" doctor_dependencies 2>&1)"; then rc=0; else rc=$?; fi
}

@test "doctor flags a tuicr whose q can drop review-pr's seeded drafts" {
  doctor_with_tuicr 0.28.0
  grep -q "^  outdated  tuicr (.*; found 0.28.0, required >=0.29.0) (configured review)$" <<<"$out" ||
    fail "tuicr 0.28.0 must be outdated: $out"
  [[ "$rc" -ne 0 ]] || fail "an old tuicr must count as a failure"
}

@test "doctor accepts tuicr at its minimum" {
  doctor_with_tuicr 0.29.0
  grep -q "^  ok  tuicr (.*; found 0.29.0, required >=0.29.0) (configured review)$" <<<"$out" ||
    fail "tuicr 0.29.0 must be ok: $out"
}

# install_dependencies with a stand-in compiled bercail that runs ($1 = yes) or
# not, and mise ($2 = yes) or none, fed a piped script on stdin. Logs each
# run_compiled call with where its stdin points and whether PATH has
# ~/.local/bin, and each bash installer. Sets out.
install_dependencies_with() {
  out="$BATS_TEST_TMPDIR/install-deps"
  mkdir -p "$out"
  (
    runs="$1" mise="${2:-yes}"
    has_mise() { [[ "$mise" == yes ]]; }
    run_compiled() {
      [[ "$runs" == yes ]] || return 1
      local onpath=no
      [[ ":$PATH:" != *":$HOME/.local/bin:"* ]] || onpath=yes
      printf '%s < %s, ~/.local/bin on PATH: %s\n' "$*" "$(readlink /proc/self/fd/0)" "$onpath" >>"$out/compiled.log"
    }
    install_herdr_app() { echo herdr >>"$out/bash.log"; }
    install_dep() { echo "$1" >>"$out/bash.log"; }
    install_worktrunk_binary() { echo wt >>"$out/bash.log"; }
    install_beads_binary() { echo bd >>"$out/bash.log"; }
    install_dependencies <<<'the rest of a piped install.sh'
  ) >"$out/output" 2>&1
}

@test "install_dependencies hands the tools to the compiled install, never with the piped script as its stdin, ~/.local/bin on its PATH" {
  YES=1 install_dependencies_with yes
  grep -q '^version < /dev/null,' "$out/compiled.log" || fail "no probe, or it got the script: $(cat "$out/compiled.log")"
  grep -qx "install --yes < /dev/\\(null\\|tty\\), ~/.local/bin on PATH: yes" "$out/compiled.log" \
    || fail "the install must read the terminal or nothing, and find hc where Herdr puts it: $(cat "$out/compiled.log")"
  [[ ! -e "$out/bash.log" ]] || fail "bash installed too: $(cat "$out/bash.log")"
}

@test "install_dependencies tells the compiled install a dry run, and the post-update hook's no-prompt" {
  YES=1 DRY_RUN=1 BERCAIL_NO_PROMPT=1 install_dependencies_with yes
  grep -q '^install --yes --dry-run < /dev/null,' "$out/compiled.log" || fail "$(cat "$out/compiled.log")"
}

@test "install_dependencies installs with bash when the compiled bercail does not run here, or there is no mise" {
  local pair runs mise
  for pair in "no yes" "yes no"; do
    read -r runs mise <<<"$pair"
    rm -rf "$BATS_TEST_TMPDIR/install-deps"
    YES=1 install_dependencies_with "$runs" "$mise"
    assert_eq "herdr git wt bd fzf jq" "$(tr '\n' ' ' <"$out/bash.log" | sed 's/ $//')" "the bash cascade ($runs/$mise)"
    ! grep -q '^install' "$out/compiled.log" 2>/dev/null || fail "the compiled install ran: $(cat "$out/compiled.log")"
  done
}

# ensure_bgrep on OS $1 and machine $2, with mise and no bgrep; mise's argv
# goes to $out/mise.log. Sets out and rc.
ensure_bgrep_on() {
  out="$BATS_TEST_TMPDIR/ensure-bgrep"
  mkdir -p "$out"
  if (
    os="$1" machine="$2"
    detect_os() { printf '%s' "$os"; }
    detect_arch() { printf '%s' "$machine"; }
    has_mise() { return 0; }
    dep_present() { [[ "$1" != bgrep ]]; }
    run() { printf '%s\n' "$*" >>"$out/mise.log"; }
    ensure_mise_shims() { :; }
    ensure_bgrep
  ) >"$out/output" 2>&1; then rc=0; else rc=$?; fi
}

@test "ensure_bgrep installs the build lib/deps.json pins for this CPU with mise" {
  local machine asset
  for machine in x86_64:linux-x86_64-baseline aarch64:linux-arm64; do
    asset="${machine#*:}"
    rm -rf "$BATS_TEST_TMPDIR/ensure-bgrep"
    ensure_bgrep_on linux "${machine%%:*}"
    assert_eq 0 "$rc" "ensure_bgrep ($asset)"
    [[ "$(cat "$out/mise.log")" =~ ^mise\ use\ -g\ http:bgrep\[url=https://blood-lang\.org/releases/bgrep/v0\.1\.7/bgrep-0\.1\.7-$asset\.tar\.gz,checksum=sha256:[0-9a-f]{64}\]@0\.1\.7$ ]] \
      || fail "$asset: $(cat "$out/mise.log")"
  done
}

@test "ensure_bgrep on a machine with no bgrep build, or after the compiled install asked, installs nothing and says rg searches" {
  ensure_bgrep_on macos x86_64
  [[ ! -e "$out/mise.log" ]] || fail "Intel macOS: $(cat "$out/mise.log")"
  assert_contains "$(cat "$out/output")" "missing bgrep, so desks search with rg" "Intel macOS"
  rm -rf "$out"
  BERCAIL_DEPS_ASKED=1 ensure_bgrep_on linux x86_64
  [[ ! -e "$out/mise.log" ]] || fail "asked already: $(cat "$out/mise.log")"
}

@test "check_herdr_app tells the herdr terminal from the app" {
  check_herdr_app_with herdr
  assert_contains "$out" "found herdr, the Herdr terminal: bercail needs the Herdr app" \
    "check_herdr_app tells the herdr terminal from the app"
}

@test "check_herdr_app fails without hc and says where the app comes from" {
  check_herdr_app_with herdr-app
  assert_eq "1" "$rc" "check_herdr_app fails without hc"
  assert_contains "$out" "missing hc: install the Herdr app from https://herdr.dev" \
    "check_herdr_app says where the app comes from"
}

@test "install_herdr_app installs the app when nothing is there, with one installer" {
  install_herdr_app_with none
  assert_eq "0" "$rc" "install_herdr_app installs the app when nothing is there"
  assert_contains "$(cat "$out/curl.log")" "https://releases.herdr.dev/app/install.sh" \
    "a missing app runs the app installer"
  assert_eq "1" "$(wc -l <"$out/curl.log" | tr -d ' ')" "the app installer brings hc; no second installer"
}

@test "install_herdr_app adds hc next to an installed app with only the core installer" {
  install_herdr_app_with app
  assert_eq "0" "$rc" "install_herdr_app adds hc next to an installed app"
  assert_eq "https://releases.herdr.dev/core/install.sh" "$(cat "$out/curl.log")" \
    "an app without hc runs only the core installer"
}

@test "install_herdr_app never runs the core installer over a herdr-core that has no hc beside it" {
  install_herdr_app_with core
  assert_eq "" "$(cat "$out/curl.log" 2>/dev/null)" \
    "with a core there, its installer swaps the running one (hc update --from)"
  assert_contains "$(cat "$out/output")" "missing hc" "the missing hc is still reported"
}

@test "install_herdr_app passes and downloads nothing when the app and hc are there" {
  install_herdr_app_with both
  assert_eq "0" "$rc" "install_herdr_app passes when both are there"
  assert_eq "" "$(cat "$out/curl.log" 2>/dev/null)" "a present app and hc download nothing"
}

@test "doctor distinguishes the Herdr terminal from the missing app and still checks the layout" {
  top_level_doctor
  assert_eq "1" "$rc" "top-level doctor fails without the Herdr app"
  assert_contains "$out" "missing  herdr-app" "top-level doctor names herdr-app"
  assert_contains "$out" "missing  hc" "top-level doctor names hc"
  assert_contains "$out" "wrong  herdr is the Herdr terminal" "doctor identifies the terminal"
  assert_contains "$out" "missing  Herdr layout" "top-level doctor checks the bercail layout"
}

@test "worktrunk fallback installs a working wt from the Linux musl archive" {
  worktrunk_release_fallback
  assert_eq "https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-x86_64-unknown-linux-musl.tar.xz" \
    "$(head -n1 "$url_log" 2>/dev/null)" "worktrunk fallback asks for the musl .tar.xz asset"
  assert_eq "wt-stub" "$("$wt_out/bin/wt" 2>/dev/null)" "worktrunk fallback installs wt from worktrunk-<target>/"
}

@test "tuicr installer skips its prompt under --yes" {
  tuicr_installer_under_yes 1
  assert_eq "1" "$(cat "$tuicr_out/seen-1" 2>/dev/null)" "tuicr installer skips its prompt under --yes"
}

@test "tuicr installer still asks without --yes" {
  tuicr_installer_under_yes 0
  assert_eq "prompt" "$(cat "$tuicr_out/seen-0" 2>/dev/null)" "tuicr installer still asks without --yes"
}
