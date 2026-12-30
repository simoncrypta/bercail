import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { bstack, configured, roleIs } from "./bstack_fixture.ts";
import { json, ROOT, writeJson } from "./shell.ts";

const read = (path: string) => readFileSync(path, "utf8");
const shipped = join(ROOT, "bstack/pi-models.json");
const astra = "gpt-6.3-astra";

it("deploy makes Pi compact each claude-bridge model before Claude Code refuses the prompt", (ctx) => {
  const { agent, deploy } = configured(ctx, "claude-bridge");
  mkdirSync(agent, { recursive: true });
  const settings = join(agent, "settings.json");
  const overrides = {
    "claude-bridge/claude-opus-5": { keepRecentTokens: 30000 },
    "claude-bridge/claude-opus-5-5": { reserveTokens: 750000 },
    "xai/grok-4.7": { reserveTokens: 1000 },
  };
  writeJson(settings, { defaultModel: "mine", compaction: { enabled: true, modelOverrides: overrides } });
  deploy();
  const result = json(settings);
  expect(result.defaultModel).toBe("mine");
  expect(result.compaction).toEqual({
    enabled: true,
    modelOverrides: {
      ...overrides,
      "claude-bridge/claude-opus-4-8": { reserveTokens: 40000 },
      "claude-bridge/claude-opus-4-5-20251101": { reserveTokens: 40000 },
      "claude-bridge/claude-opus-5": { keepRecentTokens: 30000, reserveTokens: 40000 },
      "claude-bridge/claude-sonnet-5-5": { reserveTokens: 40000 },
      "claude-bridge/claude-fable-5-1": { reserveTokens: 40000 },
      "claude-bridge/claude-fable-5-2": { reserveTokens: 40000 },
    },
  });

  const invalid = '["not", "settings"]\n';
  writeFileSync(settings, invalid);
  expect(deploy().stderr).toMatch(/settings\.json.*not.*JSON object.*compaction\.modelOverrides.*reserveTokens.*40000/);
  expect(read(settings)).toBe(invalid);
});

it("deploy leaves a settings.json with two JSON values as it is, and says so", (ctx) => {
  const { agent, pi, deploy } = configured(ctx, "claude-bridge");
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(pi, "bridge-installed"), "");
  const settings = join(agent, "settings.json");
  const mine = '{"packages":["npm:pi-claude-bridge@0.13.4"]} ["more"]\n';
  writeFileSync(settings, mine);
  expect(deploy().stderr).toMatch(/settings\.json.*not.*JSON object.*compaction\.modelOverrides/);
  expect(read(settings)).toBe(mine);
});

it("update adds gpt-6.3-astra to Pi's models.json beside the person's models, so the judge and review-pr take it", (ctx) => {
  const { agent, profile, deploy } = configured(ctx);
  mkdirSync(agent, { recursive: true });
  const models = join(agent, "models.json");
  const ollama = { baseUrl: "http://localhost:11434/v1", models: [{ id: "qwen" }] };
  const modelOverrides = { "gpt-6.2-astra": { name: "mine" } };
  writeJson(models, { providers: { ollama, openai: { modelOverrides } } });
  deploy();
  const { stdout } = deploy();
  const model = json(shipped).providers.openai.models.find((m: { id: string }) => m.id === astra);
  expect(json(models)).toEqual({ providers: { ollama, openai: { modelOverrides, models: [model] } } });
  expect(model.contextWindow).toBe(272000);
  expect(model.maxTokens).toBe(128000);
  expect(model.reasoning).toBe(true);
  expect(model.thinkingLevelMap).toEqual({
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  });
  expect(model).not.toHaveProperty("baseUrl");
  expect(model).not.toHaveProperty("api");
  expect(read(join(profile, "models")).split("\n")).toContain(`gpt=openai/${astra}#high`);
  roleIs(profile, "bstack-judge", `openai/${astra}:high`);
  expect(json(join(profile, "review.json")).slice(0, 3)).toEqual(["pi", "--model", `openai/${astra}:high`]);
  expect(stdout).toContain(`build=openai/${astra}#high`);
});

