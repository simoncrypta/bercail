// Starting a task's visible desk with handoff-spawn, and what a creation that
// ended without one left behind.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { BRIDGE, catalog, modelId, modelList, providers, releases, shepFamily, shepModel } from "../bstack.ts";
import { deskRoom, roomAndCards, roomText } from "../deskRoom.ts";
import { errorText } from "../exec.ts";
import { exists, readJson, readText, realPath } from "../files.ts";
import { decodeFields, loose, parseJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { UserConfig } from "../platform/config.ts";
import { variable } from "../platform/env.ts";
import { closed, idle, partial, terminal, terminals } from "./history.ts";
import type { Handoff } from "./history.ts";
import { DispatchError, DryRun, fail, git, run, unknownOutcome } from "./host.ts";
import { reserve, save } from "./issue.ts";
import type { Job } from "./issue.ts";
import type { Stack, Task } from "./model.ts";
import { terminalsIn } from "./owner.ts";
import { baseOf, holds, worktreeOf } from "./stack.ts";
import type { Adoptable } from "./stack.ts";

// The answer dispatch prints, as one JSON line, its fields in the order each
// branch writes them. owner, creation and delivery go on as they were read.
export interface Answer {
  readonly dry_run?: boolean;
  readonly status?: string;
  readonly branch?: string;
  readonly spawn?: ReadonlyArray<string>;
  readonly creation?: unknown;
  readonly owner?: unknown;
  readonly path?: string;
  readonly delivery?: unknown;
  readonly authority?: boolean;
  readonly retry?: boolean;
  readonly next?: string;
  readonly adopted?: unknown;
  readonly warning?: string;
  // A dry run: the new desks there is room for, and why (src/deskRoom.ts).
  readonly room?: string;
  readonly stacked?: Stack;
  readonly ready?: boolean;
}

const text = loose(Schema.String);
// What handoff-spawn prints of the desk it started.
export const Spawned = Schema.Struct({
  ok: Schema.optional(Schema.Unknown),
  agent_started: Schema.optional(Schema.Unknown),
  path: text,
  space: text,
  desk: text,
  session: text,
  branch: text,
  warning: text,
});

// What a creation whose spawn ended without a desk left: no handoffs.jsonl line
// for the issue (the spawn writes one when it finishes), or only the lines of a
// spawn that ended partial in a space now closed or holding only idle shells, no
// desk for it, and at most the branch's clean worktree, where only idle shells
// run. Returns that worktree, or null when there is none; fails with why the
// outcome stays UNKNOWN.
export const leftover = (repo: string, id: string, branch: string, history: ReadonlyArray<Handoff>, prHead: string) =>
  Effect.gen(function* () {
    const lines = history.filter((r) => r.issue === id);
    if (lines.length && !partial(lines, id)) {
      return yield* fail("handoffs.jsonl has a line for this issue, so the spawn finished; inspect what it says");
    }
    yield* closed(repo, lines, true);
    const terminals = yield* terminalsIn(repo);
    const desk = terminals.find((t) => t.labels?.["bercail.issue"] === id);
    if (desk) {
      return yield* fail(`terminal ${String(desk.address)} is live for ${id}; inspect it`);
    }
    const path = yield* worktreeOf(repo, branch);
    if (!path) {
      return null;
    }
    if (path === repo) {
      return yield* fail(`${branch} is checked out in the main checkout; inspect it`);
    }
    if (!(yield* exists(path))) {
      return yield* fail(`the worktree of ${branch}, ${path}, is gone; run git worktree prune`);
    }
    // No optional locks: a plain status writes the checkout's refreshed index.
    if (yield* git(path, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all")) {
      return yield* fail(`${path} has changes; inspect them before a desk starts there`);
    }
    const head = yield* git(path, "rev-parse", "HEAD");
    if (prHead && head !== prHead) {
      return yield* fail(`${path} is at ${head}, not the PR head ${prHead}; remove it (wt remove ${branch}) and retry`);
    }
    const busy = yield* Effect.findFirst(terminals, (t) =>
      Effect.map(realPath(t.cwd ?? ""), (cwd) => (cwd === path || cwd.startsWith(`${path}/`)) && !idle(t)),
    );
    if (busy._tag === "Some") {
      return yield* fail(`terminal ${String(busy.value.address)} in ${path} is not an idle shell; inspect it`);
    }
    return path;
  });

// Seconds handoff-spawn may run: [shep] spawn_timeout, which bercail passes in.
// A large repo's worktree and its hooks can take minutes.
const spawnTimeout = Effect.gen(function* () {
  const raw = (yield* variable("BERCAIL_SPAWN_TIMEOUT")) || "600";
  if (!/^[1-9][0-9]*$/.test(raw)) {
    return yield* fail(`[shep] spawn_timeout must be a whole number of seconds, not ${raw}; no launch occurred`);
  }
  return Number(raw);
});

// A stacked creation whose checkout lacks a parent's head verified at dispatch
// (its branch moved off it before the cut, or another parent's head was cut
// from) does not hold that parent. A beads task's stack, which land reads, is
// dropped; a trail's stays as dispatch saw it. Say so; the desk is up either way.
export const unstack = (task: Task, path: string, desk: string) =>
  Effect.gen(function* () {
    const missed = yield* Effect.filter(task.stack?.parents ?? [], (p) =>
      p.head ? Effect.map(holds(path, p.head), (held) => !held) : Effect.succeed(false),
    );
    if (!missed.length) {
      return undefined;
    }
    if (missed.some((p) => p.task)) {
      delete task.stack;
    }
    const heads = missed.map((p) => `${String(p.task ?? p.trail)}'s head ${String(p.head)}`).join(", ");
    return {
      warning: `Not stacked: ${task.branch} was cut without ${heads}, verified at dispatch. Tell the person; desk ${desk} is up and needs that work brought in, or ending.`,
    };
  });

// Without an override the desk runs the deployed argv, not a fresh pick from config.toml.
const deployedLead = Effect.gen(function* () {
  const argv = yield* readJson(join((yield* Paths).data, "pi/lead.json")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))),
    Effect.orElseSucceed(() => undefined),
  );
  if (!argv) {
    return undefined;
  }
  for (const [index, arg] of argv.entries()) {
    if (arg === "--model") {
      return argv[index + 1];
    }
    if (arg.startsWith("--model=")) {
      return arg.slice("--model=".length);
    }
  }
  return "";
});

