#!/usr/bin/env bats
# Layout config: defaults, write, and doctor follow the review command.

# shellcheck disable=SC2034 # YES, DRY_RUN and friends are read by the sourced libs.
# shellcheck disable=SC2329 # stubs replace lib functions the libs call.

setup() {
  load test_helper
  isolate
  mkdir -p "$XDG_CONFIG_HOME"
  # shellcheck source=/dev/null
  source "$ROOT/lib/common.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/detect.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/deps.sh"
  # shellcheck source=/dev/null
  source "$ROOT/lib/config.sh"

  export INSTALL_SRC="$ROOT"
  export BERCAIL_CONFIG_DIR="$XDG_CONFIG_HOME/bercail"
  export BERCAIL_USER_CONFIG="$BERCAIL_CONFIG_DIR/config.toml"
  unset EDITOR
  YES=1
  DRY_RUN=0

  info() { :; }
  warn() { printf '%s\n' "$*" >&2; }
}

assert_eq() {
  local expected="$1" actual="$2" msg="${3:-}"
  [[ "$expected" == "$actual" ]] || fail "${msg}: expected '$expected' got '$actual'"
}

assert_contains() {
  local haystack="$1" needle="$2" msg="${3:-}"
  [[ "$haystack" == *"$needle"* ]] || fail "${msg}: missing '$needle' in '$haystack'"
}

# doctor_dependencies on a host with every tool but tuicr, and review = "hunk",
# a tool bercail once installed and held to 0.20.1. Sets out and rc.
doctor_with_hunk_review() {
  local case_dir="$BATS_TEST_TMPDIR/doctor-hunk" cmd
  mkdir -p "$case_dir/bin" "$case_dir/home/.config/bercail"
  cat >"$case_dir/home/.config/bercail/config.toml" <<'EOF'
[layout]
review = "hunk"
EOF
  for cmd in herdr-app hc git wt bd fzf bgrep pi; do
    ln -s /bin/true "$case_dir/bin/$cmd"
  done
  # The config reader runs jq, so this one is real.
  ln -s "$(command -v jq)" "$case_dir/bin/jq"
  printf '#!/bin/sh\necho hunk 0.1.0\n' >"$case_dir/bin/hunk"
  chmod +x "$case_dir/bin/hunk"
  rc=0
  out="$(
    HOME="$case_dir/home" \
      XDG_CONFIG_HOME="$case_dir/home/.config" \
      BERCAIL_CONFIG_DIR="$case_dir/home/.config/bercail" \
      BERCAIL_USER_CONFIG="$case_dir/home/.config/bercail/config.toml" \
      PATH="$case_dir/bin:/usr/bin:/bin" \
      doctor_dependencies 2>&1
  )" || rc=$?
}

@test "detect_shell_name and shell_rc_for follow the SHELL variable" {
  SHELL=/bin/zsh
  assert_eq "zsh" "$(detect_shell_name)" "detect_shell_name follows zsh \$SHELL"
  assert_eq "${HOME}/.zshrc" "$(shell_rc_for zsh)" "zsh rc is ~/.zshrc"
  SHELL=/bin/bash
  assert_eq "bash" "$(detect_shell_name)" "detect_shell_name follows bash \$SHELL"
  assert_eq "${HOME}/.bashrc" "$(shell_rc_for bash)" "bash rc is ~/.bashrc"
}

@test "a new install writes [bstack] with the claude lead and no switch or agent command" {
  local cfg
  cfg="$(default_user_config)"
  assert_contains "$cfg" '[bstack]' \
    "a new install writes [bstack]"
  assert_contains "$cfg" 'lead = "claude"' \
    "a new install names the claude family for the lead"
  [[ "$cfg" != *'enabled'* ]] || fail "a new install has no bstack switch"
  [[ "$cfg" != *'command = '* ]] || fail "config has no agent command"
  # BSTACK_NEW_INSTALL was the --no-bstack switch. Nothing reads it.
  cfg="$(BSTACK_NEW_INSTALL=0 default_user_config)"
  assert_contains "$cfg" '[bstack]' \
    "the old switch variable does not drop [bstack]"
  assert_contains "$cfg" 'lead = "claude"' \
    "the lead stays when the old switch variable is set"
  [[ "$cfg" != *'enabled'* ]] || fail "the old switch variable does not write enabled"
}

