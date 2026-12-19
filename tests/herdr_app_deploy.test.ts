// Install, update, diagnose and remove the layout, mods and keys in Herdr's home.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, bin, env, source } = shellChild();
  function stub(tool: string, script: string) {
    writeFileSync(join(bin, tool), `#!/bin/sh\n${script}\n`, { mode: 0o777 });
  }
  mkdirSync(join(dir, "home/.config"));
  stub("herdr-app", `[ "$1" = check ] && [ -f "${dir}/check-fails" ] && exit 1\nexit 0`);
  stub("uname", '[ "$1" = -s ] && echo Linux && exit 0\nexec /usr/bin/uname "$@"');
  env.PATH = `${bin}:${env.PATH}`;
  env.BATS_TEST_TMPDIR = dir;
  const { direct, predicate, bash, stdout, assignOut } = await source(`{
    for lib in common detect config skills doctor shell-rc uninstall; do
      source "$ROOT/lib/$lib.sh"
    done
    export INSTALL_SRC="$ROOT"
    YES=1 DRY_RUN=0
    APP="$HERDR_APP_CONFIG_DIR"
    K="$BATS_TEST_TMPDIR/k"
  }`);
  expect(await predicate('[[ "$APP" == "$HOME/.config/herdr-app" ]]')).toBe(true);

  const deploy = () => direct("deploy_herdr_app >/dev/null");
  const quietDeploy = () => direct("deploy_herdr_app >/dev/null 2>&1");
  async function freshInstall() {
    await direct(`mkdir -p "$APP"
      echo '{"global":{"ctrl-shift-t":"tab.new"},"layout:bercail":{"x":"y"}}' >"$APP/keys.json"`);
    await deploy();
  }
  // The person kept one old binding, changed another, removed a key and added one.
  async function recordedKeysUpdate() {
    await freshInstall();
    return direct(`jq '.["layout:bercail"] += {"ctrl-shift-r": "old.review", "ctrl-shift-f": "old.files", "ctrl-alt-q": "old.dropped"}' "$ROOT/bercail/keys.json" >"$BERCAIL_SHARE_DIR/herdr-app/keys.json"
      jq '.["layout:bercail"] += {"ctrl-shift-r": "old.review", "ctrl-shift-f": "my.files", "ctrl-alt-q": "old.dropped", "ctrl-shift-x": "mine.cmd"}
        | del(.["layout:bercail"]["ctrl-shift-s"])' "$APP/keys.json" >"$K" && mv "$K" "$APP/keys.json"
      out="$(deploy_herdr_app 2>&1)"
      _sc_out=$out`);
  }
  async function appEditsThenUpdate() {
    await freshInstall();
    await direct(`jq '.background = "chrome"' "$APP/layouts/bercail.json" >"$BATS_TEST_TMPDIR/l" && mv "$BATS_TEST_TMPDIR/l" "$APP/layouts/bercail.json"
      echo 'local edit' >>"$APP/mods/bercail-desk/main.js"`);
    await deploy();
  }
  // Like the spaces mod, ask hc for machines as soon as the check loads it.
  function modsAskHc() {
    stub("herdr-app", `[ "$1" = check ] || exit 0\necho "$2" >>"${dir}/checks.log"\nhc machine ls --json\nexit 0`);
    stub("hc", `echo "$*" >>"${dir}/hc.log"`);
  }
  const same = (dest: string, src = dest) => predicate('cmp -s "$ROOT/bercail/$1" "$APP/$2"', src, dest);
  const keys = (filter: string) => predicate('jq -e "$1" "$APP/keys.json" >/dev/null', filter);
  const layout = (filter: string) => predicate('jq -e "$1" "$APP/layouts/bercail.json" >/dev/null', filter);
  const reported = (text: string, pattern: string, flags = "-q") =>
    predicate('grep "$3" "$2" <<<"$1"', text, pattern, flags);
  const editKeys = (filter: string) => direct('jq "$1" "$APP/keys.json" >"$K" && mv "$K" "$APP/keys.json"', filter);
  async function repeatUpdate() {
    await direct('before="$(cat "$APP/keys.json")"');
    await quietDeploy();
    expect(await predicate('[[ "$(cat "$APP/keys.json")" == "$before" ]]')).toBe(true);
  }
  return {
    stub,
    direct,
    predicate,
    bash,
    stdout,
    assignOut,
    deploy,
    quietDeploy,
    freshInstall,
    recordedKeysUpdate,
    appEditsThenUpdate,
    modsAskHc,
    same,
    keys,
    layout,
    reported,
    editKeys,
    repeatUpdate,
  };
}

