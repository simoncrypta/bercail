// review-pr's stack summary: the review desk's short brief of a stack whose cards are
// all ready, for the Stack tab. Bash still asks the desk for it (lib/review-desk.sh).
import { Effect, Option, Schema } from "effect";
import { Failed } from "./commands/failed.ts";
import { at } from "./json.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { saved } from "./reviewCard.ts";
import { hashOf, savedStack, snapshot, summaryBytes } from "./reviewState.ts";

// What a summary of STACK reads, or nothing while a card is not ready.
export const summaryInput = (stack: string) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.some((pr) => pr.number === data.current)) {
      return undefined;
    }
    const { input } = yield* snapshot(stack, data);
    return input && summaryBytes(input);
  });

// Whether STACK needs a summary: not while a card is not ready, or when a ready one has this input.
const due = (stack: string) =>
  Effect.gen(function* () {
    const input = yield* summaryInput(stack);
    if (!input) {
      return false;
    }
    // The hash ties a summary to these exact cards, not just their head SHAs: a re-review
    // can change the decisions at the same SHA.
    const fingerprint = yield* hashOf(input);
    const last = yield* saved(`${stack}/stack-summary.json`, Schema.Unknown);
    return at(last, "status") !== "ready" || at(last, "fingerprint") !== fingerprint;
  });

const detach = `log="$1"; shift
if command -v setsid >/dev/null 2>&1; then setsid -f "$@" >"$log" 2>&1 </dev/null
else nohup "$@" >"$log" 2>&1 </dev/null & fi`;

// Starts the summary STACK needs, off the caller's terminal, with the bercail SELF. Only
// a stack that needs one: a summarizer with nothing to do still holds summary.lock for a
// moment, and close refuses while it does.
export const spawnSummary = (stack: string, self: string) =>
  Effect.gen(function* () {
    if (!(yield* due(stack))) {
      return;
    }
    // BERCAIL_ROOT is this program's own.
    const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
    const args = [`${stack}/summary.log`, self, "review-pr", "summarize", "--stack", stack];
    const started = yield* (yield* Proc)
      .run("sh", ["-c", detach, "sh", ...args], { env, stderrFd: 2 })
      .pipe(Effect.option);
    if (Option.isNone(started) || started.value.exitCode !== 0) {
      return yield* new Failed();
    }
  });
