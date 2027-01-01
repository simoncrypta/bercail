import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

const linux = it.skipIf(process.platform !== "linux");
const read = (path: string) => readFileSync(path, "utf8");

function fixture() {
  const { dir, env, home, run, stub } = isolate();
  const dest = join(home, ".config/bercail");
  const config = join(dest, "config.toml");
  const sink = join(dest, "notify.sink.example");
  env.INSTALL_SRC = join(dir, "install tree");
  const src = join(env.INSTALL_SRC, "config/bercail");
  const log = join(dir, "calls");
  writeFileSync(log, "");
  env.LOG = log;
  const cli = (script: string) => stub("node", `echo "$2 $3 $4" >>"$LOG"\n${script}`);
  cli(`exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`);
  const install = (script: string) =>
    run(["bash", "-euo", "pipefail", "-c", `source "$ROOT/lib/common.sh"\nsource "$ROOT/lib/config.sh"\n${script}`], {
      input: "rest of install.sh\n",
    });
  return { dir, dest, config, sink, src, env, stub, install, cli, calls: () => read(log).trim().split("\n") };
}

linux("the default is bootstrap's exact template, written once without consuming install.sh", () => {
  const { dest, config, install, calls } = fixture();
  const template = install("default_user_config");
  expect(template.status).toBe(0);
  expect(install("DRY_RUN=1 prompt_user_config")).toEqual({
    status: 0,
    output: `→ [dry-run] would write default ${config}\n`,
  });
  expect(existsSync(dest)).toBe(false);
  expect(install('umask 077; prompt_user_config; read -r rest; echo "$rest"')).toEqual({
    status: 0,
    output: `→ saved default config to ${config}\nrest of install.sh\n`,
  });
  expect(read(config)).toBe(template.output);
  expect(statSync(config).mode & 0o777).toBe(0o600);
  expect(calls().filter((call) => call === "install config default")).toHaveLength(2);
});

linux("the compiled default requires a new file; bootstrap still follows a dangling dotfile link", () => {
  const { dest, config, install } = fixture();
  mkdirSync(dest, { recursive: true });
  const mine = join(dest, "dotfile");
  symlinkSync(mine, config);
  expect(install('run_compiled install config default -- "$BERCAIL_CONFIG_DIR" <<<template').status).toBe(1);
  expect(existsSync(mine)).toBe(false);
  expect(install("prompt_user_config").status).toBe(0);
  expect(read(mine)).toBe(install("default_user_config").output);
  expect(lstatSync(config).isSymbolicLink()).toBe(true);
});

linux("a linked user config keeps its review command on update and dry run", () => {
  const { dest, config, install, calls } = fixture();
  mkdirSync(dest, { recursive: true });
  const mine = join(dest, "dotfile");
  symlinkSync(mine, config);
  for (const [review, expected] of [
    ["hunk", "hunk diff"],
    ["lazygit --diff", "lazygit --diff"],
  ] as const) {
    const text = `[layout]\nreview = "ignored"\nreview = "${review}"\n`;
    writeFileSync(mine, text);
    expect(install("prompt_user_config; DRY_RUN=1 prompt_user_config")).toEqual({
      status: 0,
      output: `→ using existing config: ${config} (review: ${expected})\n`.repeat(2),
    });
    expect(read(mine)).toBe(text);
    expect(lstatSync(config).isSymbolicLink()).toBe(true);
  }
  expect(calls()).toContain("install config default");
});

