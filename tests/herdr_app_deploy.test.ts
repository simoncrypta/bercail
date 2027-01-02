// Install, update, diagnose and remove the layout, mods and keys in Herdr's home.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { DOCTOR, shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, bin, env, source } = shellChild();
  function stub(tool: string, script: string) {
    writeFileSync(join(bin, tool), `#!/bin/sh\n${script}\n`, { mode: 0o777 });
  }
  mkdirSync(join(dir, "home/.config"));
  stub("herdr-app", `[ "$1" = check ] && [ -f "${dir}/check-fails" ] && exit 1\nexit 0`);
  for (const tool of ["pi", "claude", "op"]) stub(tool, "exit 0");
  stub("uname", '[ "$1" = -s ] && echo Linux && exit 0\nexec /usr/bin/uname "$@"');
  env.PATH = `${bin}:${env.PATH}`;
  env.BATS_TEST_TMPDIR = dir;
  const { direct, predicate, bash, stdout, assignOut } = await source(`{
    for lib in common detect config skills shell-rc uninstall; do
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
    await direct(`jq '.background = "canvas"' "$APP/layouts/bercail.json" >"$BATS_TEST_TMPDIR/l" && mv "$BATS_TEST_TMPDIR/l" "$APP/layouts/bercail.json"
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
    dir,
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

const linux = it.skipIf(process.platform !== "linux");

async function compiled() {
  const app = await fixture();
  await app.direct(': >"$HOME/calls"');
  app.stub("node", `echo "$2 $3 $4" >>"$HOME/calls"\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`);
  return app;
}

linux("the mod preview copies nothing, then install updates a linked mod before merging keys", async () => {
  const { direct, bash, predicate, modsAskHc, same } = await compiled();
  modsAskHc();
  await direct(`mkdir -p "$APP/mods/bercail-desk"
    echo before >"$HOME/desk"; chmod 640 "$HOME/desk"
    ln -s "$HOME/desk" "$APP/mods/bercail-desk/main.js"`);
  const preview = await bash("DRY_RUN=1 deploy_herdr_app");
  expect(preview.status, preview.output).toBe(0);
  expect(preview.output).toMatch(/\[dry-run\] cp .*\/mods\/bercail-desk\/main.js -> /);
  expect(
    await predicate(`[[ $(<"$HOME/desk") == before && ! -e "$APP/mods/bercail-pane" &&
    ! -e "$BATS_TEST_TMPDIR/checks.log" ]]`),
  ).toBe(true);
  const install = await bash("deploy_herdr_app");
  expect(install.status, install.output).toBe(0);
  expect(await same("mods/bercail-desk/main.js")).toBe(true);
  expect(await predicate(`[[ -L "$APP/mods/bercail-desk/main.js" && $(stat -c %a "$HOME/desk") == 640 ]]`)).toBe(true);
  const steps = await bash(`grep -v ' probe$' "$HOME/calls"`);
  const deploy = ["install herdr layout", "install herdr-mods copy", "install herdr keys"];
  expect(steps.output.split("\n")).toEqual([...deploy, ...deploy, "install herdr-mods check"]);
});

for (const engine of ["compiled", "bootstrap"]) {
  linux(`${engine}: an update takes its mod files from the library running the deploy`, async () => {
    const { direct, stub, deploy, same, predicate } = await compiled();
    if (engine === "bootstrap") stub("node", "exit 127");
    await direct(`cp "$ROOT"/lib/{config.sh,herdr-*.jq} "$HOME/"
      echo '["mods/bercail-desk/mod.json"]' >"$HOME/herdr-mods.json"
      source "$HOME/config.sh"`);
    await deploy();
    expect(await same("mods/bercail-desk/mod.json")).toBe(true);
    expect(await predicate('[[ ! -e "$APP/mods/bercail-desk/main.js" ]]')).toBe(true);
    expect(await predicate(`grep -qx 'install herdr-mods copy' "$HOME/calls"`)).toBe(engine === "compiled");
  });

  linux(`${engine}: the mod checker gets no live Herdr address and warns without stopping`, async () => {
    const { dir, stub, bash, predicate } = await compiled();
    if (engine === "bootstrap") stub("node", "echo install-config-v1");
    stub("hc", `echo reached >>'${dir}/hc.log'`);
    stub(
      "herdr-app",
      `
      [ "$1" = check ] || exit 2
      echo "$2" >>'${dir}/checks.log'
      if [ "$HOME" = '${dir}/home' ] || [ "$XDG_RUNTIME_DIR" = '${dir}/run' ] ||
        [ -n "$HC_SOCKET$HC_TERMINAL_ID" ] || [ "$HERDR_APP_CONFIG_DIR" = '${dir}/home/.config/herdr-app' ]; then
        echo leaked >>'${dir}/hc.log'
      fi
      hc machine ls --json
      echo 'internal check output' >&2
      [ "\${2##*/}" != bercail-desk ]`,
    );
    const result = await bash(`export HC_SOCKET="$HOME/socket" HC_TERMINAL_ID=test HERDR_APP_CONFIG_DIR
      deploy_herdr_app`);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("warning: herdr-app check failed for the bercail-desk mod");
    expect(result.output).not.toContain("internal check output");
    expect(
      await predicate(`[[ $(wc -l <"$BATS_TEST_TMPDIR/checks.log") == \${#HERDR_APP_MODS[@]} &&
      ! -e "$BATS_TEST_TMPDIR/hc.log" && -z $(ls -A "$TMPDIR") ]]`),
    ).toBe(true);
    expect(await predicate(`grep -qx 'install herdr-mods check' "$HOME/calls"`)).toBe(engine === "compiled");
  });
}

linux("a colon in the private hc path skips every compiled check", async () => {
  const { direct, modsAskHc, bash, predicate } = await compiled();
  modsAskHc();
  await direct('mkdir "$TMPDIR/with:colon"');
  const result = await bash('TMPDIR="$TMPDIR/with:colon" deploy_herdr_app');
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain("skipped checking the Herdr mods: no private hc");
  expect(
    await predicate(`[[ ! -e "$BATS_TEST_TMPDIR/checks.log" && ! -e "$BATS_TEST_TMPDIR/hc.log" &&
    -z $(ls -A "$TMPDIR/with:colon") ]] && grep -qx 'install herdr-mods check' "$HOME/calls"`),
  ).toBe(true);
});

const installShell = 'source "$ROOT/lib/common.sh"; source "$ROOT/lib/detect.sh"; source "$ROOT/lib/config.sh"';

linux("a client without jq or a CLI previews and installs the mods and records client mode", async () => {
  const { stub, bash, predicate, same } = await fixture();
  for (const tool of ["jq", "node"]) stub(tool, "exit 127");
  const preview = await bash(`bash -ec '${installShell}; DRY_RUN=1; deploy_client'`);
  expect(preview.status, preview.output).toBe(0);
  expect(preview.output).toContain("/mods/bercail-desk/main.js -> ");
  expect(await predicate('[[ ! -e "$APP" && ! -e "$BERCAIL_INSTALL_MODE_FILE" ]]')).toBe(true);
  const install = await bash(`bash -ec '${installShell}; deploy_client'`);
  expect(install.status, install.output).toBe(0);
  expect(await same("mods/bercail-desk/main.js")).toBe(true);
  expect(await predicate('[[ $(<"$BERCAIL_INSTALL_MODE_FILE") == client ]]')).toBe(true);
});

linux("a file blocking the mods directory keeps the host mkdir diagnostic", async () => {
  const { direct, bash, predicate } = await compiled();
  await direct('mkdir -p "$APP"; echo mine >"$APP/mods"');
  const blocked = await bash(`LC_ALL=C bash -ec 'mkdir -p "$1/mods/bercail-desk"' _ "$APP"`);
  expect(blocked.status).toBe(1);
  expect(blocked.output).toContain("Not a directory");
  const result = await bash(`LC_ALL=C bash -ec '${installShell}; deploy_herdr_app'`);
  expect(result.status, result.output).toBe(blocked.status);
  expect(result.output).toContain(blocked.output);
  expect(await predicate('[[ $(<"$APP/mods") == mine && ! -e "$APP/keys.json" ]]')).toBe(true);
});

linux.each(["copy", "check"])("a failed compiled mod %s is not retried by Bash", async (step) => {
  const { stub, modsAskHc, bash, predicate } = await fixture();
  modsAskHc();
  stub(
    "node",
    `
    [ "$3" = herdr-mods ] || exit 127
    case "$4" in
      probe) echo install-herdr-mods-v1 ;;
      ${step}) echo failed >>"$HOME/attempts"; exit 23 ;;
      *) exit 0 ;;
    esac`,
  );
  const result = await bash(`bash -ec '${installShell}; deploy_herdr_app'`);
  expect(result.status, result.output).toBe(23);
  expect(
    await predicate(`[[ $(<"$HOME/attempts") == failed && ! -e "$APP/mods" && ! -e "$BATS_TEST_TMPDIR/checks.log" ]]`),
  ).toBe(true);
});

linux("a forced preview and install write through linked Herdr files and keep their modes", async () => {
  const { direct, bash, predicate, layout, keys } = await compiled();
  await direct(`mkdir -p "$APP/layouts"
    echo '{"toast":"mine"}' >"$HOME/layout"
    echo '{"layout:bercail":{"ctrl-shift-f":"mine"}}' >"$HOME/keys"
    chmod 640 "$HOME/layout" "$HOME/keys"
    ln -s "$HOME/layout" "$APP/layouts/bercail.json"
    ln -s "$HOME/keys" "$APP/keys.json"`);
  const steps = "FORCE=1; deploy_herdr_app_layout && deploy_herdr_app_keys";
  const preview = await bash(`DRY_RUN=1; ${steps}`);
  expect(preview.status, preview.output).toBe(0);
  expect(preview.output).toContain("[dry-run] cp ");
  expect(preview.output).toContain("keys.json (bercail's keys)");
  expect(await layout('keys == ["toast"]')).toBe(true);
  expect(await keys('keys == ["layout:bercail"]')).toBe(true);
  expect(await predicate('[[ ! -e "$BERCAIL_SHARE_DIR/herdr-app" ]]')).toBe(true);
  const result = await bash(steps);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain('kept your toast mod "mine"');
  expect(result.output).toContain("warning: key ctrl-shift-f: yours is mine");
  expect(await layout('.background == "chrome" and .toast == "mine"')).toBe(true);
  expect(await keys('.global["ctrl-shift-t"] == "tab.new"')).toBe(true);
  expect(
    await predicate(`[[ -L "$APP/layouts/bercail.json" && -L "$APP/keys.json" &&
    $(stat -c %a "$HOME/layout" "$HOME/keys") == $'640\\n640' &&
    $(stat -c %a "$BERCAIL_SHARE_DIR/herdr-app/"{layouts/bercail,keys}.json) == $'600\\n600' ]]`),
  ).toBe(true);
  for (const step of ["layout", "keys"]) {
    expect(await predicate(`[[ $(grep -cx "install herdr $1" "$HOME/calls") == 2 ]]`, step)).toBe(true);
  }
});

linux("an old CLI leaves both steps to Bash but a failed Herdr write never retries", async () => {
  const { stub, direct, bash, predicate, keys, same } = await fixture();
  await direct('mkdir -p "$APP"');
  stub("node", 'if [ "$4" = probe ]; then echo install-herdr-v1; else exit 23; fi');
  for (const step of ["layout", "keys"]) {
    expect(await bash(`deploy_herdr_app_${step}`)).toEqual({ status: 23, output: "" });
  }
  expect(await predicate('[[ -z "$(ls -A "$APP")" && ! -e "$BERCAIL_SHARE_DIR/herdr-app" ]]')).toBe(true);
  stub("node", "echo install-config-v1");
  await direct("deploy_herdr_app_layout; deploy_herdr_app_keys");
  expect(await same("layouts/bercail.json")).toBe(true);
  expect(await keys('.global["ctrl-shift-t"] == "tab.new"')).toBe(true);
});

linux("Bash reads the original source path when Node cannot decode it", async () => {
  const { direct, predicate, same, keys } = await compiled();
  await direct(`INSTALL_SRC="$HOME/"$'\\xff'; ln -s "$ROOT" "$INSTALL_SRC"; mkdir -p "$APP"
    deploy_herdr_app_layout; deploy_herdr_app_keys`);
  expect(await same("layouts/bercail.json")).toBe(true);
  expect(await keys('.global["ctrl-shift-t"] == "tab.new"')).toBe(true);
  expect(
    await predicate(
      `grep -qx 'install herdr probe' "$HOME/calls" && ! grep -Eq 'install herdr (layout|keys)' "$HOME/calls"`,
    ),
  ).toBe(true);
});

linux("an empty record cannot take ownership of an empty keymap", async () => {
  const { direct, bash, stub, predicate } = await compiled();
  await direct(`mkdir -p "$APP" "$BERCAIL_SHARE_DIR/herdr-app"
    : >"$APP/keys.json"; : >"$BERCAIL_SHARE_DIR/herdr-app/keys.json"`);
  for (const engine of ["compiled", "bootstrap"]) {
    if (engine === "bootstrap") stub("node", "exit 127");
    const result = await bash("deploy_herdr_app_keys");
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("warning: could not merge bercail's keys");
    expect(await predicate('[[ ! -s "$APP/keys.json" && ! -s "$BERCAIL_SHARE_DIR/herdr-app/keys.json" ]]')).toBe(true);
  }
  expect(await predicate(`grep -qx 'install herdr keys' "$HOME/calls"`)).toBe(true);
});

linux("missing layout filters cannot adopt a foreign layout or erase a live desk", async () => {
  const { direct, bash, stub, predicate } = await compiled();
  await direct(`cp "$ROOT/lib/config.sh" "$HOME/config.sh"; source "$HOME/config.sh"
    mkdir -p "$APP/layouts"
    echo '{"id":"agent-stack","children":[{"id":"desk-t1"}]}' >"$HOME/before"
    cp "$HOME/before" "$APP/layouts/bercail.json"`);
  for (const engine of ["compiled", "bootstrap"]) {
    if (engine === "bootstrap") stub("node", "exit 127");
    for (const force of [0, 1]) {
      const result = await bash(`FORCE=${force} deploy_herdr_app_layout`);
      expect(result.status, result.output).toBe(1);
      expect(
        await predicate('cmp "$HOME/before" "$APP/layouts/bercail.json" && [[ ! -e "$BERCAIL_SHARE_DIR/herdr-app" ]]'),
      ).toBe(true);
    }
  }
});

for (const engine of ["compiled", "bootstrap"]) {
  linux.each(["empty", "null", "false"])(`${engine}: preserve keys and record on merge result %s`, async (jq) => {
    const { direct, bash, stub, predicate } = await compiled();
    if (engine === "bootstrap") stub("node", "exit 127");
    await direct(
      `cp "$ROOT/lib/config.sh" "$HOME/"; source "$HOME/config.sh"
      echo "$1" >"$HOME/herdr-keys.jq"
      mkdir -p "$APP" "$BERCAIL_SHARE_DIR/herdr-app"
      record="$BERCAIL_SHARE_DIR/herdr-app/keys.json"
      echo '{"layout:bercail":{"ctrl-shift-f":"mine"},"private":{"ctrl-q":"private"}}' >"$HOME/live"
      cp "$HOME/live" "$APP/keys.json"
      echo '{}' >"$HOME/previous"; cp "$HOME/previous" "$record"`,
      jq,
    );
    const result = await bash("deploy_herdr_app_keys");
    expect(await predicate(`grep -qx 'install herdr keys' "$HOME/calls"`)).toBe(engine === "compiled");
    expect(result.status, result.output).toBe(0);
    expect.soft(result.output).toContain("warning: could not merge bercail's keys");
    expect.soft(await predicate('cmp "$HOME/live" "$APP/keys.json"')).toBe(true);
    expect(await predicate('cmp "$HOME/previous" "$record"')).toBe(true);
  });

  linux(`${engine}: --force repairs an array instead of a layout`, async () => {
    const { direct, bash, stub, predicate, same } = await compiled();
    if (engine === "bootstrap") stub("node", "exit 127");
    await direct(`mkdir -p "$APP/layouts"; echo '[]' >"$APP/layouts/bercail.json"`);
    const result = await bash("FORCE=1 deploy_herdr_app_layout");
    expect(await predicate(`grep -qx 'install herdr layout' "$HOME/calls"`)).toBe(engine === "compiled");
    expect(result.status, result.output).toBe(0);
    expect(await same("layouts/bercail.json")).toBe(true);
    expect(
      await predicate('cmp "$ROOT/bercail/layouts/bercail.json" "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"'),
    ).toBe(true);
  });

  linux(`${engine}: only --force repairs bad children and keeps the active desk and toast`, async () => {
    const { direct, bash, stub, predicate, layout } = await compiled();
    if (engine === "bootstrap") stub("node", "exit 127");
    await direct(`mkdir -p "$APP/layouts"
      jq '.toast = "mine" | (.. | objects | select(.id == "agent-stack")) |=
        (.children += [{id:123}, false, {id:"desk-private"}] | .active = "desk-private")' "$ROOT/bercail/layouts/bercail.json" >"$HOME/live"
      cp "$HOME/live" "$APP/layouts/bercail.json"`);
    const keep = await bash("deploy_herdr_app_layout");
    expect.soft(keep.status, keep.output).toBe(0);
    expect.soft(keep.output).toContain("keeping existing");
    expect(
      await predicate('cmp "$HOME/live" "$APP/layouts/bercail.json" && [[ ! -e "$BERCAIL_SHARE_DIR/herdr-app" ]]'),
    ).toBe(true);
    const repair = await bash("FORCE=1 deploy_herdr_app_layout");
    expect(await predicate(`grep -qx 'install herdr layout' "$HOME/calls"`)).toBe(engine === "compiled");
    expect(repair.status, repair.output).toBe(0);
    expect(
      await layout(`.toast == "mine" and (.. | objects | select(.id == "agent-stack") |
      .active == "desk-private" and [.children[].id] == ["empty", "desk-private"])`),
    ).toBe(true);
    expect(
      await predicate('cmp "$ROOT/bercail/layouts/bercail.json" "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"'),
    ).toBe(true);
  });

  for (const filter of ["shape", "desks"]) {
    const broken = ["unclosed(", "empty", "null", "false", "[]"];
    linux.each(broken)(`${engine}: preserve layouts on broken ${filter} filter: %s`, async (jq) => {
      const { direct, bash, stub, predicate } = await compiled();
      if (engine === "bootstrap") stub("node", "exit 127");
      await direct(
        `cp "$ROOT/lib/config.sh" "$HOME/"
        source "$HOME/config.sh"
        echo . >"$HOME/herdr-${filter === "shape" ? "desks" : "shape"}.jq"
        echo "$1" >"$HOME/herdr-${filter}.jq"
        mkdir -p "$APP/layouts"
        record="$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"
        echo '{"id":"agent-stack","toast":"mine","active":"desk-private","children":[{"id":"desk-private"}]}' >"$HOME/live"
        cp "$HOME/live" "$APP/layouts/bercail.json"`,
        jq,
      );
      if (filter === "desks") {
        await direct(`mkdir -p "$BERCAIL_SHARE_DIR/herdr-app/layouts"
          echo '{}' >"$HOME/previous"; cp "$HOME/previous" "$record"`);
      }
      const result = await bash("deploy_herdr_app_layout");
      expect(await predicate(`grep -qx 'install herdr layout' "$HOME/calls"`)).toBe(engine === "compiled");
      expect.soft(result.status, result.output).toBe(1);
      expect.soft(result.output).toContain("warning:");
      expect.soft(await predicate('cmp "$HOME/live" "$APP/layouts/bercail.json"')).toBe(true);
      const unchanged = filter === "desks" ? 'cmp "$HOME/previous" "$record"' : '[[ ! -e "$record" ]]';
      expect(await predicate(unchanged)).toBe(true);
    });
  }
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
  const { recordedKeysUpdate, keys, reported, predicate, repeatUpdate } = await compiled();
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
  const out = await direct(`out="$(${DOCTOR} 2>&1)" || true\n_sc_out=$out`);
  expect(await reported(out, "conflict  Herdr key ctrl-shift-f: yours is my.files"), out).toBe(true);
  expect(await reported(out, "conflict  Herdr key alt-shift-up: the terminal section binds it"), out).toBe(true);
  expect(await reported(out, "conflict  Herdr key ctrl-shift-s: not in layout:bercail"), out).toBe(true);
  await direct(
    `jq 'del(.terminal) | .["layout:bercail"] = $ours[0]["layout:bercail"]' --slurpfile ours "$ROOT/bercail/keys.json" "$APP/keys.json" >"$K" && mv "$K" "$APP/keys.json"`,
  );
  const clean = await direct(`out="$(${DOCTOR} 2>&1)" || true\n_sc_out=$out`);
  expect(await reported(clean, "conflict"), clean).toBe(false);
});

