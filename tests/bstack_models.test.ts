import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { configured } from "./bstack_fixture.ts";
import { json } from "./shell.ts";

const read = (path: string) => readFileSync(path, "utf8");
const claude = "claude-bridge/claude-opus-5-5#high";
const fable = "claude-bridge/claude-fable-5-2#high";

it("deployment orders releases with sort -V and keeps the blocked review pin separate from the newest GLM", (ctx) => {
  const { env, run, resolve } = configured(ctx, "openai openai-codex");
  env.FAKE_NEW_MODELS =
    "openai/gpt-7-astra openai/gpt-07-astra openai-codex/gpt-9-astra opencode-go/glm-5.10 opencode-go/glm-5.3";
  run("_bstack_install_pi");
  expect(resolve()).toMatchObject({
    lead: "openai/gpt-7-astra#high",
    sol: "openai/gpt-6.1-sol#high",
    models: [
      "claude=",
      "fable=",
      "gpt=openai/gpt-7-astra#high",
      "opencode=opencode-go/kimi-k3.1-pro",
      "blocked_review=opencode-go/glm-5.3",
      "sonnet=claude-bridge/claude-sonnet-5-5",
      "glm=opencode-go/glm-5.10",
    ].join("\n"),
  });
});

it("deployment warns when Node cannot pass the Claude login folder intact", (ctx) => {
  const { dir, run } = configured(ctx, "");
  run("_bstack_install_pi");
  writeFileSync(
    join(dir, "bin/claude"),
    String.raw`#!/usr/bin/env bash
[[ $CLAUDE_CONFIG_DIR == "$HOME/"$'claude-\xff' ]] || exit 1
printf '%s\n' '{"loggedIn":true,"authMethod":"claude.ai"}'
`,
  );
  const result = run(String.raw`CLAUDE_CONFIG_DIR="$HOME/"$'claude-\xff' run_compiled bstack resolve-models`);
  expect(JSON.parse(result.stdout)).toMatchObject({ lead: "", judge: "" });
  expect(result.stderr).toMatch(/logins.*may be wrong/);
});

it("roles resolve through families or full ids: only the judge falls back from GPT to Fable then Claude", (ctx) => {
  const { config, resolve } = configured(ctx, "");
  const gpt = "openai/gpt-6.1-sol";
  const lead = "openai/gpt-6.2-astra#fast";
  config(`claude = "${claude}"\ngpt = "${gpt}"\nlead = "${lead}"\n`);
  expect(resolve()).toMatchObject({ build: gpt, judge: gpt, lead });
  const noGpt = `claude = "${claude}"\ngpt = ""\nlead = "gpt"\n`;
  config(noGpt);
  expect(resolve()).toMatchObject({ lead: "", build: "", judge: claude });
  const withFable = `${noGpt}fable = "${fable}"\n`;
  config(withFable);
  expect(resolve().judge).toBe(fable);
  config(`${withFable}build = "fable"\n`);
  expect(resolve().build).toBe(fable);
  config(`lead = "gpt"\nfable = "${fable}"\nbuild = "claude"\nclaude = ""\ngpt = "${gpt}"\n`);
  expect(resolve().build).toBe("");
});

it("an old grok or fallback in config is ignored with a warning, not refused", (ctx) => {
  const { dir, home, config, deploy, run, resolve, profile } = configured(ctx, "claude-bridge openai xai");
  config(`grok = "xai/grok-4.7"
fallback = ["claude", "gpt", "grok"]
build = "grok"
judge = "grok"
`);
  const { stderr } = deploy();
  expect(stderr).toContain("grok is ignored: bstack no longer uses xAI");
  expect(stderr).toContain("fallback is ignored: a limited role now pauses");
  expect(stderr).toContain('build = "grok" is ignored: build uses gpt');
  expect(stderr).toContain('judge = "grok" is ignored: judge uses gpt');
  const gpt = "openai/gpt-6.3-astra#high";
  expect(resolve()).toMatchObject({ build: gpt, judge: gpt });
  expect(existsSync(join(profile, "fallback"))).toBe(false);
  expect(run("bstack_status").stderr).toContain("fallback is ignored");
  const templates = join(home, ".config/herdr-core/templates");
  const files = [join(profile, "models")];
  if (existsSync(templates)) files.push(...readdirSync(templates).map((name) => join(templates, name)));
  for (const file of files) expect(read(file).replaceAll(dir, ""), file).not.toMatch(/xai|grok/i);
});

