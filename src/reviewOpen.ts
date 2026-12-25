// review-pr open: a PR in tuicr, in a tab of its review space, seeded with the questions
// of its saved review. An Origin PR opens in the browser.
import { Buffer } from "node:buffer";
import { open as openFile } from "node:fs/promises";
import { Config, Console, Effect, FileSystem, Option, Predicate, Schema, Stdio, Stream } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { entryAt, readText } from "./files.ts";
import { heedSigint } from "./git.ts";
import { herdr, herdrQuiet, spaceTabs } from "./herdr.ts";
import { at, compact, isJsonObject, jsonOf, literalAt, pretty, savedJson } from "./json.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";
import { isFile } from "./repo.ts";
import { saved, tuicrDrafts } from "./reviewCard.ts";
import { withReviewLock } from "./reviewLock.ts";
import { runningSpace } from "./reviewSpace.ts";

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

// The questions of DIR's review as drafts in the tuicr that opened PR, once.
const seed = (dir: string, repo: string, pr: number, seconds: number) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const env = yield* (yield* Env).vars;
    const tuicr = (args: Array<string>, stdin?: Buffer) =>
      proc.run("tuicr", ["review", ...args], { env, stdin, keepOutputOnSignal: true }).pipe(
        Effect.flatMap(heedSigint),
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

export const need = (bin: string) =>
  Effect.gen(function* () {
    if (Option.isNone(yield* (yield* Which).find(bin))) {
      return yield* die(`review-pr needs ${bin} on PATH`);
    }
  });

// The space's "Review #N" tab on tuicr pr N, made fresh: one tuicr per review space, so
// any Review tab goes first. A tab can't tell whether its tuicr still runs, and tuicr
// keeps the drafts in its session, not in the tab.
const reviewTab = (space: string, pr: number, wt: string) =>
  Effect.gen(function* () {
    for (const tab of yield* spaceTabs(space)) {
      const [id, name] = [at(tab, "id"), at(tab, "name")];
      if (typeof id === "string" && typeof name === "string" && /^Review($| #)/.test(name)) {
        yield* herdrQuiet(["do", "tab.close", "--id", id, "--confirmed", "true"]);
      }
    }
    const argv = ["tuicr", "pr", String(pr), "--no-update-check"];
    const made = yield* herdr(["do", "tab.new", compact({ space, name: `Review #${pr}`, folder: wt, argv })]);
    if (made.exitCode !== 0) {
      return yield* die(`herdr-app did not open the Review #${pr} tab`);
    }
  });

// tuicr pr supports GitHub and GitLab, not Origin. Keep this forge-native.
const openOrigin = (dir: string, repo: string, pr: number) =>
  Effect.gen(function* () {
    yield* need("origin");
    // BERCAIL_ROOT is this program's own.
    const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
    const proc = yield* Proc;
    // Not a pipe: the browser origin starts could hold it open.
    const opened = yield* Effect.acquireUseRelease(
      Effect.tryPromise(() => openFile("/dev/null", "w")),
      ({ fd }) =>
        proc.run("origin", ["pr", "view", String(pr), "-R", repo, "--web"], {
          env,
          stdoutFd: fd,
          stderrFd: 2,
          keepOutputOnSignal: true,
        }),
      (file) => Effect.promise(() => file.close()),
    ).pipe(Effect.flatMap(heedSigint), Effect.option);
    if (Option.isNone(opened) || opened.value.exitCode !== 0) {
      return yield* die(`could not open Origin PR #${pr}`);
    }
    const view = yield* jsonOf(yield* readText(`${dir}/pr.json`).pipe(Effect.orElseSucceed(() => "")));
    if (view === undefined) {
      yield* Console.error(`warning: cannot read ${dir}/pr.json, so the url is left out`);
    }
    const note = "Origin opened in the browser; review cards remain in the local context, not seeded into tuicr.";
    yield* Console.log(pretty({ number: pr, url: at(view, "url") ?? "", context: dir, note }));
  });

export const openReview = (pr: {
  readonly stack: string;
  readonly dir: string;
  readonly number: number;
  readonly worktree: string;
  readonly origin: boolean;
  readonly owner: string | null | undefined;
  readonly repo: string | null | undefined;
}) =>
  Effect.gen(function* () {
    const { stack, dir, number, worktree, owner, repo } = pr;
    if (!owner || !repo) {
      return yield* die(`missing owner or repo in ${stack}/stack.json; run review-pr <url> again`);
    }
    if (pr.origin) {
      return yield* openOrigin(dir, `${owner}/${repo}`, number);
    }
    yield* need("tuicr");
    const seconds = yield* Config.Int("BERCAIL_REVIEW_OPEN_WAIT").pipe(
      Config.withDefault(60),
      Effect.catch(() => die("BERCAIL_REVIEW_OPEN_WAIT takes a number of seconds")),
    );
    const open = Effect.gen(function* () {
      const space = yield* runningSpace(stack, worktree, `open ${number}`);
      yield* reviewTab(space, number, worktree);
      yield* seed(dir, `${owner}/${repo}`, number, seconds);
    });
    // One try: a second open would add the drafts twice.
    return yield* withReviewLock(`${dir}/open`, 0, `PR #${number} is already being opened in tuicr`, open);
  });
