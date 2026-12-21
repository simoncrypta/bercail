// Layout defaults, the review command, and the CLI that reads and writes them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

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
      PATH="$case_dir/bin" doctor_dependencies`);
  }
  async function commands() {
    const list = await direct(
      String.raw`while IFS= read -r cmd; do _sc_out+="$cmd"$'\n'; done < <(sed -n '/^main() {/,/^}/s/^    \([a-z-]*\))$/\1/p' "$ROOT/bin/bercail")`,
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

it("a new install writes [bstack] with the claude lead and no switch or agent command", async () => {
  const { direct, contains } = await fixture();
  async function checkLead(config: string) {
    expect(await contains(config, "[bstack]"), config).toBe(true);
    expect(await contains(config, 'lead = "claude"'), config).toBe(true);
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
  expect(await predicate(`grep -q 'lead = "claude"' "$BERCAIL_USER_CONFIG"`)).toBe(true);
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
  const { doctorWithHunkReview, equal, contains } = await fixture();
  const { status, output } = await doctorWithHunkReview();
  await equal(status, "0", output);
  expect(await contains(output, "ok  hunk"), output).toBe(true);
  expect(await contains(output, "missing  tuicr"), output).toBe(false);
  expect(await contains(output, "required >="), output).toBe(false);
});

it("doctor names the config keys nothing reads, a [git] value that is no backend, and a line it cannot read", async () => {
  const { writeConfig, localOut, stdout, equal } = await fixture();
  await localOut("shell");
  writeConfig(`[layout]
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
`);
  const { status, output } = await stdout("doctor_config");
  expect(status, output).toBe(0);
  await equal(
    output,
    `  unknown  [layout] reveiw (nothing reads it)
  unknown  [bstack] harness (nothing reads it)
  unknown  [agent] command (nothing reads it)
  unknown  [shep] session (nothing reads it)
  unknown  [shep] backend (nothing reads it)
  unread  config.toml line 13: not a key = value line
  unknown  [git] "~/Work/c" = github (use gh, gt, origin, or entire)
  unknown  [policy."~/Work/a.b"] commit (nothing reads it)
  unknown  [policy."~/Work/a.b"] merge (nothing reads it)
  unknown  [policy] commit (nothing reads it)
  unknown  [desk_secrets."~/Work/a.b"] token (nothing reads it)`,
  );
});

it("doctor has nothing to say about the config docs/config.md shows, the example, or a new install's", async () => {
  const { config, direct, localOut, ok, equal } = await fixture();
  await localOut("shell");
  await direct(`mkdir -p "$BERCAIL_CONFIG_DIR"
    awk '/^\`\`\`toml$/ { on = 1; next } /^\`\`\`$/ { exit } on' "$ROOT/docs/config.md" >"$BERCAIL_USER_CONFIG"`);
  expect(await ok("grep", "-q", "^\\[shep\\]", config)).toBe(true);
  const doctor = () => direct('out="$(doctor_config)"\n_sc_out=$out');
  await equal(await doctor(), "");
  await direct('cp "$ROOT/config/bercail/config.toml.example" "$BERCAIL_USER_CONFIG"');
  await equal(await doctor(), "");
  await direct('default_user_config >"$BERCAIL_USER_CONFIG"');
  await equal(await doctor(), "");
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
  for (const args of ["nope", "nope --help", "nope -h", "--version"]) {
    await usage(args, `error: unknown command: ${args.split(" ")[0]}; run bercail help`);
  }
});

it("bercail help lists each command bercail dispatches", async () => {
  const { direct, commands, predicate } = await fixture();
  await direct('help="$(bash "$ROOT/bin/bercail" help)"');
  for (const cmd of await commands()) {
    expect(await predicate('grep -q "^  $1 " <<<"$help"', cmd), cmd).toBe(true);
  }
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
    ["shep board x", "bercail shep: usage: bercail shep board"],
    ["shep queue --json x", "bercail shep: usage: bercail shep queue [--repo DIR] [--json]"],
    ["shep board-snapshot x", "bercail shep: usage: bercail shep board"],
    ["review-pr run --stack", "error: --stack needs a value"],
    [
      "review-pr ui --head",
      "bercail review-pr: Missing value for flag --head. Expected: string; run bercail review-pr --help",
    ],
  ] as const)
    await usage(args, error, true);
});

it("help that fails to print exits 1, not as an unknown command, and a name is looked up as written", async () => {
  const { bin, direct, predicate, text, equal } = await fixture();
  for (const [tool, code] of [
    ["awk", 1],
    ["cat", 1],
    ["cat", 3],
  ] as const) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexit ${code}\n`, { mode: 0o777 });
    await direct(`code=0
      PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash "$ROOT/bin/bercail" desk --help >/dev/null 2>"$BATS_TEST_TMPDIR/err" || code=$?`);
    if (tool === "cat") await direct('rm -f "$BATS_TEST_TMPDIR/bin/cat"');
    expect(await predicate('[[ "$code" -eq 1 && ! -s "$BATS_TEST_TMPDIR/err" ]]'), `${tool} exits ${code}`).toBe(true);
    if (tool === "awk") await direct('rm -f "$BATS_TEST_TMPDIR/bin/awk"');
  }
  await direct(`code=0
    bash "$ROOT/bin/bercail" '\\150elp' --help >/dev/null 2>"$BATS_TEST_TMPDIR/err" || code=$?`);
  expect(await predicate('[[ "$code" -eq 2 ]]')).toBe(true);
  await equal(await text('cat "$BATS_TEST_TMPDIR/err"'), "error: unknown command: \\150elp; run bercail help");
});

