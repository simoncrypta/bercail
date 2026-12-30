import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { bstack, configured, nonempty, restricted } from "./bstack_fixture.ts";
import { json, writeJson } from "./shell.ts";

const read = (file: string) => readFileSync(file, "utf8");
const login = { FAKE_PI_READY: "openai" };
const dequeue = { "app.message.dequeue": "alt+q" };
const edited = { "app.message.dequeue": "alt+w" };
const installKeys = "run_compiled bstack pi-keys";

function keyPaths({ agent, env }: ReturnType<typeof bstack>) {
  return {
    file: join(agent, "keybindings.json"),
    record: join(env.XDG_STATE_HOME!, "bercail/pi-keybindings.json"),
  };
}

function absent(...files: string[]) {
  for (const file of files) expect(existsSync(file), file).toBe(false);
}

function backups(home: string) {
  const share = join(home, ".local/share");
  const names = readdirSync(share).filter((name) => name.startsWith("bercail-pi."));
  expect(names.length).toBeGreaterThan(0);
  return names.map((name) => join(share, name, "pi"));
}

function checkTemplateBackup(dir: string) {
  const saved = readdirSync(dir).filter((name) => name.startsWith("bstack-judge.md.bak."));
  expect(saved.some((name) => read(join(dir, name)).split("\n").includes("my changes"))).toBe(true);
}

// Distinguish a refusal returned to the caller from a shell aborting under set -e.
function refused({ run }: ReturnType<typeof bstack>) {
  run("rc=0; remove_bstack || rc=$?; [[ $rc == 1 ]]");
}

function bothRefuse(fixture: ReturnType<typeof bstack>, intact: string) {
  fixture.needNode();
  refused(fixture);
  nonempty(intact);
  fixture.stub("node", "exit 127");
  refused(fixture);
  nonempty(intact);
}

it("relative Pi keys refuse a misdecoded logical directory rather than recording its target", (ctx) => {
  const fixture = bstack(ctx, "ln");
  const { home, run } = fixture;
  run(String.raw`mkdir "$HOME/real"; ln -s real "$HOME/"$'link-\xff'`);
  const cd = String.raw`cd -L "$HOME/"$'link-\xff'`;
  const result = run(`${cd}; PI_CODING_AGENT_DIR=agent ${installKeys}`, {}, 1);
  expect(result.stdout + result.stderr).toContain("PWD");
  absent(join(home, "real/agent"), keyPaths(fixture).record);
  run(`${cd}; PI_CODING_AGENT_DIR="$HOME/absolute" ${installKeys}`);
  expect(statSync(join(home, "absolute/keybindings.json")).isFile()).toBe(true);
});

it("Pi keys refuse an ambiguous state folder before writing keys or ownership", (ctx) => {
  const fixture = bstack(ctx);
  const result = fixture.run(String.raw`XDG_STATE_HOME="$HOME/"$'state\xff' ${installKeys}`, {}, 1);
  expect(result.stdout + result.stderr).toContain("XDG_STATE_HOME");
  absent(keyPaths(fixture).file, join(fixture.home, "state�"));
});

it("uninstall takes back only the Pi keys bercail added", (ctx) => {
  const fixture = configured(ctx, "claude-bridge");
  const { home, deploy, run } = fixture;
  const { file, record } = keyPaths(fixture);
  deploy();
  expect(json(file)["app.message.dequeue"]).toBe("alt+q");
  run("remove_bstack");
  absent(file);

  const mine = { "app.session.new": "ctrl+shift+n" };
  writeJson(file, mine);
  deploy();
  run("remove_bstack");
  expect(json(file)).toEqual(mine);

  deploy();
  writeJson(join(home, "new"), { ...json(file), ...edited });
  renameSync(join(home, "new"), file);
  run("remove_bstack");
  expect(json(file)).toEqual({ ...mine, ...edited });

  writeJson(file, {});
  deploy();
  run("remove_bstack");
  expect(json(file)).toEqual({});

  // A default in another agent's own file is not ours to remove.
  unlinkSync(file);
  deploy({ PI_CODING_AGENT_DIR: join(home, "other-agent") });
  writeJson(file, dequeue);
  deploy();
  run("remove_bstack", { PI_CODING_AGENT_DIR: join(home, "third-agent") });
  absent(join(home, "other-agent/keybindings.json"));
  expect(json(file)).toEqual(dequeue);

  mkdirSync(join(home, "a"));
  mkdirSync(join(home, "b/agent"), { recursive: true });
  run('cd "$HOME/a"; PI_CODING_AGENT_DIR=agent deploy_bstack');
  const other = join(home, "b/agent/keybindings.json");
  writeJson(other, dequeue);
  run('cd "$HOME/b"; remove_bstack');
  absent(join(home, "a/agent/keybindings.json"));
  expect(json(other)).toEqual(dequeue);

  mkdirSync(dirname(record), { recursive: true });
  writeJson(record, { [file]: { keys: "not a map" } });
  run("remove_bstack");
  expect(json(file)).toEqual(dequeue);
});