linux("shipped files skip only top-level config.toml and retire only the old sink example", () => {
  const { dest, config, sink, src, install, calls } = fixture();
  mkdirSync(join(src, "nested"), { recursive: true });
  mkdirSync(join(dest, "notify.d"), { recursive: true });
  writeFileSync(join(src, "config.toml"), "not mine");
  writeFileSync(join(src, "nested/config.toml"), "nested");
  writeFileSync(join(src, "config.toml.example"), "example");
  writeFileSync(join(src, ".linked"), "linked");
  symlinkSync(".linked", join(src, "ignored"));
  writeFileSync(config, "mine");
  writeFileSync(sink, "obsolete");
  writeFileSync(join(dest, "notify.d/mine"), "keep");
  writeFileSync(join(dest, "dotfile"), "old");
  symlinkSync("dotfile", join(dest, ".linked"));
  const example = join(dest, "config.toml.example");
  writeFileSync(example, "old", { mode: 0o600 });
  const preview = install("DRY_RUN=1 deploy_bercail_config");
  expect(preview.status, preview.output).toBe(0);
  expect(preview.output).toContain(`→ [dry-run] cp ${src}/config.toml.example -> ${example}\n`);
  expect(preview.output).toMatch(/→ \[dry-run\] rm -f .*\/notify\.sink\.example\n$/);
  expect(read(sink)).toBe("obsolete");
  expect(read(example)).toBe("old");
  expect(existsSync(join(dest, "nested"))).toBe(false);
  const deployed = install("deploy_bercail_config");
  expect(deployed.status, deployed.output).toBe(0);
  expect(read(config)).toBe("mine");
  expect(read(join(dest, "nested/config.toml"))).toBe("nested");
  expect(read(example)).toBe("example");
  expect(statSync(example).mode & 0o777).toBe(0o600);
  expect(lstatSync(join(dest, ".linked")).isSymbolicLink()).toBe(true);
  expect(read(join(dest, "dotfile"))).toBe("linked");
  expect(existsSync(join(dest, "ignored"))).toBe(false);
  expect(existsSync(sink)).toBe(false);
  expect(read(join(dest, "notify.d/mine"))).toBe("keep");
  const inode = statSync(example).ino;
  expect(install("deploy_bercail_config")).toEqual({
    status: 0,
    output: deployed.output.replaceAll("→ install:", "→ unchanged:"),
  });
  expect(statSync(example).ino).toBe(inode);
  expect(calls().filter((call) => call === "install config shipped")).toHaveLength(3);
});

linux("in POSIX mode bootstrap copies the shipped example through a dangling link", () => {
  const { src, dest, sink, env, install, calls } = fixture();
  env.POSIXLY_CORRECT = "1";
  mkdirSync(src, { recursive: true });
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(src, "config.toml.example"), "example");
  const example = join(dest, "config.toml.example");
  symlinkSync("dotfile", example);
  writeFileSync(sink, "obsolete");
  const result = install("deploy_bercail_config");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["install config probe"]);
  expect(read(join(dest, "dotfile"))).toBe("example");
  expect(lstatSync(example).isSymbolicLink()).toBe(true);
  expect(existsSync(sink)).toBe(false);
});

linux("a non-UTF-8 shipped name selects bootstrap and stays distinct from U+FFFD", () => {
  const { src, dest, sink, install, calls } = fixture();
  const raw = (dir: string) => Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0xff])]);
  mkdirSync(src, { recursive: true });
  mkdirSync(dest, { recursive: true });
  writeFileSync(raw(src), "raw");
  writeFileSync(join(src, "\uFFFD"), "literal");
  writeFileSync(raw(dest), "old", { mode: 0o600 });
  writeFileSync(sink, "obsolete");
  const result = install("deploy_bercail_config");
  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual(["install config probe"]);
  expect(readFileSync(raw(dest), "utf8")).toBe("raw");
  expect(statSync(raw(dest)).mode & 0o777).toBe(0o600);
  expect(read(join(dest, "\uFFFD"))).toBe("literal");
  expect(existsSync(sink)).toBe(false);
});

linux("a folder at the shipped destination stops deployment before removal", () => {
  const { dest, sink, src, install, calls } = fixture();
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "example"), "example");
  const path = join(dest, "example");
  mkdirSync(path, { recursive: true });
  writeFileSync(sink, "obsolete");
  expect(install("deploy_bercail_config")).toEqual({
    status: 1,
    output: `→ install: ${path}\nerror: ${path} is a folder where a file goes; move it away and run this again\n`,
  });
  expect(read(sink)).toBe("obsolete");
  expect(calls()).toContain("install config shipped");
});

