// The Stack tab reads the same saved cards as review-pr card, plus the summary
// made by the desk. A new pass can replace a card without changing its SHA.
import { Buffer } from "node:buffer";
import { Effect, Predicate, Schema } from "effect";
import { readText } from "./files.ts";
import { gitOut } from "./git.ts";
import { at, compact, nullable } from "./json.ts";
import { isFile } from "./repo.ts";
import type { Evidence } from "./reviewCard.ts";
import { passStatus, questions, Review, reviewLock, ReviewPr, saved } from "./reviewCard.ts";

export const Stack = Schema.Struct({ current: Schema.Int, prs: Schema.Array(ReviewPr) });
const text = nullable(Schema.String);
export const StateStack = Schema.Struct({
  ...Stack.fields,
  owner: text,
  repo: text,
  root: nullable(Schema.Int),
  via: text,
  trunk: text,
  source: text,
});

// The renderer tolerates incomplete cards. The summary writer only accepts
// _review_valid_reply, including for cards saved before intent analysis.
const validEvidence = (e: typeof Evidence.Type) =>
  !e.file.startsWith("/") &&
  !e.file.split("/").includes("..") &&
  (Predicate.isNullish(e.line) || e.line > 0) &&
  (Predicate.isNullish(e.end_line) || (Predicate.isNotNullish(e.line) && e.end_line >= e.line)) &&
  (Predicate.isNullish(e.side) || e.side === "old" || e.side === "new");

const kinds = new Set(["approach", "scope", "dependency", "schema", "api", "behavior", "migration", "flag"]);
const summaryCard = (r: typeof Review.Type) => {
  if (typeof r.why !== "string" || r.questions?.some((q) => typeof q === "string")) {
    return false;
  }
  const intent = r.intent_analysis;
  if (
    intent &&
    (!r.why ||
      r.why_source !== "diff" ||
      !["high", "medium", "low"].includes(intent.confidence) ||
      !intent.evidence.every((e) => e.file && validEvidence(e)) ||
      !intent.assessment ||
      !intent.clues.length ||
      intent.clues.some(
        (c) =>
          !c.source ||
          !c.detail ||
          !["agrees", "more", "less", "different", "stale", "unavailable"].includes(c.alignment),
      ))
  ) {
    return false;
  }
  const desc = r.description;
  if (desc) {
    const grade = desc.contradictions.length ? "contradicts" : desc.missing.length ? "thin" : "complete";
    if (
      desc.grade !== grade ||
      !["follows", "partial", "ignored", "none"].includes(desc.template) ||
      !desc.missing.every((part) => ["intent", "why", "how", "validation", "risks"].includes(part)) ||
      desc.contradictions.some((c) => !c.claim || !c.detail || !c.evidence?.length || !c.evidence.every(validEvidence))
    ) {
      return false;
    }
  }
  return r.decisions.every(
    (d) =>
      typeof d.statement === "string" &&
      kinds.has(d.kind ?? "") &&
      ["yes", "partial", "no", "unclear"].includes(d.fits_intent ?? "") &&
      d.evidence?.every(validEvidence),
  );
};

const summary = (stack: string, input: unknown) =>
  Effect.gen(function* () {
    if ((yield* reviewLock(`${stack}/summary.lock`)) === "live") {
      return { status: "running" };
    }
    const result = yield* saved(`${stack}/stack-summary.json`, Schema.Struct({ fingerprint: Schema.String }));
    if (result) {
      // _review_summary_input writes jq -cnS output, including the final LF.
      const hash = yield* gitOut(["hash-object", "--no-filters", "--stdin"], {
        stdin: Buffer.from(`${compact(input, true)}\n`),
      });
      if (hash.ok && hash.out && hash.out === result.fingerprint) {
        return result;
      }
    }
    return { status: "waiting", reason: "Waiting for the desk to summarize the ready stack." };
  });

export const reviewState = (stack: string, s: typeof StateStack.Type) =>
  Effect.gen(function* () {
    const repo = `${s.owner ?? null}/${s.repo ?? null}`;
    const root = s.root ?? null;
    const header = `${stack}/stack.md`;
    const rows = [];
    const cards = [];
    for (const pr of s.prs) {
      const dir = `${stack}/pr-${pr.number}/${pr.head_sha}`;
      const { status, ready } = yield* passStatus(dir, pr.thin ?? []);
      const review = yield* saved(`${dir}/review.json`, Schema.Unknown);
      const ci = yield* saved(`${dir}/ci.json`, Schema.Unknown);
      if (ready && Schema.is(Review)(review) && summaryCard(review)) {
        cards.push({ ...pr, review });
      }
      rows.push({
        ...pr,
        dir,
        status,
        pass: status.split(":", 1)[0],
        intent: Predicate.isNotNullish(at(review, "intent_analysis"))
          ? (at(review, "why") ?? null)
          : Predicate.isNotNullish(review)
            ? "Re-review for code-based intent."
            : "Awaiting code-based intent inference.",
        review: review ?? null,
        ci: ci ?? [],
        questions: questions(review),
      });
    }
    return {
      schema: "bercail.review-ui/v1",
      stack,
      repo,
      root,
      current: s.current,
      source: s.source ?? null,
      header: rows.length > 1 && (yield* isFile(header)) ? (yield* readText(header)) || null : null,
      prs: rows,
      summary:
        cards.length === rows.length
          ? yield* summary(stack, { repo, root, via: s.via ?? null, trunk: s.trunk ?? null, prs: cards })
          : { status: "waiting", reason: "Stack summary follows when every card is ready." },
    };
  });
