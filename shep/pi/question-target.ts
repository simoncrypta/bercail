import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  DEFAULT_SOURCE,
  type Question,
  type QuestionLand,
  type QuestionPush,
  type QuestionTarget,
} from "./questions.ts";

export interface TargetInput {
  kind: "planning" | "review" | "action";
  repo: string;
  issue: string | null;
  topic: string;
  desk: string | null;
  base: string | null;
  action: string | null;
}
const fail = (message: string): never => {
  throw new Error(`Question target: ${message}`);
};
function text(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) fail(`${field} must be nonempty`);
}
function nullable(value: unknown, field: string) {
  if (value !== null) text(value, field);
}
// Neither inherited git addressing nor a global beads database may redirect a target.
const targetEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(BEADS_|BD_|GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$)/.test(
          key,
        ),
    ),
  );
function run(command: string, args: string[], cwd: string, timeout = 5000): string {
  return execFileSync(command, args, {
    cwd,
    env: command === "bd" ? { ...targetEnv(), BEADS_GATE_WAIT_TIMEOUT: "500ms" } : targetEnv(),
    encoding: "utf8",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
// The brief's ten seconds, with a short gate wait so bd reports contention
// before the deadline. Never retry a timeout or a missing job.
function beadsJob(worktree: string, issue: string) {
  for (let attempt = 1; ; attempt++) {
    let out: string;
    try {
      out = run("bd", ["show", issue, "--json"], worktree, 10_000);
    } catch (error) {
      const { status, stdout, stderr, message } = error as Error & {
        status?: number;
        stdout?: string;
        stderr?: string;
      };
      let why = stderr?.trim() || message;
      try {
        const detail = JSON.parse(stdout || "").error;
        if (typeof detail === "string" && detail) why = detail;
      } catch {}
      if (status !== 1 || !why.includes("workspace gate busy") || attempt >= 10) fail(`bd show ${issue}: ${why}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      continue;
    }
    const jobs = JSON.parse(out);
    if (!Array.isArray(jobs) || jobs.length !== 1 || jobs[0]?.id !== issue)
      fail("issue does not match the repo's beads job");
    return jobs[0];
  }
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const gitPath = (cwd: string, name: string) => git(cwd, "rev-parse", "--path-format=absolute", "--git-path", name);
type Run = (args: string[], env?: NodeJS.ProcessEnv, input?: string) => SpawnSyncReturns<string>;
// git runs whose writes go to objects of their own, the repo's only read: a check only
// reads. One run can read what an earlier one of the same session wrote; nothing stays.
function session<T>(cwd: string, use: (run: Run, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "bercail-check-"));
  try {
    mkdirSync(join(dir, "objects"));
    const objects = {
      GIT_OBJECT_DIRECTORY: join(dir, "objects"),
      // One entry of a colon-separated list: quoted, as git reads a path with a colon.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(gitPath(cwd, "objects")),
    };
    return use(
      (args, env = {}, input) =>
        spawnSync("git", args, {
          cwd,
          env: { ...targetEnv(), ...env, ...objects },
          input,
          encoding: "utf8",
          timeout: 5000,
          maxBuffer: 16 * 1024 * 1024,
          stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        }),
      dir,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const scratch = (cwd: string, args: string[], env: (dir: string) => NodeJS.ProcessEnv = () => ({})) =>
  session(cwd, (run, dir) => run(args, env(dir)));
// The staged tree, from a copy of the index: git write-tree rewrites the index it reads.
function stagedTree(cwd: string): string {
  const index = gitPath(cwd, "index");
  const result = scratch(cwd, ["write-tree"], (dir) => {
    copyFileSync(index, join(dir, "index"));
    return { GIT_INDEX_FILE: join(dir, "index") };
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr.trim());
  return result.stdout.trim();
}
// The commits a merge under way merges (MERGE_HEAD), space-separated; null with none.
function mergeHead(cwd: string): string | null {
  try {
    return readFileSync(gitPath(cwd, "MERGE_HEAD"), "utf8").trim().split(/\s+/).join(" ") || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
const identity = (cwd: string) => realpathSync(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
// The checked-out branch as its full ref (a short name can be ambiguous), or null
// when HEAD is detached.
function branch(cwd: string): string | null {
  try {
    return git(cwd, "symbolic-ref", "-q", "HEAD");
  } catch {
    return null;
  }
}
function commit(cwd: string, ref: string): string {
  return git(cwd, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
}

// An idle hc may omit records. Only this desk's exact foreground process claim
// can replace them; a matching session open in some other terminal cannot.
function claimsSession(record: { pid?: number; session: string }, live: { foreground?: { pid?: number } }): boolean {
  const pid = record.pid;
  if (!Number.isInteger(pid) || !pid || pid < 1 || live.foreground?.pid !== pid || !process.env.XDG_RUNTIME_DIR)
    return false;
  try {
    const claim = JSON.parse(
      readFileSync(join(process.env.XDG_RUNTIME_DIR, "bercail/open-sessions", `${pid}.json`), "utf8"),
    );
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/)[19];
    return (
      claim.pid === pid &&
      /^\d+$/.test(ticks ?? "") &&
      claim.start_ticks === ticks &&
      Array.isArray(claim.sessions) &&
      claim.sessions.includes(record.session)
    );
  } catch {
    return false;
  }
}

const deskRecord = (desk: string) =>
  join(process.env.XDG_STATE_HOME || join(process.env.HOME!, ".local/state"), "bercail/desk-sessions", `${desk}.json`);

// The named desk's space and session, or why it cannot be bound. A desk problem is a
// warning on the card, never a refusal: the question binds to the repo and issue.
function deskFacts(desk: string, issue: string | null, worktree: string): { space: string; session: string } | string {
  let record;
  try {
    record = JSON.parse(readFileSync(deskRecord(desk), "utf8"));
  } catch {}
  if (!record || typeof record !== "object") return `desk ${desk} has no desk session record`;
  let live;
  try {
    live = JSON.parse(run("hc", ["get", desk, "--json"], worktree));
  } catch {}
  if (!live || typeof live !== "object") return `desk ${desk} is gone`;
  if (record.address !== desk || live.address !== desk || live.state !== "live" || live.reason != null)
    return `desk ${desk} is gone or not live at its recorded address`;
  const same = (path: unknown) => {
    try {
      return realpathSync(path as string) === worktree;
    } catch {
      return false;
    }
  };
  if (!same(record.cwd) || !same(live.foreground?.cwd || live.cwd)) return `desk ${desk} is not in the target worktree`;
  if (
    live.labels?.["bercail.role"] !== "agent" ||
    (record.issue || null) !== issue ||
    (live.labels?.["bercail.issue"] || null) !== issue
  )
    return `desk ${desk} belongs to another job`;
  if (typeof record.space !== "string" || !record.space || record.space !== live.labels?.["bercail.space"])
    return `desk ${desk}'s space does not match its session record`;
  const recorded =
    typeof record.session === "string" &&
    Object.hasOwn(live.records ?? {}, record.session) &&
    live.records[record.session]?.app === "pi";
  if (record.harness !== "pi" || !record.session || (!recorded && !claimsSession(record, live)))
    return `desk ${desk}'s Pi session could not be verified`;
  return { space: record.space, session: record.session };
}

// The worktree of REPO that the desk's session record names, or null.
function recordedWorktree(desk: string, repo: string): string | null {
  try {
    const record = JSON.parse(readFileSync(deskRecord(desk), "utf8"));
    const worktree = realpathSync(git(realpathSync(record.cwd), "rev-parse", "--show-toplevel"));
    return identity(worktree) === repo ? worktree : null;
  } catch {
    return null;
  }
}

// The trail `trail:<n>` names in the checkout's Entire project, as `bercail job id` reads
// it (src/jobs/, bercail's one trail reader): its ID, which an answer holds to (another
// project's trail N is another job), and its URL, for the card's link. A trail the project
// does not have refuses, as an issue from another repo does.
function trailFacts(id: string, worktree: string): { trailId: string; url: string } {
  let shown;
  try {
    shown = JSON.parse(run(process.env.BERCAIL_SHEP_BIN || "bercail", ["job", "id", id, "--repo", worktree], worktree));
  } catch (error) {
    fail(`bercail job id ${id}: ${((error as { stderr?: string }).stderr || (error as Error).message).trim()}`);
  }
  if (
    shown?.id !== id ||
    typeof shown.trail_id !== "string" ||
    !shown.trail_id ||
    typeof shown.url !== "string" ||
    !shown.url.startsWith("https://")
  )
    fail(`${id} does not match the repo's Entire trail`);
  return { trailId: shown.trail_id, url: shown.url };
}

// The target and its desk warnings. With beads false, a beads issue is taken as asked; with
// index false, the index and a merge under way are not read.
function inspectTarget(input: TargetInput, beads = true, index = true): { target: QuestionTarget; warnings: string[] } {
  if (!["planning", "review", "action"].includes(input.kind)) fail("invalid kind");
  text(input.repo, "repo");
  text(input.topic, "topic");
  for (const field of ["issue", "desk", "base", "action"] as const) nullable(input[field], field);
  if (input.kind !== "planning") {
    text(input.issue, "issue");
    text(input.base, "base");
    text(input.action, "action");
  }
  const given = realpathSync(git(realpathSync(input.repo), "rev-parse", "--show-toplevel"));
  const repo = identity(given);
  let worktree = given;
  let found: { space: string; session: string } | string | null = null;
  if (input.desk !== null) {
    if (!/^[a-zA-Z0-9_-]+$/.test(input.desk)) fail("desk must be an explicit terminal address");
    found = deskFacts(input.desk, input.issue, given);
    // A desk works in its own worktree: a card naming one that checks out in another
    // worktree of the repo binds there, whichever checkout Shep gave. Not a release, whose
    // base is the commit it names in the checkout given.
    const own = typeof found === "string" && input.action !== "release" ? recordedWorktree(input.desk, repo) : null;
    const there = own && own !== given ? deskFacts(input.desk, input.issue, own) : null;
    if (there && typeof there !== "string") [worktree, found] = [own!, there];
  }
  let trail: { trailId: string; url: string } | null = null;
  if (input.issue !== null) {
    if (input.issue.startsWith("-")) fail("invalid issue id");
    if (input.issue.startsWith("trail:")) trail = trailFacts(input.issue, worktree);
    else if (beads) beadsJob(worktree, input.issue);
  }
  const warnings: string[] = [];
  if (typeof found === "string") warnings.push(found);
  else if (input.desk === null && (input.kind !== "planning" || input.issue !== null))
    warnings.push("no desk: bound to the repo and issue only");
  const facts = typeof found === "string" ? null : found;
  const target: QuestionTarget = {
    repo,
    issue: input.issue,
    topic: input.topic,
    worktree,
    desk: input.desk,
    // Only a desk that checks out lends its space and session (Discuss branches it).
    space: facts?.space ?? null,
    session: facts?.session ?? null,
    // A planning question is about the plan, not a commit: new commits leave it fresh.
    branch: input.kind === "planning" ? null : branch(worktree),
    head: input.kind === "planning" ? null : commit(worktree, "HEAD"),
    stagedTree: input.kind === "planning" || !index ? null : stagedTree(worktree),
    baseRef: input.base,
    base: input.base === null ? null : commit(worktree, input.base),
    action: input.action,
    ...trail,
  };
  // A merge under way is part of what a commit of the staged tree makes.
  const merging = input.kind === "planning" || !index ? null : mergeHead(worktree);
  if (merging) target.mergeHead = merging;
  return { target, warnings };
}

export const captureTarget = (input: TargetInput): QuestionTarget => inspectTarget(input).target;

// What an answer holds to: the job, the staged tree, the base and HEAD as below. Not
// the desk, whose problems are warnings, nor the trail's link.
const UNBOUND = new Set<keyof QuestionTarget>(["space", "session", "url"]);

// A commit's tree and parents, from the commit object's own headers, which replace refs
// and grafts cannot fake. Null when it cannot be read.
function headers(cwd: string, oid: string): { tree: string | undefined; parents: string[] } | null {
  try {
    const head = git(cwd, "--no-replace-objects", "cat-file", "commit", oid).split("\n\n")[0]!;
    return { tree: /^tree (\S+)$/m.exec(head)?.[1], parents: [...head.matchAll(/^parent (\S+)$/gm)].map((m) => m[1]!) };
  } catch {
    return null;
  }
}

// A commit's message as its object holds it, byte for byte: nothing trimmed or decoded.
function message(cwd: string, oid: string): Buffer | null {
  try {
    const raw = execFileSync("git", ["--no-replace-objects", "cat-file", "commit", oid], {
      cwd,
      env: targetEnv(),
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const body = raw.indexOf("\n\n");
    return body < 0 ? null : raw.subarray(body + 2);
  } catch {
    return null;
  }
}

// The approved tree was committed: `now` is one commit, with `old` its only parent and
// the approved tree its tree. On a merge or land card asked while the desk merged in the
// asked base, the commit that finishes that merge has the base as second parent. Where
// bercail land flattens that merge, or a merge of the base the asked HEAD already is, for a
// trunk that takes no merge commit, the base is its only parent. Anything more (other
// commits, another merge, an amend) is new work.
function committedOnce(cwd: string, old: string, now: string, tree: string | null, target?: QuestionTarget) {
  const commit = headers(cwd, now);
  const merges = target?.action === "merge" || target?.action === "land";
  const finishes = merges && target.mergeHead && target.mergeHead === target.base;
  const asked = merges && !finishes ? headers(cwd, old) : null;
  const merged = asked?.tree === tree && asked.parents.length === 2 && asked.parents[1] === target!.base;
  const wants = finishes ? [[old, target.base], [target.base]] : merged ? [[old], [target!.base]] : [[old]];
  return (
    !!commit && commit.tree === tree && wants.some((want) => JSON.stringify(commit.parents) === JSON.stringify(want))
  );
}

// Merging `head` into `base`, which moved ahead from `pinned`, has no conflict, as git's
// own merge reads it, with the base's attributes rather than the desk's next job's. Config
// naming a merge driver or renormalizing could run a program or change the result, so it
// never counts as clean.
function mergesCleanAhead(cwd: string, pinned: string, base: string, head: string): boolean {
  const ok = (args: string[]) =>
    scratch(cwd, ["--no-replace-objects", ...args], (dir) => ({ GIT_GRAFT_FILE: join(dir, "none") })).status === 0;
  return (
    noMergeDrivers(cwd) &&
    ok(["merge-base", "--is-ancestor", pinned, base]) &&
    ok([`--attr-source=${base}`, "merge-tree", "--write-tree", "--quiet", base, head])
  );
}
const noMergeDrivers = (cwd: string) =>
  spawnSync("git", ["config", "--get-regexp", "^merge\\.(default|renormalize|.*\\.driver)$"], {
    cwd,
    env: targetEnv(),
    stdio: "ignore",
    timeout: 5000,
  }).status === 1;

// A card whose pick may follow the trunk where the repo's policy says rebase_keeps_pick
// (docs/config.md): a commit, merge or land card pinned to it when asked, with at most
// a policy push, on its own branch with a trunk base and no merge under way. Its
// worktree, and the asked and live base, HEAD and tree; null when it may not.
function followsTrunk(question: Question, now: QuestionTarget, keepsPick: boolean) {
  const asked = question.target;
  const { branch, baseRef, action, worktree: cwd, base: b0, head: h0, stagedTree: t0 } = asked;
  const { base: b1, head: h1 } = now;
  if (
    !keepsPick ||
    question.rebaseKeepsPick !== true ||
    // A default the person has not said OK to is no pick of theirs to keep.
    (question.answer?.source === DEFAULT_SOURCE && question.settled?.outcome !== "ok") ||
    (question.kind !== "review" && question.kind !== "action") ||
    !["commit", "merge", "land"].includes(action!) ||
    !cwd ||
    (question.push && question.push.refs[0] !== `refs/heads/${trunkOf(cwd)}`) ||
    typeof branch !== "string" ||
    !branch.startsWith("refs/heads/") ||
    branch !== now.branch ||
    !trunkBase(cwd, branch, baseRef, b1) ||
    asked.mergeHead ||
    now.mergeHead ||
    !b0 ||
    !h0 ||
    !t0 ||
    !b1 ||
    !h1 ||
    !noMergeDrivers(cwd)
  )
    return null;
  return { action, cwd, b0, h0, t0, b1, h1 };
}

// The trunk commit a clean rebase put the asked patch on, and the live tree it makes there.
type Rebased = { onto: string; tree: string };
// The trunk commit the desk's patch is on, the trunk's tip, and how many commits lie between.
type Behind = { base: string; onto: string; commits: number };

// Where the asked patch starts: the asked base, or, when the change was only staged on a HEAD
// already a trunk commit behind that base, that HEAD.
const patchStart = (git: (args: string[]) => string | null, base: string, head: string) =>
  head !== base && git(["merge-base", "--is-ancestor", head, base]) !== null ? head : base;

// A pinned card the trunk moved ahead of: git's own merge replays its patch, where the desk
// has it, onto the trunk's tip unchanged, so the pick follows the desk's next rebase as
// rebasedClean reads it. The patch is the asked one where it was asked (staged, or one commit
// there), or, given `rebased`, the one the desk carried onto an earlier trunk commit. Null when
// anything fails or cannot be read.
function behindClean(question: Question, now: QuestionTarget, keepsPick: boolean, rebased?: Rebased): Behind | null {
  const facts = followsTrunk(question, now, keepsPick);
  if (!facts || facts.b0 === facts.b1) return null;
  const { cwd, b0, h0, t0, b1, h1 } = facts;
  return session(cwd, (run, dir) => {
    const env = { GIT_GRAFT_FILE: join(dir, "none"), GIT_INDEX_FILE: join(dir, "index") };
    const git = (args: string[], input?: string) => {
      const r = run(["--no-replace-objects", `--attr-source=${b1}`, ...args], env, input);
      return r.error || r.status !== 0 ? null : r.stdout;
    };
    const from = rebased?.onto ?? patchStart(git, b0, h0);
    const patched = rebased?.tree ?? t0;
    const onePatch = (head: string) => {
      if (head === from) return true;
      const commit = headers(cwd, head);
      return commit?.tree === t0 && JSON.stringify(commit.parents) === JSON.stringify([from]);
    };
    if (!rebased && (!onePatch(h0) || !onePatch(h1))) return null;
    // The patched tree, written again from the live index when it is only staged.
    copyFileSync(gitPath(cwd, "index"), env.GIT_INDEX_FILE);
    git(["write-tree"]);
    if (git(["cat-file", "-e", `${patched}^{tree}`]) === null) return null;
    if (git(["merge-base", "--is-ancestor", b0, b1]) === null) return null;
    const replay = exactReplay(git, from, patched, b1);
    return replay && { base: from, onto: b1, commits: replay.commits };
  });
}

// A desk still behind trunk and a squash both need an exact replay: the same paths,
// modes and blobs before and after, with no intervening touch, even one later reverted.
function exactReplay(
  git: (args: string[], input?: string) => string | null,
  from: string,
  patched: string,
  onto: string,
) {
  const tree = git(["merge-tree", "--write-tree", `--merge-base=${from}`, onto, patched])?.split("\n")[0];
  const changes = (base: string, top: string) =>
    git(["-c", "core.quotePath=true", "diff-tree", "-r", "--no-renames", "--raw", "--no-abbrev", base, top]);
  const patch = changes(from, patched);
  if (!tree || !patch || patch !== changes(onto, tree)) return null;
  if (from === onto) return { tree, commits: 0 };
  const commits = git(["rev-list", `${from}..${onto}`]);
  const names = (args: string[], input?: string) =>
    git(["diff-tree", "-r", "-z", "--no-renames", "--name-only", ...args], input)?.split("\0");
  const paths = names([from, patched]);
  const touched = commits && names(["--stdin", "--no-commit-id", "-c"], commits);
  if (!paths || !touched) return null;
  const own = new Set(paths.filter(Boolean));
  if (touched.some((path) => own.has(path))) return null;
  return { tree, commits: commits.trimEnd().split("\n").length };
}

// Only one ordinary commit directly on the asked base can be squashed with a staged fix.
export function askedCommit({ worktree, head, base, stagedTree }: QuestionTarget) {
  if (!worktree || !head || !base || head === base || !stagedTree) return null;
  const asked = headers(worktree, head);
  if (!asked?.tree || asked.parents.length !== 1 || asked.parents[0] !== base) return null;
  return asked.tree === stagedTree ? "alone" : "with-fix";
}

// A pinned commit, merge or land card's proof of a clean rebase along the trunk
// (docs/config.md): one patch with the same patch-id, or an exact squash of a commit
// and staged fix. Git's merge of the asked tree onto the trunk commit the desk is on
// now must make exactly the live tree.
// That commit is the asked base or a later one, up to the trunk's tip: short of the tip, the
// caller asks behindClean about the rest. A desk asked while its HEAD was behind the asked
// base, its change only staged, replays from that HEAD instead. An asked tree gone from the
// objects is rebuilt by that merge run back, to its exact hash. Null when anything fails or
// cannot be read.
function rebasedClean(question: Question, now: QuestionTarget, keepsPick: boolean): Rebased | null {
  const facts = followsTrunk(question, now, keepsPick);
  if (!facts) return null;
  const { action, cwd, b0, h0, t0, b1, h1 } = facts;
  return session(cwd, (run, dir) => {
    const env = { GIT_GRAFT_FILE: join(dir, "none"), GIT_INDEX_FILE: join(dir, "index") };
    const git = (args: string[], input?: string) => {
      const r = run(["--no-replace-objects", `--attr-source=${b1}`, ...args], env, input);
      return r.error || r.status !== 0 ? null : r.stdout;
    };
    const tree = (out: string | null) => out?.split("\n")[0] || null;
    const reaches = (older: string, newer: string) => git(["merge-base", "--is-ancestor", older, newer]) !== null;
    // The live tree: the index while the change is still staged on the trunk; once it is
    // one commit on it, that commit's tree, and for a commit or land card the index must still
    // be it (a merge card merges HEAD: what is staged next is its next job). A change asked
    // as a commit never counts again as staged.
    const commit = reaches(h1, b1) ? null : headers(cwd, h1);
    const [onto, ...others] = commit ? commit.parents : [h1];
    if (!onto || others.length || !reaches(b0, onto) || !reaches(onto, b1)) return null;
    const from = patchStart(git, b0, h0);
    const asked = h0 === from ? null : askedCommit(question.target);
    if (h0 !== from && !asked) return null;
    if (onto === from && asked !== "with-fix") return null;
    if (asked === "alone" && !commit) return null;
    // The live index, written again here: the check's own write of it is gone.
    copyFileSync(gitPath(cwd, "index"), env.GIT_INDEX_FILE);
    const index = tree(git(["write-tree"]));
    const t1 = commit?.tree ?? index;
    if (!t1 || index !== now.stagedTree || (action !== "merge" && index !== t1)) return null;
    if (question.push) {
      // A revert hides a policy edit from the final tree. Check the whole replay range,
      // then hash the blob by id: a staged tree may exist only in this scratch session.
      const file = ".bercail/policy.toml";
      if (git(["rev-list", "--full-history", "-1", `${from}..${onto}`, "--", file]) !== "") return null;
      const blob = git(["rev-parse", "--verify", `${t1}:${file}`])?.trim();
      if (!blob || blobHash(cwd, blob) !== question.push.policyTrust) return null;
    }
    if (
      git(["cat-file", "-e", `${t0}^{tree}`]) === null &&
      tree(git(["merge-tree", "--write-tree", `--merge-base=${onto}`, from, t1])) !== t0
    )
      return null;
    // The squash may have a new message, but nothing staged on top of it.
    if (asked === "with-fix") {
      if (index !== t1 || question.push) return null;
      return exactReplay(git, from, t0, onto)?.tree === t1 ? { onto, tree: t1 } : null;
    }
    if (asked === "alone") {
      const was = message(cwd, h0);
      const is = message(cwd, h1);
      if (!was || !is || !was.equals(is)) return null;
    }
    const patch = (base: string, top: string) => {
      const diff = git([
        "diff-tree",
        "-p",
        "--no-renames",
        "--full-index",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        base,
        top,
      ]);
      return (diff && git(["patch-id", "--stable"], diff)?.split(" ")[0]) || null;
    };
    const before = patch(from, t0);
    if (!before || before !== patch(onto, t1)) return null;
    // The same paths, byte for byte, quoted so no name is lost to UTF-8: a stable patch-id
    // strips the spaces in them too, so a trunk's folder rename the replay followed could
    // pass for the same patch.
    const paths = (base: string, top: string) =>
      git(["-c", "core.quotePath=true", "diff-tree", "-r", "--no-renames", "--name-only", base, top]);
    const names = paths(from, t0);
    if (names === null || names !== paths(onto, t1)) return null;
    return tree(git(["merge-tree", "--write-tree", `--merge-base=${from}`, onto, t0])) === t1
      ? { onto, tree: t1 }
      : null;
  });
}

// The base names the trunk (trunkOf), as a local or origin branch, and is that branch's
// commit now, not a tag or another ref of the same name; the asking branch is not the trunk.
function trunkBase(cwd: string, branch: string, baseRef: string | null, base: string | null): boolean {
  const trunk = trunkOf(cwd);
  const full = [trunk, `refs/heads/${trunk}`].includes(baseRef!)
    ? `refs/heads/${trunk}`
    : [`origin/${trunk}`, `refs/remotes/origin/${trunk}`].includes(baseRef!)
      ? `refs/remotes/origin/${trunk}`
      : null;
  try {
    return !!full && branch !== `refs/heads/${trunk}` && commit(cwd, full) === base;
  } catch {
    return false;
  }
}

// The repo a folder belongs to, as a question's target names it.
export const repoOf = (dir: string): string => identity(realpathSync(dir));

// What the bound checkout has checked out or staged, which a release card's push does not
// send: it sends push.commit.
const CHECKOUT = new Set<keyof QuestionTarget>(["branch", "head", "stagedTree"]);

// A carried policy push sends only the replay commit, never the answered HEAD or
// the bare trunk commit under a staged replay. A behind card still owes a replay.
export function approvedCommits(
  question: Question,
  { current, rebased, behind }: { current: QuestionTarget | null; rebased?: Rebased; behind?: Behind },
): string[] {
  const { answer, target } = question;
  const head = current?.head;
  if (question.push?.commit) return answer ? [question.push.commit] : [];
  if (!answer?.head || !target.worktree || behind) return [];
  if (question.rebaseKeepsPick) {
    const base = rebased?.onto ?? target.base;
    const tree = rebased?.tree ?? target.stagedTree;
    return head && base && committedOnce(target.worktree, base, head, tree) ? [head] : [];
  }
  const committed =
    head && head !== answer.head && committedOnce(target.worktree, answer.head, head, answer.stagedTree, target);
  return committed ? [answer.head, head] : [answer.head];
}

// The commit an object a push names peels to, read in dir without replace refs; a tag
// must be a tag object. Null when it is not that kind of object.
export function peeled(dir: string, oid: string, kind: "commit" | "tag"): string | null {
  try {
    if (git(dir, "--no-replace-objects", "rev-parse", "--verify", "--end-of-options", `${oid}^{${kind}}`) !== oid)
      return null;
    return git(dir, "--no-replace-objects", "rev-parse", "--verify", "--end-of-options", `${oid}^{commit}`);
  } catch {
    return null;
  }
}

// The push URLs a card can show: an absolute path, ssh with no password, or http(s),
// git:// or entire:// with no user. None holds a query, a fragment, a space or a control character.
const showable = [
  /^\/[^\s?#]*$/,
  /^file:\/\/\/[^\s?#]*$/,
  /^[\w.-]+@[\w.-]+:[^\s?#]*$/,
  /^(ssh|git\+ssh|ssh\+git):\/\/([\w.-]+@)?[\w.-]+(:\d+)?\/[^\s?#]*$/,
  /^(https?|git|entire):\/\/[\w.-]+(:\d+)?\/[^\s?#@]*$/,
];

// A remote's one push URL, as git push uses it (insteadOf and pushInsteadOf applied).
// A remote group, several push URLs, or one the card cannot show (it may hold a
// credential) refuses; the message never holds the URL.
export function pushUrl(dir: string, remote: string): string {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(remote)) fail("push.remote must be the remote's name");
  let urls: string[];
  try {
    urls = git(dir, "remote", "get-url", "--push", "--all", "--", remote).split("\n").filter(Boolean);
  } catch {
    fail(`${remote} is not a remote of ${dir}`);
  }
  if (urls!.length !== 1) fail(`${remote} must push to one URL, not ${urls!.length}`);
  const url = urls![0]!;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url) || !showable.some((shape) => shape.test(url)))
    fail(`${remote}'s push URL is not one the card can show: a path, ssh, or https with no credential or query`);
  return url;
}

// A question's target, and its push as Shep gave it with the URL its remote pushes to
// now. The store checks the rest.
export function withTarget(
  target: QuestionTarget,
  push: Omit<QuestionPush, "url"> | null | undefined,
): { target: QuestionTarget; push?: QuestionPush; rebaseKeepsPick?: true } {
  if (push == null) return { target, ...(pinsRebase(target) ? { rebaseKeepsPick: true as const } : {}) };
  const worktree = target.worktree;
  if (typeof push !== "object" || !worktree) return fail("push needs an object and the target's worktree");
  // A release pushes the commit its base names, never the index, whose policy it does not pin.
  const commit = target.action === "release" ? target.base : null;
  // Only the repo's own trunk on origin: a fork's master is not where the policy lands.
  const policyTrust =
    !commit &&
    push.remote === "origin" &&
    Array.isArray(push.refs) &&
    push.refs.includes(`refs/heads/${trunkOf(worktree)}`)
      ? policyEdit(worktree, target.base, target.stagedTree)
      : null;
  return {
    target,
    ...(policyTrust && push.refs.length === 1 && pinsRebase(target, policyTrust)
      ? { rebaseKeepsPick: true as const }
      : {}),
    push: {
      approves: push.approves,
      remote: push.remote,
      refs: push.refs,
      url: pushUrl(worktree, push.remote),
      ...(commit ? { commit } : {}),
      ...(policyTrust ? { policyTrust } : {}),
    },
  };
}

// The sha256 of TREE's policy file when it differs from BASE's, as bercail policy trust
// hashes it; null when it is the same, TREE deletes it, or git cannot tell.
function policyEdit(cwd: string, base: string | null, tree: string | null): string | null {
  if (!base || !tree) return null;
  const file = ".bercail/policy.toml";
  const diff = ["--no-replace-objects", "-C", cwd, "diff", "--quiet", base, tree, "--", file];
  if (spawnSync("git", diff, { env: targetEnv() }).status !== 1) return null;
  return blobHash(cwd, `${tree}:${file}`);
}

// The sha256 of the blob git names SPEC (<tree-ish>:<path>), read without replace refs, or
// null when there is none.
function blobHash(cwd: string, spec: string): string | null {
  const blob = spawnSync("git", ["--no-replace-objects", "-C", cwd, "cat-file", "blob", spec], { env: targetEnv() });
  return blob.status === 0 ? createHash("sha256").update(blob.stdout).digest("hex") : null;
}

// What a push answer's pinned policy file needs before it is trusted: origin still pushes to
// the card's URL, the trunk there is exactly the commit the answer pushed to it, and that
// commit holds that file. The repo's main checkout, as bercail policy show names it, and
// the hash; or why not.
export function pushedPolicy(q: Question): { main: string; sha256: string } | { reason: string } {
  const want = q.push?.policyTrust;
  if (!want || !q.pushed) return { reason: "approved no push of a policy change yet" };
  const url = q.push!.url;
  let main: string;
  try {
    main = realpathSync(
      git(q.target.repo, "worktree", "list", "--porcelain")
        .split("\n")[0]!
        .replace(/^worktree /, ""),
    );
    if (pushUrl(main, "origin") !== url) return { reason: `origin no longer pushes to ${url}` };
  } catch {
    return { reason: `its repo ${q.target.repo} or its origin cannot be read` };
  }
  const trunk = `refs/heads/${trunkOf(main)}`;
  const spec = q.pushed.refspecs.find((s) => s.endsWith(`:${trunk}`));
  if (!spec) return { reason: `pushed nothing to ${trunk}` };
  const commit = spec.slice(0, spec.indexOf("^"));
  let tip: string;
  try {
    const refs = run("git", ["ls-remote", "--end-of-options", url, trunk], main, 60000).split("\n");
    tip = refs.find((line) => line.endsWith(`\t${trunk}`))?.split("\t")[0] ?? "";
  } catch {
    return { reason: `${url} cannot be read` };
  }
  if (tip !== commit)
    return { reason: `${trunk} on ${url} is ${tip.slice(0, 12) || "missing"}, not ${commit.slice(0, 12)}` };
  if (blobHash(main, `${commit}:.bercail/policy.toml`) !== want)
    return { reason: `its commit ${commit.slice(0, 12)} has another .bercail/policy.toml` };
  return { main, sha256: want };
}

// Trust HASH as main checkout MAIN's policy file, as bercail policy trust records it
// (src/commands/policy.ts): the whole registry written to a private temp file,
// then renamed over it. The registry is the one beside the ledger's state dir STATE
// (<state>/bercail/shep), so a ledger elsewhere never trusts a policy here.
export function writePolicyTrust(state: string, main: string, sha256: string) {
  const file = join(dirname(state), "policy-trust.json");
  let raw = "";
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const trust = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;
  trust[main] = {
    file: join(main, ".bercail/policy.toml"),
    sha256,
    trusted_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const tmp = `${file}.${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify(trust, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Why a push from dir to remote could send more, or elsewhere, than the card said: its
// URL changed, config adds tags or other repos' pushes, or config could not be read.
// Null when it cannot.
export function pushConfigProblem(dir: string, remote: string, url: string): string | null {
  // git config exits 1 for a key that is not set; anything else is a read that failed.
  const config = (key: string, bool: boolean) => {
    try {
      return git(dir, "config", ...(bool ? ["--type=bool"] : []), "--get", key);
    } catch (error) {
      if ((error as { status?: number }).status === 1) return "";
      throw new Error(`could not read ${key}`, { cause: error });
    }
  };
  try {
    if (pushUrl(dir, remote) !== url) return `${remote} no longer pushes to the URL the card showed`;
    if (config("push.followTags", true) === "true") return "push.followTags would push tags too";
    if (!["", "no", "check"].includes(config("push.recurseSubmodules", false)))
      return "push.recurseSubmodules would push submodules too";
    if (config("submodule.recurse", true) === "true") return "submodule.recurse would push submodules too";
  } catch (error) {
    return (error as Error).message;
  }
  return null;
}

// [policy] merge_reversible for the target's checkout, as bercail policy show reads it:
// unset, untrusted, or unreadable is false.
export function mergeReversible(target: QuestionTarget): boolean {
  if (!target.worktree) return false;
  try {
    const shown = JSON.parse(
      run(process.env.BERCAIL_SHEP_BIN || "bercail", ["policy", "show", "--json", target.worktree], target.worktree),
    );
    return shown?.policy?.merge_reversible === true;
  } catch {
    return false;
  }
}

// A guard card: fresh while it is pending, not expired, and the operation pins to the
// same facts now (bercail guard check, the guard's own pinning). No repo policy applies.
function checkGuard(question: Question) {
  const guard = question.guard!;
  const reasons: string[] = [];
  let unavailable = false;
  if (question.status === "superseded" || question.status === "withdrawn")
    reasons.push(`question is ${question.status}`);
  else if (question.status === "pending") {
    if (guard.expires && Date.parse(guard.expires) <= Date.now()) reasons.push(`expired at ${guard.expires}`);
    else
      try {
        const shown = JSON.parse(
          execFileSync(process.env.BERCAIL_SHEP_BIN || "bercail", ["guard", "check"], {
            input: JSON.stringify({ op: guard.op, facts: guard.facts }),
            encoding: "utf8",
            timeout: 60000,
            stdio: ["pipe", "pipe", "pipe"],
          }),
        );
        if (!Array.isArray(shown?.reasons) || !shown.reasons.every((r: unknown) => typeof r === "string"))
          fail("bercail guard check printed no reasons");
        reasons.push(...shown.reasons);
      } catch (error) {
        unavailable = true;
        reasons.push(`target unavailable: ${(error as Error).message.split("\n")[0]}`);
      }
  }
  return {
    token: `${question.id}@${question.revision}`,
    fresh: reasons.length === 0,
    status: unavailable ? "unavailable" : reasons.length ? "stale" : "fresh",
    authority: false as const,
    reasons,
    warnings: [] as string[],
    current: question.target,
    policy: { status: "unavailable" as const, reason: "a guard card follows the guard, not a repo policy" },
  };
}

const bercail = () => process.env.BERCAIL_SHEP_BIN || "bercail";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// bercail policy show --json for the worktree, once it says it describes that worktree and repo.
function policyOf(worktree: string, repo: string, bin = bercail()) {
  const value = JSON.parse(run(bin, ["policy", "show", "--json", worktree], worktree));
  if (
    !value ||
    typeof value.policy !== "object" ||
    value.policy === null ||
    Array.isArray(value.policy) ||
    typeof value.root !== "string" ||
    realpathSync(value.root) !== worktree ||
    typeof value.repo !== "string" ||
    identity(value.repo) !== repo
  )
    fail("policy does not describe the target repo/worktree");
  return value;
}

// A desk editing the policy cannot give itself permission to carry the pick.
function pickPolicy(target: QuestionTarget, pin?: string) {
  const cwd = target.worktree!;
  const root = pin ? realpathSync(git(cwd, "worktree", "list", "--porcelain").split("\n")[0]!.slice(9)) : cwd;
  const policy = policyOf(root, target.repo);
  const follows =
    policy.policy.rebase_keeps_pick === true && (!pin || (policy.trusted === true && policy.sha256 !== pin));
  return { policy, follows };
}

// A card asked before the repo opted in never gains permission later. For a push,
// the entire patch must be the policy edit, even if the desk started behind trunk.
function pinsRebase(target: QuestionTarget, pin?: string): boolean {
  const { head, worktree, branch, base, stagedTree } = target;
  if (!head || !worktree || !["commit", "merge", "land"].includes(target.action!)) return false;
  try {
    if (pin) {
      if (!base || !branch || !stagedTree || target.mergeHead || !trunkBase(worktree, branch, target.baseRef, base))
        return false;
      const from = head !== base && isAncestor(worktree, head, base) ? head : base;
      if (from !== head && !committedOnce(worktree, base, head, stagedTree)) return false;
      const paths = history(worktree, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", from, stagedTree]);
      if (paths.status !== 0 || paths.stdout !== ".bercail/policy.toml\0") return false;
    }
    return pickPolicy(target, pin).follows;
  } catch {
    return false;
  }
}

// The trunk as git_backend_trunk names it: origin's HEAD, else init.defaultBranch, master
// or main where that branch exists.
function trunkOf(cwd: string): string {
  const attempt = (...args: string[]) => {
    try {
      return git(cwd, ...args);
    } catch {
      return "";
    }
  };
  const origin = attempt("symbolic-ref", "--quiet", "refs/remotes/origin/HEAD");
  if (origin.startsWith("refs/remotes/origin/")) return origin.slice("refs/remotes/origin/".length);
  const has = (name: string) => attempt("rev-parse", "--verify", "--quiet", `refs/heads/${name}`) !== "";
  const named = attempt("config", "--get", "init.defaultBranch");
  if (named && has(named)) return named;
  return has("master") ? "master" : "main";
}

// A proposal comes from the owning desk's report and a separate comment on the same local job.
export function proposalFacts(dir: string, issue: string, report: string) {
  text(dir, "worktree");
  text(issue, "issue");
  if (!/^\w[\w.-]*$/.test(issue)) fail("a proposal needs a local beads issue");
  const worktree = realpathSync(git(realpathSync(dir), "rev-parse", "--show-toplevel"));
  // Even a read of the index can run a monitor, and status can run a clean filter.
  const config = git(worktree, "config", "--null", "--name-only", "--list").split("\0");
  if (config.some((key) => /^(core\.fsmonitor|filter\..*\.(clean|process))$/is.test(key)))
    fail("the pilot needs a checkout without Git filters or a filesystem monitor");
  const job = beadsJob(worktree, issue);
  const { owner, branch: handoff } = job.metadata?.bercail_task ?? {};
  if (owner?.cwd !== worktree || !owner.desk || typeof owner.branch !== "string" || owner.branch !== handoff)
    fail("the owner desk must name this worktree and branch");
  const base = `refs/heads/${trunkOf(worktree)}`;
  const action = "autoresearch";
  const { target, warnings } = inspectTarget(
    { kind: "action", repo: worktree, issue, topic: action, desk: owner.desk, base, action },
    false,
    false,
  );
  if (warnings.length) fail(warnings.join("; "));
  if (
    target.worktree !== worktree ||
    target.branch !== `refs/heads/${owner.branch}` ||
    target.session !== owner.session ||
    target.space !== owner.space
  )
    fail("the owner desk must match the worktree, branch, session and space");
  if (target.head !== target.base) fail(`HEAD must match the local trunk ${base}`);
  const states = /^(MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|BISECT_START|rebase-apply|rebase-merge|sequencer)$/;
  const unfinished = readdirSync(git(worktree, "rev-parse", "--absolute-git-dir")).find((name) => states.test(name));
  if (unfinished) fail(`unfinished Git operation: ${unfinished}`);
  const sessions = /^(\.auto|autoresearch\.(hooks|jsonl|md|ideas\.md|checks\.sh|sh|config\.json))$/;
  const existing = readdirSync(worktree).find((name) => sessions.test(name));
  if (existing) fail(`existing autoresearch session: ${existing}`);
  if (/^([a-zS] |. 160000 )/m.test(git(worktree, "ls-files", "-v", "--stage")))
    fail("the pilot needs a clean index without hidden files or submodules");
  if (git(worktree, "--no-optional-locks", "--no-replace-objects", "status", "--porcelain=v2", "--untracked-files=all"))
    fail("a proposal needs a clean index and worktree, including untracked files");
  target.stagedTree = headers(worktree, target.head!)?.tree ?? fail("cannot read the base tree");

  const comments: { id: string; issue_id: string; author: string; text: string }[] = JSON.parse(
    run("bd", ["comments", issue, "--json"], worktree, 10_000),
  );
  if (!Array.isArray(comments)) fail(`bd comments ${issue} returned no comment list`);
  const comment = (id: string, name: string) => {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) fail(`${name} must be a comment UUID`);
    const matches = comments.filter((c) => c?.id === id);
    const c = matches[0];
    if (matches.length !== 1 || c.issue_id !== issue || c.author !== `desk ${owner.desk}`)
      fail(`${name} must be one comment by desk ${owner.desk} on ${issue}`);
    text(c.text, name);
    return c;
  };
  const source = comment(report, "report");
  text(job.title, "issue title");
  const prefix = `Autoresearch: "${issue}: ${job.title}" --proposal `;
  const lines = source.text.split(/\r?\n/).filter((line) => line.trimStart().startsWith("Autoresearch:"));
  if (lines.length !== 1 || !lines[0].startsWith(prefix)) fail("expected one Autoresearch: line with the exact title");
  const evidence = comment(lines[0].slice(prefix.length), "evidence");
  if (source.id === evidence.id) fail("report and evidence must be distinct comments");

  const { trusted, sha256, policy } = policyOf(worktree, target.repo);
  const globs: string[] = policy.high_stakes;
  if (trusted !== true || typeof sha256 !== "string" || !/^[\da-f]{64}$/.test(sha256)) fail("need a trusted policy");
  if (!Array.isArray(globs) || globs.some((g) => typeof g !== "string" || !g.trim())) fail("invalid high_stakes rules");
  const specs = globs.flatMap((g) => g.split("\n")).map((g) => `:(glob)${g}`);
  const listed = scratch(worktree, ["ls-files", "-z", "--", ".bercail/policy.toml", ...specs], () => ({
    GIT_LITERAL_PATHSPECS: "0",
    GIT_ICASE_PATHSPECS: "0",
  }));
  if (listed.error || listed.status !== 0) fail(`cannot list high_stakes paths: ${listed.error ?? listed.stderr}`);
  const high = new Set(listed.stdout.split("\0").filter(Boolean));
  const files = new Map<string, string>();
  for (const entry of git(worktree, "--no-replace-objects", "ls-tree", "-rz", target.head!).split("\0")) {
    const blob = /^100(?:644|755) blob ([\da-f]+)\t(.+)$/s.exec(entry);
    if (entry.includes("\ufffd")) fail("cannot resolve an exact UTF-8 path in HEAD");
    if (blob) files.set(blob[2], blob[1]);
  }
  const raw = (path: string) => git(worktree, "hash-object", "--no-filters", "--", path);
  return { target, report: source, evidence, policy: { sha256, policy }, files, high, raw };
}

// The GitHub repo a push URL names, as owner/name, or null.
const githubOf = (url: string) =>
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    url,
  )?.[1] ?? null;

const landBin = () =>
  isAbsolute(bercail())
    ? realpathSync(bercail())
    : fail("a land card reads through the bercail the CLI runs as: set BERCAIL_SHEP_BIN to its path");

// Both sides of a flatten read the actual push destination. Only the digest crosses
// the preflight boundary. Keep a proof failure beside the other facts so a worker
// can still say what else changed, such as a worktree no longer registered.
function landDestination(
  worktree: string,
  trunk: string,
  direct: { bin: string; issue: string; expected?: string; landedBase?: string } | null,
) {
  const url = pushUrl(worktree, "origin");
  let base: string | null;
  try {
    base = remoteTip(worktree, url, `refs/heads/${trunk}`) || null;
  } catch (error) {
    if (!direct) throw error;
    return fail(`could not read ${trunk} at origin's push destination`);
  }
  if (!direct) return { url, base };
  if (direct.expected !== undefined && base !== direct.expected)
    fail(`${trunk} at origin's push destination differs from the tip land ask read; ask again`);
  // After the worker pushes, the new tip must be its commit, but the evidence
  // for its parent still belongs to the exact base the person picked.
  const pin = direct.landedBase ?? base;
  if (!pin || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(pin))
    return { url, base, stackError: `could not read ${trunk} at origin's push destination` };
  const read = spawnSync(direct.bin, ["land", "proof", worktree, direct.issue, trunk, pin], {
    cwd: worktree,
    env: targetEnv(),
    encoding: "utf8",
    timeout: 60000,
  });
  if (read.error || read.status !== 0)
    return { url, base, stackError: read.stderr?.trim() || read.error?.message || "could not verify the stack proof" };
  if (!/^[0-9a-f]{64}\n?$/.test(read.stdout)) return { url, base, stackError: "invalid stack proof from bercail" };
  return { url, base, stackProof: sha256(JSON.stringify([url, read.stdout.trim()])) };
}

export function landProof(worktree: string, issue: string, trunk: string, expected: string) {
  if (!/^\w[\w.-]*$/.test(issue) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(expected))
    fail("land-proof requires a beads issue and a full commit id");
  if (trunk !== trunkOf(worktree)) fail("the trunk changed before land ask could verify the stack");
  const read = landDestination(worktree, trunk, { bin: landBin(), issue, expected });
  return read.stackProof ?? fail(read.stackError!);
}

// A land card's target and facts, read from its worktree, its job's handoff record, origin
// and GitHub: what land-create pins, and what its check reads again. A desk that does not
// check out is a warning and leaves the space and session null; a fact that cannot be read
// is null, and the ledger refuses to pin it. bercail is the one the CLI runs as
// (BERCAIL_SELF), by its real path, for these reads and for the worker.
export function landFacts(dir: string, issue: string, landedBase?: string) {
  text(dir, "worktree");
  text(issue, "issue");
  const onTrail = /^trail:[1-9]\d{0,8}$/.test(issue);
  if (!onTrail && !/^\w[\w.-]*$/.test(issue)) fail("a land card's job is a beads issue");
  const worktree = realpathSync(git(realpathSync(dir), "rev-parse", "--show-toplevel"));
  const repo = identity(worktree);
  const job = onTrail ? trailJob(issue, worktree, repo) : null;
  const task = job ? job.shown.record : beadsJob(worktree, issue).metadata?.bercail_task;
  const warnings: string[] = [];
  const recorded = task?.owner?.desk;
  const desk = typeof recorded === "string" && /^[a-zA-Z0-9_-]+$/.test(recorded) ? recorded : null;
  let found: { space: string; session: string } | string = `${issue}'s handoff record names no desk`;
  if (desk) found = deskFacts(desk, issue, worktree);
  if (typeof found === "string") warnings.push(found);
  const bin = landBin();
  // A linked worktree git lists: never the main checkout, which git lists first.
  const listed = git(worktree, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => {
      try {
        return realpathSync(line.slice(9));
      } catch {
        return null;
      }
    });
  const registered = listed.slice(1).includes(worktree);
  const main = listed[0] ?? fail("git lists no main checkout");
  const trunk = trunkOf(worktree);
  const { url, base, stackProof, stackError } = landDestination(
    worktree,
    trunk,
    job ? null : { bin, issue, landedBase },
  );
  const github = githubOf(url);
  // The repo's policy, as its main checkout has it: a desk that edits the file on its branch
  // does not change the policy that lands it.
  const policy = policyOf(main, repo, bin);
  // A trail card waits for its trail's gates, never required_ci.
  const required: string[] = !job && Array.isArray(policy.policy.required_ci) ? policy.policy.required_ci : [];
  const workflows =
    required.length && github
      ? JSON.parse(
          run("gh", ["workflow", "list", "--repo", github, "--json", "id,path", "--limit", "1000"], worktree, 60000),
        )
      : [];
  // describe check exits 1 on a failing description; its JSON still says what it read.
  const described = JSON.parse(
    spawnSync(bin, ["describe", "check", "--json", worktree], {
      cwd: worktree,
      env: targetEnv(),
      encoding: "utf8",
      timeout: 30000,
    }).stdout || "null",
  );
  const reviewRequired = described?.change?.review === "required";
  let reviewer: string | null = null;
  if (reviewRequired)
    try {
      reviewer = git(worktree, "config", "--global", "--get", "user.name") || null;
    } catch {}
  const message = spawnSync(bin, ["describe", "commit", ...(reviewer ? ["--reviewed-by", reviewer] : []), worktree], {
    cwd: worktree,
    env: targetEnv(),
    encoding: "utf8",
    timeout: 30000,
  });
  // Porcelain v2 starts each entry with its kind, so the trim run() does is safe: a change
  // the index does not hold (Y is not "."), an untracked file or an unmerged path is dirty.
  // So is a path status cannot see, marked assume-unchanged (a lowercase tag) or skip-worktree,
  // and a submodule's change that config would hide.
  const dirty =
    git(worktree, "status", "--porcelain=v2", "--untracked-files=all", "--ignore-submodules=none")
      .split("\n")
      .some((line) => /^[?u]/.test(line) || /^[12] .[^.]/.test(line)) ||
    /^([a-z]|S) /m.test(git(worktree, "ls-files", "-v"));
  const target: QuestionTarget = {
    repo,
    issue,
    topic: `land-${issue}`,
    worktree,
    desk,
    space: typeof found === "string" ? null : found.space,
    session: typeof found === "string" ? null : found.session,
    action: "land",
    branch: branch(worktree),
    head: commit(worktree, "HEAD"),
    stagedTree: stagedTree(worktree),
    baseRef: trunk,
    base,
  };
  // A trail card commits a merge of the trunk's tip under way, as asked.
  const merging = job ? mergeHead(worktree) : null;
  if (merging) target.mergeHead = merging;
  const onBranch = job ? trailChange(job, (target.branch ?? "").replace(/^refs\/heads\//, "")) : null;
  // The default adds no permission. Keep the policy hash of land cards already in flight.
  const pinnedPolicy = { ...policy.policy };
  if (pinnedPolicy.rebase_keeps_pick === false) delete pinnedPolicy.rebase_keeps_pick;
  const land = {
    url,
    github,
    registered,
    clean: !dirty,
    handoffBranch: typeof task?.branch === "string" ? task.branch : null,
    description: { tree: described?.tree ?? null, message: message.status === 0 ? sha256(message.stdout) : null },
    policy: { file: policy.sha256, trusted: policy.trusted === true, hash: sha256(JSON.stringify(pinnedPolicy)) },
    requiredCi: required.map((path) => ({
      path,
      id: Array.isArray(workflows) ? (workflows.find((w) => w?.path === path)?.id ?? null) : null,
    })),
    bercail: bin,
    review: { required: reviewRequired, highStakes: described?.change?.high_stakes ?? [] },
    reviewer,
    profile: job ? "trail" : "direct",
    ...(stackProof && { stackProof }),
    ...(job && {
      trail: {
        id: issue,
        trailId: job.shown.trail_id,
        url: job.shown.url,
        change: onBranch!.change,
        gates: onBranch!.gates,
      },
    }),
  } as QuestionLand;
  // What land-create checks of a trail beside the pinned facts: the trail's status, the change
  // on the branch as Entire shows it, and the branch on origin.
  const trail = job && {
    status: job.shown.status,
    found: onBranch!.found,
    remoteBranch: remoteTip(worktree, url, target.branch ?? ""),
  };
  return { target, land, warnings, policy, trail, stackError };
}

// A trail job, read only where the repo's policy lands one (integrate = "pr"): through bercail
// job show, the one trail reader, its trail of this repo and the machine's record of its desk
// and branch; through entire, from the main checkout as job merge reads it, the trail's
// changes with their gates and auto-merge, and this repo's ID.
function trailJob(issue: string, worktree: string, repo: string) {
  const bin = bercail();
  const main = realpathSync(git(worktree, "worktree", "list", "--porcelain").split("\n")[0]!.slice(9));
  if (policyOf(main, repo, bin).policy.integrate !== "pr")
    fail(`a land card's job is a beads issue, or a trail:<n> where the repo's policy says integrate = "pr"`);
  let shown;
  try {
    shown = JSON.parse(run(bin, ["job", "show", issue, "--repo", worktree, "--json"], worktree, 60000));
  } catch (error) {
    fail(`bercail job show ${issue}: ${((error as { stderr?: string }).stderr || (error as Error).message).trim()}`);
  }
  if (shown?.id !== issue || typeof shown.trail_id !== "string" || !shown.trail_id || typeof shown.url !== "string")
    fail(`${issue} does not match the repo's Entire trail`);
  const entire = process.env.ENTIRE_BIN || "entire";
  const raw = JSON.parse(run(entire, ["trail", "show", issue.slice(6), "--json"], main, 60000));
  if (raw?.id !== shown.trail_id) fail(`entire trail show gives another trail than ${issue}`);
  const repoId = JSON.parse(run(entire, ["repo", "view", "--json"], main, 60000))?.repoId;
  if (typeof repoId !== "string" || !repoId) fail(`entire repo view gives no repo ID for ${main}`);
  return { shown, changes: Array.isArray(raw.changes) ? raw.changes : [], repoId };
}

// The trail's change of this repo on BRANCH: the open one, else one merged there; its
// blocking gates once Entire shows its merge state, sorted.
function trailChange(job: NonNullable<ReturnType<typeof trailJob>>, branch: string) {
  const name = (c: any) => `${c.repository}/${c.number}`;
  const mine = job.changes.filter((c: any) => c?.repositoryId === job.repoId);
  const here = mine.filter((c: any) => c.branch === branch);
  const open = here.filter((c: any) => c.status === "open");
  if (open.length > 1) fail(`${branch} has ${open.length} open changes on its trail: ${open.map(name).join(", ")}`);
  const found = open[0] ?? here.find((c: any) => c.status === "merged") ?? null;
  return {
    found,
    change: found ? name(found) : null,
    gates: found?.mergeability ? blockingGates(found.mergeability) : null,
  };
}

// A change's blocking gates, as land pins them: key, type and definition, sorted.
export const blockingGates = (mergeability: { gates?: unknown }) =>
  (Array.isArray(mergeability.gates) ? mergeability.gates : [])
    .filter((g: any) => g?.blocking === true)
    .map((g: any) => ({ key: g.gate_key, type: g.gate_type, definition: g.gate_definition_id ?? null }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

// REF's commit on the remote at URL, or "" when it has none.
function remoteTip(cwd: string, url: string, ref: string): string {
  const listed = run("git", ["ls-remote", "--end-of-options", url, ref], cwd, 60000);
  return (
    listed
      .split("\n")
      .find((line) => line.endsWith(`\t${ref}`))
      ?.split("\t")[0] ?? ""
  );
}

// Why a release tag cannot be made in CWD's repo and pushed to URL, or null: no ref of its
// name, a symbolic one included, in the repo or on the remote.
export function tagTaken(cwd: string, url: string, tag: string): string | null {
  const ref = `refs/tags/${tag}`;
  // show-ref --exists: 0 when the ref is there, dangling or not; 2 when it is not.
  const local = spawnSync("git", ["show-ref", "--exists", ref], { cwd, env: targetEnv(), timeout: 5000 });
  if (local.status !== 2)
    return local.status === 0 ? `${ref} already exists in ${cwd}'s repo` : `could not read ${ref}`;
  return remoteTip(cwd, url, ref) ? `${ref} is already on ${url}` : null;
}

// A history read with no replace refs or grafts, which could give a commit parents it lacks.
function history(cwd: string, args: string[]) {
  return session(cwd, (run, dir) => run(["--no-replace-objects", ...args], { GIT_GRAFT_FILE: join(dir, "none") }));
}
export const isAncestor = (cwd: string, older: string, newer: string) =>
  history(cwd, ["merge-base", "--is-ancestor", older, newer]).status === 0;

// The commits on HEAD that BASE does not have, newest first.
export function branchCommits(cwd: string, base: string, head: string): string[] {
  const listed = history(cwd, ["rev-list", `${base}..${head}`]);
  if (listed.error || listed.status !== 0) fail(`git rev-list ${base.slice(0, 12)}..${head.slice(0, 12)} failed`);
  return listed.stdout.split("\n").filter(Boolean);
}

// Whether OID is the commit of TREE on PARENTS with the commit text of sha256 TEXT, from its
// object's own headers and bytes.
export function commitIs(cwd: string, oid: string, tree: string, parents: string[], text: string): boolean {
  const read = headers(cwd, oid);
  const body = read && message(cwd, oid);
  return (
    !!read &&
    !!body &&
    read.tree === tree &&
    JSON.stringify(read.parents) === JSON.stringify(parents) &&
    createHash("sha256").update(body).digest("hex") === text
  );
}

// The part of a merge of the trunk's tip a person wrote: the staged tree against git's own
// merge of HEAD and MERGE_HEAD, conflict markers and all where git could not merge, and its
// size in lines. Why not, when git's merge exits other than 0 or 1.
export function mergeReview(cwd: string, head: string, merging: string, tree: string) {
  return session(cwd, (run, dir) => {
    const env = { GIT_GRAFT_FILE: join(dir, "none") };
    const merged = run(["--no-replace-objects", "merge-tree", "--write-tree", head, merging], env);
    if (merged.error || (merged.status !== 0 && merged.status !== 1))
      return `git merge-tree of HEAD and ${merging.slice(0, 12)} exited ${merged.status ?? "on a signal"}`;
    const ours = merged.stdout.split("\n")[0]!;
    const diff = (...args: string[]) =>
      run(["--no-replace-objects", "diff", "--no-color", "--no-ext-diff", "--no-textconv", ...args, ours, tree], env)
        .stdout;
    const lines = diff("--numstat")
      .split("\n")
      .reduce(
        (sum, line) =>
          sum +
          line
            .split("\t")
            .slice(0, 2)
            .reduce((n, v) => n + (Number(v) || 0), 0),
        0,
      );
    return { diff: diff(), lines, conflicted: merged.status === 1 };
  });
}

// Whether TREE's .bercail/policy.toml differs from BASE's, a deletion too.
export const policyTouched = (cwd: string, base: string, tree: string) =>
  spawnSync("git", ["--no-replace-objects", "-C", cwd, "diff", "--quiet", base, tree, "--", ".bercail/policy.toml"], {
    env: targetEnv(),
  }).status !== 0;

// The staged change to the repo's policy file, when there is one: the new file's sha256, as
// bercail policy trust hashes it, and its diff against HEAD. Null when the file is the same,
// or the change deletes it.
export function policyChange(worktree: string): { sha256: string; diff: string } | null {
  const file = ".bercail/policy.toml";
  if (spawnSync("git", ["-C", worktree, "diff", "--cached", "--quiet", "--", file], { env: targetEnv() }).status === 0)
    return null;
  const blob = spawnSync("git", ["-C", worktree, "cat-file", "blob", `:${file}`], { env: targetEnv() });
  if (blob.status !== 0) return null;
  return {
    sha256: createHash("sha256").update(blob.stdout).digest("hex"),
    diff: git(worktree, "diff", "--cached", "--no-color", "--no-ext-diff", "--", file),
  };
}

// A land card: every pinned fact read again and equal, its desk's space and session too.
// No pass for one commit of the tree: the chain makes that commit itself. Its worker, once
// it made that commit, names it: HEAD is then that one commit of the pinned tree on the
// pinned HEAD, and nothing else may differ; once it pushed that commit to the trunk
// (`landed`), the trunk's commit on the remote is that commit. A trail card's commit is on
// the pinned HEAD and the merge under way, if any; once merged, the trunk holds it; its
// change, null when asked, may then be the chain's own link; its gates are the worker's.
export function checkLand(question: Question, commit?: string, landed = false) {
  const reasons: string[] = [];
  let current: QuestionTarget | null = null;
  let warnings: string[] = [];
  let policy: { status: "checked"; current: unknown } | { status: "unavailable"; reason: string };
  if (question.status === "superseded" || question.status === "withdrawn")
    reasons.push(`question is ${question.status}`);
  try {
    const t = question.target;
    const trail = question.land!.profile === "trail";
    if (!trail && !question.land!.stackProof) reasons.push("this card has no stack proof; ask a new land card");
    const now = landFacts(t.worktree!, t.issue!, landed && !trail ? t.base! : undefined);
    ({ target: current, warnings } = now);
    const own =
      commit !== undefined &&
      now.target.head === commit &&
      (trail
        ? headers(t.worktree!, commit)?.tree === t.stagedTree &&
          JSON.stringify(headers(t.worktree!, commit)?.parents) ===
            JSON.stringify([t.head, ...(t.mergeHead ? [t.mergeHead] : [])])
        : committedOnce(t.worktree!, t.head!, commit, t.stagedTree));
    if (commit !== undefined && !own) reasons.push(`HEAD is not the chain's commit ${commit}`);
    const want = { ...t, ...(landed && !trail ? { base: commit! } : {}) };
    const merged = landed && trail && !!now.target.base && isAncestor(t.worktree!, commit!, now.target.base);
    if (landed && trail && !merged) reasons.push(`${t.baseRef} on the remote does not hold ${commit}`);
    if (trail && !own && (t.mergeHead ?? null) !== (now.target.mergeHead ?? null)) reasons.push("mergeHead changed");
    for (const key of Object.keys(want) as (keyof QuestionTarget)[])
      if (
        want[key] !== now.target[key] &&
        !(key === "head" && own) &&
        !(trail && key === "mergeHead") &&
        !(key === "base" && merged)
      )
        reasons.push(`${key} changed`);
    // ciRef is the card's own name for its CI branch, policyTrust follows from the pinned
    // tree, and tag is what Shep asked: none is a fact read here. The worker reads the tag's
    // absence itself, right before the trunk push.
    for (const key of Object.keys(question.land!) as (keyof QuestionLand)[])
      if (key === "stackProof" && now.stackError) reasons.push(now.stackError);
      else if (key === "trail") {
        const [was, is] = [question.land!.trail!, now.land.trail];
        const linked = was.change === null && commit !== undefined;
        if (!is || was.id !== is.id || was.trailId !== is.trailId || was.url !== is.url) reasons.push("trail changed");
        else if (was.change !== is.change && !linked) reasons.push("change changed");
      } else if (
        key !== "ciRef" &&
        key !== "policyTrust" &&
        key !== "tag" &&
        JSON.stringify(question.land![key]) !== JSON.stringify(now.land[key])
      )
        reasons.push(`${key} changed`);
    policy = { status: "checked", current: now.policy };
  } catch (error) {
    reasons.push(`target unavailable: ${(error as Error).message.split("\n")[0]}`);
    policy = { status: "unavailable", reason: (error as Error).message };
  }
  return {
    token: `${question.id}@${question.revision}`,
    fresh: reasons.length === 0,
    status: policy.status === "unavailable" ? "unavailable" : reasons.length ? "stale" : "fresh",
    authority: false as const,
    reasons,
    warnings,
    current,
    policy,
  };
}

// With beads false a planning, review or action card's issue is not read back from bd, for
// the board, which cannot wait on bd: its calls on one database queue behind each other.
// The issue was bound when asked; the panel and the checks before an action still read it.
export async function checkQuestion(question: Question, { beads = true } = {}) {
  if (question.kind === "guard") return checkGuard(question);
  if (question.kind === "land") return checkLand(question);
  const target = question.target;
  const reasons: string[] = [];
  let current: QuestionTarget | null = null;
  let warnings: string[] = [];
  let unavailable = false;
  // An answer is acted on after it: only a revision that no longer applies is stale.
  if (question.status === "superseded" || question.status === "withdrawn")
    reasons.push(`question is ${question.status}`);
  let policy: { status: "checked"; current: unknown } | { status: "unavailable"; reason: string };
  const policyPush = question.rebaseKeepsPick && question.push?.policyTrust;
  let follows = false;
  try {
    text(target.worktree, "worktree");
    const read = pickPolicy(target, policyPush);
    policy = { status: "checked", current: read.policy };
    follows = read.follows;
  } catch (error) {
    policy = { status: "unavailable", reason: (error as Error).message };
  }
  // Where a clean rebase carried the pick, when that is what keeps it fresh.
  let rebased: Rebased | null = null;
  // The trunk's commits the desk has yet to rebase onto, when that is what keeps it fresh.
  let behind: Behind | null = null;
  // A release card's push holds to its base alone: the checkout is not what it sends.
  const pinned = !!question.push?.commit;
  try {
    text(target.worktree, "worktree");
    ({ target: current, warnings } = inspectTarget(
      {
        kind: question.kind,
        repo: target.worktree,
        issue: target.issue,
        topic: target.topic,
        desk: target.desk,
        base: target.baseRef,
        action: target.action,
      },
      beads,
      !pinned,
    ));
    // An approval names the staged tree, not HEAD: committing that tree on the asked
    // HEAD and branch keeps it, and so moves a base named HEAD or that branch. A
    // question asked before branches were kept gets no such pass.
    const { branch } = target;
    const committed =
      !pinned &&
      typeof branch === "string" &&
      branch === current.branch &&
      target.head !== current.head &&
      committedOnce(target.worktree, target.head!, current.head!, target.stagedTree, target);
    const followsHead =
      typeof branch === "string" &&
      ["HEAD", branch, branch.replace(/^refs\/heads\//, "")].includes(target.baseRef!) &&
      target.base === target.head &&
      current.base === current.head;
    // A merge card takes HEAD, not the index: once HEAD holds the approved tree, what the
    // desk stages next is its next job. Before that, the index is what gets committed.
    const holds =
      target.action === "merge" &&
      typeof branch === "string" &&
      branch === current.branch &&
      (committed ||
        (current.head === target.head && headers(target.worktree, current.head!)?.tree === target.stagedTree));
    // A merge of that HEAD into a base that only moved ahead, with no conflict, merges what
    // was approved; the merge itself checks again.
    const ahead =
      !policyPush &&
      holds &&
      current.base !== target.base &&
      mergesCleanAhead(target.worktree, target.base!, current.base!, current.head!);
    if (
      (current.base !== target.base || (current.head !== target.head && target.head !== target.base)) &&
      !ahead &&
      !(committed && followsHead) &&
      !pinned
    ) {
      rebased = rebasedClean(question, current, follows);
      // Onto an earlier trunk commit counts only while the trunk's moves since leave the patch alone.
      if (rebased && rebased.onto !== current.base) {
        behind = behindClean(question, current, follows, rebased);
        if (!behind) rebased = null;
      }
    }
    for (const key of Object.keys(target) as (keyof QuestionTarget)[]) {
      if (UNBOUND.has(key) || key === "mergeHead" || target[key] === current[key]) continue;
      if (pinned) {
        if (!CHECKOUT.has(key)) reasons.push(`${key} changed`);
        continue;
      }
      if (rebased && (key === "head" || key === "stagedTree" || key === "base")) continue;
      if (key === "head" && committed) continue;
      if (key === "stagedTree" && holds) continue;
      if (key === "base" && ((committed && followsHead) || ahead)) continue;
      reasons.push(`${key} changed`);
    }
    // While a commit is owed, the merge under way is part of it, none included.
    if (!committed && !holds && !pinned && (target.mergeHead ?? null) !== (current.mergeHead ?? null))
      reasons.push("mergeHead changed");
    // The base alone moved, ahead, with nothing the asked patch touches: the pick follows.
    if (reasons.length === 1 && reasons[0] === "base changed" && !pinned) {
      behind = behindClean(question, current, follows);
      if (behind) reasons.length = 0;
    }
    // Never rebound: a desk now on another session is said, and Discuss keeps the asked one.
    if (target.session && current.session && current.session !== target.session)
      warnings.push(`desk ${target.desk} runs another session than when Shep asked`);
  } catch (error) {
    unavailable = true;
    reasons.push(`target unavailable: ${(error as Error).message}`);
  }
  if (policy.status === "unavailable") {
    unavailable = true;
    reasons.push("policy unavailable; not checked");
  }
  return {
    token: `${question.id}@${question.revision}`,
    fresh: reasons.length === 0,
    status: unavailable ? "unavailable" : reasons.length ? "stale" : "fresh",
    authority: false as const,
    reasons,
    warnings,
    current,
    policy,
    ...(rebased ? { rebased: { base: target.base!, ...rebased } } : {}),
    ...(behind ? { behind } : {}),
  };
}