const modelWarning = (stage: string, override?: string) =>
  Effect.gen(function* () {
    const { config } = yield* UserConfig;
    const models = yield* readText(join((yield* Paths).data, "pi/models")).pipe(Effect.orElseSucceed(() => ""));
    const pilot = stage === "autopilot" ? modelList(models, stage)?.[0] : undefined;
    const lead = override ?? pilot ?? (yield* deployedLead);
    if (lead === "") {
      return "The desk uses Pi's default. Dispatch cannot check it against Shep's model. Check [bstack] lead and your GPT login.";
    }
    if (lead === undefined) {
      return undefined;
    }
    // Only a lead of Shep's own family needs Pi's catalog, for the release Shep takes.
    const setting = modelList(models, "shep")?.[0] ?? config.shep?.model ?? "";
    const family = shepFamily(setting);
    const related =
      family !== undefined &&
      providers(family).some((provider) => releases(family, provider).some((re) => re.test(modelId(lead))));
    const { rows } = related
      ? yield* run("pi", ["--offline", "-ne", "-e", BRIDGE, "--list-models"], undefined, 30_000).pipe(
          Effect.map((stdout) => catalog(0, stdout)),
          Effect.orElseSucceed(() => catalog(1, "")),
        )
      : catalog(1, "");
    const shep = modelId(shepModel(setting, rows));
    return modelId(lead) === shep
      ? `Desk model ${shep} is also Shep's model. Check the dispatch override, [models] or [bstack] lead. Run bercail reconfigure after changing the profile.`
      : undefined;
  });

export interface Spawn {
  readonly existing: boolean;
  readonly reuse: boolean;
  readonly released: ReadonlySet<string>;
  readonly adoption: Adoptable | null;
  // An adoption of an UNKNOWN creation's checkout settles that creation's stack.
  readonly settles?: boolean;
  readonly forkReason?: string;
  readonly adoptReason?: string;
  // The gone owner's session file, as recorded; handoff-spawn names it while it is readable.
  readonly adoptSession?: string;
}

const spawner = Effect.gen(function* () {
  return (
    (yield* variable("BERCAIL_HANDOFF_SPAWN")) ||
    join((yield* Paths).home, ".agents/skills/handoff/scripts/handoff-spawn")
  );
});

// Refuse a model Pi does not list before the creation is reserved: handoff-spawn
// would refuse it with no desk started, and the creation would stay UNKNOWN.
export const checkModel = (repo: string, model: string) =>
  Effect.gen(function* () {
    yield* run(yield* spawner, ["--check-model", model], repo, 30_000).pipe(
      Effect.mapError(
        (error) =>
          new DispatchError({ message: (error.stderr || errorText(error)).trim().replace(/^handoff-spawn: /, "") }),
      ),
    );
  });

// The live desks of every repo that hold a job: they share the plans.
const jobs = (repo: string) =>
  Effect.gen(function* () {
    const live = (yield* terminals(repo, "--label", "bercail.role=agent")).filter((t) => t.state === "live");
    const full = yield* Effect.forEach(live, (t) => terminal(repo, String(t.address)), { concurrency: "unbounded" });
    return full.filter((t) => t.labels?.["bercail.issue"]).length;
  });

