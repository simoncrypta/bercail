// A full deploy, including a second pass over the same HOME on update.
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

// The six-form update case runs six full deploys. Keep tests/run.sh's bound.
const timeout = 300_000;

async function fixture() {
  const { dir, bin, env, source } = shellChild();
  const config = join(dir, "home/.config");
  mkdirSync(config, { recursive: true });
  mkdirSync(join(dir, "home/.local/state"), { recursive: true });
  env.PATH = `${bin}:${env.PATH}`;
  env.INSTALL_SRC = env.ROOT;
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  writeFileSync(join(bin, "getconf"), "#!/bin/sh\necho glibc 2.35\n", { mode: 0o755 });
  for (const tool of ["pi", "claude", "opencode", "herdr-app", "omarchy-hook-install"]) {
    writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n", { mode: 0o777 });
  }
  // As in the installer, set the deploy options after the libraries load.
  // Deps have already been offered: no mise, brew or curl install on a bare host.
  const { direct, predicate, ok } = await source(`{
    for lib in common detect deps config skills omarchy bstack desk shep; do
      source "$ROOT/lib/$lib.sh"
    done
    export HERDR_APP_CONFIG_DIR="$XDG_CONFIG_HOME/herdr-app"
    export BERCAIL_CONFIG_DIR="$XDG_CONFIG_HOME/bercail"
    export BERCAIL_SHELL_DIR="$BERCAIL_CONFIG_DIR/shell"
    export BERCAIL_USER_CONFIG="$BERCAIL_CONFIG_DIR/config.toml"
    export WORKTRUNK_CONFIG_DIR="$XDG_CONFIG_HOME/worktrunk"
    export LOCAL_BIN="$HOME/.local/bin"
    export YES=1 DRY_RUN=0 FORCE=0 BERCAIL_DEPS_ASKED=1
  }`);
  const log = join(dir, "deploy.output");
  const worktrunk = join(config, "worktrunk");
  const cfg = join(worktrunk, "config.toml");
  function seed(text: string) {
    mkdirSync(worktrunk, { recursive: true });
    writeFileSync(cfg, text);
  }
  // wt reads the file unless it contains the table the case asks it to reject.
  function fakeWt(reject: string) {
    writeFileSync(
      join(bin, "wt"),
      `#!/bin/sh
[ -z "${reject}" ] || ! grep -qF -- "${reject}" "$2" || { echo "User config @ $2 failed to parse, skipping" >&2; exit 1; }
`,
      { mode: 0o777 },
    );
  }
  const deploy = () => direct('deploy_configs >"$1"', log);
  const reported = (pattern: string) => ok("grep", "-q", pattern, log);
  const line = (text: string) => ok("grep", "-Fxq", text, cfg);
  const contents = () => readFileSync(cfg);
  return {
    dir,
    config,
    worktrunk,
    cfg,
    log,
    seed,
    fakeWt,
    deploy,
    reported,
    line,
    contents,
    direct,
    predicate,
    ok,
  };
}

it(
  "a legacy bstack setting does not turn a missing Pi into a failed update",
  async () => {
    const { config, log, predicate, ok } = await fixture();
    mkdirSync(join(config, "bercail"));
    writeFileSync(join(config, "bercail/config.toml"), "[bstack]\ngpt_only = true\n");
    expect(await predicate('deploy_configs >"$1" 2>&1', log)).toBe(true);
    expect(await ok("grep", "-F", "bstack needs Pi", log)).toBe(true);
  },
  timeout,
);

it(
  "existing worktrunk config checksum is unchanged across install and update",
  async () => {
    const { cfg, worktrunk, log, seed, contents, deploy, reported, ok } = await fixture();
    seed(`# user-customized worktrunk config - must survive install/update
[pre-start]
custom = "echo custom-user-hook"
`);
    const before = contents();
    await deploy();
    expect(contents()).toEqual(before);
    expect(await reported(`keeping existing worktrunk config: ${cfg}`)).toBe(true);
    expect(await ok("test", "-x", join(worktrunk, "herdr-layout.sh"))).toBe(true);

    writeFileSync(log, "");
    await deploy();
    expect(contents()).toEqual(before);
    expect(await reported(`keeping existing worktrunk config: ${cfg}`)).toBe(true);
  },
  timeout,
);

it(
  "update migrates a label-only post-remove close to pass the worktree path",
  async () => {
    const { seed, deploy, line, reported } = await fixture();
    seed(`[post-remove]
herdr = """
S="{{ branch | capitalize }}_{{ repo | capitalize }}"
source "$HOME/.config/worktrunk/herdr-layout.sh"
wt_herdr_layout_close "$S"
"""
`);
    await deploy();
    expect(await line('wt_herdr_layout_close "$S" "{{ worktree_path }}"')).toBe(true);
    expect(await line('wt_herdr_layout_close "$S"')).toBe(false);
    expect(await reported("migrated worktrunk post-remove to close by worktree path")).toBe(true);
    expect(await line("{% if branch %}")).toBe(true);
  },
  timeout,
);