it("deploy installs the layout and mod and merges bercail's keys into the person's", async () => {
  const { freshInstall, same, keys, predicate } = await fixture();
  await freshInstall();
  expect(await same("layouts/bercail.json")).toBe(true);
  for (const mod of ["desk", "agents", "review", "shep", "spaces"]) {
    expect(await same(`mods/bercail-${mod}/main.js`), mod).toBe(true);
    if (mod === "agents" || mod === "spaces") {
      expect(await same(`mods/bercail-${mod}/LICENSE-APACHE`, "herdr-keys/LICENSE"), mod).toBe(true);
    }
  }
  for (const file of ["main.js", "mod.json", "follow.js", "LICENSE", "LICENSE-APACHE"]) {
    expect(await same(`mods/bercail-pane/${file}`), file).toBe(true);
  }
  expect(await keys('.global["ctrl-shift-t"] == "tab.new"')).toBe(true);
  expect(
    await predicate(
      `jq -e --slurpfile ours "$ROOT/bercail/keys.json" '.["layout:bercail"] == ($ours[0]["layout:bercail"] + {"x":"y"})' "$APP/keys.json" >/dev/null`,
    ),
  ).toBe(true);
});

it("update follows bercail's key changes only where the person kept bercail's", async () => {
  const { recordedKeysUpdate, keys, reported, predicate, repeatUpdate } = await fixture();
  const out = await recordedKeysUpdate();
  expect(
    await keys(`.["layout:bercail"] | .["ctrl-shift-r"] == "bercail-desk.review" and .["ctrl-shift-f"] == "my.files"
    and .["ctrl-shift-x"] == "mine.cmd"`),
  ).toBe(true);
  expect(await keys('.["layout:bercail"] | (has("ctrl-shift-s") or has("ctrl-alt-q")) | not')).toBe(true);
  expect(await reported(out, "key ctrl-shift-f: yours is my.files"), out).toBe(true);
  expect(
    await predicate(`jq -e --slurpfile ours "$ROOT/bercail/keys.json" '.global["ctrl-shift-t"] == "tab.new"
    and .["layout:bercail"] == $ours[0]["layout:bercail"]' "$BERCAIL_SHARE_DIR/herdr-app/keys.json" >/dev/null`),
  ).toBe(true);
  await repeatUpdate();
});

it("doctor reports key conflicts", async () => {
  const { recordedKeysUpdate, quietDeploy, editKeys, direct, reported } = await fixture();
  await recordedKeysUpdate();
  await quietDeploy();
  await editKeys('.terminal = {"alt-shift-up": "send:x"}');
  const out = await direct('out="$(doctor_herdr_app 2>&1)"\n_sc_out=$out');
  expect(await reported(out, "conflict  Herdr key ctrl-shift-f: yours is my.files"), out).toBe(true);
  expect(await reported(out, "conflict  Herdr key alt-shift-up: the terminal section binds it"), out).toBe(true);
  expect(await reported(out, "conflict  Herdr key ctrl-shift-s: not in layout:bercail"), out).toBe(true);
  await direct(
    `jq 'del(.terminal) | .["layout:bercail"] = $ours[0]["layout:bercail"]' --slurpfile ours "$ROOT/bercail/keys.json" "$APP/keys.json" >"$K" && mv "$K" "$APP/keys.json"`,
  );
  const clean = await direct('out="$(doctor_herdr_app 2>&1)"\n_sc_out=$out');
  expect(await reported(clean, "conflict"), clean).toBe(false);
});

