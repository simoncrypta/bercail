#!/usr/bin/env bats
# pi-emphasis, vendored at a commit (bstack/pi/extensions/pi-emphasis/UPSTREAM.md).
# pi_emphasis.test.ts checks the copy against its record. This proof installs bercail
# into a throwaway HOME, fresh and as an update from v0.17.4 (the last release
# without it), runs the deployed lead on the installed Pi in a terminal
# (tests/pi_emphasis_live.ts), and uninstalls. Deploy, doctor and each role's argv
# are in tests/bstack.bats.

setup() {
  load test_helper
  isolate
}

# in_home HOME CMD...: run with only plain tools, the stand-in pi, and nothing from this shell.
in_home() {
  local home="$1"
  shift
  env -i HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_RUNTIME_DIR="$home/run" \
    PATH="$TOOLS" TERM=dumb REAL_PI_VERSION="$PI_VERSION" "$@" </dev/null
}

# The source copy has no node_modules, so ship the runner's bundle as a release does.
this_tree() {
  mkdir -p "$1/libexec"
  (cd "$ROOT" && git ls-files -co --exclude-standard \
    | while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf -) | tar -x -C "$1"
  cp "${TESTS_BUNDLE:?run bash tests/run.sh --live tests/pi_emphasis.bats}" "$1/libexec/bercail.mjs"
}

# bats test_tags=live
@test "live: a fresh install and an update from v0.17.4 both load pi-emphasis on the installed Pi" {
  # The last release before pi-emphasis: the update leg proves an install without it gets it.
  local pi tag=v0.17.4 home src log
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  need node
  command -v script >/dev/null 2>&1 || fail "script (util-linux) is required for the live proof"
  PI_VERSION="$("$pi" --version)"
  pi_at_least "$PI_VERSION" 1.5 || skip "Pi $PI_VERSION is older than 1.5; live proof not run"
  git -C "$ROOT" rev-parse -q --verify "refs/tags/$tag" >/dev/null || fail "release tag $tag is missing: git -C $ROOT fetch --tags"

  # The install's own tools. curl fails, so nothing is fetched; tuicr is there so
  # nothing installs it. pi stands in for the deploy only: the real version, a
  # catalog with the bridge, no login, and an install that fetches nothing.
  TOOLS="$BATS_TEST_TMPDIR/tools"
  tool_path "$TOOLS" bash sh env cat cp mv rm rmdir ln mkdir chmod cmp diff dirname basename realpath readlink \
    find grep sed awk tr sort uniq head tail wc mktemp date git jq tar touch sha256sum id uname \
    sleep stat cut tee xargs ls cksum gzip timeout node || return
  printf '#!/bin/sh\nexit 1\n' >"$TOOLS/curl"
  printf '#!/bin/sh\nexit 0\n' >"$TOOLS/tuicr"
  cat >"$TOOLS/pi" <<'SH'
#!/usr/bin/env bash
case "$1" in
  --version) echo "$REAL_PI_VERSION" ;;
  --offline) printf 'provider model context max-out thinking images\nclaude-bridge claude-opus-5-5 1M 128K yes yes\n' ;;
  install) exit 0 ;;
  auth) printf '{"status":"not_ready"}\n'; exit 1 ;;
  *) exit 1 ;;
esac
SH
  printf '#!/bin/sh\necho glibc 2.35\n' >"$TOOLS/getconf"
  chmod +x "$TOOLS/curl" "$TOOLS/tuicr" "$TOOLS/pi" "$TOOLS/getconf"
  src="$BATS_TEST_TMPDIR/this"
  this_tree "$src"

  # A fresh install: this tree's installer into an empty HOME.
  home="$BATS_TEST_TMPDIR/fresh"
  mkdir -p "$home/run" "$home/.config/hypr"
  : >"$home/.config/hypr/bindings.conf"
  log="$BATS_TEST_TMPDIR/fresh.log"
  in_home "$home" bash "$src/install.sh" --yes >"$log" 2>&1 || { cat "$log"; fail "fresh install"; }
  node "$ROOT/tests/pi_emphasis_live.ts" "$ROOT" "$pi" "$home" || fail "fresh install: pi-emphasis did not load"

  # An update: the last release installs itself, then its bercail updates from this tree.
  home="$BATS_TEST_TMPDIR/update"
  mkdir -p "$home/run" "$home/.config/hypr" "$BATS_TEST_TMPDIR/old"
  : >"$home/.config/hypr/bindings.conf"
  git -C "$ROOT" archive "$tag" | tar -x -C "$BATS_TEST_TMPDIR/old"
  log="$BATS_TEST_TMPDIR/old.log"
  in_home "$home" INSTALL_SRC="$BATS_TEST_TMPDIR/old" bash "$BATS_TEST_TMPDIR/old/bin/bercail" update >"$log" 2>&1 \
    || { cat "$log"; fail "$tag could not install itself"; }
  [[ -f "$home/.local/share/bercail/pi/lead.json" ]] || { cat "$log"; fail "$tag deployed no lead"; }
  if grep -q pi-emphasis "$home/.local/share/bercail/pi/lead.json"; then
    fail "$tag already loads pi-emphasis: this is no update proof"
  fi
  printf '%s\n' "$src" >"$home/.local/share/bercail/source-path"
  log="$BATS_TEST_TMPDIR/update.log"
  in_home "$home" bash "$home/.local/bin/bercail" update >"$log" 2>&1 || { cat "$log"; fail "update from $tag"; }
  node "$ROOT/tests/pi_emphasis_live.ts" "$ROOT" "$pi" "$home" || fail "update from $tag: pi-emphasis did not load"

  # Uninstall, answering yes to each question, takes it with bstack's profile and
  # templates. setsid: no controlling terminal, so the answers come from stdin.
  log="$BATS_TEST_TMPDIR/uninstall.log"
  yes y | setsid -w env -i HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_RUNTIME_DIR="$home/run" PATH="$TOOLS" TERM=dumb \
    bash "$home/.local/bin/bercail" uninstall >"$log" 2>&1 || { cat "$log"; fail "uninstall"; }
  [[ ! -e "$home/.local/share/bercail/pi/extensions/pi-emphasis" ]] || fail "uninstall left pi-emphasis"
  if grep -rqs pi-emphasis "$home/.config/herdr-core/templates"; then
    fail "uninstall left a role template that loads pi-emphasis"
  fi
}
