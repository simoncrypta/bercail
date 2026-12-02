// A retry of the request that made the task's latest creation: it finishes an
// UNKNOWN creation, binds the desk it started, and queues its message there.
import { Effect, Schema } from "effect";
import { realPath } from "../files.ts";
import type { Env, Proc } from "../platform/capabilities.ts";
import { decodeFields, loose, messageOf } from "../json.ts";
import { isTrail } from "../jobs/trails.ts";
import { create, leftover, unstack } from "./create.ts";
import type { Answer } from "./create.ts";
import { partial } from "./history.ts";
import type { Handoff } from "./history.ts";
import { fail } from "./host.ts";
import { prFacts, reserve, save } from "./issue.ts";
import type { Job } from "./issue.ts";
import { same } from "./model.ts";
import type { Creation, Owner, Request, Task } from "./model.ts";
import { findOwner } from "./owner.ts";
import { delivered, queue } from "./queue.ts";
import { holds, stacked, told, worktreeOf } from "./stack.ts";
import type { Input } from "./stack.ts";

const text = loose(Schema.String);
const Created = Schema.Struct({ path: text, space: text, desk: text, session: text });

// What dispatch knows by the time it finds the request is its creation's.
export interface Retry {
  readonly repo: string;
  readonly value: Job;
  readonly task: Task;
  readonly prior: Creation;
  readonly target: string;
  readonly history: ReadonlyArray<Handoff>;
  readonly input: Input;
  readonly request: Request;
  readonly released: ReadonlySet<string>;
  readonly kept: (branch: string) => Effect.Effect<boolean, never, Proc | Env>;
}

export const retryCreation = ({ repo, value, task, prior, target, history, input, request, released, kept }: Retry) =>
  Effect.gen(function* () {
    let lost: { warning: string } | undefined;
    if (!same(prior, request, input)) {
      return yield* fail("requestId payload changed; this is not a retry");
    }
    // The spawn of an UNKNOWN creation has ended. When it ended partial and
    // its desk came up after all, bind that desk. When it left no desk,
    // finish it in its clean worktree, or start it again.
    if (prior.status === "unknown" && !task.owner && !task.adoptions?.some((a) => a.request === prior.id)) {
      const pr = target.startsWith("pr:") ? yield* prFacts(repo, target) : null;
      const existing = !!pr && !pr.isCrossRepository && pr.headRefName === task.branch;
      const finding = Effect.gen(function* () {
        let path: string | null = null;
        let late: Owner | null = null;
        // A late desk binds only as the session and space the partial line pinned, in its checkout (findOwner).
        const lines = partial(history, value.id);
        if (lines) {
          late = (yield* findOwner(repo, value.id, target, null, !!task.forkReason, history))?.owner ?? null;
        }
        const pinned = lines?.at(-1);
        if (late && (pinned?.session !== late.session || pinned.space !== late.space)) {
          return yield* fail(`desk ${late.desk} is not the session and space the partial creation pinned; inspect it`);
        }
        if (!late) {
          // An autopilot desk starts only on the PR's own branch, on a retry too.
          if (prior.stage === "autopilot" && !existing) {
            return yield* fail(
              `stage autopilot starts a desk only on ${target}'s own branch, and ${task.branch} is not it`,
            );
          }
          // A beads child's branch, once cut, keeps the parent it was cut from.
          const cut = !isTrail(value.id) && !!task.stack && !!(yield* worktreeOf(repo, task.branch));
          const stack = cut ? task.stack : yield* stacked(repo, value, input, history, true);
          if (stack) {
            task.stack = stack;
          }
          path = yield* leftover(repo, value.id, task.branch, history, existing ? (pr?.headRefOid ?? "") : "");
          const parent = cut ? task.stack?.parents[0] : undefined;
          if (parent && !(yield* holds(path ?? "", parent.head ?? ""))) {
            return yield* fail(
              `${String(path)} does not hold ${String(parent.task)}'s head ${String(parent.head)}, which its branch was to be cut from; inspect it`,
            );
          }
        }
        return { path, late };
      });
      const found = yield* finding.pipe(Effect.result);
      if (found._tag === "Failure") {
        const answer: Answer = {
          status: prior.status,
          owner: null,
          authority: false,
          retry: true,
          next: `Not finished: ${messageOf(found.failure)}`,
        };
        return answer;
      }
      const { path, late } = found.success;
      if (!late) {
        prior.status = "creating";
        prior.next = path
          ? `Finishing the partial creation in ${path}`
          : "Starting the creation again: the last one left no worktree";
        yield* reserve(repo, value, task);
        const done = yield* create(repo, value, task, {
          existing: existing || (!path && (yield* kept(task.branch))),
          reuse: !!path,
          released,
          adoption: null,
          forkReason: task.forkReason,
        });
        const answer: Answer = { ...done, retry: true };
        return answer;
      }
      prior.status = "started";
      prior.next = `Desk ${late.desk} came up after its spawn ended partial; dispatch follow-ups to it as new requests`;
      prior.result = {
        path: late.cwd,
        branch: late.branch,
        space: late.space,
        desk: late.desk,
        session: late.session,
      };
      delete prior.reason;
      task.owner = late;
      lost = yield* unstack(task, late.cwd, late.desk);
      yield* save(repo, value, task);
    }
    // Once the desk started, its own session gets the creation's message.
    if (prior.status === "started" && !task.owner) {
      const created = yield* decodeFields(
        Created,
        "original startup/session not ready or changed; do not replace it",
      )(prior.result);
      const original = (yield* findOwner(repo, value.id, target, null, !!task.forkReason, history))?.owner;
      if (
        !original ||
        original.desk !== created.desk ||
        original.space !== created.space ||
        original.session !== created.session ||
        original.cwd !== (yield* realPath(created.path ?? ""))
      ) {
        return yield* fail("original startup/session not ready or changed; do not replace it");
      }
      task.owner = original;
      yield* save(repo, value, task);
    }
    if (prior.status === "started" && task.owner) {
      const verified = yield* findOwner(repo, value.id, target, task.owner, !!task.forkReason, history);
      if (!verified) {
        return yield* fail(
          `original owner ${task.owner.desk} is gone; this request was for it. Dispatch the work with a new requestId, which adopts its checkout`,
        );
      }
      const { owner: original, checkoutBranch } = verified;
      if (original.pid !== task.owner.pid || original.start_ticks !== task.owner.start_ticks) {
        task.owner = original;
        yield* save(repo, value, task, false);
      }
      const path = yield* queue(repo, value.id, original, checkoutBranch, request);
      // A retry of an adoption tells the person again, in case the first answer was lost.
      const adopted = task.adoptions?.find((a) => a.request === prior.id);
      const answer: Answer = {
        ...delivered(path),
        owner: original,
        authority: false,
        retry: true,
        ...(adopted ? told(adopted, original.desk) : undefined),
        ...lost,
      };
      return answer;
    }
    const answer: Answer = { status: prior.status, owner: task.owner, next: prior.next, authority: false, retry: true };
    return answer;
  });
