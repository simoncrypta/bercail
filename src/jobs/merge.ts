// Closing a trail job: merge its change, or supersede it with where its work landed.
import { Effect } from "effect";
import { errorText } from "../exec.ts";
import { decodeRecord } from "../json.ts";
import { Change, entire, entireText, isTrail, JobError, ownTrail, run, trailNumber, trailShow } from "./trails.ts";
import type { Trail } from "./trails.ts";

// A trail's changes as <repo>/<n> and status. Entire leaves the list out when
// there are none; a list of another shape is not an empty one.
const changesOf = (trail: Trail, id: string) =>
  Effect.gen(function* () {
    if (trail.changes === undefined || trail.changes === null) {
      return [];
    }
    if (!Array.isArray(trail.changes)) {
      return yield* new JobError({
        message: `entire trail show for ${id} returned changes that are not a list; nothing was merged or closed`,
      });
    }
    const read = decodeRecord(
      Change,
      `entire trail show for ${id} returned a change that is not an object; nothing was merged or closed`,
    );
    return (yield* Effect.forEach(trail.changes, read)).map((c) => ({
      change: `${String(c.repository)}/${String(c.number)}`,
      status: c.status,
      raw: c,
    }));
  });
const openOf = (changes: ReadonlyArray<{ change: string; status: unknown }>) =>
  changes.flatMap((c) => (c.status === "open" ? [c.change] : []));

// Merge one change of the trail, then close the trail in the same step unless
// another change, in any repo, is still open: Entire leaves a merged trail open.
// Under Shep it is the guard worker's pinned run, on the person's Allow.
export const mergeJob = (repo: string, id: string, change: string) =>
  Effect.gen(function* () {
    const trail = yield* ownTrail(repo, id);
    const changes = yield* changesOf(trail, id);
    const open = openOf(changes);
    const n = yield* trailNumber(id);
    // Another change may open meanwhile: the close comes after a fresh look.
    const close = `entire trail update ${n} --status closed once entire trail show ${n} shows no open change`;
    if (trail.status === "closed") {
      if (!open.length) {
        return `${id} is already closed`;
      }
      return yield* new JobError({
        message: `${id} is closed with ${open.join(", ")} open; reopen it with entire trail update ${n} --status open first`,
      });
    }
    if (change && !open.includes(change)) {
      return yield* new JobError({
        message: `${change} is not an open change of ${id}; its open changes: ${open.join(", ") || "none"}`,
      });
    }
    if (!change && open.length !== 1) {
      return yield* new JobError({
        message: open.length
          ? `${id} has ${open.length} open changes (${open.join(", ")}); pass the one to merge with --change`
          : changes.some((c) => c.status === "merged")
            ? `${id} has no open change: its work is merged; close it with ${close}`
            : `${id} has no change to merge; when its work landed elsewhere, close it with bercail job supersede ${id} --with trail:<n>|<commit>`,
      });
    }
    const target = change || open[0];
    yield* onBase(repo, trail.repoId, changes.find((c) => c.change === target)?.raw ?? {}, target);
    // No --force: the trail's gates decide, and Entire says which failed.
    const out = yield* entireText(repo, ["trail", "merge", target]);
    const after = yield* Effect.flatMap(trailShow(repo, id), (shown) => changesOf(shown, id)).pipe(
      Effect.mapError(
        (error) =>
          new JobError({
            message: `entire trail merge ${target} ran, but ${id} could not be read again, so it is not closed: ${error.message}; close it with ${close}`,
          }),
      ),
    );
    const status = after.find((c) => c.change === target)?.status || "gone";
    if (status !== "merged") {
      return yield* new JobError({
        message: `${target} is ${String(status)} after entire trail merge, so ${id} stays open:\n${out}`,
      });
    }
    const left = openOf(after);
    if (left.length) {
      return `merged ${target}; ${id} stays open for ${left.join(", ")}`;
    }
    yield* entire(repo, ["trail", "update", n, "--status", "closed", "--json"]).pipe(
      Effect.mapError(
        (error) =>
          new JobError({
            message: `merged ${target}, but ${id} is not closed: ${error.message}; close it with ${close}`,
          }),
      ),
    );
    return `merged ${target}; closed ${id}`;
  });

