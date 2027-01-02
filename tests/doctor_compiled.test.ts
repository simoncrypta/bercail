import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { bstackProfileFiles } from "../src/bstackProfile.ts";
import { PI_APP_KEYS } from "../src/commands/doctor.ts";
import { doctorHost } from "./doctor_compiled.ts";
import { ROOT } from "./shell.ts";

const onLinux = (line: string) => (process.platform === "linux" ? `\n  ${line}` : "");
const noSetsid = `
  unchecked  an interactive bash's pi: starting one off the terminal needs setsid and timeout

Runtime identity (read-only):
`;

it("doctor accepts the deployed blocked-review pin but reports a changed pin as stale", (ctx) => {
  const { healthyHost, env, profile, deploy, report } = doctorHost(ctx);
  healthyHost();
  env.FAKE_NEW_MODELS = "opencode-go glm-5.3 1 1 yes\\nopencode-go glm-5.10 1 1 yes\\n";
  deploy();
  const models = join(profile, "models");
  const deployed = readFileSync(models, "utf8");
  expect(deployed).toContain("blocked_review=opencode-go/glm-5.3\n");
  const current = report();
  expect(current.status, current.output).toBe(0);
  writeFileSync(models, deployed.replace("blocked_review=opencode-go/glm-5.3", "blocked_review=opencode-go/glm-5.10"));
  const changed = report();
  expect(changed.status).toBe(1);
  expect(changed.output).toContain("  stale  bstack models (");
});

it("doctor reports a lone mistyped model list", (ctx) => {
  const { healthyHost, config, report } = doctorHost(ctx);
  healthyHost();
  appendFileSync(config, '[models]\nlead = "astra"\n');
  expect(report()).toMatchObject({ status: 1, output: expect.stringContaining("[models] lead") });
});

it("doctor compares the deployed lists and reports their first pins", (ctx) => {
  const { healthyHost, config, deploy, report } = doctorHost(ctx);
  healthyHost();
  appendFileSync(config, '[models]\nlead = ["astra"]\nshep = ["deepseek-flash", "astra"]\n');
  deploy();
  const current = report();
  expect(current.status, current.output).toBe(0);
  expect(current.output).toContain("lead=openai/gpt-6.10-astra:high, shep=opencode-go/deepseek-v4.1-flash:high");
  appendFileSync(config, 'background = ["astra"]\n');
  expect(report().output).toContain("stale  bstack models");
});

it("doctor shows Shep's default and override separately from an Astra desk lead", (ctx) => {
  const { healthyHost, config, profile, env, report } = doctorHost(ctx);
  healthyHost();
  appendFileSync(config, '[bstack]\nlead = "openai/gpt-6.3-astra:high"\n');
  const route = "ok  bstack (lead=openai/gpt-6.3-astra:high, shep=";
  expect(report().output).toContain(`${route}claude-bridge/claude-opus-5-5:high)`);
  env.FAKE_NEW_MODELS =
    "claude-bridge claude-opus-5-5 1 1 yes\\nclaude-bridge claude-opus-5-6 1 1 yes\\nclaude-bridge claude-opus-6-fast 1 1 yes\\n";
  const models = join(profile, "models");
  writeFileSync(models, readFileSync(models, "utf8").replace("claude=", "claude=claude-bridge/claude-opus-5-6#high"));
  expect(report().output).toContain(`${route}claude-bridge/claude-opus-5-6:high)`);
  appendFileSync(config, '[shep]\nmodel = "opencode-go/kimi-k3.1-pro#medium"\n');
  expect(report().output).toContain(`${route}opencode-go/kimi-k3.1-pro:medium)`);
});

// gpt takes Astra, then Sol, then a plain release, whatever their numbers.
it("Shep's gpt family takes Astra before a newer Sol", (ctx) => {
  const { healthyHost, config, env, profile, report } = doctorHost(ctx);
  healthyHost();
  env.FAKE_OPENAI_STATUS = '{"status":"ready"}';
  appendFileSync(config, '[shep]\nmodel = "gpt"\n');
  const models = join(profile, "models");
  writeFileSync(
    models,
    "claude=\nfable=\ngpt=openai/gpt-6.10-astra#high\nopencode=opencode-go/deepseek-v4.1-flash\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
  );
  // A Sol and a plain GPT numbered above the newest Astra: Astra still wins.
  env.FAKE_NEW_MODELS = "openai gpt-6.2-sol 1 1 yes\\nopenai gpt-6.15-sol 1 1 yes\\nopenai gpt-6.20 1 1 yes\\n";
  expect(report().output).toContain("shep=openai/gpt-6.10-astra:high)");
  // With no Astra listed, the highest Sol is the pick; the models file is deployed to match.
  delete env.FAKE_NEW_MODELS;
  env.FAKE_PI_MODELS =
    "claude-bridge claude-opus-5-5 1 1 yes\\nopenai gpt-6.2-sol 1 1 yes\\nopenai gpt-6.5-sol 1 1 yes\\nopenai gpt-6.4 1 1 yes\\n";
  writeFileSync(
    models,
    "claude=claude-bridge/claude-opus-5-5#high\nfable=\ngpt=openai/gpt-6.5-sol#high\nopencode=opencode-go/deepseek-v4.1-flash\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
  );
  expect(report().output).toContain("shep=openai/gpt-6.5-sol:high)");
});

