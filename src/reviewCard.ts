import { Effect, FileSystem, Schema } from "effect";
import { readText } from "./files.ts";
import { jsonOf, nullable } from "./json.ts";
import { Processes } from "./platform/capabilities.ts";
import { isFile } from "./repo.ts";

// Older passes have no intent analysis or description. Like state and open,
// accept whole-PR questions as either plain strings or objects with text.
const text = nullable(Schema.String);
export const ReviewPr = Schema.Struct({
  number: Schema.Int,
  head_sha: Schema.String,
  title: text,
  author: text,
  base: text,
  head: text,
  url: text,
  draft: nullable(Schema.Boolean),
  thin: nullable(Schema.Array(Schema.String)),
});
const Evidence = Schema.Struct({
  file: Schema.String,
  line: nullable(Schema.Int),
  end_line: nullable(Schema.Int),
});
const evidence = Schema.Array(Evidence);
const Question = Schema.Struct({ text: Schema.String });
const Review = Schema.Struct({
  why: text,
  why_source: text,
  intent_analysis: nullable(
    Schema.Struct({
      confidence: Schema.String,
      evidence,
      assessment: Schema.String,
      clues: Schema.Array(Schema.Struct({ alignment: Schema.String, source: Schema.String, detail: Schema.String })),
    }),
  ),
  decisions: Schema.Array(
    Schema.Struct({
      kind: text,
      statement: text,
      evidence: nullable(evidence),
      stated: text,
      fits_intent: text,
      alternative: text,
      question: text,
    }),
  ),
  unmet_intent: nullable(Schema.Array(Schema.Struct({ promise: Schema.String, source: text, question: text }))),
  description: nullable(
    Schema.Struct({
      grade: Schema.String,
      template: Schema.String,
      missing: Schema.Array(Schema.String),
      contradictions: Schema.Array(
        Schema.Struct({ claim: Schema.String, detail: Schema.String, evidence: nullable(evidence) }),
      ),
      questions: nullable(Schema.Array(Question)),
    }),
  ),
  questions: nullable(Schema.Array(Schema.Union([Question, Schema.String]))),
});
const Checks = Schema.Array(Schema.Struct({ name: text, bucket: text, workflow: text, link: text }));
const Pass = Schema.Struct({ status: Schema.String, reason: text, summary: text });

const saved = <A>(file: string, schema: Schema.Decoder<A>) =>
  Effect.gen(function* () {
    if (!(yield* isFile(file))) {
      return undefined;
    }
    return yield* readText(file).pipe(
      Effect.flatMap(jsonOf),
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.orElseSucceed(() => undefined),
    );
  });

const passStatus = (dir: string, thin: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pid = yield* fs.readLink(`${dir}/pass.lock`).pipe(Effect.orElseSucceed(() => undefined));
    if (
      pid &&
      /^\d+$/.test(pid) &&
      (yield* (yield* Processes).alive(Number(pid)).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return "running";
    }
    const run = yield* saved(`${dir}/run.json`, Pass);
    if (run) {
      const detail = run.status === "ready" ? (run.summary ?? null) : (run.reason ?? run.summary ?? "");
      return `${run.status}: ${detail}`.replace(/\n+$/, "");
    }
    if (pid !== undefined) {
      return "failed: the pass stopped before it finished; bercail review-pr run";
    }
    return thin.length ? `waiting: thin (${thin.join(", ")}); bercail review-pr run` : "waiting: bercail review-pr run";
  });

const location = (at?: typeof Evidence.Type) => {
  if (!at) {
    return "";
  }
  if (!at.line) {
    return at.file;
  }
  return `${at.file}:${at.line}${at.end_line && at.end_line !== at.line ? `-${at.end_line}` : ""}`;
};

