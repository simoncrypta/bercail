// What the reviewer runs as: the argv bercail update deploys (review.json), and in
// the review desk, the Pi that review.ts says is there.
import { Console, Effect, Schema } from "effect";
import { gptPair } from "../bstack/pi/extensions/model-pin.ts";
import { Failed } from "./commands/failed.ts";
import { readText } from "./files.ts";
import { heedSigint } from "./git.ts";
import { isJsonObject, jsonOf, literalAt } from "./json.ts";
import { Proc, Processes } from "./platform/capabilities.ts";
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

// Older helpers and shells with a case-insensitive match must check the pair
// themselves. NULs separate the pins from shell startup and exit messages.
const profileCheck = String.raw`source "$1" &&
  if declare -F pi_profile_pins >/dev/null && ! shopt -q nocasematch; then
    printf '\0' && pi_profile_pins "$2" && printf '\0'
  else
    pi_profile_ready "$2" && printf '\0\0'
  fi`;

// An old argv can outlive a failed deploy. Check the pins from the caller's
// pi-log.sh before reading it. Latin-1 keeps a leading BOM from disappearing.
export const reviewerArgv = (helper: string, profile: string) =>
  Effect.gen(function* () {
    const check = ["-c", profileCheck, "review", helper, profile];
    const ready = yield* (yield* Proc).run("bash", check, { keepOutputOnSignal: true, stdoutEncoding: "latin1" }).pipe(
      Effect.flatMap(heedSigint),
      Effect.catch((error) => refuse(error.message)),
    );
    if (ready.exitCode !== 0) {
      return yield* new ReviewerError({ line: ready.stderr.replace(/\n+$/, "") });
    }
    // An empty field means mixed mode or a pair already checked by Bash.
    const fields = ready.stdout.split("\0");
    const pins = fields[1];
    if (fields.length !== 3 || (pins && !gptPair(pins))) {
      return yield* new ReviewerError({
        line: `${ready.stderr}GPT-only profile is not ready; run bercail reconfigure`,
      });
    }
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

// A running desk keeps its original pin across reconfigure. Check both that pin
// (null in mixed mode) and the actual selection, not just the launch argv.
export const deskReviewer = (helper: string, profile: string, stack: string, session: string) =>
  Effect.gen(function* () {
    const [, flag, value = ""] = yield* reviewerArgv(helper, profile);
    // With no resolved mixed judge there is no --model: Pi chooses.
    if (flag !== "--model" && flag !== "-e") {
      return yield* refuse("invalid reviewer profile; run bercail reconfigure");
    }
    const model = flag === "--model" ? value.replace(/:.*$/s, "") : undefined;
    if (model === "") {
      return yield* refuse("empty reviewer model; run bercail reconfigure");
    }
    const models = yield* readText(`${profile}/models`).pipe(Effect.orElseSucceed(() => ""));
    const lines = models.split("\n");
    const pinned = lines.includes("gpt_only=true");
    // Every judge line counts, so a file with two names no model.
    const judges = lines.map((line) => line.split(/[=#]/)).filter(([key]) => key === "judge");
    const judge = judges.map(([, id = ""]) => id).join("\n");
    const pin = pinned ? judge.replace(/\n+$/, "") : null;
    if (pinned && (!pin || pin !== model)) {
      return yield* refuse("reviewer profile is incomplete; run bercail reconfigure");
    }
    const live = yield* deskPi(stack);
    if (
      isJsonObject(live) &&
      live.session === session &&
      live.pin === pin &&
      typeof live.model === "string" &&
      /^[^/ ]+\/.+\n?$/.test(live.model) &&
      (model === undefined || live.model === model)
    ) {
      return live;
    }
    return yield* refuse(
      "cannot verify the review desk model and pin; let it finish, /quit Pi there and reopen the stack",
    );
  });