it("doctor shows the desk lead a family and level name", (ctx) => {
  const { healthyHost, config, env, profile, report } = doctorHost(ctx);
  healthyHost();
  env.FAKE_NEW_MODELS =
    "claude-bridge claude-sonnet-5-5 1 1 yes\\nclaude-bridge claude-sonnet-5-6 1 1 yes\\nclaude-bridge claude-sonnet-6-fast 1 1 yes\\n";
  const models = join(profile, "models");
  writeFileSync(models, readFileSync(models, "utf8").replace("claude-sonnet-5-5", "claude-sonnet-5-6"));
  appendFileSync(config, '[bstack]\nlead = "sonnet:medium"\n');
  expect(report().output).toContain("ok  bstack (lead=claude-bridge/claude-sonnet-5-6:medium,");
});

it("doctor refuses a -free Shep model even with an effort suffix", (ctx) => {
  const { healthyHost, config, report } = doctorHost(ctx);
  healthyHost();
  appendFileSync(config, '[shep]\nmodel = "opencode-go/example-free#high"\n');
  const { status, output } = report();
  expect(status).toBe(1);
  expect(output).toContain("[shep] model cannot be a -free model");
});

it("doctor names the person's Pi extensions that can replace providers or block tools, and says no role loads them", (ctx) => {
  const { healthyHost, home, report } = doctorHost(ctx);
  healthyHost();
  const agent = join(home, ".pi/agent");
  const consoleExtension = join(agent, "console.js");
  const settings = join(agent, "settings.json");
  writeFileSync(consoleExtension, 'pi.registerProvider("other", { models: [] });\n');
  writeFileSync(
    settings,
    JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), extensions: ["~/.pi/agent/console.js"] }),
  );
  mkdirSync(join(agent, "extensions/console"), { recursive: true });
  writeFileSync(join(agent, "extensions/console/index.js"), "pi.on(`tool_call`, () => ({ block: true }));\n");

  const { status, output } = report();
  expect(status).toBe(0);
  expect(output).toContain(
    `hint  Pi extension ${consoleExtension} can replace providers or select another model in a pi you start; bercail's roles do not load it`,
  );
  expect(output).toContain(
    `hint  Pi extension ${join(agent, "extensions/console/index.js")} intercepts tool_call and can block tools in a pi you start; bercail's roles do not load it`,
  );
});