it("auto adds the [bstack] effort variant each model offers", (ctx) => {
  const { config, run, resolve } = configured(ctx);
  run("_bstack_install_pi");
  expect(resolve().sol).toBe("openai/gpt-6.1-sol#high");
  config('effort = "max"\n');
  // Pi reports only yes/no, so exercise a partial offer at the level selector.
  const partial = run(`node --input-type=module -e '
    const { bestEffort } = await import(process.argv[1]);
    console.log(bestEffort("low,medium,high,xhigh", "max"));' "$ROOT/src/bstack.ts"`);
  expect(partial.stdout).toBe("xhigh\n");
  expect(resolve().claude).toBe("claude-bridge/claude-opus-5-5#max");
  config('effort = "none"\n');
  expect(resolve().sol).toBe("openai/gpt-6.1-sol");
});

it("a new release reaches Shep without a bercail change; a pin stays", (ctx) => {
  const scratch = process.platform === "linux" ? ["flock", "setsid", "sleep"] : [];
  const { dir, env, stub, config, deploy, run } = configured(ctx, "claude-bridge openai", "hc", "mise", ...scratch);
  for (const tool of ["bd", "entire", "gh"]) stub(tool, "exit 1");
  env.FAKE_NEW_MODELS = "claude-bridge/claude-opus-5-6 claude-bridge/claude-opus-5-7-fast";
  deploy();
  // Check what Pi actually gets, not the model in the deployed desk profile.
  function launch() {
    const log = join(dir, "shep-argv");
    writeFileSync(log, "");
    run('"$ROOT/bin/bercail" shep run </dev/null', { FAKE_PI_LAUNCH_LOG: log });
    return read(log).match(/^--model\n(.+)$/m)?.[1];
  }
  expect(launch()).toBe("claude-bridge/claude-opus-5-6:high");
  config('[shep]\nmodel = "sol:low"\n');
  expect(launch()).toBe("openai/gpt-6.1-sol:low");
  config('[shep]\nmodel = "claude-bridge/claude-opus-5-5"\n');
  expect(launch()).toBe("claude-bridge/claude-opus-5-5");
});

it("a new release reaches the judge's chain and the Kimi step at a deploy, never a variant", (ctx) => {
  const { env, deploy, resolve, profile } = configured(ctx);
  env.FAKE_NEW_MODELS = `claude-bridge/claude-sonnet-5-6 claude-bridge/claude-sonnet-5-7-fast
    opencode-go/kimi-k3.1-pro opencode-go/kimi-k3.10-pro opencode-go/kimi-k4-free opencode-go/kimi-k4-pro-free
    opencode-go/glm-5.3 opencode-go/glm-5.4 opencode-go/glm-5.10 opencode-go/glm-6-flash`;
  deploy();
  const models = read(join(profile, "models")).split("\n");
  expect(models.filter((line) => /^(opencode|sonnet|glm)=/.test(line))).toEqual([
    "opencode=opencode-go/kimi-k3.10-pro",
    "sonnet=claude-bridge/claude-sonnet-5-6",
    "glm=opencode-go/glm-5.10",
  ]);
  expect(models.filter((line) => line.startsWith("blocked_review="))).toEqual(["blocked_review=opencode-go/glm-5.3"]);
  const missing = resolve({ FAKE_NEW_MODELS: "opencode-go/glm-5.4 opencode-go/glm-5.3-free opencode/glm-5.3" });
  expect(missing.models).toMatch(/glm=opencode-go\/glm-5\.4$/);
  expect(missing.models).not.toContain("blocked_review=");
});

