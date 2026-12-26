// Like test_helper.bash's isolate, but for Vitest cases that still drive Bash.
// setup.ts guards hc and herdr-app for the file. Give each case its own HOME
// and stand-ins ahead of those guards, without changing the worker's environment.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished, type TestContext } from "vite-plus/test";

export const ROOT = join(import.meta.dirname, "..");

export const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
export const writeJson = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data));

type Options = { env?: NodeJS.ProcessEnv; cwd?: string; input?: string };

export function isolate() {
  const dir = mkdtempSync(join(tmpdir(), "bercail-shell-"));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const calls = join(dir, "desktop-calls");
  function finish() {
    try {
      if (existsSync(calls)) throw new Error(`a test reached the desktop:\n${readFileSync(calls, "utf8")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  onTestFinished(finish);
  for (const sub of ["home", "bin", "run", "tmp", "system-tmp", "proc"]) mkdirSync(join(dir, sub), { mode: 0o700 });

  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((p) => p && !/\/mise\/(shims|command-wrappers\/bin)\/?$/.test(p))
    .join(":");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(HC|HERDR|BERCAIL|BEADS|BD|HANDOFF|GIT)_|^npm_/.test(key)) delete env[key];
  }
  for (const key of [
    "BASH_ENV",
    "PI_CODING_AGENT_DIR",
    "ENTIRE_PLUGIN_DIR",
    "OPENCODE_CONFIG_DIR",
    "HYPRLAND_INSTANCE_SIGNATURE",
    // A todo CLI the shell names by path would run in place of a test's stand-in.
    "BASECAMP_BIN",
    "FIZZY_BIN",
  ])
    delete env[key];
  Object.assign(env, {
    ROOT,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_RUNTIME_DIR: join(dir, "run"),
    TMPDIR: join(dir, "tmp"),
    BERCAIL_TMP_ROOT: join(dir, "system-tmp"),
    BERCAIL_SCRATCH_ROOT: join(dir, "scratch"),
    BERCAIL_PROC_DIR: join(dir, "proc"),
    GIT_CEILING_DIRECTORIES: dirname(dir),
    TZ: "UTC",
    LC_ALL: "C.UTF-8",
    PATH: `${bin}:${path}`,
  });

  // An executable NAME on the host's PATH, mise shims left out.
  const onPath = (name: string) =>
    path.split(":").some((d) => {
      try {
        accessSync(join(d, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  function stub(name: string, body: string) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  stub("node", 'echo "node: this test did not ask for Node; add needNode() to it (tests/shell.ts)" >&2\nexit 127');
  stub("systemd-run", 'echo "systemd-run: no user manager in tests" >&2\nexit 1');
  for (const name of [
    "omarchy",
    "omarchy-restart-app",
    "omarchy-hook-install",
    "hyprctl",
    "fcitx5",
    "uwsm-app",
    "notify-send",
  ]) {
    // Only those the host has, so detection is unchanged (setup_suite.bash).
    if (onPath(name)) stub(name, `printf '${name} %s\\n' "$*" >> "\${0%/*}/../desktop-calls"`);
  }

  function start(argv: string[], stdin: "ignore" | "pipe" = "ignore") {
    const args = ["-c", 'exec "$@" 2>&1', "start", ...argv];
    const opts = { cwd: dir, env, detached: true };
    const child =
      stdin === "pipe"
        ? spawn("bash", args, { ...opts, stdio: ["pipe", "pipe", "ignore"] })
        : spawn("bash", args, { ...opts, stdio: ["ignore", "pipe", "ignore"] });
    // The whole group, even once the command has exited: what it started stays in it.
    onTestFinished(async () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    });
    return child;
  }

  function run(argv: string[], opts: Options = {}) {
    // Merge at the source so writes stay in order, as in bats run.
    const result = spawnSync("bash", ["-c", 'exec "$@" 2>&1', "run", ...argv], {
      cwd: opts.cwd ?? dir,
      env: { ...env, ...opts.env },
      input: opts.input,
      timeout: 120_000,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout };
  }

  function unavailable(ctx: TestContext, reason: string) {
    if (process.env.CI) throw new Error(`${reason}; CI must provide it (.github/workflows/ci.yml)`);
    // Vitest can report a skip even if onTestFinished throws.
    finish();
    ctx.skip(reason);
  }
  function need(ctx: TestContext, ...tools: string[]) {
    for (const tool of tools) {
      if (!onPath(tool)) unavailable(ctx, `${tool} not found`);
    }
  }
  function needNode() {
    // A symlink would let a later stub overwrite the real node.
    stub("node", `exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`);
  }
  function needCompiled(ctx: TestContext) {
    needNode();
    if (run(["bash", "-c", '[[ -d "$ROOT/node_modules/effect" && -x "$ROOT/node_modules/.bin/vp" ]]']).status !== 0) {
      unavailable(ctx, `no npm ci in ${ROOT}`);
    }
  }
  return { dir, home, env, stub, run, start, need, needNode, needCompiled, unavailable };
}

// CLI fixtures replace only the stand-ins they need. The rest log and fail.
export function isolateCli(ctx: TestContext) {
  const shell = isolate();
  const { dir, env, stub } = shell;
  shell.need(ctx, "git", "jq");
  const log = join(dir, "log");
  Object.assign(env, {
    PATH: `${dir}/bin:/usr/bin:/bin`,
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    BASECAMP_BIN: "basecamp",
    FIZZY_BIN: "fizzy",
    ENTIRE_BIN: "entire",
    GH_BIN: "gh",
    GIT_ALLOW_PROTOCOL: "file",
    LOG: log,
  });
  writeFileSync(log, "");
  for (const name of ["basecamp", "fizzy", "hc", "bd", "gh", "mise", "entire", "pi", "curl", "wget"])
    stub(name, `printf '${name} %s\\n' "$*" >>"$LOG"; exit 1`);
  return { ...shell, log };
}