it("a healthy host passes, and says what its config.toml, keys, copies, logins and deployed files want", (ctx) => {
  const {
    dir,
    home,
    env,
    config,
    profile,
    dead,
    guard,
    healthyHost,
    piMin,
    bridgePin,
    deployedProfile,
    setup,
    report,
  } = doctorHost(ctx);
  const { early, late } = healthyHost();
  const skills = join(home, ".agents/skills");
  const emphasis = `  ok  pi-emphasis ${setup(`jq -r '.[] | select(.name == "pi-emphasis") | .known[0:12]' "$ROOT/lib/deps.json"`)} (reply pills and icons)`;
  const gptOut = "  --  bstack gpt: not logged in (/login openai (inside pi))";
  const { status, output } = report();
  expect(status, output).toBe(0);
  expect(output).toContain(`
  ok  ${config} (review=my-review --flag)
  unknown  [layout] colour (nothing reads it)
  unknown  [git] "~/Work/b" = svn (use gh, gt, origin, or entire)
  unknown  [policy."~/Work/a"] merge_style (nothing reads it)
  unread  config.toml line 10: `);
  expect(output).toContain("\n  ok  herdr-layout.sh\n");
  expect(output).toContain(`
  ok  skill describe [${skills}/describe]
  ok  skill design-principles [${skills}/design-principles]
  ok  skill project-goals [${skills}/project-goals]
  ok  skill empirical-research [${skills}/empirical-research]
  ok  skill code-review [${skills}/code-review]${onLinux("ok  hypr SUPER+ALT+RETURN launches the Herdr app")}
  ok  pi ${piMin()}
  ok  bridge ${bridgePin()}
  ok  Claude auth (claude auth status --json)
${emphasis}
  dead  bstack anthropic (anthropic/c) at ${late}: no credits (add credits or a subscription)
  dead  bstack openai (openai/b) at ${early}: 402 out of credits (add credits or a subscription)
  guard  2 warning(s) and 1 refusal(s) in the last 7 days; most often (2): ran
        (jq . ${guard})
${gptOut}
  ok  bstack (lead=, shep=claude-bridge/claude-opus-5-5:high)${noSetsid}`);
  expect(output).not.toContain("synthetic");
  expect(output).toContain('Herdr key ctrl-shift-r: yours is bercail-desk.review (bercail: {"was":[1]})');
  expect(output).toContain(
    "Herdr key new-key: not in layout:bercail (bercail: a\n  conflict  Herdr b\r)\n  shadowed  ",
  );
  expect(output).toContain(
    `  shadowed  Pi app.models.reorderUp (alt+up): the bercail layout takes alt-up for bercail-desk.space-prev; bind it to another key in ${home}/.pi/agent/keybindings.json`,
  );
  expect(output).toContain(`
  hint  Herdr 9007199254740993.1 in cached release notes (detected 9007199254740992.9). Check Settings › Updates
  hint  Herdr's spaces mod changed after 0.1.18; bercail-spaces`);

  rmSync(dead);
  writeFileSync(guard, '{"at":5,"kind":"warning"}\n');
  // The linked models file matches all four pins after command substitution, but not with a CR.
  const saved = join(dir, "config.toml");
  const models = join(dir, "models");
  copyFileSync(config, saved);
  const pins = (lines: string) => writeFileSync(config, `[bstack]\n${lines}\n${readFileSync(saved, "utf8")}`);
  pins(
    'claude = "claude-bridge/sample\\n"\nfable = "synthetic/f:high"\ngpt = " synthetic/g"\nopencode = "opencode-go/glm-5.4"',
  );
  writeFileSync(
    models,
    "claude=claude-bridge/sample\nfable=synthetic/f:high\0\ngpt= synthetic/g\nopencode=opencode-go/glm-5.4\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n\n",
  );
  rmSync(join(profile, "models"));
  symlinkSync(models, join(profile, "models"));
  const pinned = report();
  expect(pinned.status).toBe(0);
  expect(pinned.output).toContain("\n  ok  bstack (lead= synthetic/g, shep=claude-bridge/claude-opus-5-5:high)\n");
  expect(pinned.output).not.toContain("unknown  [bstack] opencode");
  writeFileSync(
    models,
    "claude=claude-bridge/sample\nfable=synthetic/f:high\ngpt= synthetic/g\nopencode=opencode-go/glm-5.4\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\r\n",
  );
  const stale = report();
  expect(stale.status).toBe(1);
  expect(stale.output).toContain(`the last 7 days
  stale  bstack models (a login or model changed since the last deploy; bercail update)
${gptOut}${noSetsid}`);
  expect(stale.output).not.toContain("synthetic");
  copyFileSync(saved, config);

  // With no pins the same deployed pick goes stale when a login disappears.
  writeFileSync(
    models,
    "claude=\nfable=\ngpt=openai/gpt-6.10-astra#high\nopencode=opencode-go/deepseek-v4.1-flash\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
  );
  env.FAKE_OPENAI_STATUS = '{"status":"ready","token":"synthetic"}';
  const automatic = report();
  expect(automatic.status).toBe(0);
  expect(automatic.output).toContain(
    "ok  bstack (lead=openai/gpt-6.10-astra:high, shep=claude-bridge/claude-opus-5-5:high)",
  );
  delete env.FAKE_OPENAI_STATUS;
  const lost = report();
  expect(lost.status).toBe(1);
  expect(lost.output).toContain("  stale  bstack models (");

  env.FAKE_OPENAI_STATUS = '{"status":"ready"}';
  for (const [lead, shown] of [
    ["gpt", "openai/gpt-6.10-astra:high"],
    ["grok", "openai/gpt-6.10-astra:high"],
    ["custom/model#a#b", "custom/model:a#b"],
  ]) {
    pins(`lead = "${lead}"`);
    const picked = report();
    expect(picked.status, lead).toBe(0);
    expect(picked.output).toContain(`  ok  bstack (lead=${shown}, shep=claude-bridge/claude-opus-5-5:high)`);
  }
  pins('claude = "claude-bridge/gone#high"\ngpt = "openai/gone:max"\nlead = "gpt"');
  writeFileSync(
    models,
    "claude=claude-bridge/gone#high\nfable=\ngpt=openai/gone:max\nopencode=opencode-go/deepseek-v4.1-flash\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
  );
  const gone = report();
  expect(gone.status).toBe(1);
  expect(gone.output).toContain(`
  unknown  bstack claude model claude-bridge/gone#high is not in pi --list-models
  unknown  bstack gpt model openai/gone:max is not in pi --list-models${noSetsid}`);
  delete env.FAKE_OPENAI_STATUS;
  copyFileSync(saved, config);
  writeFileSync(
    models,
    "claude=\nfable=\ngpt=\nopencode=opencode-go/deepseek-v4.1-flash\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
  );
  env.FAKE_STATUS_METHOD = "api_key";
  expect(report().status).toBe(1);
  env.FAKE_STATUS_METHOD = "claude.ai";

  // A folder, dangling link and gone file are not deployed; a link to a file is.
  for (const name of ["models", "extensions/guard.ts", "agents/bstack-headless.md", "instructions.md"])
    rmSync(join(profile, name));
  mkdirSync(join(profile, "models"));
  symlinkSync(join(dir, "gone"), join(profile, "extensions/guard.ts"));
  symlinkSync(join(dir, "layout.json"), join(profile, "instructions.md"));
  const missing = report();
  expect(missing.status).toBe(1);
  expect(missing.output).toContain(`claude auth status --json)
  missing  bstack ${profile}/agents/bstack-headless.md (bercail update)
  missing  bstack ${profile}/extensions/guard.ts (bercail update)
  missing  bstack ${profile}/models (bercail update)
${emphasis}
  ok  guard: no warnings or refusals in the last 7 days
${gptOut}${noSetsid}`);
  rmSync(profile, { recursive: true });
  deployedProfile();

  // The byte name and its U+FFFD alias lead to different trees. Bash can
  // create and link both without decoding the names as UTF-8.
  env.FAKE_STATUS_METHOD = "api_key";
  env.LC_ALL = "C";
  const made = setup(
    `src="$1/src"$'\\377'
    alias="$1/src"$'\\357\\277\\275'
    mkdir -p "$alias/config/worktrunk"
    : >"$alias/install.sh"
    echo helper >"$alias/config/worktrunk/herdr-layout.sh"
    printf '%s\\n' "$src" >"$HOME/.local/share/bercail/source-path"
    if mkdir "$src" 2>/dev/null; then
      mkdir -p "$src/config/worktrunk" "$src/bercail/mods/bercail-desk" "$src/skills/why"
      : >"$src/install.sh"
      echo stale >"$src/config/worktrunk/herdr-layout.sh"
      echo stale >"$src/bercail/mods/bercail-desk/mod.json"
      jq '.["layout:bercail"] += {"from-src":1}' "$ROOT/bercail/keys.json" >"$src/bercail/keys.json"
      echo stale >"$src/skills/why/SKILL.md"
      raw="$1/u"$'\\377'
      mkdir "$raw"
      mv "$HOME/.agents/skills/unslop" "$raw/unslop"
      ln -s "$raw/unslop" "$HOME/.agents/skills/unslop"
      echo made
    fi`,
    dir,
  );
  if (!made) expect(process.platform, "Linux refused a directory named in bytes").not.toBe("linux");
  const last = report();
  expect(last.status).toBe(1);
  if (made) {
    const src = `${Buffer.from(dir).toString("latin1")}/src\xff`;
    expect(last.output).toContain("  hint  Herdr 9007199254740993.1");
    expect(last.output).toContain("  hint  Herdr's spaces mod changed");
    expect(last.bytes).toContain(`  stale  herdr-layout.sh (run ./install.sh from ${src})`);
    expect(last.bytes).toContain(`\n  stale  skill why (run ./install.sh from ${src})\n  ok  skill unslop`);
    expect(last.output).toContain("conflict  Herdr key from-src: not in layout:bercail (bercail: 1)");
    expect(last.output).not.toContain("new-key");
  }
  expect(last.output).toContain(`  ok  bridge ${bridgePin()}\n  --  Claude auth: no subscription login`);
});