it("doctor names each Pi app key the bercail layout takes before Pi sees it", async () => {
  const { deploy, assignOut, direct, reported, editKeys } = await fixture();
  await deploy();
  const { output } = await assignOut(`${DOCTOR} 2>&1`);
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
  const moved = await assignOut(`${DOCTOR} 2>&1`);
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
  const { deploy, direct, bash, reported } = await fixture();
  await deploy();
  await direct('"$1" "$ROOT/src/main.ts" bstack pi-keys', process.execPath);
  const { output } = await bash(DOCTOR);
  expect(await reported(output, "ok  Herdr keys layout:bercail"), output).toBe(true);
  expect(await reported(output, "shadowed"), output).toBe(false);
});

it("update keeps the app's layout edits and restores the mod", async () => {
  const { appEditsThenUpdate, layout, same } = await fixture();
  await appEditsThenUpdate();
  expect(await layout('.background == "canvas"')).toBe(true);
  expect(await same("mods/bercail-desk/main.js")).toBe(true);
});

const oldLayout = `jq '.background = "old"' "$ROOT/bercail/layouts/bercail.json" >"$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"`;

const oldKeys = '{"layout:bercail":{"ctrl-shift-r":"old.review"}}';
const newReview = '.["layout:bercail"]["ctrl-shift-r"] == "bercail-desk.review"';

