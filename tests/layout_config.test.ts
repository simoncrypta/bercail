// Layout defaults, the review command, and the CLI that reads and writes them.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { problems } from "../src/platform/config.ts";
import { records } from "../src/platform/toml.ts";
import { DOCTOR, shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, bin, env, source, need } = shellChild();
  const home = join(dir, "home");
  const config = join(home, ".config/bercail/config.toml");
  mkdirSync(join(home, ".config"));
  // Leave the case bin off PATH unless the invocation asks for it.
  env.BATS_TEST_TMPDIR = dir;
  const { direct, predicate, bash, stdout, ok, localOut, assignOut } = await source(`{
    for lib in common detect deps config; do source "$ROOT/lib/$lib.sh"; done
    export INSTALL_SRC="$ROOT"
    export BERCAIL_CONFIG_DIR="$XDG_CONFIG_HOME/bercail"
    export BERCAIL_USER_CONFIG="$BERCAIL_CONFIG_DIR/config.toml"
    unset EDITOR
    YES=1 DRY_RUN=0
    info() { :; }
    warn() { printf '%s\\n' "$*" >&2; }
  }`);
  // When a substitution supplies an argument to an assertion only its text counts.
  const text = (command: string) => direct(`printf -v _sc_out %s "$(${command})"`);
  // Match in the shell that sourced the libraries: shopt (notably nocasematch) applies here too.
  async function equal(actual: string | number, expected: string, context = "") {
    expect(
      await predicate('[[ "$1" == "$2" ]]', expected, String(actual)),
      `${context} expected '${expected}', got '${actual}'`,
    ).toBe(true);
  }
  const contains = (actual: string, needle: string) => predicate('[[ "$1" == *"$2"* ]]', actual, needle);
  function writeConfig(contents: string) {
    mkdirSync(join(home, ".config/bercail"), { recursive: true });
    writeFileSync(config, contents);
  }
  // A host with every tool but tuicr. Hunk predates the version bercail used to require.
  async function doctorWithHunkReview() {
    await direct(`case_dir="$BATS_TEST_TMPDIR/doctor-hunk"
      mkdir -p "$case_dir/bin" "$case_dir/home/.config/bercail"
      printf '[layout]\\nreview = "hunk"\\n' >"$case_dir/home/.config/bercail/config.toml"
      source "$ROOT/tests/tool_path.sh"
      tool_path "$case_dir/bin" jq dirname awk
      for cmd in herdr-app hc git wt bd fzf bgrep pi; do ln -s /bin/true "$case_dir/bin/$cmd"; done
      for tool in curl mise; do
        printf '#!/bin/sh\\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\\nexit 127\\n' "$tool" >"$case_dir/bin/$tool"
        chmod +x "$case_dir/bin/$tool"
      done
      printf '#!/bin/sh\\necho hunk 0.1.0\\n' >"$case_dir/bin/hunk"
      chmod +x "$case_dir/bin/hunk"`);
    return bash(`HOME="$case_dir/home" XDG_CONFIG_HOME="$case_dir/home/.config" \
      BERCAIL_CONFIG_DIR="$case_dir/home/.config/bercail" BERCAIL_USER_CONFIG="$case_dir/home/.config/bercail/config.toml" \
      PATH="$case_dir/bin" ${DOCTOR}`);
  }
  async function commands() {
    const list = await direct(
      String.raw`while IFS= read -r cmd; do _sc_out+="$cmd"$'\n'; done < <(sed -n '/^main() {/,/^}/s/^    \([a-z-]*\)[)|].*/\1/p' "$ROOT/bin/bercail")`,
    );
    return list.split("\n").slice(0, -1);
  }
  async function usage(args: string, error: string, fromHome = false) {
    const cli = 'bash "$ROOT/bin/bercail" "$@" 2>"$BATS_TEST_TMPDIR/err"';
    const { status, output } = await stdout(fromHome ? `cd "$HOME" && ${cli} </dev/null` : cli, ...args.split(" "));
    expect(status, args).toBe(2);
    expect(output, args).toBe("");
    await equal(await text('cat "$BATS_TEST_TMPDIR/err"'), error, args);
  }
  return {
    dir,
    bin,
    home,
    config,
    need,
    direct,
    predicate,
    bash,
    stdout,
    localOut,
    assignOut,
    ok,
    text,
    equal,
    contains,
    writeConfig,
    doctorWithHunkReview,
    commands,
    usage,
  };
}

