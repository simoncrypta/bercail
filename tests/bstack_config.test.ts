import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { bstack, configured, roleIs } from "./bstack_fixture.ts";
import { json, ROOT, writeJson } from "./shell.ts";

const read = (file: string) => readFileSync(file, "utf8");

it("reconfigure refreshes the Pi profile and skills and prepares tuicr even with a custom review command", (ctx) => {
  const { home, agent, config, profile, stub, run } = configured(ctx, "claude-bridge openai", "basename", "ln");
  const old = "claude-bridge/claude-opus-5-5:high";
  config(`enabled = false
[layout]
review = "my-review"
[shep]
model = "${old}"
`);
  mkdirSync(profile, { recursive: true });
  const lead = join(profile, "lead.json");
  writeJson(lead, ["pi", "--model", old]);
  stub("tuicr", "echo 99.0.0");
  const result = run('"$ROOT/bin/bercail" reconfigure');
  expect(result.stdout).toMatch(/Pi lead.*review=my-review/);
  const launch = join(home, "launched");
  run('"$ROOT/bin/bercail-desk-agent"', { FAKE_PI_LAUNCH_LOG: launch });
  const model = "openai/gpt-6.3-astra:high";
  const launched = read(launch).split("\n");
  expect(launched.filter((_, i) => launched[i - 1] === "--model")).toEqual([model]);
  const argv: string[] = json(lead);
  const index = argv.indexOf("--model");
  expect(argv.slice(index, index + 2)).toEqual(["--model", model]);
  expect(argv).toContain(join(profile, "extensions/guard.ts"));
  expect(statSync(join(home, ".agents/skills/bstack/SKILL.md")).isFile()).toBe(true);
  expect(existsSync(join(agent, "skills/bstack"))).toBe(false);
  expect(read(join(home, ".config/tuicr/config.toml"))).toMatch(/^diff_watch_interval_ms = 1000$/m);
});

it.for([true, false])("reconfigure ignores legacy gpt_only = %s and launches the configured lead", (value, ctx) => {
  const { home, config, profile, stub, run } = configured(ctx, "claude-bridge openai", "basename", "ln", "cut");
  stub("tuicr", "echo 99.0.0");
  config(`gpt_only = ${value}\nlead = "claude"\n`);
  const log = join(home, "launched");
  run('"$ROOT/bin/bercail" reconfigure');
  run('"$ROOT/bin/bercail-desk-agent"', { FAKE_PI_LAUNCH_LOG: log });
  const launched = read(log).split("\n");
  expect(launched.filter((_, i) => launched[i - 1] === "--model")).toEqual(["claude-bridge/claude-opus-5-5:high"]);
  roleIs(profile, "bstack-judge", "openai/gpt-6.3-astra:high");
  roleIs(profile, "bstack-judge-sol", "openai/gpt-6.1-sol:high");
});

it.for([
  ["lead", "Opus"],
  ["build", "openai/gpt-7-astra:high"],
  ["judge", "opus:none"],
  ["gpt", "opus"],
  ["opencode", "opencode-go/glm-99"],
])("reconfigure refuses [bstack] %s = %s without replacing the working profile", ([key, value], ctx) => {
  const { config, profile, stub, run } = configured(ctx, "claude-bridge openai", "basename", "ln");
  stub("tuicr", "echo 99.0.0");
  mkdirSync(profile, { recursive: true });
  const lead = join(profile, "lead.json");
  const previous = ["pi", "--model", "claude-bridge/claude-opus-5-5:high"];
  writeJson(lead, previous);
  config(`${key} = "${value}"\n`);
  const { stderr } = run('"$ROOT/bin/bercail" reconfigure', {}, 1);
  expect(stderr).toContain(`[bstack] ${key} = "${value}"`);
  expect(json(lead)).toEqual(previous);
});

it("reconfigure keeps deploying a configured model when Pi's catalog cannot be read", (ctx) => {
  const { config, profile, stub, run } = configured(ctx, "claude-bridge openai", "basename", "ln");
  stub("tuicr", "echo 99.0.0");
  const model = "openai/gpt-7-astra:high";
  config(`lead = "${model}"\n`);
  run('"$ROOT/bin/bercail" reconfigure', { FAKE_PI_BRIDGE_MISSING: "1" });
  expect(json(join(profile, "lead.json"))[2]).toBe(model);
});

