// Dispatch: start a task's first visible desk, or queue a follow-up into the
// original desk's session. The issue keeps who owns the task; the file queue
// carries the message to that Pi. Neither grants shipping authority.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Clock, Effect, Exit, Schema } from "effect";
import { entryAt, makeDirectory, remove } from "../files.ts";
import { at, decodeFields, includesIn, nullable } from "../json.ts";
import { isTrail } from "../jobs/trails.ts";
import { CommandError, step } from "../reasons.ts";
import { checkModel, create, Spawned, unstack } from "./create.ts";
import type { Answer } from "./create.ts";
import { decidedBefore } from "./decisions.ts";
import { closed, owned, partial, records, terminals } from "./history.ts";
import { DispatchError, DryRun, fail, git, lockHeld, mainOf, unknownOutcome } from "./host.ts";
import { allIssues, issue, logicalTarget, prFacts, reserve, save, supersededBy, taskField } from "./issue.ts";
import { checked, KINDS } from "./input.ts";
import { migrated, same, taskOf } from "./model.ts";
import type { Adoption, Request, Task } from "./model.ts";
import { claim, findOwner, live, startedOwner } from "./owner.ts";
import { delivered, queue, queued } from "./queue.ts";
import { retryCreation } from "./retry.ts";
import { adoptable, baseOf, blocked, hasBranch, stacked, told } from "./stack.ts";

// The session a creation's spawn started, and the desk it started.
const sessionOf = (result: unknown) =>
  Effect.map(
    decodeFields(
      Schema.Struct({ session: nullable(Schema.String) }),
      "the task's creation result cannot be read; inspect it, no transfer to a replacement",
    )(result),
    (r) => r.session,
  );
const spawnedOf = decodeFields(Spawned, "handoff-spawn's answer cannot be read");

// Checked as given: a list holding "bstack" is no stage.
const STAGES = new Set<unknown>(["bstack", "autopilot"]);

export const dispatch = (json: unknown) =>
  Effect.gen(function* () {
    const dry = yield* DryRun;
    const { raw, input } = yield* checked(json);
    const repo = yield* mainOf(input.repo);
    const common = yield* git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const lock = join(common, "bercail-task.lock");
    // A dry run takes no lock, so it never makes a real dispatch wait. Any entry
    // there, a dangling link too, refuses it as it makes mkdir fail.
    let held = dry && (yield* entryAt(lock));
    if (!dry) {
      held = yield* makeDirectory(lock, { mode: 0o700 }).pipe(
        Effect.as(held),
        Effect.orElseSucceed(() => true),
      );
    }
    if (held) {
      return yield* lockHeld(lock);
    }
    // A dispatch stopped by a signal leaves the lock, as a killed one did: what
    // it had started is for a person to inspect. A bd call that ran out of
    // time may still have written this request; one with no id writes nothing.
    return yield* locked(repo, common, raw, input).pipe(
      Effect.mapError((error) =>
        error instanceof DispatchError && error.timedOut && input.requestId
          ? unknownOutcome(error.message, input.requestId)
          : error,
      ),
      Effect.onExit((exit) =>
        dry || Exit.hasInterrupts(exit) ? Effect.void : Effect.ignore(remove(lock, { recursive: true })),
      ),
    );
  });

