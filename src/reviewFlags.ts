import { Schema } from "effect";
import { nullable } from "./json.ts";

export const Order = Schema.Struct({
  via: Schema.NonEmptyString,
  trunk: Schema.NonEmptyString,
  numbers: Schema.NonEmptyArray(Schema.Int.check(Schema.isGreaterThan(0))),
});

export const reviewOid = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const optionalText = nullable(Schema.String);
const closingIssue = Schema.NullOr(Schema.Struct({ number: nullable(Schema.Int) }));
export const GatheredPr = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: optionalText,
  url: optionalText,
  author: nullable(Schema.Struct({ login: optionalText })),
  baseRefName: optionalText,
  baseRefOid: optionalText,
  headRefName: optionalText,
  headRefOid: Schema.String,
  isDraft: nullable(Schema.Boolean),
  closingIssuesReferences: nullable(Schema.Array(closingIssue)),
  files: nullable(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        additions: nullable(Schema.Int),
        deletions: nullable(Schema.Int),
        changeType: Schema.String,
      }),
    ),
  ),
});

const reserved = /^(UTF|SHA|ISO|RFC|CVE|GPT|HTTP|TLS|SSL|PEP|ES|MD|PR|CI|ID)-/;
// grep's word boundaries in UTF-8 include letters outside ASCII. JS \b does not.
const issue = /(?<![\p{Alphabetic}\p{Nd}_])[A-Z][A-Z0-9]{1,5}-[0-9]{1,6}(?![\p{Alphabetic}\p{Nd}_])/gu;
// jq's word boundary counts Latin-1 superscripts and fractions as word
// characters, but not all numbers (e.g. ① in "①Part 2/3").
const part =
  /(?<![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}¹²³¼½¾])(?:part|pr)\p{White_Space}*\p{Nd}+\p{White_Space}*(?:of|\/)\p{White_Space}*\p{Nd}+/giu;
const normalize = (s: string) =>
  s
    .replaceAll(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .toLowerCase();

const reviewFlags = (pr: typeof GatheredPr.Type) => {
  // Only a branch segment's leading ID is case insensitive. Scan the raw body
  // for links even when a template comment hides them from the thin check.
  const branch = (pr.headRefName ?? "").split("/").map((s) => s.match(/^[a-z]{2,6}-\d+/i)?.[0]?.toUpperCase());
  const ids = [pr.title, pr.body, ...branch].join("\n").match(issue) ?? [];
  const linear = [...new Set(ids.filter((id) => !reserved.test(id)))].sort();

  const title = normalize(pr.title);
  const body = (pr.body ?? "").replaceAll(/<!--[\s\S]*?-->/g, "");
  const text = normalize(body);
  const thin = [];
  if (!text) {
    thin.push("empty_body");
  } else if (title.includes(text)) {
    thin.push("restates_title");
  }
  if (!pr.closingIssuesReferences?.length && !linear.length) {
    thin.push("no_linked_issue");
  }
  const rest = body.replaceAll(part, "");
  if (rest !== body) {
    const detail = normalize(rest);
    if (!detail || detail === title) {
      thin.push("part_n_of_m_only");
    }
  }
  return { linear, thin };
};

export const pendingIntent = "Awaiting code-based intent inference.";

// The diff's pinned base can be the previous PR's head, not the forge's baseRefOid.
export const stackRow = (pr: typeof GatheredPr.Type, base: string) => ({
  number: pr.number,
  title: pr.title,
  author: pr.author?.login ?? null,
  url: pr.url ?? null,
  draft: pr.isDraft ?? null,
  base: pr.baseRefName ?? null,
  head: pr.headRefName ?? null,
  head_sha: pr.headRefOid,
  base_sha: base,
  linked: (pr.closingIssuesReferences ?? []).map((ref) => ref?.number ?? null),
  ...reviewFlags(pr),
  intent: pendingIntent,
});