const decisions = (r: typeof Review.Type) => {
  const intent = r.intent_analysis;
  const lines = [
    intent ? "Inferred intent (best guess)" : "Saved review context (Re-review for code-based intent)",
    `  ${r.why ?? "(not given)"}${typeof r.why_source === "string" ? `  [${r.why_source}]` : ""}`,
  ];
  if (intent) {
    lines.push(
      `  Confidence: ${intent.confidence}`,
      `  Evidence: ${intent.evidence.map(location).join(", ")}`,
      `  Right thing to build: ${intent.assessment}`,
      "",
      "Clue comparison",
    );
    for (const c of intent.clues) {
      lines.push(`  ${c.alignment} · ${c.source}: ${c.detail}`);
    }
  }
  // The same seeding order as tuicr: decisions, unmet intent, description, PR.
  const questions: Array<string> = [];
  const ask = (q: string | null | undefined, at?: string) => {
    if (typeof q === "string") {
      questions.push(`  ${questions.length + 1}. ${at ?? "(whole PR)"}  ${q}`);
    }
  };
  const undocumented = r.decisions.filter((d) => typeof d.stated !== "string").length;
  lines.push("", `Decisions (${r.decisions.length}, ${undocumented} undocumented)`);
  for (const [i, d] of r.decisions.entries()) {
    const at = location(d.evidence?.[0]);
    lines.push(
      `  ${i + 1}. [${d.kind ?? "?"}] ${d.statement ?? ""}`,
      `     ${at}  ${typeof d.stated === "string" ? `stated: ${d.stated}` : "UNDOCUMENTED"} · fits intent: ${d.fits_intent ?? "unclear"}`,
    );
    if (typeof d.alternative === "string") {
      lines.push(`     over: ${d.alternative}`);
    }
    ask(d.question, d.evidence?.[0] && at);
  }
  if (r.unmet_intent?.length) {
    lines.push("", "Intent with no change");
    for (const u of r.unmet_intent) {
      lines.push(`  - ${u.promise}${typeof u.source === "string" ? `  [${u.source}]` : ""}`);
      ask(u.question);
    }
  }
  const desc = r.description;
  if (desc) {
    lines.push("", `Description: ${desc.grade}${desc.template === "none" ? "" : ` · template ${desc.template}`}`);
    if (desc.missing.length) {
      lines.push(`  Missing: ${desc.missing.join(", ")}`);
    }
    for (const c of desc.contradictions) {
      const at = location(c.evidence?.[0]);
      lines.push(`  Contradicts the diff: ${c.claim}${at ? `  [${at}]` : ""}`, `     ${c.detail}`);
    }
    for (const q of desc.questions ?? []) {
      ask(q.text);
    }
  }
  for (const q of r.questions ?? []) {
    ask(typeof q === "string" ? q : q.text);
  }
  return questions.length ? lines.concat("", "Questions for the author", questions) : lines;
};

const order = ["fail", "pending", "cancel", "pass", "skipping"];
const checks = (ci: typeof Checks.Type) => {
  if (!ci.length) {
    return ["CI  no checks"];
  }
  const counts = order.flatMap((bucket) => {
    const count = ci.filter((c) => (c.bucket ?? "pending") === bucket).length;
    return count ? [`${count} ${bucket}`] : [];
  });
  const rank = (c: (typeof Checks.Type)[number]) => {
    const index = order.indexOf(c.bucket ?? "pending");
    return index < 0 ? order.length : index;
  };
  const lines = [`CI  ${counts.join(" · ")}`];
  for (const c of [...ci].sort((a, b) => rank(a) - rank(b))) {
    const bucket = Array.from(c.bucket ?? "pending")
      .slice(0, 8)
      .join("")
      .padEnd(8);
    const link = (c.bucket === "fail" || c.bucket === "pending") && c.link ? `  ${c.link}` : "";
    lines.push(`  ${bucket} ${c.name ?? null}${c.workflow ? ` (${c.workflow})` : ""}${link}`);
  }
  return lines;
};

export const reviewCard = (pr: typeof ReviewPr.Type, dir: string) =>
  Effect.gen(function* () {
    const review = yield* saved(`${dir}/review.json`, Review);
    const ci = yield* saved(`${dir}/ci.json`, Checks);
    const thin = pr.thin ?? [];
    const lines = [
      `PR #${pr.number}  ${pr.title ?? null}`,
      `by ${pr.author ?? null} · ${pr.base ?? null} ← ${pr.head ?? null} · ${pr.head_sha.slice(0, 7)}${pr.draft ? " · draft" : ""}`,
      pr.url ?? "null",
    ];
    if (thin.length) {
      lines.push(`thin: ${thin.join(", ")}`);
    }
    const body = review ? decisions(review) : [`Decisions pass: ${yield* passStatus(dir, thin)}`];
    return [
      ...lines,
      "",
      ...body,
      "",
      ...checks(ci ?? []),
      "",
      "[t] tuicr with these questions as [AI Agent] drafts · [o] open in the browser",
    ].join("\n");
  });