@test "prompt_user_config writes the default review and [bstack] with no switch" {
  YES=1
  prompt_user_config
  assert_eq "tuicr" "$(read_layout_review)" "prompt_user_config writes the default review"
  grep -q 'lead = "claude"' "$BERCAIL_USER_CONFIG" \
    || fail "prompt_user_config writes the lead"
  if grep -q 'enabled' "$BERCAIL_USER_CONFIG"; then
    fail "prompt_user_config writes no bstack switch"
  fi
}

@test "default config turns on tuicr review with auto_review and pins no editor" {
  assert_contains "$(default_user_config)" 'review = "tuicr"' \
    "default config includes review"
  assert_contains "$(default_user_config)" 'auto_review = true' \
    "default config enables auto_review"
  [[ "$(default_user_config)" != *'editor = "fresh"'* ]] \
    || fail "default config must not pin fresh as the editor"
}

@test "read_layout_review is tuicr with no config, hunk diff for hunk, and any other command as written" {
  assert_eq "tuicr" "$(read_layout_review)" "no config"
  mkdir -p "$BERCAIL_CONFIG_DIR"
  printf '[bstack]\nreview = "not this one"\n[layout]\nreview = "hunk"\n' >"$BERCAIL_USER_CONFIG"
  assert_eq "hunk diff" "$(read_layout_review)" "hunk, and only the [layout] key"
  printf '[layout]\nreview = "lazygit --diff"\n' >"$BERCAIL_USER_CONFIG"
  assert_eq "lazygit --diff" "$(read_layout_review)" "another command"
}

@test "doctor takes the configured review command as it is: no tuicr, no minimum version" {
  doctor_with_hunk_review
  assert_eq "0" "$rc" "doctor exits 0 for a review command on PATH: $out"
  assert_contains "$out" "ok  hunk" "doctor accepts the configured command"
  [[ "$out" != *"missing  tuicr"* ]] || fail "doctor should not require tuicr when review names another command"
  [[ "$out" != *"required >="* ]] || fail "doctor holds a command bercail does not install to a version: $out"
}

@test "doctor names the config keys nothing reads, a [git] value that is no backend, and a line it cannot read" {
  local out
  mkdir -p "$BERCAIL_CONFIG_DIR"
  cat >"$BERCAIL_USER_CONFIG" <<'EOF'
[layout]
review = "tuicr"
reveiw = "hunk"
[bstack]
harness = "pi"
lead = "claude"
[agent]
command = "pi"
[shep]
session = "agent:sheep:main"
backend = "pi"
rollover = true
oops
[git]
"~/Work/a.b" = "gh"
"~/Work/c" = "github"
[policy."~/Work/a.b"]
commit = "allow"
merge = "yes"
[policy]
commit = "allow"
[desk_secrets."~/Work/a.b"]
op_service_account = "~/.config/bercail/secrets/a.op"
token = "ops_x"
EOF
  out="$(doctor_config)" || fail "an unread key is not a failure: $out"
  assert_eq '  unknown  [layout] reveiw (nothing reads it)
  unknown  [bstack] harness (nothing reads it)
  unknown  [agent] command (nothing reads it)
  unknown  [shep] session (nothing reads it)
  unknown  [shep] backend (nothing reads it)
  unread  config.toml line 13: not a key = value line
  unknown  [git] "~/Work/c" = github (use gh, gt, origin, or entire)
  unknown  [policy."~/Work/a.b"] commit (nothing reads it)
  unknown  [policy."~/Work/a.b"] merge (nothing reads it)
  unknown  [policy] commit (nothing reads it)
  unknown  [desk_secrets."~/Work/a.b"] token (nothing reads it)' "$out" "doctor notes"
}