it("detect_shell_name and shell_rc_for follow the SHELL variable", async () => {
  const { direct, text, equal, predicate } = await fixture();
  for (const shell of ["zsh", "bash"]) {
    await direct(`SHELL=/bin/${shell}`);
    await equal(await text("detect_shell_name"), shell);
    expect(await predicate('[[ "$HOME/.$1rc" == "$(shell_rc_for "$1")" ]]', shell), shell).toBe(true);
  }
});

it("a new install writes [bstack] with the gpt lead and no switch or agent command", async () => {
  const { direct, contains } = await fixture();
  async function checkLead(config: string) {
    expect(await contains(config, "[bstack]"), config).toBe(true);
    expect(await contains(config, 'lead = "gpt"'), config).toBe(true);
    expect(await contains(config, "enabled"), config).toBe(false);
  }
  const config = await direct('cfg="$(default_user_config)"\n_sc_out=$cfg');
  await checkLead(config);
  expect(await contains(config, "command = "), config).toBe(false);
  await checkLead(await direct('cfg="$(BSTACK_NEW_INSTALL=0 default_user_config)"\n_sc_out=$cfg'));
});

it("prompt_user_config writes the default review and [bstack] with no switch", async () => {
  const { direct, text, equal, predicate } = await fixture();
  await direct("YES=1\nprompt_user_config");
  await equal(await text("read_layout_review"), "tuicr");
  expect(await predicate(`grep -q 'lead = "gpt"' "$BERCAIL_USER_CONFIG"`)).toBe(true);
  expect(await predicate('grep -q enabled "$BERCAIL_USER_CONFIG"')).toBe(false);
});

it("default config turns on tuicr review with auto_review and pins no editor", async () => {
  const { text, predicate, contains } = await fixture();
  expect(await contains(await text("default_user_config"), 'review = "tuicr"')).toBe(true);
  expect(await contains(await text("default_user_config"), "auto_review = true")).toBe(true);
  expect(await predicate(`[[ "$(default_user_config)" != *'editor = "fresh"'* ]]`)).toBe(true);
});

it("read_layout_review is tuicr with no config, hunk diff for hunk, and any other command as written", async () => {
  const { text, equal, writeConfig } = await fixture();
  await equal(await text("read_layout_review"), "tuicr");
  writeConfig('[bstack]\nreview = "not this one"\n[layout]\nreview = "hunk"\n');
  await equal(await text("read_layout_review"), "hunk diff");
  writeConfig('[layout]\nreview = "lazygit --diff"\n');
  await equal(await text("read_layout_review"), "lazygit --diff");
});

it("doctor takes the configured review command as it is: no tuicr, no minimum version", async () => {
  const { doctorWithHunkReview, contains } = await fixture();
  const { output } = await doctorWithHunkReview();
  expect(output).toMatch(/^  ok  hunk \(\S+\) \(configured review\)$/m);
  expect(await contains(output, "missing  tuicr"), output).toBe(false);
  expect(await contains(output, "required >="), output).toBe(false);
});

it("doctor names the config keys nothing reads, a [git] value that is no backend, and a line it cannot read", () => {
  const config = `[layout]
review = "tuicr"
reveiw = "hunk"
[bstack]
harness = "pi"
lead = "claude"
[agent]
command = "pi"
[shep]
session = "agent:sheep:main"
backend = "pi"
rollover = true
oops
[git]
"~/Work/a.b" = "gh"
"~/Work/c" = "github"
[policy."~/Work/a.b"]
commit = "allow"
merge = "yes"
[policy]
commit = "allow"
[desk_secrets."~/Work/a.b"]
op_service_account = "~/.config/bercail/secrets/a.op"
token = "ops_x"
`;
  expect(problems(records(config))).toEqual([
    "unknown  [layout] reveiw (nothing reads it)",
    "unknown  [bstack] harness (nothing reads it)",
    "unknown  [agent] command (nothing reads it)",
    "unknown  [shep] session (nothing reads it)",
    "unknown  [shep] backend (nothing reads it)",
    "unread  config.toml line 13: not a key = value line",
    'unknown  [git] "~/Work/c" = github (use gh, gt, origin, or entire)',
    'unknown  [policy."~/Work/a.b"] commit (nothing reads it)',
    'unknown  [policy."~/Work/a.b"] merge (nothing reads it)',
    "unknown  [policy] commit (nothing reads it)",
    'unknown  [desk_secrets."~/Work/a.b"] token (nothing reads it)',
  ]);
});

