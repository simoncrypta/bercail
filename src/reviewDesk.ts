// What the reviewer runs as: the argv bercail update deploys (review.json), and in
// the review desk, the Pi that review.ts says is there.
import { Console, Effect, Schema } from "effect";
import { Failed } from "./commands/failed.ts";
import { readText } from "./files.ts";
import { isJsonObject, jsonOf, literalAt } from "./json.ts";
import { Processes } from "./platform/capabilities.ts";
import { saved } from "./reviewCard.ts";

// LINE is what the person reads, whole.
export class ReviewerError extends Schema.TaggedError<ReviewerError>()("ReviewerError", { line: Schema.String }) {}
export const refuse = (why: string) => Effect.fail(new ReviewerError({ line: `error: ${why}` }));

export const orSay = <A, E, R>(effect: Effect.Effect<A, E | ReviewerError, R>) =>
  Effect.catchIf(
    effect,
    (error): error is ReviewerError => error instanceof ReviewerError,
    ({ line }) => Console.error(line).pipe(Effect.andThen(new Failed())),
  );

const Argv = Schema.NonEmptyArray(Schema.String);

export const reviewerArgv = (profile: string) =>
  Effect.gen(function* () {
    const file = `${profile}/review.json`;
    const text = yield* readText(file).pipe(
      Effect.catch(() => refuse(`review-pr needs bstack's Pi profile (${file}); run bercail update`)),
    );
    const argv = yield* jsonOf(text);
    return Schema.is(Argv)(argv) ? argv : yield* refuse("invalid reviewer profile; run bercail reconfigure");
  });

// What review.ts wrote of the Pi it runs in, or nothing when that cannot be read.
export const deskRecord = (stack: string) =>
  Effect.map(saved(`${stack}/desk/pi.json`, Schema.Struct({ pid: Schema.Int })), (record) =>
    record !== undefined && record.pid > 0 ? record : undefined,
  );

// Signal 0: it asks, and reaches no one. A pid of 0 and below, which deskRecord drops,
// would name a group, and 7.0 is not how Pi writes its pid.
export const isLive = (record: { readonly pid: number }) =>
  Effect.gen(function* () {
    const alive = (yield* Processes).alive(record.pid).pipe(Effect.orElseSucceed(() => false));
    return literalAt(record, "pid") === undefined && (yield* alive);
  });

// The Pi that runs in the desk, while it does.
export const deskPi = (stack: string) =>
  Effect.gen(function* () {
    const record = yield* deskRecord(stack);
    return record !== undefined && (yield* isLive(record)) ? record : undefined;
  });

// Reconfigure can change the deployed reviewer while the desk is running.
export const deskReviewer = (profile: string, stack: string, session: string) =>
  Effect.gen(function* () {
    const [, flag, value = ""] = yield* reviewerArgv(profile);
    // With no resolved judge there is no --model: Pi chooses.
    if (flag !== "--model" && flag !== "-e") {
      return yield* refuse("invalid reviewer profile; run bercail reconfigure");
    }
    const model = flag === "--model" ? value.replace(/:.*$/s, "") : undefined;
    if (model === "") {
      return yield* refuse("empty reviewer model; run bercail reconfigure");
    }
    const live = yield* deskPi(stack);
    if (
      isJsonObject(live) &&
      live.session === session &&
      typeof live.model === "string" &&
      /^[^/ ]+\/.+\n?$/.test(live.model) &&
      (model === undefined || live.model === model)
    ) {
      return live;
    }
    return yield* refuse("cannot verify the review desk model; let it finish, /quit Pi there and reopen the stack");
  });
