// Internal operations for lib/cleanup.sh, which still owns the public grammar.
import { Console, Effect, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  archiveRefusal,
  backlog,
  isMisread,
  MISREAD,
  questionRefusal,
  recordRetired,
  recoverGone,
  retire,
  worktreeRefusal,
} from "../cleanup.ts";
import type { TwoSpaces, Unread } from "../cleanupLook.ts";
import { firstLook, laterLook, Look, worktreeSpace } from "../cleanupLook.ts";
import { lookThenStop, wouldStop } from "../cleanupStop.ts";
import { compact } from "../json.ts";
import { Platform } from "../platform/Platform.ts";
import { ExitWith, failAs, usage } from "./failed.ts";

const stop = (code: number, why: string) =>
  Console.error(`error: ${why}`).pipe(Effect.andThen(Effect.fail(new ExitWith({ code }))));

// A refusal exits 3: 1 is also what a program that never ran its check gives.
const refuse = (why: string | undefined) => (why === undefined ? Effect.void : stop(3, why));

const worktree = Command.make(
  "check-worktree",
  { worktree: Argument.String("worktree"), main: Argument.String("main"), common: Argument.String("common-git-dir") },
  (a) =>
    Effect.gen(function* () {
      const why = yield* worktreeRefusal(a.worktree, a.main, a.common);
      yield* refuse(why && `refusing to clean up ${a.worktree}: ${why}`);
    }),
);

// On Windows the compiled CLI is public: there is no lib/cleanup.sh in front of it.
const requirePosix = (verb: string) =>
  Effect.flatMap(Platform, ({ os }) =>
    os === "windows" ? usage(`bercail cleanup: unknown command "${verb}"; run bercail cleanup --help`) : Effect.void,
  );

const gone = Command.make("gone", { path: Argument.String("path") }, ({ path }) =>
  recoverGone(path).pipe(Effect.catch(({ code, message }) => stop(code, message))),
).pipe(Command.unlisted, Command.provideEffectDiscard(requirePosix("gone")));

const record = Command.make(
  "record-retired",
  { path: Argument.String("path"), repo: Argument.String("repo"), branch: Argument.String("branch") },
  ({ path, repo, branch }) => recordRetired(path, repo, branch).pipe(failAs("error")),
).pipe(Command.unlisted, Command.provideEffectDiscard(requirePosix("record-retired")));

const branch = Command.make(
  "branch",
  {
    main: Argument.String("main"),
    branch: Argument.String("branch"),
    tip: Argument.String("tip"),
    preview: Flag.String("preview").pipe(Flag.withDefault(undefined)),
  },
  (a) => Effect.flatMap(retire(a.main, a.branch, a.tip, a.preview), Console.log),
);

const branches = Command.make(
  "branches",
  { main: Argument.String("main"), apply: Flag.String("apply").pipe(Flag.withDefault(undefined)) },
  ({ main, apply }) => Effect.flatMap(backlog(main, apply), refuse),
);

const archive = Command.make(
  "check-archive",
  { worktree: Argument.String("worktree"), dir: Argument.String("archive-dir") },
  (a) => Effect.flatMap(archiveRefusal(a.worktree, a.dir), refuse),
);

const onWorktree = { worktree: Argument.String("worktree") };

// LOOK's answer. What it could not read exits 2; two spaces on WT is a refusal.
const looked = <A, R>(wt: string, look: Effect.Effect<A, Unread | TwoSpaces, R>) =>
  Effect.catchTags(look, {
    Unread: ({ message }) => stop(2, `${message}; nothing was removed`),
    TwoSpaces: () => stop(3, `refusing to clean up ${wt}: two Herdr spaces sit on it; close one, then clean up again`),
  });

// For lib/routine/cleanup.sh, which asks before any other check has seen the worktree.
const space = Command.make("space", onWorktree, ({ worktree: wt }) =>
  Effect.gen(function* () {
    yield* refuse(isMisread(wt) ? `refusing to clean up ${wt}: ${MISREAD}` : undefined);
    yield* Console.log(yield* looked(wt, worktreeSpace(wt)));
  }),
);

const first = Command.make("look", onWorktree, ({ worktree: wt }) =>
  Effect.flatMap(looked(wt, firstLook(wt)), (look) => Console.log(compact(look))),
);

// The first look's answer, on stdin.
const firstAnswer = Effect.gen(function* () {
  const stdin = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
  return yield* Schema.decodeEffect(Schema.fromJsonString(Look))(stdin);
});

const questions = Command.make("check-questions", onWorktree, ({ worktree: wt }) =>
  Effect.gen(function* () {
    const { tree } = yield* firstAnswer;
    const why = yield* looked(wt, questionRefusal(wt, [...tree.end, ...tree.close]));
    yield* refuse(why && `refusing to clean up ${wt}: ${why}`);
  }),
);

// What it could not read is its answer, with exit 2: cleanup says what it had ended by then.
const again = <A, R>(name: string, look: (wt: string, first: typeof Look.Type) => Effect.Effect<A, Unread, R>) =>
  Command.make(name, onWorktree, ({ worktree: wt }) =>
    Effect.gen(function* () {
      yield* Console.log(compact(yield* look(wt, yield* firstAnswer)));
    }).pipe(
      Effect.catchTag("Unread", ({ message }) =>
        Console.log(message).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: 2 })))),
      ),
    ),
  );

export const cleanupCommand = Command.make("cleanup").pipe(
  Command.withDescription("Cleanup's checks, retirement and recovery"),
  Command.withSubcommands([
    worktree,
    gone,
    record,
    branch,
    branches,
    archive,
    space,
    first,
    questions,
    again("would-stop", wouldStop),
    again("look-again", laterLook),
    again("stop", lookThenStop),
  ]),
);