it("bin/bercail doctor is the compiled doctor, in bin/bercail's own process, with its whole output and status", (ctx) => {
  if (process.platform !== "linux") ctx.skip("the process that asks pi is read from /proc");
  const { dir, home, script, tool, doctor } = doctorHost(ctx);
  for (const name of ["herdr-app", "hc", "git", "bd", "fzf"]) tool(name);
  script("pi", 'echo "$PPID $(basename "$(readlink /proc/$PPID/exe)")" >>"$HOME/asked"');
  const cli = doctor("bin");
  renameSync(join(home, "asked"), join(dir, "asked"));
  const compiled = doctor("node");
  expect(cli.bytes).toBe(compiled.bytes);
  expect(cli.status).toBe(compiled.status);
  const asked = readFileSync(join(dir, "asked"), "utf8").replace(/\n$/, "").split("\n");
  expect([...new Set(asked)]).toEqual([`${cli.pid} node`]);
});

it("doctor looks for exactly what a deploy installs: the profile's files, Herdr's mod files and the skills, and has its todo backends", (ctx) => {
  const { config, herdr, profile, tool, setup, report, deploy } = doctorHost(ctx);
  for (const name of ["hc", "git", "bd", "fzf", "pi"]) tool(name, "0.1.1");
  writeFileSync(join(dirname(config), "todo.json"), '{"targets":{"home":{"backend":"trello"}}}\n');
  const { output } = report();
  const named = (line: RegExp) => Array.from(output.matchAll(line), ([, name]) => name);
  const lists = (script: string) =>
    setup(`for n in common config bstack; do source "$ROOT/lib/$n.sh"; done\n${script}`);
  // The deploy's own list, bar the licenses and the op shim, which doctor asks for only where a desk secret needs it.
  tool("claude");
  tool("pi", "99.0.0");
  deploy();
  const deployed = setup('cd "$1" && find . -type f | cut -c3-', profile)
    .split("\n")
    .filter((file) => !/(^|\/)LICENSE|^op-shim\/op$/.test(file));
  expect(named(/^ {2}missing {2}bstack (\/\S+) /gm).sort()).toEqual(
    deployed.map((file) => `${profile}/${file}`).sort(),
  );
  expect(named(/^ {2}missing {2}Herdr mod file (\S+)$/gm)).toEqual(
    lists("_herdr_app_mod_files")
      .split("\n")
      .map((file) => `${herdr}/${file}`),
  );
  expect(named(/^ {2}missing {2}skill (\S+) at /gm)).toEqual(
    lists(`printf '%s\\n' "\${BERCAIL_SKILL_IDS[@]}"`).split("\n"),
  );
  const unknown = setup('"$ROOT/bin/bercail" todo list --target home 2>&1 || test "$?" = 1');
  expect(unknown).toContain("which bercail does not have (it has: fizzy)");
  expect(output).toContain(unknown.replace(/^bercail todo: /, ""));
});

