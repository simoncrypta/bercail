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

# Both doctors. Bash's output through its Herdr keys line and the conflicts
# and shadowed Pi keys after it, the last check the port has, must be the
# compiled one's, less its last line, which says the rest is not checked.
# Sets out and rc, the compiled one's.
same_as_bash() {
  local bash_out ported last
  bash_out="$(PATH="$BIN:$UTIL" SHELL=/bin/bash "$ROOT/bin/bercail" doctor 2>/dev/null |
    awk 'keys && !/^  (conflict  Herdr|shadowed) / { exit } { print } /^  [a-z]+  Herdr keys / { keys = 1 }')" || true
  out="$(PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>&1)" && rc=0 || rc=$?
  ported="$(head -n -1 <<<"$out")" last="$(tail -n 1 <<<"$out")"
  assert_eq "$bash_out" "$ported" "the compiled doctor prints what bash prints" || return
  assert_contains "$last" "  unchecked  " "the compiled doctor says what it did not check"
}

# A tree install.sh records as the source (install.sh and config/), at $1,
# its herdr-layout.sh $2 with its escapes expanded.
source_tree() {
  mkdir -p "$1/config/worktrunk"
  : >"$1/install.sh"
  printf '%b' "$2" >"$1/config/worktrunk/herdr-layout.sh"
}

# worktrunk's herdr-layout.sh: $1 with its escapes expanded.
installed_helper() {
  mkdir -p "$HOME/.config/worktrunk"
  printf '%b' "$1" >"$HOME/.config/worktrunk/herdr-layout.sh"
}

# bercail's keys.json at $1: the shipped one, its layout:bercail section
# merged with $2.
shipped_keys() {
  mkdir -p "$(dirname "$1")"
  jq --argjson more "$2" '.["layout:bercail"] += $more' "$ROOT/bercail/keys.json" >"$1"
}

# Pi's default app.* keys, as lib/doctor.sh lists them.
pi_defaults() (
  source "$ROOT/lib/doctor.sh"
  printf '%s\n' "$PI_APP_KEYS"
)

@test "a healthy host and a config.toml with problems print as bash prints them" {
  local cmd
  for cmd in herdr-app hc git bd fzf pi my-review; do tool "$cmd"; done
  tool wt "wt v0.83.0"
  printf '# >>> bercail\n# <<< bercail\n' >"$HOME/.bashrc"
  source_tree "$HOME/.local/share/bercail/release" 'helper\n'
  installed_helper 'helper\n'
  mkdir -p "$HOME/.config/herdr-app/layouts"
  printf '{ not json' >"$BATS_TEST_TMPDIR/layout.json"
  ln -s "$BATS_TEST_TMPDIR/layout.json" "$HOME/.config/herdr-app/layouts/bercail.json"
  cp -R "$ROOT/bercail/mods" "$HOME/.config/herdr-app/"
  ln -sf "$ROOT/bercail/mods/bercail-pane/LICENSE" "$HOME/.config/herdr-app/mods/bercail-pane/LICENSE"
  cp "$ROOT/bercail/keys.json" "$HOME/.config/herdr-app/"
  shipped_keys "$HOME/.local/share/bercail/herdr-app/keys.json" \
    '{"ctrl-shift-c":"x","new-key":"a\nb\r","ctrl-shift-r":{"was":[1]}}'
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
  assert_contains "$out" $'\n  ok  herdr-layout.sh\n' "the helper matches the release"
  assert_contains "$out" 'Herdr key ctrl-shift-r: yours is bercail-desk.review (bercail: {"was":[1]})' \
    "a conflict with the saved keys prints in jq's rendering"
  assert_contains "$out" $'Herdr key new-key: not in layout:bercail (bercail: a\n  conflict  Herdr b\r)\n  shadowed  ' \
    "a line break in a value starts a conflict line; a carriage return stays"
  assert_contains "$out" "  shadowed  Pi app.models.reorderUp (alt+up): the bercail layout takes alt-up for bercail-desk.space-prev; bind it to another key in $HOME/.pi/agent/keybindings.json" \
    "a Pi key the shipped layout takes is named after the conflicts"

  # A byte pathname and its UTF-8 replacement-character alias name different trees.
  export LC_ALL=C
  local src="$BATS_TEST_TMPDIR/src"$'\377'
  source_tree "$BATS_TEST_TMPDIR/src"$'\357\277\275' 'helper\n'
  printf '%s\n' "$src" >"$HOME/.local/share/bercail/source-path"
  if mkdir "$src" 2>/dev/null; then
    source_tree "$src" 'stale\n'
    mkdir -p "$src/bercail/mods/bercail-desk"
    printf 'stale\n' >"$src/bercail/mods/bercail-desk/mod.json"
    shipped_keys "$src/bercail/keys.json" '{"from-src":1}'
    same_as_bash
    assert_eq 1 "$rc" "stale helper fails"
    assert_contains "$out" "  stale  herdr-layout.sh (run ./install.sh from $src)" "the name's bytes are printed unchanged"
    assert_contains "$out" "conflict  Herdr key from-src: not in layout:bercail (bercail: 1)" "the source's keys.json comes first"
    [[ "$out" != *"new-key"* ]] || fail "the saved keys.json is not read when the source has one"
  else
    [[ "$(uname)" != Linux ]] || fail "Linux refused a directory named in bytes" || return
    same_as_bash
    assert_eq 0 "$rc" "no source found passes"
  fi
}

