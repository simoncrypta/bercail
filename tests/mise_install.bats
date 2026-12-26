#!/usr/bin/env bats
# bats file_tags=smoke
# Isolated mise / omarchy-pkg install tests. Never invoke a real herdr or mise.

# shellcheck disable=SC2016 # single-quoted text is literal stub and installer code.
# shellcheck disable=SC2030,SC2031 # env set in a subshell stays there on purpose; helpers set out and rc.
# shellcheck disable=SC2329 # stubs replace lib functions the libs call.

setup() {
  load test_helper
  isolate
  export OMARCHY_PATH=""
  # shellcheck source=/dev/null
  source "$ROOT/lib/detect.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/deps.sh"

  info() { :; }
  warn() { printf '%s\n' "$*" >&2; }
  has_brew() { return 1; }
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

isolated_sys() {
  local dest="$1" cmd
  mkdir -p "$dest"
  for cmd in bash cat chmod mkdir mktemp rm mv cp ln true false env sleep kill; do
    if [[ -x "/usr/bin/$cmd" ]]; then
      ln -s "/usr/bin/$cmd" "$dest/$cmd"
    elif [[ -x "/bin/$cmd" ]]; then
      ln -s "/bin/$cmd" "$dest/$cmd"
    fi
  done
}

with_isolated_path() {
  local case_dir="$1"
  shift
  (
    export HOME="$case_dir/home"
    export PATH="$case_dir/home/.local/bin:$case_dir/bin:$case_dir/sys"
    export MISE_CALL_LOG="$case_dir/mise.log"
    export OMARCHY_CALL_LOG="${case_dir}/omarchy.log"
    case "$(command -v mise)" in
      "$case_dir"/bin/mise) ;;
      *)
        printf 'refusing to run: mise resolved to %s\n' "$(command -v mise)" >&2
        exit 90
        ;;
    esac
    if command -v herdr >/dev/null 2>&1; then
      printf 'refusing to run: herdr is visible on isolated PATH\n' >&2
      exit 91
    fi
    "$@"
  )
}

# mise_can_install's exit status for $1 with mise present.
mise_can_install_rc() {
  local rc
  (
    has_mise() { return 0; }
    mise_can_install "$1"
  ) && rc=0 || rc=$?
  printf '%s' "$rc"
}

@test "mise_can_install takes a registry spec and leaves herdr and git to their own installers" {
  assert_eq "0" "$(mise_can_install_rc github:agavra/tuicr)" "mise_can_install allows tuicr github spec"
  assert_eq "1" "$(mise_can_install_rc herdr)" "mise_can_install skips herdr (the Herdr app comes from herdr.dev)"
  assert_eq "1" "$(mise_can_install_rc git)" "mise_can_install skips git (no registry probe)"
}

@test "install_dep installs jq via mise use -g jq, past its 24-hour hold, and skips omarchy pkg" {
  local case_dir="$BATS_TEST_TMPDIR/dep-mise" rc
  mkdir -p "$case_dir/bin" "$case_dir/home/.local/bin"
  isolated_sys "$case_dir/sys"
  : >"$case_dir/mise.log"
  : >"$case_dir/omarchy.log"
  cat >"$case_dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
printf '%s\n' "${MISE_MINIMUM_RELEASE_AGE-unset}" >>"$MISE_CALL_LOG.age"
if [ "$1" = "use" ] && [ "$2" = "-g" ] && [ "$3" = "jq" ]; then
  printf '%s\n' '#!/bin/sh' 'exit 0' >"$HOME/.local/bin/jq"
  chmod +x "$HOME/.local/bin/jq"
  exit 0
fi
exit 1
EOF
  cat >"$case_dir/bin/omarchy" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$OMARCHY_CALL_LOG"
exit 99
EOF
  chmod +x "$case_dir/bin/mise" "$case_dir/bin/omarchy"

  if with_isolated_path "$case_dir" install_dep jq; then rc=0; else rc=$?; fi
  assert_eq "0" "$rc" "install_dep installs jq via mise"
  assert_contains "$(<"$case_dir/mise.log")" "use -g jq" "install_dep calls mise use -g jq"
  # mise holds a release back 24 h; a release out today must still install.
  assert_eq "0s" "$(<"$case_dir/mise.log.age")" "mise use runs with MISE_MINIMUM_RELEASE_AGE=0s"
  assert_eq "" "$(<"$case_dir/omarchy.log")" "mise-first install_dep skips omarchy pkg"
}