@test "doctor has nothing to say about the config docs/config.md shows, the example, or a new install's" {
  local out
  mkdir -p "$BERCAIL_CONFIG_DIR"
  awk '/^```toml$/ { on = 1; next } /^```$/ { exit } on' "$ROOT/docs/config.md" >"$BERCAIL_USER_CONFIG"
  grep -q '^\[shep\]' "$BERCAIL_USER_CONFIG" || fail "did not find the documented config"
  out="$(doctor_config)"
  assert_eq "" "$out" "docs/config.md"
  cp "$ROOT/config/bercail/config.toml.example" "$BERCAIL_USER_CONFIG"
  out="$(doctor_config)"
  assert_eq "" "$out" "config.toml.example"
  default_user_config >"$BERCAIL_USER_CONFIG"
  out="$(doctor_config)"
  assert_eq "" "$out" "a new install"
}

@test "bercail config set from a terminal writes through a link, keeping it and its mode; with no terminal it writes nothing" {
  need node # config set is compiled
  local out rc=0 cfg="$BERCAIL_USER_CONFIG" real="$BATS_TEST_TMPDIR/dotfiles/config.toml"
  mkdir -p "$BERCAIL_CONFIG_DIR" "${real%/*}"
  printf '[shep]\nrollover = false # mine\n' >"$real"
  chmod 600 "$real"
  ln -s "$real" "$cfg"
  out="$(bash "$ROOT/bin/bercail" config set shep rollover true </dev/null 2>&1)" || rc=$?
  [[ "$rc" -eq 1 && "$out" == *"only from their terminal or on Shep's Decisions card"* ]] || fail "no terminal: rc=$rc out=$out"
  assert_eq $'[shep]\nrollover = false # mine' "$(cat "$real")" "with no terminal it wrote"
  out="$(on_tty bash "$ROOT/bin/bercail" config set shep rollover true)"
  [[ "$out" == "--- $cfg -> $real"$'\n'"+++ $cfg -> $real"$'\n'* ]] || fail "the diff names the link and its file: $out"
  [[ "$out" == *$'\n-rollover = false # mine\n+rollover = true # mine'* ]] || fail "the diff: $out"
  assert_eq $'[shep]\nrollover = true # mine' "$(cat "$real")" "from a terminal it writes"
  [[ -L "$cfg" && "$(stat -c %a "$real")" == 600 ]] || fail "the link or its mode changed"
}

@test "an unknown command, asked for help or not, is one line on stderr and exits 2" {
  local args rc out
  for args in nope "nope --help" "nope -h" --version; do
    rc=0
    # shellcheck disable=SC2086 # each word its own argument
    out="$(bash "$ROOT/bin/bercail" $args 2>"$BATS_TEST_TMPDIR/err")" || rc=$?
    [[ "$rc" -eq 2 && -z "$out" ]] || fail "$args: rc=$rc stdout=$out" || return
    assert_eq "error: unknown command: ${args%% *}; run bercail help" "$(cat "$BATS_TEST_TMPDIR/err")" "$args"
  done
}

@test "bercail help lists each command bercail dispatches" {
  local help cmd
  help="$(bash "$ROOT/bin/bercail" help)"
  while IFS= read -r cmd; do
    grep -q "^  $cmd " <<<"$help" || fail "bercail dispatches $cmd but bercail help leaves it out"
  done < <(sed -n '/^main() {/,/^}/s/^    \([a-z-]*\))$/\1/p' "$ROOT/bin/bercail")
}

