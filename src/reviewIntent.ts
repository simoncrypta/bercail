import { Effect, FileSystem, Schema } from "effect";
import { jsonOf, nullable } from "./json.ts";
import type { GatheredPr, stackRow } from "./reviewFlags.ts";
import { lockish } from "./reviewSnapshot.ts";

const issue = Schema.decodeUnknownEffect(
  Schema.Struct({
    number: Schema.Int,
    title: Schema.String,
    url: Schema.String,
    body: nullable(Schema.String),
  }),
);

// The prompt treats fetched issues as stronger clues than the PR's own prose.
export const intentMarkdown = (dir: string, { body, files }: typeof GatheredPr.Type, pr: ReturnType<typeof stackRow>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs.readFile(`${dir}/commits-${pr.number}`);
    const commits = new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
    const issues = yield* fs.readFileString(`${dir}/issues-${pr.number}.jsonl`);
    const lines = [
      `# PR #${pr.number}: ${pr.title}`,
      "",
      `- url: ${pr.url}`,
      `- author: ${pr.author}`,
      `- base: ${pr.base}, head: ${pr.head} @ ${pr.head_sha}`,
      ...(pr.draft ? ["- draft"] : []),
      `- thin: ${pr.thin.join(", ") || "none"}`,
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
        pr.linked.length || pr.linear.length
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
    if (pr.linear.length) {
      lines.push(
        "",
        "## Linear",
        "",
        `Detected, not fetched: ${pr.linear.join(", ")}. An id alone is not issue content.`,
      );
    }
    lines.push(
      "",
      "## Commit messages",
      "",
      /\P{White_Space}/u.test(commits) ? commits : "(none)",
      "",
      "## PR body (weak hint)",
      "",
      body && /\P{White_Space}/u.test(body) ? body : "(empty)",
      "",
      "## Changed files",
      "",
    );
    for (const file of files ?? []) {
      const kind = file.changeType.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());
      // jq's $ also matches before a final newline in a path.
      const note = lockish.test(file.path.replace(/\n$/, "")) ? " [lock or generated: name only]" : "";
      lines.push(`- ${file.path} (+${file.additions ?? null} -${file.deletions ?? null}, ${kind})${note}`);
    }
    return `${lines.join("\n")}\n`;
  });
