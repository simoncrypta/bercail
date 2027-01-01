// A trail job as `bercail job show` and `bercail job list` print it.
import { Effect, Schema } from "effect";
import { decodeFields, decodeRecord, loose } from "../json.ts";
import { comments, readRecord, records } from "./records.ts";
import {
  blockedBy,
  Change,
  JobError,
  knowBlockers,
  ownTrail,
  repoTrails,
  trailNumber,
  trailWaits,
  waitingOn,
} from "./trails.ts";
import type { Trail } from "./trails.ts";

const field = Schema.optional(Schema.Unknown);
// What the text of show reads of a record and of a comment.
const RecordView = Schema.Struct({
  stack: loose(
    Schema.Struct({
      reason: field,
      parents: loose(
        Schema.Array(
          Schema.Struct({ trail: field, path: field, branch: field, head: field, desk: field, staged: field }),
        ),
      ),
    }),
  ),
});
const CommentView = Schema.Struct({ text: field, author: field, created_at: field });

// A trail's changes as show prints them. Entire leaves the list out when there
// are none; a list of another shape, or a change that is not an object, fails.
const changesOf = (trail: Trail, id: string) =>
  Effect.gen(function* () {
    if (!trail.changes) {
      return [];
    }
    if (!Array.isArray(trail.changes)) {
      return yield* new JobError({ message: `entire trail show for ${id} returned changes that are not a list` });
    }
    const read = decodeRecord(Change, `entire trail show for ${id} returned a change that is not an object`);
    return (yield* Effect.forEach(trail.changes, read)).map((c) => ({
      change: `${String(c.repository)}/${String(c.number)}`,
      branch: c.branch,
      base: c.base,
      status: c.status,
      url: c.url,
    }));
  });

// The trail as a job, in bd show's shape where they meet: id, title, status,
// priority, issue_type; and phase, url, body, changes, the record and the comments.
export const job = (repo: string, id: string) =>
  Effect.gen(function* () {
    const trail = yield* ownTrail(repo, id);
    const { numbers } = blockedBy(trail.body || "");
    return {
      id,
      title: trail.title || "",
      status: trail.status,
      phase: trail.phase,
      priority: trail.priority,
      issue_type: trail.type,
      // Entire's ID for the trail: the same number in another project is another trail.
      trail_id: trail.id,
      url: trail.url,
      body: trail.body || "",
      blocked_by: numbers.map((n) => `#${n}`),
      waiting_on: yield* trailWaits(repo, trail),
      changes: yield* changesOf(trail, id),
      record: yield* readRecord(repo, id),
      comments: yield* comments(repo, id),
    };
  });
type Job = Effect.Success<ReturnType<typeof job>>;

export const showText = (value: Job) =>
  Effect.gen(function* () {
    const changes = value.changes.map(
      (c) => `- change ${c.change}: ${String(c.branch)} into ${String(c.base)}, ${String(c.status)}`,
    );
    const read = decodeRecord(CommentView, `a comment on ${value.id} on this machine is not an object`);
    const notes = (yield* Effect.forEach(value.comments, read)).map(
      (c) => `--- ${String(c.author)} at ${String(c.created_at)}\n${String(c.text)}`,
    );
    // Read for display only: a parent it cannot read is not shown.
    const stack = (yield* decodeFields(RecordView, `the job record of ${value.id} cannot be read`)(value.record)).stack;
    // A parent that no longer blocks the child needs no worktree reference.
    const on = yield* Effect.filter(stack?.parents || [], (p) =>
      Effect.map(trailNumber(String(p.trail)), (n) => value.waiting_on.includes(`#${n}`)),
    );
    const deps = value.waiting_on.length
      ? [
          `blocked: waits on ${value.waiting_on.join(", ")}`,
          ...(on.length ? [`Parent worktrees at dispatch (${String(stack?.reason)}):`] : []),
          ...on.map(
            (p) =>
              `- ${String(p.trail)}: ${String(p.path)} · branch ${String(p.branch)}${p.head ? ` · head ${String(p.head)} at dispatch` : ""} · ${p.desk ? `desk ${String(p.desk)} live` : `${String(p.staged)} staged file${p.staged === 1 ? "" : "s"}, desk gone`}`,
          ),
        ]
      : value.blocked_by.length
        ? [`ready: ${value.blocked_by.join(", ")} closed or merged`]
        : [];
    return [
      `${value.id}: ${String(value.title)}`,
      [value.status, value.phase, value.issue_type, value.priority && `priority ${String(value.priority)}`, value.url]
        .filter(Boolean)
        .join(" · "),
      ...deps,
      "",
      value.body || "(no body)",
      ...(changes.length ? ["", "Changes:", ...changes] : []),
      "",
      notes.length
        ? `Comments on this machine (${notes.length}):`
        : `No comments on this machine yet. Add one with: bercail job comment ${value.id} <<'EOF'`,
      ...notes,
      "",
      `People's discussion on Entire: entire trail comment list --trail ${value.id.slice(6)}`,
    ].join("\n");
  });

// Complete trails still settle blockers, but the board need not look up their own.
export const listSnapshot = (repo: string, board?: { deadline: number | undefined }) =>
  Effect.gen(function* () {
    const mine = new Map((yield* records(repo)).map((r) => [r.id, r.record]));
    const { items, cut } = yield* repoTrails(repo, false, board?.deadline);
    const known = new Map<string, Trail>(items.map((t) => [String(t.number), t]));
    const open = items.filter((t) => t.status === "open" && (!board || t.phase !== "complete"));
    const blockersCut = yield* knowBlockers(repo, open, known, board?.deadline);
    const trails = open.map((t) => ({
      id: `trail:${String(t.number)}`,
      title: t.title || "",
      status: t.status,
      phase: t.phase,
      priority: t.priority,
      issue_type: t.type,
      waiting_on: waitingOn(t, known, blockersCut),
      record: mine.get(`trail:${String(t.number)}`) ?? null,
    }));
    return { trails, cut, blockersCut };
  });

export const list = (repo: string) => listSnapshot(repo).pipe(Effect.map(({ trails }) => trails));

export const listText = (trails: Effect.Success<ReturnType<typeof list>>) =>
  trails
    .map(
      (t) =>
        `${t.id}: ${String(t.title)} · ${String(t.phase)} · ${t.waiting_on.length ? `blocked by ${t.waiting_on.join(", ")}` : "ready"}` +
        (t.record ? " · dispatched" : ""),
    )
    .join("\n") || "no open trails";
