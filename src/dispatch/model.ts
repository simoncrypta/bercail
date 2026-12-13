// What dispatch keeps on the issue (or a trail's job record) and in its queue:
// the task, its owner, its creation and the requests Shep made.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { at } from "../json.ts";
import { DispatchError } from "./host.ts";

export const Owner = Schema.Struct({
  desk: Schema.String,
  space: Schema.String,
  cwd: Schema.String,
  branch: Schema.String,
  session: Schema.String,
  session_file: Schema.String,
  pid: Schema.Number,
  start_ticks: Schema.String,
  // The gone desks whose session this desk resumed under its own terminal: the
  // handoffs that name them are its own.
  resumed_from: Schema.optional(Schema.Array(Schema.String)),
});
export type Owner = typeof Owner.Type;

// What Shep asked for. A retry repeats its id and payload. kind: why a follow-up was sent.
export const Request = Schema.Struct({
  id: Schema.String,
  payload: Schema.String,
  stage: Schema.String,
  message: Schema.String,
  kind: Schema.optional(Schema.String),
  successor: Schema.optional(Schema.String),
});
export type Request = typeof Request.Type;

// The task's latest desk creation: a retry of its id finishes an UNKNOWN one,
// and a retry once it started binds the new desk and queues its message.
// Its id is a v0.17 request's own when migrated, which may be a number.
const CreationSchema = Schema.Struct({
  ...Request.fields,
  id: Schema.Unknown,
  status: Schema.String,
  model: Schema.optional(Schema.String),
  next: Schema.String,
  reason: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
});
export type Creation = Types.Mutable<typeof CreationSchema.Type>;

// A new desk on a gone owner's checkout, and why. The desks it names are gone.
// staged: the files staged there, which the person has not reviewed.
const Adoption = Schema.Struct({
  request: Schema.String,
  reason: Schema.String,
  at: Schema.String,
  path: Schema.String,
  branch: Schema.String,
  staged: Schema.optional(Schema.Number),
  from: Schema.Array(Schema.Struct({ desk: Schema.String, session: Schema.String, space: Schema.String })),
});
export type Adoption = typeof Adoption.Type;

// Parent worktrees as verified at dispatch, not a claim about their current state.
// A trail names the trails it waits on; a beads issue, the one task whose
// branch head its new branch starts from.
const Parent = Schema.Struct({
  trail: Schema.optional(Schema.String),
  task: Schema.optional(Schema.String),
  path: Schema.String,
  branch: Schema.String,
  head: Schema.optional(Schema.String),
  desk: Schema.optional(Schema.String),
  staged: Schema.optional(Schema.Number),
});
export type Parent = typeof Parent.Type;
const Stack = Schema.Struct({ reason: Schema.String, parents: Schema.Array(Parent) });
export type Stack = typeof Stack.Type;

const TaskSchema = Schema.Struct({
  v: Schema.Number,
  repo: Schema.String,
  target: Schema.String,
  aliases: Schema.optional(Schema.Array(Schema.String)),
  owner: Schema.optional(Schema.NullOr(Owner)),
  branch: Schema.String,
  creation: Schema.optional(CreationSchema),
  // Request ids that never reach a desk again: a creation an adoption replaced,
  // and v0.17 requests other than its creation. A queued one finds its file first.
  retired: Schema.optional(Schema.Array(Schema.Unknown)),
  // Follow-ups saved for owner whose queue file is not written yet, by request
  // id, with their payload. A retry must match it and re-verifies owner; an
  // adoption retires them.
  pending: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  forkReason: Schema.optional(Schema.String),
  adoptions: Schema.optional(Schema.Array(Adoption)),
  stack: Schema.optional(Stack),
  // A v0.17 request ledger; save drops it.
  requests: Schema.optional(Schema.Array(Schema.Unknown)),
});
// Changed in place, as dispatch goes, and saved whole: the record read keeps
// its fields, their order, and any field bercail does not know.
export type Task = Types.Mutable<Omit<typeof TaskSchema.Type, "creation">> & { creation?: Creation };

const isTask = Schema.is(TaskSchema);

// The task a record holds, or none. A record of another shape is not bercail's.
export const taskOf = (raw: unknown, id: string): Effect.Effect<Task | undefined, DispatchError> =>
  raw === undefined || raw === null
    ? Effect.succeed(undefined)
    : isTask(raw)
      ? Effect.succeed(raw)
      : Effect.fail(new DispatchError({ message: `the task record of ${id} is not one bercail writes; inspect it` }));

// A v0.17 record keeps its creation in the request ledger: the last request that
// started a desk, or was still starting one, unless it was blocked. Its payload
// was hashed another way, so a retry of it is checked on its message and stage.
// Every other request it holds is retired, as v0.17 never sent them again.
// The ledger is read as v0.17 wrote it: an id stays what it was (v0.17 took a
// number too), and only an entry the old code could not read (null) refuses.
const LEDGER = "the task's v0.17 request ledger has an entry bercail cannot read; inspect it";
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
export const migrated = (task: Task | undefined) =>
  Effect.gen(function* () {
    // The record's shape (taskOf) made requests a list, or left it out.
    const requests = task?.requests;
    if (!task || task.creation || !requests) {
      return task;
    }
    if (requests.some((r) => r === null || r === undefined)) {
      return yield* new DispatchError({ message: LEDGER });
    }
    const starting = new Set<unknown>(["creating", "unknown", "awaiting-session"]);
    const ended = new Set<unknown>(["blocked", "complete"]);
    const index = requests.findLastIndex(
      (r) => (at(r, "creation") && !ended.has(at(r, "status"))) || starting.has(at(r, "status")),
    );
    const last = index < 0 ? undefined : requests[index];
    if (last !== undefined) {
      const status = at(last, "status");
      const creation: Creation = {
        id: at(last, "id"),
        payload: "",
        stage: text(at(last, "stage")) || "bstack",
        message: text(at(last, "message")) || "",
        status: status === "creating" || status === "unknown" ? status : "started",
        next: text(at(last, "next")) || "",
      };
      const reason = text(at(last, "reason"));
      if (reason) {
        creation.reason = reason;
      }
      const result = at(last, "creation");
      if (result) {
        creation.result = result;
      }
      task.creation = creation;
    }
    task.retired = requests.filter((r) => r !== last).map((r) => at(r, "id"));
    return task;
  });

// A retry asks for the same work: the same payload, or, for a v0.17 request
// whose payload was hashed another way, the same message and stage, and no
// model or stackedOn, which v0.17 had not.
export function same(
  stored: { readonly payload: unknown; readonly message: unknown; readonly stage: unknown },
  request: Request,
  input: { model?: string; stackedOn?: unknown },
): boolean {
  return stored.payload
    ? stored.payload === request.payload
    : !input.model &&
        !input.stackedOn &&
        stored.message === request.message &&
        (stored.stage || "bstack") === request.stage;
}
