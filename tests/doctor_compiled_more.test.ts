import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi, type TestContext } from "vite-plus/test";
import { doctorHost } from "./doctor_compiled.ts";
import { ROOT } from "./shell.ts";

const read = (path: string) => readFileSync(path, "utf8");

it("the runtime identity prints before hc's warning, a damaged record makes it unknown, and neither changes the status", (ctx) => {
  if (process.platform !== "linux") ctx.skip("a live startup record needs /proc");
  const { state, share, env, bin, tool, script, setup, report, doctor } = doctorHost(ctx);
  const rev = "0123456789abcdef0123456789abcdef01234567";
  for (const name of ["herdr-app", "bd", "fzf", "pi"]) tool(name);
  tool("hc", "hc 0.1.23");
  env.FIXTURE_OID = rev;
  script(
    "git",
    `printf '%s\\n' "$*" >>"$0.argv"
if [ "$#" = 6 ] && [ "$1" = -C ] && [ "$2" = "$ROOT" ] && [ "$3" = rev-parse ] &&
   [ "$4" = --is-inside-work-tree ] && [ "$5" = --show-prefix ] && [ "$6" = HEAD ]; then
  printf 'true\\n\\n%s\\n' "$FIXTURE_OID"
else
  echo 'git version 2.47.0'
fi`,
  );
  const runtime = join(state, "runtime");
  const shep = join(share, "shep/SHEP.md");
  setup(
    `stat="$(<"/proc/$1/stat")"
    mkdir -p "$2/runtime" "$2/desk-sessions" "$HOME/.local/share/bercail/shep"
    jq -n --argjson pid "$1" --arg t "$(awk '{ print $20 }' <<<"\${stat##*)}")" \
      '{pid: $pid, start_ticks: $t, desk: "t1", session: "secret-canary", generation: "shep-workflow-2", guard_generation: "UNKNOWN"}' >"$2/runtime/$1.json"
    jq -n --argjson pid "$1" '{pid: $pid, address: "t9", session: "secret-canary"}' >"$2/desk-sessions/t9.json"
    jq -n --argjson pid "$1" '{pid: $pid, address: "t8", explore: true}' >"$2/desk-sessions/t8.json"`,
    String(process.pid),
    state,
  );
  writeFileSync(shep, "old rules\n");
  const { output } = report();
  const hash = (path: string) => setup(`sha256sum <"$1" | cut -d' ' -f1`, path);
  expect(output).toContain(`

Runtime identity (read-only):
  source revision  ${rev}
  installed revision  UNKNOWN (resource fingerprints below)
  sha256  lib/shep.sh source=${hash(join(ROOT, "lib/shep.sh"))} installed=UNKNOWN
  sha256  shep/SHEP.md source=${hash(join(ROOT, "shep/SHEP.md"))} installed=${setup(`printf 'old rules\\n' | sha256sum | cut -d' ' -f1`)}
`);
  expect(output).toContain(`
  loaded  t1 generation=shep-workflow-2 guard=UNKNOWN
  loaded  t8 (explore session, not a desk) generation=UNKNOWN guard=UNKNOWN
  loaded  t9 generation=UNKNOWN guard=UNKNOWN
  --  todos: no target `);
  expect(output).not.toContain("secret-canary");
  const question = `-C ${ROOT} rev-parse --is-inside-work-tree --show-prefix HEAD`;
  expect(
    read(join(bin, "git.argv"))
      .split("\n")
      .filter((line) => line === question),
  ).toHaveLength(1);

  tool("hc", "hc 0.1.22");
  const before = doctor("node", { hc: "" });
  expect(before.output).toContain(
    "\n  loaded  t9 generation=UNKNOWN guard=UNKNOWN\n  warning  installed hc 0.1.22 predates",
  );
  function unavailable() {
    const { output, status } = doctor("node", { hc: "" });
    expect(output).toContain(`

Runtime identity (read-only):
  UNKNOWN  runtime evidence unavailable (Node and the compiled bercail are required)
  warning  installed hc 0.1.22 predates`);
    expect(status).toBe(before.status);
  }
  rmSync(runtime, { recursive: true });
  writeFileSync(runtime, "not a folder\n");
  unavailable();
  rmSync(runtime);
  mkdirSync(runtime);
  writeFileSync(join(runtime, "huge.json"), '{"pid":1e999}\n');
  unavailable();
  expect(before.status).toBe(1);
});

it("a repo's desk secret is said, usable or not, and never its token", (ctx) => {
  const { dir, profile, env, config, tool, script, setup, report } = doctorHost(ctx);
  const repo = join(dir, "work/repo");
  const secret = join(dir, "secrets/repo.op");
  const shim = join(profile, "op-shim/op");
  const token = `ops_canary-${setup('echo "$RANDOM$RANDOM"')}`;
  for (const name of ["herdr-app", "hc", "bd", "fzf", "pi"]) tool(name);
  script("git", '[ "$#" = 3 ] && [ "$3" = rev-parse ] && exit 128\necho "git version 2.47.0"');
  mkdirSync(repo, { recursive: true });
  mkdirSync(dirname(shim), { recursive: true });
  mkdirSync(dirname(secret), { mode: 0o700 });
  writeFileSync(secret, `${token}\n`, { mode: 0o600 });
  writeFileSync(config, `[desk_secrets."${repo}"]\nop_service_account = "${secret}"\n`);
  Object.assign(env, { FAKE_OP_SECRET: secret, FAKE_OP_TYPE: "SERVICE_ACCOUNT", FAKE_OP_EXIT: "0" });
  script(
    shim,
    `[ "$*" = 'whoami --format json' ] && [ "$BERCAIL_OP_SERVICE_ACCOUNT" = "$FAKE_OP_SECRET" ] || exit 9
printf '{"user_type":"%s"}\\n' "$FAKE_OP_TYPE"
exit "$FAKE_OP_EXIT"`,
  );
  function check(line: string) {
    const { output } = report();
    expect(output).toContain(`\n  ${line}\n  --  todos: no target `);
    expect(output).not.toContain(token);
  }
  const missing = `missing  op shim ${shim}, which the desk secret for ${repo} needs (run: bercail update)`;
  check(`ok  desk secret for ${repo}: present, 0600, service account`);
  chmodSync(secret, 0o640);
  check(
    `unusable  desk secret for ${repo}: ${secret} is readable by others; chmod 600 it. Its desks ask the 1Password app instead`,
  );
  chmodSync(secret, 0o600);
  setup('chmod -x "$1"', shim);
  check(missing);
  setup('chmod +x "$1"', shim);
  env.FAKE_OP_EXIT = "127";
  check(
    `missing  op (the 1Password CLI) in /usr/bin, /usr/local/bin or /opt/homebrew/bin, where you cannot write it, which the desk secret for ${repo} needs`,
  );
  env.FAKE_OP_EXIT = "0";
  env.FAKE_OP_TYPE = "HUMAN";
  check(
    `failing  desk secret for ${repo}: op whoami through the shim is not a service account (an expired or revoked token?)`,
  );
  rmSync(shim);
  mkdirSync(shim);
  check(missing);
});

