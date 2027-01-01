import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { omarchyHost } from "./omarchy_host.ts";
import { ROOT } from "./shell.ts";

const shipped = join(ROOT, "config/omarchy/bercail.hook");

function installer() {
  const host = omarchyHost();
  const { dir, home, tools, libs, stub } = host;
  const hooks = join(home, ".config/omarchy/hooks/post-update.d");
  const hook = join(hooks, "bercail.hook");
  // Omarchy installs the hook under the staged file's name.
  stub(
    "omarchy-hook-install",
    `set -e
    dest="$HOME/.config/omarchy/hooks/$1.d"
    mkdir -p "$dest"
    cp -- "$2" "$dest/"
    chmod 755 "$dest/\${2##*/}"`,
  );
  symlinkSync(join(dir, "bin/omarchy-hook-install"), join(tools, "omarchy-hook-install"));
  const deploy = () => libs("deploy_omarchy_post_update_hook");
  return { ...host, hook, hooks, deploy };
}

function installed() {
  const host = installer();
  mkdirSync(join(host.home, ".local/share/omarchy"), { recursive: true });
  mkdirSync(host.hooks, { recursive: true });
  writeFileSync(join(host.hooks, "setup-agent.hook"), "#!/bin/bash\n");
  host.deploy();
  return host;
}

it("no hook outside Omarchy", () => {
  const { hook, deploy } = installer();
  expect(deploy()).toBe("");
  expect(existsSync(hook)).toBe(false);
});

it("a source-only upgrade warns and leaves desktop files alone without Node", () => {
  const { home, tools, hook, libs } = installer();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  const bindings = join(home, ".config/hypr/bindings.conf");
  mkdirSync(dirname(bindings), { recursive: true });
  writeFileSync(bindings, "# keep\n");
  unlinkSync(join(tools, "node"));
  const out = libs("sync_omarchy_default_agent; deploy_omarchy_integration");
  expect(out).toContain("warning: skipping omarchy default agent: the compiled bercail is unavailable");
  expect(out).toContain("warning: skipping desktop integration: the compiled bercail is unavailable");
  expect(readFileSync(bindings, "utf8")).toBe("# keep\n");
  expect(existsSync(join(home, ".config/omarchy/defaults/agent"))).toBe(false);
  expect(existsSync(hook)).toBe(false);
});

it("an upgrade warns and continues when the CLI predates Omarchy setup", () => {
  const { dir, home, libs } = installer();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  mkdirSync(join(dir, "libexec"));
  writeFileSync(
    join(dir, "libexec/bercail"),
    `#!/bin/bash
    [[ $1 == version || $* == *--help ]] && exit 0
    exit 2\n`,
    { mode: 0o755 },
  );
  const out = libs(`mkdir lib; cp "$ROOT/lib/common.sh" lib/
    source ./lib/common.sh
    sync_omarchy_default_agent; deploy_omarchy_integration`);
  expect(out).toContain("warning: skipping omarchy default agent");
  expect(out).toContain("warning: skipping desktop integration");
});

it("Omarchy installs the hook without a bindings file and can add the shortcut later", () => {
  const { home, hook, libs } = installer();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  const hypr = join(home, ".config/hypr");
  const out = libs("deploy_omarchy_integration");
  expect(out).toMatch(/warning: .*bindings\.lua.*bindings\.conf.*bercail update/);
  expect(out).not.toContain("already launches");
  expect(existsSync(hypr)).toBe(false);
  expect(readFileSync(hook)).toEqual(readFileSync(shipped));

  mkdirSync(hypr);
  const lua = join(hypr, "bindings.lua");
  writeFileSync(lua, "");
  libs("deploy_omarchy_integration");
  expect(readFileSync(lua, "utf8")).toContain('launch = "herdr-app"');
});

it("Omarchy still reports a broken bindings link as an error", () => {
  const { home, libs } = installer();
  mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
  const lua = join(home, ".config/hypr/bindings.lua");
  mkdirSync(dirname(lua), { recursive: true });
  symlinkSync("absent.lua", lua);
  expect(libs("deploy_omarchy_integration", 1)).toContain(lua);
});

it("Omarchy gets the post-update hook", () => {
  const { hook } = installed();
  expect(readFileSync(hook)).toEqual(readFileSync(shipped));
  expect(statSync(hook).mode & 0o100).not.toBe(0);
});

it("compiled deploy propagates the Omarchy hook installer's exit status", () => {
  const { hook, stub, libs } = installed();
  writeFileSync(hook, "stale\n");
  stub("omarchy-hook-install", "exit 23");
  libs("run_compiled install omarchy hook", 23);
});

it("bercail update keeps one hook in place", () => {
  const { hooks, hook, deploy } = installed();
  const listing = ["bercail.hook", "setup-agent.hook"];
  expect(deploy()).toContain(`unchanged: ${hook}`);
  expect(readdirSync(hooks).sort()).toEqual(listing);
  writeFileSync(hook, "stale\n");
  deploy();
  expect(readFileSync(hook)).toEqual(readFileSync(shipped));
  expect(readdirSync(hooks).sort()).toEqual(listing);
});

