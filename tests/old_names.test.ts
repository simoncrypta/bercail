import { existsSync, mkdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

function oldInstall() {
  const { home, dir, run, stub } = isolate();
  const folder = join(home, ".config/bercail");
  const config = join(folder, "config.toml");
  const dotfiles = join(dir, "dotfiles.toml");
  mkdirSync(folder, { recursive: true });
  function update(script: string, ...args: string[]) {
    return run([
      "bash",
      "-c",
      `source "$ROOT/lib/common.sh"
      source "$ROOT/lib/config.sh"
      source "$ROOT/lib/git-backend.sh"
      ${script}`,
      "update",
      ...args,
    ]);
  }
  function libs(script: string, ...args: string[]) {
    const result = update(script, ...args);
    expect(result.status, result.output).toBe(0);
    return result.output;
  }
  function repo(name: string) {
    const path = join(dir, name);
    libs('git init -q "$1"', path);
    return path;
  }
  const backend = (path: string) => libs('git_backend "$1"', path);
  return { dir, folder, config, dotfiles, libs, repo, backend, update, stub };
}

it("an update removes the sink example an older release installed and keeps the person's notify.d", () => {
  const { folder, libs } = oldInstall();
  const example = join(folder, "notify.sink.example");
  const mine = join(folder, "notify.d/mine.toml");
  const sink = 'url = "https://example.invalid/hook"\n';
  mkdirSync(join(folder, "notify.d"));
  writeFileSync(example, "# Copy to ~/.config/bercail/notify.d/<name>.toml\n");
  writeFileSync(mine, sink);
  libs('INSTALL_SRC="$ROOT" deploy_bercail_config');
  expect(statSync(join(folder, "config.toml.example")).isFile()).toBe(true);
  expect(existsSync(example)).toBe(false);
  expect(readFileSync(mine, "utf8")).toBe(sink);
});

it("an update moves [graphite] true and false to [git] gt and gh", () => {
  const { config, libs, repo, backend } = oldInstall();
  const stacks = repo("stacks");
  const plain = repo("plain");
  writeFileSync(
    config,
    `[layout]
review = "tuicr"

[graphite] # by main checkout
"${stacks}" = true   # no stack right now
'${plain}' = false

[shep]
rollover = 1
`,
  );
  libs("migrate_graphite_config");
  expect(backend(stacks)).toBe("gt");
  expect(backend(plain)).toBe("gh");
  expect(readFileSync(config, "utf8")).toBe(`[layout]
review = "tuicr"

[git]
"${stacks}" = "gt"   # no stack right now
'${plain}' = "gh"

[shep]
rollover = 1
`);
});

it("a repo [git] already names keeps its entry when [graphite] moves", () => {
  const { dir, config, libs, repo, backend } = oldInstall();
  const both = repo("both");
  const only = repo("only");
  const typo = join(dir, "typo");
  writeFileSync(
    config,
    `[graphite]
"${both}" = true
"${only}" = true
# why these are here
"${typo}" = yes

[git]
"${both}" = "origin"

[shep]
rollover = 1
`,
  );
  libs("migrate_graphite_config");
  expect(backend(both)).toBe("origin");
  expect(backend(only)).toBe("gt");
  // The unreadable value stays under [graphite], the moved entry ends [git].
  expect(readFileSync(config, "utf8")).toBe(`[graphite]
# why these are here
"${typo}" = yes

[git]
"${both}" = "origin"
"${only}" = "gt"

[shep]
rollover = 1
`);
});

it("a second update, a config with no [graphite], and a dry run change nothing", () => {
  const { config, dotfiles, libs, repo } = oldInstall();
  const again = repo("again");
  const before = `[graphite]\n"${again}" = true\n`;
  writeFileSync(dotfiles, before);
  symlinkSync(dotfiles, config);
  expect(libs("DRY_RUN=1 migrate_graphite_config")).toContain("would move the [graphite] entries");
  expect(readFileSync(dotfiles, "utf8")).toBe(before);
  libs("migrate_graphite_config");
  expect(readlinkSync(config)).toBe(dotfiles);
  const after = `[git]\n"${again}" = "gt"\n`;
  expect(readFileSync(dotfiles, "utf8")).toBe(after);
  expect(libs("migrate_graphite_config")).toBe("");
  expect(readFileSync(dotfiles, "utf8")).toBe(after);
});

it("an update removes bstack's false switch and explains the move from plain Pi", () => {
  const { config, dotfiles, libs } = oldInstall();
  writeFileSync(
    dotfiles,
    `[layout]
review = "my-review"

[bstack]
# Pi with your own logins. \`bercail bstack setup\` shows what's missing;
# \`bercail bstack off\` turns bstack off.
enabled = false # opted out
lead = "gpt"

[shep]
rollover = 1
`,
    { mode: 0o600 },
  );
  symlinkSync(dotfiles, config);
  const out = libs("migrate_bstack_switch");
  expect(out).toContain("not plain pi");
  expect(out).toContain("bercail's guard");
  expect(readlinkSync(config)).toBe(dotfiles);
  expect(statSync(dotfiles).mode & 0o7777).toBe(0o600);
  expect(readFileSync(config, "utf8")).toBe(`[layout]
review = "my-review"

[bstack]
# Pi with your own logins. \`bercail bstack setup\` shows what's missing.
lead = "gpt"

[shep]
rollover = 1
`);
  expect(libs("migrate_bstack_switch")).toBe("");
});

it("an update removes bstack's true switch without warning and keeps another section's enabled", () => {
  const { config, libs } = oldInstall();
  writeFileSync(config, '[bstack]\nenabled = true\nlead = "claude"\n\n[other]\nenabled = false\n');
  expect(libs("migrate_bstack_switch")).not.toContain("warning:");
  expect(readFileSync(config, "utf8")).toBe('[bstack]\nlead = "claude"\n\n[other]\nenabled = false\n');
});

it("a dry run leaves bstack's switch", () => {
  const { config, libs } = oldInstall();
  const before = "[bstack]\nenabled = false\n";
  writeFileSync(config, before);
  libs("DRY_RUN=1 migrate_bstack_switch");
  expect(readFileSync(config, "utf8")).toBe(before);
});

const linux = it.skipIf(process.platform !== "linux");

function compiledInstall() {
  const install = oldInstall();
  const calls = join(install.dir, "calls");
  writeFileSync(calls, "");
  install.stub("node", `echo "$2 $3 $4" >>"$HOME/../calls"\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`);
  return { ...install, calls: () => readFileSync(calls, "utf8") };
}

linux("compiled migrations keep existing git choices, linked dotfiles and backups across both edits", () => {
  const { config, dotfiles, libs, calls } = compiledInstall();
  const before = Buffer.from(
    `[git]\n"keep" = "origin"\n \t\n[graphite]\n'keep' = false\n  "new"=true # \xff\n"unknown" = typo\n[bstack]\nenabled = true`,
    "latin1",
  );
  const backup = `${config}.bak`;
  writeFileSync(backup, "older");
  writeFileSync(dotfiles, before, { mode: 0o600 });
  symlinkSync(dotfiles, config);
  const inode = statSync(dotfiles).ino;
  const migrate = "export LC_ALL=C; migrate_graphite_config; migrate_bstack_switch";
  expect(libs(`DRY_RUN=1; ${migrate}`)).toBe(
    `→ [dry-run] would move the [graphite] entries of ${config} under [git]\n→ [dry-run] would remove enabled from [bstack] in ${config}\n`,
  );
  expect(readFileSync(dotfiles)).toEqual(before);
  expect(libs(migrate)).toBe(
    `→ moved the [graphite] entries of ${config} under [git]\n→ removed enabled from [bstack] in ${config}: nothing reads it\n`,
  );
  expect(libs(migrate)).toBe("");
  expect(readFileSync(dotfiles)).toEqual(
    Buffer.from(
      `[git]\n"keep" = "origin"\n"new"= "gt" # \xff\n \t\n[graphite]\n"unknown" = typo\n[bstack]\n`,
      "latin1",
    ),
  );
  expect(readlinkSync(config)).toBe(dotfiles);
  expect(statSync(dotfiles).ino).toBe(inode);
  expect(statSync(dotfiles).mode & 0o777).toBe(0o600);
  expect(readFileSync(backup, "utf8")).toBe("older");
  expect(calls().match(/install config-migrate graphite/g) ?? []).toHaveLength(3);
  expect(calls().match(/install config-migrate bstack/g) ?? []).toHaveLength(3);
});

linux("the compiled switch warning respects the installer's profile path and an explicit opt-out", () => {
  const { dir, config, libs, calls } = compiledInstall();
  const lead = join(dir, "lead.json");
  const migrate = 'BSTACK_PI_DIR="$1" migrate_bstack_switch 2>"$1/warning"';
  const warning = () => readFileSync(join(dir, "warning"), "utf8");
  writeFileSync(config, "[layout]");
  expect(libs(migrate, dir)).toBe("");
  const off = warning();
  expect(off).toContain("not plain pi");
  writeFileSync(lead, "{}");
  expect(libs(migrate, dir)).toBe("");
  expect(warning()).toBe("");
  expect(readFileSync(config, "utf8")).toBe("[layout]");
  writeFileSync(config, "[ bstack ] # old\nenabled = false # no\n# `bercail bstack off` turns bstack off.\n");
  expect(libs(migrate, dir)).toContain("removed enabled");
  expect(warning()).toBe(off);
  expect(readFileSync(config, "utf8")).toBe("[ bstack ] # old\n");
  expect(calls()).toContain("install config-migrate bstack");
});

linux("an incompatible CLI leaves both migrations to Bash but a failed migration never retries", () => {
  const { config, update, stub } = oldInstall();
  const before = '[graphite]\n"a" = false\n[bstack]\nenabled = true\n';
  writeFileSync(config, before);
  stub("node", "echo install-config-v1");
  expect(update("migrate_graphite_config; migrate_bstack_switch").status).toBe(0);
  expect(readFileSync(config, "utf8")).toBe('[git]\n"a" = "gh"\n[bstack]\n');
  writeFileSync(config, before);
  stub("node", 'if [ "$4" = probe ]; then echo install-config-migrate-v1; else exit 23; fi');
  for (const step of ["migrate_graphite_config", "migrate_bstack_switch"]) {
    expect(update(step)).toEqual({ status: 23, output: "" });
    expect(readFileSync(config, "utf8")).toBe(before);
  }
});

linux("UTF-8 migration keeps the host awk's handling of invalid comments and wide spaces", () => {
  const { config, libs, calls, stub } = compiledInstall();
  function migrate() {
    return [
      Buffer.from('[graphite]\n"test" = true  # \xff\n[bstack]\nenabled = true  # \xff\n', "latin1"),
      Buffer.from('\u2003[graphite]\n"test" = true\n[bstack]\nenabled\u2003= false\n'),
    ].map((before) => {
      writeFileSync(config, before);
      const output = libs("export LC_ALL=C.UTF-8; migrate_graphite_config; migrate_bstack_switch");
      return { output, after: readFileSync(config) };
    });
  }
  const installed = migrate();
  stub("node", "exit 127");
  expect(installed).toEqual(migrate());
  expect(calls()).toContain("install config-migrate probe");
  expect(calls()).not.toMatch(/install config-migrate (graphite|bstack)/);
});

linux("a lossy config path stays with Bash instead of overwriting a different file", () => {
  const { dir, libs, calls } = compiledInstall();
  const target = Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0xff])]);
  const other = join(dir, "\uFFFD");
  const old = '[graphite]\n"/src" = true\n[bstack]\nenabled = true\n';
  writeFileSync(target, old);
  writeFileSync(other, old);
  libs(`BERCAIL_USER_CONFIG="$1/"$'\\xff'; migrate_graphite_config; migrate_bstack_switch`, dir);
  expect(readFileSync(target, "utf8")).toBe('[git]\n"/src" = "gt"\n[bstack]\n');
  expect(readFileSync(other, "utf8")).toBe(old);
  expect(calls()).toContain("install config-migrate probe");
  expect(calls()).not.toMatch(/install config-migrate (graphite|bstack)/);
});

it("an update leaves config without a bstack switch byte-for-byte unchanged", () => {
  const { config, libs } = oldInstall();
  for (const before of ['[layout]\nreview = "tuicr"', '[bstack]\nlead = "grok"']) {
    writeFileSync(config, before);
    libs("migrate_bstack_switch");
    expect(readFileSync(config, "utf8")).toBe(before);
  }
});