it("doctor shows the holder's refusal without asking the app again, even after the holder exits", (ctx) => {
  const { config, home, state, env, script, report } = doctorHost(ctx);
  delete env.PI_SESSION_ID;
  script("op", 'touch "$HOME/asked"');
  writeFileSync(config, '[bstack]\nexa_key_ref = "op://Personal/Exa/credential"\n');
  mkdirSync(join(state, "web"), { recursive: true });
  writeFileSync(join(state, "web/key-stopped"), "1Password was not approved\n");
  expect(report().output).toContain(
    "Web search: no holder running: 1Password was not approved; run bercail web restart",
  );
  expect(existsSync(join(home, "asked"))).toBe(false);
});

it("a configured Exa key is checked without Omarchy, and a warning never prints the key", (ctx) => {
  const { config, env, bin, tool, script, setup, report } = doctorHost(ctx);
  const key = `exa-canary-${setup('echo "$RANDOM$RANDOM"')}`;
  for (const name of ["herdr-app", "hc", "git", "bd", "fzf", "pi"]) tool(name);
  const ref = "op://Research Team/Search service/token";
  const argv = join(bin, "op.argv");
  // A desk's op shim denies access to the personal field if the account is still set.
  Object.assign(env, {
    BERCAIL_OP_SERVICE_ACCOUNT: "/desk.cred",
    FAKE_OP_KEY: key,
    FAKE_OP_OUT: key,
    FAKE_OP_EXIT: "0",
  });
  script(
    "op",
    `[ -z "$BERCAIL_OP_SERVICE_ACCOUNT" ] || exit 9
printf '%s\\n' "$@" >>"$0.argv"
printf '%s\\n' "$FAKE_OP_OUT"
echo "[ERROR] could not read $FAKE_OP_KEY" >&2
exit "$FAKE_OP_EXIT"`,
  );
  const unreadable = "warning  no Exa key (unlock 1Password or check [bstack] exa_key_ref)";
  const statuses: Array<number> = [];
  function check(line: string | undefined) {
    rmSync(argv, { force: true });
    const { output, status } = report();
    statuses.push(status);
    if (line === undefined) expect(output).not.toContain("Exa key");
    else expect(output.split("\n")).toContain(`  ${line}`);
    expect(output).not.toContain(key);
  }
  const configure = (value: string) => writeFileSync(config, `[bstack]\nexa_key_ref = "${value}"\n`);
  writeFileSync(config, "[bstack]\n");
  check(undefined);
  expect(existsSync(argv)).toBe(false);
  configure(key);
  check("warning  [bstack] exa_key_ref must be an op:// reference, not an API key");
  expect(existsSync(argv)).toBe(false);
  configure(ref);
  env.PI_SESSION_ID = "desk";
  check("unchecked  run bercail doctor outside Pi to check the Exa key");
  expect(existsSync(argv)).toBe(false);
  delete env.PI_SESSION_ID;
  check("ok  Exa key in 1Password");
  // One read, with no key in argv.
  expect(read(argv)).toBe(`read\n${ref}\n`);
  env.FAKE_OP_EXIT = "1";
  check(unreadable);
  env.FAKE_OP_EXIT = "0";
  env.FAKE_OP_OUT = " \t ";
  check(unreadable);
  rmSync(join(bin, "op"));
  check("warning  no op for the Exa key (install the 1Password CLI)");
  expect(new Set(statuses).size).toBe(1);
});

it("Exa is checked through the agents account only, never falling back to the app", (ctx) => {
  const { home, config, profile, env, tool, script, report } = doctorHost(ctx);
  for (const name of ["herdr-app", "hc", "bd", "fzf", "pi"]) tool(name);
  script("git", '[ "$3" = rev-parse ] && exit 128\necho "git version 2.47.0"');
  script("op", 'touch "$HOME/app"');
  const file = join(home, "secrets/agents.op");
  const shim = join(profile, "op-shim/op");
  mkdirSync(dirname(file), { mode: 0o700 });
  mkdirSync(dirname(shim), { recursive: true });
  writeFileSync(file, "dummy-token", { mode: 0o600 });
  writeFileSync(
    config,
    '[bstack]\nexa_key_ref = "op://Agents/Exa/credential"\nop_service_account = "~/secrets/agents.op"\n',
  );
  env.BERCAIL_OP_SERVICE_ACCOUNT = "/desk.cred";
  script(
    shim,
    `printf '%s\\n' "$@" >>"$HOME/argv"
[ "$BERCAIL_OP_SERVICE_ACCOUNT" = "$HOME/secrets/agents.op" ] || exit 9
cat "$BERCAIL_OP_SERVICE_ACCOUNT" >&2
echo private-key
exit "\${FAKE_EXIT:-0}"`,
  );
  const check = (line: string) => {
    const { output } = report();
    expect(output).toContain(line);
    expect(output).not.toMatch(/dummy-token|private-key/);
    expect(existsSync(join(home, "app"))).toBe(false);
  };
  env.PI_SESSION_ID = "desk";
  check("ok  Exa key in 1Password (service account)");
  env.FAKE_EXIT = "1";
  check("no Exa key (check [bstack] op_service_account and exa_key_ref)");
  chmodSync(file, 0o644);
  check("agents.op is readable by others; chmod 600 it");
  expect(read(join(home, "argv"))).toBe("read\nop://Agents/Exa/credential\n".repeat(2));
});

