import { spawnSync } from "node:child_process";
import { closeSync, fchmodSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { isolate, json, ROOT } from "./shell.ts";

const read = (path: string) => readFileSync(path, "utf8");

export function nonempty(...files: string[]) {
  for (const file of files) expect(statSync(file).size, file).toBeGreaterThan(0);
}

// Removal can rename the whole profile. Restore permissions on the same inode even on failure.
export function restricted(path: string, mode: number, restore: number, check: () => void) {
  const fd = openSync(path, "r");
  try {
    fchmodSync(fd, mode);
    check();
  } finally {
    fchmodSync(fd, restore);
    closeSync(fd);
  }
}

// Check whole, consecutive argv entries, including repeated flags such as -e.
export function hasArgs(argv: string[], ...words: string[]) {
  const found = argv.some((_, start) => words.every((word, i) => argv[start + i] === word));
  expect(found, `missing ${JSON.stringify(words)} in ${JSON.stringify(argv)}`).toBe(true);
}

export function roleIs(profile: string, name: string, model: string) {
  const role = name.split("-")[1];
  const argv: string[] = json(join(profile, "roles.json"))[name];
  expect(argv, name).toBeDefined();
  expect(argv.slice(0, 19), name).toEqual([
    "env",
    "-u",
    "ANTHROPIC_API_KEY",
    "-u",
    "ANTHROPIC_BASE_URL",
    "-u",
    "ANTHROPIC_AUTH_TOKEN",
    "GIT_EDITOR=true",
    "GIT_SEQUENCE_EDITOR=true",
    "GIT_MERGE_AUTOEDIT=no",
    `BERCAIL_ROLE=${role}`,
    "BERCAIL_SIBLING=1",
    "bercail",
    "scratch",
    "run",
    "--",
    "pi",
    "--model",
    model,
  ]);
  expect(argv).toContain("--no-extensions");
  hasArgs(argv, "--append-system-prompt", join(profile, `agents/bstack-${role}.md`));
  if (role === "builder" || role === "judge") {
    const listener = join(profile, "../pi-extensions/bercail-desk.ts");
    expect(read(listener)).toBe(read(join(ROOT, "config/pi/extensions/bercail-desk.ts")));
    hasArgs(argv, "-e", listener);
  }
}

export function bstack(ctx: TestContext, ...extraTools: string[]) {
  const shell = isolate();
  const { dir, home, env } = shell;
  shell.need(ctx, "jq");
  shell.needCompiled(ctx);
  // Keep stubs ahead of the real tools: a failing cp must not write through the link to cp.
  const tools = shell.run([
    "bash",
    "-ec",
    `source "$ROOT/tests/tool_path.sh"
    tool_path "$PWD/tools" bash sh env dirname readlink cat mkdir touch chmod cp mv rm mktemp find cmp pwd awk grep sort jq "$@"
    source "$ROOT/tests/bstack.bash"
    bstack_standins "$PWD/bin"`,
    "bstack",
    ...extraTools,
  ]);
  expect(tools.status, tools.output).toBe(0);
  env.FAKE_BIN = join(dir, "bin");
  env.PATH = `${env.FAKE_BIN}:${join(dir, "tools")}`;
  env.INSTALL_SRC = ROOT;
  const pi = join(home, ".pi");
  const agent = join(pi, "agent");

  // shell.run merges the streams. A deployment warning belongs on stderr, not in the preview or model JSON.
  function run(command: string, extra: NodeJS.ProcessEnv = {}, expected = 0) {
    const script = `for lib in common detect deps config bstack; do source "$ROOT/lib/$lib.sh"; done
      YES=1 DRY_RUN=0
      ${command}`;
    const result = spawnSync("bash", ["-ec", script], {
      cwd: ROOT,
      env: { ...env, ...extra },
      encoding: "utf8",
      timeout: 120_000,
    });
    if (result.error) throw result.error;
    expect(result.stderr).not.toMatch(/command not found|spawn \S+ ENOENT/);
    expect(result.status, `${command}\n${result.stdout}${result.stderr}`).toBe(expected);
    return result;
  }
  const share = join(home, ".local/share/bercail");
  return { ...shell, pi, agent, run, share, profile: join(share, "pi") };
}

export function configured(ctx: TestContext, ready = "claude-bridge openai", ...tools: string[]) {
  const fixture = bstack(ctx, ...tools);
  const { home, env, run } = fixture;
  const folder = join(home, ".config/bercail");
  mkdirSync(folder, { recursive: true });
  const config = (text = "") => writeFileSync(join(folder, "config.toml"), `[bstack]\n${text}`);
  config();
  if (ready) env.FAKE_PI_READY = ready;
  else delete env.FAKE_PI_READY;
  const deploy = (extra?: NodeJS.ProcessEnv, expected = 0) => run("deploy_bstack", extra, expected);
  const status = (extra?: NodeJS.ProcessEnv) => run('"$ROOT/bin/bercail" bstack status', extra).stdout;
  const resolve = (extra?: NodeJS.ProcessEnv) => JSON.parse(run("run_compiled bstack resolve-models", extra).stdout);
  return { ...fixture, config, deploy, status, resolve };
}
