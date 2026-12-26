// bercail bstack status (src/commands/bstack.ts), in process on stand-ins for
// pi and claude in a throwaway HOME: each prints a canned answer and logs its
// argv. The expected text is what lib/bstack.sh's status printed.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { TestConsole } from "effect/testing";
import { BRIDGE } from "../src/bstack.ts";
import { Env } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

const posixOnly = it.skipIf(process.platform === "win32");
const CATALOG = `provider model context max-out thinking images
claude-bridge claude-opus-5-9 1M 128K yes yes
claude-bridge claude-opus-5-11 1M 128K yes yes
claude-bridge claude-opus-6-20270101 1M 128K yes yes
claude-bridge claude-sonnet-5-5 1M 128K yes yes
claude-bridge claude-fable-5-2 1M 128K yes yes
openai gpt-6.9-astra 272K 128K yes yes
openai gpt-6.10-astra 272K 128K yes yes
openai gpt-7-astra-fast 272K 128K yes yes
openai gpt-7-sol 272K 128K yes yes
openai-codex gpt-6.1 272K 128K no yes
`;
const LIMITS =
  "  on a plan limit: desks Astra > Opus > [bstack] opencode, Shep Opus > opencode, background Shep Astra > opencode, the judge Sol > Sonnet > GLM; all limited: wait for the first reset";
const PAIR =
  "warning: GPT-only needs a GPT Astra and a GPT Sol on one logged-in OpenAI provider; check /login and pi --offline --list-models, then run bercail reconfigure";

