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

// Only the gather needs these fields. Older saved stacks still open without them.
const gatheredRow = Schema.is(Schema.Struct({ base_sha: Schema.NonEmptyString, intent: text }));

export const stackMarkdown = (s: typeof StateStack.Type) => {
  if (!s.root || !s.owner || !s.repo || !s.via || !s.trunk || !s.prs.length) {
    return undefined;
  }
  const lines = [`# Stack #${s.root} ${s.owner}/${s.repo}`, "", `via ${s.via}, trunk ${s.trunk}`, ""];
  const intents = [];
  for (const [i, pr] of s.prs.entries()) {
    if (!gatheredRow(pr)) {
      return undefined;
    }
    const base = `${pr.base ?? null} @ ${pr.base_sha.slice(0, 7)}`;
    const head = `${pr.head ?? null} @ ${pr.head_sha.slice(0, 7)}`;
    lines.push(`${i + 1}. #${pr.number} ${pr.title ?? null} — base ${base} — head ${head}`);
    intents.push(`- #${pr.number}: ${(pr.intent === "" ? pr.title : pr.intent) ?? null}`);
  }
  return [...lines, "", "## Intent", "", ...intents, ""].join("\n");
};

const texts = Schema.Array(Schema.String);
export const validSummary = Schema.is(
  Schema.Struct({ overview: Schema.NonEmptyString, order: texts, risks: texts, start_here: texts }),
);

// The renderer tolerates incomplete cards. A pass or summary must not.
const validEvidence = (e: typeof Evidence.Type) =>
  !e.file.startsWith("/") &&
  !e.file.split("/").includes("..") &&
  (Predicate.isNullish(e.line) || e.line > 0) &&
  (Predicate.isNullish(e.end_line) || (Predicate.isNotNullish(e.line) && e.end_line >= e.line)) &&
  (Predicate.isNullish(e.side) || e.side === "old" || e.side === "new");

const kinds = new Set(["approach", "scope", "dependency", "schema", "api", "behavior", "migration", "flag"]);
export const validReply = (r: unknown): r is typeof Review.Type => {
  if (!Schema.is(Review)(r) || typeof r.why !== "string" || r.questions?.some((q) => typeof q === "string")) {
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
      const hash = yield* gitOut(["hash-object", "--no-filters", "--stdin"], { stdin: summaryBytes(input) });
      if (hash.ok && hash.out && hash.out === result.fingerprint) {
        return result;
      }
    }
    return { status: "waiting", reason: "Waiting for the desk to summarize the ready stack." };
  });

// Older summary fingerprints hash jq -cnS output, including its final LF.
export const summaryBytes = (input: unknown) => Buffer.from(`${compact(input, true)}\n`);

// Each card is read once: hash exactly what the desk or Stack tab sees.
export const snapshot = (stack: string, s: typeof StateStack.Type) =>
  Effect.gen(function* () {
    const repo = `${s.owner ?? null}/${s.repo ?? null}`;
    const root = s.root ?? null;
    const runs = [];
    const cards = [];
    for (const pr of s.prs) {
      const dir = `${stack}/pr-${pr.number}/${pr.head_sha}`;
      const { status, ready } = yield* passStatus(dir, pr.thin ?? []);
      const review = yield* saved(`${dir}/review.json`, Schema.Unknown);
      runs.push({ pr, dir, status, review });
      if (ready && validReply(review)) {
        cards.push({ ...pr, review });
      }
    }
    const input =
      cards.length === runs.length ? { repo, root, via: s.via ?? null, trunk: s.trunk ?? null, prs: cards } : undefined;
    return { repo, root, runs, input };
  });

export const reviewState = (stack: string, s: typeof StateStack.Type) =>
  Effect.gen(function* () {
    const { repo, root, runs, input } = yield* snapshot(stack, s);
    const header = `${stack}/stack.md`;
    const rows = [];
    for (const { pr, dir, status, review } of runs) {
      const ci = yield* saved(`${dir}/ci.json`, Schema.Unknown);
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
      summary: input
        ? yield* summary(stack, input)
        : { status: "waiting", reason: "Stack summary follows when every card is ready." },
    };
  });
