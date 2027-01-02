import { execFileSync } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { expect, it } from "vite-plus/test";
import { bstack, configured, hasArgs, roleIs } from "./bstack_fixture.ts";
import { json, ROOT } from "./shell.ts";

const read = (path: string) => readFileSync(path, "utf8");
const astra = "openai/gpt-6.3-astra:high";
const fable = "claude-bridge/claude-fable-5-2:high";
const opus = "claude-bridge/claude-opus-5-5:high";
const bridge = "npm:pi-claude-bridge@0.13.4";
const templates = (home: string) => join(home, ".config/herdr-core/templates");

it("handoff stages bstack and autopilot run Pi on the lead and resume by its uuid", (ctx) => {
  const { dir, env, config, deploy, run, profile } = configured(ctx, "");
  config(`claude = "claude-bridge/claude-opus-5-5#high"
gpt = "openai/gpt-6.1-sol#high"
lead = "gpt"
`);
  deploy({ FAKE_PI_READY: "claude-bridge openai" });
  env.HANDOFF_BD_BIN = join(dir, "missing-bd");
  env.WORKTREE = join(dir, "wt");
  mkdirSync(env.WORKTREE);
  const spawn = 'cd "$WORKTREE"; "$ROOT/skills/handoff/scripts/handoff-spawn" --issue bc-1x --stage';
  const dry = '--worktree "$WORKTREE" --dry-run';
  const lead = JSON.parse(run(`${spawn} bstack ${dry}`).stdout);
  expect(lead.binary).toBe("pi");
  expect(lead.command).toContain("-p");
  hasArgs(lead.command, "--model", "openai/gpt-6.1-sol:high");
  hasArgs(lead.command, "-e", join(profile, "extensions/guard.ts"));
  expect(lead.command).not.toContain("BERCAIL_ROLE=autopilot");
  expect(lead.command.at(-1)).toMatch(/^Your job is beads issue bc-1x\./);
  const pilot = JSON.parse(run(`${spawn} autopilot ${dry}`).stdout);
  expect(pilot.command).toContain("BERCAIL_ROLE=autopilot");
  hasArgs(pilot.command, "--model", "openai/gpt-6.1-sol:high");
  appendFileSync(join(profile, "models"), "list_autopilot=provider/model:high other/id\n");
  const listed = JSON.parse(run(`${spawn} autopilot ${dry}`).stdout);
  expect(listed.model).toBe("provider/model:high");
  hasArgs(listed.command, "--model", listed.model);
  hasArgs(listed.command, "-e", join(profile, "extensions/guard.ts"));
  const explicit = JSON.parse(run(`${spawn} autopilot ${dry} --model explicit/id:low`).stdout);
  hasArgs(explicit.command, "--model", "explicit/id:low");
  expect(run(`${spawn} autopilot --branch x`, {}, 1).stderr).toMatch(/--target pr:N.*--existing-branch/);
  const uuid = "0199aaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const resumed = JSON.parse(run(`${spawn} bstack ${dry} --resume ${uuid}`).stdout);
  expect(resumed.resume).toBe(true);
  hasArgs(resumed.command, "--session-id", uuid);
  expect(run(`${spawn} bstack ${dry} --resume ses_9zX`, {}, 1).stderr).toMatch(/uuid/);
});

it("deploy renders /validate and removes the /ready an older release installed, with no alias", (ctx) => {
  const { profile, deploy } = configured(ctx, "claude-bridge");
  const prompts = join(profile, "prompts");
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, "ready.md"), "---\ndescription: old\n---\nGet the current work ready.\n");
  deploy();
  expect(statSync(join(prompts, "validate.md")).isFile()).toBe(true);
  expect(readdirSync(prompts)).not.toContain("ready.md");
});