// Start the visible desk for task.creation. timeout runs the spawn in its own
// process group and kills the whole group when time runs out, so nothing it
// started is still on its way to a desk when the creation turns UNKNOWN.
export const create = (repo: string, value: Job, task: Task, opts: Spawn) =>
  Effect.gen(function* () {
    const creation = task.creation;
    if (!creation) {
      return yield* Effect.die(new Error("create runs on a reserved creation"));
    }
    // A stack cuts the new branch from a parent's, which gh stack then tracks.
    const parent = opts.adoption ? undefined : yield* baseOf(repo, task.stack);
    const spawn = yield* spawner;
    const secs = yield* spawnTimeout;
    yield* reserve(repo, value, task);
    const args = [
      "--branch",
      task.branch,
      "--stage",
      creation.stage,
      "--issue",
      value.id,
      "--target",
      task.target,
      "--clean",
      ...(parent && !opts.reuse && !opts.existing ? ["--base", parent.branch] : []),
      // Only a beads retry keeps the original cut. Trail parents are checked afresh.
      ...(opts.reuse && parent?.task && parent.head && !task.target.startsWith("pr:")
        ? ["--base", parent.branch, "--base-head", parent.head, "--base-task", parent.task.slice("task:".length)]
        : []),
      ...(creation.model ? ["--model", creation.model] : []),
      ...(opts.forkReason ? ["--fork-reason", opts.forkReason] : []),
      ...(opts.adoptSession ? ["--adopt-session", opts.adoptSession] : []),
      ...(opts.adoption ? ["--adopt-reason", opts.adoptReason ?? ""] : []),
      ...(opts.reuse ? ["--reuse-worktree"] : opts.existing ? ["--existing-branch"] : []),
      ...[...opts.released].flatMap((id) => ["--released", id]),
    ];
    const room = yield* jobs(repo).pipe(
      Effect.flatMap(deskRoom),
      // Only a warning hangs on it: a failure here would strand the reserved creation.
      Effect.orElseSucceed(() => ({ by: "", desks: 0, why: "UNKNOWN, hc did not give the desks" })),
    );
    const full =
      room.desks === 0 &&
      `No room: ${roomText(room)}. Before another desk, dry-run a new desk and look for this warning again, and tell the person.`;
    const warnings = [full, yield* modelWarning(creation.stage, creation.model)].filter(Boolean).join(" ");
    if (yield* DryRun) {
      const answer: Answer = {
        status: "would-start",
        branch: task.branch,
        spawn: args,
        authority: false,
        room: yield* roomAndCards(room),
        ...(warnings ? { warning: warnings } : undefined),
        ...(task.stack && !opts.adoption ? { stacked: task.stack } : undefined),
      };
      return answer;
    }
    return yield* Effect.gen(function* () {
      const out = yield* run(
        "timeout",
        ["--kill-after=10", String(secs), "env", "BERCAIL_TASK_RESERVED=1", spawn, ...args],
        repo,
        (secs + 30) * 1000,
      ).pipe(
        Effect.catchIf(
          (error) => error.status === 124 || error.status === 137,
          () =>
            fail(
              `handoff-spawn did not finish in ${secs}s ([shep] spawn_timeout) and was stopped; retry this requestId to finish a partial creation`,
            ),
        ),
      );
      const raw = yield* parseJson(out);
      const result = yield* decodeFields(Spawned, `partial visible creation: ${JSON.stringify(raw)}`)(raw);
      const { path, space, desk } = result;
      if (!result.ok || !result.agent_started || !path || !space || !desk || !result.session) {
        return yield* fail(`partial visible creation: ${JSON.stringify(raw)}`);
      }
      const t = yield* terminal(repo, desk);
      if (
        t.state !== "live" ||
        t.labels?.["bercail.space"] !== space ||
        (yield* realPath(t.cwd ?? "")) !== (yield* realPath(path)) ||
        (opts.adoption && (yield* realPath(path)) !== opts.adoption.path)
      ) {
        return yield* fail(`visible tuple unconfirmed: ${JSON.stringify(raw)}`);
      }
      creation.status = "started";
      creation.next = `Created ${path}, space ${space}, desk ${desk}; its first prompt is the issue. Dispatch follow-ups to it as new requests`;
      delete creation.reason;
      creation.result = raw;
      // Startup may still be loading. Do not invent a session or call restore.
      task.branch = result.branch ?? "";
      const lost = !opts.adoption || opts.settles ? yield* unstack(task, path, desk) : undefined;
      yield* save(repo, value, task);
      const warning = [lost?.warning, result.warning, warnings].filter(Boolean).join(" ");
      const answer: Answer = {
        status: creation.status,
        creation: raw,
        authority: false,
        ...(warning ? { warning } : undefined),
        ...(task.stack && !opts.adoption ? { stacked: task.stack } : undefined),
      };
      return answer;
    }).pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          creation.status = "unknown";
          creation.reason = errorText(error);
          creation.next =
            "Retry this requestId: it finishes an initial creation that left no desk (no handoffs.jsonl line, or a partial one whose space is closed or holds only idle shells), else says what to inspect";
          yield* save(repo, value, task);
        }),
      ),
      Effect.mapError((error) => unknownOutcome(error.message, creation.id)),
    );
  });