it("a --help or -h before -- prints the command's usage and exits 0, from a clone or a deployed CLI, and runs nothing", async () => {
  const { bin, dir, direct, stdout, localOut, assignOut, commands, predicate, text, equal } = await fixture();
  await localOut("child");
  for (const tool of ["hc", "pi", "npm", "curl", "mise", "tuicr", "wt", "bd", "claude"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"${dir}/calls"\n`, { mode: 0o777 });
  }
  // Deployed: no install.sh beside it, no compiled bercail, and lib under HOME.
  const before = await direct(`deployed="$BATS_TEST_TMPDIR/deployed/bercail"
    mkdir -p "$BATS_TEST_TMPDIR/deployed" "$HOME/.local/share/bercail"
    cp "$ROOT/bin/bercail" "$deployed"
    cp -RL "$ROOT/lib" "$HOME/.local/share/bercail/lib"
    before="$(find "$HOME" | sort)"
    _sc_out=$before`);
  const asks = (await commands()).flatMap((cmd) => [`${cmd} --help`, `${cmd} -h`]);
  asks.push("shep run --help", "shep question expire --help", "routine run verify -h", "install --client box --help");
  for (const cli of ["$ROOT/bin/bercail", "$deployed"]) {
    for (const ask of asks) {
      const { status, output } = await assignOut(
        `cd "$HOME" && PATH="$BATS_TEST_TMPDIR/bin:$PATH" bash "${cli}" "$@" 2>&1`,
        ...ask.split(" "),
      );
      expect(status, `${cli} ${ask}: ${output}`).toBe(0);
      expect(await predicate('[[ "$1" == "bercail ${2%% *} "* ]]', output, ask), `${cli} ${ask}: ${output}`).toBe(true);
    }
  }
  // Failing to print on a closed pipe still runs nothing.
  await direct(`mkdir -p "$BATS_TEST_TMPDIR/sigpipe"
    printf '#!/bin/sh\\nexit 141\\n' >"$BATS_TEST_TMPDIR/sigpipe/awk"
    chmod +x "$BATS_TEST_TMPDIR/sigpipe/awk"`);
  const code = await direct(`rc=0
    (cd "$HOME" && PATH="$BATS_TEST_TMPDIR/sigpipe:$BATS_TEST_TMPDIR/bin:$PATH" bash "$ROOT/bin/bercail" reconfigure --help >/dev/null 2>&1) || rc=$?
    _sc_out=$rc`);
  await equal(code, "1");
  const help = await stdout('bash "$ROOT/bin/bercail" -h --help');
  expect(help.status, help.output).toBe(0);
  expect(await predicate('[[ "$1" == "bercail v"* ]]', help.output), help.output).toBe(true);
  await equal(await text('find "$HOME" | sort'), before);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/calls" ]]')).toBe(true);

  // Past -- the words belong to sandbox's command, even when they look like help.
  writeFileSync(join(dir, "argv"), '#!/bin/sh\nprintf "[%s]" "$@"\n', { mode: 0o777 });
  await equal(
    await direct(
      'out="$(bash "$ROOT/bin/bercail" sandbox "$BATS_TEST_TMPDIR/box" -- "$BATS_TEST_TMPDIR/argv" --help -h)"\n_sc_out=$out',
    ),
    "[--help][-h]",
  );
});

it("doctor checks the Herdr app and herdr-core", async () => {
  const { doctorWithHunkReview, contains } = await fixture();
  const { output } = await doctorWithHunkReview();
  expect(await contains(output, "ok  herdr-app"), output).toBe(true);
  expect(await contains(output, "ok  hc"), output).toBe(true);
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
