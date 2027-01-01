// The one project extension bercail's launchers load: Entire's, with -e beside
// --no-extensions. -e skips Pi's trust check, so src/entireExtension.ts makes it.
import { cpSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT, writeJson } from "./shell.ts";

const REL = ".pi/extensions/entire/index.ts";

// A repo with Entire on, its extension committed, in a folder Pi trusts.
function project(ctx: TestContext) {
  const shell = isolate();
  const { dir, home, env, run, need, needCompiled, stub } = shell;
  need(ctx, "git", "jq");
  needCompiled(ctx);
  stub("bercail", 'exec "$ROOT/bin/bercail" "$@"');
  const repo = join(dir, "work/repo");
  const agent = join(home, ".pi/agent");
  const trust = join(agent, "trust.json");
  const git = (...args: Array<string>) => {
    const { status, output } = run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
    });
    expect(status, output).toBe(0);
  };
  mkdirSync(join(repo, ".entire"), { recursive: true });
  mkdirSync(join(repo, "sub"));
  mkdirSync(dirname(join(repo, REL)), { recursive: true });
  mkdirSync(agent, { recursive: true });
  writeJson(join(repo, ".entire/settings.json"), { enabled: true });
  writeFileSync(join(repo, REL), "");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "entire");
  writeJson(trust, { [join(dir, "work")]: true });
  const extension = (at = repo, agentDir = "") => {
    const { status, output } = run([join(ROOT, "bin/bercail"), "job", "entire-extension", "--", at, agentDir]);
    expect(status, output).toBe(0);
    return output.trimEnd();
  };
  return { ...shell, env, repo, agent, trust, git, extension, stub, file: join(repo, REL) };
}

it("a trusted checkout with Entire on gives its committed extension", (ctx) => {
  const { extension, file } = project(ctx);
  expect(extension()).toBe(file);
});

it("a folder Pi does not trust gives none: the closest saved decision counts, then Pi's default", (ctx) => {
  const { dir, repo, agent, trust, extension, file } = project(ctx);
  const settings = join(agent, "settings.json");
  const work = join(dir, "work");
  writeJson(trust, { [work]: true, [repo]: false });
  expect(extension(), "a closer no").toBe("");
  writeJson(trust, { [work]: true, [repo]: null });
  expect(extension(), "a cleared decision leaves the parent's").toBe(file);
  writeJson(trust, { [`${repo}-other`]: true });
  expect(extension(), "a sibling folder's yes").toBe("");
  writeJson(settings, { defaultProjectTrust: "always" });
  expect(extension(), "no decision, always trusted").toBe(file);
  writeJson(trust, { [`${work}${"/".repeat(20)}`]: true, [`${repo}/`]: false });
  expect(extension(), "Pi reads a key with a trailing slash too").toBe("");
  writeJson(trust, { "/": false });
  expect(extension(), "a no for / covers every folder").toBe("");
  writeFileSync(trust, "{ broken");
  expect(extension(), "a trust.json that cannot be read is no yes").toBe("");
  rmSync(trust);
  writeJson(settings, { defaultProjectTrust: "never" });
  expect(extension()).toBe("");
  rmSync(settings);
  expect(extension(), "Pi would ask").toBe("");
});

it("a trust.json Pi would refuse, or that bercail cannot read, is a no even where Pi's default is yes", (ctx) => {
  const { dir, repo, agent, trust, extension, file } = project(ctx);
  writeJson(join(agent, "settings.json"), { defaultProjectTrust: "always" });
  writeJson(trust, {});
  expect(extension(), "no decision, always trusted").toBe(file);
  for (const text of [
    "",
    "[]",
    "null",
    `{"${repo}": "yes"}`,
    `{"${repo}": true, "/x": 1}`,
    `{"${repo}": true, "/x": 1e999}`,
    `\uFEFF\uFEFF{"${repo}": true}`,
    '{"work": true}',
  ]) {
    writeFileSync(trust, text);
    expect(extension(), text).toBe("");
  }
  for (const spellings of [
    { [repo]: true, [`${repo}/`]: false },
    { [`${repo}/`]: false, [repo]: true },
  ]) {
    writeJson(trust, spellings);
    expect(extension(), "two spellings of one folder: the no").toBe("");
  }
  rmSync(trust);
  symlinkSync(join(dir, "gone.json"), trust);
  expect(extension(), "a dangling link").toBe("");
  rmSync(trust);
  mkdirSync(trust);
  expect(extension(), "a folder").toBe("");
});