// A change merges only when its branch on origin is the head Entire shows and holds its
// base's tip there: a change behind its base would put a combined tree on the base that
// no gate checked. Two trails that each pass alone can break main once both merge. Read in
// git, since Entire shows no base commit, and only in a checkout of the change's own repo.
const onBase = (repo: string, repoId: unknown, c: Partial<Change>, target: string) =>
  Effect.gen(function* () {
    const none = "nothing was merged or closed";
    if (c.repositoryId !== repoId) {
      return yield* new JobError({
        message: `${target} is a change of ${String(c.repository)}, not of ${repo}: merge it from a checkout of ${String(c.repository)}, where its base can be checked; ${none}`,
      });
    }
    const head = c.mergeability?.head_sha;
    const base = c.base;
    const branch = c.branch;
    if (
      typeof head !== "string" ||
      !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head) ||
      typeof base !== "string" ||
      !base ||
      typeof branch !== "string" ||
      !branch
    ) {
      return yield* new JobError({
        message: `entire trail show gives no head commit, branch and base for ${target} yet, so whether its gates ran on its base's tip is unknown; merge it once its gates have run; ${none}`,
      });
    }
    const have = (sha: string) =>
      gitIn(repo, ["cat-file", "-e", `${sha}^{commit}`]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    const ref = `refs/heads/${base}`;
    const topic = `refs/heads/${branch}`;
    const tip = yield* Effect.gen(function* () {
      // Both in one read, so the base and the branch are of one moment.
      const refs = new Map(
        (yield* gitIn(repo, ["ls-remote", "origin", ref, topic], 60_000))
          .split("\n")
          .map((line) => line.split("\t"))
          .map((cols) => [cols[1], cols[0]]),
      );
      const tip = refs.get(ref);
      if (!tip) {
        return yield* new JobError({ message: `origin has no branch ${base}` });
      }
      if (refs.get(topic) !== head) {
        return yield* new JobError({
          message: `origin's ${branch} is ${refs.get(topic)?.slice(0, 12) || "missing"}, not ${head.slice(0, 12)}, the head Entire shows; merge it once Entire shows its gates on the branch's head`,
        });
      }
      const want = [...((yield* have(tip)) ? [] : [ref]), ...((yield* have(head)) ? [] : [topic])];
      if (want.length) {
        yield* gitIn(repo, ["fetch", "--quiet", "--no-tags", "origin", ...want], 120_000);
      }
      return tip;
    }).pipe(
      Effect.mapError((error) => {
        const why = (error._tag === "RunError" ? error.stderr || error.message : error.message).trim().split("\n")[0];
        return new JobError({ message: `could not check ${target} against ${base} on origin: ${why}; ${none}` });
      }),
    );
    const holds = yield* gitIn(repo, ["merge-base", "--is-ancestor", tip, head]).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.status === 1,
        () => Effect.succeed(false),
      ),
      Effect.mapError(
        (error) =>
          new JobError({
            message: `git merge-base could not compare ${target} with ${base}: ${(error.stderr || errorText(error)).trim()}; ${none}`,
          }),
      ),
    );
    if (holds) {
      return;
    }
    // A shallow clone may lack the history that joins them: not knowing is not behind.
    if ((yield* gitIn(repo, ["rev-parse", "--is-shallow-repository"])) === "true") {
      return yield* new JobError({
        message: `${repo} is a shallow clone, so whether ${target} holds ${base}'s tip is not known: git fetch --unshallow origin there, then merge again; ${none}`,
      });
    }
    return yield* new JobError({
      message: `${target} at ${head.slice(0, 12)} is behind ${base} on origin (${tip.slice(0, 12)}): merging it now would put a tree on ${base} that no check ran on. Bring ${branch} up to date with ${base} (merge ${base} into it and push, or entire trail update-branch ${target} in an Entire-native repo), let its gates pass on the new head, and merge again; ${none}`,
    });
  });

const gitIn = (repo: string, args: ReadonlyArray<string>, timeout?: number) => run("git", args, repo, timeout);

// Close a trail whose work landed elsewhere, with a line in its body that says where.
export const supersedeJob = (repo: string, id: string, by: string) =>
  Effect.gen(function* () {
    const trail = yield* ownTrail(repo, id);
    let pointer: string;
    if (isTrail(by)) {
      if (by === id) {
        return yield* new JobError({ message: `${id} cannot supersede itself` });
      }
      pointer = `Superseded by: #${yield* trailNumber(by)} ${String((yield* trailShow(repo, by)).url)}`;
    } else {
      const sha = yield* run("git", ["rev-parse", "--verify", "--quiet", `${by}^{commit}`], repo).pipe(
        Effect.orElseSucceed(() => ""),
      );
      if (!sha) {
        return yield* new JobError({ message: `--with ${by} is neither trail:<n> nor a commit of ${repo}` });
      }
      pointer = `Superseded by: commit ${sha}`;
    }
    const body = (trail.body || "").replace(/\s+$/, "");
    const next = body.split("\n").includes(pointer) ? body : body ? `${body}\n\n${pointer}` : pointer;
    yield* entire(repo, ["trail", "update", yield* trailNumber(id), "--body", next, "--status", "closed", "--json"]);
    return `closed ${id}: ${pointer}`;
  });
