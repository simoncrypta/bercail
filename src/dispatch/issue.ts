// The job dispatch works for: a beads issue, or in an Entire repo a trail of
// this repo, whose task is the local job record (src/jobs/records.ts).
import { join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import { FileError, nodeMessage, writeText } from "../files.ts";
import { at, decodeFields, decodeRecord, loose, parseJson } from "../json.ts";
import { readRecord, writeRecord } from "../jobs/records.ts";
import { isTrail, ownTrail, trailNumber, trailWaits } from "../jobs/trails.ts";
import { bd, bin, DryRun, fail, run } from "./host.ts";
import type { Task } from "./model.ts";

const text = loose(Schema.String);
const field = Schema.optional(Schema.Unknown);

// What dispatch reads of its job: the id, its title, what a trail still waits
// on, and the task its metadata (or a trail's job record) holds.
export interface Job {
  readonly id: string;
  readonly title: string;
  readonly waiting?: ReadonlyArray<string>;
  readonly task: unknown;
}

const Issue = Schema.Struct({ id: text, title: text, metadata: loose(Schema.Struct({ bercail_task: field })) });

// Entire keeps a merged trail open with phase complete.
export const issue = (repo: string, id: string, successor?: string) =>
  Effect.gen(function* () {
    if (isTrail(id)) {
      const trail = yield* ownTrail(repo, id);
      if (successor) {
        if (trail.status !== "closed" && trail.phase !== "complete") {
          return yield* fail("successor is only for the live desk of a complete or closed trail");
        }
        const next = yield* ownTrail(repo, successor);
        if (next.status !== "open" || next.phase === "complete") {
          const why = next.status !== "open" ? "not open" : "complete";
          return yield* fail(`successor ${successor} is ${why}; name an open trail of this repo that is not complete`);
        }
      } else if (trail.status === "closed") {
        return yield* fail(
          `${id} is closed; reopen it with entire trail update ${yield* trailNumber(id)} --status open, or name an open successor for a follow-up to its live desk`,
        );
      } else if (trail.phase === "complete") {
        return yield* fail(`${id} is complete; name an open successor for a follow-up to its live desk`);
      }
      const job: Job = {
        id,
        title: typeof trail.title === "string" ? trail.title : "",
        waiting: successor ? undefined : yield* trailWaits(repo, trail),
        task: yield* readRecord(repo, id),
      };
      return job;
    }
    const raw = yield* bd(repo, "show", id, "--json");
    const value = yield* decodeFields(Issue, `bd does not know ${id} in ${repo}`)(Array.isArray(raw) ? raw[0] : raw);
    if (value.id !== id) {
      return yield* fail(`bd does not know ${id} in ${repo}`);
    }
    const job: Job = { id, title: value.title ?? "", task: value.metadata?.bercail_task };
    return job;
  });

// Write the task and, unless reopen is false, set the issue in progress. Keep
// unrelated metadata. A failed reservation stops dispatch before the desk or
// its queue file sees anything; a retry reads that reservation first. A
// trail's task is its local job record; the trail itself is not touched.
export const save = (repo: string, value: Job, task: Task, reopen = true) =>
  Effect.gen(function* () {
    if (yield* DryRun) {
      return;
    }
    delete task.requests;
    task.v = 2;
    if (isTrail(value.id)) {
      return yield* writeRecord(repo, value.id, task);
    }
    const dir = yield* (yield* FileSystem.FileSystem)
      .makeTempDirectoryScoped()
      .pipe(Effect.mapError((error) => new FileError({ message: nodeMessage(error) })));
    const file = join(dir, "metadata.json");
    // bd 1.3.1 --metadata merges inside the storage transaction. Submit only
    // this namespace; resubmitting other keys would overwrite concurrent edits.
    yield* writeText(file, JSON.stringify({ bercail_task: task }), { mode: 0o600 });
    yield* bd(
      repo,
      "update",
      value.id,
      "--metadata",
      `@${file}`,
      ...(reopen ? ["--status", "in_progress", "--defer="] : []),
      "--json",
    );
  }).pipe(Effect.scoped);

// Save a creation about to spawn. bd may record it and still run out of time;
// no desk started, so it is recorded UNKNOWN, which a retry starts again.
export const reserve = (repo: string, value: Job, task: Task) =>
  save(repo, value, task).pipe(
    Effect.catchIf(
      (error) => error._tag === "DispatchError" && error.timedOut === true,
      (error) =>
        Effect.gen(function* () {
          if (task.creation) {
            task.creation.status = "unknown";
            task.creation.next = "The reservation timed out before any desk started; retry this request";
          }
          yield* save(repo, value, task);
          return yield* Effect.fail(error);
        }),
    ),
  );

// The target as the request gave it. A PR's number is read from its text, as
// the old regex did; a task or trail target that is not text refuses, where
// the old toLowerCase and trail check did.
export const logicalTarget = (value: unknown) => {
  const text = String(value);
  const pr = /^(?:pr:|https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/)([1-9][0-9]*)\/?$/i.exec(text);
  if (pr) {
    return Effect.succeed(`pr:${pr[1]}`);
  }
  if (typeof value === "string" && /^task:[a-z0-9][a-z0-9._-]*$/i.test(value)) {
    return Effect.succeed(value.toLowerCase());
  }
  if (typeof value === "string" && isTrail(value)) {
    return Effect.succeed(value);
  }
  return fail("target must be pr:N, a GitHub PR URL, task:ID, or trail:N (never a branch name)");
};

// An issue of bd list, as dispatch reads it for ownership and for the jobs
// dropped before (decisions.ts). Its dependencies and metadata stay as bd gave
// them: each is read where and as the old code read it (at, includesIn), so a
// part it cannot read never hides the rest.
const Listed = Schema.Struct({
  id: text,
  status: field,
  title: text,
  close_reason: text,
  closed_at: text,
  dependencies: field,
  metadata: field,
});
export type Listed = typeof Listed.Type;

// No other job owns a trail's target: a trail job's target is itself.
export const allIssues = (repo: string, id: string) =>
  Effect.gen(function* () {
    if (isTrail(id)) {
      return [];
    }
    const all = yield* bd(repo, "list", "--all", "--json", "--limit", "0", "--brief");
    if (!Array.isArray(all)) {
      return yield* fail("bd ownership lookup unavailable; no launch occurred");
    }
    return yield* Effect.forEach(
      all,
      decodeRecord(Listed, "bd list returned an issue bercail cannot read; no launch occurred"),
    );
  });

// The task an issue's metadata holds, and a field of it, as `?.` read them.
export const taskField = (issue: Listed, key: string) => at(at(issue.metadata, "bercail_task"), key);

// Issues closed with `bd supersede <it> --with <id>`: each hands its target to id.
export const supersededBy = (all: ReadonlyArray<Listed>, id: string) =>
  Effect.gen(function* () {
    const released = new Set<string>();
    for (const i of all) {
      if (i.id === id || i.status !== "closed" || i.dependencies === undefined || i.dependencies === null) {
        continue;
      }
      // A dependency list the old .some could not walk threw: no launch.
      const unreadable = fail(`bd lists dependencies of ${String(i.id)} bercail cannot read; no launch occurred`);
      if (!Array.isArray(i.dependencies)) {
        return yield* unreadable;
      }
      for (const d of i.dependencies) {
        if (d === null || d === undefined) {
          return yield* unreadable;
        }
        if (at(d, "type") === "supersedes" && at(d, "depends_on_id") === id) {
          if (i.id !== undefined) {
            released.add(i.id);
          }
          break;
        }
      }
    }
    return released;
  });

const PullRequest = Schema.Struct({
  headRefName: text,
  headRefOid: text,
  isCrossRepository: field,
});

export const prFacts = (repo: string, target: string) =>
  Effect.gen(function* () {
    const out = yield* run(
      yield* bin("gh"),
      ["pr", "view", target.slice(3), "--json", "headRefName,headRefOid,isCrossRepository"],
      repo,
    );
    return yield* Effect.flatMap(
      parseJson(out),
      decodeRecord(PullRequest, `gh pr view ${target.slice(3)} returned no pull request bercail can read`),
    );
  });