for (const [reason, script] of [
  ["no Node", "exit 127"],
  ["old CLI", "echo old"],
  ["failed probe", "echo install-config-v1; exit 1"],
]) {
  linux(`bootstrap handles both steps with ${reason}`, () => {
    const { config, src, dest, install, cli, calls } = fixture();
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "example"), "example");
    cli(script);
    const result = install("prompt_user_config; deploy_bercail_config");
    expect(result.status, result.output).toBe(0);
    expect(read(config)).toBe(install("default_user_config").output);
    expect(read(join(dest, "example"))).toBe("example");
    expect(calls()).toEqual(["install config probe", "install config probe"]);
  });
}

linux("bootstrap stops before copying or retiring the sink when mkdir fails", () => {
  const { dest, sink, src, stub, install, cli, calls } = fixture();
  mkdirSync(src, { recursive: true });
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(src, "example"), "example");
  writeFileSync(sink, "obsolete");
  cli("exit 127");
  stub("mkdir", 'echo "mkdir failed" >&2; exit 44');
  const result = install("deploy_bercail_config");
  expect(calls()).toEqual(["install config probe"]);
  expect(result.status, result.output).toBe(44);
  expect(existsSync(join(dest, "example"))).toBe(false);
  expect(read(sink)).toBe("obsolete");
});

for (const engine of ["compiled", "bootstrap"]) {
  linux(`${engine} ships config from the same tree as other files when INSTALL_SRC ends in a newline`, () => {
    const { dest, env, install, cli, calls } = fixture();
    for (const suffix of ["", "\n"]) {
      const tree = env.INSTALL_SRC + suffix;
      mkdirSync(join(tree, "config/bercail"), { recursive: true });
      const payload = suffix ? "newline" : "stripped";
      writeFileSync(join(tree, "common"), payload);
      writeFileSync(join(tree, "config/bercail/example"), payload);
    }
    env.INSTALL_SRC += "\n";
    if (engine === "bootstrap") cli("exit 127");
    const result = install('deploy_install_file common "$BERCAIL_CONFIG_DIR/common"; deploy_bercail_config');
    expect(result.status, result.output).toBe(0);
    expect(calls()).toEqual(
      engine === "compiled" ? ["install config probe", "install config shipped"] : ["install config probe"],
    );
    expect(read(join(dest, "common"))).toBe("newline");
    expect(read(join(dest, "example"))).toBe("newline");
  });
}

// Run the installed common.sh with this tree's compiled program, not its lib/.
const installedSource = `share=$BERCAIL_SHARE_DIR
  mkdir -p "$share/lib/libexec"
  cp "$ROOT/lib/common.sh" "$share/lib/"
  printf '%s\\n' '#!/bin/sh' 'exec node "\${TESTS_BUNDLE:-$ROOT/src/main.ts}" "$@"' >"$share/lib/libexec/bercail"
  chmod +x "$share/lib/libexec/bercail"
  export BERCAIL_LIB="$share/lib"
  source "$BERCAIL_LIB/common.sh"`;

for (const engine of ["compiled", "bootstrap"]) {
  linux(`${engine} records the exact clone and update runs its own CLI, not a shorter name`, () => {
    const { env, install, cli, calls } = fixture();
    const clone = env.INSTALL_SRC + "\n\n";
    for (const tree of [env.INSTALL_SRC!, clone]) {
      mkdirSync(join(tree, "config"), { recursive: true });
      mkdirSync(join(tree, "bin"));
      writeFileSync(join(tree, "install.sh"), "");
      writeFileSync(join(tree, "bin/bercail"), `printf '%s:%s' "$0" "$*"; exit 23`);
    }
    env.INSTALL_SRC = clone;
    if (engine === "bootstrap") cli("echo old; exit 0");
    const result = install(`${installedSource}
      DRY_RUN=1 record_install_source
      test ! -e "$BERCAIL_SOURCE_PATH_FILE"
      record_install_source
      unset INSTALL_SRC
      "$ROOT/bin/bercail" update --force`);
    expect(result.status, result.output).toBe(23);
    expect(read(join(env.HOME!, ".local/share/bercail/source-path"))).toBe(`${clone}\n`);
    expect(result.output).toContain(`→ [dry-run] would record install source ${clone}\n`);
    expect(result.output).toContain(`→ recorded install source: ${clone}\n${clone}/bin/bercail:update --force`);
    expect(calls()).toContain("install source select");
    expect(calls().filter((call) => call === "install record write")).toHaveLength(engine === "compiled" ? 2 : 0);
  });
}