it("update drops its gpt-6.3-astra once Pi's catalog lists it, and never touches the person's", (ctx) => {
  const { home, agent, deploy } = configured(ctx);
  const models = join(agent, "models.json");
  const store = join(agent, "models-store.json");
  deploy();
  expect(json(models).providers.openai.models[0].id).toBe(astra);
  writeJson(store, { openai: { models: [{ id: "gpt-6.2-astra" }, { id: astra }] } });
  deploy();
  expect(existsSync(models)).toBe(false);

  const mine = '{"providers":{"openai":{"models":[{"id":"gpt-6.3-astra","contextWindow":1050000}]}}}\n';
  writeFileSync(models, mine);
  deploy();
  expect(read(models)).toBe(mine);
  unlinkSync(store);
  deploy();
  expect(read(models)).toBe(mine);

  const target = join(home, "dotfiles-models.json");
  writeFileSync(target, "{}\n");
  unlinkSync(models);
  symlinkSync(target, models);
  expect(deploy().stderr).toMatch(/models\.json.*link.*not change/);
  expect(readlinkSync(models)).toBe(target);
  expect(read(target)).toBe("{}\n");
  unlinkSync(models);

  const invalid = '["not", "models"]\n';
  writeFileSync(models, invalid);
  expect(deploy().stderr).toMatch(/models\.json.*not.*JSON object/);
  expect(read(models)).toBe(invalid);
});

it("deploy through a Pi folder alias keeps both files' digits, other keys and mode", (ctx) => {
  const { home, pi, deploy, run } = configured(ctx, "claude-bridge", "ln");
  // Only the target has an undecodable name. Let the kernel follow hop/.., not path.join.
  run(String.raw`root="$HOME/"$'real\xff'
    mkdir -p "$root/nested" "$root/agent" "$HOME/.pi"
    ln -s "$root/nested" "$HOME/hop"`);
  const alias = `${home}/hop/../agent`;
  // Leave space for a short temporary sibling, but not a UUID.
  const padded = alias + "/.".repeat((4060 - Buffer.byteLength(alias)) / 2);
  const models = `${alias}/models.json`;
  const settings = `${alias}/settings.json`;
  const digits = '"cost":1.0,"big":12345678901234567890123';
  writeFileSync(models, `{"providers":{"openai":{"apiKey":"mine",${digits}}}}\n`);
  writeFileSync(settings, `{${digits},"packages":["npm:pi-claude-bridge@0.13.4"]}\n`);
  writeFileSync(join(pi, "bridge-installed"), "");
  for (const file of [models, settings]) chmodSync(file, 0o600);
  deploy({ PI_CODING_AGENT_DIR: padded });
  const openai = json(models).providers.openai;
  expect(openai.apiKey).toBe("mine");
  expect(openai.models?.[0]?.id).toBe(astra);
  expect(Object.keys(json(settings).compaction?.modelOverrides ?? {})).toHaveLength(7);
  expect(readdirSync(alias).filter((name) => name.startsWith("."))).toEqual([]);
  for (const file of [models, settings]) {
    expect(read(file)).toMatch(/"cost":\s*1\.0,/);
    expect(read(file)).toMatch(/"big":\s*12345678901234567890123\b/);
    expect(statSync(file).mode & 0o7777).toBe(0o600);
  }
});

it("deploy reserves for a bridge model Pi lists with no columns, on the first line, under a UTF-8 name", (ctx) => {
  const { agent, deploy } = configured(ctx, "claude-bridge");
  deploy({ FAKE_PI_FIRST_ROW: "claude-bridge claude-café" });
  const overrides = json(join(agent, "settings.json")).compaction.modelOverrides;
  expect(overrides["claude-bridge/claude-café"]?.reserveTokens).toBe(40000);
  expect(Object.keys(overrides)).toHaveLength(8);
});

it("deploy still writes Pi's models.json when cmp cannot compare it", (ctx) => {
  const { home, agent, deploy, stub } = configured(ctx, "claude-bridge");
  mkdirSync(agent, { recursive: true });
  const models = join(agent, "models.json");
  writeJson(models, { mine: true });
  stub("cmp", 'printf "%s\\n" "$@" >>"$HOME/cmp-args"; exit 2');
  deploy();
  expect(read(join(home, "cmp-args")).split("\n")).toContain(models);
  const result = json(models);
  expect(result.mine).toBe(true);
  expect(result.providers?.openai?.models?.[0]?.id).toBe(astra);
});