const hook = `herdr = """
S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"
source "$HOME/.config/worktrunk/herdr-layout.sh"
wt_herdr_layout_close "$S" "{{ worktree_path }}"
"""
`;

it(
  "update guards the kept Herdr post-remove hook without replacing other hooks",
  async () => {
    const { dir, worktrunk, cfg, log, direct, contents, reported, deploy, ok } = await fixture();
    const dotfile = join(dir, "home/wt.toml");
    const expected = join(dir, "expected");
    mkdirSync(worktrunk);
    symlinkSync(dotfile, cfg);
    writeFileSync(
      dotfile,
      `[step.copy-ignored]
exclude = [".beads/*", ".bercail/*"]

[post-start]
herdr = """
S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"
source "$HOME/.config/worktrunk/herdr-layout.sh"
"""
example = '''
cat <<'EXAMPLE'
[post-remove]
${hook}EXAMPLE
'''

[post-remove]
custom = """
S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"
echo "$S"
"""
`,
    );
    await direct('{ cat "$1"; tail -n 7 "$ROOT/config/worktrunk/config.toml"; } >"$2"', dotfile, expected);
    appendFileSync(dotfile, hook);
    const before = contents();
    await direct('DRY_RUN=1 deploy_configs >"$1"', log);
    expect(contents()).toEqual(before);
    expect(await reported("\\[dry-run\\] would migrate worktrunk post-remove")).toBe(true);

    await deploy();
    expect(await ok("test", "-L", cfg)).toBe(true);
    expect(await ok("diff", "-u", expected, cfg)).toBe(true);
    const once = contents();
    await deploy();
    expect(contents()).toEqual(once);
  },
  timeout,
);

it(
  "update leaves a hook lookalike in a dotted-key literal alone",
  async () => {
    const { seed, contents, deploy } = await fixture();
    seed(`post-start.example = '''
cat <<'EXAMPLE'
[post-remove]
${hook}EXAMPLE
'''

[step.copy-ignored]
exclude = [".beads/*", ".bercail/*"]
`);
    const before = contents();
    await deploy();
    expect(contents()).toEqual(before);
  },
  timeout,
);

it(
  "update leaves a hook lookalike after an escaped TOML delimiter alone",
  async () => {
    const { seed, contents, deploy } = await fixture();
    seed(`[step.copy-ignored]
exclude = [".beads/*", ".bercail/*"]

[post-start]
one = """
printf '\\"""'
two = '''
# """
example = '''
[post-remove]
${hook}# '''
`);
    const before = contents();
    await deploy();
    expect(contents()).toEqual(before);
  },
  timeout,
);

it(
  "update names spaces with sanitize and keeps state out of the copy, in a kept bercail config only",
  async () => {
    const { fakeWt, seed, deploy, line, reported, contents } = await fixture();
    fakeWt("");
    seed(`[pre-start]
copy-ignored = "wt step copy-ignored"

[post-start]
herdr = """
S="{{ branch | capitalize }}_{{ repo | capitalize }}"
source "$HOME/.config/worktrunk/herdr-layout.sh"
"""
`);
    await deploy();
    expect(await line('S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"')).toBe(true);
    expect(await line("[step.copy-ignored]")).toBe(true);
    expect(await line('exclude = [".beads/*", ".bercail/*"]')).toBe(true);
    expect(await reported("worktrunk")).toBe(true);
    const once = contents();
    await deploy();
    expect(contents()).toEqual(once);
  },
  timeout,
);

it(
  "update leaves a kept bercail config alone when it already mentions copy-ignored, however written",
  async () => {
    const { cfg, seed, deploy, predicate, reported } = await fixture();
    for (const form of [
      '[step.copy-ignored]  # mine\nexclude = [".cache/"]',
      '[ step . "copy-ignored" ]\nexclude = [".cache/"]',
      `[step.'copy-ignored']\nexclude = [".cache/"]`,
      "# copy-ignored.exclude is set in dotfiles",
      'step.copy-ignored.exclude = [".cache/"]',
      '[step]\ncopy-ignored = { exclude = [".cache/"] }',
    ]) {
      seed(`${form}\n\n[post-start]\nherdr = """\nsource "$HOME/.config/worktrunk/herdr-layout.sh"\n"""\n`);
      await deploy();
      expect(await predicate('[[ "$(grep -c copy-ignored "$1")" -eq 1 ]]', cfg), form).toBe(true);
      expect(await reported('add ".beads/\\*" and ".bercail/\\*"'), form).toBe(true);
    }
  },
  timeout,
);

it(
  "update leaves a kept bercail config alone when wt could not read it with the new table",
  async () => {
    const { fakeWt, seed, contents, deploy, reported } = await fixture();
    fakeWt("[step.copy-ignored]");
    seed(`step = {}

[pre-start]
copy-ignored = "wt step copy-ignored"

[post-start]
herdr = """
source "$HOME/.config/worktrunk/herdr-layout.sh"
"""
`);
    const before = contents();
    await deploy();
    expect(contents()).toEqual(before);
    expect(await reported("could not check that wt reads")).toBe(true);
  },
  timeout,
);
