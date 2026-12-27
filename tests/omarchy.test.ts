import { Buffer } from "node:buffer";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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
  writeFileSync(conf, "# leftover\n");
  writeFileSync(lua, "");
  libs("patch_hypr_herdr_binding");
  expect(readFileSync(lua, "utf8")).toContain("herdr-app");
  expect(readFileSync(conf, "utf8")).toBe("# leftover\n");
});

it("generic Hyprland lua launches the Herdr app", () => {
  const { lua, libs } = hyprland();
  writeFileSync(lua, "");
  libs("patch_hypr_herdr_binding");
  expect(readFileSync(lua, "utf8")).toContain('hl.dsp.exec_cmd("herdr-app")');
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

it("a non-ASCII byte in a comment is not binding whitespace", () => {
  const { conf, libs } = hyprland();
  const comment = Buffer.from("# keep SUPER\xa0ALT, RETURN, tmux\n", "latin1");
  writeFileSync(conf, comment);
  libs("patch_hypr_herdr_binding");
  expect(readFileSync(conf)).toEqual(
    Buffer.concat([comment, Buffer.from("\nbind = SUPER ALT, RETURN, exec, herdr-app\n")]),
  );
});

it.each(["C", "C.UTF-8"])("the binding matcher follows %s whitespace", (locale) => {
  const { env, conf, libs } = hyprland();
  env.LC_ALL = locale;
  const tmux = "bind = SUPER\u2003ALT, RETURN, exec, tmux\n";
  writeFileSync(conf, tmux);
  libs("patch_hypr_herdr_binding");
  const herdr = "bind = SUPER ALT, RETURN, exec, herdr-app\n";
  expect(readFileSync(conf, "utf8")).toBe(locale === "C" ? `${tmux}\n${herdr}` : herdr);
});

it("a noninteractive update declines an unreadable binding but an approved edit fails", (ctx) => {
  const { conf, libs, unavailable } = hyprland();
  if (process.getuid?.() === 0) unavailable(ctx, "root can read mode 000 files");
  writeFileSync(conf, "# keep\n");
  chmodSync(conf, 0);
  expect(libs("YES=0 BERCAIL_NO_PROMPT=1 patch_hypr_herdr_binding")).toContain("not asking, answering no: Patch ");
  expect(libs("patch_hypr_herdr_binding", 1)).toContain(conf);
  chmodSync(conf, 0o600);
  expect(readFileSync(conf, "utf8")).toBe("# keep\n");
});

it("compiled patch reloads Hyprland and reports config errors without failing the install", () => {
  const { dir, home, tools, env, conf, stub, libs } = hyprland();
  writeFileSync(conf, "# keep\nbind = SUPER ALT, RETURN, exec, tmux\n");
  env.HYPRLAND_INSTANCE_SIGNATURE = "private";
  stub(
    "hyprctl",
    `echo "$1" >>"$HOME/reloads"
    if [ "$1" = reload ]; then exit 1; fi
    echo 'bad config'`,
  );
  symlinkSync(join(dir, "bin/hyprctl"), join(tools, "hyprctl"));
  expect(libs("run_compiled install omarchy conf")).toBe(
    "→ patching hypr bindings for the Herdr app\n→ hypr bindings updated\nwarning: hyprctl configerrors: bad config\n",
  );
  expect(readFileSync(join(home, "reloads"), "utf8")).toBe("reload\nconfigerrors\n");
  expect(readFileSync(conf, "utf8")).toBe("# keep\nbind = SUPER ALT, RETURN, exec, herdr-app\n");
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

it("compiled dry-run reports the Omarchy default agent without writing it", () => {
  const { home, libs } = omarchyHost();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  const agent = join(home, ".config/omarchy/defaults/agent");
  expect(libs("run_compiled install omarchy agent --dry-run")).toBe(
    `→ syncing omarchy default agent: pi\n→ [dry-run] would write ${agent}\n`,
  );
  expect(existsSync(agent)).toBe(false);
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
