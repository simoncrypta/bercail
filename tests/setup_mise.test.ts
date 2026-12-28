// tests/setup.ts puts the tools mise installed on every test's PATH by their own
// bin dirs. CI's bd is one: mise-action puts only mise's shims on PATH, and a
// test's shell drops those (tests/shell.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

// A Vitest run under tests/setup.ts. PATH gets only the dirs that `path` picks
// and a dir with bash, env and node.
function probeRun(path: (dirs: { mise: string; shims: string; tools: string }) => string[], cases?: string) {
  const { dir, run, needNode } = isolate();
  needNode();
  const dirs = { mise: join(dir, "mise-bin"), shims: join(dir, "mise/shims"), tools: join(dir, "tools") };
  const script = (file: string, body: string) => writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  for (const at of Object.values(dirs)) mkdirSync(at, { recursive: true });
  script(
    join(dirs.mise, "mise"),
    '[ "$*" = bin-paths ] && cd "${0%/*}/.." && printf "%s\\n" "$PWD/other" "$PWD/tools"',
  );
  script(join(dirs.shims, "probe"), "exit 1");
  script(join(dirs.tools, "probe"), "exit 0");
  const host = join(dir, "host");
  const linked = run(["bash", "-c", '. "$ROOT/tests/tool_path.sh" && tool_path "$1" bash env node', "_", host]);
  expect(linked.status, linked.output).toBe(0);

  const test = { include: ["*.test.ts"], setupFiles: [join(ROOT, "tests/setup.ts")], globals: true };
  const root = join(dir, "fixture");
  mkdirSync(root);
  writeFileSync(join(root, "vitest.config.mjs"), `export default ${JSON.stringify({ test })};\n`);
  const probe = `test("probe", () => {
  const found = isolate().run(["bash", "-c", "command -v probe"]);
  expect(found.output).toBe(${JSON.stringify(`${join(dirs.tools, "probe")}\n`)});
});`;
  writeFileSync(
    join(root, "probe.test.ts"),
    `import { isolate } from ${JSON.stringify(join(ROOT, "tests/shell.ts"))};\n${cases ?? probe}\n`,
  );
  const vp = join(ROOT, "node_modules/.bin/vp");
  const PATH = [...path(dirs), host].join(":");
  return run([vp, "test", "--run", "--root", root, "--config", join(root, "vitest.config.mjs")], {
    cwd: ROOT,
    env: { PATH },
  });
}

it("a tool only mise's shims reach is on a test shell's PATH, in its own bin dir", () => {
  const { status, output } = probeRun(({ mise, shims }) => [mise, shims]);
  expect(status, output).toBe(0);
  expect(output).toContain("1 passed");
});

it("with no mise on PATH, a test shell keeps the PATH it was given", () => {
  const { status, output } = probeRun(({ tools }) => [tools]);
  expect(status, output).toBe(0);
  expect(output).toContain("1 passed");
});

it("an unfaked tool fails the calling test even if it ignores the exit status, but a case's fake wins", () => {
  const tools = ["gh", "gt", "origin", "entire", "pi"];
  const { status, output } = probeRun(
    () => [],
    `test.each(${JSON.stringify(tools)})("swallowed %s", (tool) => {
  const result = isolate().run([tool, "private-input"]);
  expect(result.output).not.toContain("private-input");
});
test("explicit fake", () => {
  const { stub, run } = isolate();
  stub("gh", "echo fake");
  expect(run(["gh"]).output).toBe("fake\\n");
});`,
  );
  expect(status, output).toBe(1);
  expect(output).toContain("5 failed");
  expect(output).toContain("1 passed");
  for (const tool of tools) {
    expect(output).toContain(`swallowed ${tool}`);
    expect(output).toContain(`not a stand-in:\n${tool}`);
  }
  expect(output).not.toContain("private-input");
});
