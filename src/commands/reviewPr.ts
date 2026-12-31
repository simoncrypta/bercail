import { Buffer } from "node:buffer";
import { Clock, Console, Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { makeDirectory, nodeMessage } from "../files.ts";
import { compact, nullable } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { isFile } from "../repo.ts";
import { reviewCard, saved } from "../reviewCard.ts";
import { moveWorktree } from "../reviewMove.ts";
import { publishReview } from "../reviewPublish.ts";
import { openReview } from "../reviewOpen.ts";
import { reviewReport, reviewState, runName, savedStack, Stack, StateStack } from "../reviewState.ts";
import { orSay } from "../reviewDesk.ts";
import { reviewLayout, reviewPasses } from "../reviewLayout.ts";
import { passesLive, withReviewLock } from "../reviewLock.ts";
import { launchPasses, rereview, runPass, runWaiting } from "../reviewRun.ts";
import { deskSession } from "../reviewSession.ts";
import { showStack } from "../reviewSpace.ts";
import { spawnSummary, summarize } from "../reviewSummary.ts";
import { endedBySignal, stoppable } from "../reviewTurn.ts";
import { localStack } from "../reviewClose.ts";
import { closeArgs, entryArgs, reviewEntry, reviewInputs } from "../reviewEntry.ts";
import { die } from "./config.ts";
import { ExitWith, Failed, usage } from "./failed.ts";

// A short write must not leave the desk using a partial result.
const write = (bytes: Buffer) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(bytes), stdio.stdout({ endOnDone: false })));

const writeResult = (value: unknown) => write(Buffer.from(`${compact(value)}\n`));

export const printReport = (stack: string, url: string, startedDirs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.length) {
      return yield* new Failed();
    }
    yield* writeResult(yield* reviewReport(stack, data, url, new Set(startedDirs)));
  }).pipe(Effect.mapError(() => new Failed()));

const LoadStack = Schema.Struct({
  ...StateStack.fields,
  worktree: nullable(Schema.String),
  git: nullable(Schema.String),
});

const address = {
  number: Argument.String("pr").pipe(
    Argument.filter(
      (n) => /^[0-9]+$/.test(n),
      () => "a PR number",
    ),
    Argument.optional,
    Argument.withDescription("PR number (default: the stack's current PR)"),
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
    Flag.withDescription("Head SHA of a saved run for this PR"),
  ),
};
type Address = Record<keyof typeof address, Option.Option<string>>;

// The saved run they name: by default the current PR's, in the stack of this checkout.
const findRun = ({ number, stack: directory, head }: Address, state = false) =>
  Effect.gen(function* () {
    let stack = Option.getOrUndefined(directory) ?? (yield* variable("BERCAIL_REVIEW_STACK"));
    if (!stack) {
      stack = yield* localStack;
    }
    const file = `${stack}/stack.json`;
    if (!stack || !(yield* isFile(file))) {
      return yield* die("no review stack here; pass --stack DIR (bercail review-pr <url> prints it)");
    }
    const data = yield* state ? savedStack(file) : saved(file, Stack);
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
    return { stack, file, data, pr, sha, dir };
  });

// The same, with where its stack was gathered from and its worktree, "" for none.
const findPlaced = (named: Address) =>
  Effect.gen(function* () {
    const { stack, file, data, pr, sha, dir } = yield* findRun(named);
    if (!Schema.is(LoadStack)(data)) {
      return yield* die(`cannot read review stack at ${file}`);
    }
    const { git, via, owner, repo, root, prs } = data;
    const [worktree, source] = [data.worktree ?? "", data.source ?? ""];
    const url = prs.find((row) => row.number === root)?.url ?? "";
    if ([worktree, git, source, owner, repo, url].some((field) => field?.includes("\0"))) {
      return yield* die(`cannot read review stack at ${file}`);
    }
    const origin = (git ?? via) === "origin";
    return { stack, dir, number: pr.number, sha, worktree, source, url, origin, owner, repo, alone: prs.length === 1 };
  });

// Use the launcher's physical lib, not the link an update can repoint before the profile check.
const deployed = Effect.gen(function* () {
  const lib = yield* variable("BERCAIL_REVIEW_LIB");
  const self = yield* variable("BERCAIL_SELF");
  if (!lib || !self) {
    return yield* die("start review-pr through bin/bercail");
  }
  return { helper: `${lib}/pi-log.sh`, profile: `${(yield* Paths).data}/pi`, self };
});

