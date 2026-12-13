// A gone desk's checkout a new desk adopts, and the parents' work a new desk
// is stacked on.
import { Effect } from "effect";
import { exists, realPath } from "../files.ts";
import { messageOf } from "../json.ts";
import { readRecord } from "../jobs/records.ts";
import { isTrail, ownTrail } from "../jobs/trails.ts";
import { owned } from "./history.ts";
import type { Handoff } from "./history.ts";
import { DispatchError, fail, git, mainOf } from "./host.ts";
import { issue, prFacts } from "./issue.ts";
import type { Job } from "./issue.ts";
import { migrated, taskOf } from "./model.ts";
import type { Adoption, Parent, Stack, Task } from "./model.ts";
import { findOwner, live } from "./owner.ts";

// What dispatch was asked, once its checks passed.
export interface Input {
  readonly repo: string;
  readonly issue: string;
  readonly target?: string;
  readonly requestId: string;
  readonly stage: string;
  readonly message: string;
  readonly branch?: string;
  readonly forkReason?: string;
  readonly adoptReason?: string;
  readonly model?: string;
  readonly stackedOn?: ReadonlyArray<string>;
  readonly stackReason?: string;
  readonly kind?: string;
  readonly successor?: string;
}

// Whether branch is a local branch of repo.
export const hasBranch = (repo: string, branch: string) =>
  git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

// Whether commit is in the history of the checkout at path, or of tip.
export const holds = (path: string, commit: string, tip = "HEAD") =>
  git(path, "merge-base", "--is-ancestor", commit, tip).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

// The checkout of branch, as git lists it (its folder may be gone), or null.
export const worktreeOf = (repo: string, branch: string) =>
  Effect.gen(function* () {
    let path: string | null = null;
    for (const line of (yield* git(repo, "worktree", "list", "--porcelain")).split("\n")) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length);
      } else if (line === `branch refs/heads/${branch}` && path) {
        return (yield* exists(path)) ? yield* realPath(path) : path;
      }
    }
    return null;
  });

