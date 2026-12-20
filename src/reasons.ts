// Why a command failed, as a stable reason its reader acts on, and the error
// that carries it. A reason is here because something reads it: Shep reads
// dispatch's (shep/SHEP.md, "When dispatch refuses"). Add one when a reader
// needs it; until then a command's other failures share its generic reason.
import { Console, Effect, Schema } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { messageOf } from "./json.ts";

const Reason = Schema.Literals(["dispatch_refused", "dispatch_lock_held", "target_owned", "unknown_outcome"]);
type Reason = typeof Reason.Type;

// A reason's class sets the exit code. failure: the command did not do what
// was asked. unknown: it may have; inspect, or rerun the same request, never
// a new one. Each exits 1 for now.
type Class = "failure" | "unknown";
const CLASS: Record<Reason, Class> = {
  dispatch_refused: "failure",
  dispatch_lock_held: "failure",
  target_owned: "failure",
  unknown_outcome: "unknown",
};
const EXIT: Record<Class, number> = { failure: 1, unknown: 1 };

// A command to run next: its words, its exact argv, and when it applies.
const Step = Schema.Struct({
  command: Schema.String,
  argv: Schema.Array(Schema.String),
  when: Schema.String,
});
export const step = (argv: ReadonlyArray<string>, when: string): typeof Step.Type => ({
  command: argv.join(" "),
  argv,
  when,
});

// next: at most two steps, the likeliest first. data: the ids a reader needs
// to inspect or retry.
export class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  reason: Reason,
  message: Schema.String,
  retryable: Schema.optional(Schema.Boolean),
  next: Schema.optional(Schema.Array(Step)),
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
}) {}

// A command's failure as its error document: one JSON line, the last on
// stderr, stdout left empty, and the exit code of its reason's class.
export const report = ({ reason, message, retryable, next = [], data = {} }: CommandError) =>
  Console.error(JSON.stringify({ reason, message, retryable, next, data })).pipe(
    Effect.andThen(Effect.fail(new ExitWith({ code: EXIT[CLASS[reason]] }))),
  );

// An error without a reason gets `fallback`.
export const reported =
  (fallback: Reason) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ExitWith, R> =>
    Effect.catch(effect, (error) =>
      report(error instanceof CommandError ? error : new CommandError({ reason: fallback, message: messageOf(error) })),
    );
