import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

it("desk agent runs the installed bercail-desk-agent in its place, else plain Pi, for the desk mod", () => {
  const { home, env, stub, run } = isolate();
  const cli = join(ROOT, "bin/bercail");
  const bin = join(home, ".local/bin");
  const wrapper = join(bin, "bercail-desk-agent");
  mkdirSync(bin, { recursive: true });
  writeFileSync(wrapper, '#!/bin/sh\necho "wrapper $$ $#"\n', { mode: 0o755 });
  stub("pi", 'echo "pi $$ $#"');
  // exec keeps the PID hc holds for the desk.
  const result = run(["bash", "-c", 'echo "$$"; exec "$1" desk agent', "desk", cli]);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toMatch(/^(\d+)\nwrapper \1 0\n$/);
  env.PATH = `${bin}:${env.PATH}`;
  const pi = { status: 0, output: expect.stringMatching(/^pi \d+ 0\n$/) };
  chmodSync(wrapper, 0o644);
  expect(run([cli, "desk", "agent"])).toEqual(pi);
  unlinkSync(wrapper);
  mkdirSync(wrapper);
  expect(run([cli, "desk", "agent"])).toEqual(pi);
  expect(run([cli, "desk", "agent", "--model", "x"])).toEqual({
    status: 2,
    output: expect.stringContaining("usage: bercail desk agent"),
  });
});

it("an update removes the boot restore an older bercail installed", () => {
  const { dir, home, stub, run } = isolate();
  const hook = join(home, ".config/omarchy/hooks/post-boot.d/bercail-desk-restore.hook");
  const staged = join(home, ".local/share/bercail/omarchy/bercail-desk-restore.hook");
  const unit = join(home, ".config/systemd/user/bercail-desk-restore.service");
  const calls = join(dir, "systemctl-calls");
  stub("systemctl", `echo "$*" >>'${calls}'`);
  stub("omarchy-hook-install", `echo "$*" >>'${join(dir, "hook-installs")}'`);
  function install(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  function update() {
    const result = run([
      "bash",
      "-c",
      `source "$ROOT/lib/common.sh"
      source "$ROOT/lib/detect.sh"
      source "$ROOT/lib/config.sh"
      source "$ROOT/lib/desk.sh"
      is_omarchy() { [[ -d "$HOME/.local/share/omarchy" ]]; }
      YES=1
      export INSTALL_SRC="$ROOT"
      deploy_finalize_permissions`,
    ]);
    expect(result.status, result.output).toBe(0);
  }
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  for (const path of [hook, staged, unit]) install(path);
  update();
  for (const path of [hook, staged, unit, join(dir, "hook-installs")]) expect(existsSync(path), path).toBe(false);
  expect(readFileSync(calls, "utf8")).toBe("--user disable bercail-desk-restore.service\n");
  unlinkSync(calls);
  // An Omarchy host had the hook alone, with no unit to disable.
  install(hook);
  update();
  expect(existsSync(hook)).toBe(false);
  expect(existsSync(calls)).toBe(false);
});