it("deploy writes Pi's files with no TMPDIR and a TMP that names no folder", (ctx) => {
  const { agent, dir, env, deploy, stub } = configured(ctx, "claude-bridge");
  // Only mktemp gets its private default. Node must see the missing TMP.
  stub("mktemp", 'TMPDIR="${TMPDIR:-$PRIVATE_TMP}" exec "$FAKE_BIN/../tools/mktemp" "$@"');
  deploy({ TMPDIR: undefined, TMP: join(dir, "missing"), PRIVATE_TMP: env.TMPDIR });
  const models = json(join(agent, "models.json")).providers.openai.models;
  expect(models).toContainEqual(expect.objectContaining({ id: astra }));
  const overrides = json(join(agent, "settings.json")).compaction?.modelOverrides;
  expect(Object.keys(overrides ?? {})).toHaveLength(7);
});

it("a dry-run deploy says what Pi's models.json and settings.json would get, and changes neither", (ctx) => {
  const { agent, pi, run } = configured(ctx, "claude-bridge");
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(pi, "bridge-installed"), "");
  const models = join(agent, "models.json");
  const preview = () => run("DRY_RUN=1 deploy_bstack").stdout;
  const install = preview();
  const first = install.indexOf(`install: ${models}`);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(install.indexOf(`install: ${agent}/settings.json`)).toBeGreaterThan(first);
  expect(readdirSync(agent)).toEqual([]);

  copyFileSync(shipped, models);
  writeJson(join(agent, "models-store.json"), { openai: { models: [{ id: astra }] } });
  const lines = preview().split("\n");
  const remove = lines.findIndex((line) => line.includes(`remove: ${models}`));
  expect(lines[remove]).toContain(`remove: ${models} (Pi's catalog lists its models)`);
  expect(lines[remove + 1]).toContain(`[dry-run] rm -f ${models}`);
  expect(read(models)).toBe(read(shipped));
});

const defaults = {
  "app.message.dequeue": "alt+q",
  "app.models.reorderUp": "shift+up",
  "app.models.reorderDown": "shift+down",
};

it("deploy moves the Pi keys the layout's Alt+Up/Down take into a fresh keybindings.json", (ctx) => {
  const { agent, deploy } = configured(ctx, "claude-bridge");
  const keys = join(agent, "keybindings.json");
  deploy();
  expect(json(keys)).toEqual(defaults);
  expect(deploy().stdout).toContain(`unchanged: ${keys}`);
});

it("deploy adds bercail's Pi keys beside the person's other Pi bindings", (ctx) => {
  const { agent, deploy } = configured(ctx, "claude-bridge");
  mkdirSync(agent, { recursive: true });
  const keys = join(agent, "keybindings.json");
  const mine = { "app.session.new": "ctrl+shift+n", "tui.altScreen.pageUp": [] };
  writeJson(keys, mine);
  deploy();
  expect(json(keys)).toEqual({ ...mine, ...defaults });

  for (const invalid of ['["not", "keys"]\n', "{} []\n"]) {
    writeFileSync(keys, invalid);
    expect(deploy().stderr).toMatch(/keybindings\.json.*not.*JSON object.*Pi keys.*by hand/);
    expect(read(keys)).toBe(invalid);
  }
});

it("deploy keeps the Pi keys the person set, says so, and uninstall leaves them", (ctx) => {
  const { agent, deploy, run } = configured(ctx, "");
  const login = { FAKE_PI_READY: "claude-bridge" };
  mkdirSync(agent, { recursive: true });
  const keys = join(agent, "keybindings.json");
  const mine = { "app.message.dequeue": ["ctrl+shift+u"], "app.models.reorderUp": "ctrl+k" };
  writeJson(keys, mine);
  const { stdout } = deploy(login);
  expect(json(keys)).toEqual({ ...mine, "app.models.reorderDown": "shift+down" });
  expect(stdout).toMatch(/keep.*app\.message\.dequeue = \["ctrl\+shift\+u"\]/);
  expect(stdout).toMatch(/keep.*app\.models\.reorderUp = "ctrl\+k"/);

  // Even a default belongs to the person if bercail never added it.
  const theirs = { ...mine, "app.message.dequeue": "alt+q" };
  writeJson(keys, theirs);
  expect(deploy(login).stdout).toMatch(/keep.*app\.message\.dequeue = "alt\+q"/);
  run("remove_bstack");
  expect(json(keys)).toEqual(theirs);
});