it("doctor reports unknown libc unless ldd identifies musl", (ctx) => {
  if (process.platform !== "linux" || process.arch !== "x64") ctx.skip();
  const { healthyHost, bin, home, script, report } = doctorHost(ctx);
  healthyHost();
  script("enclos", 'touch "$HOME/probed"; exit 1');
  rmSync(join(bin, "getconf"));
  for (const probe of ["", "echo glibc 2.35; exit 1", "echo glibc unknown"]) {
    if (probe) script("getconf", probe);
    expect(report()).toMatchObject({ status: 1, output: expect.stringContaining("getconf GNU_LIBC_VERSION") });
  }
  script("getconf", "echo musl libc; exit 1");
  expect(report().status).toBe(0);
  rmSync(join(bin, "getconf"));
  for (const stream of [1, 2]) {
    script("ldd", `[ "$*" = --version ] && echo 'musl libc (x86_64)' >&${stream}; exit 1`);
    expect(report().status).toBe(0);
  }
  expect(existsSync(join(home, "probed"))).toBe(false);
});

it("doctor requires the enclos pin and its Git floor on supported hosts only", (ctx) => {
  const { healthyHost, home, share, script, tool, report } = doctorHost(ctx);
  healthyHost();
  script("enclos", 'touch "$HOME/probed"; exit 1');
  for (const libc of ["musl 2.40", "glibc 2.35"]) {
    tool("getconf", libc);
    expect(report().status).toBe(0);
  }
  script("getconf", '[ "$*" = GNU_LIBC_VERSION ] && echo glibc 2.36');
  writeFileSync(join(share, "install-mode"), "client\n");
  expect(report({ client: true }).output).toContain("client install");
  rmSync(join(share, "install-mode"));
  expect(existsSync(join(home, "probed"))).toBe(false);
  if (process.platform !== "linux" || process.arch !== "x64") {
    expect(report().status).toBe(0);
    expect(existsSync(join(home, "probed"))).toBe(false);
    return;
  }
  const version = (cmd: string, banner: string, exit = 0) =>
    script(cmd, `[ "$*" = --version ] || exit 1; echo '${banner}'; exit ${exit}`);
  version("git", "git version 2.46.0");
  version("enclos", "enclos 0.1.0");
  expect(report()).toMatchObject({ status: 0, output: expect.stringContaining("ok  enclos 0.1.0") });
  const reject = (cmd: string, banner: string, exit = 0) => {
    version(cmd, banner, exit);
    const repair = cmd === "git" ? "install Git 2.46.0" : "bercail update";
    expect(report()).toMatchObject({ status: 1, output: expect.stringContaining(repair) });
  };
  reject("enclos", "enclos 0.1.1");
  reject("enclos", "enclos 0.1.0\nextra");
  reject("enclos", "enclos 0.1.0", 1);
  version("enclos", "enclos 0.1.0");
  reject("git", "git version 2.45.9");
  reject("git", "not git 3.0.0");
  reject("git", "git version 2.47.0", 1);
});