it("a redeploy leaves a Pi file whose content did not change in place, with its time", (ctx) => {
  const { profile, deploy, stub } = configured(ctx, "claude-bridge");
  deploy();
  // Stock macOS mv has no GNU -T option.
  stub(
    "mv",
    `case "$1" in -*T*) echo "mv: illegal option -- T" >&2; exit 1;; esac
exec /bin/mv "$@"`,
  );
  const lead = join(profile, "lead.json");
  const guard = join(profile, "extensions/guard.ts");
  const fallback = join(profile, "extensions/fallback.ts");
  for (const file of [lead, guard, fallback]) {
    expect(lstatSync(file).isFile(), file).toBe(true);
    if (file === fallback) appendFileSync(file, "// changed\n");
    utimesSync(file, 1500, 1500);
  }
  deploy();
  const time = (file: string) => Math.floor(statSync(file).mtimeMs / 1000);
  expect(time(lead)).toBe(1500);
  expect(time(guard)).toBe(1500);
  expect(time(fallback)).not.toBe(1500);
  expect(read(fallback)).toBe(read(join(ROOT, "bstack/pi/extensions/fallback.ts")));
});

function checkRendered(profile: string) {
  const source = join(ROOT, "bstack/pi");
  for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === "UPSTREAM.md" || entry.name.endsWith(".d.mts")) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(source, path);
    const out = join(profile, file);
    if (file.endsWith(".md")) {
      expect(read(out), file).toBe(read(path).replaceAll("@pi_dir@", () => profile));
    } else {
      expect(readFileSync(out).equals(readFileSync(path)), file).toBe(true);
    }
  }
  for (const entry of readdirSync(profile, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const text = read(path);
    expect(text.replaceAll(profile, ""), path).not.toMatch(/@[a-z_]*@/);
    if (entry.parentPath === join(profile, "prompts") && entry.name.endsWith(".md")) {
      expect(text.split("\n")[0], path).toBe("---");
      expect(text, path).not.toMatch(/!`|^agent:/m);
    }
  }
  expect(read(join(profile, "agents/bstack-pr-review.md")).split("\n")[0]).not.toBe("---");
  expect(statSync(join(profile, "agents/bstack-headless.md")).isFile()).toBe(true);
  accessSync(join(profile, "op-shim/op"), constants.X_OK);
}

function checkLaunchers(profile: string) {
  const review: string[] = json(join(profile, "review.json"));
  expect(review.slice(0, 3)).toEqual(["pi", "--model", astra]);
  hasArgs(review, "-e", join(profile, "extensions/review.ts"));
  hasArgs(review, "--tools", "read,grep,find,ls");
  hasArgs(review, "--append-system-prompt", join(profile, "agents/bstack-pr-review.md"));
  expect(review).not.toContain("--skill");
  expect(review).not.toContain(join(profile, "extensions/guard.ts"));
  expect(review).not.toContain(join(profile, "extensions/pi-emphasis/index.ts"));
  expect(review).toContain("--no-approve");
  expect(review).toContain("--no-extensions");

  const reader: string[] = json(join(profile, "web-reader.json"));
  expect(reader.slice(0, 3)).toEqual(["pi", "--model", "openai/gpt-6.3-astra:low"]);
  hasArgs(
    reader,
    "-e",
    join(profile, "extensions/fallback.ts"),
    "-e",
    join(profile, "extensions/guard.ts"),
    "-e",
    join(profile, "extensions/web-fetch.ts"),
    "-e",
    join(profile, "extensions/web-reader.ts"),
    "--tools",
    "web_search,web_fetch,answer",
  );
  hasArgs(reader, "--system-prompt", join(profile, "agents/bstack-web-reader.md"), "--append-system-prompt", "");
  expect(reader).toEqual(
    expect.arrayContaining([
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-approve",
      "--no-session",
    ]),
  );

  const lead: string[] = json(join(profile, "lead.json"));
  expect(lead.slice(0, 3)).toEqual(["pi", "--model", astra]);
  hasArgs(lead, "-e", bridge);
  hasArgs(
    lead,
    "-e",
    join(profile, "extensions/fallback.ts"),
    "-e",
    join(profile, "extensions/web-search.ts"),
    "-e",
    join(profile, "extensions/guard.ts"),
  );
  hasArgs(lead, "-e", join(profile, "extensions/pi-emphasis/index.ts"));
  hasArgs(lead, "--prompt-template", join(profile, "prompts"));
  hasArgs(lead, "--append-system-prompt", join(profile, "instructions.md"));
  expect(lead).toContain("--no-extensions");
  expect(lead).toContain("--skill");
  expect(lead).not.toContain("env");
  expect(existsSync(join(profile, "fallback"))).toBe(false);
}

it("deploy installs the bridge and renders the Pi profile and the roles bercail sibling starts, preserving unrelated settings", (ctx) => {
  const { profile, agent, home, deploy } = configured(ctx, "claude-bridge openai xai opencode-go");
  mkdirSync(agent, { recursive: true });
  const settings = join(agent, "settings.json");
  const auth = join(agent, "auth.json");
  writeFileSync(settings, '{"defaultModel":"mine"}\n');
  writeFileSync(auth, '{"token":"secret"}\n');
  deploy({ FAKE_NEW_MODELS: "opencode-go/deepseek-v4.1-flash" });
  checkRendered(profile);
  checkLaunchers(profile);
  roleIs(profile, "bstack-builder", astra);
  roleIs(profile, "bstack-judge", astra);
  roleIs(profile, "bstack-autopilot", astra);
  roleIs(profile, "bstack-builder-deepseek", "opencode-go/deepseek-v4.1-flash:high");
  const launchers = json(join(profile, "roles.json"));
  for (const argv of [json(join(profile, "lead.json")), ...Object.values(launchers)]) {
    expect(argv).not.toContain(join(profile, "extensions/pi-unicode-charts/src/index.ts"));
  }
  hasArgs(launchers["bstack-builder-deepseek"], "-e", join(profile, "extensions/fallback.ts"));
  expect(launchers).not.toHaveProperty("bstack-builder-gpt");
  expect(launchers).not.toHaveProperty("bstack-builder-fable");
  expect(launchers).not.toHaveProperty("bstack-judge-fable");
  roleIs(profile, "bstack-judge-sol", "openai/gpt-6.1-sol:high");
  roleIs(profile, "bstack-judge-claude", opus);
  expect(existsSync(templates(home))).toBe(false);
  expect(json(settings).defaultModel).toBe("mine");
  expect(json(settings).packages).toEqual([bridge]);
  expect(read(auth)).toBe('{"token":"secret"}\n');
  expect(read(join(profile, "models"))).toBe(`claude=claude-bridge/claude-opus-5-5#high
fable=claude-bridge/claude-fable-5-2#high
gpt=openai/gpt-6.3-astra#high
opencode=opencode-go/deepseek-v4.1-flash
sonnet=claude-bridge/claude-sonnet-5-5
glm=opencode-go/glm-5.4
`);

  // Without GPT, the lead and builder use Pi's default. The judge and reviewer take Fable.
  const old = join(profile, "extensions/bercail-guard");
  mkdirSync(old);
  writeFileSync(join(old, "index.ts"), "old guard\n");
  deploy({ FAKE_PI_READY: "claude-bridge" });
  expect(existsSync(old)).toBe(false);
  const roles = join(profile, "roles.json");
  expect(json(join(profile, "lead.json"))).not.toContain("--model");
  expect(json(roles)["bstack-builder"]).not.toContain("--model");
  expect(json(join(profile, "web-reader.json")).slice(0, 3)).toEqual([
    "pi",
    "--model",
    "opencode-go/deepseek-v4.1-flash:low",
  ]);
  roleIs(profile, "bstack-judge", fable);
  expect(json(join(profile, "review.json")).slice(0, 3)).toEqual(["pi", "--model", fable]);
  expect(json(roles)).not.toHaveProperty("bstack-judge-sol");
  deploy({ FAKE_PI_READY: "openai" });
  for (const name of ["bstack-builder-fable", "bstack-judge-fable", "bstack-judge-claude"]) {
    expect(json(roles)).not.toHaveProperty(name);
  }
});

it("an update removes the herdr-core templates older releases rendered, and keeps the person's bstack templates", (ctx) => {
  const { home, profile, deploy } = configured(ctx);
  const folder = templates(home);
  mkdirSync(folder, { recursive: true });
  for (const name of [
    "bstack-builder",
    "bstack-judge",
    "bstack-autopilot",
    "bstack-builder-fable",
    "bstack-builder-gpt",
    "bstack-judge-fable",
    "bstack-council-claude",
    "bstack-council-gpt",
    "bstack-council-grok",
  ]) {
    writeFileSync(
      join(folder, `${name}.md`),
      `---\nname: ${name}\ndescription: x (managed by bercail (bstack))\n---\n`,
    );
  }
  const mine =
    "---\nname: bstack-my-review\ndescription: My reviewer\n---\nKeep the managed by bercail (bstack) line.\n";
  writeFileSync(join(folder, "bstack-my-review.md"), mine);
  deploy();
  expect(readdirSync(folder)).toEqual(["bstack-my-review.md"]);
  expect(read(join(folder, "bstack-my-review.md"))).toBe(mine);
  for (const name of Object.keys(json(join(profile, "roles.json")))) expect(name).not.toMatch(/^bstack-council/);
});

it("the optional builder takes the newest plain Go Flash with the configured effort, or leaves the normal builder", (ctx) => {
  const { config, profile, deploy } = configured(ctx, "openai opencode-go");
  config('effort = "medium"\n');
  const plain = "opencode-go/deepseek-v4.10-flash opencode-go/deepseek-v4.9-flash";
  const variants = `opencode-go/deepseek-v5-flash-fast opencode-go/deepseek-v6-flash-free
    opencode-go/deepseek-v7-pro opencode/deepseek-v8-flash`;
  deploy({ FAKE_NEW_MODELS: `${plain} ${variants}` });
  roleIs(profile, "bstack-builder-deepseek", "opencode-go/deepseek-v4.10-flash:medium");
  for (const unavailable of [
    { FAKE_NEW_MODELS: plain, FAKE_PI_READY: "openai" },
    { FAKE_NEW_MODELS: variants },
    { FAKE_NEW_MODELS: "" },
  ]) {
    deploy(unavailable);
    expect(json(join(profile, "roles.json"))).not.toHaveProperty("bstack-builder-deepseek");
    roleIs(profile, "bstack-builder", "openai/gpt-6.3-astra:medium");
  }
});

it("publishes independent desk and Shep lists without changing the plain Pi lead command", (ctx) => {
  const { config, profile, deploy } = configured(ctx, "claude-bridge openai");
  config(`[models]
lead = ["opus", "astra"]
autopilot = ["sol"]
shep = ["astra"]
discuss = ["opus"]
background = ["sol", "opus"]`);
  deploy();
  const sol = "openai/gpt-6.1-sol:high";
  expect(json(join(profile, "lead.json")).slice(0, 3)).toEqual(["pi", "--model", opus]);
  roleIs(profile, "bstack-autopilot", sol);
  const lines = read(join(profile, "models")).split("\n");
  expect(lines).toContain(`list_lead=${opus} ${astra}`);
  expect(lines).toContain(`list_autopilot=${sol}`);
  expect(lines).toContain(`list_shep=${astra}`);
  expect(lines).toContain(`list_discuss=${opus}`);
  expect(lines).toContain(`list_background=${sol} ${opus}`);
});

it("lists start on their first pin and pass the whole chain in one environment entry", (ctx) => {
  const { config, profile, deploy, env } = configured(ctx, "claude-bridge openai xai");
  env.FAKE_NEW_MODELS = `openai/gpt-6-luna claude-bridge/claude-haiku-5-2 opencode-go/glm-5.10
    opencode-go/deepseek-v4.10-flash opencode-go/deepseek-v5-flash-free other/org/model`;
  config(`[models]
builder = ["opus", "other/org/model", "xai/grok-plain"]
builder_small = ["deepseek-flash", "terra"]
judge = ["sol", "glm"]
web_reader = ["luna", "haiku"]`);
  deploy();
  const roles = json(join(profile, "roles.json"));
  const sol = "openai/gpt-6.1-sol:high";
  const check = (role: string, first: string, ...rest: string[]) => {
    hasArgs(roles[role], `BERCAIL_MODEL_LIST=${[first, ...rest].join(" ")}`, "bercail", "scratch", "run");
    hasArgs(roles[role], "pi", "--model", first);
  };
  check("bstack-builder", opus, "other/org/model:high", "xai/grok-plain");
  check("bstack-builder-deepseek", "opencode-go/deepseek-v4.10-flash:high", "openai/gpt-6.1-terra:high");
  check("bstack-judge", sol, "opencode-go/glm-5.10:high");
  expect(roles).not.toHaveProperty("bstack-judge-sol");
  expect(roles).not.toHaveProperty("bstack-judge-claude");
  const reader = json(join(profile, "web-reader.json"));
  const low = "openai/gpt-6-luna:low";
  hasArgs(reader, "env", `BERCAIL_MODEL_LIST=${low} claude-bridge/claude-haiku-5-2:low`, "pi", "--model", low);
  expect(json(join(profile, "review.json")).slice(0, 3)).toEqual(["pi", "--model", astra]);
});

it("a pinned builder is independent of the GPT and Fable pins and optional builder", (ctx) => {
  const { config, env, profile, deploy } = configured(ctx, "claude-bridge openai opencode-go");
  const build = 'build = "claude"\n';
  config(build);
  deploy();
  expect(json(join(profile, "roles.json"))).not.toHaveProperty("bstack-builder-gpt");
  expect(json(join(profile, "roles.json"))).not.toHaveProperty("bstack-judge-fable");
  roleIs(profile, "bstack-builder", opus);
  roleIs(profile, "bstack-judge", astra);
  env.FAKE_NEW_MODELS = "opencode-go/deepseek-v4-flash";
  const noTrialJudge = () => {
    const roles = json(join(profile, "roles.json"));
    expect(roles).not.toHaveProperty("bstack-builder-gpt");
    expect(roles).not.toHaveProperty("bstack-judge-fable");
    roleIs(profile, "bstack-builder-deepseek", "opencode-go/deepseek-v4-flash:high");
    roleIs(profile, "bstack-builder", opus);
  };
  for (const pin of [
    'gpt = "openai/gpt-6.1-astra"',
    'gpt = "claude-bridge/claude-fable-5-2"',
    'fable = "openai/gpt-6.3-astra"',
  ]) {
    config(`${build}${pin}\n`);
    deploy();
    noTrialJudge();
  }
  config(build);
  deploy();
  noTrialJudge();
  deploy({ FAKE_PI_READY: "claude-bridge opencode-go" });
  noTrialJudge();
});

it("Pi deploy leaves a template without the marker alone", (ctx) => {
  const { home, deploy } = configured(ctx, "claude-bridge");
  const folder = templates(home);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "bstack-builder.md");
  writeFileSync(file, "my own builder\n");
  deploy();
  expect(read(file)).toBe("my own builder\n");
});

it("every bstack role and the lead start Pi with the deployed profile on a private scratch directory", (ctx) => {
  const { dir, home, env, profile, stub, deploy, resolve } = configured(
    ctx,
    "claude-bridge openai opencode-go",
    "basename",
    "flock",
    "sleep",
    ...(process.platform === "linux" ? ["setsid"] : []),
  );
  env.FAKE_NEW_MODELS = "opencode-go/deepseek-v4.1-flash";
  deploy();
  stub("bercail", 'exec "$ROOT/bin/bercail" "$@"');
  env.ANTHROPIC_API_KEY = "secret";
  env.ANTHROPIC_BASE_URL = "https://wrong";
  env.ANTHROPIC_AUTH_TOKEN = "secret";

  const roles: Record<string, string[]> = json(join(profile, "roles.json"));
  expect(Object.keys(roles).sort()).toEqual([
    "bstack-autopilot",
    "bstack-builder",
    "bstack-builder-deepseek",
    "bstack-judge",
    "bstack-judge-claude",
    "bstack-judge-sol",
  ]);
  const lead = ["bercail", "scratch", "run", "--", join(ROOT, "bin/bercail-desk-agent")];
  for (const [name, [command, ...args]] of Object.entries({ ...roles, lead })) {
    const log = join(dir, `pi-launch-${name}`);
    execFileSync(command, args, { cwd: dir, env: { ...env, FAKE_PI_LAUNCH_LOG: log }, timeout: 120_000 });
    const envLines = read(`${log}.env`).split("\n");
    const value = (key: string) => envLines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
    const scratch = value("TMPDIR") ?? "";
    expect(dirname(scratch), name).toBe(env.BERCAIL_SCRATCH_ROOT);
    expect(existsSync(scratch), `${name} left its scratch directory`).toBe(false);
    const proof = /^bstack-(builder|judge)/.test(name);
    const root = proof ? scratch : env.BERCAIL_SCRATCH_ROOT;
    const tmp = proof ? join(scratch, "tmp") : env.BERCAIL_TMP_ROOT;
    expect(value("BERCAIL_SCRATCH_ROOT"), `${name} scratch root`).toBe(root);
    expect(value("BERCAIL_TMP_ROOT"), `${name} temp sweep root`).toBe(tmp);
    expect(
      envLines.some((line) => line.startsWith("ANTHROPIC_")),
      name,
    ).toBe(false);

    const argv = read(log).split("\n");
    hasArgs(argv, "-e", bridge);
    hasArgs(
      argv,
      "-e",
      join(profile, "extensions/fallback.ts"),
      "-e",
      join(profile, "extensions/web-search.ts"),
      "-e",
      join(profile, "extensions/guard.ts"),
    );
    hasArgs(argv, "-e", join(profile, "extensions/pi-emphasis/index.ts"));
    hasArgs(argv, "-e", join(profile, "extensions/actor.ts"));
    hasArgs(argv, "-e", join(profile, "extensions/web-fetch.ts"));
    hasArgs(argv, "--prompt-template", join(profile, "prompts"));
    hasArgs(argv, "--append-system-prompt", join(profile, "instructions.md"));
    hasArgs(argv, "--skill", join(home, ".agents/skills/bstack"));
  }
  expect(resolve().claude, "Claude auth probe also sanitizes env").toBe("claude-bridge/claude-opus-5-5#high");
});

it("a builder or judge without a scratch lease refuses to start Pi on inherited roots", (ctx) => {
  const { dir, run, stub } = bstack(ctx);
  stub("flock", "exit 1");
  for (const name of ["builder", "judge"]) {
    const log = join(dir, `lease-${name}`);
    run('"$ROOT/bin/bercail" scratch run -- pi', { BERCAIL_ROLE: name, FAKE_PI_LAUNCH_LOG: log }, 1);
    expect(existsSync(log), `${name} ran Pi without a lease`).toBe(false);
  }
});

it("git in a role's Pi opens no editor: a commit with no -m returns at once", (ctx) => {
  const scratchTools = process.platform === "linux" ? ["flock", "setsid"] : [];
  const { dir, env, run, stub } = bstack(ctx, "git", "true", ...scratchTools);
  stub("bercail", 'exec "$ROOT/bin/bercail" "$@"');
  run("deploy_bstack");
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  env.BATS_TEST_TMPDIR = dir;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ALLOW_PROTOCOL = "file";
  run(`source "$ROOT/tests/test_helper.bash"
    cd "$BATS_TEST_TMPDIR"
    pi_runs_git_editors
    cat >>"$FAKE_BIN/pi" <<'SH'
[[ $? == 0 && -d "$TMPDIR" ]] || exit 1
printf '%s' "$TMPDIR" >"$BATS_TEST_TMPDIR/seen"
SH
    mapfile -t argv < <(jq -r '.["bstack-builder"][]' "$BSTACK_PI_DIR/roles.json")
    out="$(GIT_MERGE_AUTOEDIT=yes "\${argv[@]}")"
    no_git_editor_opened "$out"`);
  if (process.platform === "linux") {
    expect(dirname(read(join(dir, "seen")))).toBe(env.BERCAIL_SCRATCH_ROOT);
    expect(readdirSync(env.BERCAIL_SCRATCH_ROOT!)).toEqual([]);
  }
});

it("a role starts through ~/.local/bin/bercail, or the bercail on PATH when bercail is packaged", (ctx) => {
  const { home, run } = bstack(ctx);
  const local = join(home, ".local/bin/bercail");
  mkdirSync(dirname(local), { recursive: true });
  writeFileSync(local, "#!/bin/sh\n", { mode: 0o755 });
  const judge = () => json(join(home, ".local/share/bercail/pi/roles.json"))["bstack-judge"];
  run("deploy_bstack");
  hasArgs(judge(), "BERCAIL_ROLE=judge", "BERCAIL_SIBLING=1", local, "scratch", "run", "--", "pi");
  run("deploy_bstack", { BERCAIL_PACKAGED: "1" });
  hasArgs(judge(), "BERCAIL_ROLE=judge", "BERCAIL_SIBLING=1", "bercail", "scratch", "run", "--", "pi");
});