it("uninstall previews in order, then keeps edits outside the share tree it deletes", (ctx) => {
  const fixture = configured(ctx, "");
  const { home, env, profile, deploy, run } = fixture;
  const { file, record } = keyPaths(fixture);
  deploy(login);
  const templates = join(env.XDG_CONFIG_HOME!, "herdr-core/templates");
  const judge = join(templates, "bstack-judge.md");
  mkdirSync(templates, { recursive: true });
  writeFileSync(judge, "managed by bercail (bstack)\nmy changes\n");
  writeFileSync(join(templates, "personal.md"), "mine\n");
  symlinkSync("personal.md", join(templates, "bstack-builder.md"));
  symlinkSync(join(templates, "personal.md"), join(templates, "bstack-autopilot.md"));
  writeFileSync(join(profile, "prompts/how.md"), "edited\n");
  writeFileSync(join(profile, "mine"), "extra\n");
  mkdirSync(join(profile, "my-empty-dir"));
  renameSync(join(profile, "agents"), join(home, "agents"));
  symlinkSync(join(home, "agents"), join(profile, "agents"));
  const preview = run('run_compiled bstack remove-profile --dry-run -- "${BSTACK_PI_RETIRED[@]}"');
  expect(preview.stdout.replace(/\n+$/, "").split("\n")).toEqual([
    `→ remove: bercail's Pi keys from ${file}`,
    `→ [dry-run] rm -f ${file}`,
    `→ [dry-run] rm -f ${record}`,
    `→ remove: ${judge}`,
    `→ [dry-run] rm -f ${judge}`,
    `→ remove: ${profile}`,
    `→ [dry-run] rm -rf ${profile}`,
  ]);
  nonempty(file, record, join(profile, "lead.json"), judge);
  const { stdout, stderr } = run("remove_bstack");
  absent(profile, file, record, judge);
  expect(read(join(templates, "bstack-builder.md"))).toBe("mine\n");
  checkTemplateBackup(templates);
  for (const saved of backups(home)) {
    expect(stdout + stderr).toContain(saved);
    expect(lstatSync(join(saved, "agents")).isSymbolicLink()).toBe(true);
    nonempty(join(home, "agents/bstack-judge.md"));
    absent(join(saved, "lead.json"), join(saved, "extensions/guard.ts"), join(saved, "op-shim/op"));
    expect(read(join(saved, "prompts/how.md"))).toBe("edited\n");
    expect(read(join(saved, "mine"))).toBe("extra\n");
    expect(statSync(join(saved, "my-empty-dir")).isDirectory()).toBe(true);
  }
});

it("a key removal failure leaves neither mixed nor GPT-only launchers online", (ctx) => {
  const fixture = configured(ctx, "");
  const { home, profile, config, deploy, stub } = fixture;
  const { file, record } = keyPaths(fixture);
  const rejected = join(home, "rejected");
  stub(
    "rm",
    `for path; do :; done
case "$path" in */keybindings.json) printf '%s' "$path" >"$HOME/rejected"; exit 1;; esac
exec "$FAKE_BIN/../tools/rm" "$@"`,
  );
  for (const mode of [false, true]) {
    config(`  gpt_only = ${mode}\n`);
    deploy(login);
    nonempty(join(profile, "lead.json"), join(profile, "roles.json"));
    refused(fixture);
    expect(read(rejected)).toBe(file);
    unlinkSync(rejected);
    nonempty(file, record);
    for (const name of ["lead", "roles", "review", "web-reader"]) absent(join(profile, `${name}.json`));
  }
});