it("doctor names each Pi app key the bercail layout takes before Pi sees it", async () => {
  const { deploy, stub, assignOut, direct, reported, editKeys } = await fixture();
  await deploy();
  stub("pi", "exit 0");
  const { status, output } = await assignOut("doctor_herdr_app 2>&1");
  expect(status, output).toBe(0);
  expect(
    await reported(
      output,
      "shadowed  Pi app.message.dequeue (alt+up): the bercail layout takes alt-up for bercail-desk.space-prev",
    ),
    output,
  ).toBe(true);
  expect(await reported(output, "shadowed  Pi app.models.reorderDown (alt+down)"), output).toBe(true);

  // A moved key and one passed through by the terminal are no longer shadowed.
  await direct(`mkdir -p "$HOME/.pi/agent"
    echo '{"app.message.dequeue": "alt+q", "app.clear": 7, "app.session.new": "ctrl+esc"}' >"$HOME/.pi/agent/keybindings.json"`);
  await editKeys(`.terminal = {"alt-down": "terminal"} | .["layout:bercail"]["ctrl-escape"] = "x.y"
    | .["layout:bercail"]["ctrl-shift-a"] = "mine.agent"`);
  const moved = await assignOut("doctor_herdr_app 2>&1");
  expect(await reported(moved.output, "app.message.dequeue\\|reorderDown"), moved.output).toBe(false);
  expect(
    await reported(
      moved.output,
      "shadowed  Pi app.session.new (ctrl+escape): the bercail layout takes ctrl-escape for x.y",
    ),
    moved.output,
  ).toBe(true);
});

it("bercail's Pi keys leave no Pi app key shadowed by the shipped layout", async () => {
  const { deploy, stub, direct, bash, reported } = await fixture();
  await deploy();
  stub("pi", "exit 0");
  await direct(`source "$ROOT/lib/bstack.sh"
    mkdir -p "$HOME/.pi/agent"
    printf '%s\\n' "$BSTACK_PI_KEYS" >"$HOME/.pi/agent/keybindings.json"`);
  const { status, output } = await bash("doctor_herdr_app");
  expect(status, output).toBe(0);
  expect(await reported(output, "shadowed"), output).toBe(false);
});

it("update keeps the app's layout edits and restores the mod", async () => {
  const { appEditsThenUpdate, layout, same } = await fixture();
  await appEditsThenUpdate();
  expect(await layout('.background == "chrome"')).toBe(true);
  expect(await same("mods/bercail-desk/main.js")).toBe(true);
});

const oldLayout = `jq '.background = "old"' "$ROOT/bercail/layouts/bercail.json" >"$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"`;

it("a new shipped layout replaces the installed one", async () => {
  const { appEditsThenUpdate, direct, same, reported } = await fixture();
  await appEditsThenUpdate();
  await direct(oldLayout);
  const out = await direct('out="$(deploy_herdr_app)"\n_sc_out=$out');
  expect(await same("layouts/bercail.json")).toBe(true);
  expect(await reported(out, "kept your toast mod"), out).toBe(false);
});

