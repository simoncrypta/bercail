import { Effect, Schema } from "effect";
import { at, jsonOf, nullable } from "./json.ts";
import type { GatheredPr } from "./reviewFlags.ts";

const text = nullable(Schema.String);
const check = Schema.Struct({
  name: text,
  status: text,
  conclusion: text,
  detailsUrl: text,
  state: text,
  context: text,
  workflowName: text,
  targetUrl: text,
});
const checks = Schema.is(Schema.Array(Schema.NullOr(check)));
const buckets = new Map([
  ["SUCCESS", "pass"],
  ["FAILURE", "fail"],
  ["ERROR", "fail"],
  ["TIMED_OUT", "fail"],
  ["ACTION_REQUIRED", "fail"],
  ["CANCELLED", "cancel"],
  ["SKIPPED", "skipping"],
  ["NEUTRAL", "skipping"],
]);

// Only GitHub supplies a fallback in the PR itself. Prefer its checks output
// unchanged, including fields the current card doesn't display.
export const reviewChecks = (git: string, raw: string, pr: typeof GatheredPr.Type) =>
  Effect.gen(function* () {
    const origin = git === "origin";
    const direct = yield* jsonOf(raw);
    if (!origin && Array.isArray(direct)) {
      return `${raw.replace(/\n+$/, "")}\n`;
    }
    const input = origin ? direct : (at(pr, "statusCheckRollup") ?? []);
    if (!checks(input)) {
      return undefined;
    }
    const rows = input.map((c) => {
      // Origin treats an empty conclusion as final. The GitHub rollup skips it.
      const value = origin ? (c?.conclusion ?? c?.status ?? "") : c?.conclusion || c?.state || c?.status || "";
      const state = value.replaceAll(/[a-z]/g, (letter) => letter.toUpperCase());
      const bucket = state === (origin ? "FAILING" : "STARTUP_FAILURE") ? "fail" : (buckets.get(state) ?? "pending");
      if (origin) {
        return { name: c?.name ?? null, state, workflow: "", link: c?.detailsUrl ?? "", bucket };
      }
      return {
        name: c?.name ?? c?.context ?? "",
        workflow: c?.workflowName ?? "",
        state,
        link: c?.detailsUrl ?? c?.targetUrl ?? "",
        bucket,
      };
    });
    return `${JSON.stringify(rows, null, 2)}\n`;
  });