function cloneFixture() {
  const f = fixture();
  const source = f.env.INSTALL_SRC!;
  mkdirSync(join(source, "config"), { recursive: true });
  writeFileSync(join(source, "install.sh"), "");
  const share = join(f.env.HOME!, ".local/share/bercail");
  return { ...f, source, share, record: join(share, "source-path") };
}

linux("record preview leaves the share absent and a real write preserves stdin and the existing inode", () => {
  const { install, calls, share, record, source } = cloneFixture();
  expect(install("DRY_RUN=1 record_install_source")).toEqual({
    status: 0,
    output: `→ [dry-run] mkdir -p ${share}\n→ [dry-run] would record install source ${source}\n`,
  });
  expect(existsSync(share)).toBe(false);
  mkdirSync(share, { recursive: true });
  writeFileSync(record, "stale".repeat(80), { mode: 0o600 });
  const inode = statSync(record).ino;
  expect(install('record_install_source; read -r rest; echo "$rest"')).toEqual({
    status: 0,
    output: `→ recorded install source: ${source}\nrest of install.sh\n`,
  });
  expect(read(record)).toBe(`${source}\n`);
  expect(statSync(record).ino).toBe(inode);
  expect(statSync(record).mode & 0o777).toBe(0o600);
  expect(calls().filter((call) => call === "install record write")).toHaveLength(2);
});

linux("record stops at mkdir's diagnostic and status, before any write", () => {
  const { install, calls, stub, share } = cloneFixture();
  stub("mkdir", 'echo "failed: $*" >&2; exit 44');
  expect(install("record_install_source >/dev/null")).toEqual({ status: 44, output: `failed: -p ${share}\n` });
  expect(existsSync(share)).toBe(false);
  expect(calls()).toContain("install record write");
});

linux("a terminated mkdir reports the signal and stops before recording a source", () => {
  const { install, calls, stub, share } = cloneFixture();
  stub("mkdir", 'kill -TERM "$$"');
  const result = install("record_install_source >/dev/null");
  expect(result.status).toBe(143);
  expect(result.output).toContain("Terminated");
  expect(existsSync(share)).toBe(false);
  expect(calls()).toContain("install record write");
});

linux("a missing mkdir names the command and exits 127 without recording a source", () => {
  const { install, calls, share } = cloneFixture();
  const result = install(`source "$ROOT/tests/tool_path.sh"
    tool_path "$PWD/tools" dirname
    PATH="$PWD/bin:$PWD/tools" record_install_source`);
  expect(result.status).toBe(127);
  expect(result.output).toContain("mkdir: command not found");
  expect(existsSync(share)).toBe(false);
  expect(calls()).toContain("install record write");
});

linux("a read-only stdout keeps the preview's printf error and leaves the share absent", () => {
  const { install, calls, share } = cloneFixture();
  const result = install('DRY_RUN=1 record_install_source 1<"$INSTALL_SRC/install.sh"');
  expect(result.status).toBe(1);
  expect(result.output).toContain("printf: write error: Bad file descriptor");
  expect(existsSync(share)).toBe(false);
  expect(calls()).toContain("install record write");
});

linux("a record beyond the Linux path limit fails at the redirect, not at mkdir", () => {
  const { install, calls, dir, env } = cloneFixture();
  env.LONG_DIR = dir + ("/" + "x".repeat(200)).repeat(21).slice(0, 4090 - Buffer.byteLength(dir));
  const result = install(`BERCAIL_SHARE_DIR=$LONG_DIR
    BERCAIL_SOURCE_PATH_FILE=$BERCAIL_SHARE_DIR/source-path
    record_install_source`);
  expect(result.status).toBe(1);
  expect(result.output).toContain("/source-path: File name too long");
  expect(result.output).not.toContain("recorded install source:");
  expect(calls()).toContain("install record write");
});