it("uninstall without a current compiled CLI still keeps personal files and keys", (ctx) => {
  const fixture = configured(ctx, "", "stat", "sha256sum", "perl", "rmdir");
  const { home, env, profile, deploy, run, stub } = fixture;
  const { file, record } = keyPaths(fixture);
  deploy(login);
  const templates = join(env.XDG_CONFIG_HOME!, "herdr-core/templates");
  const real = join(home, "templates");
  const alias = join(dirname(profile), "alias");
  mkdirSync(dirname(templates), { recursive: true });
  mkdirSync(real);
  symlinkSync(real, alias);
  symlinkSync(alias, templates);
  const judge = join(templates, "bstack-judge.md");
  writeFileSync(judge, "managed by bercail (bstack)\nmy changes\n");
  writeFileSync(join(profile, "instructions.md"), "edited\n");
  writeFileSync(join(profile, "personal.md"), "mine\n");
  run('cd "$BSTACK_PI_DIR"; sha256sum personal.md >>"$BSTACK_PI_DIR.sha256"');
  writeJson(join(home, "new"), { ...json(file), ...edited });
  renameSync(join(home, "new"), file);
  stub("node", 'echo "old CLI"; exit 2');
  const { stdout, stderr } = run("remove_bstack");
  absent(profile, record, judge);
  expect(stdout + stderr).not.toContain("old CLI");
  expect(json(file)).toEqual(edited);
  expect(stdout + stderr).toContain(join(real, "bstack-judge.md.bak."));
  checkTemplateBackup(real);
  for (const saved of backups(home)) {
    expect(stdout + stderr).toContain(saved);
    absent(join(saved, "models"), join(saved, "lead.json"));
    expect(read(join(saved, "personal.md"))).toBe("mine\n");
    expect(read(join(saved, "instructions.md"))).toBe("edited\n");
  }
});

it("uninstall preserves a person's replacement link and ignores malformed ownership paths", (ctx) => {
  const fixture = bstack(ctx);
  const { home, run } = fixture;
  const { file, record } = keyPaths(fixture);
  run(installKeys);
  const dotfiles = join(home, "dotfiles");
  renameSync(file, dotfiles);
  symlinkSync(dotfiles, file);
  const other = join(home, "other.json");
  writeJson(other, { mine: "v" });
  writeJson(join(home, "new"), { ...json(record), [other]: { created: true, keys: { mine: "v" } } });
  renameSync(join(home, "new"), record);
  run("remove_bstack");
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  nonempty(other);
  absent(record);
  expect(json(dotfiles)["app.message.dequeue"]).toBe("alt+q");
});

it("uninstall keeps an older profile outside share when the compiled program is missing", (ctx) => {
  const { home, dir, run } = bstack(ctx, "perl", "rmdir");
  const lib = join(dir, "old/lib");
  const profile = join(home, ".local/share/bercail/pi");
  run('mkdir -p "$OLD_LIB"; cp "$ROOT/lib/"{common,bstack,toml}.sh "$OLD_LIB/"', { OLD_LIB: lib });
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "lead.json"), '["pi"]\n');
  writeFileSync(join(profile, "local.md"), "mine\n");
  const { stdout, stderr } = run(
    `bash -ec 'source "$1/common.sh"; source "$1/bstack.sh"; remove_bstack' _ "$OLD_LIB"`,
    { OLD_LIB: lib },
  );
  absent(profile);
  for (const saved of backups(home)) {
    expect(stdout + stderr).toContain(saved);
    nonempty(join(saved, "lead.json"));
    expect(read(join(saved, "local.md"))).toBe("mine\n");
  }
});

it("a replacement agent directory does not inherit ownership of matching keys", (ctx) => {
  const { home, agent, run, needNode, stub } = bstack(ctx, "stat");
  const file = join(agent, "keybindings.json");
  for (const mode of ["compiled", "recovery"]) {
    needNode();
    run(installKeys);
    renameSync(agent, join(home, mode));
    mkdirSync(agent);
    writeJson(file, dequeue);
    if (mode === "recovery") stub("node", "exit 127");
    run("remove_bstack");
    expect(json(file)).toEqual(dequeue);
    unlinkSync(file);
  }
});

it("unreadable bindings keep their ownership record for a retry", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can read mode 000");
  const fixture = bstack(ctx, "stat");
  const { home, agent, run } = fixture;
  const { file, record } = keyPaths(fixture);
  run(installKeys);
  restricted(file, 0, 0o600, () => bothRefuse(fixture, record));
  restricted(agent, 0, 0o700, () => bothRefuse(fixture, record));
  const original = join(home, "original");
  renameSync(agent, original);
  symlinkSync("agent", agent);
  bothRefuse(fixture, record);
  unlinkSync(agent);
  renameSync(original, agent);
  run("remove_bstack");
  absent(file);
});

