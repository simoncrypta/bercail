import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const pin = "npm:pi-claude-bridge@0.13.4";
const seed = `-ne -e ${pin} --list-models`;
const prepare = "run_compiled bstack prepare-pi 1.5.1";
const cache = (agent: string, key = "f35b2129") =>
  join(agent, "tmp/extensions/npm", key, "node_modules/pi-claude-bridge");

function bstack(ctx: TestContext) {
  const shell = isolate();
  const { dir, home, env } = shell;
  shell.need(ctx, "jq");
  shell.needCompiled(ctx);
  const tools = shell.run([
    "bash",
    "-ec",
    `source "$ROOT/tests/tool_path.sh"
    tool_path "$PWD/bin" bash sh env dirname readlink cat mkdir touch chmod cp mv rm mktemp find cmp pwd awk grep sort jq
    source "$ROOT/tests/bstack.bash"
    bstack_standins "$PWD/bin"`,
  ]);
  expect(tools.status, tools.output).toBe(0);
  env.PATH = join(dir, "bin");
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
  return { ...shell, pi, agent, run };
}

function configured(ctx: TestContext) {
  const fixture = bstack(ctx);
  const { home, env, run } = fixture;
  mkdirSync(join(home, ".config/bercail"), { recursive: true });
  writeFileSync(join(home, ".config/bercail/config.toml"), "[bstack]\n");
  env.FAKE_PI_READY = "claude-bridge openai";
  const deploy = (extra?: NodeJS.ProcessEnv, expected = 0) => run("deploy_bstack", extra, expected);
  const status = (extra?: NodeJS.ProcessEnv) => run('"$ROOT/bin/bercail" bstack status', extra).stdout;
  return { ...fixture, deploy, status };
}

it("Pi preparation previews only the missing installs in the selected agent folder", (ctx) => {
  const { home, pi, env, run } = bstack(ctx);
  const agent = join(home, "other agent");
  env.PI_CODING_AGENT_DIR = agent;
  mkdirSync(cache(agent), { recursive: true });
  const preview = () => run(`${prepare} --dry-run`).stdout.replace(/^→ /gm, "");
  expect(preview()).toBe(`[dry-run] pi install ${pin}\n[dry-run] pi ${seed}\n`);
  writeJson(join(agent, "settings.json"), { packages: [{ source: pin }] });
  expect(preview()).toBe(`[dry-run] pi ${seed}\n`);
  writeJson(join(cache(agent), "package.json"), { version: "0.13.4" });
  expect(preview()).toBe("");
  expect(existsSync(pi)).toBe(false);
});

it("Pi preparation refuses a folder whose name Node cannot pass to Pi intact", (ctx) => {
  const { pi, run } = bstack(ctx);
  const result = run(String.raw`PI_CODING_AGENT_DIR="$HOME/"$'agent\xff' ${prepare}`, {}, 1);
  expect(result.stderr).toContain("PI_CODING_AGENT_DIR");
  expect(existsSync(pi)).toBe(false);
});

it("deploy stops before it writes Pi's files when Node cannot read the scratch folder's name", (ctx) => {
  const { pi, agent, run } = configured(ctx);
  mkdirSync(agent, { recursive: true });
  const models = join(agent, "models.json");
  const mine = '{"mine":true}\n';
  writeFileSync(models, mine);
  const result = run(
    String.raw`bad="$(dirname "$HOME")/"$'scratch\xff'
    mkdir -p "$bad"
    TMPDIR="$bad" FAKE_PI_READY=claude-bridge deploy_bstack`,
    {},
    1,
  );
  expect(result.stderr).toContain("TMPDIR");
  expect(readFileSync(models, "utf8")).toBe(mine);
  expect(existsSync(join(pi, "install-log"))).toBe(false);
});

it("Pi preparation accepts a version line followed by non-UTF-8 output", (ctx) => {
  const { stub, run } = bstack(ctx);
  stub(
    "pi",
    String.raw`[ "$1" = --version ] || exit 2
printf 'Pi 1.5.2\n\377\n'`,
  );
  const result = run(`${prepare} --gpt-only`);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
});

