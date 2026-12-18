// lib/review.sh still runs the desk. Both sides use the same card checks.
import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem, Predicate, Schema, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { readText, realPath, writeText } from "../files.ts";
import { gitOut } from "../git.ts";
import { compact, isJsonObject, literalAt, nullable, savedJson } from "../json.ts";
import { isoNow } from "../notify/inbox.ts";
import { Env, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { isFile } from "../repo.ts";
import { reviewCard, reviewLock, saved, tuicrDrafts } from "../reviewCard.ts";
import { reviewChecks } from "../reviewChecks.ts";
import { GatheredPr, Order, stackRow } from "../reviewFlags.ts";
import { intentMarkdown } from "../reviewIntent.ts";
import { passResult, summaryResult } from "../reviewPass.ts";
import { reviewReport, reviewState, snapshot, Stack, stackMarkdown, StateStack, summaryBytes } from "../reviewState.ts";
import { die } from "./config.ts";
import { Failed, usage } from "./failed.ts";
import { reviewForge } from "./reviewForge.ts";
import { reviewGit } from "./reviewGit.ts";

const runName = (sha: string) => {
  const name = sha.replace(/\/+$/, "");
  return !!name && name !== "." && name !== ".." && !name.includes("/");
};

const savedStack = (file: string) =>
  saved(file, StateStack).pipe(Effect.map((s) => (s?.prs.every((row) => runName(row.head_sha)) ? s : undefined)));

// A short write must not leave the desk using a partial result or snapshot.
const write = (bytes: Buffer) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(bytes), stdio.stdout({ endOnDone: false })));

const writeResult = (value: unknown) => write(Buffer.from(`${compact(value)}\n`));

const result = Command.make(
  "pass-result",
  { dir: Argument.String("dir"), pr: Argument.Int("pr"), sha: Argument.String("sha"), rc: Argument.Int("rc") },
  ({ dir, pr, sha, rc }) =>
    passResult(dir, pr, sha, rc).pipe(
      Effect.flatMap(writeResult),
      Effect.mapError(() => new Failed()),
    ),
);

const summary = Command.make(
  "summary-result",
  {
    stack: Argument.String("stack"),
    fingerprint: Argument.String("fingerprint"),
    session: Argument.String("session"),
    rc: Argument.Int("rc"),
  },
  ({ stack, fingerprint, session, rc }) =>
    summaryResult(stack, fingerprint, session, rc).pipe(
      Effect.flatMap(writeResult),
      Effect.mapError(() => new Failed()),
    ),
);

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

const seed = Command.make(
  "seed",
  { dir: Argument.String("dir"), session: Argument.String("session") },
  ({ dir, session }) =>
    Effect.gen(function* () {
      const review = yield* saved(`${dir}/review.json`, Schema.Record(Schema.String, Schema.Unknown));
      if (!review) {
        return yield* new Failed();
      }
      const proc = yield* Proc;
      const env = yield* (yield* Env).vars;
      const drafts = tuicrDrafts(review);
      const add = (draft: (typeof drafts)[number]) =>
        proc
          .run("tuicr", ["review", "add", "--session", session, "--input", "-"], {
            env,
            stdin: Buffer.from(`${compact(draft)}\n`),
          })
          .pipe(
            Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout : undefined)),
            Effect.orElseSucceed(() => undefined),
          );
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
      const receipt = { session, seeded_at: yield* isoNow, comments };
      yield* write(Buffer.from(`${JSON.stringify(receipt, null, 2).replaceAll("\u007f", String.raw`\u007f`)}\n`));
    }).pipe(Effect.mapError(() => new Failed())),
);