it("a new shipped layout keeps the live desk blocks", async () => {
  const { freshInstall, direct, deploy, layout, predicate } = await fixture();
  await freshInstall();
  // The old layout had no panel column. A running desk won't re-add its block.
  await direct(`jq 'walk(if type == "object" and .id == "panel" then .children[0] + {size: {px: 240}} else . end)' "$ROOT/bercail/layouts/bercail.json" >"$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"
    jq '(.. | objects | select(.id == "agent-stack")) |= (.children += [
        {id: "desk-t2x", type: "block", content: {terminal: "t2x"}, padding: [6, 6]},
        {id: "desk-t5p", type: "block", content: {terminal: "t5p"}, padding: [6, 6]}] | .active = "desk-t5p")' "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json" >"$APP/layouts/bercail.json"`);
  await deploy();
  expect(
    await layout(`[.. | objects | select(.id == "agent-stack")][0] | [.children[].id] == ["empty", "desk-t2x", "desk-t5p"]
      and .active == "desk-t5p" and .children[2].content.terminal == "t5p"`),
  ).toBe(true);
  expect(await layout('.. | objects | select(.id == "panel") | any(.children[]; .id == "panel-body")')).toBe(true);
  expect(
    await predicate(
      '[[ "$(_herdr_app_layout_shape "$APP/layouts/bercail.json")" == "$(_herdr_app_layout_shape "$ROOT/bercail/layouts/bercail.json")" ]]',
    ),
  ).toBe(true);
  expect(
    await predicate('cmp -s "$ROOT/bercail/layouts/bercail.json" "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"'),
  ).toBe(true);
  await deploy();
  expect(await layout('.. | objects | select(.id == "desk-t5p")')).toBe(true);
});

it("a new shipped layout keeps the person's toast mod", async () => {
  const { freshInstall, direct, layout, reported } = await fixture();
  await freshInstall();
  await direct(oldLayout);
  await direct(
    `jq '.background = "old" | .toast = "omarchy-notifications"' "$ROOT/bercail/layouts/bercail.json" >"$APP/layouts/bercail.json"`,
  );
  const out = await direct('out="$(deploy_herdr_app)"\n_sc_out=$out');
  expect(await layout('.toast == "omarchy-notifications" and .background == "canvas"')).toBe(true);
  expect(await reported(out, 'kept your toast mod "omarchy-notifications"', "-qF"), out).toBe(true);
});

it("bercail's layout with only runtime changes is adopted", async () => {
  const { freshInstall, direct, reported, layout, predicate } = await fixture();
  await freshInstall();
  const out = await direct(`rm -f "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"
    jq '(.. | objects | select(.id == "agent-stack")) |= (.children += [{id: "desk-t9z", type: "block", content: {terminal: "t9z"}}] | .active = "desk-t9z")
    | (.. | objects | select(.id == "shep-stack")) |= (.children += [{id: "shep-t3", type: "block", content: {terminal: "t3"}}] | .active = "shep-t3")
    | (.. | objects | select(.id == "shep") | .hidden) = true | (.. | objects | select(.id == "work") | .hidden) = false
    | (.. | objects | select(.id == "desk") | .size.weight) = 4.2 | .toast = "omarchy-notifications"' "$ROOT/bercail/layouts/bercail.json" >"$APP/layouts/bercail.json"
    out="$(deploy_herdr_app)"
    _sc_out=$out`);
  expect(await reported(out, "unchanged: .*bercail.json"), out).toBe(true);
  expect(await layout('.. | objects | select(.id == "desk-t9z") | .content.terminal == "t9z"')).toBe(true);
  expect(await predicate('[[ -f "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json" ]]')).toBe(true);
});

it("an existing unowned layout is kept unless --force", async () => {
  const { freshInstall, direct, deploy, layout, same } = await fixture();
  await freshInstall();
  await direct(`rm -f "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"
    echo '{"id":"mine"}' >"$APP/layouts/bercail.json"`);
  await deploy();
  expect(await layout('.id == "mine"')).toBe(true);
  await direct("FORCE=1 deploy_herdr_app >/dev/null");
  expect(await same("layouts/bercail.json")).toBe(true);
});

