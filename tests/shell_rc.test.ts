import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

const libs = `source "$ROOT/lib/common.sh"
source "$ROOT/lib/detect.sh"
source "$ROOT/lib/shell-rc.sh"
rc="$HOME/.bashrc"`;

it("re-running the marker block upsert leaves .bashrc unchanged", () => {
  const { home, dir, run } = isolate();
  const rc = join(home, ".bashrc");
  const alias = 'alias ll="ls -l"';
  writeFileSync(rc, `${alias}\n`);
  const result = run([
    "bash",
    "-c",
    `${libs}
    upsert_marker_block "$rc" bash >/dev/null
    cp "$rc" first
    upsert_marker_block "$rc" bash >/dev/null
    upsert_marker_block "$rc" bash >/dev/null
    grep -cF "$BERCAIL_MARKER_START" "$rc"`,
  ]);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toBe("1\n");
  const text = readFileSync(rc, "utf8");
  expect(text).toBe(readFileSync(join(dir, "first"), "utf8"));
  expect(text.split("\n")[0]).toBe(alias);
});

it("shell integration keeps a person's worktree-dev and still installs the marker", () => {
  const { home, run } = isolate();
  const rc = join(home, ".bashrc");
  const mine = "worktree-dev() { echo mine; }";
  writeFileSync(rc, `${mine}\n`);
  const script = `${libs}
    install_shell_integration >/dev/null
    grep -qF "$BERCAIL_MARKER_START" "$rc"`;
  const result = run(["bash", "-c", script], { env: { SHELL: "/bin/bash" } });
  expect(result.status, result.output).toBe(0);
  expect(readFileSync(rc, "utf8").split("\n")).toContain(mine);
});