// A signal during the lookup ends git, then the program itself.
const findFirst = (named: Address) =>
  endedBySignal(
    Effect.gen(function* () {
      return { ...(yield* findPlaced(named)), ...(yield* deployed) };
    }),
  );

const read = (sub: "dir" | "card" | "state") =>
  Command.make(sub, address, (named) =>
    Effect.gen(function* () {
      const { stack, data, pr, dir } = yield* findRun(named, sub === "state");
      if (sub === "state") {
        const state = yield* reviewState(stack, data).pipe(Effect.catch((error) => die(error.message)));
        return yield* Console.log(compact(state));
      }
      yield* Console.log(sub === "dir" ? dir : yield* reviewCard(pr, dir));
    }),
  );

const move = (sub: "select" | "checkout") =>
  Command.make(sub, address, (named) =>
    Effect.flatMap(findPlaced(named), ({ stack, number, worktree, dir }) =>
      moveWorktree(stack, number, worktree, sub === "checkout" ? dir : undefined),
    ),
  );

const tuicr = Command.make("open", address, (named) => Effect.flatMap(findPlaced(named), openReview));

const words = Argument.String("word").pipe(Argument.variadic());
const close = Command.make("close", { words }, (a) => stoppable(closeArgs(a.words)));

const READ_SECONDS = 60;
const TRANSFER_SECONDS = 300;

// The stack gathered under context.lock, then its passes, or the summary when none waits.
const gather = Command.make("gather", { words }, ({ words }) => {
  const work = Effect.gen(function* () {
    const args = yield* entryArgs(words);
    const { helper, profile, self } = yield* deployed;
    const start = yield* Clock.currentTimeMillis;
    const dir = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped()).pipe(
      Effect.catch((error) => die(nodeMessage(error))),
    );
    const entry = yield* reviewEntry(args, READ_SECONDS, TRANSFER_SECONDS, dir);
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
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(reviewLayout(layout), (space) => {
          const select = reviewPasses(layout, space);
          return space ? restore(select) : select;
        }),
      );
    });
    const { ready, passes } = yield* withReviewLock(`${stack}/context`, 0, busy("gathering"), locked);
    // Another gather can replace stack.json now: only the heads this one prepared.
    const started = yield* launchPasses(stack, self, passes);
    if (ready && !started.length) {
      yield* spawnSummary(stack, self);
    }
    yield* printReport(stack, url, started).pipe(
      Effect.catch(() => die(`could not report the review stack at ${stack}; check stack.json and retry`)),
    );
  });
  return endedBySignal(
    work.pipe(
      Effect.scoped,
      Effect.catchTag("FileError", (error) => die(error.message)),
    ),
  );
});

// ui: the Stack tab, then the desk and a summary the stack needs. A desk that is busy or
// cannot start does not keep the saved cards from showing.
const ui = Command.make("ui", address, (named) =>
  Effect.flatMap(findFirst(named), ({ helper, profile, self, stack, worktree }) =>
    stoppable(
      Effect.gen(function* () {
        const space = yield* showStack(stack, worktree, self);
        const ready = yield* orSay(deskSession(helper, profile, stack, worktree, space)).pipe(Effect.isSuccess);
        yield* ready
          ? spawnSummary(stack, self)
          : Console.error("warning: the review desk is unavailable; showing saved cards without starting desk work");
      }),
    ),
  ),
);

// run's own words, as the parser takes them: its errors for a wrong one are not the
// parser's, the last of a repeated one counts, and --head counts only beside a PR.
const runArgs = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const given = { "--stack": "", "--head": "" };
    let n = "";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--stack" || arg === "--head") {
        const value = args[++i];
        if (value === undefined) {
          return yield* usage(`error: ${arg} needs a value`);
        }
        given[arg] = value;
      } else if (/^[0-9]/.test(arg)) {
        n = arg;
      } else {
        return yield* usage(`error: unknown argument: ${arg}`);
      }
    }
    const flag = (name: keyof typeof given) => (given[name] ? [name, given[name]] : []);
    return [...flag("--stack"), ...(n ? [n, ...flag("--head")] : [])];
  });

