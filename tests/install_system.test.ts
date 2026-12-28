// The Linux package cascade, on a PATH with no system package managers or mise.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

const linux = it.skipIf(process.platform !== "linux");

function fixture() {
  const { dir, env, stub, run } = isolate();
  const bin = join(dir, "bin");
  const log = join(dir, "calls");
  writeFileSync(log, "");
  const tools = run([
    "bash",
    "-c",
    'source "$ROOT/tests/tool_path.sh" && tool_path "$1" bash sh dirname mkdir script',
    "_",
    bin,
  ]);
  expect(tools.status, tools.output).toBe(0);
  Object.assign(env, { PATH: bin, OMARCHY_PATH: "", LOG: log });
  // Record the actual CLI boundary: the bootstrap and compiled runs should otherwise look alike.
  stub(
    "node",
    `case "$2 $3 $4" in 'install system probe') ;; 'install system '*) echo "compiled $4" >>"$LOG";; esac
    exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`,
  );
  for (const name of ["herdr-app", "hc", "wt", "bd", "apt-get", "pacman"]) stub(name, "exit 99");
  for (const name of ["omarchy", "brew", "sudo"]) stub(name, `echo "${name} $*" >>"$LOG"; exit 1`);
  const install = (script: string) =>
    run(["bash", "-c", `for lib in common detect deps; do source "$ROOT/lib/$lib.sh"; done\n${script}`], {
      input: "rest of install.sh\n",
    });
  return { bin, env, install, stub, calls: () => readFileSync(log, "utf8").trim().split("\n") };
}

for (const [mode, packages] of [
  ["install_client_dependencies", ["jq"]],
  ["install_dependencies", ["git", "fzf", "jq"]],
] as const) {
  linux(`${mode} without mise uses the compiled cascade once per missing package, never pacman on Omarchy`, () => {
    const { install, calls } = fixture();
    const script = `${mode}; read -r rest; echo "$rest"`;
    const result = install(script);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("rest of install.sh");
    expect(result.output).toContain("warning: missing jq (install via mise, omarchy pkg add, brew, apt, or pacman)");
    expect(calls()).toEqual(
      packages.flatMap((pkg) => [
        `compiled ${pkg}`,
        `omarchy pkg add ${pkg}`,
        `brew install ${pkg}`,
        `sudo apt-get install -y ${pkg}`,
      ]),
    );
    const bootstrap = fixture();
    bootstrap.stub("node", "exit 127");
    expect(bootstrap.install(script)).toEqual(result);
    expect(bootstrap.calls()).toEqual(calls().filter((line) => !line.startsWith("compiled ")));
  });
}

linux("an Omarchy directory without the omarchy command still rules out pacman", () => {
  const { bin, env, install, calls } = fixture();
  unlinkSync(join(bin, "omarchy"));
  env.OMARCHY_PATH = join(bin, "omarchy-home");
  mkdirSync(env.OMARCHY_PATH);
  const result = install("run_compiled install system git");
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("warning: missing git");
  expect(calls()).toEqual(["compiled git", "brew install git", "sudo apt-get install -y git"]);
});

linux("a successful brew exit without the binary falls through to apt", () => {
  const { install, calls, stub } = fixture();
  stub("brew", 'echo "brew $*" >>"$LOG"');
  stub("sudo", 'echo "sudo $*" >>"$LOG"');
  const result = install("run_compiled install system jq");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["compiled jq", "omarchy pkg add jq", "brew install jq", "sudo apt-get install -y jq"]);
});

linux("curl skips brew and tries pacman only for tuicr, even on Omarchy", () => {
  const { bin, install, calls } = fixture();
  unlinkSync(join(bin, "bd"));
  const script = "if install_beads_binary || install_tuicr_binary; then exit 1; fi";
  const result = install(script);
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual([
    "brew install beads",
    "compiled curl",
    "omarchy pkg add curl",
    "sudo apt-get install -y curl",
    "brew install tuicr",
    "compiled tuicr-curl",
    "omarchy pkg add curl",
    "sudo apt-get install -y curl",
    "sudo pacman -S --needed --noconfirm curl",
  ]);
  const bootstrap = fixture();
  unlinkSync(join(bootstrap.bin, "bd"));
  bootstrap.stub("node", "exit 127");
  expect(bootstrap.install(script)).toEqual(result);
  expect(bootstrap.calls()).toEqual(calls().filter((line) => !line.startsWith("compiled ")));
});

linux("a package manager keeps terminal input but cannot read a piped install script", () => {
  const { install, calls, stub } = fixture();
  stub(
    "omarchy",
    'if [ -t 0 ]; then echo tty >>"$LOG"; elif read -r line; then echo "$line" >>"$LOG"; else echo eof >>"$LOG"; fi',
  );
  const result =
    install(`SHELL=/bin/bash script -qec 'source "$ROOT/lib/common.sh"; source "$ROOT/lib/detect.sh"; source "$ROOT/lib/deps.sh"; install_dep jq' /dev/null </dev/null
    install_dep jq; read -r rest; echo "$rest"`);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain("rest of install.sh");
  expect(calls()).toEqual(["compiled jq", "tty", "compiled jq", "eof"]);
});

linux("a missing sudo reports why apt could not start", () => {
  const { bin, install } = fixture();
  unlinkSync(join(bin, "sudo"));
  const result = install("run_compiled install system jq");
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("sudo: command not found");
});

linux("a CLI too old for system packages leaves the install to bootstrap", () => {
  const { install, stub, calls } = fixture();
  stub("node", 'case "$2" in version) exit 0;; *) echo "unsupported $2 $3 $4" >>"$LOG"; exit 2;; esac');
  stub("omarchy", 'echo "omarchy $*" >>"$LOG"');
  const result = install("install_dep jq");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["unsupported install system probe", "omarchy pkg add jq"]);
});

linux("like command -v, a non-executable file left by brew still stops the cascade", () => {
  const { install, stub, calls } = fixture();
  stub("brew", 'echo "brew $*" >>"$LOG"; : >"${0%/*}/jq"');
  const result = install("run_compiled install system jq");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["compiled jq", "omarchy pkg add jq", "brew install jq"]);
});

linux("a manager found through a literal ~/ PATH entry runs instead of falling through to sudo", () => {
  const { bin, env, install, stub, calls } = fixture();
  const tools = join(env.HOME!, "tools");
  mkdirSync(tools);
  stub("omarchy", 'echo "omarchy $*" >>"$LOG"');
  renameSync(join(bin, "omarchy"), join(tools, "omarchy"));
  env.PATH = `~/tools:${bin}`;
  const result = install("install_dep jq");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["compiled jq", "omarchy pkg add jq"]);
});

linux("the compiled dry run prints but does not run a package manager", () => {
  const { install, calls } = fixture();
  expect(install("run_compiled install system jq --dry-run")).toEqual({
    status: 0,
    output: "→ installing via omarchy pkg add: jq\n→ [dry-run] omarchy pkg add jq\n",
  });
  expect(calls()).toEqual(["compiled jq"]);
});
