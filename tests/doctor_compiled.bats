#!/usr/bin/env bats
# The compiled doctor (src/commands/doctor.ts) against bash's on the same host:
# each section the port has prints what bash prints, line for line, up to
# where the port stops and says so. Each case is its own HOME, and PATH holds
# only the stand-ins and the shell utilities bash needs, never the host's tools.

setup() {
  load test_helper
  isolate
  need node jq
  BIN="$BATS_TEST_TMPDIR/tools" UTIL="$BATS_TEST_TMPDIR/util"
  mkdir -p "$BIN" "$UTIL" "$HOME/.config/bercail" "$HOME/.local/share/bercail"
  local cmd
  for cmd in bash sh env cat sed grep awk jq mktemp dirname basename uname cmp sort head tail tr wc cut \
    date rm mkdir ls readlink find stat id sleep touch chmod ln cp mv timeout setsid; do
    ! command -v "$cmd" >/dev/null || ln -s "$(command -v "$cmd")" "$UTIL/$cmd"
  done
  ln -s "$BATS_TEST_TMPDIR/bin/node" "$UTIL/node"
}

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: '$2' not in: $1"; }

# A stand-in for CMD that prints OUT for --version.
tool() {
  printf '#!/bin/sh\necho "%s"\n' "${2:-}" >"$BIN/$1"
  chmod +x "$BIN/$1"
}

# Both doctors. Bash's output up to the first section the port lacks (the
# worktrunk helper, or a client's Herdr app) must be the compiled one's, less
# its last line, which says the rest is not checked. Sets out and rc, the
# compiled one's.
same_as_bash() {
  local bash_out ported last
  bash_out="$(PATH="$BIN:$UTIL" SHELL=/bin/bash "$ROOT/bin/bercail" doctor 2>/dev/null |
    awk '/^  [a-z]+  herdr-layout\.sh/ || /^Herdr app:$/ { exit } { print }')" || true
  out="$(PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>&1)" && rc=0 || rc=$?
  ported="$(head -n -1 <<<"$out")" last="$(tail -n 1 <<<"$out")"
  assert_eq "$bash_out" "$ported" "the compiled doctor prints what bash prints" || return
  assert_contains "$last" "  unchecked  " "the compiled doctor says what it did not check"
}

@test "a healthy host and a config.toml with problems print as bash prints them" {
  local cmd
  for cmd in herdr-app hc git bd fzf pi my-review; do tool "$cmd"; done
  tool wt "wt v0.83.0"
  printf '# >>> bercail\n# <<< bercail\n' >"$HOME/.bashrc"
  cat >"$HOME/.config/bercail/config.toml" <<'EOF'
[layout]
review = "my-review --flag"
colour = "red"
[git]
"~/Work/a" = "gh"
"~/Work/b" = "svn"
[policy."~/Work/a"]
push = "main"
merge_style = "squash"
[broken
EOF
  same_as_bash
  assert_eq 0 "$rc" "nothing missing passes"
  assert_contains "$out" "unknown  [git] \"~/Work/b\" = svn" "a [git] value that is no backend is named"
}

@test "missing and old tools, no shell block, and a statechart with no tla-ts print as bash prints them" {
  local cmd
  for cmd in herdr git bd fzf; do tool "$cmd"; done
  tool wt "wt 0.79.9"
  tool tuicr "tuicr 0.28.0"
  printf '[bstack]\nstatechart = "true\\n"\n[layout]\nreview = "hunk"\nreview = "tuicr\\n"\n' >"$HOME/.config/bercail/config.toml"
  same_as_bash
  assert_eq 1 "$rc" "missing tools fail"
  assert_contains "$out" "wrong  herdr is the Herdr terminal" "the herdr terminal is named"
  assert_contains "$out" "outdated  tuicr" "the last [layout] review wins, and an old tuicr is named"
  assert_contains "$out" "missing  statechart's tla-ts" "the statechart's tla-ts is named"
}

@test "a client install prints its header and dependencies as bash prints them" {
  tool herdr-app
  printf 'client\n' >"$HOME/.local/share/bercail/install-mode"
  same_as_bash
  assert_eq 1 "$rc" "a client with no hc fails"
  assert_contains "$out" "client install" "the client header"
  assert_contains "$out" "missing  hc" "hc is named"
}

# [bstack] statechart on, with tla-ts installed and Lean's sysroot at $1.
statechart_with_lean() {
  local share="$HOME/.local/share/bercail"
  for cmd in herdr-app hc git bd fzf pi tuicr; do tool "$cmd"; done
  tool wt "wt v0.83.0"
  printf '[bstack]\nstatechart = true\n' >"$HOME/.config/bercail/config.toml"
  : >"$BATS_TEST_TMPDIR/cli.js"
  printf 'TLA_TS=%s\nLEAN_SYSROOT=%s\n' "$BATS_TEST_TMPDIR/cli.js" "$1" >"$share/statechart.env"
}

@test "a statechart with tla-ts but no Lean prints as bash prints it" {
  statechart_with_lean "$BATS_TEST_TMPDIR/no-lean"
  same_as_bash
  assert_contains "$out" "missing  statechart's Lean 4" "the missing Lean is named"
}

@test "a statechart with tla-ts and Lean prints as bash prints it" {
  local lean="$BATS_TEST_TMPDIR/lean"
  mkdir -p "$lean/bin"
  printf '#!/bin/sh\n' >"$lean/bin/lean"
  printf '#!/bin/sh\n' >"$lean/bin/lake"
  chmod +x "$lean/bin/lean" "$lean/bin/lake"
  statechart_with_lean "$lean"
  same_as_bash
  assert_contains "$out" "ok  statechart (tla-ts $BATS_TEST_TMPDIR/cli.js; Lean $lean)" "tla-ts and Lean are named"
}

@test "a statechart.env whose last LEAN_SYSROOT is empty prints as bash prints it" {
  local lean="$BATS_TEST_TMPDIR/lean"
  mkdir -p "$lean/bin"
  printf '#!/bin/sh\n' >"$lean/bin/lean"
  printf '#!/bin/sh\n' >"$lean/bin/lake"
  chmod +x "$lean/bin/lean" "$lean/bin/lake"
  statechart_with_lean "$lean"
  printf 'LEAN_SYSROOT=\n' >>"$HOME/.local/share/bercail/statechart.env"
  same_as_bash
  assert_contains "$out" "ok  statechart" "bash's \$(...) drops the empty line's break, so Lean is found"
}