export function blocked(value: Job): string {
  const waiting = value.waiting ?? [];
  const why = `${value.id} is blocked by ${waiting.join(", ")}`;
  return waiting.every((w) => /^#\d+$/.test(w))
    ? `${why}; dispatch it once they are closed or merged, or name the open parents in stackedOn with a stackReason to start on their work`
    : `${why}; check the Blocked by line before dispatching`;
}

// A desk a record names: the task's owner, or a handoff.
interface Recorded {
  readonly path: string;
  readonly branch?: string | null;
  readonly desk?: string | null;
  readonly session?: string | null;
  readonly space?: string | null;
}

// The gone owner's one checkout, checked before anything is recorded. A live
// desk there, or two recorded checkouts, stops it: adoption replaces nothing.
export const adoptable = (
  repo: string,
  id: string,
  target: string,
  task: Task | undefined,
  history: ReadonlyArray<Handoff>,
  // As the request gave it: a branch that is not text matches no recorded one.
  inputBranch: unknown,
) =>
  Effect.gen(function* () {
    const gone: Array<Recorded> = [
      ...(task?.owner ? [{ ...task.owner, path: task.owner.cwd }] : []),
      ...owned(history, id, target, !!task?.forkReason).flatMap((r) => (r.path ? [{ ...r, path: r.path }] : [])),
    ];
    if (!gone.length) {
      return yield* fail("nothing recorded to adopt; adoption is only for a recorded owner that is gone");
    }
    const paths = [
      ...new Set(
        yield* Effect.forEach(gone, (r) =>
          Effect.flatMap(exists(r.path), (here) => (here ? realPath(r.path) : Effect.succeed(r.path))),
        ),
      ),
    ];
    const branches = [...new Set<unknown>([...gone.map((r) => r.branch), task?.branch, inputBranch].filter(Boolean))];
    if (paths.length > 1 || branches.length > 1) {
      return yield* fail(
        `ambiguous recorded checkouts (${[...paths, ...branches.map(String)].join(", ")}); reconcile them, no adoption`,
      );
    }
    const [path] = paths;
    const branch = branches[0];
    if (!branch) {
      return yield* fail(`no branch recorded for ${path}; inspect it, no adoption`);
    }
    if (path === repo) {
      return yield* fail("the recorded checkout is the main checkout; adoption takes only a branch worktree");
    }
    if (!(yield* exists(path))) {
      return yield* fail(`recorded checkout ${path} is gone; adoption continues a checkout, it never creates one`);
    }
    // A branch that is not text is never git's answer.
    if (
      (yield* mainOf(path)) !== repo ||
      (yield* git(path, "branch", "--show-current")) !== branch ||
      typeof branch !== "string"
    ) {
      return yield* fail(`${path} is no longer ${String(branch)} in this repo; inspect it, no adoption`);
    }
    const occupant = yield* Effect.findFirst(yield* live(repo), (t) =>
      Effect.map(realPath(t.cwd ?? ""), (cwd) => cwd === path),
    );
    if (occupant._tag === "Some") {
      return yield* fail(
        `checkout ${path} has live desk ${String(occupant.value.address)}; adoption never replaces a live desk: close it, or continue its own task`,
      );
    }
    if (target.startsWith("pr:")) {
      const pr = yield* prFacts(repo, target);
      if (pr.isCrossRepository || pr.headRefName !== branch) {
        return yield* fail(`${target} is not bound to the adopted branch ${branch}; no adoption`);
      }
    }
    const from = [
      ...new Map(gone.flatMap((r) => (r.desk ? [[r.desk, { ...r, desk: r.desk }] as const] : []))).values(),
    ].map((r) => ({
      desk: r.desk,
      session: r.session || "",
      space: r.space || "",
    }));
    // Desks stage for the person's review, so a staged change there is unreviewed.
    const staged = (yield* git(path, "diff", "--cached", "--name-only")).split("\n").filter(Boolean).length;
    return { path, branch, from, staged };
  });
export type Adoptable = Effect.Success<ReturnType<typeof adoptable>>;

// The head of branch when it has a commit the main checkout lacks, else "".
const ahead = (repo: string, branch: string) =>
  Effect.gen(function* () {
    const head = yield* git(repo, "rev-parse", `refs/heads/${branch}`);
    return (yield* git(repo, "rev-list", "--max-count=1", `HEAD..${head}`)) ? head : "";
  });

// The parent a stacked branch is cut from: the first whose head holds every
// other recorded head, else the first with a head. unstack names what it lacks.
export const baseOf = (repo: string, stack: Stack | undefined) =>
  Effect.gen(function* () {
    const cut = (stack?.parents ?? []).filter((p) => p.head);
    const all = yield* Effect.findFirst(cut, (p) =>
      Effect.map(
        Effect.forEach(cut, (q) => holds(repo, q.head ?? "", p.head)),
        (held) => held.every(Boolean),
      ),
    );
    return all._tag === "Some" ? all.value : cut[0];
  });

// Verify the same checkout a follow-up would reach or an adoption could continue.
const parentWork = (repo: string, parent: string, history: ReadonlyArray<Handoff>) =>
  Effect.gen(function* () {
    const trail = isTrail(parent);
    const id = trail ? parent : parent.slice("task:".length);
    let task: Task | undefined;
    if (trail) {
      yield* ownTrail(repo, parent);
      task = yield* taskOf(yield* readRecord(repo, parent), parent);
    } else {
      task = yield* migrated(yield* taskOf((yield* issue(repo, id)).task, id));
      if (task && task.repo !== repo) {
        return yield* fail(`${id} is a task of ${task.repo}, not of this repo`);
      }
    }
    const target = task?.target || parent;
    const fork = !!task?.forkReason;
    const owner = (yield* findOwner(repo, id, target, task?.owner, fork, history))?.owner;
    const name = trail ? { trail: parent } : { task: parent };
    let work: Parent;
    if (owner) {
      work = { ...name, path: owner.cwd, branch: owner.branch, desk: owner.desk };
    } else {
      // A saved owner is not enough: history has no line of a checkout cleanup retired.
      if (
        !owned(history, id, target, fork).some(
          (r) => !r.retirementTied && r.desk && r.ok !== false && r.agent_started !== false,
        )
      ) {
        return yield* fail("it has no live desk, and no record of one that started in a checkout still kept");
      }
      const left = yield* adoptable(repo, id, target, task, history, undefined);
      if (yield* git(left.path, "ls-files", "--unmerged")) {
        return yield* fail(`${left.path} has unmerged entries, not a staged tree`);
      }
      if (trail && !left.staged && !(yield* ahead(repo, left.branch))) {
        return yield* fail(
          `its desk is gone, and ${left.path} has nothing staged or committed that the main checkout lacks`,
        );
      }
      work = trail
        ? { ...name, path: left.path, branch: left.branch, staged: left.staged }
        : { ...name, path: left.path, branch: left.branch };
    }
    // The worktree itself: a folder inside one is on its branch too.
    if ((yield* worktreeOf(repo, work.branch)) !== work.path) {
      return yield* fail(`${work.path} is not the worktree of ${work.branch || "a branch"}`);
    }
    // A trail's committed work is in the new branch; what it has staged, the
    // new desk reads in its worktree.
    if (trail) {
      const head = yield* ahead(repo, work.branch);
      return head ? { ...work, head } : work;
    }
    // The new branch starts from the parent's branch head, and dispatch commits
    // nothing: a staged change there would be missing from it.
    const staged = (yield* git(work.path, "diff", "--cached", "--name-only")).split("\n").filter(Boolean).length;
    if (staged) {
      return yield* fail(
        `${work.path} has ${staged} staged file${staged === 1 ? "" : "s"} not committed on ${work.branch}, whose head the new branch starts from; commit them first (Shep's land, or a local commit), then dispatch again`,
      );
    }
    const head = yield* ahead(repo, work.branch);
    if (!head) {
      return yield* fail(
        `${work.branch} has no commit the main checkout lacks: nothing to start on, so dispatch without stackedOn`,
      );
    }
    return { ...work, head };
  });

// A retry may need fewer parents because one has landed, but never a new one.
export const stacked = (repo: string, value: Job, input: Input, history: ReadonlyArray<Handoff>, retry = false) =>
  Effect.gen(function* () {
    const waiting = value.waiting || [];
    if (!input.stackedOn) {
      if (waiting.length) {
        return yield* fail(blocked(value));
      }
      const none: Stack | undefined = undefined;
      return none;
    }
    const named = new Set(input.stackedOn);
    // A beads issue's dependencies do not gate dispatch: it names its one parent.
    const open = isTrail(value.id) ? waiting.map((w) => w.replace(/^#(\d+)$/, "trail:$1")) : [...named];
    if (open.some((parent) => !named.has(parent)) || (!retry && open.length !== named.size)) {
      return yield* fail(
        `stackedOn must name exactly what ${value.id} still waits on (${waiting.join(", ") || "nothing"}); a missing trail or an unreadable line cannot be stacked on. No desk was started`,
      );
    }
    return {
      reason: (input.stackReason ?? "").trim(),
      parents: yield* Effect.forEach(open, (parent) =>
        parentWork(repo, parent, history).pipe(
          Effect.mapError(
            (error) =>
              new DispatchError({
                message: `cannot stack ${value.id} on ${parent}: ${messageOf(error)}. No desk was started`,
              }),
          ),
        ),
      ),
    };
  });

// The person is told of an adoption, not asked: warning is the line Shep repeats.
export function told({ reason, path, branch, from, staged }: Adoption, desk: string) {
  const files = staged
    ? ` It holds ${staged} staged file${staged === 1 ? "" : "s"} the person has not reviewed; the desk names them in its first report and leaves them staged unless asked.`
    : "";
  return {
    adopted: { reason, path, branch, from, staged },
    warning: `Adopted: ${reason}, so desk ${desk} starts a new session in ${path} (${branch}).${files} Tell the person; nothing waits on them.`,
  };
}