function recordedClone() {
  const { dir, home, hook, run, need, env } = installed();
  const remote = join(dir, "remote");
  const src = join(dir, "src");
  const record = join(home, ".local/share/bercail/source-path");
  const ran = join(dir, "update-ran");
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = "t";
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "t@t";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ALLOW_PROTOCOL = "file";
  env.RAN = ran;
  function checked(...argv: string[]) {
    const result = run(argv);
    expect(result.status, result.output).toBe(0);
    return result.output;
  }
  function git(repo: string, ...args: string[]) {
    return checked("git", "-C", repo, ...args);
  }
  checked("git", "init", "-q", "-b", "master", remote);
  mkdirSync(join(remote, "bin"));
  writeFileSync(
    join(remote, "bin/bercail"),
    `#!/bin/bash
    echo "$*" >"$RAN"
    [[ -z "$BERCAIL_UPDATE_FAILS" ]] || exit 1
    [[ -n "$BERCAIL_ASK_BINDING" ]] || exit 0
    source "$ROOT/lib/common.sh"
    source "$ROOT/lib/detect.sh"
    source "$ROOT/lib/omarchy.sh"
    patch_hypr_herdr_binding
`,
    { mode: 0o755 },
  );
  writeFileSync(join(remote, "README"), "one\n");
  git(remote, "add", "-A");
  git(remote, "commit", "-qm", "one");
  checked("git", "clone", "-q", remote, src);
  writeFileSync(record, `${src}\n`);
  function advance() {
    appendFileSync(join(remote, "README"), "two\n");
    git(remote, "commit", "-qam", "two");
  }
  const runHook = () => checked("bash", hook);
  function expectSkip(why: string) {
    expect(runHook()).toBe(`bercail: skipping update (${why})\n`);
    expect(existsSync(ran)).toBe(false);
  }
  return { src, remote, record, ran, git, advance, runHook, expectSkip, need, env, checked, home, hook };
}

it("hook fast-forwards the clone and runs bercail update", () => {
  const { src, remote, ran, git, advance, runHook } = recordedClone();
  advance();
  const out = runHook();
  expect(git(src, "rev-parse", "HEAD")).toBe(git(remote, "rev-parse", "master"));
  expect(readFileSync(ran, "utf8")).toBe("update\n");
  expect(out.startsWith(`bercail: updating from ${src} (master @ `)).toBe(true);
});

it("hook exits 0 when bercail update fails", () => {
  const { env, runHook } = recordedClone();
  env.BERCAIL_UPDATE_FAILS = "1";
  expect(runHook()).toContain("bercail: bercail update failed");
});

function askForBinding() {
  const { home, hook, env, checked, ran, need } = recordedClone();
  const bindings = join(home, ".config/hypr/bindings.lua");
  mkdirSync(dirname(bindings), { recursive: true });
  writeFileSync(bindings, "-- no herdr here\n");
  env.BERCAIL_ASK_BINDING = "1";
  env.SHELL = "/bin/bash";
  env.HOOK = hook;
  function expectNoWait(...argv: string[]) {
    const out = checked("timeout", "20", ...argv);
    expect(readFileSync(ran, "utf8")).toBe("update\n");
    expect(out).toMatch(/not asking, answering no: Patch .*to launch the Herdr app/);
    expect(out).not.toContain("[y/N]");
    expect(readFileSync(bindings, "utf8")).toBe("-- no herdr here\n");
  }
  return { expectNoWait, need, hook };
}

it("hook answers no to prompts with no tty", () => {
  const { expectNoWait, hook } = askForBinding();
  expectNoWait("setsid", "-w", "bash", hook);
});

it("hook answers no to prompts on a terminal", (ctx) => {
  const { need, expectNoWait } = askForBinding();
  need(ctx, "script");
  expectNoWait("script", "-qec", 'bash "$HOOK"', "/dev/null");
});

it("hook exits 0 and logs one line when the clone is dirty", () => {
  const { src, expectSkip } = recordedClone();
  appendFileSync(join(src, "README"), "local edit\n");
  expectSkip(`${src} has uncommitted changes`);
});

it("hook exits 0 and logs one line when offline", () => {
  const { src, git, expectSkip } = recordedClone();
  git(src, "remote", "set-url", "origin", join(src, "offline.git"));
  expectSkip(`cannot fetch ${src} (offline?)`);
});

it("hook exits 0 and logs one line when the clone is off trunk", () => {
  const { src, git, expectSkip } = recordedClone();
  git(src, "switch", "-qc", "feature");
  expectSkip(`${src} is on feature, not master or main`);
});

it("hook exits 0 and logs one line when the clone has diverged", () => {
  const { src, git, advance, expectSkip } = recordedClone();
  advance();
  writeFileSync(join(src, "MINE"), "mine\n");
  git(src, "add", "MINE");
  git(src, "commit", "-qm", "mine");
  expectSkip(`${src} cannot fast-forward master`);
});

it("hook exits 0 and logs one line when no clone is recorded", () => {
  const { record, expectSkip } = recordedClone();
  unlinkSync(record);
  expectSkip("no bercail clone recorded");
});