linux("a failed compiled record is never retried, even after a partial write", () => {
  const { install, cli, share, record, calls } = cloneFixture();
  mkdirSync(share, { recursive: true });
  cli(`case "$3 $4" in
    'record probe') echo install-record-v1 ;;
    'record write') printf partial >"$HOME/.local/share/bercail/source-path"; echo failure >&2; exit 29 ;;
    *) exit 1 ;;
  esac`);
  expect(install("record_install_source")).toEqual({ status: 29, output: "failure\n" });
  expect(read(record)).toBe("partial");
  expect(calls().filter((call) => call === "install record write")).toHaveLength(1);
});

linux("a failed record probe leaves the write to Bash, including its redirect errors", () => {
  const { install, cli, record, source, calls } = cloneFixture();
  cli("echo install-record-v1; exit 1");
  expect(install("record_install_source").status).toBe(0);
  expect(read(record)).toBe(`${source}\n`);
  const failed = install("set -C; record_install_source");
  expect(failed.status).toBe(1);
  expect(failed.output).toContain(`${record}: cannot overwrite existing file`);
  expect(calls()).toContain("install record probe");
  expect(calls()).not.toContain("install record write");
});

linux("record preserves Bash's printf diagnostic when stdout or the record is a full device", () => {
  const { install, record, share, calls } = cloneFixture();
  mkdirSync(share, { recursive: true });
  const preview = install("DRY_RUN=1 record_install_source >/dev/full");
  expect(preview.status).toBe(1);
  expect(preview.output).toContain("printf: write error:");
  symlinkSync("/dev/full", record);
  const failed = install("record_install_source");
  expect(failed.status).toBe(1);
  expect(failed.output).toContain("printf: write error:");
  expect(calls().filter((call) => call === "install record write")).toHaveLength(1);
});

linux("the compiled selector distinguishes a release alias, a clone and a missing override", () => {
  const { install } = fixture();
  const result = install(`mkdir -p running/config recorded/config download/config
    touch running/install.sh recorded/install.sh download/install.sh
    ln -s download release
    printf 'recorded\\n' >record
    for given in missing download ''; do
      run_compiled install source select -- "$given" running record release
    done
    run_compiled install source select -- '' installed record release
    printf 'gone\\n' >record
    run_compiled install source select -- '' installed record release`);
  expect(result).toEqual({
    status: 0,
    output: ["missing:missing", "release:download", "tree:running", "tree:recorded", "release:release"]
      .map((selection) => `install-source-v1:${selection}.\n`)
      .join(""),
  });
});

linux("a recorded path with raw bytes and a trailing newline stays distinct from its UTF-8 replacement", () => {
  const { install } = fixture();
  const result = install(`${installedSource}
    unset INSTALL_SRC
    raw=$'clone-\\xff\\n'
    other=$'clone-\\xef\\xbf\\xbd\\n'
    mkdir -p "$raw/config" "$other/config"
    touch "$raw/install.sh" "$other/install.sh"
    printf '%s\\n' "$raw" >"$BERCAIL_SOURCE_PATH_FILE"
    install_src_dir | cmp - <(printf '%s' "$raw")`);
  expect(result).toEqual({ status: 0, output: "" });
});

linux("a local install in a newline-ending directory loads that tree, even with a shorter neighbor", () => {
  const { dir, install, stub } = fixture();
  stub("curl", "exit 55");
  const result = install(`tree=$'clone\\n'
    mkdir -p clone/lib "$tree/lib" "$tree/bin"
    printf 'exit 42\\n' >clone/lib/common.sh
    printf 'exit 43\\n' >clone/install.sh
    cp "$ROOT/bin/bercail" "$tree/bin/"
    cp "$ROOT/install.sh" "$tree/"
    printf 'printf "%%s" "$ROOT"; exit 0\\n' >"$tree/lib/common.sh"
    bash "$tree/bin/bercail" install`);
  expect(result).toEqual({ status: 0, output: `${dir}/clone\n` });
});