// run: the PR named, or the only one, even if thin; else every one that waits.
const run = Command.make("run", { words }, ({ words }) => {
  // Named for the errors of its parser, which send the reader to the group's help.
  const addressed = Command.make("bercail review-pr", address, (named) =>
    Effect.flatMap(findFirst(named), ({ helper, profile, self, stack, worktree, number, sha, alone }) =>
      orSay(
        Option.isSome(named.number) || alone
          ? stoppable(runPass(helper, profile, stack, worktree, self, number, sha))
          : runWaiting(helper, profile, stack, worktree, self),
      ),
    ),
  );
  return Effect.flatMap(runArgs(words), Command.runWith(addressed, { version: "" })).pipe(
    // Said already.
    Effect.catchTag("ShowHelp", () => new ExitWith({ code: 2 })),
  );
});

const again = Command.make("rereview", address, (named) =>
  Effect.flatMap(findFirst(named), ({ helper, profile, self, stack, worktree, number, source, url }) =>
    orSay(stoppable(rereview(helper, profile, stack, worktree, self, number, source, url))),
  ),
);

const summary = Command.make("summarize", address, (named) =>
  Effect.flatMap(findFirst(named), ({ helper, profile, self, stack, worktree }) =>
    orSay(stoppable(summarize(helper, profile, stack, worktree, self))),
  ),
);

const help = `Usage: bercail review-pr <command>

  <PR url or branch> [--no-run]
                        gather the whole stack into the root PR's run dir (named
                        on stderr first), one detached sibling worktree, and a
                        Herdr space. Thin PRs wait; the rest start. One line
                        of JSON lists thin flags and pass per PR. A single
                        thin PR still waits for: review-pr run. While the
                        stack gathers or a pass runs, it fails, naming the
                        stack dir, and prints the JSON of its last gather
  run [N]               N reviews that PR, even if thin. No N starts every
                        non-thin waiting pass in parallel (a stack of one runs
                        even if thin).
  card [N]              print the PR's card
  ui                    show the Stack tab (the bercail-review mod) in the
                        review space; needs the Herdr app
  state                 the stack, cards, and pass status as JSON (the mod's input)
  summarize             retry the desk's summary of an entirely ready stack
  select [N]            git switch --detach to that PR in the review worktree
  checkout [N]          the review worktree on that PR's branch (made at the head
                        if missing; never moves a branch of yours)
  rereview [N]          gather the stack again, then run that PR's pass again
  open [N]              a Review #N tab with tuicr pr N, seeded with the questions
  dir [N]               print the PR's run dir
  close [<PR url> | N] [--force]
                        remove the stack's worktree, run dir, and Herdr space
                        (desk and Stack tab). Refuses a worktree with local
                        changes unless --force. Nothing left to remove is fine.

run, card, ui, state, summarize, select, checkout, rereview, open, dir, and close take --stack DIR, or find the stack
from the review worktree they run in. N defaults to the stack's current PR;
close N finds the stack holding PR N for the checkout it runs in.`;

export const reviewPrCommand = Command.make("review-pr", {}, () => Console.log(help)).pipe(
  Command.withDescription("Review a PR stack"),
  Command.withSubcommands([
    read("dir").pipe(Command.withDescription("Print the PR's run directory")),
    read("card").pipe(Command.withDescription("Print the PR's review card")),
    read("state").pipe(Command.withDescription("Print the Stack tab's cards and pass status as JSON")),
    move("select").pipe(Command.withDescription("Switch the review worktree to the PR's head, detached")),
    move("checkout").pipe(Command.withDescription("Check out the PR branch without moving an existing branch")),
    tuicr.pipe(Command.withDescription("Open the PR in tuicr with the review questions")),
    gather,
    close.pipe(
      Command.withShortDescription("Remove the review worktree, run directory and space"),
      Command.withDescription(
        `close [PR URL | N] [--stack DIR] [--force]
Remove the worktree, runs and space. --force discards local changes.`,
      ),
    ),
    ui.pipe(Command.withDescription("Show the Stack tab in the Herdr app")),
    run.pipe(
      Command.withShortDescription("Review one PR or start the waiting passes"),
      Command.withDescription(
        "run [N [--head SHA]] [--stack DIR]\nReview waiting PRs. Thin PRs wait unless named or alone.",
      ),
    ),
    again.pipe(Command.withDescription("Gather the stack again and rerun this PR's pass")),
    summary.pipe(Command.withDescription("Retry the summary once the whole stack is ready")),
  ]),
);
