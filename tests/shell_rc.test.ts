import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

function profile() {
  const box = isolate();
  box.needNode();
  const rc = join(box.home, ".zshrc");
  const brew = 'eval "$(/opt/homebrew/bin/brew shellenv)"';
  const block = `# >>> bercail v1.2.3
${brew}
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
source "$HOME/.config/bercail/shell/bercail.zsh"
# <<< bercail
`;
  box.env.SHELL = "/bin/zsh";
  const edit = `edit() {
    BERCAIL_RC="$HOME/.zshrc" BERCAIL_RC_VERSION=1.2.3 BERCAIL_RC_SHELL=zsh BERCAIL_RC_BREW='${brew}' \\
      run_compiled install shell-rc "$@"
  }`;
  function run(script: string, status = 0) {
    const result = box.run(["bash", "-c", `${libs}\n${edit}\n${script}`]);
    expect(result.status, result.output).toBe(status);
    return result.output;
  }
  return { ...box, rc, block, run };
}

it("compiled upsert follows a link on first append, then replaces the link on amendment", () => {
  const { dir, rc, block, run } = profile();
  const target = join(dir, "my zshrc");
  writeFileSync(target, "alias ls='ls -F'\n");
  symlinkSync(target, rc);
  expect(run("edit upsert")).toBe(`→ adding marker block to ${rc}\n`);
  const first = `alias ls='ls -F'\n\n${block}`;
  expect(readFileSync(target, "utf8")).toBe(first);
  expect(run("edit upsert")).toBe(`→ amending marker block in ${rc}\n`);
  expect(readFileSync(rc, "utf8")).toBe(first);
  expect(statSync(rc).mode & 0o777).toBe(0o600);
  expect(run("edit remove")).toBe(`→ removing marker block from ${rc}\n`);
  expect(readFileSync(rc, "utf8")).toBe("alias ls='ls -F'\n\n");
  expect(readFileSync(target, "utf8")).toBe(first);
});

it("compiled amendment folds old blocks into one and keeps user bytes on both sides", () => {
  const { rc, block, run } = profile();
  const old = "# >>> bercail v0\nstale\n# <<< bercail\n";
  const prefix = Buffer.from([35, 32, 255, 10, 10]);
  writeFileSync(rc, Buffer.concat([prefix, Buffer.from(`${old}first\n${old}last`)]));
  run("edit upsert; edit upsert");
  expect(readFileSync(rc)).toEqual(Buffer.concat([prefix, Buffer.from(`first\nlast\n\n${block}`)]));
});

it("compiled removal drops only managed lines and a second removal is silent", () => {
  const { rc, block, run } = profile();
  expect(run("edit remove")).toBe("");
  expect(existsSync(rc)).toBe(false);
  writeFileSync(rc, `before\n\n${block}after\n\n`);
  expect(run("edit remove --dry-run")).toBe(`→ removing marker block from ${rc}\n`);
  expect(readFileSync(rc, "utf8")).toBe(`before\n\n${block}after\n\n`);
  expect(run("edit remove; edit remove")).toBe(`→ removing marker block from ${rc}\n`);
  expect(readFileSync(rc, "utf8")).toBe("before\n\nafter\n\n");
});

const sourceOnly = 'mkdir -p lib; cp "$ROOT/lib/common.sh" lib/; source ./lib/common.sh;';

it("preview, install, update and removal agree before and after bootstrap", () => {
  const { home, rc, run } = profile();
  const replay = (setup: string) => {
    expect(run(`${setup} DRY_RUN=1; install_shell_integration`)).toBe(
      `→ [dry-run] mkdir -p ${home}\n→ adding marker block to ${rc}\n`,
    );
    expect(existsSync(rc)).toBe(false);
    writeFileSync(rc, "alias ll=ls\n");
    const install = `${setup} YES=1; install_shell_integration`;
    expect(run(install)).toBe(`→ adding marker block to ${rc}\n`);
    const first = readFileSync(rc, "utf8");
    expect(first).toContain('source "$HOME/.config/bercail/shell/bercail.zsh"');
    expect(run(install)).toBe(`→ amending marker block in ${rc}\n`);
    expect(readFileSync(rc, "utf8")).toBe(first);
    expect(run(`${setup} remove_marker_block "$HOME/.zshrc"`)).toBe(`→ removing marker block from ${rc}\n`);
    expect(readFileSync(rc, "utf8")).toBe("alias ll=ls\n\n");
    run('rm "$HOME/.zshrc"');
    return first;
  };
  expect(replay(sourceOnly)).toBe(replay(""));
});

it.each([sourceOnly, ""])("Fish gets its PATH in conf.d before and after bootstrap (%#)", (setup) => {
  const { home, env, stub, run } = profile();
  env.SHELL = "/usr/bin/fish";
  env.XDG_CONFIG_HOME = setup ? "" : join(home, "my config");
  const rc = join(env.XDG_CONFIG_HOME || join(home, ".config"), "fish/conf.d/bercail.fish");
  stub("brew", "exit 1");
  const install = `${setup} YES=1; install_shell_integration`;
  run(`${setup} DRY_RUN=1; install_shell_integration`);
  expect(existsSync(rc)).toBe(false);
  run(install);
  expect(existsSync(join(home, ".fishrc"))).toBe(false);
  const first = readFileSync(rc, "utf8");
  expect(first).toContain("shellenv fish | source");
  expect(first).toContain("fish_add_path --path --move ~/.local/share/mise/shims ~/.local/bin");
  expect(first).not.toMatch(/export PATH|bercail\.sh/);
  writeFileSync(rc, `set -g mine yes\n${first}`);
  run(install);
  expect(readFileSync(rc, "utf8")).toBe(`set -g mine yes\n${first}`);
  run(`${setup} source "$ROOT/lib/uninstall.sh"; BERCAIL_NO_PROMPT=1; uninstall_bercail`);
  expect(readFileSync(rc, "utf8").trim()).toBe("set -g mine yes");
});

it("startup paths with a raw byte or literal replacement character stay distinct", () => {
  const { run } = profile();
  run(String.raw`root="$HOME"
    YES=1
    for suffix in $'\xff' $'\xef\xbf\xbd'; do
      HOME="$root/$suffix"
      mkdir "$HOME"
      DRY_RUN=1; install_shell_integration
      [[ ! -e "$HOME/.zshrc" ]]
      DRY_RUN=0; install_shell_integration
      grep -qF "$BERCAIL_MARKER_START" "$HOME/.zshrc"
      remove_marker_block "$HOME/.zshrc"
      [[ -z "$(<"$HOME/.zshrc")" ]]
    done`);
});

it("the probe declines a Brew path Node cannot preserve before editing the file", () => {
  const { run, rc } = profile();
  run(
    String.raw`BERCAIL_RC="$HOME/.zshrc" BERCAIL_RC_BREW=$'eval "$(/brew-\xff/bin/brew shellenv)"' run_compiled install shell-rc probe`,
    1,
  );
  expect(existsSync(rc)).toBe(false);
});

it("a failed compiled edit is not retried in Bash", () => {
  const { dir, rc, run } = profile();
  mkdirSync(join(dir, "libexec"));
  writeFileSync(join(dir, "libexec/bercail"), '#!/bin/sh\n[ "$*" = "install shell-rc probe" ] && exit 0\nexit 23\n', {
    mode: 0o755,
  });
  writeFileSync(rc, "keep\n");
  run(`${sourceOnly} YES=1; if install_shell_integration; then exit 0; else exit $?; fi`, 23);
  expect(readFileSync(rc, "utf8")).toBe("keep\n");
});