it("missing and old tools, no shell block, and a statechart with no tla-ts are said, and fail", (ctx) => {
  const { home, env, config, herdr, tool, installedMods, updateNotes, report } = doctorHost(ctx);
  for (const name of ["herdr", "git", "bd", "fzf"]) tool(name);
  tool("wt", "wt 0.79.9");
  tool("tuicr", "tuicr 0.28.0");
  writeFileSync(config, '[bstack]\nstatechart = "true\\n"\n[layout]\nreview = "hunk"\nreview = "tuicr\\n"\n');
  env.HERDR_APP_CONFIG_DIR = "";
  updateNotes(
    herdr,
    "\ufeff## [9]\n## [0.3]\n## [0.2]\r\n",
    String.raw`{"last_run":"\n0.1.1\u00000\n\n0.1.9\n"} {"last_run":null} {"last_run":"0.0.1x"} {`,
  );
  for (const [name, data] of [
    [
      "spaces",
      String.raw`{"cloned_from":"x"}
{"cloned_from":{"name":"\ufeffup\tx\\","version":"0.1.18","main_js":"a"}}
{
`,
    ],
    ["agents", '{"cloned_from":{"name":"agents","version":"","main_js":"a"}}'],
    ["pane", '{"cloned_from":{"name":"pane","version":"1","main_js":"a"}}'],
  ] as const) {
    const path = join(herdr, "mods", `bercail-${name}`);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "mod.json"), data);
  }
  installedMods(
    herdr,
    String.raw`{"\ufeffup\\tx\\\\":{"main.js":"b"},"agents":{"main.js":"b"},"pane":{"main.js":"a\u0000\n"}} {"pane":1} {`,
  );
  const hypr = join(home, ".config/hypr");
  mkdirSync(hypr, { recursive: true });
  writeFileSync(join(hypr, "bindings.lua"), "", { mode: 0 });
  writeFileSync(join(hypr, "bindings.conf"), "herdr-app\n");
  const { status, output } = report();
  expect(status).toBe(1);
  expect(output).toContain(
    `${onLinux("optional  hypr SUPER+ALT+RETURN Herdr app binding (not configured)")}\n  missing  pi (bercail bstack setup)${noSetsid}`,
  );
  expect(output.split("\n").filter((line) => line.includes("  hint  Herdr's"))).toHaveLength(1);
  expect(output).toContain("  hint  Herdr's \ufeffup\\tx\\\\ mod changed after 0.1.18; bercail-spaces");
  expect(output).toContain("  hint  Herdr 0.3 in cached release notes (detected 0.0.1x)");
  expect(output).toContain("wrong  herdr is the Herdr terminal");
  expect(output).toMatch(/^  outdated  wt \(\S+; found 0\.79\.9, required >=0\.80\.0\)$/m);
  expect(output).toMatch(/^  outdated  tuicr \(\S+; found 0\.28\.0, required >=0\.29\.0\) \(configured review\)$/m);
  expect(output).toContain("missing  statechart's tla-ts");
  expect(output).toContain("missing  herdr-layout.sh");
  expect(output).toContain(`missing  Herdr keys layout:bercail in ${herdr}/keys.json`);
});

it("a client install checks its dependencies, Herdr's mods and keys, and its backend, and nothing else", (ctx) => {
  const { dir, env, config, share, tool, updateNotes, installedMods, setup, report } = doctorHost(ctx);
  tool("herdr-app");
  tool("pi");
  writeFileSync(join(share, "install-mode"), "client\n");
  mkdirSync(join(dir, "x"));
  env.HERDR_APP_CONFIG_DIR = `${dir}//x/../herdr/`;
  const herdr = join(dir, "herdr");
  mkdirSync(herdr);
  writeFileSync(
    join(herdr, "keys.json"),
    String.raw`{"layout:bercail":{"ctrl-p":"act\nion","ctrl-x":"x","alt-enter":"y"},"terminal":{"ctrl-x":"terminal"}} [] {"layout:bercail":{"ctrl-s":"z"}} { not json`,
  );
  env.PI_CODING_AGENT_DIR = join(dir, "pi");
  mkdirSync(env.PI_CODING_AGENT_DIR);
  const keys = join(env.PI_CODING_AGENT_DIR, "keybindings.json");
  writeFileSync(keys, '{"app.custom":["alt+return",1],"app.model.select":"ctrl+p","tui.select":"ctrl+p"}\n');
  updateNotes(herdr, "## [9.9]\n", '{"last_run":"0.1"}');
  setup('cp -R "$ROOT/bercail/mods" "$1/"', herdr);
  installedMods(herdr, '{"spaces":{"main.js":"new"}}');
  const { output, status } = report({ client: true });
  expect(status).toBe(1);
  expect(output).not.toContain("  hint  ");
  expect(output).toContain(`missing  Herdr keys layout:bercail in ${env.HERDR_APP_CONFIG_DIR}/keys.json`);
  expect(output).toContain(
    `shadowed  Pi app.custom (alt+enter): the bercail layout takes alt-enter for y; bind it to another key in ${keys}`,
  );
  expect(output).toContain("(ctrl+s): the bercail layout takes ctrl-s for z");
  expect(output).toContain(
    "Pi app.model.select (ctrl+p): the bercail layout takes ctrl-p for act\n  shadowed  ion; bind",
  );
  expect(output).not.toContain("(ctrl+x)");
  expect(output).toContain("client install");
  expect(output).toContain("missing  hc");

  const version = setup('jq -r .version "$ROOT/manifest.json"');
  mkdirSync(join(herdr, "layouts"));
  writeFileSync(join(herdr, "layouts/bercail.json"), "");
  copyFileSync(join(ROOT, "bercail/keys.json"), join(herdr, "keys.json"));
  writeFileSync(config, '[herdr]\nbackend = "box"\n');
  writeFileSync(join(share, "build-id"), `${"1".padStart(40, "0")}\n`);
  tool("hc", `Welcome to box\nbercail v9 is not a version line\nbercail v${version}`);
  expect(report({ client: true }).status).toBe(0);
  tool("hc", `bercail v0.1.0\nBuild: ${"2".padStart(40, "0")}`);
  const older = report({ client: true });
  expect(older.status).toBe(1);
  expect(older.output).toContain("(run bercail update on box)");
});