it("doctor checks the layout, mod and keys", async () => {
  const { freshInstall, deploy, direct, assignOut, predicate, reported, editKeys } = await fixture();
  await freshInstall();
  const doctor = () => assignOut("doctor_herdr_app");
  const clean = await doctor();
  expect(clean.status, clean.output).toBe(0);
  await direct(`echo stale >>"$APP/mods/bercail-desk/main.js"
    record_install_source >/dev/null`);
  const stale = await doctor();
  expect(stale.status, stale.output).not.toBe(0);
  expect(await reported(stale.output, "stale  Herdr mod file"), stale.output).toBe(true);
  await deploy();
  await direct('rm -f "$APP/mods/bercail-pane/follow.js"');
  const missing = await doctor();
  expect(missing.status, missing.output).not.toBe(0);
  expect(
    await predicate('grep -qF "missing  Herdr mod file $APP/mods/bercail-pane/follow.js" <<<"$1"', missing.output),
    missing.output,
  ).toBe(true);
  await deploy();
  await editKeys('del(.["layout:bercail"])');
  const noKeys = await doctor();
  expect(noKeys.status, noKeys.output).not.toBe(0);
  expect(await reported(noKeys.output, "missing  Herdr keys"), noKeys.output).toBe(true);
});

it("a missing keys.json gets Herdr's default keys beside layout:bercail", async () => {
  const { freshInstall, direct, deploy, predicate } = await fixture();
  await freshInstall();
  await direct('rm -f "$APP/keys.json"');
  await deploy();
  expect(
    await predicate(`jq -e --slurpfile herdr "$ROOT/bercail/herdr-keys/keys.json" --slurpfile ours "$ROOT/bercail/keys.json" '
      keys == ["global", "layout:bercail", "terminal"]
      and .global == $herdr[0].global
      and .global["ctrl-shift-t"] == "tab.new" and .global["ctrl-shift-l"] == "layout.switch"
      and .terminal == ($herdr[0].terminal | del(.["ctrl-shift-f"]))
      and .["layout:bercail"] == $ours[0]["layout:bercail"]' "$APP/keys.json" >/dev/null`),
  ).toBe(true);
});

it("on macOS a missing keys.json gets Herdr's macOS default keys", async () => {
  const { stub, direct, deploy, predicate } = await fixture();
  stub("uname", "echo Darwin");
  await direct('mkdir -p "$APP"');
  await deploy();
  expect(
    await predicate(`jq -e --slurpfile herdr "$ROOT/bercail/herdr-keys/keys.macos.json" --slurpfile ours "$ROOT/bercail/keys.json" '
      .global == $herdr[0].global and .global["cmd-t"] == "tab.new"
      and .terminal == $herdr[0].terminal + $ours[0].terminal' "$APP/keys.json" >/dev/null`),
  ).toBe(true);
});

it("update adds the Herdr defaults a merged keys.json missed and keeps the person's keys", async () => {
  const { freshInstall, direct, quietDeploy, keys, repeatUpdate } = await fixture();
  await freshInstall();
  await direct(`jq --slurpfile ours "$ROOT/bercail/keys.json" '
      del(.global["ctrl-?"]) | .global["ctrl-shift-t"] = "my.tab" | .global["ctrl-shift-y"] = "my.own"
      | .terminal |= del(.["ctrl-shift-f"], .["ctrl-insert"], .["shift-insert"])
      | .["layout:bercail"] = $ours[0]["layout:bercail"]' "$ROOT/bercail/herdr-keys/keys.json" >"$APP/keys.json"
    cp "$ROOT/bercail/keys.json" "$BERCAIL_SHARE_DIR/herdr-app/keys.json"`);
  await quietDeploy();
  expect(
    await keys(`.global["ctrl-?"] == "app.help" and .global["ctrl-shift-t"] == "my.tab" and .global["ctrl-shift-y"] == "my.own"
      and .terminal["ctrl-insert"] == "terminal.copy" and .terminal["shift-insert"] == "terminal.paste"
      and (.terminal | has("ctrl-shift-f") | not)`),
  ).toBe(true);
  await repeatUpdate();
});