it("doctor has nothing to say about the config docs/config.md shows, the example, or a new install's", async () => {
  const { config, direct, ok } = await fixture();
  await direct(`mkdir -p "$BERCAIL_CONFIG_DIR"
    awk '/^\`\`\`toml$/ { on = 1; next } /^\`\`\`$/ { exit } on' "$ROOT/docs/config.md" >"$BERCAIL_USER_CONFIG"`);
  expect(await ok("grep", "-q", "^\\[shep\\]", config)).toBe(true);
  const said = () => problems(records(readFileSync(config, "utf8")));
  expect(said()).toEqual([]);
  await direct('cp "$ROOT/config/bercail/config.toml.example" "$BERCAIL_USER_CONFIG"');
  expect(said()).toEqual([]);
  await direct('default_user_config >"$BERCAIL_USER_CONFIG"');
  expect(said()).toEqual([]);
});

it("bercail config set from a terminal writes through a link, keeping it and its mode; with no terminal it writes nothing", async (ctx) => {
  const { need, direct, localOut, bash, text, predicate, equal, contains } = await fixture();
  need(ctx, "node");
  await localOut("child");
  await direct(
    `printf '#!/bin/sh\\nexec %q "$@"\\n' "$1" >"$BATS_TEST_TMPDIR/bin/node"
    cfg="$BERCAIL_USER_CONFIG" real="$BATS_TEST_TMPDIR/dotfiles/config.toml"
    mkdir -p "$BERCAIL_CONFIG_DIR" "$BATS_TEST_TMPDIR/dotfiles"
    printf '[shep]\\nrollover = false # mine\\n' >"$real"
    chmod 600 "$real"
    ln -s "$real" "$BERCAIL_USER_CONFIG"`,
    process.execPath,
  );
  const set = 'bash "$ROOT/bin/bercail" config set shep rollover true';
  const { status, output } = await bash(`${set} </dev/null`);
  expect(status, output).toBe(1);
  expect(await contains(output, "only from their terminal or on Shep's Decisions card"), output).toBe(true);
  await equal(await text('cat "$real"'), "[shep]\nrollover = false # mine");

  // util-linux script gives the command a tty. Strip CRs just as on_tty does.
  need(ctx, "script");
  const diff = await direct(`out="$(
    code=0
    tty="$(SHELL=/bin/bash script -qec "$(printf '%q ' ${set})" /dev/null </dev/null)" || code=$?
    printf '%s\\n' "\${tty//$'\\r'/}"
    exit "$code"
  )"
  _sc_out=$out`);
  expect(await predicate(`[[ "$1" == "--- $cfg -> $real\n+++ $cfg -> $real\n"* ]]`, diff), diff).toBe(true);
  expect(await contains(diff, "\n-rollover = false # mine\n+rollover = true # mine"), diff).toBe(true);
  await equal(await text('cat "$real"'), "[shep]\nrollover = true # mine");
  expect(await predicate('[[ -L "$BERCAIL_USER_CONFIG" && "$(stat -c %a "$real")" == 600 ]]')).toBe(true);
});

it("an unknown command, asked for help or not, is one line on stderr and exits 2", async () => {
  const { usage, localOut } = await fixture();
  await localOut("child");
  for (const args of ["nope", "nope --help", "nope -h", "\\150elp --help", "-- -h", "-- --help"]) {
    await usage(args, `error: unknown command: ${args.split(" ")[0]}; run bercail help`);
  }
});

it("bercail help lists each command bercail dispatches", async () => {
  const { direct, commands, predicate } = await fixture();
  await direct('help="$(bash "$ROOT/bin/bercail" help)"');
  expect(await predicate('[[ "$help" == "bercail v$BERCAIL_VERSION\nBuild: $(bercail_build_id)\n"* ]]')).toBe(true);
  for (const args of ["-h --help", "-h --", "--help -- bogus"]) {
    expect(
      await predicate('out="$(bash "$ROOT/bin/bercail" "$@")" && [[ "$help" == "$out" ]]', ...args.split(" ")),
    ).toBe(true);
  }
  for (const cmd of await commands()) {
    expect(await predicate('grep -q "^  $1 " <<<"$help"', cmd), cmd).toBe(true);
  }
});

