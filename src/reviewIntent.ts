import { Effect, FileSystem, Schema } from "effect";
import { jsonOf, nullable } from "./json.ts";
import type { GatheredPr, reviewFlags } from "./reviewFlags.ts";

const issue = Schema.decodeUnknownEffect(
  Schema.Struct({
    number: Schema.Int,
    title: Schema.String,
    url: Schema.String,
    body: nullable(Schema.String),
  }),
);

// The prompt treats fetched issues as stronger clues than the PR's own prose.
export const intentMarkdown = (
  dir: string,
  pr: typeof GatheredPr.Type,
  { linear, thin }: ReturnType<typeof reviewFlags>,
  lockish: RegExp,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs.readFile(`${dir}/commits-${pr.number}`);
    const commits = new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
    const issues = yield* fs.readFileString(`${dir}/issues-${pr.number}.jsonl`);
    const lines = [
      `# PR #${pr.number}: ${pr.title}`,
      "",
      `- url: ${pr.url ?? null}`,
      `- author: ${pr.author?.login ?? null}`,
      `- base: ${pr.baseRefName ?? null}, head: ${pr.headRefName ?? null} @ ${pr.headRefOid ?? null}`,
      ...(pr.isDraft ? ["- draft"] : []),
      `- thin: ${thin.join(", ") || "none"}`,
      "",
      "## Comparison clues",
      "",
      "Infer intent from diff.patch first, then compare it with these clues.",
      "Issues may be loose or sloppy; commit messages are further clues.",
      "PR title/body are the weakest clues and may be stale.",
      "",
      "## Linked issues",
      "",
    ];
    if (!issues.trim()) {
      lines.push(
        pr.closingIssuesReferences?.length || linear.length
          ? "Linked issue content was not fetched; comparison is unavailable."
          : "No linked issue clues to compare; still infer intent from the code.",
      );
    }
    for (const line of issues.split("\n")) {
      if (line.trim()) {
        const row = yield* issue(yield* jsonOf(line));
        lines.push(`### #${row.number} ${row.title}`, "", row.url, "", row.body ?? "", "");
      }
    }
    if (linear.length) {
      lines.push("", "## Linear", "", `Detected, not fetched: ${linear.join(", ")}. An id alone is not issue content.`);
    }
    lines.push(
      "",
      "## Commit messages",
      "",
      /\P{White_Space}/u.test(commits) ? commits : "(none)",
      "",
      "## PR body (weak hint)",
      "",
      pr.body && /\P{White_Space}/u.test(pr.body) ? pr.body : "(empty)",
      "",
      "## Changed files",
      "",
    );
    for (const file of pr.files ?? []) {
      const kind = file.changeType.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());
      // jq's $ also matches before a final newline in a path.
      const note = lockish.test(file.path.replace(/\n$/, "")) ? " [lock or generated: name only]" : "";
      lines.push(`- ${file.path} (+${file.additions ?? null} -${file.deletions ?? null}, ${kind})${note}`);
    }
    return `${lines.join("\n")}\n`;
  });