function statechart(ctx: TestContext, withLean: boolean) {
  const host = doctorHost(ctx);
  const { dir, config, share, tool } = host;
  const lean = join(dir, withLean ? "lean" : "no-lean");
  if (withLean) {
    mkdirSync(join(lean, "bin"), { recursive: true });
    for (const name of ["lean", "lake"]) writeFileSync(join(lean, "bin", name), "#!/bin/sh\n", { mode: 0o777 });
  }
  for (const name of ["herdr-app", "hc", "git", "bd", "fzf", "pi"]) tool(name);
  tool("wt", "wt v0.80.0");
  tool("tuicr", "tuicr 0.29.0");
  writeFileSync(config, "[bstack]\nstatechart = true\n");
  writeFileSync(join(dir, "cli.js"), "");
  writeFileSync(join(share, "statechart.env"), `TLA_TS=${dir}/cli.js\nLEAN_SYSROOT=${lean}\n`);
  return { ...host, lean };
}

it("a statechart with tla-ts but no Lean, a stale helper and a host with nothing deployed are said", (ctx) => {
  const {
    dir,
    env,
    share,
    profile,
    tool,
    piMin,
    bridgePin,
    claudeLogin,
    sourceTree,
    installedHelper,
    installedMods,
    updateNotes,
    setup,
    report,
  } = statechart(ctx, false);
  const min = piMin();
  const old = `pi 0${min} (beta)`;
  tool("pi", old);
  claudeLogin(1);
  env.LC_ALL = "C";
  env.OLDPWD = ROOT;
  const src = join(dir, "\ufeffclone");
  sourceTree(join(dir, "clone"), Buffer.of(0xfe, 10));
  sourceTree(src, Buffer.of(0xff, 10));
  writeFileSync(join(share, "source-path"), `${src}\n\n`);
  installedHelper(Buffer.of(0xfe, 10));
  // A .. after a link reaches the target's parent, not the link's.
  const herdr = join(dir, "real/herdr");
  mkdirSync(join(dir, "real/inner"), { recursive: true });
  mkdirSync(join(herdr, "layouts"), { recursive: true });
  writeFileSync(join(herdr, "layouts/bercail.json"), "");
  // cp: a new file gets the source's mode under the umask.
  copyFileSync(join(ROOT, "bercail/keys.json"), join(herdr, "keys.json"));
  chmodSync(join(herdr, "keys.json"), statSync(join(ROOT, "bercail/keys.json")).mode & 0o777 & ~process.umask());
  symlinkSync("real/inner", join(dir, "link"));
  env.HERDR_APP_CONFIG_DIR = "link/../herdr";
  tool("herdr-app", "herdr-app 0.1.2");
  setup('cd "$1"; cp -R "$ROOT/bercail/mods" real/herdr/', dir);
  installedMods(herdr, '{"sheet-pane":{"main.js":"new"}}');
  updateNotes(herdr, "\ufeff## [99]\nx\u2028## [98]\r## [97]\n ## [96]\n## [v95]\n## [0.2]\n", '{"last_run":"0.1"}');
  const { output } = report({ cwd: dir });
  expect(output).toContain("  hint  Herdr 0.2 in cached release notes (detected 0.1)");
  expect(output).toContain(
    "  hint  bercail-pane is bercail's copy of Herdr 0.1.21's sheet-pane mod and this Herdr is 0.1.2; update Herdr",
  );
  expect(output).toContain(`
  old  pi ${old} (bstack needs >=${min})
  missing  bridge ${bridgePin()} (bercail bstack setup)
  --  Claude auth: no subscription login (claude auth login)
  missing  bstack ${profile}/instructions.md`);
  expect(output.split("\n").filter((line) => line.includes(`  missing  bstack ${profile}/`))).toHaveLength(
    bstackProfileFiles.length,
  );
  expect(output).toContain(`/pi/roles.json (bercail update)
  ok  guard: no warnings or refusals in the last 7 days
  --  bstack claude: not logged in (claude auth login)
  --  bstack gpt: not logged in (/login openai (inside pi))
  missing  bstack login: none of Claude Code, openai is ready in Pi${noSetsid}`);
  expect(output).toContain("missing  statechart's Lean 4");
  expect(output).toContain(`stale  herdr-layout.sh (run ./install.sh from ${src})`);
  expect(output).toContain("ok  Herdr keys layout:bercail");
});

