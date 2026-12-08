# shellcheck shell=sh disable=SC3043 # local: dash, bash and macOS sh have it; it spares a caller's variables
# tool_path DIR TOOL...: DIR becomes the PATH of a harness under env -i and a
# scratch HOME (bercail-9881); call it before HOME moves. Each TOOL is a link
# to its real binary: the first on PATH that is not a version manager's shim,
# and node is the process.execPath of the node you run. A mise shim or command
# wrapper runs the real mise, and vite-plus's node runs vp; either reads the
# person's config past the scratch HOME. mise and hc are never linked: asked
# for, each is a stand-in that fails the call, and a proof that needs one
# writes its own over it. Run the harness with PATH=DIR alone, not DIR and
# your PATH.
#   . tests/tool_path.sh && tool_path "$TMPDIR/bin" bash jq git node hc mise
# Plain sh, sourced by tests/test_helper.bash and tests/bash_floor.sh (macOS).
tool_path() {
  local dir="$1" tool real
  shift
  mkdir -p "$dir" || return
  for tool in "$@"; do
    case "$tool" in
      mise | hc)
        # Not through a link already there: that would write over its target.
        rm -f "$dir/$tool" || return
        # shellcheck disable=SC2016 # expands when the stand-in runs
        printf '#!/bin/sh\necho "tool_path: %s $*: a harness must not reach the real %s; write a stand-in at $0" >&2\nexit 127\n' \
          "$tool" "$tool" >"$dir/$tool" && chmod +x "$dir/$tool" || return
        continue
        ;;
      node) real="$(node -p process.execPath)" ;;
      *) real="$(tool_path_find "$tool")" ;;
    esac
    [ -n "$real" ] || {
      echo "tool_path: no $tool on PATH that is not a version manager's shim; install it, or put its own bin dir on PATH" >&2
      return 1
    }
    rm -f "$dir/$tool" && ln -s "$real" "$dir/$tool" || return
  done
}

# The resolved path of the first TOOL on PATH that is not a shim, or nothing.
# Resolved, so a link or a trailing slash cannot hide a shim, and a relative
# PATH entry still holds from DIR.
tool_path_find() {
  local rest="$PATH:" dir real
  while [ -n "$rest" ]; do
    dir="${rest%%:*}" rest="${rest#*:}"
    [ -n "$dir" ] && [ -f "$dir/$1" ] && [ -x "$dir/$1" ] || continue
    real="$(readlink -f "$dir/$1")" && [ -n "$real" ] || continue
    case "$real" in
      # mise's shims (links to mise, or scripts) and wrappers, vite-plus's vp
      */mise/shims/* | */mise/command-wrappers/bin/* | */mise | */vp) ;;
      *)
        printf '%s\n' "$real"
        return
        ;;
    esac
  done
}