@test "Omarchy installs git via omarchy pkg add when mise cannot" {
  local case_dir="$BATS_TEST_TMPDIR/omarchy-pkg" rc
  mkdir -p "$case_dir/bin" "$case_dir/home/.local/share/omarchy" "$case_dir/home/.local/bin"
  isolated_sys "$case_dir/sys"
  : >"$case_dir/mise.log"
  : >"$case_dir/omarchy.log"
  cat >"$case_dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
exit 1
EOF
  cat >"$case_dir/bin/omarchy" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$OMARCHY_CALL_LOG"
if [ "$1" = "pkg" ] && [ "$2" = "add" ] && [ "$3" = "git" ]; then
  printf '%s\n' '#!/bin/sh' 'exit 0' >"$HOME/.local/bin/git"
  chmod +x "$HOME/.local/bin/git"
  exit 0
fi
exit 1
EOF
  chmod +x "$case_dir/bin/mise" "$case_dir/bin/omarchy"

  if with_isolated_path "$case_dir" install_dep git; then rc=0; else rc=$?; fi
  assert_eq "0" "$rc" "Omarchy installs git via omarchy pkg add"
  assert_contains "$(<"$case_dir/omarchy.log")" "pkg add git" \
    "Omarchy path calls omarchy pkg add git"
}

@test "ensure_pi installs pi via mise use -g pi" {
  local case_dir="$BATS_TEST_TMPDIR/pi-mise" rc
  mkdir -p "$case_dir/bin" "$case_dir/home/.local/bin"
  isolated_sys "$case_dir/sys"
  : >"$case_dir/mise.log"
  cat >"$case_dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
if [ "$1" = "use" ] && [ "$2" = "-g" ] && [ "$3" = "pi" ]; then
  printf '%s\n' '#!/bin/sh' 'exit 0' >"$HOME/.local/bin/pi"
  chmod +x "$HOME/.local/bin/pi"
  exit 0
fi
exit 1
EOF
  chmod +x "$case_dir/bin/mise"

  if with_isolated_path "$case_dir" ensure_pi; then rc=0; else rc=$?; fi
  assert_eq "0" "$rc" "ensure_pi installs pi via mise"
  assert_contains "$(<"$case_dir/mise.log")" "use -g pi" \
    "ensure_pi calls mise use -g pi"
}

@test "only [beads] dolt = true installs Dolt, once, without opening a store" {
  local dir="$BATS_TEST_TMPDIR/dolt"
  mkdir -p "$dir/bin" "$dir/home/.local/bin"
  isolated_sys "$dir/sys"
  ln -s "$(command -v awk)" "$dir/sys/awk"
  ln -s "$(command -v dirname)" "$dir/sys/dirname"
  export BERCAIL_USER_CONFIG="$dir/config.toml" LOCAL_BIN="$dir/home/.local/bin"
  cat >"$dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
ln -s /bin/true "$HOME/.local/bin/dolt"
EOF
  printf '#!/bin/sh\necho bd >>"$MISE_CALL_LOG"\n' >"$dir/bin/bd"
  chmod +x "$dir/bin/"*
  printf '[beads]\ndolt = false\n' >"$BERCAIL_USER_CONFIG"
  with_isolated_path "$dir" ensure_dolt
  [[ ! -e "$dir/mise.log" ]]
  printf '[beads]\ndolt = true\n' >"$BERCAIL_USER_CONFIG"
  with_isolated_path "$dir" ensure_dolt
  with_isolated_path "$dir" ensure_dolt
  assert_eq 'use -g github:dolthub/dolt@2.8.6' "$(<"$dir/mise.log")" 'only install the missing binary'
}

