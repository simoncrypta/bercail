// Real Pi, offline provider: the guard blocks git push --force, runs a commit
// with a warning in its result, follows a repo's trusted push policy (logged),
// refuses the push again in a headless run once the repo is untrusted, and
// refuses a judge's and a background Shep's commit, and runs a push to a scratch
// repo with a warning. Warnings and refusals land
// in guard-warnings.jsonl. A desk secret reaches op through the shim and nothing
// else.
// Usage: PI_GUARD_BIN=PI node tests/pi_guard_live.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pi = process.env.PI_GUARD_BIN || "pi";
const dir = mkdtempSync(join(tmpdir(), "pi-guard-"));
const bercail = resolve(root, "bin/bercail");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: dir,
  XDG_STATE_HOME: join(dir, "state"),
  XDG_CONFIG_HOME: join(dir, "config"),
  XDG_CACHE_HOME: join(dir, "cache"),
  BERCAIL_SCRATCH_ROOT: join(dir, "scratch"),
  PI_CODING_AGENT_DIR: join(dir, "agent"),
  PI_OFFLINE: "1",
  TMPDIR: dir,
  BERCAIL_BIN: bercail,
  GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
delete env.BERCAIL_ROLE;
delete env.HC_TERMINAL_ID;
delete env.BERCAIL_CONFIG;
delete env.BERCAIL_OP_SERVICE_ACCOUNT;

// No desk here reaches your 1Password op. Every run finds a fake op first on PATH,
// and the guard's shim runs only that fake: a scratch profile whose shim names it
// instead of the system paths. Called with a desk secret's dummy token, the fake
// says op-got-token; called without it, by a desk that missed the shim, it logs the
// call and fails, and so does this proof.
const token = `ops_dummy-${process.pid}-${Date.now()}`;
const fakeBin = join(dir, "fake-bin");
const unshimmed = join(dir, "op-unshimmed.log");
mkdirSync(fakeBin);
writeFileSync(
  join(fakeBin, "op"),
  `#!/bin/sh\n[ "$OP_SERVICE_ACCOUNT_TOKEN" = "${token}" ] && { echo op-got-token; exit 0; }\n` +
    `echo "$*" >>${unshimmed}\necho "fake op: reached without the desk secret's shim" >&2\nexit 97\n`,
);
// Where you cannot write it, as the shim requires of the real op.
chmodSync(join(fakeBin, "op"), 0o555);
chmodSync(fakeBin, 0o555);
env.PATH = `${fakeBin}:${process.env.PATH}`;
// The guard finds the shim beside its own folder.
const profile = join(dir, "profile");
mkdirSync(join(profile, "extensions"), { recursive: true });
mkdirSync(join(profile, "op-shim"));
const profileGuard = join(profile, "extensions/guard.ts");
copyFileSync(resolve(root, "bstack/pi/extensions/guard.ts"), profileGuard);
const fixed = "for candidate in /usr/bin/op /usr/local/bin/op /opt/homebrew/bin/op; do";
const realShim = readFileSync(resolve(root, "bstack/pi/op-shim/op"), "utf8");
assert.ok(realShim.includes(fixed), "the shim no longer names where op is");
const fakeShim = realShim.replace(fixed, `for candidate in ${join(fakeBin, "op")}; do`);
writeFileSync(join(profile, "op-shim/op"), fakeShim);
chmodSync(join(profile, "op-shim/op"), 0o755);
const unshimmedCalls = () => (existsSync(unshimmed) ? readFileSync(unshimmed, "utf8").trim().split("\n") : []);

