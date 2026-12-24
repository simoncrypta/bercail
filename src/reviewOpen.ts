// review-pr open's drafts: the questions of a PR's saved review, in the tuicr that has it.
import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem, Predicate, Schema, Stdio, Stream } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { entryAt } from "./files.ts";
import { compact, isJsonObject, jsonOf, literalAt, savedJson } from "./json.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { isFile } from "./repo.ts";
import { saved, tuicrDrafts } from "./reviewCard.ts";

const write = (bytes: Buffer) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(bytes), stdio.stdout({ endOnDone: false })));

// A successful add is not retried just because tuicr returned no usable ID.
const draftId = (reply: Schema.Json | undefined) => {
  if (isJsonObject(reply)) {
    for (const row of [reply, reply.comment]) {
      if (isJsonObject(row) && Predicate.isNotNullish(row.id) && row.id !== false) {
        return typeof row.id === "string" ? row.id : (literalAt(row, "id") ?? compact(row.id));
      }
    }
  }
  return "";
};

const asciiLower = (s: string) => s.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());

const activeSession = (list: Schema.Json | undefined, suffix: string) => {
  if (!Array.isArray(list)) {
    return undefined;
  }
  for (const row of list) {
    if (!isJsonObject(row) || row.kind !== "pr" || row.active !== true) {
      continue;
    }
    const slug = row.slug;
    if (typeof slug === "string" && !/[\0\r\n]/.test(slug) && asciiLower(slug).endsWith(suffix)) {
      return slug;
    }
  }
  return undefined;
};

const present = (path: string) => entryAt(path).pipe(Effect.catch(() => die(`cannot check ${path}`)));

const receiptText = (value: unknown) => `${JSON.stringify(value, null, 2).replaceAll("\u007f", String.raw`\u007f`)}\n`;

// The questions of DIR's review as drafts in the tuicr that opens PR within SECONDS, once.
// Bash holds the lock.
export const seedTuicr = (dir: string, repo: string, pr: number, seconds: number) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const env = yield* (yield* Env).vars;
    const tuicr = (args: Array<string>, stdin?: Buffer) =>
      proc.run("tuicr", ["review", ...args], { env, stdin }).pipe(
        Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout : undefined)),
        Effect.orElseSucceed(() => undefined),
      );

    // Even on a repeat open the new tab must have reached this PR, not another active review.
    const suffix = `:${asciiLower(repo)}/pr/${pr}`;
    let session;
    for (let i = 0; i < seconds * 2; i++) {
      const list = yield* tuicr(["list", "--repo", repo]);
      session = activeSession(yield* jsonOf(list ?? ""), suffix);
      if (session) {
        break;
      }
      yield* Effect.sleep("500 millis");
    }
    if (!session) {
      return yield* die(`tuicr did not open PR #${pr} within ${seconds}s; see its Review #${pr} tab`);
    }

    // Only an absent receipt permits new adds. An unreadable one may already record them.
    const marker = `${dir}/seeded.json`;
    if (yield* present(marker)) {
      if (!(yield* isFile(marker))) {
        return yield* die(`cannot read ${marker}`);
      }
      const fs = yield* FileSystem.FileSystem;
      const bytes = yield* fs.readFile(marker).pipe(Effect.catch(() => die(`cannot read ${marker}`)));
      yield* Console.error(`→ already seeded; delete ${marker} to seed again`);
      return yield* write(Buffer.from(bytes));
    }
    const reviewPath = `${dir}/review.json`;
    if (!(yield* present(reviewPath))) {
      return yield* write(
        Buffer.from(receiptText({ session, comments: [], note: "no review.json yet: nothing to seed" })),
      );
    }
    const review = yield* saved(reviewPath, Schema.Record(Schema.String, Schema.Unknown));
    if (!review) {
      return yield* die(`could not read questions from ${reviewPath}; repair the file or rerun the review`);
    }
    const drafts = tuicrDrafts(review);
    const args = ["add", "--session", session, "--input", "-"];
    const add = (draft: (typeof drafts)[number]) => tuicr(args, Buffer.from(`${compact(draft)}\n`));
    const comments = [];
    for (const [i, draft] of drafts.entries()) {
      let { content } = draft;
      let file = "file" in draft ? draft.file : null;
      let line = "line" in draft ? draft.line : "start_line" in draft ? draft.start_line : null;
      let out = yield* add(draft);
      if (out === undefined && file) {
        // A line outside the diff becomes a whole-PR note naming its original location.
        content = `[AI Agent] (${file}:${line ?? ""}) ${content.slice("[AI Agent] ".length)}`;
        file = null;
        line = null;
        out = yield* add({ content, type: draft.type, username: draft.username });
      }
      if (out === undefined) {
        yield* Console.error(`warning: tuicr did not take: draft ${i + 1}`);
        continue;
      }
      comments.push({ id: draftId(yield* savedJson(out)), file, line, content });
    }
    const receipt = receiptText({ session, seeded_at: yield* isoNow, comments });
    yield* writeWhole(dir, "seeded.json.", marker, receipt).pipe(Effect.catch(() => die(`cannot write ${marker}`)));
    yield* write(Buffer.from(receipt));
  }).pipe(Effect.mapError(() => new Failed()));