it("a statechart with tla-ts and Lean is ok, as are tools at their minimum, and each Pi app key the layout takes is named", (ctx) => {
  const { dir, herdr, lean, updateNotes, bridgeSettings, bridgePin, setup, report } = statechart(ctx, true);
  mkdirSync(herdr);
  setup(
    `printf '%s\\n' "$2" | jq '{"layout:bercail": ([.[] | strings, arrays[] | gsub("\\\\+"; "-") | {(.): "pi"}] | add
    + {"ctrl-shift-a": "other"}), "layout:other": {"ctrl-shift-a": "bercail-desk.agent"}}' >"$1/keys.json"`,
    herdr,
    PI_APP_KEYS,
  );
  updateNotes(herdr, "## [0.1.11]\n", '{"last_run":"\\ufeff0.1.9"}');
  bridgeSettings();
  const { output } = report();
  expect(output).toContain(`  missing  bridge ${bridgePin()} (bercail bstack setup)`);
  expect(output).not.toContain("hint  Herdr");
  expect(output).toContain("missing  Herdr keys layout:bercail");
  const taken = Object.values(JSON.parse(PI_APP_KEYS)).flat();
  expect(output.split("\n").filter((line) => line.startsWith("  shadowed  Pi app."))).toHaveLength(taken.length);
  expect(output).toContain(`ok  statechart (tla-ts ${dir}/cli.js; Lean ${lean})`);
  // Each at its minimum.
  expect(output).toMatch(/^  ok  wt \(\S+; found 0\.80\.0, required >=0\.80\.0\)$/m);
  expect(output).toMatch(/^  ok  tuicr \(\S+; found 0\.29\.0, required >=0\.29\.0\) \(configured review\)$/m);
});

it("a statechart with tla-ts but no node to run it is missing node", (ctx) => {
  const { util, doctor } = statechart(ctx, true);
  rmSync(join(util, "node"));
  const { output, status } = doctor("node");
  expect(status).toBe(1);
  expect(output).toContain(
    "\n  missing  node, which runs statechart's tla-ts (install Node.js 22.18 or later)\n\nIntegration:",
  );
});

it("a statechart.env whose last LEAN_SYSROOT is empty keeps the one before it", (ctx) => {
  const { share, herdr, updateNotes, report } = statechart(ctx, true);
  appendFileSync(join(share, "statechart.env"), "LEAN_SYSROOT=\n");
  mkdirSync(herdr);
  writeFileSync(
    join(herdr, "keys.json"),
    '{}\n{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent"},"terminal":{"alt-up":1}}',
  );
  mkdirSync(join(share, "herdr-app"));
  writeFileSync(
    join(share, "herdr-app/keys.json"),
    '{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent","alt-up":"up"}} []',
  );
  updateNotes(herdr, "## [2.1]\n## [2.01]\n", '{"last_run":"2.001"}');
  const { output } = report();
  expect(output).toContain("  hint  Herdr 2.1 in cached release notes (detected 2.001)");
  expect(output).toContain("ok  Herdr keys layout:bercail");
  expect(output).toContain(
    "Herdr key alt-up: not in layout:bercail (bercail: up)\n  conflict  Herdr key alt-up: the terminal",
  );
  expect(output).toContain("ok  statechart");
});

it("an installed hc older than Herdr's own resume warns, and never changes the status", (ctx) => {
  const { dir, tool, doctor } = doctorHost(ctx);
  for (const name of ["herdr-app", "git", "bd", "fzf", "pi"]) tool(name);
  tool("hc", "hc 0.1.22");
  const spaced = join(dir, "my hc/hc tool");
  mkdirSync(dirname(spaced));
  writeFileSync(spaced, '#!/bin/sh\necho "hc v0.1.21"\nexit 3\n', { mode: 0o777 });
  const warning = (output: string) =>
    output
      .split("\n")
      .filter((line) => line.includes("predates"))
      .join("\n");
  function ask(hc: string) {
    const { status, output } = doctor("node", { hc });
    return { status, warn: warning(output) };
  }
  const old = ask("");
  expect(old.warn).toBe(
    "  warning  installed hc 0.1.22 predates Herdr's own resume: desks come back after a reboot by themselves only on herdr-core 0.1.23 or newer (else bercail desk restore)",
  );
  const overridden = ask(spaced);
  expect(overridden.warn).toContain("installed hc 0.1.21 predates");
  tool("hc", "hc 0.1.23");
  const current = ask("");
  expect(current).toEqual({ status: old.status, warn: "" });
});
