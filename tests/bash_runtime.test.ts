import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli } from "./shell.ts";

// An empty executable can exit zero through the calling shell's ENOEXEC fallback.
function broken(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "");
  chmodSync(file, 0o755);
}

function release(ctx: TestContext, platform: "arm64" | "x86_64" | "Linux" = "arm64") {
  const shell = isolateCli(ctx);
  const { dir, home, env, run, stub } = shell;
  delete env.INSTALL_SRC;
  stub("uname", platform === "Linux" ? "echo Linux" : `case "$1" in -m) echo ${platform} ;; *) echo Darwin ;; esac`);
  const tree = join(dir, "tree");
  const bundle = join(tree, "libexec/bash");
  const arm = join(bundle, "darwin-arm64/bin/bash");
  const intel = join(bundle, "darwin-x64/bin/bash");
  const runtime = join(home, ".local/share/bercail/bash");
  const installed = join(runtime, "bin/bash");
  const setup = run([
    "bash",
    "-ec",
    // A release tree: every tracked or new file of this checkout, as a release ships it.
    `mkdir tree
    (cd "$ROOT" && git ls-files -co --exclude-standard |
      while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\\0' "$f"; done |
      tar --null -T - -cf -) | tar -x -C tree
    printf '%s' "$BASH"`,
  ]);
  expect(setup.status, setup.output).toBe(0);
  const bash = setup.output;
  for (const file of [arm, intel]) {
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(bash, file);
    chmodSync(file, 0o755);
  }
  writeFileSync(join(bundle, "COPYING"), "GPL\n");
  writeFileSync(join(bundle, "source.tar.xz"), "source\n");

  function oldRuntime() {
    mkdirSync(dirname(installed), { recursive: true });
    copyFileSync(bash, installed);
    writeFileSync(join(runtime, "COPYING"), "old GPL\n");
  }
  function checkInstalled(expected = bash) {
    const result = run(["cmp", expected, installed]);
    expect(result.status, result.output).toBe(0);
  }
  const install = () => run(["bash", join(tree, "install.sh"), "--help"]);
  function deploy(command: string) {
    return run([
      "bash",
      "-ec",
      `source "$ROOT/lib/common.sh"
      source "$ROOT/lib/config.sh"
      export INSTALL_SRC="$PWD/tree"
      ${command}`,
    ]);
  }

  // Call the old-shell branch directly. tests/bash_floor.sh runs the entry points with a real old Bash.
  function probe(args: string[] = [], stderr: "2>err" | "2>&1" = "2>&1") {
    writeFileSync(
      join(dir, "probe.sh"),
      `printf 'bash=%s\\n' "$BASH"
      for a; do printf 'arg=[%s]\\n' "$a"; done
      printf 'path-bash=%s\\n' "$(command -v bash)"
      printf 'path-first=%s\\n' "\${PATH%%:*}"
      printf 'path=%s\\n' "$PATH"`,
    );
    return run([
      "bash",
      "-c",
      `source "$ROOT/lib/bash-runtime.sh"
      bash_runtime_exec "$PWD/probe.sh" "$PWD/tree" "$@" ${stderr}`,
      "bash",
      ...args,
    ]);
  }
  return { ...shell, tree, bundle, arm, intel, runtime, installed, oldRuntime, checkInstalled, install, deploy, probe };
}

it("install on an Apple silicon Mac replaces its bash, the source and the license, before reading its arguments", (ctx) => {
  const { runtime, installed, arm, oldRuntime, checkInstalled, install } = release(ctx);
  oldRuntime();
  const inode = statSync(installed).ino;
  const { status, output } = install();
  expect(status, output).toBe(0);
  // Renamed over, not written into: a process running the old one keeps it.
  expect(statSync(installed).ino).not.toBe(inode);
  expect(output).toContain("--client");
  checkInstalled(arm);
  accessSync(installed, constants.X_OK);
  expect(readFileSync(join(runtime, "COPYING"), "utf8")).toBe("GPL\n");
  expect(readFileSync(join(runtime, "source.tar.xz"), "utf8")).toBe("source\n");
  expect(readdirSync(runtime).sort()).toEqual(["COPYING", "bin", "source.tar.xz"]);
  expect(readdirSync(dirname(installed))).toEqual(["bash"]);
});

it("install hands children to the private runtime after the package is retired", (ctx) => {
  const { installed, run } = release(ctx);
  const result = run([
    "bash",
    "-ec",
    `source "$ROOT/lib/bash-runtime.sh"
    export PATH="$PWD/tree/libexec/bash/darwin-arm64/bin:$PATH"
    bash_runtime_install "$PWD/tree"
    mv tree/libexec/bash retired-bash
    /bin/sh -c 'command -v bash'`,
  ]);
  expect(result).toEqual({ status: 0, output: `${installed}\n` });
});

it("install on an Intel Mac copies the x64 bash", (ctx) => {
  const { arm, intel, checkInstalled, install } = release(ctx, "x86_64");
  broken(arm);
  const { status, output } = install();
  expect(status, output).toBe(0);
  checkInstalled(intel);
});