it("Entire's settings that bercail cannot read, or whose enabled is no boolean, are off", (ctx) => {
  const { repo, extension, file } = project(ctx);
  const settings = join(repo, ".entire/settings.json");
  const local = join(repo, ".entire/settings.local.json");
  const bad = ["", "{ broken", "null", "[]", '{"enabled": null}', '{"enabled": "false"}'];
  for (const text of bad) {
    writeFileSync(local, text);
    expect(extension(), `local ${text}`).toBe("");
  }
  writeFileSync(local, "{}");
  expect(extension(), "a local file that does not say").toBe(file);
  rmSync(local);
  for (const text of [...bad, '{"enabled": false}']) {
    writeFileSync(settings, text);
    expect(extension(), text).toBe("");
  }
  writeJson(local, { enabled: true });
  expect(extension(), "a project file that is off, under a local one that is on").toBe(file);
  writeFileSync(settings, "{ broken");
  expect(extension(), "a broken project file under a local one that is on").toBe("");
  rmSync(settings);
  expect(extension(), "on in the local file alone").toBe(file);
  for (const text of [...bad, "{}", '{"enabled": false}']) {
    writeFileSync(local, text);
    expect(extension(), `the local file alone, ${text}`).toBe("");
  }
  rmSync(local);
  expect(extension(), "no settings").toBe("");
});

it("git that fails, or a GIT_DIR of another repo, is no yes", (ctx) => {
  const { dir, env, repo, git, stub, extension, file } = project(ctx);
  git("rm", "-q", "--cached", REL);
  git("commit", "-qm", "untrack");
  const other = join(dir, "other");
  mkdirSync(dirname(join(other, REL)), { recursive: true });
  writeFileSync(join(other, REL), "");
  git("init", "-q", other);
  git("-C", other, "add", ".");
  git("-C", other, "commit", "-qm", "entire");
  env.GIT_DIR = join(other, ".git");
  expect(extension(), "another repo's HEAD has it").toBe("");
  delete env.GIT_DIR;
  git("add", REL);
  expect(extension(), "staged only").toBe("");
  git("commit", "-qm", "entire again");
  expect(extension(repo)).toBe(file);
  writeJson(join(repo, ".entire/settings.local.json"), { enabled: true });
  writeFileSync(join(repo, ".git/index"), "broken");
  expect(extension(), "unreadable index").toBe("");
  rmSync(join(repo, ".entire/settings.local.json"));
  stub("git", "exit 1");
  expect(extension()).toBe("");
});

it("another Pi agent folder's trust decides for a Pi that runs on it", (ctx) => {
  const { dir, home, repo, extension, file } = project(ctx);
  const other = join(dir, "other-agent");
  mkdirSync(other);
  expect(extension(repo, other)).toBe("");
  writeJson(join(other, "trust.json"), { [repo]: true });
  expect(extension(repo, other)).toBe(file);
  // As Pi reads the folder's name: ~ is HOME, never a folder of the repo, and so is ~/.
  for (const name of ["~", "file:", `file:${other}`]) {
    mkdirSync(join(repo, name), { recursive: true });
    writeJson(join(repo, name, "trust.json"), { [repo]: true });
    expect(extension(repo, name), name).toBe("");
  }
  expect(extension(repo, `file://${other}`), "a URL is not read").toBe("");
  writeJson(join(home, "trust.json"), { [repo]: true });
  expect(extension(repo, "~")).toBe(file);
  expect(extension(repo, "~/.pi/agent")).toBe(file);
});

it("a review worktree gives none, whatever Pi trusts, by its own path or a link to it", (ctx) => {
  const { dir, repo, extension } = project(ctx);
  const review = `${repo}.review-12`;
  renameSync(repo, review);
  expect(extension(review)).toBe("");
  symlinkSync(review, join(dir, "work/link"));
  expect(extension(join(dir, "work/link"))).toBe("");
  // Only the name review-pr gives is one.
  renameSync(review, `${repo}.review-notes`);
  expect(extension(`${repo}.review-notes`)).toBe(join(`${repo}.review-notes`, REL));
});

it("Entire off, an uncommitted extension, a subfolder and a missing folder give none", (ctx) => {
  const { repo, git, extension, file } = project(ctx);
  expect(extension(join(repo, "sub")), "Pi loads .pi from its own folder only").toBe("");
  expect(extension(join(repo, "gone"))).toBe("");
  writeJson(join(repo, ".entire/settings.local.json"), { enabled: false });
  expect(extension(), "off on this machine").toBe("");
  rmSync(join(repo, ".entire/settings.local.json"));
  rmSync(file);
  expect(extension(), "committed, gone from disk").toBe("");
  writeFileSync(file, "");
  git("rm", "-q", "--cached", REL);
  git("commit", "-qm", "untrack");
  expect(extension(), "on disk, not committed").toBe("");
});