function todoHost(ctx: TestContext) {
  const host = doctorHost(ctx);
  const { config, tool } = host;
  for (const name of ["herdr-app", "hc", "git", "bd", "fzf", "pi"]) tool(name);
  const targets = join(dirname(config), "todo.json");
  const board = (id: string) =>
    writeFileSync(
      targets,
      JSON.stringify({ targets: { bercail: { backend: "fizzy", account: "6102600", board: id } } }),
    );
  return { ...host, targets, board };
}

it("doctor finds a relative FIZZY_BIN here but checks the login and board from home", (ctx) => {
  const { bin, env, board, script, report } = todoHost(ctx);
  board("03fb");
  env.FIZZY_BIN = "./check-fizzy";
  script(
    "check-fizzy",
    `[ . -ef "$HOME" ] || exit 3
case "$*" in
  'auth status --profile 6102600 --json') echo '{"ok":true,"data":{"authenticated":true}}' ;;
  'board show 03fb --profile 6102600 --json') echo '{"ok":true,"data":{"name":"bercail"}}' ;;
  *) exit 9 ;;
esac`,
  );
  expect(report({ cwd: bin }).output).toContain('ok  todos bercail: fizzy, logged in; board "bercail"');
});

it("a board whose fizzy is killed by a signal is unreachable with 128 and the signal", (ctx) => {
  const { board, script, report } = todoHost(ctx);
  board("03fb");
  script(
    "fizzy",
    `case "$*" in
  'auth status --profile 6102600 --json') echo '{"ok":true,"data":{"authenticated":true}}' ;;
  'board show 03fb --profile 6102600 --json') kill -TERM "$$" ;;
  *) exit 9 ;;
esac`,
  );
  expect(report().output).toContain(
    "\n  unreachable  todos bercail: fizzy, logged in, but board 03fb does not answer: fizzy board show failed: exit 143\n",
  );
});

