// shell_child.ts stands in for a Bats test: its helpers must start children
// with the shell options Bats would, and a failure must show what Bash wrote.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

it("a child bash started in run() has no errexit; one in bash() or stdout() keeps the case's, as in Bats", async () => {
  // Bats runs a test under set -eET, and a child bash reads exported SHELLOPTS.
  const { run, bash, stdout } = await shellChild().source("set -ET\nshopt -s inherit_errexit\nexport SHELLOPTS");
  const flags = `bash -c 'printf %s "\${-//[^eET]/}"'`;
  expect(await run(flags)).toEqual({ status: 0, output: "" });
  expect(await bash(flags)).toEqual({ status: 0, output: "eET" });
  expect(await stdout(flags)).toEqual({ status: 0, output: "eET" });
});

it("Bash that exits early rejects with what it wrote to stderr", async () => {
  const { direct } = await shellChild().source("");
  await expect(direct("echo SHELL_CHILD_MARKER >&2\nexit 3")).rejects.toThrow(/\nSHELL_CHILD_MARKER\n/);
});

it("a failed case prints its Bash's stderr in the runner's output", () => {
  const { dir, run, needNode } = isolate();
  needNode();
  const config = join(dir, "vite.config.mjs");
  // No cache in the checkout: the outer run's results and modules stay as they were.
  const test = { include: ["tests/fixtures/shell_child/fails.ts"], fsModuleCache: false };
  const options = { cacheDir: join(dir, "cache"), test };
  writeFileSync(config, `export default ${JSON.stringify(options)};\n`);
  const vp = join(ROOT, "node_modules/.bin/vp");
  const { status, output } = run([vp, "test", "run", "--config", config, "--root", ROOT], { cwd: ROOT });
  expect(status, output).toBe(1);
  expect(output).toMatch(/\/case\/diagnostics:\nSHELL_CHILD_MARKER\n/);
});
