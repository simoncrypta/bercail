import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

function keyboardConfig(before: string) {
  const { dir, home, run, stub } = isolate();
  const keyboard = join(home, ".config/fcitx5/conf/keyboard.conf");
  mkdirSync(dirname(keyboard), { recursive: true });
  writeFileSync(keyboard, before);
  // Even on a host without fcitx5, any restart must trip isolate's desktop guard.
  for (const tool of ["omarchy", "omarchy-restart-app", "fcitx5", "pkill", "uwsm-app", "hyprctl", "notify-send"])
    stub(tool, `echo "${tool} $*" >>"\${0%/*}/../desktop-calls"`);
  function uninstall() {
    const result = run([
      "bash",
      "-c",
      `source "$ROOT/lib/common.sh"
      for lib in detect config shell-rc skills uninstall; do source "$ROOT/lib/$lib.sh"; done
      YES=1; uninstall_bercail`,
    ]);
    expect(result.status, result.output).toBe(0);
  }
  return { dir, keyboard, run, stub, uninstall };
}

it("update preserves the keyboard config and never restarts the input method", () => {
  const before = "[Keyboard]\nHint Trigger=Control+Alt+h\nCustom=keep me\n";
  const { dir, keyboard, run, stub } = keyboardConfig(before);
  // Omarchy without its hook installer, on every host: update must skip the hook, not fail.
  rmSync(join(dir, "bin/omarchy-hook-install"), { force: true });
  for (const tool of ["herdr-app", "hc", "wt", "bd", "fzf", "pi", "tuicr"])
    stub(tool, '[ "$1" != --version ] || echo 99.0.0\nexit 0');
  stub("curl", "exit 1");
  stub("getconf", "echo glibc 2.35");
  const result = run([
    "bash",
    "-ec",
    `source "$ROOT/tests/tool_path.sh"
    tool_path "$PWD/bin" bash sh env cat cp mv rm ln mkdir chmod cmp dirname basename realpath readlink \
      find grep sed awk tr sort uniq head tail wc mktemp date git jq touch uname sleep stat cut
    mkdir -p "$HOME/.config/bercail" "$HOME/.config/hypr"
    : >"$HOME/.config/bercail/config.toml"
    echo 'bind = SUPER ALT, RETURN, exec, herdr-app' >"$HOME/.config/hypr/bindings.conf"
    exec env -i HOME="$HOME" PATH="$PWD/bin" SHELL=/bin/bash TMPDIR="$TMPDIR" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" \
      INSTALL_SRC="$ROOT" BERCAIL_NO_PROMPT=1 "$ROOT/bin/bercail" update`,
  ]);
  expect(result.status, result.output).toBe(0);
  expect(readFileSync(keyboard, "utf8")).toBe(before);
});

it("uninstall keeps a customized keyboard config", () => {
  const before = "Hint Trigger=Control+Alt+h\nCustom=keep me\n";
  const { keyboard, uninstall } = keyboardConfig(before);
  uninstall();
  expect(readFileSync(keyboard, "utf8")).toBe(before);
});

it("uninstall removes the unchanged keyboard override when the person agrees", () => {
  const { keyboard, uninstall } =
    keyboardConfig(`# Clear spell/hint completion toggles (Ctrl+Alt+H/J) so those chords stay free.
# See: https://github.com/basecamp/omarchy/discussions/1578
Hint Trigger=
One Time Hint Trigger=
`);
  uninstall();
  expect(existsSync(keyboard)).toBe(false);
});
