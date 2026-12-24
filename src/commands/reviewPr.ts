// lib/review.sh still runs the desk. Both sides use the same card checks.
import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem, Option, Predicate, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { entryAt, readText, writeText } from "../files.ts";
import { gitOut } from "../git.ts";
import { compact, isJsonObject, jsonOf, literalAt, nullable, savedJson } from "../json.ts";
import { isoNow, writeWhole } from "../notify/inbox.ts";
import { Env, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { isFile } from "../repo.ts";
import { reviewCard, reviewLock, saved, tuicrDrafts } from "../reviewCard.ts";
import { reviewChecks } from "../reviewChecks.ts";
import { GatheredPr, Order, stackRow } from "../reviewFlags.ts";
import { intentMarkdown } from "../reviewIntent.ts";
import { moveWorktree, placeWorktree } from "../reviewMove.ts";
import { passResult, summaryResult } from "../reviewPass.ts";
import type { StackOrder } from "../reviewStack.ts";
import { discoverStack, ghStack, githubStack, graphiteStack, nativeOrder } from "../reviewStack.ts";
import { reviewReport, reviewState, snapshot, Stack, stackMarkdown, StateStack, summaryBytes } from "../reviewState.ts";
import { reviewerArgv, ReviewerError } from "../reviewDesk.ts";
import { deskSession } from "../reviewSession.ts";
import { openSpace, showStack } from "../reviewSpace.ts";
import { deskTurn } from "../reviewTurn.ts";
import { closeLocks, closeTarget, logicalCwd } from "../reviewClose.ts";
import { cloneSource, findSource } from "../reviewSource.ts";
import { closeCheck, markedStack } from "../reviewWorktree.ts";
import { die } from "./config.ts";
import { ExitWith, Failed } from "./failed.ts";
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

const seed = Command.make(
  "seed",
  {
    dir: Argument.String("dir"),
    repo: Argument.String("repo"),
    pr: Argument.Int("pr"),
    seconds: Argument.Int("seconds"),
  },
  ({ dir, repo, pr, seconds }) =>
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

const localStack = Effect.gen(function* () {
  if (yield* isFile("stack.json")) {
    return yield* logicalCwd;
  }
  const gitDir = yield* gitOut(["rev-parse", "--absolute-git-dir"], { quiet: true });
  return gitDir.ok ? ((yield* markedStack(gitDir.out)) ?? "") : "";
});

// close's stack when it is given none, or an empty line: a closed one is gone.
const local = Command.make("local-stack", {}, () =>
  Effect.gen(function* () {
    const stack = yield* localStack;
    yield* Console.log((yield* isFile(`${stack}/stack.json`)) ? stack : "");
  }),
);

const place = Command.make(
  "place-worktree",
  {
    stack: Argument.String("stack"),
    main: Argument.String("main"),
    worktree: Argument.String("worktree"),
    sha: Argument.String("sha"),
  },
  ({ stack, main, worktree, sha }) => placeWorktree(stack, main, worktree, sha),
);

const removeCheck = Command.make(
  "close-check",
  { stack: Argument.String("stack"), worktree: Argument.String("worktree"), force: Argument.Int("force") },
  ({ stack, worktree, force }) => closeCheck(stack, worktree, force !== 0),
);

const LoadStack = Schema.Struct({
  ...StateStack.fields,
  worktree: nullable(Schema.String),
  git: nullable(Schema.String),
});

const read = (sub: "dir" | "card" | "state" | "load" | "select" | "checkout") =>
  Command.make(
    sub,
    {
      number: Argument.String("pr").pipe(
        Argument.filter(
          (n) => /^[0-9]+$/.test(n),
          () => "a PR number",
        ),
        Argument.optional,
      ),
      stack: Flag.String("stack").pipe(
        Flag.filter(
          (dir) => dir !== "",
          () => "a review stack directory",
        ),
        Flag.optional,
        Flag.withDescription("Review stack directory"),
      ),
      head: Flag.String("head").pipe(
        Flag.filter(
          (sha) => sha !== "",
          () => "a saved run",
        ),
        Flag.optional,
        Flag.withDescription("Saved run to read for this PR"),
      ),
    },
    ({ number, stack: directory, head }) =>
      Effect.gen(function* () {
        let stack = Option.getOrUndefined(directory) ?? (yield* variable("BERCAIL_REVIEW_STACK"));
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
        const n = Option.getOrElse(number, () => String(data.current));
        const pr = data.prs.find((row) => String(row.number) === n);
        if (!pr?.head_sha) {
          return yield* die(`PR #${n} is not in the stack at ${stack}`);
        }
        const sha = Option.getOrElse(head, () => pr.head_sha);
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
        if (sub === "load" || sub === "select" || sub === "checkout") {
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
          if (sub !== "load") {
            return yield* moveWorktree(stack, pr.number, worktree ?? "", sub === "checkout" ? dir : undefined);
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

// Root-first PR numbers on stdout, or a fork (2) or failure (1).
const printOrder = (result: StackOrder) =>
  Effect.gen(function* () {
    if (result.code === 0) {
      return yield* Console.log(result.numbers.join("\n"));
    }
    if (result.error) {
      yield* Console.error(result.error);
    }
    return yield* new ExitWith({ code: result.code });
  });

// The gh or Origin stack view on stdin.
const order = Command.make("native-order", {}, () =>
  Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin))).pipe(
    Effect.map(nativeOrder),
    Effect.flatMap(printOrder),
  ),
);

const walk = Command.make(
  "github-stack",
  {
    slug: Argument.String("slug"),
    entry: Argument.String("entry"),
    trunk: Argument.String("trunk"),
    seconds: Argument.Int("seconds"),
  },
  ({ slug, entry, trunk, seconds }) => Effect.flatMap(githubStack(slug, entry, trunk, seconds), printOrder),
);

const ghStackView = Command.make(
  "gh-stack",
  {
    source: Argument.String("source"),
    entry: Argument.String("entry"),
    sync: Argument.String("sync"),
    slug: Argument.String("slug"),
    seconds: Argument.Int("seconds"),
    transfer: Argument.Int("transfer-seconds"),
  },
  ({ source, entry, sync, slug, seconds, transfer }) =>
    Effect.flatMap(ghStack(source, entry, sync, slug, seconds, transfer), (view) => Console.log(view)),
);

const graphite = Command.make(
  "graphite-stack",
  { source: Argument.String("source"), branch: Argument.String("branch"), sync: Argument.String("sync") },
  ({ source, branch, sync }) => Effect.flatMap(graphiteStack(source, branch, sync), printOrder),
);

// The gather's stack discovery (lib/review.sh): {via, trunk, numbers} on stdout.
const discover = Command.make(
  "discover",
  {
    slug: Argument.String("slug"),
    entry: Argument.String("entry"),
    source: Argument.String("source"),
    sync: Argument.String("sync"),
    backend: Argument.String("backend"),
    seconds: Argument.Int("seconds"),
    transfer: Argument.Int("transfer-seconds"),
  },
  (a) =>
    Effect.flatMap(discoverStack(a.slug, a.entry, a.source, a.sync, a.backend, a.seconds, a.transfer), (order) =>
      Console.log(order),
    ),
);

// The source checkout's path (lib/review.sh), or an empty line.
const named = { host: Argument.String("host"), owner: Argument.String("owner"), repo: Argument.String("repo") };
const find = Command.make("find-source", named, ({ host, owner, repo }) =>
  Effect.flatMap(findSource(host, owner, repo), (main) => Console.log(main)),
);

const clone = Command.make(
  "clone-source",
  { ...named, backend: Argument.String("backend"), seconds: Argument.Int("seconds") },
  ({ host, owner, repo, backend, seconds }) =>
    Effect.flatMap(cloneSource(host, owner, repo, backend, seconds), (main) => Console.log(main)),
);

const target = Command.make(
  "close-target",
  {
    root: Argument.String("root"),
    slug: Argument.String("slug"),
    number: Argument.String("pr"),
    stack: Argument.String("stack"),
  },
  ({ root, slug, number, stack }) => Effect.flatMap(closeTarget(root, slug, number, stack), (dir) => Console.log(dir)),
);

const locks = Command.make("close-locks", { stack: Argument.String("stack") }, ({ stack }) => closeLocks(stack));

const orSay = <A, E, R>(effect: Effect.Effect<A, E | ReviewerError, R>) =>
  Effect.catchIf(
    effect,
    (error): error is ReviewerError => error instanceof ReviewerError,
    ({ line }) => Console.error(line).pipe(Effect.andThen(new Failed())),
  );

// The reviewer's deployed argv, NUL-terminated: an argument can hold a newline.
const deployed = { helper: Argument.String("helper"), profile: Argument.String("profile") };
const argv = Command.make("reviewer-argv", deployed, ({ helper, profile }) =>
  orSay(reviewerArgv(helper, profile)).pipe(
    Effect.flatMap((words) => write(Buffer.from(words.map((word) => `${word}\0`).join("")))),
    Effect.mapError(() => new Failed()),
  ),
);

// The review desk's session, in a desk that runs it (lib/review-desk.sh).
const session = Command.make(
  "desk-session",
  {
    ...deployed,
    stack: Argument.String("stack"),
    worktree: Argument.String("worktree"),
    space: Argument.String("space"),
  },
  (a) => orSay(Effect.flatMap(deskSession(a.helper, a.profile, a.stack, a.worktree, a.space), (id) => Console.log(id))),
);

// The review space's id, with its Stack tab there: for the gather, and for ui, which
// shows it. SELF is the bercail the tab runs.
const tabbed = {
  stack: Argument.String("stack"),
  worktree: Argument.String("worktree"),
  self: Argument.String("self"),
};
const open = Command.make("open-space", tabbed, ({ stack, worktree, self }) =>
  Effect.flatMap(openSpace(stack, worktree, self), (space) => Console.log(space)),
);
const show = Command.make("show-stack", tabbed, ({ stack, worktree, self }) =>
  Effect.flatMap(showStack(stack, worktree, self), (space) => Console.log(space)),
);

const inDesk = Command.make(
  "desk-turn",
  {
    ...deployed,
    stack: Argument.String("stack"),
    session: Argument.String("session"),
    out: Argument.String("out"),
    prompt: Argument.String("prompt"),
  },
  (a) => orSay(deskTurn(a.helper, a.profile, a.stack, a.session, a.out, a.prompt)),
);

export const reviewPrCommand = Command.make("review-pr").pipe(
  Command.withDescription("Read a saved PR review"),
  Command.withSubcommands([
    read("dir"),
    read("card"),
    read("state"),
    read("load"),
    read("select"),
    read("checkout"),
    reviewForge,
    reviewGit,
    prepare,
    eligible,
    report,
    seed,
    summaryInput,
    result,
    summary,
    order,
    walk,
    ghStackView,
    graphite,
    discover,
    local,
    place,
    removeCheck,
    find,
    clone,
    target,
    locks,
    argv,
    session,
    open,
    show,
    inDesk,
  ]),
);
