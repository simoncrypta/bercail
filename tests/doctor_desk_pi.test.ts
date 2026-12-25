import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import deps from "../lib/deps.json" with { type: "json" };
import { isolateCli, ROOT } from "./shell.ts";

it("a real interactive bash whose rc leaves only an old Pi on PATH: doctor names it and the line, with a quote in TMPDIR", (ctx) => {
  const { dir, env, home, need, needNode, run } = isolateCli(ctx);
  needNode();
  need(ctx, "setsid", "timeout");
  const old = join(home, ".local/share/pi-node/bin");
  mkdirSync(old, { recursive: true });
  // Pi 0.75 printed its version on stderr. The rc leaves no Bash on PATH.
  writeFileSync(join(old, "pi"), '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho 0.75.5 >&2\n', { mode: 0o755 });
  writeFileSync(join(home, ".bashrc"), 'PATH="$HOME/.local/share/pi-node/bin"\n');
  env.TMPDIR = join(dir, "user's tmp");
  mkdirSync(env.TMPDIR);
  const min = deps.find((dep) => dep.name === "pi")!.min;
  env.SHELL = "/bin/bash";
  const { output } = run(["node", join(ROOT, "src/main.ts"), "doctor"]);
  expect(output).toContain(
    `  warning  bash's first pi ${old}/pi is Pi 0.75.5, older than the ${min} bercail needs; ${old} is on its PATH (see ${home}/.bashrc:1), and desks record that pi (put Pi ${min} or newer ahead of it)\n`,
  );
});