it("a Fizzy board target is said, whatever fizzy answers, and never fizzy's token", (ctx) => {
  const { dir, bin, config, env, targets, board, script, setup, report } = todoHost(ctx);
  const token = `fizzy_canary-${setup('echo "$RANDOM$RANDOM"')}`;
  const fake = join(dir, "fizzy");
  const argv = join(fake, "argv");
  env.FAKE_FZ = fake;
  mkdirSync(fake);
  writeFileSync(join(fake, "auth"), `{"ok":true,"data":{"authenticated":false,"token":"${token}"}}\n`);
  writeFileSync(join(fake, "board"), '{"ok":true,"data":{"id":"03fb","name":"bercail"}}\n');
  const fizzy = join(dir, "fizzy.sh");
  script(
    fizzy,
    `printf '%s\\n' "$*" >>"$FAKE_FZ/argv"
case "$*" in
  'auth status --profile 6102600 --json') cat "$FAKE_FZ/auth" ;;
  'board show 03fb --profile 6102600 --json') cat "$FAKE_FZ/board" && [ ! -e "$FAKE_FZ/err" ] || { cat "$FAKE_FZ/err" >&2; exit 1; } ;;
  *) exit 9 ;;
esac`,
  );
  function check(line: string, beforeLogin = false) {
    const { output } = report();
    expect(output).toContain(`\n  ${line}\n\nScratch (`);
    expect(output).not.toContain(token);
    if (beforeLogin) expect(existsSync(argv)).toBe(false);
  }
  check("--  todos: no target (bercail todo target add <name> <to-do list URL>; docs/config.md#todos)", true);
  for (const text of [
    "[]",
    '{"targets":"abc"}',
    '{"targets":[{"backend":"fizzy"}]}',
    '{"targets":{}}\n{"targets":{}}',
  ]) {
    writeFileSync(targets, text);
    check(
      `broken  todos: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
      true,
    );
  }
  board("03fb");
  check("missing  todos bercail: fizzy, the fizzy CLI is not installed (https://github.com/basecamp/fizzy-cli)", true);
  board("03f/b");
  symlinkSync(fizzy, join(bin, "fizzy"));
  check(
    `incomplete  todos bercail: fizzy, account and board are not the ids in a board URL (${targets}; docs/config.md#todos)`,
    true,
  );
  board("03fb");
  check("--  todos bercail: fizzy, not logged in to account 6102600 (you run: fizzy setup)");
  setup(`sed -i.bak 's/false/true/' "$FAKE_FZ/auth"`);
  rmSync(targets);
  writeFileSync(config, '[todo]\nbackend = "fizzy"\n[todo.fizzy]\naccount = 6102600\nboard = "03fb"\n');
  check(`ok  todos config: fizzy, logged in; board "bercail"
  hint  todos: "config" is [todo] in config.toml; move it: bercail todo target add <name> <its URL>, bercail todo route --default <name>, then delete [todo] and [todo.fizzy] from config.toml`);
  writeFileSync(config, "");
  board("03fb");
  check('ok  todos bercail: fizzy, logged in; board "bercail"');
  writeFileSync(join(fake, "board"), '{"ok":false,"error":"Board not found","hint":"Check the board ID"}\n');
  writeFileSync(join(fake, "err"), "");
  check(
    "unreachable  todos bercail: fizzy, logged in, but board 03fb does not answer: fizzy board show failed: Board not found. Check the board ID",
  );
  writeFileSync(join(fake, "board"), "");
  writeFileSync(join(fake, "err"), "Error: timeout\n  try again \n\n");
  check(
    "unreachable  todos bercail: fizzy, logged in, but board 03fb does not answer: fizzy board show failed: Error: timeout   try again",
  );
});

// The first field of each nonempty line from a header on. Entire alone stops at a blank line.
function words(output: string, header: string) {
  const lines = output.split("\n");
  const start = lines.findIndex((line) => line.startsWith(header));
  if (start === -1) return "";
  const fields = [];
  const entire = header === "Entire (";
  for (const line of lines.slice(start)) {
    // As awk's /^Entire \(/ { next }: every Entire header is skipped, not only the first.
    if (entire && line.startsWith(header)) continue;
    const field = line.match(/[^ \t]+/)?.[0];
    if (field) fields.push(field);
    else if (entire) break;
  }
  return fields.join(" ");
}

it("an Entire repo's lines follow entire, Brain, Pi, the settings and gh, and never fail doctor", (ctx) => {
  const { dir, home, bin, util, env, need, healthyHost, bridgePin, bridgeSettings, script, setup, report } =
    doctorHost(ctx);
  need(ctx, "git");
  healthyHost();
  rmSync(join(bin, "git"));
  const trustByDefault = () =>
    writeFileSync(
      join(home, ".pi/agent/settings.json"),
      JSON.stringify({ packages: [bridgePin()], defaultProjectTrust: "always" }),
    );
  const repo = join(dir, "work/repo");
  const plugins = join(home, ".local/share/entire/plugins/bin");
  const trust = join(home, ".pi/agent/trust.json");
  const extension = ".pi/extensions/entire/index.ts";
  const good = '{enabled: true, telemetry: false, commit_linking: "always", redaction: {pii: {enabled: true}}}';
  symlinkSync(setup("command -v git"), join(util, "git"));
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  setup(
    `mkdir -p "$1"
    git -C "$1" init -q
    git -C "$1" config user.email test@example.com
    git -C "$1" config user.name test
    printf 'base\\n' >"$1/file.txt"
    git -C "$1" add file.txt
    git -C "$1" commit -qm base`,
    repo,
  );
  const inRepo = (commands: string) => setup(`cd "$1"\n${commands}`, repo, trust, plugins);
  inRepo(`mkdir -p .entire ${dirname(extension)} "$(dirname "$2")" "$3"
    : >${extension}
    for hook in prepare-commit-msg commit-msg post-commit post-rewrite pre-push; do
      printf '#!/bin/sh\\n# Entire CLI hooks\\n' >".git/hooks/$hook"
    done
    jq -n '${good} + {strategy_options: {checkpoint_remote: {provider: "github", repo: "acme/checkpoints"}}}' >.entire/settings.json
    git add .entire .pi && git commit -qm entire
    git remote add origin git@github.com:acme/widgets.git`);
  env.OLDPWD = ROOT;
  const parentTrusted = () => writeFileSync(trust, `{"${dirname(repo)}": true}\n`);
  parentTrusted();
  const entire = join(dir, "entire");
  const brain = join(dir, "brain");
  script(
    entire,
    'case "$1 $2" in "version ") echo "Entire CLI $ENTIRE_IS" && exit "${ENTIRE_EXIT:-0}" ;; "auth status") [ -z "$ENTIRE_OUT" ] ;; *) exit 2 ;; esac',
  );
  script(brain, 'case "$1" in version) echo "$BRAIN_IS" ;; status) echo "$BRAIN_STATUS" ;; *) exit 2 ;; esac');
  script("gh", 'echo "$*" >>"$0.log"\necho "$GH_SAYS"');
  Object.assign(env, {
    ENTIRE_IS: "0.13.3",
    ENTIRE_OUT: "1",
    GH_SAYS: "PUBLIC",
    BRAIN_IS: "0.6.0",
    BRAIN_STATUS: '{"hosted":{"repo_state":"connected"},"onboarding":{"daemon":{"installed":true}}}',
  });
  function check(expected: string) {
    const { output, status } = report({ cwd: repo });
    expect(words(output, "Entire (")).toBe(expected);
    expect(status, output).toBe(0);
  }
  const local = join(repo, ".entire/settings.local.json");
  writeFileSync(local, '{"enabled": false}\n');
  check("ok");
  rmSync(local);
  check("missing");
  symlinkSync(entire, join(bin, "entire"));
  inRepo(`rm .git/hooks/pre-push && git rm -q --cached ${extension}`);
  writeFileSync(trust, `{"${repo}": false}\n`);
  writeFileSync(join(repo, ".entire/settings.json"), '{"telemetry": true}\n');
  check("old missing warning warning hint hint hint hint warning");
  env.ENTIRE_IS = "0.14.1";
  env.ENTIRE_OUT = "";
  inRepo(`cp .git/hooks/commit-msg .git/hooks/pre-push && rm ${extension} "$2"
    jq -n '${good} + {strategy_options: {push_sessions: false}}' >.entire/settings.local.json`);
  check("ok ok missing warning ok ok");
  rmSync(local);
  inRepo("git checkout -q HEAD -- .entire .pi");
  // Pi's own default would trust it: a closer no, and a file it cannot read, do not.
  trustByDefault();
  for (const saved of [`{"${dirname(repo)}${"/".repeat(20)}": true, "${repo}/": false}\n`, "{ broken"]) {
    writeFileSync(trust, saved);
    check("ok ok ok warning ok warning");
  }
  bridgeSettings();
  parentTrusted();
  check("ok ok ok ok ok warning");
  env.GH_SAYS = "PRIVATE";
  rmSync(trust);
  trustByDefault();
  check("ok ok ok ok ok ok");
  env.GH_SAYS = "";
  check("ok ok ok ok ok unknown");
  env.GH_SAYS = "PUBLIC";
  const plugin = join(plugins, "entire-brain");
  symlinkSync(brain, plugin);
  inRepo("git remote set-url origin https://github.com/acme/widgets");
  check("ok ok ok ok ok ok missing hint hint warning warning");
  env.GH_SAYS = "INTERNAL";
  env.BRAIN_IS = "0.4.9";
  env.BRAIN_STATUS = "{}";
  symlinkSync(brain, join(plugins, "entire-graph"));
  writeFileSync(join(repo, ".entire/agent-guide.md"), "guide\n");
  writeFileSync(join(repo, "AGENTS.md"), "<!-- entire-agent:begin -->\n");
  check("ok ok ok ok ok old old warning ok");
  env.BRAIN_IS = "0.6.0";
  inRepo("git add .entire AGENTS.md && git commit -qm brain");
  check("ok ok ok ok ok ok ok ok");
  env.ENTIRE_IS = "nightly";
  check("old ok ok ok ok ok ok ok");
  env.ENTIRE_IS = "0.14.2";
  env.ENTIRE_EXIT = "3";
  check("ok ok ok ok ok ok ok ok");
  env.ENTIRE_EXIT = "0";
  env.BRAIN_IS = "dev";
  check("ok ok ok ok ok old old ok ok");
  env.BRAIN_IS = "0.6.0";
  writeFileSync(local, '{"strategy_options": {"checkpoint_remote": "github:acme/x"}}\n');
  check("ok ok ok ok ok ok ok unknown");
  writeFileSync(local, '{"strategy_options": {"checkpoint_remote": null}}\n');
  inRepo("git remote set-url origin https://gitlab.com/acme/widgets.git");
  // Bigger than a pipe, but still committed.
  writeFileSync(join(repo, "AGENTS.md"), `<!-- entire-agent:begin -->\n${"x".repeat(400000)}`);
  inRepo("git commit -qam big");
  check("ok ok ok ok ok ok ok unknown");
  inRepo("git remote set-url origin file:///srv/repos/github.com/acme/widgets.git");
  check("ok ok ok ok ok ok ok unknown");
  inRepo("git remote set-url origin https://example.org/mirror/@github.com/acme/widgets.git");
  check("ok ok ok ok ok ok ok unknown");
  script("git", `case "$*" in *"--git-path hooks") exit 17 ;; esac\nexec "${util}/git" "$@"`);
  check("ok unknown ok ok ok ok ok unknown");
  rmSync(join(bin, "git"));
  rmSync(plugin);
  mkdirSync(plugin);
  check("ok ok ok ok ok unknown");
  expect(inRepo(`sort -u "${bin}/gh.log"`)).toBe(
    "repo view acme/checkpoints --json visibility --jq .visibility\nrepo view acme/widgets --json visibility --jq .visibility",
  );
});

// The Beads block: its header and each line up to the blank line after it.
function beads(output: string) {
  const lines = output.split("\n");
  const start = lines.findIndex((line) => line.startsWith("Beads ("));
  if (start === -1) return "";
  const end = lines.indexOf("", start);
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

it("Beads in a linked worktree checks only the main checkout's server, without inherited overrides", (ctx) => {
  const { dir, bin, util, env, need, healthyHost, tool, script, setup, report } = doctorHost(ctx);
  need(ctx, "git");
  healthyHost();
  rmSync(join(bin, "git"));
  symlinkSync(setup("command -v git"), join(util, "git"));
  const [main, linked, other] = ["main", "linked", "other"].map((name) => join(dir, "work", name));
  setup(
    `for repo in "$1" "$3"; do
      git init -q "$repo"
      git -C "$repo" -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m base
    done
    git -C "$1" worktree add -q "$2"
    mkdir "$3/.beads"
    echo '{"dolt_mode": "embedded"}' >"$3/.beads/metadata.json"`,
    main,
    linked,
    other,
  );
  const top = setup('cd "$1" && pwd -P', main);
  const log = join(bin, "bd.log");
  script(
    "bd",
    `printf '%s|%s|%s\\n' "$*" "$PWD" "$(env | grep -E '^(BD_|BEADS_|GIT_)' | cut -d= -f1 | sort | tr '\\n' ' ')" >>"$0.log"
echo 'synthetic bd stderr' >&2
[ "$BEADS_DOLT_AUTO_START" = false ] || exit 2
printf '{"running": %s}\\n' "$FAKE_CONNECTION_OK"
exit "$FAKE_EXIT"`,
  );
  tool("dolt");
  const asked = () =>
    existsSync(log)
      ? read(log)
          .split("\n")
          .filter((line) => line.startsWith("dolt "))
      : [];
  function check(lines: string, status: number) {
    const { output, status: exit } = report({ cwd: linked });
    expect(beads(output)).toBe(lines === "" ? "" : `Beads (${top}):\n${lines}`);
    expect(exit, output).toBe(status);
    expect(output).not.toContain("synthetic");
  }
  check("", 0);
  const metadata = join(main, ".beads/metadata.json");
  mkdirSync(dirname(metadata));
  writeFileSync(metadata, '{"database": "dolt", "dolt_mode": "embedded", "dolt_database": "x"}\n');
  check("  ok  dolt_mode embedded; doctor checks a Dolt server only in server mode", 0);
  for (const unreadable of ["{not json", '{"dolt_mode": 7}', '{"dolt_mode": false}']) {
    writeFileSync(metadata, unreadable);
    check("  unknown  Beads' mode: .beads/metadata.json is not a JSON object with a text dolt_mode", 0);
  }
  expect(asked()).toEqual([]);

  writeFileSync(metadata, '{"database": "dolt", "dolt_mode": "server"}\n');
  Object.assign(env, {
    FAKE_CONNECTION_OK: "true",
    FAKE_EXIT: "0",
    GIT_DIR: join(other, ".git"),
    BEADS_DIR: join(other, ".beads"),
    BD_DEBUG: "1",
    BEADS_ACTOR: "tester",
  });
  check("  ok  the Dolt server answers SQL (bd dolt status)", 0);
  expect(asked()).toEqual([`dolt status --json|${top}|BEADS_ACTOR BEADS_DOLT_AUTO_START `]);
  for (const key of ["GIT_DIR", "BEADS_DIR", "BD_DEBUG"]) delete env[key];

  // Up only when bd passes and says so.
  const down =
    "  unreachable  the Dolt server is not answering (check the endpoint and existing data before bd dolt start)";
  env.FAKE_CONNECTION_OK = "false";
  check(down, 1);
  Object.assign(env, { FAKE_CONNECTION_OK: "true", FAKE_EXIT: "1" });
  check(down, 1);
  env.FAKE_CONNECTION_OK = "false";
  rmSync(join(bin, "dolt"));
  check("  missing  dolt, and the Dolt server is not answering (for local data, install Dolt 2.6.0 or newer)", 1);
  rmSync(join(bin, "bd"));
  check("  missing  bd, so the Dolt server is not checked", 1);
});

it("doctor fails on a Dolt server whose temp folder is gone, and warns when an agent's will go", (ctx) => {
  const { dir, env, healthyHost, script, tool, report } = doctorHost(ctx);
  healthyHost();
  const main = join(dir, "main");
  mkdirSync(join(main, ".beads"), { recursive: true });
  writeFileSync(join(main, ".beads/metadata.json"), '{"dolt_mode":"server"}');
  const scratch = join(dir, "scratch");
  Object.assign(env, { MAIN: main, BERCAIL_SCRATCH_ROOT: scratch, DOLT_HOST: "127.0.0.1" });
  const pid = join(main, ".beads/dolt-server.pid");
  writeFileSync(pid, "456");
  script("git", 'if [ "$1" = worktree ]; then echo "worktree $MAIN"; else exit 1; fi');
  script(
    "bd",
    `[ "$BEADS_DOLT_AUTO_START" = false ] || exit 2
case "$1" in
  dolt) printf '{"host":"%s","mode":"external","running":true}\\n' "$DOLT_HOST" ;;
  sql) [ -n "$TMP_ROW" ] && printf '%s\\n' "$TMP_ROW" ;;
  *) exit 2 ;;
esac`,
  );
  tool("dolt");
  function check(row: string, line: string | undefined, status: number) {
    env.TMP_ROW = row;
    const { output, status: exit } = report();
    const [ok, next] = beads(output).split("\n").slice(1);
    expect(ok).toBe("  ok  the Dolt server answers SQL (bd dolt status)");
    if (line === undefined) expect(next).toBeUndefined();
    else expect(next).toContain(line);
    expect(exit, output).toBe(status);
  }
  const at = (path: string) => JSON.stringify([{ tmpdir: path }]);
  const gone = join(scratch, "122106");
  check(at(gone), `  broken  the Dolt server's temp folder ${gone} is gone`, 1);
  mkdirSync(gone, { recursive: true });
  check(at(gone), `  warning  the Dolt server uses an agent's scratch folder ${gone}`, 0);
  check(at(""), undefined, 0);
  check(at(dir), undefined, 0);
  check("", "  unknown  the Dolt server's temp folder", 0);
  // A server bd did not start here: its folder is on its own machine.
  env.DOLT_HOST = "db.example.org";
  check(at("/no/such/folder"), undefined, 0);
  env.DOLT_HOST = "127.0.0.1";
  rmSync(pid);
  check(at("/no/such/folder"), undefined, 0);
});

it("doctor finds a live Dolt with missing or stale pointers only for this store and leaves both files alone", (ctx) => {
  const { dir, env, healthyHost, script, tool, report } = doctorHost(ctx);
  healthyHost();
  const main = join(dir, "main checkout");
  const store = join(main, ".beads");
  mkdirSync(join(store, "dolt"), { recursive: true });
  const meta = join(store, "metadata.json");
  writeFileSync(meta, '{"dolt_mode":"server"}');
  const pid = join(store, "dolt-server.pid");
  const port = join(store, "dolt-server.port");
  Object.assign(env, { MAIN: main, LIVE: `${store}/dolt`, SQL: "false", LISTENER: "n127.0.0.1:42175" });
  script("git", 'if [ "$1" = worktree ]; then echo "worktree $MAIN"; else exit 1; fi');
  script("bd", 'touch "$MAIN/probed"\n[ "$BEADS_DOLT_AUTO_START" = false ] && printf \'{"running":%s}\\n\' "$SQL"');
  tool("dolt");
  script("ps", 'echo "/long/path/dolt sql-server --config $MAIN/.beads/dolt-server-config.yaml"');
  script(
    "lsof",
    `case " $* " in
      *" -d cwd "*) printf 'p123\\ncdolt\\nn/other/.beads/dolt\\np456\\ncdolt\\nn%s\\n' "$LIVE" ;;
      *" -p 456 "*" -sTCP:LISTEN "*) printf 'p456\\ncdolt\\n%s\\n' "$LISTENER" ;;
      *) exit 1 ;;
    esac`,
  );
  const lost = () => {
    const { output, status } = report();
    expect(beads(output)).toContain("Dolt PID 456 listens on 127.0.0.1:42175");
    expect(beads(output)).toContain("BEADS_DOLT_SERVER_PORT=42175 BEADS_DOLT_AUTO_START=false bd dolt status");
    expect(beads(output)).not.toContain("bd dolt start");
    expect(status).toBe(1);
  };
  lost();
  expect(existsSync(pid) || existsSync(port)).toBe(false);
  writeFileSync(pid, "777");
  writeFileSync(port, "34777");
  lost();
  expect([read(pid), read(port)]).toEqual(["777", "34777"]);
  expect(existsSync(join(main, "probed"))).toBe(false);
  env.LIVE = "/wrong/.beads/dolt";
  expect(beads(report().output)).toContain("unreachable");
  env.LIVE = `${store}/dolt`;
  env.LISTENER = "n127.0.0.1:42175\nn127.0.0.1:42176";
  expect(beads(report().output)).toContain("unreachable");
  env.LISTENER = "n127.0.0.1:42175";
  writeFileSync(port, "42175");
  env.SQL = "true";
  lost(); // The right port can answer even with the wrong PID.
  writeFileSync(pid, "456");
  expect(beads(report().output)).toContain("ok  the Dolt server answers SQL");
  env.SQL = "false";
  expect(beads(report().output)).toContain("unreachable");
  writeFileSync(meta, '{"dolt_mode":"server","dolt_server_host":"elsewhere"}');
  rmSync(port);
  expect(beads(report().output)).toContain("unreachable");
});

type Host = ReturnType<typeof doctorHost>;

async function stop(child: ReturnType<Host["start"]>) {
  child.kill();
  await once(child, "exit");
}

// Announce the lock before exec. sleep inherits it on stdin until stop or teardown.
async function hold(host: Host, path: string) {
  const child = host.start([
    "bash",
    "-ec",
    'cd "$ROOT"; exec 9<"$1"; flock -n 9; echo locked; exec sleep 300 <&9 9<&-',
    "hold",
    path,
  ]);
  await once(child.stdout, "readable");
  if (!child.stdout.read()) throw new Error(`could not lock ${path}`);
  return child;
}

it("scratch and the temp dir: an odd root, leases live, gone, held and odd, df's use and the last sweep", async (ctx) => {
  if (!existsSync("/proc/self")) ctx.skip("a folder's holder is read from /proc");
  const { env, util, state, need, setup, start, script, report } = doctorHost(ctx);
  need(ctx, "ps", "du", "numfmt", "flock");
  setup(`for cmd in ps du numfmt flock; do ln -s "$(command -v "$cmd")" "$1/$cmd"; done`, util);
  const gone = setup('true & gone=$!; wait "$gone"; echo "$gone"');
  const root = env.BERCAIL_SCRATCH_ROOT!;
  const leftover = join(root, gone);
  function check(expected: string) {
    const { output } = report();
    expect(words(output, "Scratch (")).toBe(expected);
    return output;
  }
  check("Scratch ok Temp none");
  mkdirSync(`${root}.real`);
  symlinkSync(`${root}.real`, root);
  env.DF_SAYS = "79 100";
  script("df", 'echo "Used 1K-blocks"\necho "$DF_SAYS"');
  check("Scratch invalid Temp ok none");
  rmSync(root);
  setup('mkdir -m 770 "$BERCAIL_SCRATCH_ROOT"');
  check("Scratch invalid Temp ok none");
  chmodSync(root, 0o700);
  mkdirSync(join(root, String(process.pid)));
  writeFileSync(join(root, `.${process.pid}`), "");
  check("Scratch ok Temp ok none");
  for (const name of [gone, "99999999", "1x"]) mkdirSync(join(root, name));
  writeFileSync(join(leftover, "file"), "left\n");
  writeFileSync(join(root, `.${gone}`), "");
  symlinkSync(`.${gone}`, join(root, ".99999999"));
  writeFileSync(join(root, ".1x"), "");
  env.DF_SAYS = "80 100";
  check("Scratch leftover Temp high none");
  const holder = start(["bash", "-ec", 'cd "$ROOT"; TMPDIR="$1" exec sleep 300', "hold", leftover]);
  await vi.waitFor(() => expect(read(`/proc/${holder.pid}/comm`)).toBe("sleep\n"), { timeout: 5000 });
  check("Scratch ok Temp high none");
  await stop(holder);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "tmp-sweep.json"), '{"at":"2026-12-06T10:00:00Z","root":"/tmp","days":2,"removed":3}\n');
  const output = check("Scratch leftover Temp high ok");
  expect(output).toContain(
    `  leftover  ${leftover} (${setup('du -sh "$1" | cut -f1', leftover)}; bercail scratch sweep removes it)`,
  );
  const high = "  high  80K used of 100K (80%); ";
  expect(output).toContain(high);
  expect(output).toContain("  ok  last sweep 2026-12-06T10:00:00Z: removed 3 entries older than 2 days");
  const locked = join(leftover, "locked");
  mkdirSync(locked, { mode: 0 });
  expect(report().output).toContain(`  leftover  ${leftover} (`);
  chmodSync(locked, 0o700);
  env.DF_SAYS = "x 100";
  expect(report().output).not.toContain(" used of ");
  env.DF_SAYS = "080 0100";
  expect(report().output).toContain(high);
});

for (const [problem, advice] of [
  ["missing flock", "install flock"],
  ["unreadable lease", "permissions"],
  ["failed flock", "could not check the lease lock"],
] as const) {
  it(`doctor explains why a sweep keeps an ended run's folder: ${problem}`, (ctx) => {
    const { env, script, report } = doctorHost(ctx);
    if (problem === "unreadable lease" && process.getuid?.() === 0) ctx.skip("root can read a mode 000 lease");
    const root = env.BERCAIL_SCRATCH_ROOT!;
    const folder = join(root, "4194304");
    const lease = join(root, ".4194304");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(lease, "", { mode: problem === "unreadable lease" ? 0 : 0o600 });
    script("ps", "exit 1");
    if (problem !== "missing flock") script("flock", "exit 69");
    const { output, status } = report();
    expect(status).toBe(1);
    const line = output.split("\n").find((row) => row.includes(folder));
    expect(line).toContain(advice);
    expect(line).toContain("bercail scratch sweep");
    expect(line).not.toContain("removes it");
    if (problem === "unreadable lease") expect(line).toContain(lease);
  });
}

it("heavy work: no folder, an invalid count, no flock, all free, a held slot and a waiter", async (ctx) => {
  const host = doctorHost(ctx);
  const { state, config, bin, need, setup, report } = host;
  need(ctx, "flock");
  const dir = join(state, "test-slots");
  function check(expected: string) {
    const { output } = report();
    expect(words(output, "Heavy work")).toBe(expected);
    return output + "\n";
  }
  check("");
  mkdirSync(dir, { recursive: true });
  writeFileSync(config, "[tests]\nslots = 0\n");
  expect(check("Heavy invalid")).toContain("\nHeavy work:\n  invalid  [tests] slots = 0 (a whole number above 0)\n");
  writeFileSync(config, "[tests]\nslots = 3\n");
  expect(check("Heavy off")).toContain("; [tests] slots = 3):\n  off  no flock here");
  symlinkSync(setup("command -v flock"), join(bin, "flock"));
  writeFileSync(join(dir, "slot.1"), "an ended run in /old, pid 1, since 09:00:00\n");
  check("Heavy ok");
  const slot = join(dir, "slot.2");
  writeFileSync(slot, "tests/run.sh in /w, pid 4242, since 10:00:00\n");
  const holder = await hold(host, slot);
  check("Heavy held");
  const waiter = join(dir, `wait.${process.pid}`);
  writeFileSync(waiter, `tests/run.sh in /v, pid ${process.pid}, waiting since 10:00:01\n`);
  expect(check("Heavy held waiting")).toContain(`
  held  tests/run.sh in /w, pid 4242, since 10:00:00
  waiting  tests/run.sh in /v, pid ${process.pid}, waiting since 10:00:01
`);
  await stop(holder);
  check("Heavy waiting");
  if (process.geteuid!() === 0) return;
  chmodSync(waiter, 0);
  const { output } = report();
  chmodSync(waiter, 0o644);
  expect(output + "\n").toContain("\n  ok  all free\n");
});

it("routines: none, valid and invalid ones, every built-in, no flock, the loop running or not and its last tick in the local zone, what a dispatch left out", async (ctx) => {
  const host = doctorHost(ctx);
  const { env, state, config, bin, util, need, healthyHost, setup, report } = host;
  need(ctx, "flock");
  healthyHost();
  const dir = join(state, "routines");
  const head = '[layout]\nreview = "my-review --flag"\n';
  const loop =
    "routine loop: not running (never ticked); the desk mod starts it while Herdr is open, or run bercail routine start";
  const valid = `[routine.morning]
command = ["~/bin/check", "--json"]
at = "Mon 08:00"
[routine.deps]
run = "deps"
every = "2h"
`;
  const builtins = setup(`for f in "$ROOT"/lib/routine/*.sh; do f="\${f##*/}"; echo "\${f%.sh}"; done`).split("\n");
  function check(expected: string, status: number) {
    const result = report();
    expect(words(result.output, "Routines (")).toBe(expected);
    expect(result.status).toBe(status);
    return result.output;
  }
  writeFileSync(config, head);
  check("", 0);
  writeFileSync(config, head + valid);
  expect(check("Routines missing missing ok ok", 1)).toContain(`

Routines ([routine.<name>] in ${config}):
  missing  flock: no routine runs without it; install it (util-linux on Linux, brew install flock on macOS)
  missing  ${loop}
  ok  routine morning: at Mon 08:00
  ok  routine deps: every 2h`);
  writeFileSync(config, head + builtins.map((name) => `[routine.${name}]\nrun = "${name}"\nevery = "1h"\n`).join(""));
  check(`Routines missing missing${" ok".repeat(builtins.length)}`, 1);
  symlinkSync(setup("command -v flock"), join(bin, "flock"));
  symlinkSync(setup("type -P true"), join(util, "true"));
  writeFileSync(
    config,
    `${head}[routine."bad name"]
run = "deps"
at = "08:00"
[routine.nope]
run = "nope"
every = "1h"
[routine.both]
run = "deps"
command = ["x"]
every = "1h"
[routine.nolist]
command = "x"
every = "1h"
[routine.late]
run = "deps"
every = 12345678901234567890
`,
  );
  expect(check("Routines missing invalid invalid invalid invalid invalid", 1)).toContain(`
  missing  ${loop}
  invalid  routine "bad name": a name is letters, digits, - and _, at most 64 of them
  invalid  routine nope: no built-in nope (lib/routine/<name>.sh)
  invalid  routine both: run and command are both set
  invalid  routine nolist: command must be a list of strings, like ["~/bin/check", "--json"]
  invalid  routine late: every must be <n>m, <n>h or <n>d, at least 1m, not 12345678901234567890`);
  writeFileSync(config, head + valid);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".loop.lock");
  const tick = join(dir, "tick.json");
  writeFileSync(lock, "");
  writeFileSync(tick, '{"at":1765000000}\n');
  env.TZ = "Asia/Kolkata";
  expect(check("Routines missing ok ok", 1)).toContain(
    "  missing  routine loop: not running (last tick 2025-12-06 11:16); ",
  );
  const holder = await hold(host, lock);
  expect(check("Routines ok ok ok", 0)).toContain("\n  ok  routine loop: running, last tick 2025-12-06 11:16\n");
  writeFileSync(tick, '{"at":"soon"}\n');
  expect(check("Routines ok ok ok", 0)).toContain("\n  ok  routine loop: running, never ticked\n");
  await stop(holder);
  check("Routines missing ok ok", 1);
  writeFileSync(config, `${head}[routine.disp]\nrun = "entire-dispatch"\nat = "08:00"\n`);
  mkdirSync(join(dir, "disp"));
  const left = join(dir, "disp/left-out");
  writeFileSync(left, "gh/o/e (in eu, not us)\n");
  expect(check("Routines missing ok warning", 1)).toContain(`
  ok  routine disp: at 08:00
  warning  routine disp: its last dispatch left out gh/o/e (in eu, not us); a dispatch takes at most 5 repos, in one jurisdiction`);
  writeFileSync(left, "");
  check("Routines missing ok", 1);
});