it("failed recovery scan keeps the receipt and the complete profile", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can read mode 000");
  const fixture = configured(ctx, "", "stat", "perl");
  const { profile, deploy } = fixture;
  deploy(login);
  const locked = join(profile, "locked");
  mkdirSync(locked);
  restricted(locked, 0, 0o700, () => bothRefuse(fixture, join(profile, "lead.json")));
  nonempty(`${profile}.sha256`, join(profile, "extensions/guard.ts"));
});

it("the first update cannot transfer unstamped ownership to another agent", (ctx) => {
  const fixture = bstack(ctx);
  const { file, record } = keyPaths(fixture);
  mkdirSync(fixture.agent, { recursive: true });
  mkdirSync(dirname(record), { recursive: true });
  writeJson(record, { [file]: { created: true, keys: dequeue } });
  writeJson(file, dequeue);
  fixture.run(installKeys);
  fixture.run("remove_bstack");
  expect(json(file)).toEqual(dequeue);
});

it("unfinished JSON is left alone without aborting removal", (ctx) => {
  const { agent, run, needNode, stub } = bstack(ctx, "stat");
  const file = join(agent, "keybindings.json");
  for (const mode of ["compiled", "recovery"]) {
    needNode();
    run(installKeys);
    writeFileSync(file, "{");
    if (mode === "recovery") stub("node", "exit 127");
    run("remove_bstack");
    expect(read(file)).toBe("{");
    unlinkSync(file);
  }
});

it("a refused managed unlink keeps the hash receipt", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can write mode 500");
  const fixture = configured(ctx, "");
  const { home, profile, deploy } = fixture;
  deploy(login);
  restricted(join(profile, "prompts"), 0o500, 0o700, () => refused(fixture));
  for (const saved of backups(home)) expect(statSync(join(saved, "prompts")).isDirectory()).toBe(true);
  absent(profile);
  nonempty(`${profile}.sha256`);
});

it("uninstall refuses a linked profile before share deletion can orphan it", (ctx) => {
  const fixture = bstack(ctx, "perl", "rmdir");
  const { share, profile } = fixture;
  mkdirSync(join(share, "real"), { recursive: true });
  writeFileSync(join(share, "real/instructions.md"), "edited\n");
  symlinkSync("real", profile);
  bothRefuse(fixture, join(profile, "instructions.md"));
  expect(lstatSync(profile).isSymbolicLink()).toBe(true);
});

it("uninstall refuses profile links into share, even through an alias", (ctx) => {
  const fixture = bstack(ctx, "perl", "rmdir");
  const { home, share, profile } = fixture;
  const personal = join(share, "personal");
  const instructions = join(profile, "instructions.md");
  mkdirSync(profile, { recursive: true });
  writeFileSync(personal, "edited\n");
  symlinkSync("../personal", instructions);
  bothRefuse(fixture, instructions);
  renameSync(personal, join(home, "mine"));
  symlinkSync(join(home, "mine"), personal);
  bothRefuse(fixture, instructions);
});

it("uninstall refuses a linked legacy template or a template backup inside share", (ctx) => {
  const fixture = bstack(ctx, "perl", "rmdir");
  const { home, env, profile, share } = fixture;
  const templates = join(env.XDG_CONFIG_HOME!, "herdr-core/templates");
  const dest = join(share, "templates");
  const judge = join(templates, "bstack-judge.md");
  const lead = join(profile, "lead.json");
  for (const dir of [profile, dest, templates]) mkdirSync(dir, { recursive: true });
  writeFileSync(lead, '["pi"]\n');
  writeFileSync(join(dest, "bstack-judge.md"), "managed by bercail (bstack)\nedited\n");
  symlinkSync(join(dest, "bstack-judge.md"), judge);
  bothRefuse(fixture, lead);
  renameSync(templates, join(home, "old"));
  symlinkSync(dest, templates);
  bothRefuse(fixture, lead);
  expect(read(judge).split("\n")).toContain("edited");
});

