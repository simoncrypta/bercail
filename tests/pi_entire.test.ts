// The one project extension bercail's launchers load: Entire's, with -e beside
// --no-extensions. -e skips Pi's trust check, so pi_entire_extension makes it.
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT, writeJson } from "./shell.ts";

const REL = ".pi/extensions/entire/index.ts";

// A repo with Entire on, its extension committed, in a folder Pi trusts.
function project(ctx: TestContext) {
  const shell = isolate();
  const { dir, home, env, run, need, stub } = shell;
  need(ctx, "git", "jq");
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
    const { status, output } = run([
      "bash",
      "-euc",
      'source "$ROOT/lib/pi-log.sh"; pi_entire_extension "$@"',
      "x",
      at,
      agentDir,
    ]);
    expect(status, output).toBe(0);
    return output;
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

it("another Pi agent folder's trust decides for a Pi that runs on it", (ctx) => {
  const { dir, repo, extension, file } = project(ctx);
  const other = join(dir, "other-agent");
  mkdirSync(other);
  expect(extension(repo, other)).toBe("");
  writeJson(join(other, "trust.json"), { [repo]: true });
  expect(extension(repo, other)).toBe(file);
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
  const { repo, git, extension } = project(ctx);
  expect(extension(join(repo, "sub")), "Pi loads .pi from its own folder only").toBe("");
  expect(extension(join(repo, "gone"))).toBe("");
  writeJson(join(repo, ".entire/settings.local.json"), { enabled: false });
  expect(extension(), "off on this machine").toBe("");
  rmSync(join(repo, ".entire/settings.local.json"));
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
  return { ...fixture, guard, profile, start };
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

it("a headless stage loads Entire's extension from its worktree, not in a review worktree", (ctx) => {
  const { repo, file, run, profile, guard } = desk(ctx);
  const argv = (worktree: string) => {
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
  const words = argv(repo);
  expect(words).toContain("--no-extensions");
  expect(words.indexOf(file)).toBeGreaterThan(words.indexOf(guard));
  expect(words.indexOf(file)).toBeLessThan(words.indexOf("--"));
  renameSync(repo, `${repo}.review-7`);
  expect(argv(`${repo}.review-7`).filter((word) => word.endsWith(REL))).toEqual([]);
});