@test "missing and old tools, no shell block, and a statechart with no tla-ts print as bash prints them" {
  local cmd
  for cmd in herdr git bd fzf; do tool "$cmd"; done
  tool wt "wt 0.79.9"
  tool tuicr "tuicr 0.28.0"
  printf '[bstack]\nstatechart = "true\\n"\n[layout]\nreview = "hunk"\nreview = "tuicr\\n"\n' >"$HOME/.config/bercail/config.toml"
  export HERDR_APP_CONFIG_DIR=
  same_as_bash
  assert_eq 1 "$rc" "missing tools fail"
  assert_contains "$out" "wrong  herdr is the Herdr terminal" "the herdr terminal is named"
  assert_contains "$out" "outdated  tuicr" "the last [layout] review wins, and an old tuicr is named"
  assert_contains "$out" "missing  statechart's tla-ts" "the statechart's tla-ts is named"
  assert_contains "$out" "missing  herdr-layout.sh" "no helper is named"
  assert_contains "$out" "missing  Herdr keys layout:bercail in $HOME/.config/herdr-app/keys.json" "no keys.json is named"
}

@test "a client install prints its header and dependencies as bash prints them" {
  tool herdr-app
  tool pi
  printf 'client\n' >"$HOME/.local/share/bercail/install-mode"
  mkdir -p "$BATS_TEST_TMPDIR/x"
  export HERDR_APP_CONFIG_DIR="$BATS_TEST_TMPDIR//x/../herdr/"
  mkdir -p "$BATS_TEST_TMPDIR/herdr"
  printf '%s [] %s { not json' '{"layout:bercail":{"ctrl-p":"act\nion","ctrl-x":"x","alt-enter":"y"},"terminal":{"ctrl-x":"terminal"}}' \
    '{"layout:bercail":{"ctrl-s":"z"}}' >"$BATS_TEST_TMPDIR/herdr/keys.json"
  export PI_CODING_AGENT_DIR="$BATS_TEST_TMPDIR/pi"
  mkdir -p "$PI_CODING_AGENT_DIR"
  printf '%s\n' '{"app.custom":["alt+return",1],"app.model.select":"ctrl+p","tui.select":"ctrl+p"}' \
    >"$PI_CODING_AGENT_DIR/keybindings.json"
  same_as_bash
  assert_eq 1 "$rc" "a client with no hc fails"
  assert_contains "$out" "missing  Herdr keys layout:bercail in $HERDR_APP_CONFIG_DIR/keys.json" "keys.json that is no JSON is named"
  assert_contains "$out" "shadowed  Pi app.custom (alt+enter): the bercail layout takes alt-enter for y; bind it to another key in $PI_CODING_AGENT_DIR/keybindings.json" \
    "a custom key in Pi's keybindings.json is named, from the JSON before the bad one"
  assert_contains "$out" "(ctrl+s): the bercail layout takes ctrl-s for z" "a JSON value jq cannot index ends only its own lines"
  assert_contains "$out" $'Pi app.model.select (ctrl+p): the bercail layout takes ctrl-p for act\n  shadowed  ion; bind' \
    "a line break in an action starts a shadowed line"
  [[ "$out" != *"(ctrl+x)"* ]] || fail "a key the terminal hands to the program reaches Pi"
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

@test "a statechart with tla-ts but no Lean, and a stale helper, print as bash prints them" {
  statechart_with_lean "$BATS_TEST_TMPDIR/no-lean"
  export LC_ALL=C
  cd "$BATS_TEST_TMPDIR"
  local src=$'\357\273\277clone'
  source_tree clone '\0376\n'
  source_tree "$src" '\0377\n'
  printf '%s\n\n' "$src" >"$HOME/.local/share/bercail/source-path"
  installed_helper '\0376\n'
  # .. after a link is the link target's parent, as the kernel takes it.
  mkdir -p real/inner real/herdr/layouts
  : >real/herdr/layouts/bercail.json
  cp "$ROOT/bercail/keys.json" real/herdr/
  ln -s real/inner link
  export HERDR_APP_CONFIG_DIR=link/../herdr
  same_as_bash
  assert_contains "$out" "missing  statechart's Lean 4" "the missing Lean is named"
  assert_contains "$out" "stale  herdr-layout.sh (run ./install.sh from $src)" "the BOM belongs to the path; the helper bytes differ"
  assert_contains "$out" "ok  Herdr keys layout:bercail" "jq reads keys.json where the kernel resolves .. after a link"
}

@test "a statechart with tla-ts and Lean prints as bash prints it" {
  local lean="$BATS_TEST_TMPDIR/lean"
  mkdir -p "$lean/bin"
  printf '#!/bin/sh\n' >"$lean/bin/lean"
  printf '#!/bin/sh\n' >"$lean/bin/lake"
  chmod +x "$lean/bin/lean" "$lean/bin/lake"
  statechart_with_lean "$lean"
  mkdir -p "$HOME/.config/herdr-app"
  # The layout takes each of Pi's default keys, written Herdr's way.
  pi_defaults | jq '{"layout:bercail": ([.[] | strings, arrays[] | gsub("\\+"; "-") | {(.): "pi"}] | add
    + {"ctrl-shift-a": "other"}), "layout:other": {"ctrl-shift-a": "bercail-desk.agent"}}' \
    >"$HOME/.config/herdr-app/keys.json"
  same_as_bash
  assert_contains "$out" "missing  Herdr keys layout:bercail" "the agent action in a different layout does not satisfy the binding"
  assert_eq "$(pi_defaults | jq '[.[] | strings, arrays[]] | length')" "$(grep -c '^  shadowed  Pi app\.' <<<"$out")" \
    "each of Pi's default keys is named, after a failed agent binding"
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
  mkdir -p "$HOME/.config/herdr-app"
  printf '{}\n{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent"},"terminal":{"alt-up":1}}' \
    >"$HOME/.config/herdr-app/keys.json"
  mkdir -p "$HOME/.local/share/bercail/herdr-app"
  printf '{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent","alt-up":"up"}} []' \
    >"$HOME/.local/share/bercail/herdr-app/keys.json"
  same_as_bash
  assert_contains "$out" "ok  Herdr keys layout:bercail" "jq -e takes the last JSON value"
  assert_contains "$out" $'Herdr key alt-up: not in layout:bercail (bercail: up)\n  conflict  Herdr key alt-up: the terminal' \
    "each JSON value in keys.json has its conflicts, against the first in bercail's"
  assert_contains "$out" "ok  statechart" "bash's \$(...) drops the empty line's break, so Lean is found"
}