it("GPT-only preparation checks the first version in Pi's banner but never installs the bridge", (ctx) => {
  const { pi, run } = bstack(ctx);
  const command = `${prepare} --gpt-only`;
  run(command, { FAKE_PI_VERSION: "Pi 1.5.1 (node 22.1)" });
  const old = run(command, { FAKE_PI_VERSION: "Pi 1.5.0 (node 22.1)" }, 1);
  expect(old.stdout).toBe("");
  expect(old.stderr).toMatch(/^warning: .*Pi >=1\.5\.1\b.*\n$/);
  expect(existsSync(pi)).toBe(false);
});

it("deploy installs the pinned bridge in Pi's -e cache, and only warns when it cannot", (ctx) => {
  const { pi, agent, deploy } = configured(ctx);
  const other = cache(agent, "0ld0ld00");
  mkdirSync(cache(agent), { recursive: true });
  mkdirSync(other, { recursive: true });
  writeJson(join(cache(agent), "package.json"), { version: "0.12.0" });
  writeJson(join(other, "package.json"), { version: "0.13.4" });
  expect(deploy().stderr).not.toContain("could not install");
  deploy();
  expect(readFileSync(join(pi, "cache-log"), "utf8")).toBe(`${seed}\n`);
  rmSync(join(agent, "tmp"), { recursive: true });
  expect(deploy({ FAKE_PI_CACHE_FAIL: "1" }).stderr).toContain(`could not install ${pin} for -e`);
});

it("deploy upgrades an older installed bridge to the pin, once, keeping other settings", (ctx) => {
  const { pi, agent, deploy, status } = configured(ctx);
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(pi, "bridge-installed"), "");
  const file = join(agent, "settings.json");
  const other = { source: "npm:other@1.0.0", skills: [] };
  writeJson(file, { defaultModel: "mine", packages: ["npm:pi-claude-bridge@0.13.1", other] });
  expect(status()).toContain("bridge: missing");
  deploy();
  deploy();
  expect(readFileSync(join(pi, "install-log"), "utf8")).toBe(`install ${pin}\n`);
  const settings = json(file);
  expect(settings.defaultModel).toBe("mine");
  expect(settings.packages).toHaveLength(2);
  expect(settings.packages).toEqual(expect.arrayContaining([pin, other]));
  expect(status()).toContain("bridge: present");
});

it("deploy requires the bridge once and a recent Pi; status checks the bridge and Claude subscription", (ctx) => {
  const { pi, run, deploy, status } = configured(ctx);
  const resolved = (extra: NodeJS.ProcessEnv) =>
    JSON.parse(run("run_compiled bstack resolve-models", extra).stdout).claude;
  expect(status()).toContain("bridge: missing");
  expect(existsSync(join(pi, "bridge-installed"))).toBe(false);
  deploy({ FAKE_PI_INSTALL_FAIL: "1" }, 1);
  const log = join(pi, "install-log");
  deploy();
  expect(readFileSync(log, "utf8")).toBe(`install ${pin}\n`);
  deploy();
  expect(readFileSync(log, "utf8")).toBe(`install ${pin}\n`);
  deploy({ FAKE_PI_BRIDGE_MISSING: "1", FAKE_PI_INSTALL_FAIL: "1" });
  const ready = status();
  expect(ready).toContain("bridge: present");
  expect(ready).toContain("Claude auth: ready");
  expect(status({ FAKE_PI_BRIDGE_MISSING: "1" })).toContain("bridge: missing");
  for (const method of ["api_key", "api_key_helper", "third_party"]) {
    const auth = { FAKE_CLAUDE_AUTH_METHOD: method };
    expect(resolved(auth), method).toBe("");
    expect(status(auth), method).toContain("Claude auth: no subscription login");
  }
  const oauth = { FAKE_CLAUDE_AUTH_METHOD: "oauth_token" };
  expect(resolved(oauth)).toBe("claude-bridge/claude-opus-5-5#high");
  expect(status(oauth)).toContain("Claude auth: ready");
  expect(resolved({ FAKE_PI_READY: "anthropic" })).toBe("");
  deploy({ FAKE_PI_VERSION: "1.5.0" }, 1);
});