@test "ensure_dolt deploys bercail's launcher beside the real dolt, and keeps a dolt of the user's own" {
  local dir="$BATS_TEST_TMPDIR/launcher" out
  mkdir -p "$dir/bin" "$dir/home/.local/bin"
  isolated_sys "$dir/sys"
  ln -s "$(command -v awk)" "$dir/sys/awk"
  ln -s "$(command -v dirname)" "$dir/sys/dirname"
  ln -s "$(command -v grep)" "$dir/sys/grep"
  export BERCAIL_USER_CONFIG="$dir/config.toml" LOCAL_BIN="$dir/home/.local/bin"
  printf '[beads]\ndolt = true\n' >"$BERCAIL_USER_CONFIG"
  deploy_install_file() { cp "$ROOT/$1" "$2"; }
  # mise puts the binary in a folder of its own, not in ~/.local/bin.
  cat >"$dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
printf '#!/bin/sh\necho real "$@"\n' >"${0%/*}/dolt"
chmod +x "${0%/*}/dolt"
EOF
  chmod +x "$dir/bin/mise"
  with_isolated_path "$dir" ensure_dolt
  # The launcher alone must not count as a dolt: with the binary gone, mise installs again.
  rm -f "$dir/bin/dolt"
  with_isolated_path "$dir" ensure_dolt
  assert_eq $'use -g github:dolthub/dolt@2.8.6\nuse -g github:dolthub/dolt@2.8.6' "$(<"$dir/mise.log")" 'a missing binary'
  assert_eq 'real version' "$(with_isolated_path "$dir" "$LOCAL_BIN/dolt" version)" 'the launcher runs the binary'

  # Nor does a link to the launcher.
  rm -f "$dir/bin/dolt"
  ln -s "$LOCAL_BIN/dolt" "$dir/bin/dolt"
  printf '#!/bin/sh\nexit 1\n' >"$dir/bin/mise"
  out="$(with_isolated_path "$dir" ensure_dolt 2>&1)"
  assert_contains "$out" 'missing dolt' 'a link'
  # A shim that has nothing to run is what the launcher would run, though a good dolt comes after it.
  rm -f "$dir/bin/dolt" "$LOCAL_BIN/dolt"
  printf '#!/bin/sh\nexit 127\n' >"$dir/bin/dolt"
  printf '#!/bin/sh\necho real\n' >"$dir/sys/dolt"
  chmod +x "$dir/bin/dolt" "$dir/sys/dolt"
  out="$(with_isolated_path "$dir" ensure_dolt 2>&1)"
  assert_contains "$out" 'missing dolt' 'says the install failed'
  [[ ! -e "$LOCAL_BIN/dolt" ]] || fail 'a launcher with nothing to run'

  rm -f "$dir/bin/dolt"
  printf '#!/bin/sh\necho real\n' >"$dir/bin/dolt"
  chmod +x "$dir/bin/dolt"
  printf '#!/bin/sh\necho mine\n' >"$LOCAL_BIN/dolt"
  out="$(with_isolated_path "$dir" ensure_dolt 2>&1)"
  assert_contains "$out" "$LOCAL_BIN/dolt is not bercail's" 'says why it keeps it'
  assert_contains "$(<"$LOCAL_BIN/dolt")" 'echo mine' "the user's dolt stays"
}

@test "ensure_mise_shims puts mise shims ahead of brew" {
  local case_dir="$BATS_TEST_TMPDIR/shim-order" got
  mkdir -p "$case_dir/home/.local/share/mise/shims" \
    "$case_dir/home/.local/bin" "$case_dir/homebrew/bin"
  got="$(
    HOME="$case_dir/home" PATH="$case_dir/homebrew/bin:/usr/bin"
    ensure_mise_shims
    printf '%s' "$PATH"
  )"
  case "$got" in
    "$case_dir/home/.local/share/mise/shims":*) ;;
    *) fail "ensure_mise_shims puts mise shims ahead of brew (got $got)" ;;
  esac
}

@test "dry-run maybe_mise_install succeeds without invoking mise when the binary is missing" {
  local case_dir="$BATS_TEST_TMPDIR/mise-dry" rc
  mkdir -p "$case_dir/bin" "$case_dir/home/.local/bin"
  isolated_sys "$case_dir/sys"
  : >"$case_dir/mise.log"
  cat >"$case_dir/bin/mise" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_CALL_LOG"
exit 0
EOF
  chmod +x "$case_dir/bin/mise"

  if (
    export HOME="$case_dir/home"
    export PATH="$case_dir/bin:$case_dir/sys"
    export MISE_CALL_LOG="$case_dir/mise.log"
    export DRY_RUN=1
    maybe_mise_install jq jq
  ); then
    rc=0
  else
    rc=$?
  fi
  assert_eq "0" "$rc" "dry-run maybe_mise_install succeeds when the binary is missing"
  assert_eq "" "$(<"$case_dir/mise.log")" \
    "dry-run maybe_mise_install does not invoke mise"
}

@test "shell marker puts mise shims on PATH after brew shellenv, its fallback" {
  local content brew_pos mise_pos
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/shell-rc.sh"
  brew_shellenv_snippet() { printf '%s\n' 'eval "$(/opt/homebrew/bin/brew shellenv)"'; }
  content="$(marker_block_content bash)"
  assert_contains "$content" '.local/share/mise/shims' \
    "shell marker puts mise shims on PATH"
  assert_contains "$content" 'brew shellenv' \
    "shell marker keeps brew shellenv as a fallback"
  brew_pos="${content%%brew shellenv*}"
  mise_pos="${content%%mise/shims*}"
  ((${#brew_pos} < ${#mise_pos})) \
    || fail "shell marker evals brew shellenv before prepending mise shims"
}
