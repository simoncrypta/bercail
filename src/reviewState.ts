// The Stack tab reads the same saved cards as review-pr card, plus the summary
// made by the desk. A new pass can replace a card without changing its SHA.
import { Buffer } from "node:buffer";
import { Effect, Predicate, Schema } from "effect";
import { readText } from "./files.ts";
import { gitOut } from "./git.ts";
import { at, compact, nullable } from "./json.ts";
import { isFile } from "./repo.ts";
import type { Evidence } from "./reviewCard.ts";
import { passStatus, questions, Review, reviewLock, ReviewPr, saved, savedPass } from "./reviewCard.ts";
import type { stackRow } from "./reviewFlags.ts";
import { pendingIntent } from "./reviewFlags.ts";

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

export const runName = (sha: string) => {
  const name = sha.replace(/\/+$/, "");
  return !!name && name !== "." && name !== ".." && !name.includes("/");
};

export const savedStack = (file: string) =>
  saved(file, StateStack).pipe(Effect.map((s) => (s?.prs.every((row) => runName(row.head_sha)) ? s : undefined)));

export const stackMarkdown = (s: {
  root: number;
  owner: string;
  repo: string;
  via: string;
  trunk: string;
  prs: ReadonlyArray<ReturnType<typeof stackRow>>;
}) => {
  const lines = [`# Stack #${s.root} ${s.owner}/${s.repo}`, "", `via ${s.via}, trunk ${s.trunk}`, ""];
  const intents = [];
  for (const [i, pr] of s.prs.entries()) {
    const base = `${pr.base} @ ${pr.base_sha.slice(0, 7)}`;
    const head = `${pr.head} @ ${pr.head_sha.slice(0, 7)}`;
    lines.push(`${i + 1}. #${pr.number} ${pr.title} — base ${base} — head ${head}`);
    intents.push(`- #${pr.number}: ${pr.intent}`);
  }
  return [...lines, "", "## Intent", "", ...intents, ""].join("\n");
};

const buckets = Schema.Array(Schema.NullOr(Schema.Struct({ bucket: text })));
const ciCounts = (dir: string) =>
  Effect.gen(function* () {
    const checks = yield* saved(`${dir}/ci.json`, buckets);
    const counts = new Map<string, number>();
    for (const check of checks ?? []) {
      const bucket = check?.bucket ?? "pending";
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return Object.fromEntries(counts);
  });

// By report time the pass may have finished or another gather may have replaced its head.
export const reviewReport = (stack: string, s: typeof StateStack.Type, url: string, startedDirs: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const prs = [];
    for (const pr of s.prs) {
      const dir = `${stack}/pr-${pr.number}/${pr.head_sha}`;
      let pass = "started";
      if (!startedDirs.has(dir)) {
        const { lock, ready } = yield* savedPass(dir);
        pass = lock === "live" ? "running" : ready ? "done" : "waiting";
      }
      const review = yield* saved(`${dir}/review.json`, Schema.Unknown);
      const why = at(review, "why");
      prs.push({
        number: pr.number,
        title: pr.title ?? null,
        author: pr.author ?? null,
        url: pr.url ?? null,
        head_sha: pr.head_sha,
        dir,
        summary:
          Predicate.isNotNullish(at(review, "intent_analysis")) && typeof why === "string"
            ? why.replace(/\n+$/, "")
            : pendingIntent,
        linked: at(pr, "linked") ?? null,
        linear: at(pr, "linear") ?? null,
        ci: yield* ciCounts(dir),
        thin: pr.thin ?? [],
        pass,
      });
    }
    const passes = new Set(prs.map((pr) => pr.pass));
    const pass = ["started", "running", "waiting"].find((status) => passes.has(status)) ?? "done";
    return {
      schema: "bercail.review-pr/v1",
      url,
      repo: `${s.owner ?? null}/${s.repo ?? null}`,
      stack,
      worktree: at(s, "worktree") ?? null,
      space: at(s, "space") ?? null,
      prs,
      thin: prs.some((pr) => pr.thin.length > 0),
      pass,
      next: pass === "waiting" ? `bercail review-pr run --stack ${stack}` : null,
      gather_s: at(s, "gather_s") ?? null,
    };
  });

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
      if ((yield* hashOf(summaryBytes(input))) === result.fingerprint) {
        return result;
      }
    }
    return { status: "waiting", reason: "Waiting for the desk to summarize the ready stack." };
  });

// Older summary fingerprints hash jq -cnS output, including its final LF.
export const summaryBytes = (input: unknown) => Buffer.from(`${compact(input, true)}\n`);

// git's blob id of BYTES, or nothing when git fails.
export const hashOf = (bytes: Buffer) =>
  Effect.map(gitOut(["hash-object", "--no-filters", "--stdin"], { stdin: bytes }), (hash) =>
    hash.ok && hash.out ? hash.out : undefined,
  );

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
            : pendingIntent,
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
