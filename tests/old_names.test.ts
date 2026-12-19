import { existsSync, mkdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

function oldInstall() {
  const { home, dir, run } = isolate();
  const folder = join(home, ".config/bercail");
  const config = join(folder, "config.toml");
  const dotfiles = join(dir, "dotfiles.toml");
  mkdirSync(folder, { recursive: true });
  function libs(script: string, ...args: string[]) {
    const result = run([
      "bash",
      "-c",
      `source "$ROOT/lib/common.sh"
      source "$ROOT/lib/config.sh"
      source "$ROOT/lib/git-backend.sh"
      ${script}`,
      "update",
      ...args,
    ]);
    expect(result.status, result.output).toBe(0);
    return result.output;
  }
  function repo(name: string) {
    const path = join(dir, name);
    libs('git init -q "$1"', path);
    return path;
  }
  const backend = (path: string) => libs('git_backend "$1"', path);
  return { dir, folder, config, dotfiles, libs, repo, backend };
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

it("an update leaves config without a bstack switch byte-for-byte unchanged", () => {
  const { config, libs } = oldInstall();
  for (const before of ['[layout]\nreview = "tuicr"', '[bstack]\nlead = "grok"']) {
    writeFileSync(config, before);
    libs("migrate_bstack_switch");
    expect(readFileSync(config, "utf8")).toBe(before);
  }
});
