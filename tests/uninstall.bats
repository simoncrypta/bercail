#!/usr/bin/env bats

setup() {
  load test_helper
  isolate
  need setsid
  export PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin"
  unset HERDR_APP_CONFIG_DIR BERCAIL_NO_PROMPT BERCAIL_LIB INSTALL_SRC
  config="$HOME/.config/bercail"
  share="$HOME/.local/share/bercail"
  cli="$HOME/.local/bin/bercail"
  app="$HOME/.config/herdr-app"
  mkdir -p "$config" "$share" "${cli%/*}" "$app/layouts"
}

# Without a controlling terminal confirm reads our answers, never the desk's.
uninstall() {
  run setsid -w bash "$ROOT/bin/bercail" uninstall <<<"$1"
}

@test "declining bstack keeps both folders and templates but still removes the approved layout" {
  templates="$HOME/.config/herdr-core/templates"
  mkdir -p "$share/pi" "$templates"
  touch "$share/pi/lead.json" "$share/pi/personal" "$share/pi.bak" "$config/config.toml" "$app/layouts/bercail.json"
  echo 'managed by bercail (bstack)' >"$templates/bstack-builder.md"
  uninstall $'y\ny\nn\ny'
  [[ "$status" -eq 0 && ! -e "$app/layouts/bercail.json" ]] || fail "$output"
  [[ -f "$share/pi/lead.json" && -f "$share/pi/personal" && -f "$share/pi.bak" ]]
  [[ -f "$templates/bstack-builder.md" && -f "$config/config.toml" ]]
  [[ "$output" == *"keeping"* && "$output" == *"$config"* && "$output" == *"$share"* ]]
}

@test "declining config and Herdr keeps shell files and the saved Herdr keys" {
  mkdir -p "$config/shell" "$share/herdr-app"
  touch "$config/shell/local.bak" "$app/keys.json" "$share/herdr-app/keys.json"
  uninstall $'n\nn\ny\ny'
  [[ "$status" -eq 0 ]] || fail "$output"
  [[ -f "$config/shell/local.bak" && -f "$app/keys.json" && -f "$share/herdr-app/keys.json" ]]
}

@test "uninstall keeps a launcher linked into a sibling of share" {
  mkdir "$share-other"
  touch "$share-other/bercail"
  ln -s "$share-other/bercail" "$cli"
  uninstall $'y\ny\ny\ny'
  [[ "$status" -eq 0 && -L "$cli" && -f "$cli" && ! -e "$share" ]] || fail "$output"
}

@test "yes to all edits linked Herdr keys in place and removes the launcher and both folders" {
  touch "$share/bercail"
  ln -s ../share/bercail/bercail "$cli"
  echo '{"layout:bercail":{},"mine":{"key":"action"}}' >"$HOME/keys"
  ln -s ../../keys "$app/keys.json"
  uninstall $'y\ny\ny\ny'
  [[ "$status" -eq 0 && -L "$app/keys.json" ]] || fail "$output"
  jq -e '. == {mine:{key:"action"}}' "$HOME/keys"
  [[ ! -L "$cli" && ! -e "$config" && ! -e "$share" ]]
}

check_internal_keys() {
  echo '{"layout:bercail":{},"mine":{}}' >"$1/keys"
  ln -s "$1/keys" "$app/keys.json"
  touch "$cli"
  uninstall $'y\ny\ny\ny'
  [[ "$status" -eq 0 && ! -e "$cli" && -L "$app/keys.json" ]] || fail "$output"
  [[ -d "$config" && -d "$share" && "$output" == *"$config"* && "$output" == *"$share"* ]]
  jq -e '. == {mine:{}}' "$app/keys.json"
}

@test "yes to all keeps both folders when the keymap lives in config" {
  check_internal_keys "$config"
}

@test "yes to all keeps both folders when the keymap lives in share" {
  check_internal_keys "$share"
}

@test "unknown keymap location keeps both folders even when no keys need editing" {
  echo '{"mine":{}}' >"$share/keys"
  ln -s "$share/keys" "$app/keys.json"
  printf '#!/bin/sh\nexit 42\n' >"$BATS_TEST_TMPDIR/bin/realpath"
  chmod +x "$BATS_TEST_TMPDIR/bin/realpath"
  uninstall $'y\ny\ny\ny'
  [[ "$status" -eq 0 && "$output" == *"$app/keys.json"* && -d "$config" ]] || fail "$output"
  jq -e '. == {mine:{}}' "$app/keys.json"
}

@test "an unreadable shell marker stops uninstall before it deletes share" {
  printf '%s\n' '# >>> bercail' 'source ~/.config/bercail/shell/bercail.sh' '# <<< bercail' >"$HOME/.bashrc"
  chmod 000 "$HOME/.bashrc"
  uninstall $'y\ny\ny\ny'
  chmod 600 "$HOME/.bashrc"
  [[ "$status" -ne 0 && "$output" == *"$HOME/.bashrc"* && -d "$share" ]] || fail "$output"
}

@test "a failed Herdr keys edit stops uninstall before it deletes share" {
  printf '%s\n' '{"layout:bercail":{}}' 'not json' >"$app/keys.json"
  uninstall $'y\ny\ny\ny'
  [[ "$status" -ne 0 && -d "$share" && "$output" == *"$app/keys.json"* ]] || fail "$output"
}

@test "a failed desk hook removal propagates even when the caller checks the status" {
  hook="$share/omarchy/bercail-desk-restore.hook"
  mkdir -p "$hook"
  # Checking the status disables errexit inside the function.
  run bash -c '
    source "$ROOT/lib/common.sh"
    for lib in "${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$lib.sh"; done
    YES=1
    uninstall_bercail || exit $?'
  [[ "$status" -ne 0 && "$output" == *"$hook"* && -d "$share" ]] || fail "$output"
}