@test "a bash usage error is its one line on stderr, with its command's prefix, and exits 2" {
  local args line rc out
  while IFS='|' read -r args line; do
    rc=0
    # shellcheck disable=SC2086 # each word its own argument
    out="$(cd "$HOME" && bash "$ROOT/bin/bercail" $args </dev/null 2>"$BATS_TEST_TMPDIR/err")" || rc=$?
    [[ "$rc" -eq 2 && -z "$out" ]] || fail "$args: rc=$rc stdout=$out stderr=$(cat "$BATS_TEST_TMPDIR/err")" || return
    assert_eq "$line" "$(cat "$BATS_TEST_TMPDIR/err")" "$args"
  done <<'USAGE'
sandbox|error: usage: bercail sandbox DIR -- CMD [ARGS...]
bstack status x|error: unknown option: x
update --bogus|error: unknown option: --bogus
shep brief|bercail shep: usage: bercail shep brief ISSUE [--repo DIR] [--budget CHARS]
todo step|bercail todo: usage: bercail todo step FILE#STEP [--repo DIR]
policy show --bogus|bercail policy: unknown option: --bogus
describe nope --bogus|bercail describe: unknown option: --bogus
describe nope --out|bercail describe: --out takes the file to write the text to
policy init --repo|bercail policy: --repo requires a value
scratch sweep --days 0|error: --days takes a whole number of days, 1 to 3650: 0
shep board x|bercail shep: usage: bercail shep board
shep queue --json x|bercail shep: usage: bercail shep queue [--repo DIR] [--json]
shep board-snapshot x|bercail shep: usage: bercail shep board
review-pr run --stack|error: --stack needs a value
review-pr ui --head|error: --head needs a value
USAGE
}

@test "help that fails to print exits 1, not as an unknown command, and a name is looked up as written" {
  local rc=0
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/awk"
  chmod +x "$BATS_TEST_TMPDIR/bin/awk"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash "$ROOT/bin/bercail" desk --help >/dev/null 2>"$BATS_TEST_TMPDIR/err" || rc=$?
  [[ "$rc" -eq 1 && ! -s "$BATS_TEST_TMPDIR/err" ]] || fail "desk --help with awk failing: rc=$rc $(cat "$BATS_TEST_TMPDIR/err")"
  rm -f "$BATS_TEST_TMPDIR/bin/awk"
  # 3 too: the lookup's own code for a command it does not list.
  for code in 1 3; do
    printf '#!/bin/sh\nexit %s\n' "$code" >"$BATS_TEST_TMPDIR/bin/cat"
    chmod +x "$BATS_TEST_TMPDIR/bin/cat"
    rc=0
    PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash "$ROOT/bin/bercail" desk --help >/dev/null 2>"$BATS_TEST_TMPDIR/err" || rc=$?
    rm -f "$BATS_TEST_TMPDIR/bin/cat"
    [[ "$rc" -eq 1 && ! -s "$BATS_TEST_TMPDIR/err" ]] || fail "desk --help with cat exiting $code: rc=$rc $(<"$BATS_TEST_TMPDIR/err")" || return
  done
  rc=0
  bash "$ROOT/bin/bercail" '\150elp' --help >/dev/null 2>"$BATS_TEST_TMPDIR/err" || rc=$?
  [[ "$rc" -eq 2 ]] || fail "an escaped name is not help: rc=$rc"
  assert_eq 'error: unknown command: \150elp; run bercail help' "$(cat "$BATS_TEST_TMPDIR/err")" "its line"
}