// Only write in gather scratch. Bash publishes after the entire stack succeeds.
const prepare = Command.make(
  "prepare",
  {
    dir: Argument.String("dir"),
    host: Argument.String("host"),
    owner: Argument.String("owner"),
    repo: Argument.String("repo"),
    git: Argument.String("git"),
    worktree: Argument.String("worktree"),
    source: Argument.String("source"),
  },
  ({ dir, host, owner, repo, git, worktree, source }) =>
    Effect.gen(function* () {
      const order = yield* saved(`${dir}/order.json`, Order);
      if (!order || !host || !owner || !repo || !git || !worktree || !source) {
        return yield* new Failed();
      }
      const { via, trunk, numbers } = order;
      const root = numbers[0];
      const save = (name: string, text: string) => writeText(`${dir}/${name}`, text, { mode: 0o600, flag: "wx" });
      const prs = [];
      for (const n of numbers) {
        const pr = yield* saved(`${dir}/pr-${n}.json`, GatheredPr);
        const base = (yield* readText(`${dir}/base-${n}`)).replace(/\n+$/, "");
        if (pr?.number !== n || !runName(pr.headRefOid) || !base || /\s/.test(base)) {
          return yield* new Failed();
        }
        const raw = yield* readText(`${dir}/checks-${n}.json`);
        const ci = yield* reviewChecks(git, raw, pr);
        if (ci === undefined) {
          return yield* die(
            `could not read ${git === "origin" ? "Origin checks" : "GitHub check rollup"} for PR #${n}`,
          );
        }
        const row = stackRow(pr, base);
        const md = yield* intentMarkdown(dir, pr, row);
        yield* save(`ci-${n}.json`, ci);
        yield* save(`intent-${n}.md`, md);
        prs.push(row);
      }
      const stack = {
        schema: "bercail.stack/v1",
        host,
        owner,
        repo,
        git,
        via,
        trunk,
        root,
        current: root,
        worktree,
        source,
        space: null,
        gathered_at: yield* isoNow,
        prs,
      };
      yield* save("stack.json", `${JSON.stringify(stack, null, 2)}\n`);
      yield* save("stack.md", stackMarkdown(stack));
    }).pipe(Effect.mapError(() => new Failed())),
);

// An unreadable display field must not cause a ready pass to run again.
const Ready = Schema.Struct({ status: Schema.Literal("ready") });
const eligible = Command.make("eligible", { stack: Argument.String("stack") }, ({ stack }) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.length) {
      return yield* new Failed();
    }
    const seen = new Set<number>();
    const pairs = [];
    for (const { number, head_sha, thin } of data.prs) {
      if (!thin || number <= 0 || seen.has(number) || head_sha.includes("\0")) {
        return yield* new Failed();
      }
      seen.add(number);
      const dir = `${stack}/pr-${number}/${head_sha}`;
      if (thin.length || (yield* reviewLock(`${dir}/pass.lock`)) === "live") {
        continue;
      }
      if (!(yield* saved(`${dir}/run.json`, Ready))) {
        pairs.push(`${number}\0${head_sha}\0`);
      }
    }
    yield* write(Buffer.from(pairs.join("")));
  }).pipe(Effect.mapError(() => new Failed())),
);

const report = Command.make(
  "report",
  {
    stack: Argument.String("stack"),
    url: Argument.String("url"),
    startedDirs: Argument.String("run-dir").pipe(Argument.variadic()),
  },
  ({ stack, url, startedDirs }) =>
    Effect.gen(function* () {
      const data = yield* savedStack(`${stack}/stack.json`);
      if (!data?.prs.length) {
        return yield* new Failed();
      }
      yield* writeResult(yield* reviewReport(stack, data, url, new Set(startedDirs)));
    }).pipe(Effect.mapError(() => new Failed())),
);

const summaryInput = Command.make("summary-input", { stack: Argument.String("stack") }, ({ stack }) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.some((pr) => pr.number === data.current)) {
      return yield* new Failed();
    }
    const { input } = yield* snapshot(stack, data);
    if (!input) {
      return yield* new Failed();
    }
    yield* write(summaryBytes(input));
  }).pipe(Effect.mapError(() => new Failed())),
);

