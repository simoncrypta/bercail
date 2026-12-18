// Each case lays out a fake PATH. No real version manager or hc is run.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

function tools() {
  const { dir, run } = isolate();
  const out = join(dir, "out");
  const shims = join(dir, "share/mise/shims");
  const real = join(dir, "real");
  function fake(folder: string, name: string, body = 'echo "$0"') {
    mkdirSync(folder, { recursive: true });
    const path = join(folder, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  }
  function link(path: string[], ...names: string[]) {
    const result = run([
      "bash",
      "-c",
      'source "$ROOT/tests/tool_path.sh"; PATH="$1" tool_path "$2" "${@:3}"',
      "link",
      path.join(":"),
      out,
      ...names,
    ]);
    expect(result.status, result.output).toBe(0);
  }
  return { dir, out, shims, real, fake, link, run };
}

it("tool_path links the copy after a mise shim, not the shim", () => {
  const { out, shims, real, fake, link } = tools();
  fake(shims, "jq");
  const jq = fake(real, "jq");
  link([shims, real, "/usr/bin", "/bin"], "jq");
  expect(readlinkSync(join(out, "jq"))).toBe(jq);
});

it("tool_path skips a shim behind a trailing slash or a link", () => {
  const { dir, out, shims, real, fake, link } = tools();
  const links = join(dir, "links");
  mkdirSync(links);
  fake(shims, "jq");
  symlinkSync(fake(shims, "git"), join(links, "git"));
  const jq = fake(real, "jq");
  const git = fake(real, "git");
  link([`${shims}/`, links, real, "/usr/bin", "/bin"], "jq", "git");
  expect(readlinkSync(join(out, "jq"))).toBe(jq);
  expect(readlinkSync(join(out, "git"))).toBe(git);
});

it("tool_path skips mise's command wrappers and a link to vite-plus's vp", () => {
  const { dir, out, real, fake, link } = tools();
  const wrappers = join(dir, "share/mise/command-wrappers/bin");
  const vp = join(dir, "vite-plus");
  fake(wrappers, "git");
  mkdirSync(join(vp, "bin"), { recursive: true });
  symlinkSync(fake(join(vp, "current/bin"), "vp"), join(vp, "bin/npm"));
  const git = fake(real, "git");
  const npm = fake(real, "npm");
  link([wrappers, join(vp, "bin"), real, "/usr/bin", "/bin"], "git", "npm");
  expect(readlinkSync(join(out, "git"))).toBe(git);
  expect(readlinkSync(join(out, "npm"))).toBe(npm);
});

it("tool_path fails, naming the tool, when only a shim has it", () => {
  const { out, shims, fake, run } = tools();
  fake(shims, "frob");
  const result = run([
    "bash",
    "-c",
    'source "$ROOT/tests/tool_path.sh"; PATH="$1:/usr/bin:/bin" tool_path "$2" frob',
    "link",
    shims,
    out,
  ]);
  expect(result.status).toBe(1);
  expect(result.output).toContain(
    "no frob on PATH that is not a version manager's shim; install it, or put its own bin dir on PATH",
  );
  expect(existsSync(join(out, "frob"))).toBe(false);
});

it("tool_path links node's own executable when the node on PATH is a mise shim", () => {
  const { dir, out, shims, real, fake, link, run } = tools();
  const node = fake(join(dir, "node-install/bin"), "node", '[ "$*" = "-p process.execPath" ] && echo "$0"');
  fake(shims, "node", `exec "${node}" "$@"`);
  // No other node on PATH: the shim must be asked for its node.
  mkdirSync(real);
  const setup = run([
    "bash",
    "-ec",
    'for tool in mkdir rm ln readlink; do ln -s "$(command -v "$tool")" "$1/$tool"; done',
    "setup",
    real,
  ]);
  expect(setup.status, setup.output).toBe(0);
  link([shims, real], "node");
  expect(readlinkSync(join(out, "node"))).toBe(node);
});

it("tool_path's mise and hc fail every call, with a real one on PATH", () => {
  const { out, real, fake, link, run } = tools();
  fake(real, "mise");
  fake(real, "hc");
  link([real, "/usr/bin", "/bin"], "mise", "hc");
  for (const tool of ["mise", "hc"]) {
    expect(run(["env", "-i", `PATH=${out}`, tool, "run", "--x"])).toEqual({
      status: 127,
      output: `tool_path: ${tool} run --x: a harness must not reach the real ${tool}; write a stand-in at ${out}/${tool}\n`,
    });
  }
});

it("tool_path writes its hc stand-in in place of a link, never through it", () => {
  const { out, real, fake, link, run } = tools();
  const hc = fake(real, "hc");
  const before = readFileSync(hc, "utf8");
  mkdirSync(out);
  const stub = join(out, "hc");
  symlinkSync(hc, stub);
  link([real, "/usr/bin", "/bin"], "hc");
  expect(readFileSync(hc, "utf8")).toBe(before);
  expect(lstatSync(stub).isSymbolicLink()).toBe(false);
  expect(run([stub])).toEqual({ status: 127, output: expect.stringContaining("must not reach the real hc") });
});