it("update adds Herdr's keys to a keys.json bercail started and keeps the person's", async () => {
  const { freshInstall, direct, quietDeploy, predicate, repeatUpdate, editKeys, keys } = await fixture();
  await freshInstall();
  await direct(`jq 'del(.terminal)' "$ROOT/bercail/keys.json" >"$BERCAIL_SHARE_DIR/herdr-app/keys.json"
    jq '{"layout:bercail": .["layout:bercail"], terminal: {"ctrl-left": "send:x", "ctrl-shift-v": "my.paste"}}' "$ROOT/bercail/keys.json" >"$APP/keys.json"`);
  await quietDeploy();
  expect(
    await predicate(`jq -e --slurpfile herdr "$ROOT/bercail/herdr-keys/keys.json" '
      .terminal == ($herdr[0].terminal | del(.["ctrl-shift-f"]) + {"ctrl-left": "send:x", "ctrl-shift-v": "my.paste"})
      and .global == $herdr[0].global and .global["alt-up"] == "agent.prev"' "$APP/keys.json" >/dev/null`),
  ).toBe(true);
  await repeatUpdate();
  await editKeys('del(.terminal["ctrl-shift-c"])');
  await quietDeploy();
  expect(await keys('.terminal | has("ctrl-shift-c") | not')).toBe(true);
  await editKeys("del(.terminal)");
  await quietDeploy();
  expect(await keys('has("terminal") | not')).toBe(true);
});

it("update adds no terminal key the person binds in another section", async () => {
  const { freshInstall, editKeys, direct, quietDeploy, keys } = await fixture();
  await freshInstall();
  await editKeys(
    'del(.terminal) | .global["ctrl-shift-c"] = "tab.new" | .["layout:bercail"]["ctrl-shift-v"] = "mine.paste"',
  );
  await direct(`jq 'del(.terminal)' "$ROOT/bercail/keys.json" >"$BERCAIL_SHARE_DIR/herdr-app/keys.json"`);
  await quietDeploy();
  expect(
    await keys(`(.terminal | has("ctrl-shift-c") or has("ctrl-shift-v") | not) and .terminal["ctrl-insert"] == "terminal.copy"
      and .global["ctrl-shift-c"] == "tab.new" and .["layout:bercail"]["ctrl-shift-v"] == "mine.paste"`),
  ).toBe(true);
});

it("update adds no Herdr key the person binds under another spelling", async () => {
  const { direct, quietDeploy, keys } = await fixture();
  await direct(`mkdir -p "$APP"
    echo '{"global":{" ctrl-T ":"space.new","shift-ctrl-w":"my.close"},"layout:mine":{"SHIFT-INSERT":"tab.new"}}' >"$APP/keys.json"`);
  await quietDeploy();
  expect(
    await keys(`.global[" ctrl-T "] == "space.new" and .global["shift-ctrl-w"] == "my.close"
      and (.global | has("ctrl-shift-t") or has("ctrl-shift-w") | not)
      and .global["ctrl-shift-o"] == "pane.split:right"
      and (.terminal | has("shift-insert") | not) and .terminal["ctrl-insert"] == "terminal.copy"`),
  ).toBe(true);
});

it("update adds no Herdr key that starts one of the person's key sequences", async () => {
  const { direct, quietDeploy, keys } = await fixture();
  await direct(`mkdir -p "$APP"
    echo '{"global":{"ctrl-insert x":"tab.new"}}' >"$APP/keys.json"`);
  await quietDeploy();
  expect(
    await keys(`.global["ctrl-insert x"] == "tab.new"
      and (.terminal | has("ctrl-insert") | not) and .terminal["shift-insert"] == "terminal.paste"`),
  ).toBe(true);
});

it("update keeps out a section the person removed before it shipped more keys there", async () => {
  const { freshInstall, direct, editKeys, quietDeploy, keys } = await fixture();
  await freshInstall();
  await direct('cp "$ROOT/bercail/keys.json" "$BERCAIL_SHARE_DIR/herdr-app/keys.json"');
  await editKeys("del(.terminal)");
  await quietDeploy();
  expect(await keys('(has("terminal") | not) and .global["ctrl-shift-l"] == "layout.switch"')).toBe(true);
});