it("[bstack] judge takes a family and a level", (ctx) => {
  const { env, config, deploy, resolve } = configured(ctx);
  env.FAKE_NEW_MODELS = "claude-bridge/claude-sonnet-5-6";
  config('judge = "sonnet:medium"\n');
  deploy();
  expect(resolve().judge).toBe("claude-bridge/claude-sonnet-5-6#medium");
});

it("a deploy that stops after the extensions leaves the judge its fallback steps", (ctx) => {
  const { home, profile, run } = configured(ctx);
  run('source "$ROOT/tests/bstack.bash"; fail_copy config/pi/extensions/bercail-desk.ts; deploy_bstack', {}, 1);
  expect(existsSync(join(home, "failed"))).toBe(true);
  expect(statSync(join(profile, "extensions/fallback.ts")).isFile()).toBe(true);
  const models = read(join(profile, "models")).split("\n");
  expect(models.filter((line) => /^(sonnet|glm)=/.test(line))).toEqual([
    "sonnet=claude-bridge/claude-sonnet-5-5",
    "glm=opencode-go/glm-5.4",
  ]);
});

it("GPT-only takes the newest Astra and Sol of one login, and needs both", (ctx) => {
  const { env, config, deploy, run, profile } = configured(ctx, "openai", "cut");
  env.FAKE_GPT_MODELS = "gpt-6.3-astra gpt-6.10-astra gpt-7-astra-fast gpt-6.2-sol gpt-6.4-sol";
  config("gpt_only = true\n");
  deploy();
  const models = join(profile, "models");
  expect(read(models)).toBe("gpt_only=true\ngpt=openai/gpt-6.10-astra#high\njudge=openai/gpt-6.4-sol#high\n");
  const ready = 'source "$ROOT/lib/pi-log.sh"; pi_profile_ready "$BSTACK_PI_DIR"';
  run(ready);
  writeFileSync(models, "gpt_only=true\ngpt=openai/gpt-6.10-astra\njudge=openai-codex/gpt-6.4-sol\n");
  run(ready, {}, 1);
  deploy({ FAKE_GPT_MODELS: "gpt-6.10-astra" }, 1);
});

it("Pi families resolve from the catalog and auth check; variants map to :level", (ctx) => {
  const { config, run, resolve, profile } = configured(ctx, "claude-bridge openai xai");
  run("_bstack_install_pi");
  const gpt = "openai/gpt-6.1-astra#high";
  expect(resolve()).toMatchObject({ claude, gpt, fable });
  run('cp -R "$ROOT/bstack" "$TMPDIR/src"');
  function publish() {
    run(`run_compiled bstack resolve-models >"$TMPDIR/resolved.json"
      run_compiled bstack publish-profile "$TMPDIR" "$ROOT"`);
    return json(join(profile, "lead.json"))[2];
  }
  expect(publish()).toBe("openai/gpt-6.1-astra:high");
  expect(resolve()).toMatchObject({ build: gpt, judge: gpt });
  expect(resolve({ FAKE_PI_READY: "claude-bridge openai-codex" }).gpt).toBe("openai-codex/gpt-6.1#high");
  const claudeOnly = { FAKE_PI_READY: "claude-bridge" };
  expect(resolve(claudeOnly).judge).toBe(fable);
  expect(resolve({ FAKE_PI_READY: "openai" })).toMatchObject({ build: gpt, fable: "" });
  expect(resolve({ FAKE_PI_READY: "" }).lead).toBe("");
  config('gpt = "openai/gpt-6.1-sol:xhigh"\n');
  expect(publish()).toBe("openai/gpt-6.1-sol:xhigh");
  config('gpt = ""\neffort = "none"\n');
  expect(resolve(claudeOnly).claude).toBe("claude-bridge/claude-opus-5-5");
  config('gpt = ""\neffort = "max"\n');
  expect(resolve(claudeOnly).claude).toBe("claude-bridge/claude-opus-5-5#max");
  expect(resolve({ FAKE_PI_LAST_ROW: "openai gpt-8-astra 1M 128K no yes" }).gpt).toBe("openai/gpt-8-astra");
});
