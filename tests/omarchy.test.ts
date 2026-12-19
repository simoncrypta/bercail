import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { omarchyHost } from "./omarchy_host.ts";

it("isolated HOME detects Omarchy only via CLI/share path", () => {
  const { dir, tools, stub, libs } = omarchyHost();
  libs("is_omarchy", 1);
  stub("omarchy", 'echo omarchy >>"$HOME/../desktop-calls"');
  const cli = join(tools, "omarchy");
  symlinkSync(join(dir, "bin/omarchy"), cli);
  libs("is_omarchy");
  unlinkSync(cli);
  const system = join(dir, "usr/share/omarchy/bin");
  mkdirSync(system, { recursive: true });
  symlinkSync(join(dir, "bin/omarchy"), join(system, "omarchy"));
  libs("is_omarchy");
});

it("HOME/.local/share/omarchy detects Omarchy", () => {
  const { home, libs } = omarchyHost();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  libs("is_omarchy");
});

it("OMARCHY_PATH detects Omarchy", () => {
  const { dir, libs, env } = omarchyHost();
  env.OMARCHY_PATH = join(dir, "custom-omarchy");
  mkdirSync(env.OMARCHY_PATH);
  libs("is_omarchy");
});

it("HOME/.config/omarchy alone is not Omarchy", () => {
  const { home, libs } = omarchyHost();
  mkdirSync(join(home, ".config/omarchy"), { recursive: true });
  libs("is_omarchy", 1);
});

function hyprland() {
  const host = omarchyHost();
  const hypr = join(host.home, ".config/hypr");
  mkdirSync(hypr, { recursive: true });
  return { ...host, lua: join(hypr, "bindings.lua"), conf: join(hypr, "bindings.conf") };
}

it("bindings.lua counts as Hyprland", () => {
  const { lua, libs } = hyprland();
  writeFileSync(lua, "");
  libs("has_hyprland");
});

it("Quattro prefers bindings.lua over leftover bindings.conf", () => {
  const { conf, lua, libs } = hyprland();
  writeFileSync(conf, "");
  writeFileSync(lua, "");
  expect(libs("hypr_bindings_file")).toBe(lua);
});

it("generic Hyprland lua launches the Herdr app", () => {
  expect(omarchyHost().libs("herdr_hypr_binding_lua")).toContain('hl.dsp.exec_cmd("herdr-app")');
});

it("patch writes the Omarchy launch-or-focus binding once", () => {
  const { home, lua, libs } = hyprland();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  writeFileSync(lua, "-- user overrides\n");
  libs("patch_hypr_herdr_binding");
  const before = readFileSync(lua, "utf8");
  expect(before).toContain('hl.unbind("SUPER + ALT + RETURN")');
  expect(before).toContain('{ launch = "herdr-app", focus = "^herdr-app$" }');
  libs("patch_hypr_herdr_binding");
  expect(readFileSync(lua, "utf8")).toBe(before);
});

it("patch replaces the terminal herdr binding in bindings.conf", () => {
  const { home, conf, libs } = hyprland();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  writeFileSync(conf, "bindd = SUPER ALT, RETURN, Herdr, exec, xdg-terminal-exec herdr\n");
  libs("patch_hypr_herdr_binding");
  expect(readFileSync(conf, "utf8")).toBe(
    'bindd = SUPER ALT, RETURN, Herdr, exec, omarchy-launch-or-focus "^herdr-app$" herdr-app\n',
  );
});

it("reconfigure writes omarchy default agent pi; a choice already there stays", () => {
  const { home, libs } = omarchyHost();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  const agent = join(home, ".config/omarchy/defaults/agent");
  libs("RECONFIGURE=1 sync_omarchy_default_agent");
  expect(readFileSync(agent, "utf8")).toBe("pi\n");
  writeFileSync(agent, "custom\n");
  libs("sync_omarchy_default_agent");
  expect(readFileSync(agent, "utf8")).toBe("custom\n");
  unlinkSync(agent);
  libs("sync_omarchy_default_agent");
  expect(readFileSync(agent, "utf8")).toBe("pi\n");
});