it("deploy checks each mod with an hc that answers nothing, which never starts a core", async () => {
  const { modsAskHc, bash, predicate } = await fixture();
  modsAskHc();
  const { status, output } = await bash("deploy_herdr_app");
  expect(status, output).toBe(0);
  expect(await predicate('[[ "$(wc -l <"$BATS_TEST_TMPDIR/checks.log")" -eq 6 ]]')).toBe(true);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/hc.log" ]]')).toBe(true);
  expect(await predicate('[[ -z "$(ls -A "$TMPDIR")" ]]')).toBe(true);
});

it("deploy skips the mod check, never reaching hc, where its private hc would not come first on PATH", async () => {
  const { modsAskHc, direct, bash, predicate } = await fixture();
  modsAskHc();
  await direct('mkdir -p "$BATS_TEST_TMPDIR/with:colon"');
  const { status, output } = await bash('TMPDIR="$BATS_TEST_TMPDIR/with:colon" deploy_herdr_app');
  expect(status, output).toBe(0);
  expect(await predicate('[[ "$1" == *"skipped checking the Herdr mods"* ]]', output), output).toBe(true);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/checks.log" && ! -e "$BATS_TEST_TMPDIR/hc.log" ]]')).toBe(true);
  expect(await predicate('[[ -z "$(ls -A "$BATS_TEST_TMPDIR/with:colon")" ]]')).toBe(true);
});

it("deploy says it skipped the mod check when it cannot make a folder for the private hc", async () => {
  const { modsAskHc, bash, predicate } = await fixture();
  modsAskHc();
  const { status, output } = await bash('TMPDIR="$BATS_TEST_TMPDIR/missing" deploy_herdr_app');
  expect(status, output).toBe(0);
  expect(
    await predicate('[[ "$1" == *"skipped checking the Herdr mods: no folder for a private hc"* ]]', output),
    output,
  ).toBe(true);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/checks.log" && ! -e "$BATS_TEST_TMPDIR/hc.log" ]]')).toBe(true);
});

it("a dry run checks no mod and makes no folder for it", async () => {
  const { modsAskHc, predicate } = await fixture();
  modsAskHc();
  await predicate("DRY_RUN=1 deploy_herdr_app >/dev/null 2>&1");
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/checks.log" && -z "$(ls -A "$TMPDIR")" ]]')).toBe(true);
});

it("no Herdr app skips the step", async () => {
  const { freshInstall, direct, predicate } = await fixture();
  await freshInstall();
  // As /usr/bin:/bin on a host without Herdr: deploy's file tools, and curl and
  // mise present but blocked, so the code can't reach the real ones.
  await direct(`rm -rf "$APP"
    source "$ROOT/tests/tool_path.sh"
    tools="$BATS_TEST_TMPDIR/no-app"
    tool_path "$tools" cmp cp dirname jq ln mkdir mktemp mv rm
    for tool in curl mise; do
      printf '#!/bin/sh\\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\\nexit 127\\n' "$tool" >"$tools/$tool"
      chmod +x "$tools/$tool"
    done`);
  expect(await predicate('PATH="$tools" deploy_herdr_app >/dev/null 2>&1')).toBe(true);
  expect(await predicate('[[ ! -e "$APP" ]]')).toBe(true);
});

it("uninstall removes the layout, mod and layout:bercail keys only", async () => {
  const { freshInstall, direct, deploy, editKeys, predicate, keys } = await fixture();
  await freshInstall();
  await direct('rm -rf "$APP"');
  await deploy();
  await editKeys('.global = {"ctrl-shift-t":"tab.new"}');
  await direct("uninstall_bercail >/dev/null 2>&1");
  expect(
    await predicate(`[[ ! -e "$APP/layouts/bercail.json" && ! -e "$APP/mods/bercail-desk" && ! -e "$APP/mods/bercail-agents" && ! -e "$APP/mods/bercail-review"
    && ! -e "$APP/mods/bercail-shep" && ! -e "$APP/mods/bercail-spaces" && ! -e "$APP/mods/bercail-pane" ]]`),
  ).toBe(true);
  expect(await keys('has("layout:bercail") | not')).toBe(true);
  expect(await keys('.global["ctrl-shift-t"] == "tab.new"')).toBe(true);
});