it("a release bash that does not run stops the install and keeps the bash that does", (ctx) => {
  const { arm, installed, runtime, oldRuntime, checkInstalled, install } = release(ctx);
  oldRuntime();
  broken(arm);
  const { status, output } = install();
  expect(status, output).not.toBe(0);
  expect(output).toContain(arm);
  expect(output.slice(output.indexOf(arm) + arm.length)).toContain("4.4");
  expect(output).not.toContain("--client");
  checkInstalled();
  expect(readFileSync(join(runtime, "COPYING"), "utf8")).toBe("old GPL\n");
  expect(readdirSync(dirname(installed))).toEqual(["bash"]);
});

it("update copies the release bash, and a dry run only says it would", (ctx) => {
  const { arm, runtime, checkInstalled, deploy } = release(ctx);
  const dry = deploy("DRY_RUN=1; deploy_bash_runtime");
  expect(dry.status, dry.output).toBe(0);
  expect(dry.output).toContain("[dry-run]");
  expect(dry.output.slice(dry.output.indexOf("[dry-run]"))).toContain(runtime);
  expect(existsSync(runtime)).toBe(false);
  const update = deploy("deploy_bash_runtime");
  expect(update.status, update.output).toBe(0);
  checkInstalled(arm);
});

it("an update from a release whose bash does not run fails and keeps the old one", (ctx) => {
  const { arm, oldRuntime, checkInstalled, deploy } = release(ctx);
  oldRuntime();
  broken(arm);
  const { status, output } = deploy("deploy_bash_runtime");
  expect(status, output).not.toBe(0);
  expect(output).toContain(`${arm} does not run`);
  checkInstalled();
});

it("the deployed compiled bercail leaves the release's bash out", (ctx) => {
  const { home, tree, needNode, deploy } = release(ctx, "Linux");
  needNode();
  writeFileSync(join(tree, "libexec/bercail.mjs"), 'console.log("release bundle")\n');
  const { status, output } = deploy(
    'deploy_compiled; cd "$BERCAIL_SHARE_DIR/libexec"; find . -type f >"$HOME/deployed"',
  );
  expect(status, output).toBe(0);
  expect(readFileSync(join(home, "deployed"), "utf8")).toBe("./bercail.mjs\n");
});

it("an old bash runs the script again under the installed bash, with only its folder added to PATH", (ctx) => {
  const { env, installed, oldRuntime, probe } = release(ctx);
  oldRuntime();
  const { status, output } = probe(["a", "b c", ""]);
  expect(status, output).toBe(0);
  expect(output).toBe(`bash=${installed}
arg=[a]
arg=[b c]
arg=[]
path-bash=${installed}
path-first=${dirname(installed)}
path=${dirname(installed)}:${env.PATH}
`);
});

it("an empty installed executable falls back to the package runtime", (ctx) => {
  const { arm, installed, probe } = release(ctx);
  broken(installed);
  const { status, output } = probe();
  expect(status, output).toBe(0);
  expect(output.split("\n")).toContain(`bash=${arm}`);
  expect(output.split("\n")).toContain(`path-first=${dirname(arm)}`);
  expect(readdirSync(dirname(installed))).toEqual(["bash"]);
  expect(statSync(installed).size).toBe(0);
});

it("with no bash of bercail's, an old bash stops with how to get one, and downloads nothing", (ctx) => {
  const { bundle, dir, home, probe, stub, run } = release(ctx);
  rmSync(bundle, { recursive: true });
  stub("curl", 'echo "$*" >>"${0%/*}/../curl.log"; exit 7');
  const version = run(["bash", "-c", `printf '%s is bash %s.' "$BASH" "$BASH_VERSION"`]);
  expect(version.status, version.output).toBe(0);
  expect(probe([], "2>err")).toEqual({ status: 1, output: "" });
  const err = readFileSync(join(dir, "err"), "utf8");
  expect(err.startsWith(`error: bercail needs bash 4.4 or later, and ${version.output}`), err).toBe(true);
  expect(err).toContain("curl -fsSL https://bercail.dev/install.sh | bash");
  expect(existsSync(join(dir, "curl.log"))).toBe(false);
  expect(readdirSync(home)).toEqual([]);
});

it("on Linux an old bash stops with the package manager way, not bercail's installer", (ctx) => {
  const { oldRuntime, probe } = release(ctx, "Linux");
  oldRuntime();
  const { status, output } = probe();
  expect(status, output).not.toBe(0);
  expect(output).toContain("package manager");
  expect(output).not.toContain("bercail.dev");
});

it("a bash 4.4 or later runs bercail as it is, whatever bash is installed", (ctx) => {
  const { installed, tree, run, needCompiled } = release(ctx);
  needCompiled(ctx);
  symlinkSync(join(import.meta.dirname, "../node_modules"), join(tree, "node_modules"));
  broken(installed);
  const { status, output } = run(["bash", join(tree, "bin/bercail"), "help"]);
  expect(status, output).toBe(0);
  expect(output).toMatch(/^bercail v\S+\nBuild: /);
});
