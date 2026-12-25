// Two doctors on the same host. Only the stand-ins and the utilities below
// are on their PATH; setup can still copy files and read the real Bash lists.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

export function doctorHost(ctx: TestContext) {
  const { dir, home, env, need, needNode, run, start } = isolate();
  need(ctx, "jq");
  needNode();
  // Bats made the case's folders with mkdir and its node and systemd-run with a
  // shell write and chmod +x, all under the umask; a doctor can stat a mode.
  // The case's own folder stays 0700: it may sit straight in a shared /tmp.
  for (const path of ["home", "bin", "tmp", "system-tmp", "bin/node", "bin/systemd-run"])
    chmodSync(join(dir, path), 0o777 & ~process.umask());
  const bin = join(dir, "tools");
  const util = join(dir, "util");
  const share = join(home, ".local/share/bercail");
  const config = join(home, ".config/bercail/config.toml");
  const herdr = join(home, ".config/herdr-app");
  const profile = join(share, "pi");
  const state = join(home, ".local/state/bercail");
  const guard = join(state, "guard-warnings.jsonl");
  const dead = join(state, "fallback-dead.jsonl");
  for (const path of [bin, util, dirname(config), share]) mkdirSync(path, { recursive: true });

  function setup(script: string, ...args: string[]) {
    const { status, output } = run(["bash", "-ec", script, "setup", ...args], { cwd: ROOT });
    expect(status, output).toBe(0);
    return output.replace(/\n+$/, "");
  }
  setup(
    `for cmd in bash sh env cat sed grep awk jq mktemp dirname basename uname cmp sort head tail tr wc cut \
      date rm mkdir ls readlink find stat id sleep touch chmod ln cp mv; do
      ! command -v "$cmd" >/dev/null || ln -s "$(command -v "$cmd")" "$1/$cmd"
    done`,
    util,
  );
  symlinkSync(join(dir, "bin/node"), join(util, "node"));

  // Command substitution drops NULs and trailing LFs. Compare the remaining
  // bytes before decoding: src<ff> and src<U+FFFD> are different directories.
  function doctor(
    which: "bash" | "node" | "bin",
    options: { client?: boolean; hc?: string; cwd?: string; merge?: boolean; shell?: string; tty?: string } = {},
  ) {
    const child: NodeJS.ProcessEnv = { ...env, PATH: `${bin}:${util}` };
    if (!options.client) {
      child.SHELL = options.shell ?? "/bin/bash";
      if (which === "node") child.BERCAIL_ROOT = ROOT;
    }
    if (options.hc !== undefined) child.HC_BIN = options.hc;
    const command = {
      bash: `set -euo pipefail; source "$ROOT/lib/common.sh"; for n in "\${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$n.sh"; done; cmd_doctor`,
      node: options.tty
        ? `exec "$1" -qec '[ -t 0 ] && [ -t 1 ] && echo doctor-on-a-tty; SHELL="$DESK_SHELL" exec node "$BERCAIL_ROOT/src/main.ts" doctor' /dev/null 2>&1`
        : `exec node "$ROOT/src/main.ts" doctor${options.merge ? " 2>&1" : ""}`,
      bin: `exec "$ROOT/bin/bercail" doctor >"$HOME/../out"`,
    };
    const args = ["-c", command[which]];
    if (options.tty) args.push("doctor", options.tty);
    const result = spawnSync("bash", args, {
      cwd: options.cwd ?? ROOT,
      env: child,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "latin1",
      timeout: 120_000,
      // Unbounded, as a shell's $(...) is: a long report must reach the comparison.
      maxBuffer: Infinity,
    });
    if (result.error) throw result.error;
    const stdout = which === "bin" ? readFileSync(join(dir, "out"), "latin1") : result.stdout;
    const bytes = stdout.replaceAll("\0", "").replace(/\n+$/, "");
    // A shell's $?: 128 and the signal's number when one ended it, as Bats compared them.
    const status = result.status ?? 128 + (result.signal ? constants.signals[result.signal] : 0);
    return { status, bytes, output: Buffer.from(bytes, "latin1").toString(), pid: result.pid };
  }

  function sameAsBash(options: { client?: boolean; cwd?: string } = {}) {
    const bash = doctor("bash", options);
    const compiled = doctor("node", { ...options, merge: !options.client });
    expect(compiled.bytes).toBe(bash.bytes);
    expect(compiled.status).toBe(bash.status);
    return { ...compiled, bashOutput: bash.output };
  }

  // 0777 under the umask: the mode a shell write and chmod +x give, as in Bats.
  function script(name: string, body: string) {
    writeFileSync(resolve(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o777 });
  }
  function tool(name: string, version = "") {
    script(name, `echo "${version}"`);
  }
  function sourceTree(source: string, helper: string | Buffer) {
    mkdirSync(join(source, "config/worktrunk"), { recursive: true });
    writeFileSync(join(source, "install.sh"), "");
    writeFileSync(join(source, "config/worktrunk/herdr-layout.sh"), helper);
  }
  function installedHelper(helper: string | Buffer) {
    mkdirSync(join(home, ".config/worktrunk"), { recursive: true });
    writeFileSync(join(home, ".config/worktrunk/herdr-layout.sh"), helper);
  }
  function updateNotes(path: string, cache: string, notes: string) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "update-notes-cache.md"), cache);
    writeFileSync(join(path, "update-notes.json"), notes);
  }
  function installedMods(path: string, mods: string) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "installed.json"), mods);
  }
  const piMin = () => setup(`jq -r '.[] | select(.name == "pi") | .min' "$ROOT/lib/deps.json"`);
  const bridgePin = () =>
    setup(`jq -r '.[] | select(.name == "pi-claude-bridge") | "\\(.source)@\\(.known)"' "$ROOT/lib/deps.json"`);
  function bridgeSettings() {
    mkdirSync(join(home, ".pi/agent"), { recursive: true });
    setup(`jq -n --arg pin "$1" '{packages: [$pin]}' >"$HOME/.pi/agent/settings.json"`, bridgePin());
  }
  function claudeLogin(exit: number) {
    Object.assign(env, {
      FAKE_STATUS_EXIT: String(exit),
      FAKE_STATUS_METHOD: "claude.ai",
      BERCAIL_CANARY: "kept",
      ANTHROPIC_API_KEY: "synthetic-key",
      ANTHROPIC_BASE_URL: "https://synthetic.invalid",
      ANTHROPIC_AUTH_TOKEN: "",
    });
    script(
      "claude",
      `[ "$*" = 'auth status --json' ] && [ "$BERCAIL_CANARY" = kept ] || exit 9
[ -z "\${ANTHROPIC_API_KEY+x}\${ANTHROPIC_BASE_URL+x}\${ANTHROPIC_AUTH_TOKEN+x}" ] || exit 9
printf '{"loggedIn":true,"authMethod":"%s","email":"synthetic@example.invalid"}\\n' "$FAKE_STATUS_METHOD"
echo synthetic-stderr >&2
exit "$FAKE_STATUS_EXIT"`,
    );
  }
  function deployedProfile() {
    setup(`source "$ROOT/lib/common.sh"
      source "$ROOT/lib/bstack.sh"
      for rel in "\${BSTACK_PI_RENDERED[@]}" extensions/fallback.ts extensions/model-pin.ts extensions/provider-error.ts extensions/exa.ts extensions/web-search.ts extensions/guard.ts \
        guard-ask.ts web-holder.ts extensions/siblings.ts extensions/actor.ts extensions/review.ts "$BSTACK_PI_EMPHASIS" "\${BSTACK_PI_WEB_FETCH[@]}" models lead.json review.json web-reader.json roles.json; do
        mkdir -p "$(dirname "$BSTACK_PI_DIR/$rel")"
        : >"$BSTACK_PI_DIR/$rel"
      done`);
    writeFileSync(
      join(profile, "models"),
      "claude=\nfable=\ngpt=\nopencode=opencode-go/kimi-k3.1-pro\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
    );
  }

  function healthyHost() {
    for (const name of ["hc", "git", "bd", "fzf", "bgrep", "my-review"]) tool(name);
    script(
      "pi",
      `case "$*" in
  --version) echo '${piMin()}';;
  '--offline -ne -e ${bridgePin()} --list-models') if [ -n "\${FAKE_PI_MODELS:-}" ]; then printf 'provider model context max-out thinking\\n'; printf '%b' "\$FAKE_PI_MODELS"; else printf 'provider model context max-out thinking\\nclaude-bridge sample 1 1 no\\nopenai gpt-6.3-astra 1 1 yes\\nopenai gpt-6.10-astra 1 1 yes\\nopencode-go kimi-k3.1-pro 1 1 yes\\n'; fi; printf '%b' "\${FAKE_NEW_MODELS:-}";;
  '--offline -ne --list-models') printf 'provider model context max-out thinking\\nopenai gpt-6.3-astra 1 1 yes\\nopenai gpt-6.2-sol 1 1 yes\\n'; printf '%b' "\${FAKE_NEW_MODELS:-}";;
  'auth check --provider openai --no-refresh --json') printf '%s\\n' "\${FAKE_OPENAI_STATUS:-null}";;
  *) exit 1;;
esac`,
    );
    bridgeSettings();
    claudeLogin(0);
    tool("wt", "wt v0.83.0");
    tool("herdr-app", "herdr-app 9007199254740992.9 (build 9007199254740994.0)");
    writeFileSync(join(home, ".bashrc"), "# >>> bercail\n# <<< bercail\n");
    sourceTree(join(share, "release"), "helper\n");
    installedHelper("helper\n");
    mkdirSync(join(herdr, "layouts"), { recursive: true });
    writeFileSync(join(dir, "layout.json"), "{ not json");
    symlinkSync(join(dir, "layout.json"), join(herdr, "layouts/bercail.json"));
    setup(
      `cp -R "$ROOT/bercail/mods" "$1/"
      ln -sf "$ROOT/bercail/mods/bercail-pane/LICENSE" "$1/mods/bercail-pane/LICENSE"
      cp "$ROOT/bercail/keys.json" "$1/"
      mkdir -p "$2/herdr-app"
      jq --argjson more '{"ctrl-shift-c":"x","new-key":"a\\nb\\r","ctrl-shift-r":{"was":[1]}}' '.["layout:bercail"] += $more' "$ROOT/bercail/keys.json" >"$2/herdr-app/keys.json"`,
      herdr,
      share,
    );
    updateNotes(herdr, "## [9007199254740993.1] - a\n## [9007199254740993.01]\n", '{"last_run":"9007199254740993.0"}');
    installedMods(herdr, '{"spaces":{"main.js":"new"},"agents":{"main.js":"1cf79c0c5f578fcd"}}');
    setup(`source "$ROOT/lib/common.sh"
      mkdir -p "$HOME/.pi/agent/skills"
      for id in "\${BERCAIL_SKILL_IDS[@]}"; do
        mkdir -p "$HOME/.agents/skills/$id"
        cp "$ROOT/skills/$id/SKILL.md" "$HOME/.agents/skills/$id/"
        ln -s "$HOME/.agents/skills/$id" "$HOME/.pi/agent/skills/$id"
      done`);
    deployedProfile();

    const ago = (seconds: number) => setup(`jq -nr 'now - ${seconds} | todate'`);
    const early = ago(7200);
    const late = ago(60);
    mkdirSync(state, { recursive: true });
    writeFileSync(
      dead,
      `{"at":"${ago(86460)}","provider":"claude-bridge","model":"m","reason":"expired"}
not json
{"at":"${late}","provider":"openai","model":"openai/a","reason":"newest"}
{"at":"${early}","provider":"openai","model":"openai/b","reason":"402 out of credits"}
{"at":"${late}","provider":"anthropic","model":"anthropic/c","reason":"no credits"}
`,
    );
    writeFileSync(
      guard,
      `{"at":"${ago(604860)}","kind":"refusal","reasons":["old"]}
not json
{"at":"${late}","kind":"warning","reasons":["ran","lost track"]}
{"at":"${early}","kind":"warning","reasons":["ran"]}
{"at":"${late}","kind":"refusal","reasons":["blocked"]}
`,
    );
    // Only here can realpath distinguish Pi's relative link from its own folder.
    setup(
      `ln -s "$(command -v realpath)" "$1/realpath"
      rm "$HOME/.pi/agent/skills/why" "$HOME/.pi/agent/skills/how"
      ln -s ../../../.agents/skills/why "$HOME/.pi/agent/skills/why"
      mkdir "$HOME/.pi/agent/skills/how"`,
      util,
    );
    mkdirSync(join(home, ".config/hypr"), { recursive: true });
    writeFileSync(join(dir, "bindings.lua"), "-- herdr-app\n");
    symlinkSync(join(dir, "bindings.lua"), join(home, ".config/hypr/bindings.lua"));
    writeFileSync(
      config,
      `[layout]
review = "my-review --flag"
colour = "red"
[git]
"~/Work/a" = "gh"
"~/Work/b" = "svn"
[policy."~/Work/a"]
push = "main"
merge_style = "squash"
[broken
`,
    );
    return { early, late };
  }
  return {
    dir,
    home,
    env,
    need,
    start,
    state,
    bin,
    util,
    share,
    config,
    herdr,
    profile,
    guard,
    dead,
    setup,
    doctor,
    sameAsBash,
    script,
    tool,
    sourceTree,
    installedHelper,
    updateNotes,
    installedMods,
    piMin,
    bridgePin,
    bridgeSettings,
    claudeLogin,
    deployedProfile,
    healthyHost,
  };
}