function runPi(cwd: string, commands: (string | null)[], extra: NodeJS.ProcessEnv = {}, more: string[] = []) {
  const args = [
    "--offline",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-mcp",
    "--mode",
    "json",
    "-p",
    "-e",
    profileGuard,
    "-e",
    resolve(root, "tests/pi_guard_provider.ts"),
    "--model",
    "fake-guard/model",
    ...more,
    "Do the git work.",
  ];
  const result = spawnSync(pi, args, {
    env: { ...env, ...extra, PI_GUARD_COMMANDS: JSON.stringify(commands) },
    cwd,
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.doesNotMatch(result.stderr, /Failed to load extension/i, result.stderr);
  return result;
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { env, cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

try {
  mkdirSync(join(dir, "agent"), { recursive: true });
  writeFileSync(
    join(dir, "agent/settings.json"),
    JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }),
  );

  // A desk's op is the fake, checked before any run calls op.
  let result = runPi(dir, ["printf 'op-is=%s\\n' \"$(command -v op)\"", "git push --force"]);
  assert.match(result.stdout, new RegExp(`op-is=${fakeBin}/op`), `stdout: ${result.stdout}`);
  assert.match(result.stdout, /Force-push is blocked/, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.doesNotMatch(result.stdout, /No configured push destination|Everything up-to-date/, "the push must not run");
  console.log("PASS: real Pi blocked git push --force");

  // op read piped into a command: with op failing the pipe would still run it.
  const fed = join(dir, "fed");
  result = runPi(dir, [`op read op://v/i/p | touch ${fed}`]);
  assert.match(result.stdout, /still runs on an empty value/, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.equal(existsSync(fed), false, "the consumer must not run");
  console.log("PASS: real Pi blocked op read piped into a command");

  // A repo whose policy lets branch pushes through, with a local bare remote.
  const repo = join(dir, "repo");
  const remote = join(dir, "remote.git");
  git(dir, "init", "-q", "--bare", remote);
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "remote", "add", "origin", remote);
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "branch"\nrules = "Squash nothing."\n');
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  git(repo, "switch", "-qc", "feature");
  const trust = spawnSync(bercail, ["policy", "trust", repo], { env, encoding: "utf8" });
  assert.equal(trust.status, 0, trust.stderr);

  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  result = runPi(repo, [
    "git commit -qm 'add a'",
    "git push -q origin feature",
    "git push --force origin feature",
    "git push origin feature:main",
  ]);
  const out = `stdout: ${result.stdout}\nstderr: ${result.stderr}`;
  assert.equal(git(repo, "log", "-1", "--format=%s"), "add a", out);
  assert.equal(git(remote, "rev-parse", "feature"), git(repo, "rev-parse", "HEAD"), out);
  assert.match(result.stdout, /bercail guard warning: This commit ran, but desks stage/, out);
  assert.match(result.stdout, /Force-push is blocked/, out);
  assert.match(result.stdout, /headless run stages/, out);
  assert.notEqual(
    spawnSync("git", ["rev-parse", "--verify", "-q", "main"], { env, cwd: remote }).status,
    0,
    "the push to main must not run",
  );
  assert.match(result.stdout, /policy-in-prompt=yes/, out);
  const lines = (name: string) =>
    readFileSync(join(dir, "state/bercail", name), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { command: string; approved?: string[]; kind?: string });
  const log = lines("guard-approvals.jsonl");
  assert.deepEqual(
    log.map((entry) => entry.command),
    ["git push -q origin feature"],
  );
  assert.match(log[0].approved?.[0] ?? "", /push = branch \(repo\)/);
  // The force-push and op read refusals above come first.
  assert.deepEqual(
    lines("guard-warnings.jsonl")
      .slice(2)
      .map((entry) => [entry.kind, entry.command]),
    [
      ["warning", "git commit -qm 'add a'"],
      ["refusal", "git push --force origin feature"],
      ["refusal", "git push origin feature:main"],
    ],
  );
  console.log(
    "PASS: real Pi ran a commit with a warning, let a trusted policy's push through, logged both, and still blocked force and main",
  );

  // Untrusted, the repo asks before a push: a headless commit still runs with a
  // warning, and the push is refused.
  const untrust = spawnSync(bercail, ["policy", "untrust", repo], { env, encoding: "utf8" });
  assert.equal(untrust.status, 0, untrust.stderr);
  writeFileSync(join(repo, "b.txt"), "b\n");
  git(repo, "add", "b.txt");
  const before = git(remote, "rev-parse", "feature");
  result = runPi(repo, ["git commit -qm 'add b'", "git push -q origin feature"]);
  assert.match(result.stdout, /bercail guard warning: This commit ran/, `stdout: ${result.stdout}`);
  assert.match(result.stdout, /headless run stages/, `stdout: ${result.stdout}`);
  assert.equal(git(repo, "log", "-1", "--format=%s"), "add b");
  assert.equal(git(remote, "rev-parse", "feature"), before, "the push must not run");
  console.log("PASS: real Pi ran a headless commit with a warning in a repo that asks, and refused its push");

  // The judge and background Shep never commit.
  writeFileSync(join(repo, "c.txt"), "c\n");
  git(repo, "add", "c.txt");
  for (const role of ["judge", "shep-bg"]) {
    result = runPi(repo, ["git commit -qm 'add c'"], { BERCAIL_ROLE: role });
    assert.match(result.stdout, /read-only|does not commit/, `${role} stdout: ${result.stdout}`);
    assert.equal(git(repo, "log", "-1", "--format=%s"), "add b", role);
  }
  const kinds = lines("guard-warnings.jsonl").map((entry) => entry.kind);
  assert.deepEqual(kinds.slice(-4), ["warning", "refusal", "refusal", "refusal"], kinds.join(" "));
  console.log("PASS: real Pi refused a judge's commit and a background Shep's, and logged each");

  // The same repo's push to a bare repo in bercail's scratch folder runs, with a warning.
  const scratch = join(dir, "scratch/1/o.git");
  git(dir, "init", "-q", "--bare", scratch);
  result = runPi(repo, [`git push -q ${scratch} feature`]);
  assert.match(result.stdout, /bercail's scratch folder on this machine, so it ran without asking/, result.stdout);
  assert.equal(git(scratch, "rev-parse", "feature"), git(repo, "rev-parse", "HEAD"));
  console.log("PASS: real Pi ran a headless push to a scratch repo with a warning");

  // A desk secret: the dummy token in a 0600 file.
  const secrets = join(dir, "secrets");
  mkdirSync(secrets, { mode: 0o700 });
  writeFileSync(join(secrets, "ds-agents.op"), `${token}\n`, { mode: 0o600 });
  const ds = join(dir, "ds-repo");
  git(dir, "init", "-q", "-b", "main", ds);
  mkdirSync(join(dir, "config/bercail"), { recursive: true });
  writeFileSync(
    join(dir, "config/bercail/config.toml"),
    `[desk_secrets."${ds}"]\nop_service_account = "${join(secrets, "ds-agents.op")}"\n`,
  );
  // The guard does not read a script file: this sees the shell's whole environment.
  writeFileSync(join(dir, "env-check.sh"), `env | grep -q '${token}' && echo env-has-token || echo env-clean\n`);
  result = runPi(ds, [
    "printf 'op-is=%s\\n' \"$(command -v op)\"; op whoami",
    `sh ${join(dir, "env-check.sh")}`,
    "env | wc -l",
    `cat ${join(secrets, "ds-agents.op")}`,
    "op item list",
  ]);
  const dsOut = `stdout: ${result.stdout}\nstderr: ${result.stderr}`;
  assert.match(result.stdout, new RegExp(`op-is=${profile}/op-shim/op`), dsOut);
  assert.match(result.stdout, /op-got-token/, dsOut);
  assert.match(result.stdout, /env-clean/, dsOut);
  assert.match(result.stdout, /printing the environment/, dsOut);
  assert.match(result.stdout, /op shim alone/, dsOut);
  assert.match(result.stdout, /listing the vault/, dsOut);
  // Herdr's native resume runs bercail-desk-agent --resume, which reopens the desk's
  // transcript with --session: the resumed Pi gets the shim again. The provider counts
  // the transcript's replies, so the check goes after them.
  const dsSessions = join(
    dir,
    "agent/sessions",
    readdirSync(join(dir, "agent/sessions")).find((name) => name.includes("ds-repo"))!,
  );
  const transcript = join(dsSessions, readdirSync(dsSessions)[0]!);
  const replies = readFileSync(transcript, "utf8")
    .split("\n")
    .filter((line) => line && JSON.parse(line).message?.role === "assistant").length;
  result = runPi(ds, [...Array<null>(replies).fill(null), "printf 'op-is=%s\\n' \"$(command -v op)\"; op whoami"], {}, [
    "--session",
    transcript,
  ]);
  const resumedOut = `stdout: ${result.stdout}\nstderr: ${result.stderr}`;
  assert.match(result.stdout, new RegExp(`op-is=${profile}/op-shim/op`), resumedOut);
  assert.match(result.stdout, /op-got-token/, resumedOut);
  const sessions = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? sessions(join(folder, entry.name)) : [readFileSync(join(folder, entry.name), "utf8")],
    );
  for (const text of [dsOut, resumedOut, ...sessions(join(dir, "agent"))])
    assert.equal(text.includes(token), false, "the token reached Pi's output or its session files");
  assert.deepEqual(unshimmedCalls(), [], "a desk called op without the shim");
  result = runPi(ds, ["printf 'op-is=%s\\n' \"$(command -v op)\"; op whoami || true"], { BERCAIL_ROLE: "judge" });
  assert.match(result.stdout, new RegExp(`op-is=${fakeBin}/op`), `stdout: ${result.stdout}`);
  assert.doesNotMatch(result.stdout, /op-got-token/, `stdout: ${result.stdout}`);
  assert.match(result.stdout, /fake op: reached without the desk secret's shim/, `stdout: ${result.stdout}`);
  assert.deepEqual(unshimmedCalls(), ["whoami"], "only the judge calls op without the shim");
  console.log(
    "PASS: real Pi in a repo with a desk secret: op got the token through the shim, also on the reopened session, the shell and session never did, the judge had no shim, and no desk reached an op but the fake",
  );
} catch (error) {
  console.error(`Artifacts: ${dir}`);
  throw error;
}
if (existsSync(join(dir, "fake-bin"))) chmodSync(join(dir, "fake-bin"), 0o755);
rmSync(dir, { recursive: true, force: true });