it("the native executable does not advertise the launcher's sandbox", async () => {
  const { bash } = await fixture();
  const native = (...args: string[]) => bash('"$1" "$ROOT/src/main.ts" "${@:2}"', process.execPath, ...args);
  const root = await native("--help");
  expect(root.status, root.output).toBe(0);
  expect(root.output).not.toMatch(/^\s*sandbox\s/m);
  expect((await native("help", "sandbox")).status).toBe(2);
});

it("--version and -v print the same version as version", async () => {
  const { bash } = await fixture();
  const version = await bash('bash "$ROOT/bin/bercail" version');
  expect(version.status, version.output).toBe(0);
  expect(version.output).toMatch(/^bercail \S+ \S+$/);
  for (const flag of ["--version", "-v"]) expect(await bash('bash "$ROOT/bin/bercail" "$1"', flag)).toEqual(version);
});

it("a bash usage error is its one line on stderr, with its command's prefix, and exits 2", async () => {
  const { usage, localOut } = await fixture();
  await localOut("child");
  for (const [args, error] of [
    ["sandbox", "error: usage: bercail sandbox DIR -- CMD [ARGS...]"],
    ["bstack status x", "error: unknown option: x"],
    ["update --bogus", "error: unknown option: --bogus"],
    ["shep brief", "bercail shep: usage: bercail shep brief ISSUE [--repo DIR] [--budget CHARS]"],
    ["todo step", "bercail todo: usage: bercail todo step FILE#STEP [--repo DIR]"],
    ["policy show --bogus", "bercail policy: unknown option: --bogus"],
    ["describe nope --bogus", "bercail describe: unknown option: --bogus"],
    ["describe nope --out", "bercail describe: --out takes the file to write the text to"],
    ["policy init --repo", "bercail policy: --repo requires a value"],
    ["scratch sweep --days 0", "error: --days takes a whole number of days, 1 to 3650: 0"],
    ["shep board x", "bercail shep: usage: bercail shep board [--json]"],
    ["shep queue --json x", "bercail shep: usage: bercail shep queue [--repo DIR] [--json]"],
    ["shep board-snapshot x", "bercail shep: usage: bercail shep board [--json]"],
    ["review-pr run --stack", "error: --stack needs a value"],
    [
      "review-pr ui --head",
      "bercail review-pr: Missing value for flag --head. Expected: string; run bercail review-pr --help",
    ],
  ] as const)
    await usage(args, error, true);
});

it("help job show and both help flags show the leaf's options, not its parent's help", async () => {
  const { bash } = await fixture();
  const leaf = await bash('bash "$ROOT/bin/bercail" help job show');
  expect(leaf.status, leaf.output).toBe(0);
  expect(leaf.output).toContain("bercail job show");
  for (const flag of ["--repo", "--json"]) expect(leaf.output).toContain(flag);
  for (const flag of ["--help", "-h"]) expect(await bash('bash "$ROOT/bin/bercail" job show "$1"', flag)).toEqual(leaf);
  for (const suffix of ["", " -- -h"])
    expect((await bash(`bash "$ROOT/bin/bercail" help job shwo${suffix}`)).status).toBe(2);
  const parent = await bash('bash "$ROOT/bin/bercail" job --help');
  expect(parent.status, parent.output).toBe(0);
  expect(parent.output).not.toBe(leaf.output);
  expect((await bash('bash "$ROOT/bin/bercail" help review-pr gather')).status).toBe(2);
  const question = await bash('bash "$ROOT/bin/bercail" help shep question expire');
  expect(question.status).toBe(0);
  expect(await bash('bash "$ROOT/bin/bercail" shep question expire -h')).toEqual(question);
  if (process.platform === "linux") expect((await bash('bash "$ROOT/bin/bercail" help >/dev/full')).status).toBe(1);
});

it("help resolves verbs whose parent parses its own words", async () => {
  const { bash } = await fixture();
  for (const path of ["guard check", "shep mistake group", "todo target add"]) {
    const leaf = await bash(`bash "$ROOT/bin/bercail" help ${path}`);
    expect(leaf.status, leaf.output).toBe(0);
    expect(await bash(`bash "$ROOT/bin/bercail" ${path} --help`)).toEqual(leaf);
  }
});

