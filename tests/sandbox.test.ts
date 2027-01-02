// A scratch HOME must not share the account's Herdr socket. The hc stand-in
// logs the paths it would reach, including any socket or bus overrides.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const cli = join(ROOT, "bin/bercail");
const proof = join(ROOT, "tests/proof.sh");
const fix = "bercail sandbox <dir> -- <command>";

function sandbox(ctx: TestContext) {
  const { dir, home, env, run, stub, need, needCompiled, unavailable } = isolate();
  need(ctx, "getent");
  const uid = String(process.getuid?.());
  const passwd = run(["getent", "passwd", uid]);
  const account = passwd.output.split(":")[5];
  if (passwd.status !== 0 || !account || account === home) unavailable(ctx, `no passwd home for uid ${uid}`);
  const runtime = `/run/user/${uid}`;
  const box = join(dir, "box");
  const calls = join(dir, "hc.log");
  env.CALLS = calls;
  stub(
    "hc",
    `printf '%s|%s|%s|%s|%s\\n' "$*" "$HOME" "$XDG_RUNTIME_DIR" "\${HC_SOCKET-unset}" "\${DBUS_SESSION_BUS_ADDRESS-unset}" >>"$CALLS"
exit 3`,
  );
  return { dir, runtime, box, calls, run, needCompiled };
}

it("a bercail command in a scratch HOME with the account's runtime dir stops before its first hc call", (ctx) => {
  const { runtime, run, calls } = sandbox(ctx);
  const result = run([cli, "desk", "prompt", "t1"], { env: { XDG_RUNTIME_DIR: runtime } });
  expect(result.status, result.output).toBe(1);
  expect(result.output).toMatch(new RegExp(`XDG_RUNTIME_DIR is still your account's ${runtime}.*${fix}`, "s"));
  expect(existsSync(calls)).toBe(false);
});

it("install.sh in a scratch HOME with the account's runtime dir stops as it loads, before it reads its options", (ctx) => {
  const { runtime, run } = sandbox(ctx);
  // --help ensures a regression cannot trigger an install.
  const result = run(["bash", join(ROOT, "install.sh"), "--help"], { env: { XDG_RUNTIME_DIR: runtime } });
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain(fix);
});