const locked = (
  repo: string,
  common: string,
  raw: Effect.Success<ReturnType<typeof checked>>["raw"],
  input: Effect.Success<ReturnType<typeof checked>>["input"],
) =>
  Effect.gen(function* () {
    const dry = yield* DryRun;
    // An issue that is not text is none bd knows (bd show of its text answers
    // another id); the old check compared it as given.
    if (typeof raw.issue !== "string") {
      return yield* fail(`bd does not know ${String(raw.issue)} in ${repo}`);
    }
    const value = yield* issue(repo, input.issue, input.successor);
    let task: Task | undefined = yield* migrated(yield* taskOf(value.task, value.id));
    const target = yield* logicalTarget(raw.target || (isTrail(value.id) ? value.id : ""));
    if (isTrail(value.id) !== isTrail(target) || (isTrail(target) && target !== value.id)) {
      return yield* fail(`a trail job's target is its own trail: dispatch ${value.id} with target ${value.id}`);
    }
    if (/^https:/i.test(input.target ?? "")) {
      const slug = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(input.target ?? "")?.[1]?.toLowerCase();
      const remote = (yield* git(repo, "remote", "get-url", "origin")).replace(/\.git$/, "");
      const origin = /github\.com[:/]([^/]+\/[^/]+)$/.exec(remote)?.[1]?.toLowerCase();
      if (!slug || origin !== slug) {
        return yield* fail("PR URL belongs to another repository; ownership cannot be inferred from its number");
      }
    }
    if (raw.requestId === undefined) {
      return yield* fail("requestId is required; reuse it after an uncertain response, never mint a retry");
    }
    if (
      typeof raw.requestId !== "string" ||
      raw.requestId.length > 100 ||
      !/^([A-Za-z0-9][A-Za-z0-9._-]*|Q[1-9]\d*@[1-9]\d*)$/.test(raw.requestId)
    ) {
      return yield* fail(
        "malformed requestId (max 100 characters): use a bare card token like Q1167@1 or an ID like Q1167-1-trail-254 (ASCII letters and digits, plus ._- after the first character)",
      );
    }
    if (!STAGES.has(raw.stage || "bstack") || typeof raw.message !== "string" || !raw.message.trim()) {
      return yield* fail("dispatch needs a work message, and stage bstack or autopilot");
    }
    const asked = raw.adoptReason !== undefined;
    if (asked && (typeof raw.adoptReason !== "string" || !raw.adoptReason.trim() || raw.forkReason)) {
      return yield* fail(
        "adoptReason must say why a new desk takes over the gone owner's checkout (and cannot go with forkReason)",
      );
    }
    if (task && task.repo !== repo) {
      return yield* fail("issue belongs to another repository; no transfer");
    }
    if (task && task.target !== target && !task.aliases?.includes(target)) {
      if (task.target !== `task:${value.id}` || !target.startsWith("pr:") || !task.owner) {
        return yield* new CommandError({
          reason: "target_owned",
          message: "issue already owns another logical target; use a separate issue with an explicit forkReason",
          data: { owner: value.id, target: task.target },
        });
      }
      const pr = yield* prFacts(repo, target);
      if (pr.isCrossRepository || pr.headRefName !== task.owner.branch) {
        return yield* fail("new PR is not bound to the original owner's branch; no target or session transfer");
      }
      task.aliases = [...(task.aliases || []), task.target];
      task.target = target;
    }
    const all = yield* allIssues(repo, value.id);
    const released = yield* supersededBy(all, value.id);
    const recorded = yield* records(repo);
    // A superseded issue gives up its target once none of its desks is live.
    if (released.size) {
      const desks = new Set(
        [
          ...recorded.filter((r) => released.has(r.issue ?? "")).map((r) => r.desk),
          ...all.filter((i) => released.has(i.id ?? "")).map((i) => at(taskField(i, "owner"), "desk")),
        ].filter(Boolean),
      );
      const still = (yield* live(repo)).find(
        (t) => released.has(t.labels?.["bercail.issue"] ?? "") || desks.has(t.address),
      );
      if (still) {
        return yield* fail(
          `superseded issue ${still.labels?.["bercail.issue"] || [...released].join(", ")} still has live desk ${String(still.address)}; close it before its target moves`,
        );
      }
    }
    const history = recorded.filter((r) => !released.has(r.issue ?? "") && !r.retired);
    // The job's handoffs whose checkouts bercail cleanup retired.
    const gone = owned(
      recorded.filter((r) => r.retired && !released.has(r.issue ?? "")),
      value.id,
      target,
      !!(task?.forkReason || input.forkReason),
    );
    // A branch one of them had, kept here: a new desk checks it out as it is.
    // A PR's own branch starts at origin's head instead.
    const kept = (branch: string) =>
      !target.startsWith("pr:") && gone.some((r) => r.branch === branch)
        ? hasBranch(repo, branch)
        : Effect.succeed(false);
    if (target.startsWith("pr:") && history.some((r) => (!r.target || r.target.startsWith("task:")) && r.branch)) {
      const pr = yield* prFacts(repo, target);
      if (!pr.headRefName || pr.isCrossRepository) {
        return yield* fail("legacy PR ownership UNKNOWN; cannot infer absence or start a new desk");
      }
      for (const r of history) {
        if ((!r.target || r.target.startsWith("task:")) && r.branch === pr.headRefName) {
          r.target = target;
        }
      }
    }
    const followUp = {
      ...(input.kind ? { kind: input.kind } : undefined),
      ...(input.successor ? { successor: input.successor } : undefined),
    };
    const request: Request = {
      id: raw.requestId,
      payload: createHash("sha256")
        .update(
          JSON.stringify({
            repo,
            issue: value.id,
            target,
            stage: raw.stage || "bstack",
            message: raw.message,
            branch: raw.branch || "",
            forkReason: raw.forkReason || "",
            adoptReason: raw.adoptReason || "",
            // Only when set, so the payloads recorded before model existed still match.
            ...(raw.model ? { model: raw.model } : undefined),
            ...(raw.stackedOn ? { stackedOn: raw.stackedOn, stackReason: raw.stackReason } : undefined),
            ...followUp,
          }),
        )
        .digest("hex"),
      stage: input.stage,
      message: raw.message,
      ...followUp,
    };
    const aliases = yield* Effect.filter(all, (i) =>
      i.id !== value.id && !released.has(i.id ?? "") && taskField(i, "repo") === repo
        ? taskField(i, "target") === target
          ? Effect.succeed(true)
          : Effect.map(
              includesIn(
                taskField(i, "aliases"),
                target,
                `${String(i.id)}'s task has aliases bercail cannot read; no launch occurred`,
              ),
              Boolean,
            )
        : Effect.succeed(false),
    );
    const other = history.filter((r) => r.issue !== value.id && r.target === target);
    if ((aliases.length || other.length) && !input.forkReason) {
      const owner = aliases[0]?.id || other[0]?.issue;
      return yield* new CommandError({
        reason: "target_owned",
        message: `logical target already owned by ${String(owner)}; continue that issue, close it with bd supersede ${String(owner)} --with ${value.id}, or use an explicit forkReason on a separate exploration issue`,
        next: [step(["bd", "show", String(owner)], "to continue that issue")],
        data: { owner: String(owner), target },
      });
    }
    // A retry of a follow-up: it was queued once, and is never sent again.
    const sent = yield* queued(repo, value.id, request);
    if (sent) {
      // The request as the file holds it; a v0.17 file's payload was hashed another way.
      const stored = sent.file.request;
      const payload = sent.file.v === 2 ? at(stored, "payload") : "";
      if (!same({ payload, stage: at(stored, "stage"), message: at(stored, "message") }, request, input)) {
        return yield* fail("requestId payload changed; this is not a retry");
      }
      const adopted = task?.adoptions?.find((a) => a.request === input.requestId);
      const answer: Answer = {
        status: "queued",
        owner: sent.file.owner,
        path: sent.path,
        delivery: sent.file.delivery,
        authority: false,
        retry: true,
        ...(adopted ? told(adopted, String(sent.desk)) : undefined),
      };
      return answer;
    }
    if (task?.retired?.includes(input.requestId)) {
      return yield* fail(
        `request ${input.requestId} is retired: it was for a desk whose checkout was adopted or retired by cleanup, or is v0.17 work with no queue file. Dispatch it again with a new requestId`,
      );
    }
    if (
      task?.pending &&
      Object.hasOwn(task.pending, input.requestId) &&
      task.pending[input.requestId] !== request.payload
    ) {
      return yield* fail("requestId payload changed; this is not a retry");
    }
    const prior = task?.creation?.id === input.requestId ? task.creation : undefined;
    if (task && prior) {
      return yield* retryCreation({ repo, value, task, prior, target, history, input, request, released, kept });
    }
    const fork = !!(task?.forkReason || input.forkReason);
    const before = owned(history, value.id, target, fork);
    // The desk a started creation names, unless cleanup retired its checkout since
    // (its handoff is retired, and no later one is live): a restart replaces that one.
    const created = task?.owner ? undefined : yield* startedOwner(task?.creation, task?.branch ?? "");
    const its = (r: { desk?: string | null }) => r.desk === created?.desk;
    const fromCreation = gone.some(its) && !before.some(its) ? undefined : created;
    const verified = yield* findOwner(repo, value.id, target, task?.owner ?? fromCreation, fork, history);
    const owner = verified?.owner ?? null;
    if (input.successor && !owner) {
      return yield* fail(`${value.id} has no live desk; dispatch ${input.successor} directly instead`);
    }
    // No live owner, and the records name the desk a spawn started: it is gone,
    // so a new desk adopts its checkout. A failed spawn's record may name a desk
    // it found there but never started; older records have no flags.
    const started = before.some((r) => r.desk && r.ok !== false && r.agent_started !== false);
    const unsettled = ["creating", "unknown"].includes(task?.creation?.status || "");
    // Each desk the job had went with a checkout bercail cleanup retired: it
    // starts again in a new worktree, of its kept branch or the one Shep names.
    const restart =
      !owner &&
      !asked &&
      !unsettled &&
      !before.length &&
      gone.length > 0 &&
      (!task?.owner ||
        gone.some((r) => r.desk === task?.owner?.desk || task?.owner?.resumed_from?.includes(r.desk ?? "")));
    const adopting = !owner && !restart && (asked || !!task?.owner || started);
    if (!owner && !adopting && before.length) {
      const message = `original owner missing/stale; inspect the recorded checkout/space, no replacement was started${unsettled ? `. Its creation is UNKNOWN: retry request ${String(task?.creation?.id)}` : ""}`;
      return yield* unsettled ? unknownOutcome(message, task?.creation?.id) : fail(message);
    }
    if (owner && input.model) {
      return yield* fail(
        `desk ${owner.desk} is live, and a follow-up runs on its model; switch it with bercail desk model ${owner.desk} ${input.model}, then dispatch without model`,
      );
    }
    if (asked && owner) {
      return yield* fail(
        `live original owner ${owner.desk}; continue it with a normal dispatch, adoption is only for a gone owner`,
      );
    }
    // A bound owner, or a started creation's desk, may since run another session
    // (findOwner held it to that desk and warned). Any other creation pins its session.
    const createdSession = yield* sessionOf(task?.creation?.result);
    if (owner && !task?.owner && !fromCreation && createdSession && owner.session !== createdSession) {
      return yield* fail("original startup session changed; no transfer to a replacement");
    }
    if (!restart && raw.branch && (owner || task) && raw.branch !== (owner?.branch || task?.branch)) {
      return yield* fail(
        "branch differs from original task; continue the original checkout or fork to a separate issue with a reason",
      );
    }
    // A spawn that ended partial settles its creation once its space is closed: adoption may take its checkout.
    const ended = adopting && task?.creation?.status === "unknown" ? partial(before, value.id) : null;
    if (ended) {
      yield* closed(repo, ended);
    }
    if (task && !owner && !restart && (!adopting || (unsettled && !ended))) {
      const message = `creation outcome UNKNOWN; retry its own requestId${task.creation ? ` (${task.creation.id})` : ""} to finish a partial creation, or inspect the worktree/space facts; do not launch another`;
      return yield* task.creation ? unknownOutcome(message, task.creation.id) : fail(message);
    }
    const adoption = adopting ? yield* adoptable(repo, value.id, target, task, history, raw.branch) : null;
    if (input.stackedOn && (owner || adoption)) {
      return yield* fail(
        `stackedOn starts a new desk, and ${value.id} has ${owner ? `live desk ${owner.desk}` : `its gone desk's checkout ${String(adoption?.path)}, which a new desk adopts`}; dispatch without stackedOn`,
      );
    }
    // A follow-up saved as pending before dispatch took a kind is retried as it was sent.
    if (owner && !input.kind && !(task?.pending && Object.hasOwn(task.pending, request.id))) {
      return yield* fail(
        `desk ${owner.desk} is live, so this is a follow-up: add kind, one of ${KINDS.join(", ")}, for why you send it`,
      );
    }
    // A new desk waits for the trails a "Blocked by:" line names, unless it is
    // stacked on them; a live or adopted one goes on.
    const stack = owner || adoption ? undefined : yield* stacked(repo, value, input, history);
    if (!task) {
      task = { v: 2, repo, target, owner, branch: owner?.branch || adoption?.branch || input.branch || "" };
      if (input.forkReason) {
        task.forkReason = input.forkReason;
      }
    }
    if (restart) {
      // A desk of a retired checkout still live (ended by hand, or --gone too soon) is not gone.
      const desks = new Set(gone.map((r) => r.desk).filter(Boolean));
      const up = (yield* terminals(repo)).filter((t) => t.state === "live" && desks.has(t.address));
      if (up.length) {
        return yield* fail(
          `desk ${up.map((t) => String(t.address)).join(", ")} of a retired checkout is still live; end it or continue it, no launch occurred`,
        );
      }
      // The gone desks' requests never reach the new one.
      if (task.pending && Object.hasOwn(task.pending, request.id)) {
        return yield* fail(
          `request ${request.id} was for desk ${String(task.owner?.desk)}, gone with its retired checkout; dispatch the work again with a new requestId`,
        );
      }
      task.retired = [
        ...(task.retired || []),
        ...(task.creation ? [task.creation.id] : []),
        ...Object.keys(task.pending || {}),
      ];
      delete task.pending;
      const branches = [...new Set(gone.flatMap((r) => (r.branch ? [r.branch] : [])))];
      task.branch = input.branch || task.branch || (branches.length === 1 ? branches[0] : "");
    }
    if (!owner && !task.branch) {
      return yield* fail("no existing owner; pass branch explicitly for a new visible desk");
    }
    // A new desk on a PR's own branch starts at its fetched head; the branch is never cut again.
    let existing = false;
    if (!owner && !adoption && target.startsWith("pr:")) {
      const pr = yield* prFacts(repo, target);
      existing = !pr.isCrossRepository && pr.headRefName === task.branch;
    }
    const base = yield* baseOf(repo, stack);
    if (base && (existing || (yield* hasBranch(repo, task.branch)))) {
      return yield* fail(
        `stackedOn cuts a new branch from ${base.branch}, and ${task.branch} is already cut (${existing ? `the head of ${target}` : "a branch in this repo"}); dispatch without stackedOn, or pass a new branch`,
      );
    }
    if (!owner && request.stage === "autopilot" && !(adoption ? target.startsWith("pr:") : existing)) {
      return yield* fail(
        "stage autopilot starts a desk only on an open PR's own branch: target pr:N, with branch set to that PR's head branch",
      );
    }
    let record: Adoption | undefined;
    // The gone owner's, before task.owner moves on: the new desk reads its tail first.
    const adoptSession = adoption ? task.owner?.session_file : undefined;
    if (adoption) {
      const desks = adoption.from.map((r) => r.desk);
      const goneDesks = desks.length > 1 ? `desks ${desks.join(", ")} are gone` : `desk ${desks[0]} is gone`;
      record = {
        request: request.id,
        reason: asked ? (input.adoptReason ?? "").trim() : goneDesks,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        ...adoption,
      };
      // The gone owner's follow-ups stay queued to its desk: none moves to the new session.
      task.branch = adoption.branch;
      task.adoptions = [...(task.adoptions || []), record];
      task.retired = [
        ...(task.retired || []),
        ...(task.creation ? [task.creation.id] : []),
        ...Object.keys(task.pending || {}),
      ];
      delete task.pending;
    }
    task.owner = owner;
    if (verified) {
      const { owner, checkoutBranch, warning, unclaimed } = verified;
      if (unclaimed) {
        yield* claim(repo, unclaimed, value.id);
      }
      // A desk that came up for an UNKNOWN creation settles its stack too.
      const lost = unsettled ? yield* unstack(task, owner.cwd, owner.desk) : undefined;
      // Reopen before delivery, so the job is on the board while the desk works.
      task.pending = { ...task.pending, [request.id]: request.payload };
      yield* save(repo, value, task);
      const path = yield* queue(repo, value.id, owner, checkoutBranch, request);
      const { [request.id]: _sent, ...pending } = task.pending;
      task.pending = pending;
      if (!Object.keys(task.pending).length) {
        delete task.pending;
      }
      yield* save(repo, value, task, false); // The issue may be closed meanwhile: leave its status.
      const warnings = [warning, lost?.warning].filter(Boolean);
      const answer: Answer = {
        ...delivered(path),
        owner,
        authority: false,
        ...(warnings.length ? { warning: warnings.join(" ") } : undefined),
      };
      return answer;
    }
    if (input.model) {
      yield* checkModel(repo, input.model);
    }
    if (!adoption) {
      task.stack = stack;
    }
    task.creation = {
      ...request,
      ...(input.model ? { model: input.model } : undefined),
      status: "creating",
      next: "Inspect visible creation result",
    };
    const decided = adoption || restart ? undefined : yield* decidedBefore(common, value, all);
    yield* reserve(repo, value, task);
    const done = yield* create(repo, value, task, {
      existing: existing || (restart && (yield* kept(task.branch))),
      reuse: false,
      released,
      adoption,
      settles: !!ended,
      forkReason: input.forkReason,
      adoptReason: record?.reason,
      adoptSession,
    });
    if (!record) {
      return decided ? { ...done, warning: [done.warning, decided].filter(Boolean).join(" ") } : done;
    }
    // An adoption goes on with the gone desk's work, blocked or not; the person hears what it waits on.
    const adopted = told(record, dry ? "(new)" : String((yield* spawnedOf(done.creation)).desk));
    if (value.waiting?.length) {
      adopted.warning += ` ${blocked(value)}.`;
    }
    if (typeof done.warning === "string") {
      adopted.warning += ` ${done.warning}`;
    }
    const answer: Answer = { ...done, ...adopted };
    return answer;
  });