// bercail-desk-agent with a Pi that prints its argv, one word a line.
function desk(ctx: TestContext) {
  const fixture = project(ctx);
  const { home, run, stub } = fixture;
  const profile = join(home, ".local/share/bercail/pi");
  const guard = join(profile, "extensions/guard.ts");
  mkdirSync(dirname(guard), { recursive: true });
  for (const name of ["guard.ts", "review.ts"]) writeFileSync(join(profile, "extensions", name), "");
  writeJson(join(profile, "lead.json"), ["pi", "-e", guard, "-e", "/x/last.ts", "--no-extensions", "--skill", "/s"]);
  stub("pi", `printf '%s\\n' "$@"`);
  const start = (cwd: string, ...args: Array<string>) => {
    const { status, output } = run([join(ROOT, "bin/bercail-desk-agent"), ...args], { cwd });
    expect(status, output).toBe(0);
    return output.trimEnd().split("\n");
  };
  // The argv of a headless stage in WORKTREE.
  const headless = (worktree: string) => {
    const { status, output } = run([
      "bash",
      "-euc",
      `source "$ROOT/skills/handoff/scripts/handoff-stages.sh"
       handoff_build_pi_argv pi id "Go." bstack "$1/lead.json" "" "$2"
       printf '%s\\n' "\${HANDOFF_START_ARGV[@]}"`,
      "x",
      profile,
      worktree,
    ]);
    expect(status, output).toBe(0);
    return output.trimEnd().split("\n");
  };
  return { ...fixture, guard, profile, start, headless };
}

it("a desk loads Entire's extension after its own, and runs with --no-extensions once", (ctx) => {
  const { repo, file, guard, start } = desk(ctx);
  const lead = start(repo, "--prompt", "Go.");
  expect(lead.slice(lead.indexOf(guard) - 1)).toEqual(
    ["-e", guard, "-e", "/x/last.ts", "-e", file, "--no-extensions", "--skill", "/s", "Go."], // the guard reads a command first
  );
  expect(lead.filter((word) => word === "--no-extensions")).toHaveLength(1);
  const custom = start(repo, "pi", "--verbose", "--", "-e", "is a message");
  expect(custom[0], "a command without the flag gets it").toBe("--no-extensions");
  expect(custom.slice(custom.indexOf(guard))).toEqual([guard, "-e", file, "--verbose", "--", "-e", "is a message"]);
});

it("a desk loads no Entire extension with --no-approve, in a review worktree, or on an agent folder that does not trust", (ctx) => {
  const { dir, repo, profile, start } = desk(ctx);
  const review = join(profile, "extensions/review.ts");
  const entire = (words: Array<string>) => words.filter((word) => word.endsWith(REL));
  expect(entire(start(repo, "pi")), "the same desk, trusted").toHaveLength(1);
  expect(entire(start(repo, "pi", "-e", review, "--no-approve"))).toEqual([]);
  expect(entire(start(repo, "pi", "-na"))).toEqual([]);
  expect(entire(start(repo, "pi", "--agent-dir", join(dir, "none")))).toEqual([]);
  renameSync(repo, `${repo}.review-7`);
  const words = start(`${repo}.review-7`);
  expect(entire(words)).toEqual([]);
  expect(words).toContain("--no-extensions");
});

it("a check that cannot run leaves a desk and a headless stage without the extension, and both still start", (ctx) => {
  const { dir, file, repo, run, stub, start, headless } = desk(ctx);
  const entire = (words: Array<string>) => words.filter((word) => word.endsWith(REL));
  expect(entire(start(repo, "pi"))).toHaveLength(1);
  // An install with no compiled program, then one that prints the path and fails.
  const install = join(dir, "install");
  cpSync(join(ROOT, "bin"), join(install, "bin"), { recursive: true });
  cpSync(join(ROOT, "lib"), join(install, "lib"), { recursive: true, dereference: true });
  const installed = () => {
    const { status, output } = run([join(install, "bin/bercail-desk-agent"), "pi", "Go."], { cwd: repo });
    expect(status, output).toBe(0);
    expect(output).toContain("cannot check the Entire extension");
    const words = output.trimEnd().split("\n");
    expect(words.at(-1), "Pi started").toBe("Go.");
    return entire(words);
  };
  expect(installed()).toEqual([]);
  mkdirSync(join(install, "libexec"));
  writeFileSync(join(install, "libexec/bercail"), `#!/bin/sh\necho '${file}'\nexit 1\n`, { mode: 0o755 });
  expect(installed()).toEqual([]);
  expect(entire(headless(repo))).toHaveLength(1);
  stub("bercail", `echo '${file}'; exit 1`);
  const words = headless(repo);
  expect(entire(words)).toEqual([]);
  expect(words.at(-1)).toBe("Go.");
});

it("a headless stage loads Entire's extension from its worktree, not in a review worktree", (ctx) => {
  const { repo, file, guard, headless } = desk(ctx);
  const words = headless(repo);
  expect(words).toContain("--no-extensions");
  expect(words.indexOf(file)).toBeGreaterThan(words.indexOf(guard));
  expect(words.indexOf(file)).toBeLessThan(words.indexOf("--"));
  renameSync(repo, `${repo}.review-7`);
  expect(headless(`${repo}.review-7`).filter((word) => word.endsWith(REL))).toEqual([]);
});
