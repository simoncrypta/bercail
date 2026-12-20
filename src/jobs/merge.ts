// Merge a trail's change or record where its work landed instead.
import { Effect } from "effect";
import { quoted } from "../desk/resume.ts";
import { errorText } from "../exec.ts";
import { realPath } from "../files.ts";
import { at, decodeRecord, jsonOf } from "../json.ts";
import { Env, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { readRecord } from "./records.ts";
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
const withStatus = (changes: ReadonlyArray<{ change: string; status: unknown }>, status: string) =>
  changes.flatMap((c) => (c.status === status ? [c.change] : []));
const openOf = (changes: ReadonlyArray<{ change: string; status: unknown }>) => withStatus(changes, "open");

// Merge one change of the trail. Entire opens or closes only trails without changes:
// one with changes stays open, and its phase reads complete once none is left open,
// which is done. Under Shep it is the guard worker's pinned run, on the person's Allow.
export const mergeJob = (repo: string, id: string, change: string) =>
  Effect.gen(function* () {
    const trail = yield* ownTrail(repo, id);
    const changes = yield* changesOf(trail, id);
    const open = openOf(changes);
    const merged = withStatus(changes, "merged");
    const n = yield* trailNumber(id);
    if (trail.status === "closed") {
      if (!open.length) {
        return `${id} is already closed`;
      }
      return yield* new JobError({
        message: `${id} is closed with ${open.join(", ")} open, and Entire opens or closes only trails without changes; nothing was merged`,
      });
    }
    // Merged on entire.com, or by a run that could not read the trail after.
    if (!open.length && merged.length && (!change || merged.includes(change))) {
      return `${id} is already merged: ${merged.join(", ")}; nothing to merge`;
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
          : changes.length
            ? `${id} has no open change to merge: ${changes.map((c) => `${c.change} ${String(c.status)}`).join(", ")}`
            : `${id} has no change to merge; when its work landed elsewhere, close it with bercail job supersede ${id} --with trail:<n>|<commit>`,
      });
    }
    const target = change || open[0];
    yield* onBase(repo, trail.repoId, changes.find((c) => c.change === target)?.raw ?? {}, target);
    // No --force: the trail's gates decide, and Entire says which failed.
    const out = yield* entireText(repo, ["trail", "merge", target]);
    const shown = yield* trailShow(repo, id).pipe(
      Effect.flatMap((t) => Effect.map(changesOf(t, id), (after) => ({ phase: t.phase, after }))),
      Effect.mapError(
        (error) =>
          new JobError({
            message: `entire trail merge ${target} ran, but ${id} could not be read again: ${error.message}; entire trail show ${n} shows whether it merged`,
          }),
      ),
    );
    const after = shown.after;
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
    const done = shown.phase === "complete" ? "is complete" : `has no open change, phase ${String(shown.phase)}`;
    return `merged ${target}; ${id} ${done}${yield* retire(repo, id)}`;
  });

// A JSON value that is text, else nothing.
const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);

// The finished job's desk goes with it, as a landing's does: its worktree's cleanup runs here
// where the guard would run it with no card (the repo's trusted shep_may_run lists cleanup),
// since Shep's own cleanup beside another call goes to a card. Elsewhere it says why, and
// names the command to send alone when a card is all it needs. Cleanup's refusals hold: work
// nobody reviewed, a desk at work, a question about it. The merge stands whatever happens
// here. Nothing is printed when the job has no desk worktree on record, or it is gone.
const retire = (repo: string, id: string) =>
  Effect.gen(function* () {
    const cwd = at(at(yield* readRecord(repo, id).pipe(Effect.orElseSucceed(() => null)), "owner"), "cwd");
    const wt = typeof cwd === "string" ? yield* realPath(cwd).pipe(Effect.orElseSucceed(() => "")) : "";
    if (!wt) {
      return "";
    }
    const command = `bercail cleanup ${quoted(wt)}`;
    // The guard's own name for bercail, as its card worker runs it; else the one on PATH.
    const self = (yield* variable("BERCAIL_BIN")) || "bercail";
    const stays = `\nits desk's worktree ${wt} stays`;
    const decided = yield* run(self, ["guard", "decide"], "/", 60_000, JSON.stringify({ command, cwd: "/" })).pipe(
      Effect.flatMap(jsonOf),
      Effect.map((value) => ({ value, error: "" })),
      Effect.catchTag("RunError", (error) =>
        Effect.succeed({ value: undefined, error: (error.stderr || error.message).trim().split("\n")[0] }),
      ),
    );
    if (decided.error) {
      return `${stays}: the guard could not decide on its cleanup (${decided.error})`;
    }
    const facts = at(decided.value, "facts");
    if (at(decided.value, "action") !== "ask" || at(facts, "kind") !== "cleanup" || at(facts, "worktree") !== wt) {
      const why = textOf(at(decided.value, "why")) ?? textOf(at(decided.value, "reason"));
      return `${stays}: the guard could not pin its cleanup${why ? ` (${why})` : ""}`;
    }
    // The guard pins a cleanup to the job its worktree's latest handoff names, and to that
    // job done: closedJob is this trail only when the handoff names it and it reads closed,
    // or its phase complete.
    if (at(facts, "closedJob") !== id) {
      return `${stays}: the guard does not read it as the worktree of ${id}, closed or complete (its latest handoff names ${textOf(at(facts, "job")) ?? "no job"})`;
    }
    const verdict = at(decided.value, "withoutCard");
    if (at(verdict, "run") !== true) {
      return `${stays}: ${textOf(at(verdict, "why")) ?? "the guard cannot say whether it may run with no card"}. Retire it with this command alone in its message: ${command}`;
    }
    // Both of cleanup's streams: what it did, and its warnings or refusal.
    const vars = yield* (yield* Env).vars;
    const env = Object.fromEntries(Object.entries(vars).filter(([key]) => !key.startsWith("GIT_")));
    const ran = yield* (yield* Proc).run(self, ["cleanup", wt], { cwd: "/", timeout: 600_000, env }).pipe(
      Effect.map((r) => ({ ok: r.exitCode === 0, text: `${r.stdout}${r.stderr}`.trim() })),
      Effect.orElseSucceed(() => ({ ok: false, text: `${self} cleanup could not run, or ran out of time` })),
    );
    if (!ran.ok) {
      return `\nbercail cleanup of its desk's worktree ${wt} did not finish:\n${ran.text}`;
    }
    return `\nretired its desk's worktree ${wt}, with no card: the repo's trusted policy lists cleanup in shep_may_run${ran.text ? `\n${ran.text}` : ""}`;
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

// Point to where the work landed. Entire only allows closing trails without changes.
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
    const close = (yield* changesOf(trail, id)).length === 0;
    const status = close ? ["--status", "closed"] : [];
    yield* entire(repo, ["trail", "update", yield* trailNumber(id), "--body", next, ...status, "--json"]);
    return close ? `closed ${id}: ${pointer}` : `updated ${id} (status unchanged): ${pointer}`;
  });