it("uninstall refuses a recorded key file that resolves into share", (ctx) => {
  const fixture = bstack(ctx, "stat");
  const { share, pi, agent, run } = fixture;
  const { file } = keyPaths(fixture);
  mkdirSync(share, { recursive: true });
  mkdirSync(pi);
  symlinkSync(share, agent);
  run(installKeys);
  writeFileSync(file, '{"mine":"ctrl+p"}\n');
  bothRefuse(fixture, file);
});

it("uninstall never strands a Pi key link through share", (ctx) => {
  const fixture = bstack(ctx, "stat");
  const { home, share, agent, run } = fixture;
  const { file } = keyPaths(fixture);
  const mine = join(home, "mine");
  const keys = join(home, "keys");
  run(installKeys);
  mkdirSync(share, { recursive: true });
  renameSync(file, mine);
  symlinkSync(mine, join(share, "alias"));
  symlinkSync(join(share, "alias"), file);
  bothRefuse(fixture, file);
  renameSync(agent, keys);
  renameSync(mine, join(keys, "keybindings.json"));
  symlinkSync(keys, join(share, "parent-alias"));
  symlinkSync(join(share, "parent-alias"), agent);
  bothRefuse(fixture, file);
});

it("uninstall never rewrites a shared inode", (ctx) => {
  const fixture = bstack(ctx, "stat");
  const { home, needNode, stub, run } = fixture;
  const { file } = keyPaths(fixture);
  const mine = join(home, "mine");
  writeFileSync(mine, '{"app.message.dequeue":"alt+q","mine":"ctrl+p"}\n');
  for (const mode of ["compiled", "recovery"]) {
    needNode();
    run(installKeys);
    unlinkSync(file);
    linkSync(mine, file);
    if (mode === "recovery") stub("node", "exit 127");
    run("remove_bstack");
    expect(json(mine)["app.message.dequeue"]).toBe("alt+q");
    rmSync(file, { force: true });
  }
});

it("uninstall detects an undecodable filename before Effect withdraws the lead", (ctx) => {
  const fixture = bstack(ctx);
  const lead = join(fixture.profile, "lead.json");
  mkdirSync(fixture.profile, { recursive: true });
  writeFileSync(lead, '["pi"]\n');
  fixture.run(String.raw`touch "$BSTACK_PI_DIR/"$'\377' "$BSTACK_PI_DIR.sha256"`);
  refused(fixture);
  nonempty(lead);
});

it("receipt refusal does not take a working mixed profile offline", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can write mode 500");
  const { share, profile, deploy, run } = configured(ctx, "");
  deploy(login);
  restricted(share, 0o500, 0o700, () => run("rc=0; deploy_bstack || rc=$?; [[ $rc == 1 ]]", login));
  nonempty(join(profile, "lead.json"), join(profile, "extensions/guard.ts"));
});

it("an unreadable old template blocks uninstall but not publication", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can read mode 000");
  const fixture = configured(ctx, "", "stat", "sha256sum", "perl", "rmdir");
  const templates = join(fixture.env.XDG_CONFIG_HOME!, "herdr-core/templates");
  const builder = join(templates, "bstack-builder.md");
  mkdirSync(templates, { recursive: true });
  writeFileSync(builder, "managed by bercail (bstack)\n");
  restricted(builder, 0, 0o600, () => {
    fixture.deploy(login);
    nonempty(join(fixture.profile, "lead.json"));
    bothRefuse(fixture, builder);
    restricted(templates, 0, 0o700, () => refused(fixture));
  });
});

it("uninstall removes only the Pi profile; deploy has no switch, whatever enabled or harness say", (ctx) => {
  const { env, profile, config, deploy, run } = configured(ctx, "claude-bridge");
  deploy();
  const templates = join(env.XDG_CONFIG_HOME!, "herdr-core/templates");
  mkdirSync(templates, { recursive: true });
  const judge = join(templates, "bstack-judge.md");
  writeFileSync(judge, "---\nname: bstack-judge\ndescription: x (managed by bercail (bstack))\n---\n");
  const personal = [join(templates, "reviewer.md"), join(templates, "bstack-mine.md")];
  for (const file of personal) writeFileSync(file, "mine\n");
  run("remove_bstack");
  absent(profile, judge);
  for (const file of personal) expect(statSync(file).isFile()).toBe(true);

  config('enabled = false\nharness = "old"\n');
  deploy();
  expect(statSync(join(profile, "lead.json")).isFile()).toBe(true);
  expect(json(join(profile, "roles.json"))).toHaveProperty("bstack-builder");
});
