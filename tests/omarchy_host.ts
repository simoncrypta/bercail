import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

export function omarchyHost() {
  const shell = isolate();
  shell.needNode();
  const { dir, env, run } = shell;
  env.OMARCHY_PATH = "";
  // PATH can't hide detect.sh's absolute probe. Give it a system tree of its own.
  const detect = readFileSync(join(ROOT, "lib/detect.sh"), "utf8");
  const system = "/usr/share/omarchy";
  expect(detect).toContain(system);
  writeFileSync(join(dir, "detect.sh"), detect.replaceAll(system, "$PWD/usr/share/omarchy"));
  const tools = join(dir, "tools");
  const linked = run([
    "bash",
    "-ec",
    `source "$ROOT/tests/tool_path.sh"
    tool_path tools bash node cat tr grep mktemp mkdir dirname cmp cp mv rm chmod`,
  ]);
  expect(linked.status, linked.output).toBe(0);
  function libs(script: string, status = 0) {
    const result = run(
      [
        "bash",
        "-c",
        `source "$ROOT/lib/common.sh"
      source ./detect.sh
      source "$ROOT/lib/config.sh"
      source "$ROOT/lib/omarchy.sh"
      YES=1; export INSTALL_SRC="$ROOT"
      ${script}`,
      ],
      { env: { PATH: tools } },
    );
    expect(result.status, result.output).toBe(status);
    return result.output;
  }
  return { ...shell, tools, libs };
}