let home: string;
let bin: string;
const script = (name: string, body: string) =>
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >>"$0.argv"\n${body}\n`, { mode: 0o755 });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bstack-status-"));
  bin = join(home, "bin");
  for (const dir of ["bin", ".config/bercail", ".pi/agent"]) mkdirSync(join(home, dir), { recursive: true });
  symlinkSync(execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim(), join(bin, "jq"));
  writeFileSync(join(home, ".pi/agent/settings.json"), JSON.stringify({ packages: [BRIDGE] }));
  writeFileSync(join(bin, "catalog"), CATALOG);
  login("claude-bridge", "openai");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// The logins that are ready. Any other pi or claude call fails.
const login = (...ready: Array<string>) => {
  const auth = ready.map((id) => `'auth check --provider ${id} --no-refresh --json') echo '{"status":"ready"}';;`);
  script(
    "pi",
    `case "$*" in --version) echo 1.6.0;; '--offline -ne -e ${BRIDGE} --list-models'|'--offline -ne --list-models') /bin/cat "\${0%/*}/catalog";; ${auth.join(" ")} *) exit 1;; esac`,
  );
  script(
    "claude",
    `[ -z "\${ANTHROPIC_API_KEY+x}\${ANTHROPIC_BASE_URL+x}\${ANTHROPIC_AUTH_TOKEN+x}" ] && echo '{"loggedIn":${ready.includes("claude-bridge")},"authMethod":"claude.ai"}'`,
  );
};
const config = (text: string) => writeFileSync(join(home, ".config/bercail/config.toml"), `[bstack]\n${text}`);

const status = (extra: Record<string, string> = {}) => {
  // Overrides that hide the plan login: Claude Code is asked without them.
  const over = { ANTHROPIC_API_KEY: "synthetic", ANTHROPIC_BASE_URL: "synthetic", ANTHROPIC_AUTH_TOKEN: "synthetic" };
  const env = { HOME: home, PATH: bin, ...over, ...extra };
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(
      runCli(["bstack", "status"]).pipe(
        Effect.provideService(Env, { vars: Effect.succeed(env), namesIntact: Effect.succeed(true) }),
      ),
    );
    const out = (yield* TestConsole.logLines).map(String);
    return { out, err: (yield* TestConsole.errorLines).map(String), ok: Exit.isSuccess(exit) };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      ),
    ),
    Effect.runPromise,
  );
};
const roles = (out: ReadonlyArray<string>) => out.filter((line) => /^ {4}(lead|build|judge) = /.test(line));
const same = (model: string) => ["lead", "build", "judge"].map((role) => `    ${role} = ${model}`);

posixOnly("status names each login, its newest model and each role, and asks only offline questions", async () => {
  expect(await status()).toEqual({
    out: [
      "bstack:",
      `  pi: ${bin}/pi (1.6.0)`,
      `  bridge: present (${BRIDGE})`,
      "  Claude auth: ready (claude auth status --json)",
      LIMITS,
      "  logins:",
      "    ok  claude  Claude plan (Claude Code via pi-claude-bridge)  claude-bridge/claude-opus-5-11:high (auto)",
      "    ok  gpt  Sign in with ChatGPT (openai, or openai-codex)  openai/gpt-6.10-astra:high (auto)",
      "    ok  fable  claude-bridge/claude-fable-5-2:high (auto): the lead trial's judge, and background Shep without a GPT model",
      "  roles:",
      ...same("openai/gpt-6.10-astra:high"),
      `  config: [bstack] in ${home}/.config/bercail/config.toml (auto picks the newest model; set claude, fable or gpt to pin a Pi id)`,
    ],
    err: [],
    ok: true,
  });
  expect(readFileSync(join(bin, "claude.argv"), "utf8")).toBe("claude auth status --json\n");
  expect(readFileSync(join(bin, "pi.argv"), "utf8").trim().split("\n").sort()).toEqual([
    `pi --offline -ne -e ${BRIDGE} --list-models`,
    "pi --version",
    "pi auth check --provider openai --no-refresh --json",
    "pi auth check --provider openai-codex --no-refresh --json",
  ]);
});

// The ready logins, [bstack], and the models of lead, build and judge.
const DEFAULT = "(the default model in Pi)";
const FABLE = "claude-bridge/claude-fable-5-2:high";
it.skipIf(process.platform === "win32").each([
  // Only the judge takes another family without ChatGPT.
  ["claude-bridge", "", DEFAULT, DEFAULT, FABLE],
  // Codex stands in for OpenAI, with no level for a model that does not think.
  ["openai-codex", "", "openai-codex/gpt-6.1", "openai-codex/gpt-6.1", "openai-codex/gpt-6.1"],
  // A family takes the level it names, else [bstack] effort.
  [
    "claude-bridge openai",
    'effort = "low"\nlead = "opus:max"\nbuild = "sonnet"\njudge = "sol#medium"',
    "claude-bridge/claude-opus-5-11:max",
    "claude-bridge/claude-sonnet-5-5:low",
    "openai/gpt-7-sol:medium",
  ],
  // A pin keeps its own level, and one Pi does not list is said.
  [
    "openai",
    'gpt = "openai/gpt-7-sol:xhigh"\nlead = "gpt:low"\nbuild = "openai/gone#high"\njudge = "claude"',
    "openai/gpt-7-sol:xhigh",
    "openai/gone:high  (not in pi --list-models)",
    "openai/gpt-7-sol:xhigh",
  ],
])("with %s ready and [bstack] %j, status gives each role its model", async (ready, toml, lead, build, judge) => {
  login(...ready.split(" "));
  config(toml);
  const { out, err, ok } = await status();
  expect(roles(out)).toEqual([`    lead = ${lead}`, `    build = ${build}`, `    judge = ${judge}`]);
  expect([err, ok]).toEqual([[], true]);
});

posixOnly("a ready login whose models Pi does not list is said", async () => {
  writeFileSync(join(bin, "catalog"), "");
  const { out } = await status();
  expect(out).toContain("    ok  claude  Claude plan (Claude Code via pi-claude-bridge)  no model listed (auto)");
});

posixOnly("without Pi, a ready Claude Code login is no login of Pi's", async () => {
  rmSync(join(bin, "pi"));
  const { out, ok } = await status();
  expect(out).toContain("  pi: missing (bercail bstack setup installs it)");
  expect(out).toContain("  Claude auth: ready (claude auth status --json)");
  expect(out).toContain("    --  claude  Claude plan (Claude Code via pi-claude-bridge)  log in: claude auth login");
  expect([roles(out), ok]).toEqual([same(DEFAULT), true]);
});

posixOnly("GPT-only ignores pins and never asks Claude Code; without its pair it exits 1", async () => {
  config('gpt_only = true\nlead = "claude"\ngpt = "x/y"\n');
  const { out, err, ok } = await status();
  expect(out).toEqual([
    "bstack:",
    `  pi: ${bin}/pi (1.6.0)`,
    "  GPT-only dispatch ignores pins and role overrides. Sessions can switch models manually.",
    "    lead = openai/gpt-6.10-astra:high",
    "    build = openai/gpt-6.10-astra:high",
    "    judge = openai/gpt-7-sol:high",
  ]);
  expect([err, ok]).toEqual([[], true]);
  expect(() => readFileSync(join(bin, "claude.argv"))).toThrow("ENOENT");
  // Codex lists neither an Astra nor a Sol.
  login("openai-codex");
  const missing = await status();
  expect([missing.out.at(-1), missing.err, missing.ok]).toEqual([out[2], [PAIR], false]);
});

posixOnly("status says what it ignores, a pin without its login, and an environment it cannot pass on", async () => {
  login("openai");
  config('claude = "claude-bridge/claude-opus-5-9#high"\ngrok = "xai/g"\nfallback = ["gpt"]\nbuild = "grok"\n');
  const { out, err, ok } = await status({ NOTE: "\uFFFD" });
  expect(out).toContain(
    "    ok  claude  claude-bridge/claude-opus-5-9:high (pinned; not logged in: claude auth login)",
  );
  expect([roles(out), ok]).toEqual([same("openai/gpt-6.10-astra:high"), true]);
  expect(err).toEqual([
    "warning: an environment variable may not be UTF-8, so the logins below may be wrong",
    "warning: [bstack] grok is ignored: bstack no longer uses xAI; remove it from config.toml",
    "warning: [bstack] fallback is ignored: a limited role now pauses without a stand-in; remove it from config.toml",
    'warning: [bstack] build = "grok" is ignored: build uses gpt; set it to claude or gpt',
  ]);
});