it("a Pi keys preview reports the merge but writes neither the keys nor their record", (ctx) => {
  const { agent, env, run } = bstack(ctx);
  mkdirSync(agent, { recursive: true });
  const keys = join(agent, "keybindings.json");
  const record = join(env.XDG_STATE_HOME!, "bercail/pi-keybindings.json");
  const mine = '{"app.message.dequeue":"alt+q"}\n';
  writeFileSync(keys, mine);
  const { stdout } = run("run_compiled bstack pi-keys --dry-run");
  expect(stdout.split("\n").some((line) => line.includes("[dry-run] cp ") && line.endsWith(` -> ${keys}`))).toBe(true);
  expect(stdout).not.toContain(record);
  expect(stdout).toMatch(/keep.*app\.message\.dequeue = "alt\+q"/);
  expect(read(keys)).toBe(mine);
  expect(existsSync(record)).toBe(false);
});

it("Pi keys update only recorded defaults and keep the logical path for uninstall", (ctx) => {
  const { home, env, run } = bstack(ctx);
  const keys = join(home, "link/agent/keybindings.json");
  const record = join(env.XDG_STATE_HOME!, "bercail/pi-keybindings.json");
  mkdirSync(join(home, "real/agent"), { recursive: true });
  symlinkSync("real", join(home, "link"));
  mkdirSync(dirname(record), { recursive: true });
  const mine = { "app.models.reorderUp": [], "app.models.reorderDown": "shift+down" };
  writeJson(keys, { "app.message.dequeue": "alt+d", ...mine });
  const { dev, ino } = statSync(dirname(keys), { bigint: true });
  const parent = `${dev}:${ino}`;
  const prior = { "app.message.dequeue": "alt+d", "app.models.reorderUp": "ctrl+u" };
  writeJson(record, { [keys]: { created: true, parent, keys: prior } });
  run('cd "$HOME/link" && PI_CODING_AGENT_DIR=agent run_compiled bstack pi-keys');
  expect(json(record)).toEqual({ [keys]: { created: true, parent, keys: { "app.message.dequeue": "alt+q" } } });
  expect(json(keys)["app.message.dequeue"]).toBe("alt+q");
  run("remove_bstack");
  expect(json(keys)).toEqual(mine);
});

it("Pi keys still install and report kept bindings when the record folder is a file", (ctx) => {
  const { home, agent, run } = bstack(ctx);
  mkdirSync(agent, { recursive: true });
  const keys = join(agent, "keybindings.json");
  const state = join(home, "not-a-folder");
  writeJson(keys, { "app.message.dequeue": "alt+w" });
  writeFileSync(state, "mine");
  const { stdout, stderr } = run("run_compiled bstack pi-keys", { XDG_STATE_HOME: state });
  expect(stderr).toContain(state);
  expect(stdout).toMatch(/keep.*app\.message\.dequeue = "alt\+w"/);
  expect(json(keys)).toEqual({ ...defaults, "app.message.dequeue": "alt+w" });
  expect(read(state)).toBe("mine");
});

it("Pi keys tolerate an interrupted record read but not an interrupted bindings read", (ctx) => {
  const { agent, home, env, run, stub } = bstack(ctx);
  const keys = join(agent, "keybindings.json");
  const record = join(env.XDG_STATE_HOME!, "bercail/pi-keybindings.json");
  mkdirSync(agent, { recursive: true });
  mkdirSync(dirname(record), { recursive: true });
  const mine = '{"app.message.dequeue":"alt+w"}\n';
  writeFileSync(keys, mine);
  writeFileSync(record, "{}\n");
  stub(
    "jq",
    `for arg; do
  if [ "$arg" = "$INTERRUPT_READ" ]; then
    printf '%s\\n' "$arg" >>"$HOME/interrupted"
    kill -TERM "$$"
  fi
done
exec "$FAKE_BIN/../tools/jq" "$@"`,
  );
  const command = "run_compiled bstack pi-keys";
  const { stderr } = run(command, { INTERRUPT_READ: keys }, 1);
  expect(stderr).toMatch(/Pi keys.*by hand/);
  expect(read(keys)).toBe(mine);
  expect(read(record)).toBe("{}\n");
  const { stdout } = run(command, { INTERRUPT_READ: record });
  expect(read(join(home, "interrupted")).split("\n")).toEqual(expect.arrayContaining([keys, record]));
  expect(stdout).toMatch(/keep.*app\.message\.dequeue = "alt\+w"/);
  expect(json(keys)["app.models.reorderUp"]).toBe("shift+up");
});