linux.each([
  ["linked", "layout", "layouts/bercail.json", '{"background":"old"}', '.background == "chrome"'],
  ["linked", "keys", "keys.json", oldKeys, newReview],
  ["plain", "keys", "keys.json", oldKeys, newReview],
])("a cut-short %s %s copy keeps the file and record for retry", async (kind, step, file, old, updated) => {
  const { direct, stub, bash, predicate } = await compiled();
  await direct(
    `mkdir -p "$APP/layouts" "$BERCAIL_SHARE_DIR/herdr-app/layouts"
    export live="$APP/$1"; record="$BERCAIL_SHARE_DIR/herdr-app/$1"
    export target="$live"
    if [[ $3 == linked ]]; then
      target="$HOME/live"
      ln -s "$target" "$live"
    fi
    echo "$2" >"$HOME/old"
    cp "$HOME/old" "$record"
    cp "$HOME/old" "$target"
    chmod 640 "$target"`,
    file,
    old,
    kind,
  );
  stub(
    "cp",
    `for dest; do :; done
    # Cut off the new content, not the cp -p that preserves the old mode.
    if [ "$1" = -- ]; then
      case "$dest" in
        "$live"|"$target"|"\${target%/*}"/.bc-*/f)
          printf '{' >"$dest"
          echo 'cp: simulated app write failure' >&2; exit 1 ;;
      esac
    fi
    exec /usr/bin/cp "$@"`,
  );
  const failed = await bash("deploy_herdr_app");
  expect(failed.status, failed.output).toBe(0);
  expect(failed.output).toContain("cp: simulated app write failure");
  expect(await predicate('cmp "$HOME/old" "$live"')).toBe(true);
  expect.soft(await predicate('cmp "$HOME/old" "$record"')).toBe(true);
  if (step === "keys") expect(failed.output).toContain("key ctrl-shift-r: yours is old.review");

  stub("cp", 'exec /usr/bin/cp "$@"');
  const retried = await bash("deploy_herdr_app");
  expect(retried.status, retried.output).toBe(0);
  expect(await predicate(`[[ $(grep -cx "install herdr $1" "$HOME/calls") == 2 ]]`, step)).toBe(true);
  expect(await predicate('[[ -L "$live" ]]')).toBe(kind === "linked");
  expect(await predicate('[[ "$live" -ef "$target" && $(stat -c %a "$target") == 640 ]]')).toBe(true);
  expect(await predicate('jq -e "$1" "$live" >/dev/null', updated)).toBe(true);
  expect(await predicate('jq -e "$1" "$record" >/dev/null', updated)).toBe(true);
});