linux("reconfigure refuses the exact missing path before creating any config", () => {
  const { dest, env, install, calls } = fixture();
  env.INSTALL_SRC += "\n";
  const result = install('"$ROOT/bin/bercail" reconfigure >/dev/null');
  expect(result.status).toBe(1);
  expect(result.output).toContain(`no bercail tree at ${env.INSTALL_SRC} to deploy from`);
  expect(existsSync(dest)).toBe(false);
  expect(calls()).toContain("install reconfigure plan");
});

linux("reconfigure refuses a client before looking up a source or writing config", () => {
  const { dest, install, calls } = fixture();
  expect(
    install(`mkdir -p "$BERCAIL_SHARE_DIR"
    echo client >"$BERCAIL_INSTALL_MODE_FILE"
    "$ROOT/bin/bercail" reconfigure >/dev/null`),
  ).toEqual({
    status: 1,
    output:
      "error: this is a client install: skills, Pi and bstack live on the backend; run bercail reconfigure there\n",
  });
  expect(existsSync(dest)).toBe(false);
  expect(calls()).toEqual(["install reconfigure plan"]);
});

linux("a foreign step invalidates the whole plan before reconfigure can write anything", () => {
  const { dest, install, cli, calls } = fixture();
  cli(
    `echo 'install-reconfigure-v1:run:prompt_user_config deploy_skills ensure_pi ensure_tuicr ensure_dolt ensure_statechart_tools deploy_bstack foreign'`,
  );
  const result = install('"$ROOT/bin/bercail" reconfigure');
  expect(result.status).toBe(1);
  expect(result.output).toContain("no bercail tree");
  expect(existsSync(dest)).toBe(false);
  expect(calls()).toContain("install reconfigure plan");
});

linux("the compiled reconfigure plan lists the deploy steps in order without creating config", () => {
  const { install, dest } = cloneFixture();
  expect(install('run_compiled install reconfigure plan -- full "$INSTALL_SRC" "$BERCAIL_SOURCE_PATH_FILE"')).toEqual({
    status: 0,
    output:
      "install-reconfigure-v1:run:prompt_user_config deploy_skills ensure_pi ensure_tuicr ensure_dolt ensure_statechart_tools deploy_bstack sync_omarchy_default_agent\n",
  });
  expect(existsSync(dest)).toBe(false);
});

linux("reconfigure accepts the release and stops on the first failed deploy after config", () => {
  const { source, share, install, config, calls } = cloneFixture();
  mkdirSync(share, { recursive: true });
  symlinkSync(source, join(share, "release"));
  const result = install('"$ROOT/bin/bercail" reconfigure');
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain(`→ saved default config to ${config}\n`);
  expect(result.output).toContain("skill source missing");
  expect(result.output).not.toContain("the desk runs");
  expect(calls()).toContain("install reconfigure plan");
});

linux("the read-only probe and an empty template never create a default", () => {
  const { dest, install } = fixture();
  expect(install('run_compiled install config probe -- "$BERCAIL_CONFIG_DIR"')).toEqual({
    status: 0,
    output: "install-config-v1\n",
  });
  expect(install('run_compiled install config default -- "$BERCAIL_CONFIG_DIR" </dev/null').status).toBe(1);
  expect(existsSync(dest)).toBe(false);
});

linux("missing shipped config still retires the example and reports rm's status", () => {
  const { dest, sink, install, calls } = fixture();
  mkdirSync(dest, { recursive: true });
  writeFileSync(sink, "obsolete");
  expect(install("deploy_bercail_config")).toEqual({ status: 0, output: "" });
  expect(existsSync(sink)).toBe(false);
  mkdirSync(sink);
  const failed = install("deploy_bercail_config");
  expect(failed.status).toBe(1);
  expect(failed.output).toContain(sink);
  expect(calls()).toContain("install config shipped");
});

linux("a failed compiled step returns its status without retrying in Bash", () => {
  const { config, dest, sink, install, cli } = fixture();
  mkdirSync(dest, { recursive: true });
  writeFileSync(sink, "obsolete");
  cli('if [ "$4" = probe ]; then echo install-config-v1; else exit 23; fi');
  expect(install("prompt_user_config").status).toBe(23);
  expect(existsSync(config)).toBe(false);
  expect(install("deploy_bercail_config").status).toBe(23);
  expect(read(sink)).toBe("obsolete");
});
