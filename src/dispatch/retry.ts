// A retry of the request that made the task's latest creation: it finishes an
// UNKNOWN creation, binds the desk it started, and queues its message there.
import { Clock, Effect } from "effect";
import type { Env, Proc } from "../platform/capabilities.ts";
import { messageOf } from "../json.ts";
import { isTrail } from "../jobs/trails.ts";
import { create, leftover, unstack } from "./create.ts";
import type { Answer } from "./create.ts";
import { partial } from "./history.ts";
import type { Handoff } from "./history.ts";
import { DispatchError, fail } from "./host.ts";
import { prFacts, save } from "./issue.ts";
import type { Job } from "./issue.ts";
import { same } from "./model.ts";
import type { Creation, Owner, Request, Task } from "./model.ts";
import { claim, findOwner, startedOwner } from "./owner.ts";
import { delivered, queue } from "./queue.ts";
import { holds, stacked, told, worktreeOf } from "./stack.ts";
import type { Input } from "./stack.ts";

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

// How long after its handoff a desk may still be starting. Pi takes seconds; a
// session file missing for longer is lost, and dispatch refuses it.
const STARTING_MS = 5 * 60_000;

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
    // Once the desk started, its own session gets the creation's message: the
    // desk a follow-up bound, or else the one the creation names.
    const interrupted = prior.status === "creating";
    if (prior.status === "started" || interrupted) {
      const inspect = `Interrupted creation of ${value.id}: inspect handoffs.jsonl and the live desk before retrying ${request.id}; do not launch another`;
      const binding = !task.owner;
      const bound = task.owner ?? (yield* startedOwner(prior, task.branch));
      const at = history.findLast((r) => r.desk === bound?.desk && r.session === bound?.session)?.at ?? "";
      const recent = (yield* Clock.currentTimeMillis) - Date.parse(at) < STARTING_MS;
      const canVerify = bound || interrupted;
      const verified = canVerify
        ? yield* findOwner(repo, value.id, target, bound, !!task.forkReason, history).pipe(
            Effect.mapError((error) =>
              interrupted ? new DispatchError({ message: `${inspect}: ${messageOf(error)}` }) : error,
            ),
            // A desk a follow-up bound had written all of it.
            Effect.catchIf(
              (error) => binding && recent && error instanceof DispatchError && !!error.starting,
              () => Effect.succeed("starting" as const),
            ),
          )
        : null;
      if (verified === "starting") {
        const answer: Answer = {
          status: prior.status,
          creation: prior.result,
          authority: false,
          retry: true,
          ready: false,
          next: `desk ${String(bound?.desk)}'s Pi is still starting, and nothing was queued; retry this requestId once it is up (--wait-ready waits for it)`,
        };
        return answer;
      }
      // Without a saved spawn result, a later session or a resumed desk is not proof.
      // findOwner checked the handoff's checkout against the live Pi and its session file.
      if (interrupted) {
        const line = history.findLast((r) => r.issue === value.id);
        const adoption = task.adoptions?.find((a) => a.request === prior.id);
        if (
          !verified ||
          !prior.payload ||
          line?.ok !== true ||
          line.agent_started !== true ||
          line.retirementTied ||
          (line.repo && line.repo !== repo) ||
          line.target !== target ||
          line.adoptReason !== adoption?.reason ||
          line.branch !== task.branch ||
          verified.checkoutBranch !== task.branch ||
          line.space !== verified.owner.space ||
          line.desk !== verified.owner.desk ||
          line.session !== verified.owner.session
        ) {
          return yield* fail(inspect);
        }
        const { desk, space, session, cwd, branch } = verified.owner;
        prior.status = "started";
        prior.next = `Desk ${desk} started; dispatch follow-ups to it as new requests`;
        prior.result = { desk, space, session, path: cwd, branch };
        lost = yield* unstack(task, cwd, desk);
      }
      if (!verified) {
        return yield* fail(
          task.owner
            ? `original owner ${task.owner.desk} is gone; this request was for it. Dispatch the work with a new requestId, which adopts its checkout`
            : "original startup/session not ready or changed; do not replace it",
        );
      }
      const { owner: original, checkoutBranch, warning, unclaimed } = verified;
      if (unclaimed) {
        yield* claim(repo, unclaimed, value.id);
      }
      const moved = ["pid", "start_ticks", "session", "session_file"] as const;
      if (interrupted || binding || moved.some((key) => original[key] !== task.owner?.[key])) {
        task.owner = original;
        yield* save(repo, value, task, binding);
      }
      const path = yield* queue(repo, value.id, original, checkoutBranch, request);
      // A retry of an adoption tells the person again, in case the first answer was lost.
      const adopted = task.adoptions?.find((a) => a.request === prior.id);
      const adoption = adopted ? told(adopted, original.desk) : undefined;
      const warnings = [warning, adoption?.warning, lost?.warning].filter(Boolean);
      const answer: Answer = {
        ...delivered(path),
        owner: original,
        authority: false,
        retry: true,
        ...adoption,
        ...(warnings.length ? { warning: warnings.join(" ") } : undefined),
      };
      return answer;
    }
    const answer: Answer = { status: prior.status, owner: task.owner, next: prior.next, authority: false, retry: true };
    return answer;
  });