@test "a --help or -h before -- prints the command's usage and exits 0, from a clone or a deployed CLI, and runs nothing" {
  local cmd flag out rc tool before bercail deployed="$BATS_TEST_TMPDIR/deployed/bercail"
  local -a asks=()
  for tool in hc pi npm curl mise tuicr wt bd claude; do
    printf '#!/bin/sh\necho "%s $*" >>"%s"\n' "$tool" "$BATS_TEST_TMPDIR/calls" >"$BATS_TEST_TMPDIR/bin/$tool"
    chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
  done
  # Deployed: no install.sh beside it and no compiled bercail, its lib under HOME.
  mkdir -p "${deployed%/*}" "$HOME/.local/share/bercail"
  cp "$ROOT/bin/bercail" "$deployed"
  cp -RL "$ROOT/lib" "$HOME/.local/share/bercail/lib"
  before="$(find "$HOME" | sort)"
  while IFS= read -r cmd; do
    asks+=("$cmd --help" "$cmd -h")
  done < <(sed -n '/^main() {/,/^}/s/^    \([a-z-]*\))$/\1/p' "$ROOT/bin/bercail")
  # Verbs that run despite their words, at any depth (shep run starts Shep).
  asks+=("shep run --help" "shep question expire --help" "routine run verify -h" "install --client box --help")
  for bercail in "$ROOT/bin/bercail" "$deployed"; do
    for flag in "${asks[@]}"; do
      read -ra flag <<<"$flag"
      cmd="${flag[0]}" rc=0
      out="$(cd "$HOME" && PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash "$bercail" "${flag[@]}" 2>&1)" || rc=$?
      [[ "$rc" -eq 0 ]] || fail "$bercail ${flag[*]} exits $rc: $out" || return
      [[ "$out" == "bercail $cmd "* ]] || fail "$bercail ${flag[*]} does not print its usage: $out" || return
    done
  done
  # Help that fails to print (a closed pipe kills its awk) still runs nothing.
  mkdir -p "$BATS_TEST_TMPDIR/sigpipe"
  printf '#!/bin/sh\nexit 141\n' >"$BATS_TEST_TMPDIR/sigpipe/awk"
  chmod +x "$BATS_TEST_TMPDIR/sigpipe/awk"
  rc=0
  (cd "$HOME" && PATH="$BATS_TEST_TMPDIR/sigpipe:$BATS_TEST_TMPDIR/bin:$PATH" \
    bash "$ROOT/bin/bercail" reconfigure --help >/dev/null 2>&1) || rc=$?
  assert_eq 1 "$rc" "reconfigure --help whose help fails"
  # bercail -h --help is still bercail help.
  out="$(bash "$ROOT/bin/bercail" -h --help)" || fail "bercail -h --help: $out" || return
  [[ "$out" == "bercail v"* ]] || fail "bercail -h --help is not bercail help: $out"
  assert_eq "$before" "$(find "$HOME" | sort)" "--help wrote to HOME"
  [[ ! -e "$BATS_TEST_TMPDIR/calls" ]] || fail "--help ran tools: $(cat "$BATS_TEST_TMPDIR/calls")"
  # Past --, the words are the command sandbox runs. It prints each word it got,
  # with sh's builtin printf: uutils' printf (Ubuntu 26.04) takes --help as its own.
  printf '#!/bin/sh\nprintf "[%%s]" "$@"\n' >"$BATS_TEST_TMPDIR/argv"
  chmod +x "$BATS_TEST_TMPDIR/argv"
  out="$(bash "$ROOT/bin/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- "$BATS_TEST_TMPDIR/argv" --help -h)"
  assert_eq "[--help][-h]" "$out" "sandbox's command gets its --help and -h"
}

@test "doctor checks the Herdr app and herdr-core" {
  doctor_with_hunk_review
  assert_contains "$out" "ok  herdr-app" "doctor checks the Herdr app"
  assert_contains "$out" "ok  hc" "doctor checks herdr-core"
}

@test "ensure_tuicr_watch_config adds diff watch and keeps an existing theme" {
  mkdir -p "$XDG_CONFIG_HOME/tuicr"
  printf 'theme = "dark"\n' >"$XDG_CONFIG_HOME/tuicr/config.toml"
  ensure_tuicr_watch_config
  grep -q 'theme = "dark"' "$XDG_CONFIG_HOME/tuicr/config.toml" \
    || fail "ensure_tuicr_watch_config must keep an existing theme"
  grep -q 'diff_watch_interval_ms = 1000' "$XDG_CONFIG_HOME/tuicr/config.toml" \
    || fail "ensure_tuicr_watch_config should add diff watch to an existing config"
}