it("the first pi of a shell that never finishes: doctor, on a terminal, waits 10 s, gives the shell none and ends its job", (ctx) => {
  if (process.platform !== "linux") ctx.skip("script -c and /dev/tty as on Linux");
  const { home, env, bin, need, setup, doctor } = doctorHost(ctx);
  need(ctx, "script", "setsid", "timeout");
  const tty = setup("command -v script");
  for (const name of ["setsid", "timeout"]) symlinkSync(setup(`command -v ${name}`), join(bin, name));
  const shell = join(home, "shells/bash");
  mkdirSync(dirname(shell));
  writeFileSync(shell, '#!/bin/bash -p\n[ "$1" = -ic ] || exit 9\n. "$HOME/.bashrc"\neval "$2"\n', { mode: 0o777 });
  writeFileSync(
    join(home, ".bashrc"),
    `for fd in 0 1 2; do [ -t "$fd" ] && echo "$fd" >>"$HOME/tty"; done
(: </dev/tty) 2>/dev/null && echo ctty >>"$HOME/tty"
sleep 60 & echo $! >>"$HOME/jobs"
wait
`,
  );
  env.DESK_SHELL = shell;
  // The rc's sleeps end with the case even when a check below fails first.
  onTestFinished(() => {
    const jobs = join(home, "jobs");
    for (const job of existsSync(jobs) ? readFileSync(jobs, "utf8").split("\n") : []) {
      try {
        if (job) process.kill(Number(job), "SIGKILL");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
    }
  });
  const seconds = () => Math.floor(Date.now() / 1000);
  const started = seconds();
  const output = doctor("node", { shell: "/bin/sh", tty }).bytes.replaceAll("\r", "").replace(/\n+$/, "");
  const elapsed = seconds() - started;
  expect(elapsed).toBeGreaterThanOrEqual(10);
  expect(elapsed).toBeLessThan(20);
  expect(output).toContain("doctor-on-a-tty");
  expect(output).toContain(
    `  unchecked  an interactive bash's pi: ${Buffer.from(shell).toString("latin1")} -ic gave no answer within 10 s`,
  );
  expect(existsSync(join(home, "tty"))).toBe(false);
  setup(
    `while read -r job; do ! kill -0 "$job" 2>/dev/null || { echo "the rc's job $job outlived its doctor"; exit 1; }; done <"$HOME/jobs"`,
  );
});
