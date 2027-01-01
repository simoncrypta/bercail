import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const hooks = ["prepare-commit-msg", "commit-msg", "post-commit", "post-rewrite", "pre-push"];
const hook = "#!/bin/sh\n# Entire CLI hooks\n";
const recommended = { telemetry: false, commit_linking: "always", redaction: { pii: { enabled: true } } };
const origin = "https://github.com/acme/widgets.git";
const setupHint =
  "hint  Brain is not set up here (you run, in a clean main checkout: entire brain setup --no-backfill --no-daemon --no-agent-hooks";

function project(ctx: TestContext) {
  const { dir, home, env, run, stub, need, needNode } = isolate();
  need(ctx, "git", "jq");
  needNode();
  for (const tool of ["pi", "claude", "hc", "herdr-app", "op", "bd"]) stub(tool, "exit 1");
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  const repo = join(work, "repo");
  const trust = join(home, ".pi/agent/trust.json");
  const settings = join(repo, ".entire/settings.json");
  const local = join(repo, ".entire/settings.local.json");
  env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.PATH = `${bin}:/usr/bin:/bin`;
  for (const key of ["ENTIRE_FAKE_VERSION", "ENTIRE_LOGGED_OUT", "BRAIN_FAKE_VERSION", "BRAIN_STATUS"]) delete env[key];
  stub(
    "entire",
    `case "$1 $2" in
    "version "*) echo "Entire CLI \${ENTIRE_FAKE_VERSION:-0.14.1}" ;;
    "auth status") [ -z "$ENTIRE_LOGGED_OUT" ] ;;
    *) exit 2 ;;
  esac`,
  );
  stub(
    "gh",
    `printf '%s\\n' "$*" >>"\${0%/*}/../gh.log"
    [ -n "$GH_VISIBILITY" ] && printf '%s\\n' "$GH_VISIBILITY"`,
  );
  function git(...args: string[]) {
    const { status, output } = run(["git", ...args], { cwd: repo });
    expect(status, output).toBe(0);
  }
  mkdirSync(repo, { recursive: true });
  git("config", "--global", "user.name", "test");
  git("config", "--global", "user.email", "test@example.com");
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git("add", "file.txt");
  git("commit", "-qm", "base");
  mkdirSync(join(home, ".pi/agent"), { recursive: true });
  writeFileSync(trust, `{${JSON.stringify(work)}: true}\n`);

  function doctor(visibility?: "PRIVATE" | "PUBLIC", extra: NodeJS.ProcessEnv = {}) {
    const { output } = run(["node", join(ROOT, "src/main.ts"), "doctor"], {
      cwd: repo,
      env: { GH_VISIBILITY: visibility, ...extra },
    });
    // The Entire section alone, header to blank line: this home lacks the rest.
    return /^Entire \(.*?(?=\n\n)/ms.exec(output)?.[0] ?? "";
  }
  const ghCalls = () => readFileSync(join(dir, "gh.log"), "utf8").split("\n");
  return { dir, bin, home, repo, settings, local, trust, git, doctor, ghCalls };
}

function enabled(ctx: TestContext) {
  const fixture = project(ctx);
  const { repo, git, settings } = fixture;
  for (const name of hooks) writeFileSync(join(repo, ".git/hooks", name), hook);
  mkdirSync(join(repo, ".entire"));
  mkdirSync(join(repo, ".pi/extensions/entire"), { recursive: true });
  writeFileSync(join(repo, ".pi/extensions/entire/index.ts"), "");
  function checkpoints(destination?: string) {
    const strategy_options = destination ? { checkpoint_remote: { provider: "github", repo: destination } } : undefined;
    writeFileSync(settings, `${JSON.stringify({ enabled: true, ...recommended, strategy_options }, null, 2)}\n`);
  }
  checkpoints("acme/checkpoints");
  git("add", ".entire", ".pi");
  git("commit", "-qm", "entire");
  return { ...fixture, checkpoints };
}

it("outside an Entire repo it says nothing", (ctx) => {
  const { doctor } = project(ctx);
  expect(doctor()).toBe("");
});

it("an enabled repo set up as recommended is all ok, with a private checkpoint repo", (ctx) => {
  const { doctor, repo, ghCalls } = enabled(ctx);
  const output = doctor("PRIVATE");
  expect(output).toContain("ok  entire 0.14.1");
  expect(output).toContain("ok  git hooks in");
  expect(output).toContain("ok  Pi extension committed");
  expect(output).toContain(`ok  Pi trusts ${repo}`);
  expect(output).toContain("ok  logged in to Entire");
  expect(output).toContain("ok  checkpoints go to github:acme/checkpoints, which is private");
  expect(output).not.toMatch(/  (hint|warning|missing|unknown)  /);
  expect(ghCalls()).toContain("repo view acme/checkpoints --json visibility --jq .visibility");
});

it("checkpoints to a public origin warn; to a public checkpoint repo too; unknown visibility says check it", (ctx) => {
  const { doctor, checkpoints, local, git, ghCalls } = enabled(ctx);
  checkpoints();
  git("remote", "add", "origin", origin);
  expect(doctor("PUBLIC")).toContain(
    `warning  checkpoints (full agent transcripts) go to origin (${origin}), which is public`,
  );
  expect(ghCalls()).toContain("repo view acme/widgets --json visibility --jq .visibility");
  checkpoints("acme/open");
  expect(doctor("PUBLIC")).toContain(
    "warning  checkpoints (full agent transcripts) go to github:acme/open, which is public",
  );
  expect(doctor()).toContain("unknown  checkpoints go to github:acme/open; check that it is private");
  writeFileSync(local, '{"strategy_options": {"push_sessions": false}}\n');
  expect(doctor("PUBLIC")).toContain("ok  checkpoints stay in this clone (push_sessions: false)");
});

it("entire 0.14.0 is old and says why; 0.14.1 is ok", (ctx) => {
  const { doctor } = enabled(ctx);
  expect(doctor("PRIVATE", { ENTIRE_FAKE_VERSION: "0.14.0" })).toContain(
    "old  entire 0.14.0; bercail needs 0.14.1: older ones refuse the --no-auto-merge that keeps a repository default from switching auto-merge on for a trail create or link (update it: bercail tool update entire --path <its path>)",
  );
  expect(doctor("PRIVATE", { ENTIRE_FAKE_VERSION: "0.14.1" })).toContain("ok  entire 0.14.1");
});

it("no entire, a missing hook, an old entire, an untracked extension and no trust are said", (ctx) => {
  const { doctor, git, repo, bin, trust } = enabled(ctx);
  const push = join(repo, ".git/hooks/pre-push");
  rmSync(push);
  expect(doctor("PRIVATE")).toContain("missing  Entire's pre-push hook");
  writeFileSync(push, hook);
  git("rm", "-q", "--cached", ".pi/extensions/entire/index.ts");
  writeFileSync(trust, `{${JSON.stringify(repo)}: false}\n`);
  const output = doctor("PRIVATE", { ENTIRE_FAKE_VERSION: "0.12.9", ENTIRE_LOGGED_OUT: "1" });
  expect(output).toContain("old  entire 0.12.9");
  expect(output).toContain("warning  .pi/extensions/entire/index.ts is not committed");
  expect(output).toContain(`warning  Pi does not trust ${repo} (false)`);
  expect(output).toContain("hint  not logged in to Entire");
  rmSync(trust);
  expect(doctor("PRIVATE")).toContain(`warning  Pi does not trust ${repo} (ask)`);
  rmSync(join(bin, "entire"));
  expect(doctor()).toContain("missing  entire");
});

it("the settings bercail recommends are hints; enabled: false is off", (ctx) => {
  const { doctor, settings, local } = enabled(ctx);
  writeFileSync(settings, '{"enabled": true, "telemetry": true}\n');
  const output = doctor("PRIVATE");
  expect(output).toContain("hint  commit_linking is prompt");
  expect(output).toContain("hint  telemetry is on");
  expect(output).toContain("hint  PII redaction is off");
  writeFileSync(local, '{"commit_linking": "always", "telemetry": false, "redaction": {"pii": {"enabled": true}}}\n');
  expect(doctor("PRIVATE")).not.toContain("  hint  ");
  writeFileSync(local, '{"enabled": false}\n');
  expect(doctor()).toContain("ok  off here (enabled: false)");
});

it("a repo on in settings.local.json alone is checked by that file, and new worktrees are not captured", (ctx) => {
  const { doctor, settings, local } = enabled(ctx);
  const alone = "warning  only .entire/settings.local.json turns Entire on";
  expect(doctor("PRIVATE")).not.toContain(alone);
  rmSync(settings);
  writeFileSync(local, '{"enabled": true, "telemetry": true, "strategy_options": {"push_sessions": false}}\n');
  const output = doctor("PRIVATE");
  expect(output).toContain(alone);
  expect(output).toContain('Set "commit_linking": "always" in .entire/settings.local.json');
  expect(output).toContain('hint  telemetry is on. Set "telemetry": false in .entire/settings.local.json');
  expect(output).toContain("ok  checkpoints stay in this clone (push_sessions: false)");
  writeFileSync(local, "{}\n");
  expect(doctor()).toBe("");
});

it("doctor ignores tracked local settings for capture and checkpoint visibility", (ctx) => {
  const { doctor, git, settings, local } = enabled(ctx);
  writeFileSync(local, '{"enabled":true,"strategy_options":{"push_sessions":false}}');
  git("add", "-f", local);
  expect(doctor("PUBLIC")).toContain("warning  checkpoints (full agent transcripts) go to github:acme/checkpoints");
  rmSync(settings);
  expect(doctor()).toBe("");
});

function brain(ctx: TestContext) {
  const fixture = enabled(ctx);
  const { repo, home } = fixture;
  const plugins = join(home, ".local/share/entire/plugins/bin");
  mkdirSync(plugins, { recursive: true });
  writeFileSync(
    join(plugins, "entire-brain"),
    `#!/bin/sh
printf '%s\\n' "$*" >>"$HOME/../brain.log"
quiet='{"hosted":{"repo_state":"disconnected"},"onboarding":{"daemon":{"installed":false}}}'
case "$1" in
  version) echo "\${BRAIN_FAKE_VERSION:-0.5.1}" ;;
  status) printf '%s\\n' "\${BRAIN_STATUS:-$quiet}" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  const graph = join(plugins, "entire-graph");
  writeFileSync(graph, "#!/bin/sh\necho v0.6.0\n", { mode: 0o755 });
  function brainFiles() {
    writeFileSync(join(repo, ".entire/agent-guide.md"), "# Agent guide\n");
    writeFileSync(
      join(repo, "AGENTS.md"),
      "# repo\n\n<!-- entire-agent:begin -->\n@.entire/agent-guide.md\n<!-- entire-agent:end -->\n",
    );
  }
  return { ...fixture, graph, brainFiles };
}

it("without Brain installed the Entire section says nothing of it", (ctx) => {
  const { doctor } = enabled(ctx);
  expect(doctor("PRIVATE")).not.toMatch(/brain/i);
});

it("Brain set up and committed, with no watcher and no sync, is ok; doctor only reads it", (ctx) => {
  const { brainFiles, git, doctor, dir } = brain(ctx);
  brainFiles();
  git("add", ".entire", "AGENTS.md");
  git("commit", "-qm", "brain");
  const output = doctor("PUBLIC");
  expect(output).toContain("ok  Brain 0.5.1");
  expect(output).toContain("ok  Brain's agent guide and AGENTS.md block are committed");
  expect(output).not.toMatch(/  (hint|warning|missing|old)  .*(brain|graph)/i);
  const calls = readFileSync(join(dir, "brain.log"), "utf8").replace(/\n$/, "").split("\n");
  expect([...new Set(calls)].sort()).toEqual(["status --json", "version"]);
});

it("Brain not set up hints; uncommitted files warn; an old Brain and a missing Graph are said", (ctx) => {
  const { doctor, graph, brainFiles, git } = brain(ctx);
  rmSync(graph);
  const output = doctor("PRIVATE", { BRAIN_FAKE_VERSION: "0.4.9" });
  expect(output).toContain(`${setupHint})`);
  expect(output).toContain("old  Brain 0.4.9");
  expect(output).toContain("missing  entire-graph");
  brainFiles();
  const warning = "warning  Brain's .entire/agent-guide.md or AGENTS.md block is not committed";
  expect(doctor("PRIVATE")).toContain(warning);
  git("add", ".entire/agent-guide.md");
  git("commit", "-qm", "guide");
  expect(doctor("PRIVATE")).toContain(warning);
});

it("Brain 0.6.0's setup hint skips hosted sync with --local-only; 0.5.1's has no such flag", (ctx) => {
  const { doctor } = brain(ctx);
  expect(doctor("PRIVATE", { BRAIN_FAKE_VERSION: "0.6.0" })).toContain(`${setupHint} --local-only)`);
  expect(doctor("PRIVATE", { BRAIN_FAKE_VERSION: "0.5.1" })).toContain(`${setupHint})`);
});

it("Brain's watcher hints; hosted sync of a public repo warns, of a private one does not", (ctx) => {
  const { doctor, git } = brain(ctx);
  git("remote", "add", "origin", origin);
  const env = {
    BRAIN_STATUS: JSON.stringify({ hosted: { repo_state: "connected" }, onboarding: { daemon: { installed: true } } }),
  };
  const warning = "warning  Brain syncs this repo's memories to Entire, and acme/widgets is public";
  const output = doctor("PUBLIC", env);
  expect(output).toContain("hint  Brain's watcher is installed");
  expect(output).toContain(warning);
  expect(doctor("PRIVATE", env)).not.toContain("Brain syncs");
  const previous = doctor("PUBLIC", { ...env, BRAIN_FAKE_VERSION: "0.6.0" });
  expect(previous).toContain("distills sessions daily on your tokens");
  expect(previous).toContain("entire brain setup --uninstall-daemon");
  const current = doctor("PUBLIC", { ...env, BRAIN_FAKE_VERSION: "0.7.0" });
  expect(current).toContain(`${setupHint} --local-only)`);
  expect(current).toContain(warning);
  expect(current).not.toMatch(/Brain's watcher.*(distills sessions|daily|tokens)/);
  expect(current).toContain("hint  Brain's watcher is installed: it updates the local index");
  expect(current).not.toContain("--uninstall-daemon");
});
