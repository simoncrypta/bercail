#!/usr/bin/env bats
# tests/tool_path.sh builds the whole PATH of a harness under env -i: real
# binaries only, never a version manager's shim, and mise and hc that fail
# (bercail-9881). Each case lays out its own fake PATH dirs.

setup() {
  load test_helper
  bats_require_minimum_version 1.5.0
  isolate
  OUT="$BATS_TEST_TMPDIR/out"
  SHIMS="$BATS_TEST_TMPDIR/share/mise/shims"
  REAL="$BATS_TEST_TMPDIR/real"
  mkdir -p "$SHIMS" "$REAL"
}

# NAME DIR: an executable NAME in DIR that prints where it is.
fake() {
  printf '#!/bin/sh\necho %q\n' "$2/$1" >"$2/$1"
  chmod +x "$2/$1"
}

@test "tool_path links the copy after a mise shim, not the shim" {
  fake jq "$SHIMS" && fake jq "$REAL"
  PATH="$SHIMS:$REAL:$PATH" tool_path "$OUT" jq || fail "tool_path failed"
  [[ "$(readlink "$OUT/jq")" == "$REAL/jq" ]] || fail "linked $(readlink "$OUT/jq")"
}

@test "tool_path skips a shim behind a trailing slash or a link" {
  local links="$BATS_TEST_TMPDIR/links"
  mkdir -p "$links"
  fake jq "$SHIMS" && fake jq "$REAL" && fake git "$SHIMS" && fake git "$REAL"
  ln -s "$SHIMS/git" "$links/git"
  PATH="$SHIMS/:$links:$REAL:$PATH" tool_path "$OUT" jq git || fail "tool_path failed"
  [[ "$(readlink "$OUT/jq")" == "$REAL/jq" && "$(readlink "$OUT/git")" == "$REAL/git" ]] \
    || fail "linked $(readlink "$OUT/jq") and $(readlink "$OUT/git")"
}

@test "tool_path skips mise's command wrappers and a link to vite-plus's vp" {
  local wrappers="$BATS_TEST_TMPDIR/share/mise/command-wrappers/bin" vp="$BATS_TEST_TMPDIR/vite-plus"
  mkdir -p "$wrappers" "$vp/current/bin" "$vp/bin"
  fake git "$wrappers" && fake vp "$vp/current/bin" && fake git "$REAL" && fake npm "$REAL"
  ln -s "$vp/current/bin/vp" "$vp/bin/npm"
  PATH="$wrappers:$vp/bin:$REAL:$PATH" tool_path "$OUT" git npm || fail "tool_path failed"
  [[ "$(readlink "$OUT/git")" == "$REAL/git" && "$(readlink "$OUT/npm")" == "$REAL/npm" ]] \
    || fail "linked $(readlink "$OUT/git") and $(readlink "$OUT/npm")"
}

@test "tool_path fails, naming the tool, when only a shim has it" {
  fake frob "$SHIMS"
  PATH="$SHIMS:/usr/bin:/bin" run tool_path "$OUT" frob
  [[ "$status" -eq 1 && "$output" == *"no frob on PATH that is not a version manager's shim"* ]] || fail "($status) $output"
  [[ ! -e "$OUT/frob" ]] || fail "linked $(readlink "$OUT/frob")"
}

# A mise shim execs the node it picks; tool_path links that node, not the shim.
# Both are fakes: the node answers -p process.execPath with its own path.
@test "tool_path links node's own executable when the node on PATH is a mise shim" {
  local node="$BATS_TEST_TMPDIR/node-install/bin/node" tool
  mkdir -p "${node%/*}"
  printf '#!/bin/sh\necho %q\n' "$node" >"$node"
  printf '#!/bin/sh\nexec %q "$@"\n' "$node" >"$SHIMS/node"
  chmod +x "$node" "$SHIMS/node"
  # No other node on PATH: tool_path must ask the shim's.
  for tool in mkdir rm ln readlink; do ln -s "$(command -v "$tool")" "$REAL/$tool"; done
  PATH="$SHIMS:$REAL" tool_path "$OUT" node || fail "tool_path failed"
  [[ "$(readlink "$OUT/node")" == "$node" ]] || fail "linked $(readlink "$OUT/node"), not $node"
}

@test "tool_path's mise and hc fail every call, with a real one on PATH" {
  fake mise "$REAL" && fake hc "$REAL"
  PATH="$REAL:$PATH" tool_path "$OUT" mise hc || fail "tool_path failed"
  local tool
  for tool in mise hc; do
    run -127 env -i PATH="$OUT" "$tool" run --x
    [[ "$status" -eq 127 && "$output" == "tool_path: $tool run --x: a harness must not reach the real $tool; write a stand-in at $OUT/$tool" ]] \
      || fail "$tool: ($status) $output"
  done
}

@test "tool_path writes its hc stand-in in place of a link, never through it" {
  fake hc "$REAL"
  mkdir -p "$OUT" && ln -s "$REAL/hc" "$OUT/hc"
  local before
  before="$(cat "$REAL/hc")"
  tool_path "$OUT" hc || fail "tool_path failed"
  [[ "$(cat "$REAL/hc")" == "$before" ]] || fail "it wrote through the link: $(cat "$REAL/hc")"
  [[ ! -L "$OUT/hc" ]] && grep -q 'must not reach the real hc' "$OUT/hc" || fail "no stand-in at $OUT/hc"
}

@test "a test file that loads test_helper from elsewhere has tool_path" {
  local dir="$BATS_TEST_TMPDIR/nested" out
  mkdir -p "$dir"
  cat >"$dir/nested.bats" <<FIXTURE
setup() {
  load "$ROOT/tests/test_helper"
  isolate
}
@test "nested" {
  tool_path "\$BATS_TEST_TMPDIR/tools" sh
  [[ -x "\$BATS_TEST_TMPDIR/tools/sh" ]]
}
FIXTURE
  out="$("$ROOT/node_modules/.bin/bats" "$dir/nested.bats" 2>&1)" || fail "$out"
}