// Bash prints the logical working directory, including a symlink the caller
// came through. PWD inherited from a caller that changed cwd can be stale.
const localStack = Effect.gen(function* () {
  if (yield* isFile("stack.json")) {
    const pwd = yield* variable("PWD");
    return pwd?.startsWith("/") && (yield* realPath(pwd).pipe(Effect.orElseSucceed(() => ""))) === process.cwd()
      ? pwd
      : process.cwd();
  }
  const gitDir = yield* gitOut(["rev-parse", "--absolute-git-dir"], { quiet: true });
  const marker = `${gitDir.out}/bercail-review-stack`;
  if (!gitDir.ok || !(yield* isFile(marker))) {
    return "";
  }
  return (yield* readText(marker).pipe(Effect.orElseSucceed(() => ""))).replace(/\n+$/, "");
});

const LoadStack = Schema.Struct({
  ...StateStack.fields,
  worktree: nullable(Schema.String),
  git: nullable(Schema.String),
});

const read = (sub: "dir" | "card" | "state" | "load") =>
  Command.make(
    sub,
    {
      words: Argument.String("word").pipe(Argument.variadic()),
    },
    ({ words }) =>
      Effect.gen(function* () {
        let stack = yield* variable("BERCAIL_REVIEW_STACK");
        let head = "";
        let number: string | undefined;
        for (let i = 0; i < words.length; i++) {
          const word = words[i] ?? "";
          if (word === "--stack" || word === "--head") {
            const value = words[++i];
            if (value === undefined) {
              return yield* usage(`error: ${word} needs a value`);
            }
            if (word === "--stack") {
              stack = value;
            } else {
              head = value;
            }
          } else if (/^[0-9]+$/.test(word)) {
            number = word;
          } else {
            return yield* usage(`error: unknown argument: ${word}`);
          }
        }
        if (!stack) {
          stack = yield* localStack;
        }
        const file = `${stack}/stack.json`;
        if (!stack || !(yield* isFile(file))) {
          return yield* die("no review stack here; pass --stack DIR (bercail review-pr <url> prints it)");
        }
        const data = yield* sub === "state" ? savedStack(file) : saved(file, Stack);
        if (!data) {
          return yield* die(`cannot read review stack at ${file}`);
        }
        const n = number ?? String(data.current);
        const pr = data.prs.find((row) => String(row.number) === n);
        if (!pr?.head_sha) {
          return yield* die(`PR #${n} is not in the stack at ${stack}`);
        }
        const sha = head || pr.head_sha;
        const dir = `${stack}/pr-${n}/${sha}`;
        const fs = yield* FileSystem.FileSystem;
        if (
          !runName(sha) ||
          !(yield* fs.stat(dir).pipe(
            Effect.map((stat) => stat.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ))
        ) {
          return yield* die(`no run dir for PR #${n} at ${sha}`);
        }
        if (sub === "load") {
          if (!Schema.is(LoadStack)(data)) {
            return yield* die(`cannot read review stack at ${file}`);
          }
          const { worktree, git, via, owner, repo, source, root, prs } = data;
          const backend = git ?? (via === "origin" ? "origin" : via === "graphite" ? "gt" : "gh");
          const url = prs.find((row) => row.number === root)?.url;
          // _review_load reads NUL-terminated fields so paths can contain newlines.
          const fields = [stack, n, sha, worktree, backend, String(prs.length), owner, repo, source, url];
          if (fields.some((field) => field?.includes("\0"))) {
            return yield* die(`cannot read review stack at ${file}`);
          }
          return yield* write(Buffer.from(`${fields.join("\0")}\0`)).pipe(Effect.mapError(() => new Failed()));
        }
        if (sub === "state") {
          const state = yield* reviewState(stack, data).pipe(Effect.catch((error) => die(error.message)));
          return yield* Console.log(compact(state));
        }
        yield* Console.log(sub === "dir" ? dir : yield* reviewCard(pr, dir));
      }),
  );

export const reviewPrCommand = Command.make("review-pr").pipe(
  Command.withDescription("Read a saved PR review"),
  Command.withSubcommands([
    read("dir"),
    read("card"),
    read("state"),
    read("load"),
    reviewForge,
    reviewGit,
    prepare,
    eligible,
    report,
    seed,
    summaryInput,
    result,
    summary,
  ]),
);