it("bercail sandbox gives a command its own HOME and 0700 runtime dir, so its hc calls reach only the box's socket", (ctx) => {
  const { box, runtime, calls, run, needCompiled } = sandbox(ctx);
  needCompiled(ctx);
  const result = run([cli, "sandbox", box, "--", cli, "desk", "prompt", "t1"], {
    env: {
      XDG_RUNTIME_DIR: runtime,
      HC_SOCKET: `${runtime}/herdr-core/default.sock`,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus`,
    },
  });
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("no live terminal t1");
  expect(readFileSync(calls, "utf8")).toBe(`get t1 --json|${box}/home|${box}/run|unset|unset\n`);
  expect(statSync(box).mode & 0o7777).toBe(0o700);
  expect(statSync(join(box, "run")).mode & 0o7777).toBe(0o700);
});

// The guard judges the first word after -- as the program, so an option of exec there must not
// run a later word.
it("bercail sandbox runs only the first word after --, never one behind an option of exec", (ctx) => {
  const { box, run } = sandbox(ctx);
  expect(run([cli, "sandbox", box, "--", "echo", "ran"]).output).toBe("ran\n");
  for (const words of [["--"], ["-c"], ["-a", "x"]]) {
    const result = run([cli, "sandbox", box, "--", ...words, "echo", "ran"]);
    expect(result.status, result.output).toBe(127);
    expect(result.output).not.toMatch(/^ran$/m);
  }
});

it("bercail sandbox refuses a box that is a link, and makes nothing where it points", (ctx) => {
  const { dir, box, run } = sandbox(ctx);
  const elsewhere = join(dir, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, box);
  const result = run([cli, "sandbox", box, "--", "true"]);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("not a folder of yours");
  expect(readdirSync(elsewhere)).toEqual([]);
});

it("bercail sandbox refuses a reused box whose run is a link, before it changes anything or runs the command", (ctx) => {
  const { dir, box, run } = sandbox(ctx);
  const elsewhere = join(dir, "elsewhere");
  const ran = join(dir, "ran");
  mkdirSync(box, { mode: 0o700 });
  mkdirSync(elsewhere);
  chmodSync(elsewhere, 0o755);
  symlinkSync(elsewhere, join(box, "run"));
  const result = run([cli, "sandbox", box, "--", "touch", ran]);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain(`${box}/run: not a folder of yours`);
  expect(statSync(elsewhere).mode & 0o7777).toBe(0o755);
  expect(existsSync(ran)).toBe(false);
  expect(existsSync(join(box, "home"))).toBe(false);
});

it("bercail sandbox refuses a box others can write to", (ctx) => {
  const { box, run } = sandbox(ctx);
  mkdirSync(box);
  chmodSync(box, 0o777);
  const result = run([cli, "sandbox", box, "--", "true"]);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("others can write to it");
});

it("bercail sandbox rejects a writable box even when its name is just a newline", () => {
  const { dir, run } = isolate();
  const box = join(dir, "\n");
  mkdirSync(box);
  chmodSync(box, 0o777);
  const result = run([cli, "sandbox", "\n", "--", "true"]);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("others can write to it");
});

it("bercail sandbox stops before the command if find cannot check permissions", () => {
  const { dir, run, stub } = isolate();
  const box = join(dir, "box");
  const ran = join(dir, "ran");
  mkdirSync(box);
  chmodSync(box, 0o777);
  stub("find", "exit 1");
  const result = run([cli, "sandbox", box, "--", "touch", ran]);
  expect(existsSync(ran)).toBe(false);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain(`cannot check permissions on ${realpathSync(box)}`);
});

it.each(["my box\n", "\n"])("bercail sandbox keeps a trailing newline in %j", (name) => {
  const { dir, run } = isolate();
  const box = join(realpathSync(dir), name);
  const script = `printf '%s\\n' "$HOME" "$XDG_RUNTIME_DIR" "$TMPDIR"`;
  const result = run([cli, "sandbox", name, "--", "bash", "-c", script]);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toBe(`${box}/home\n${box}/run\n${box}/tmp\n`);
});

it("a relative launcher finds its libs with CDPATH set", (ctx) => {
  const { run, needCompiled } = isolate();
  needCompiled(ctx);
  // run's exec can turn the program name into an absolute path.
  const result = run(["bash", "bin/bercail", "version"], { cwd: ROOT, env: { CDPATH: "." } });
  expect(result.status, result.output).toBe(0);
  expect(result.output).toMatch(/^bercail \d+\.\d+\.\d+/);
});

it("a deployed bercail, whose libs are not beside it or under the scratch HOME, still runs a sandbox", (ctx) => {
  const { dir, runtime, box, run, calls } = sandbox(ctx);
  const deployed = join(dir, "deployed");
  mkdirSync(deployed);
  const command = join(deployed, "bercail");
  copyFileSync(cli, command);
  const result = run([command, "sandbox", box, "--", "hc", "ls"], { env: { XDG_RUNTIME_DIR: runtime } });
  expect(result.status, result.output).toBe(3);
  expect(readFileSync(calls, "utf8")).toBe(`ls|${box}/home|${box}/run|unset|unset\n`);
});

it("bercail sandbox takes a relative DIR as the folder under the working dir, whatever CDPATH says", (ctx) => {
  const { dir, box, run, calls } = sandbox(ctx);
  const result = run([cli, "sandbox", "box", "--", "hc", "ls"], { cwd: dir, env: { CDPATH: "." } });
  expect(result.status, result.output).toBe(3);
  expect(readFileSync(calls, "utf8")).toBe(`ls|${box}/home|${box}/run|unset|unset\n`);
});

function proofBox() {
  const { dir, run, stub } = isolate();
  const box = join(dir, "proof box");
  const bin = join(box, "bin");
  mkdirSync(bin, { recursive: true });
  const fake = (name: string) => writeFileSync(join(bin, name), '#!/bin/sh\nprintf ran >"$1"\n', { mode: 0o755 });
  fake("proof-tool");
  return { box, bin, run, stub, fake, marker: join(dir, "ran") };
}

it("proof.sh refuses a BASH_ENV that puts a different tool first, before the command starts", () => {
  const { box, run, stub, marker } = proofBox();
  stub("proof-tool", 'printf wrong >"$1"');
  const startup = join(box, "startup");
  writeFileSync(startup, 'export PATH="$DECOY:$PATH"\n');
  const result = run([proof, box, "proof-tool", "--", "proof-tool", marker], {
    env: { BASH_ENV: startup, DECOY: join(box, "../bin") },
  });
  expect(result.status, result.output).not.toBe(0);
  expect(result.output).toContain("BASH_ENV");
  expect(existsSync(marker)).toBe(false);
});

it.each(["missing", "shopt", "link", "noexec"])("proof.sh refuses the second fake (%s) before starting", (bad) => {
  const { box, bin, run, fake, marker } = proofBox();
  fake("shopt"); // A Bash builtin wins even over an executable first on PATH.
  symlinkSync("proof-tool", join(bin, "link"));
  writeFileSync(join(bin, "noexec"), "exit 0");
  const result = run([proof, box, "proof-tool", bad, "--", "proof-tool", marker]);
  expect(result.status, result.output).not.toBe(0);
  expect(result.output).toContain(bad);
  expect(existsSync(marker)).toBe(false);
});

it("proof.sh gives nested Bash only the box and its tools, preserving arguments and exit status", () => {
  const { box, bin, run, stub, fake } = proofBox();
  const tools = ["gt", "gh", "bd", "tuicr", "origin", "herdr-app", "claude", "pi"];
  for (const name of tools) fake(name);
  stub("caller-only", "exit 9");
  const script = `command -v "$@"
    command -v caller-only && exit 9
    [[ ! -v BASH_ENV && -z \${!GIT_@} ]] || exit 8
    printf '%s\\n' "$HOME" "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR" "$TMPDIR" "$0"
    exit 37`;
  const result = run([proof, box, ...tools, "--", "bash", "-c", script, "two words", ...tools], {
    env: { BASH_ENV: "", GIT_DIR: "elsewhere", GIT_WORK_TREE: "elsewhere" },
  });
  expect(result.status, result.output).toBe(37);
  expect(result.output.trimEnd().split("\n")).toEqual([
    ...tools.map((name) => join(bin, name)),
    `${box}/home`,
    `${box}/home/.config`,
    `${box}/run`,
    `${box}/tmp`,
    "two words",
  ]);
});