it("a --help or -h before -- runs nothing, even if compiled help is missing or fails", async () => {
  const { bin, dir, direct, stdout, localOut, assignOut, commands, predicate, text, equal } = await fixture();
  await localOut("child");
  for (const tool of ["hc", "pi", "npm", "curl", "mise", "tuicr", "wt", "bd", "claude"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"${dir}/calls"\n`, { mode: 0o777 });
  }
  await direct(`printf '#!/bin/sh\\nexec %q "$@"\\n' "$1" >"$BATS_TEST_TMPDIR/bin/node"`, process.execPath);
  // Deployed: no install.sh beside it, no compiled bercail, and lib under HOME.
  const before = await direct(`deployed="$BATS_TEST_TMPDIR/deployed/bercail"
    mkdir -p "$BATS_TEST_TMPDIR/deployed" "$HOME/.local/share/bercail"
    cp "$ROOT/bin/bercail" "$deployed"
    cp -RL "$ROOT/lib" "$HOME/.local/share/bercail/lib"
    exe="$HOME/.local/share/bercail/lib/libexec/bercail"
    mkdir -p "\${exe%/*}"
    printf '#!/bin/sh\\necho failed >&2\\nexit 1\\n' >"$exe"
    before="$(find "$HOME" | sort)"
    _sc_out=$before`);
  const asks = (await commands()).flatMap((cmd) => [`${cmd} --help`, `${cmd} -h`]);
  asks.push("shep run --help", "shep question expire --help", "routine run verify -h", "install --client box --help");
  const run = 'cd "$HOME" && PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash';
  for (const ask of ["help", "nope --help", "nope -h", ...asks]) {
    const result = await stdout(`${run} "$deployed" "$@" 2>"$BATS_TEST_TMPDIR/err"`, ...ask.split(" "));
    expect(result, ask).toEqual({ status: 1, output: "" });
    expect(readFileSync(join(dir, "err"), "utf8"), ask).toMatch(/^[^\n]+\n$/);
  }
  expect((await assignOut(`${run} "$deployed" nope 2>&1`)).status).toBe(2);
  await direct('chmod +x "$exe"');
  expect(await assignOut(`${run} "$deployed" reconfigure --help 2>&1`)).toEqual({ status: 1, output: "failed" });
  for (const ask of asks.filter((arg) => !/^\S+ -h$/.test(arg))) {
    const { status, output } = await assignOut(`${run} "$ROOT/bin/bercail" "$@" 2>&1`, ...ask.split(" "));
    expect(status, `${ask}: ${output}`).toBe(0);
    expect(output, ask).toContain(ask.startsWith("help ") ? "bercail v" : `bercail ${ask.split(" ")[0]}`);
  }
  await equal(await text('find "$HOME" | sort'), before);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/calls" ]]')).toBe(true);

  // Both update orders: old show_help ignores arguments; the old gate maps a failed lookup to exit 1.
  await direct(
    `printf '%s\\n' 'show_help() { echo root; }' 'help_commands() { echo "  version  Print version"; }' >"$HOME/.local/share/bercail/lib/help.sh"`,
  );
  for (const arg of ["nope", "nope --help"]) expect((await assignOut(`${run} "$deployed" ${arg} 2>&1`)).status).toBe(2);
  expect((await assignOut(`${run} "$deployed" -h -- 2>&1`)).status).toBe(0);
  const oldGate = 'source "$ROOT/lib/common.sh"; source "$ROOT/lib/help.sh"; help_command nope || exit 1';
  expect((await assignOut(`bash -o pipefail -c '${oldGate}' 2>&1`)).status).toBe(2);

  // Past -- the words belong to sandbox's command, even when they look like help.
  writeFileSync(join(dir, "argv"), '#!/bin/sh\nprintf "[%s]" "$@"\n', { mode: 0o777 });
  await equal(
    await direct(
      'out="$(bash "$ROOT/bin/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- "$BATS_TEST_TMPDIR/argv" --help -h)"\n_sc_out=$out',
    ),
    "[--help][-h]",
  );
});

it("ensure_tuicr_watch_config adds diff watch and keeps an existing theme", async () => {
  const { home, direct, ok } = await fixture();
  const config = join(home, ".config/tuicr/config.toml");
  mkdirSync(join(home, ".config/tuicr"));
  writeFileSync(config, 'theme = "dark"\n');
  await direct("ensure_tuicr_watch_config");
  expect(await ok("grep", "-q", 'theme = "dark"', config)).toBe(true);
  expect(await ok("grep", "-q", "diff_watch_interval_ms = 1000", config)).toBe(true);
});