it("a new shipped layout replaces the installed one", async () => {
  const { appEditsThenUpdate, direct, same, reported } = await fixture();
  await appEditsThenUpdate();
  await direct(oldLayout);
  const out = await direct('out="$(deploy_herdr_app)"\n_sc_out=$out');
  expect(await same("layouts/bercail.json")).toBe(true);
  expect(await reported(out, "kept your toast mod"), out).toBe(false);
});

it("a new shipped layout keeps the live desk blocks", async () => {
  const { freshInstall, direct, deploy, layout, predicate } = await compiled();
  await freshInstall();
  // Before the sheet, desk and main sat directly in work-body. Some copies lost the panel column too.
  await direct(`jq 'walk(if type == "object" and .id == "panel" then .children[0] + {size: {px: 240}}
    elif type == "object" and .content.props.role == "nav" then .id = "shep-nav"
    elif type == "object" and .id == "work-body" then .children |= map(if .id == "sheet" then .children[] else . end)
    else . end)' "$ROOT/bercail/layouts/bercail.json" >"$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json"
    jq '(.. | objects | select(.id == "agent-stack")) |= (.children += [
        {id: "desk-t2x", type: "block", content: {terminal: "t2x"}, padding: [6, 6]},
        {id: "desk-t5p", type: "block", content: {terminal: "t5p"}, padding: [6, 6]}] | .active = "desk-t5p")' "$BERCAIL_SHARE_DIR/herdr-app/layouts/bercail.json" >"$APP/layouts/bercail.json"`);
  await deploy();
  // The old nav remembers adding Shep. Reusing its id leaves the new, empty Shep stack blank.
  expect(
    await layout('.children[] | select(.content.props.role == "nav") | .id != "shep-nav" and .id != "sheet-nav"'),
  ).toBe(true);
  expect(
    await layout(`.. | objects | select(.id == "sheet") | .. | objects | select(.id == "agent-stack")
      | [.children[].id] == ["empty", "desk-t2x", "desk-t5p"]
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
  expect(await layout('.toast == "omarchy-notifications" and .background == "chrome"')).toBe(true);
  expect(await reported(out, 'kept your toast mod "omarchy-notifications"', "-qF"), out).toBe(true);
});

it("bercail's layout with only runtime changes is adopted", async () => {
  const { freshInstall, direct, reported, layout, predicate } = await compiled();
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
  const { freshInstall, direct, deploy, layout, same } = await compiled();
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
  const doctor = () => assignOut(DOCTOR);
  const clean = await doctor();
  for (const line of ["ok  Herdr layout bercail", "ok  Herdr mod bercail-desk", "ok  Herdr keys layout:bercail"])
    expect(await reported(clean.output, line), clean.output).toBe(true);
  await direct(`echo stale >>"$APP/mods/bercail-desk/main.js"
    record_install_source >/dev/null`);
  const stale = await doctor();
  expect(await reported(stale.output, "stale  Herdr mod file"), stale.output).toBe(true);
  await deploy();
  await direct('rm -f "$APP/mods/bercail-pane/follow.js"');
  const missing = await doctor();
  expect(
    await predicate('grep -qF "missing  Herdr mod file $APP/mods/bercail-pane/follow.js" <<<"$1"', missing.output),
    missing.output,
  ).toBe(true);
  await deploy();
  await editKeys('del(.["layout:bercail"])');
  const noKeys = await doctor();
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
