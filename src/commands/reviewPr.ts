import { Buffer } from "node:buffer";
import { Clock, Console, Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { makeDirectory, writeText } from "../files.ts";
import { compact, nullable } from "../json.ts";
import { variable } from "../platform/env.ts";
import { isFile } from "../repo.ts";
import { reviewCard, saved } from "../reviewCard.ts";
import { moveWorktree } from "../reviewMove.ts";
import { publishReview } from "../reviewPublish.ts";
import { openReview } from "../reviewOpen.ts";
import type { StackOrder } from "../reviewStack.ts";
import { ghStack, githubStack, graphiteStack, nativeOrder } from "../reviewStack.ts";
import { reviewReport, reviewState, runName, savedStack, Stack, StateStack } from "../reviewState.ts";
import { orSay } from "../reviewDesk.ts";
import { reviewLayout, reviewPasses } from "../reviewLayout.ts";
import { passesLive, withReviewLock } from "../reviewLock.ts";
import { rereview, runPass, runWaiting } from "../reviewRun.ts";
import { deskSession } from "../reviewSession.ts";
import { showStack } from "../reviewSpace.ts";
import { spawnSummary, summarize } from "../reviewSummary.ts";
import { stoppable } from "../reviewTurn.ts";
import { localStack } from "../reviewClose.ts";
import { closeArgs, reviewEntry, reviewInputs } from "../reviewEntry.ts";
import { die } from "./config.ts";
import { ExitWith, Failed } from "./failed.ts";

// A short write must not leave the desk using a partial result or snapshot.
const write = (bytes: Buffer) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(bytes), stdio.stdout({ endOnDone: false })));

const writeResult = (value: unknown) => write(Buffer.from(`${compact(value)}\n`));

const printReport = (stack: string, url: string, startedDirs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.length) {
      return yield* new Failed();
    }
    yield* writeResult(yield* reviewReport(stack, data, url, new Set(startedDirs)));
  }).pipe(Effect.mapError(() => new Failed()));

const report = Command.make(
  "report",
  {
    stack: Argument.String("stack"),
    url: Argument.String("url"),
    startedDirs: Argument.String("run-dir").pipe(Argument.variadic()),
  },
  ({ stack, url, startedDirs }) => printReport(stack, url, startedDirs),
);

const LoadStack = Schema.Struct({
  ...StateStack.fields,
  worktree: nullable(Schema.String),
  git: nullable(Schema.String),
});

const read = (sub: "dir" | "card" | "state" | "load" | "select" | "checkout" | "open") =>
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
        if (sub === "load" || sub === "select" || sub === "checkout" || sub === "open") {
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
          if (sub === "open") {
            const where = { stack, dir, number: pr.number, worktree: worktree ?? "", origin: backend === "origin" };
            return yield* openReview({ ...where, owner, repo });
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

const words = Argument.String("word").pipe(Argument.variadic());
const close = Command.make("close", { words }, (a) => stoppable(closeArgs(a.words)));

const deployed = { helper: Argument.String("helper"), profile: Argument.String("profile") };

const tabbed = {
  stack: Argument.String("stack"),
  worktree: Argument.String("worktree"),
  self: Argument.String("self"),
};

// One snapshot for Bash to launch after unlocking, even if a later gather changes the heads.
const gather = Command.make(
  "gather",
  {
    ...deployed,
    dir: Argument.String("dir"),
    self: tabbed.self,
    seconds: Argument.Int("seconds"),
    transfer: Argument.Int("transfer-seconds"),
    words,
  },
  ({ dir, self, helper, profile, seconds, transfer, words }) => {
    const work = Effect.gen(function* () {
      const start = yield* Clock.currentTimeMillis;
      const entry = yield* reviewEntry(words, seconds, transfer, dir);
      const { stack, url, sibling: worktree, run } = entry;
      yield* makeDirectory(stack, { recursive: true });
      const busy = (why: string) =>
        printReport(stack, url, []).pipe(
          Effect.ignore,
          Effect.andThen(die(`the review stack is busy ${why}; try again when it ends (${stack})`)),
        );
      const locked = Effect.gen(function* () {
        if (yield* passesLive(stack)) {
          return yield* busy("running a pass");
        }
        yield* reviewInputs(entry);
        yield* publishReview({ ...entry, git: entry.backend, source: entry.main, worktree });
        const layout = { helper, profile, stack, worktree, self, start, run };
        // Finish the space write, then honor a pending stop before starting a desk.
        const { ready, passes } = yield* Effect.uninterruptibleMask((restore) =>
          Effect.flatMap(reviewLayout(layout), (space) => {
            const select = reviewPasses(layout, space);
            return space ? restore(select) : select;
          }),
        );
        const fields = [stack, url, ready ? 1 : 0, ...passes.flatMap(({ number, sha }) => [number, sha])];
        yield* writeText(`${dir}/eligible`, `${fields.join("\0")}\0`, { flag: "wx" });
      });
      yield* withReviewLock(`${stack}/context`, 0, busy("gathering"), locked);
    }).pipe(Effect.catchTag("FileError", (error) => die(error.message)));
    return stoppable(Effect.result(work)).pipe(
      Effect.tapError(() => writeText(`${dir}/stopped`, "")),
      Effect.flatMap(Effect.fromResult),
    );
  },
);

// ui: the Stack tab, then the desk and a summary the stack needs. A desk that is busy or
// cannot start does not keep the saved cards from showing.
const ui = Command.make("ui", { ...deployed, ...tabbed }, ({ helper, profile, stack, worktree, self }) =>
  stoppable(
    Effect.gen(function* () {
      const space = yield* showStack(stack, worktree, self);
      const ready = yield* orSay(deskSession(helper, profile, stack, worktree, space)).pipe(Effect.isSuccess);
      yield* ready
        ? spawnSummary(stack, self)
        : Console.error("warning: the review desk is unavailable; showing saved cards without starting desk work");
    }),
  ),
);

// run with no PR named, for a stack of several (lib/review.sh).
const waiting = Command.make("run-waiting", { ...deployed, ...tabbed }, (a) =>
  orSay(runWaiting(a.helper, a.profile, a.stack, a.worktree, a.self)),
);

// run of one PR.
const one = Command.make(
  "run-pass",
  { ...deployed, ...tabbed, number: Argument.Int("pr"), sha: Argument.String("sha") },
  (a) => orSay(stoppable(runPass(a.helper, a.profile, a.stack, a.worktree, a.self, a.number, a.sha))),
);

// rereview (lib/review.sh): a gather, then run of one PR.
const again = Command.make(
  "rereview",
  {
    ...deployed,
    ...tabbed,
    number: Argument.Int("pr"),
    source: Argument.String("source"),
    url: Argument.String("url"),
  },
  (a) => orSay(stoppable(rereview(a.helper, a.profile, a.stack, a.worktree, a.self, a.number, a.source, a.url))),
);

// The stack's summary (lib/review-desk.sh), and the start of one that is needed.
const summary = Command.make("summary", { ...deployed, ...tabbed }, (a) =>
  orSay(stoppable(summarize(a.helper, a.profile, a.stack, a.worktree, a.self))),
);
const spawn = Command.make("spawn-summary", { stack: tabbed.stack, self: tabbed.self }, (a) =>
  spawnSummary(a.stack, a.self),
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
    read("open"),
    gather,
    report,
    order,
    walk,
    ghStackView,
    graphite,
    close,
    ui,
    waiting,
    one,
    again,
    summary,
    spawn,
  ]),
);
