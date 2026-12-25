// Finished review turns. The caller owns the locks and publishes the results.
import { Effect, FileSystem, Predicate } from "effect";
import { readText } from "./files.ts";
import { isJsonObject, savedJson } from "./json.ts";
import { readPiLog } from "./piLog.ts";
import { validReply, validSummary } from "./reviewState.ts";

// The last closed JSON or unlabelled fence, otherwise the whole reply.
const block = (text: string) => {
  const lines = text.split("\n");
  let start = -1;
  let last = "";
  for (const [i, line] of lines.entries()) {
    const token = line.trim();
    if (start < 0 && (token === "```" || token === "```json")) {
      start = i + 1;
    } else if (token === "```") {
      last = lines.slice(start, i).join("\n");
      start = -1;
    }
  }
  return last || text;
};

// A pass or summary turn: its log, with the JSON its reply ends in.
export const readTurn = (file: string) =>
  Effect.gen(function* () {
    const log = yield* readPiLog(file);
    const text = log.text.replace(/\n+$/, "");
    const reply: unknown = yield* savedJson(block(text));
    return { session: log.session, failure: log.failure, hasText: !!text, reply };
  });

const hasDiff = (dir: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(`${dir}/diff.patch`)).pipe(
    Effect.map((stat) => stat.size > 0n),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(false),
    ),
  );

export const passResult = (dir: string, pr: number, sha: string, rc: number) =>
  Effect.gen(function* () {
    const { session, failure, hasText, reply } = yield* readTurn(`${dir}/pass.jsonl`);
    const run = { session_id: session || null, summary: "" };
    if (isJsonObject(reply) && typeof reply.blocked === "string") {
      const reason = reply.blocked.replace(/\n+$/, "");
      return { ...run, status: "blocked", ...(reason && { reason }) };
    }
    const failed = failure !== undefined;
    if (rc !== 0 || failed || !hasText) {
      const detail =
        failure?.split("\n").at(-1) ||
        (yield* readText(`${dir}/pass.err`).pipe(Effect.orElseSucceed(() => ""))).replace(/\n$/, "").split("\n").at(-1);
      const reason = rc !== 0 ? `pi exited ${rc}` : failed ? "pi failed" : "no reply";
      return { ...run, status: "failed", reason: detail ? `${reason}: ${detail}` : reason };
    }
    // A new pass needs intent and description even when a legacy card wouldn't.
    if (
      !validReply(reply) ||
      !reply.intent_analysis ||
      !reply.description ||
      (!reply.intent_analysis.evidence.length && (yield* hasDiff(dir)))
    ) {
      return { ...run, status: "failed", reason: "the reply is not a valid decisions JSON block" };
    }
    const { why, why_source, intent_analysis, decisions, description } = reply;
    const unmet_intent = reply.unmet_intent ?? [];
    const questions = reply.questions ?? [];
    const undocumented = decisions.filter((d) => Predicate.isNullish(d.stated)).length;
    const count =
      decisions.filter((d) => Predicate.isNotNullish(d.question)).length +
      unmet_intent.filter((u) => Predicate.isNotNullish(u.question)).length +
      (description.questions?.length ?? 0) +
      questions.length;
    return {
      ...run,
      status: "ready",
      summary: `${decisions.length} decisions, ${undocumented} undocumented, ${unmet_intent.length} unmet, description ${description.grade}, ${count} questions`,
      review: {
        schema: "bercail.review/v1",
        pr,
        head_sha: sha,
        session_id: session,
        why,
        why_source,
        intent_analysis,
        decisions,
        unmet_intent,
        questions,
        description,
      },
    };
  });

export const summaryResult = (stack: string, fingerprint: string, session: string, rc: number) =>
  Effect.gen(function* () {
    const { reply, failure } = yield* readTurn(`${stack}/summary.jsonl`);
    // The desk and the input snapshot identify this turn, not the model's reply.
    if (rc === 0 && failure === undefined && validSummary(reply)) {
      return { ...reply, status: "ready", fingerprint, session_id: session };
    }
    return {
      status: "failed",
      fingerprint,
      session_id: session,
      reason: "the desk did not return a valid stack summary; see summary.err and summary.log",
    };
  });
