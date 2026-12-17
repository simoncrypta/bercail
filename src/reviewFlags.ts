import { Schema } from "effect";
import { nullable } from "./json.ts";

const optionalText = nullable(Schema.String);
export const GatheredPr = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: optionalText,
  url: optionalText,
  author: nullable(Schema.Struct({ login: optionalText })),
  baseRefName: optionalText,
  headRefName: optionalText,
  headRefOid: optionalText,
  isDraft: nullable(Schema.Boolean),
  closingIssuesReferences: nullable(Schema.Array(Schema.Unknown)),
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

export const reviewFlags = (pr: typeof GatheredPr.Type) => {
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