it("reconfigure with no bercail tree to deploy from stops before it changes anything, and says how to get one", (ctx) => {
  const { home, run } = bstack(ctx);
  const release = join(home, ".local/share/bercail/release");
  const { stdout, stderr } = run('"$ROOT/bin/bercail" reconfigure', { INSTALL_SRC: release }, 1);
  expect(stderr).toContain(`no bercail tree at ${release}`);
  expect(stderr).toMatch(/install\.sh.*bercail update/);
  expect(stdout + stderr).not.toContain("skill source missing");
  expect(readdirSync(home)).toEqual([]);
});

it("a new install's config names the roles and has no switch, desk command, or harness", (ctx) => {
  const { home, run } = bstack(ctx);
  const roles = run(`default_user_config >"$HOME/new.toml"
    for role in lead build judge; do toml_value "$HOME/new.toml" bstack "$role"; echo; done`);
  expect(roles.stdout).toBe("gpt\ngpt\ngpt\n");
  expect(read(join(home, "new.toml"))).not.toMatch(/^(gpt_only|grok|fallback|\[agent\]|harness|enabled)/m);
});

it("the installed CLI reads files from the tree it was installed from", (ctx) => {
  const { dir, home, run } = bstack(ctx);
  const clone = join(dir, "clone");
  mkdirSync(join(clone, "config"), { recursive: true });
  writeFileSync(join(clone, "install.sh"), "");
  const share = join(home, ".local/share/bercail");
  mkdirSync(join(share, "lib"), { recursive: true });
  copyFileSync(join(ROOT, "lib/common.sh"), join(share, "lib/common.sh"));
  const source = join(share, "source-path");
  const installed = 'cd "$HOME"; source "$BERCAIL_SHARE_DIR/lib/common.sh"; INSTALL_SRC="" install_src_dir';
  writeFileSync(source, `${clone}\n`);
  expect(run(installed).stdout).toBe(clone);
  unlinkSync(source);
  expect(run(installed).stdout).toBe(join(share, "release"));
});

it("status reports roles, missing logins and a pin Pi cannot run", (ctx) => {
  const { dir, config, deploy, status } = configured(ctx, "claude-bridge xai");
  deploy();
  const out = status();
  expect(out).toContain("judge = claude-bridge/claude-fable-5-2:high");
  expect(out).toMatch(/gpt.*\/login openai/);
  expect(out.replaceAll(dir, "")).not.toMatch(/xai|grok/i);
  expect(status({ FAKE_PI_READY: "claude-bridge openai" })).toContain("judge = openai/gpt-6.3-astra:high");
  config('lead = "claude"\nclaude = "anthropic/claude-opus-9#high"\n');
  expect(status()).toMatch(/lead = anthropic\/claude-opus-9:high.*not in pi --list-models/);
  config('lead = "claude"\nclaude = "claude-bridge/claude-opus-5-5:high"\n');
  deploy();
  const valid = status();
  expect(valid).toContain("lead = claude-bridge/claude-opus-5-5:high");
  expect(valid).not.toContain("not in pi --list-models");
});

it("setup on Pi deploys and prints the logins to run; on and off are not commands", (ctx) => {
  const { dir, profile, run } = configured(ctx, "claude-bridge");
  const { stdout, stderr } = run("bstack_setup");
  expect(statSync(join(profile, "instructions.md")).isFile()).toBe(true);
  expect(stdout).toContain("/login openai");
  expect((stdout + stderr).replaceAll(dir, "")).not.toMatch(/xai|grok/i);

  // A failed status must not stop setup under set -e.
  const fallback = run('bstack_status() { echo "status unavailable" >&2; return 1; }; bstack_setup');
  expect(fallback.stderr).toContain("status unavailable");
  expect(fallback.stdout).toMatch(/^next: /m);

  // The caller must see preparation fail even when Bash suppresses errexit in an OR list.
  const failed = run("bstack_setup || exit 42", { FAKE_PI_VERSION: "0.0.0" }, 42);
  expect(failed.stderr).toContain("Pi >=");
  for (const sub of ["on", "off"]) {
    const refused = run(`cmd_bstack ${sub}`, {}, 2);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toBe("error: usage: bercail bstack status|setup\n");
  }
  expect(statSync(join(profile, "lead.json")).isFile()).toBe(true);
});

it("bstack paths default when BERCAIL_SHARE_DIR is unset", (ctx) => {
  const { home, run } = bstack(ctx);
  const result = run(
    `env -u BERCAIL_SHARE_DIR bash --noprofile --norc -c 'source "$ROOT/lib/bstack.sh"; printf %s "$BSTACK_PI_DIR"'`,
  );
  expect(result.stdout).toBe(join(home, ".local/share/bercail/pi"));
});
