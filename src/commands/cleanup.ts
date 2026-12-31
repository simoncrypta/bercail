// Internal operations for lib/cleanup.sh, which still owns the public grammar.
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { Console, Effect, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  archiveEvidence,
  archiveRefusal,
  backlog,
  isMisread,
  MISREAD,
  parseWorktrees,
  questionRefusal,
  recordRetired,
  recoverGone,
  retire,
  worktreeRefusal,
} from "../cleanup.ts";
import type { TwoSpaces, Unread } from "../cleanupLook.ts";
import { firstLook, isBusy, laterLook, Look, worktreeSpace } from "../cleanupLook.ts";
import { lookThenStop, wouldStop } from "../cleanupStop.ts";
import { realPath } from "../files.ts";
import { git, gitOut } from "../git.ts";
import { compact } from "../json.ts";
import { variable } from "../platform/env.ts";
import { Platform } from "../platform/Platform.ts";
import { isDirectory, physical } from "../repo.ts";
import { ExitWith, failAs, usage } from "./failed.ts";

const stop = (code: number, why: string) =>
  Console.error(`error: ${why}`).pipe(Effect.andThen(Effect.fail(new ExitWith({ code }))));

// A refusal exits 3: 1 is also what a program that never ran its check gives.
const refuse = (why: string | undefined) => (why === undefined ? Effect.void : stop(3, why));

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

const original = { main: Argument.String("main"), branch: Argument.String("branch"), tip: Argument.String("tip") };
const branch = Command.make("branch", original, (a) => Effect.flatMap(retire(a.main, a.branch, a.tip), Console.log));

const branches = Command.make(
  "branches",
  { main: Argument.String("main"), apply: Flag.String("apply").pipe(Flag.withDefault(undefined)) },
  ({ main, apply }) => Effect.flatMap(backlog(main, apply), refuse),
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

// Keep stdout for people, including the replay notice before a later refusal.
const reply = (value: unknown) => {
  const json = compact(value);
  return Effect.try({
    try: () => writeFileSync(3, `${json}\n${Buffer.from(json).toString("base64")}`),
    catch: () => new ExitWith({ code: 1 }),
  });
};

// Read the original branch and tip once, before checking what the worktree holds.
const target = (path: string) =>
  Effect.gen(function* () {
    if (isMisread(path)) {
      return yield* stop(3, `refusing to clean up ${path}: ${MISREAD}`);
    }
    const top = yield* git(["-C", path, "rev-parse", "--show-toplevel"], { quiet: true });
    const here = yield* physical(path);
    if (top.exitCode !== 0) {
      return yield* stop(
        3,
        `refusing to clean up ${path}: not a git worktree; if a cleanup removed it partway, once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone ${here}`,
      );
    }
    // Only the last LF is Git's. Stripping the rest could name a clean sibling.
    const wt = top.stdout.replace(/\n$/, "");
    if (isMisread(wt) || isMisread(here)) {
      return yield* stop(3, `refusing to clean up ${path}: ${MISREAD}`);
    }
    if (here !== wt) {
      return yield* stop(3, `refusing to clean up ${path}: it is inside ${wt}; name the worktree itself`);
    }
    const list = yield* git(["-C", wt, "worktree", "list", "--porcelain", "-z"]);
    const trees = parseWorktrees(list.stdout, true);
    const listed = trees?.[0]?.path;
    const unreadList = stop(2, `git cannot list the worktrees of ${wt}; nothing was removed`);
    if (list.exitCode !== 0 || list.stderr || !listed) {
      return yield* unreadList;
    }
    if (listed.includes("\n")) {
      return yield* stop(3, `refusing to clean up ${wt}: the main checkout's path contains a newline`);
    }
    if (isMisread(listed)) {
      return yield* stop(3, `refusing to clean up ${wt}: ${MISREAD}`);
    }
    const main = yield* realPath(listed).pipe(Effect.orElseSucceed(() => undefined));
    if (!main || !(yield* isDirectory(main))) {
      return yield* stop(2, `cannot read the main checkout of ${wt}; nothing was removed`);
    }
    if (isMisread(main)) {
      return yield* stop(3, `refusing to clean up ${wt}: ${MISREAD}`);
    }
    const dir = yield* git(["-C", wt, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (dir.exitCode !== 0) {
      return yield* new ExitWith({ code: dir.exitCode });
    }
    const common = dir.stdout.replace(/\n$/, "");
    if (isMisread(common)) {
      return yield* stop(3, `refusing to clean up ${wt}: ${MISREAD}`);
    }
    if (!common.startsWith("/")) {
      return yield* stop(2, `git cannot read the common directory of ${wt}; nothing was removed`);
    }
    const name = yield* gitOut(["-C", wt, "branch", "--show-current"]);
    if (!name.ok) {
      yield* Console.error("warning: branch stays: cannot read its name");
    }
    const head = yield* gitOut(["-C", wt, "rev-parse", "--verify", "HEAD"]);
    const absolute = yield* git(["-C", wt, "rev-parse", "--absolute-git-dir"]);
    if (absolute.exitCode !== 0) {
      return yield* new ExitWith({ code: absolute.exitCode });
    }
    const gitDir = absolute.stdout.replace(/\n$/, "");
    if (isMisread(gitDir)) {
      return yield* stop(3, `refusing to clean up ${wt}: ${MISREAD}`);
    }
    // With --separate-git-dir Git can list the metadata directory instead of the main checkout.
    if (gitDir === common) {
      return yield* stop(3, `refusing to clean up ${wt}: it is the repo's main checkout`);
    }
    if (!trees?.some((t) => t.path === wt)) {
      return yield* unreadList;
    }
    const why = yield* worktreeRefusal(wt, main, gitDir);
    yield* refuse(why && `refusing to clean up ${wt}: ${why}`);
    const branch = name.ok ? name.out : "";
    const tip = head.ok ? head.out : "";
    const invalidPath = [wt, main, common].some((p) => p === "/" || p.includes("\0"));
    const invalidBranch = Buffer.from(branch).some((byte) => byte <= 32 || byte === 127);
    if (invalidPath || invalidBranch || (tip && !/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(tip))) {
      return yield* stop(2, "cleanup's target did not finish; nothing was removed");
    }
    return { wt, main, common, branch, tip };
  });

const invalidId = (id: string) => id === "" || /[\p{White_Space}\p{Cc}]/u.test(id);

const prepare = Command.make(
  "prepare",
  {
    ...onWorktree,
    mode: Argument.Literals("mode", ["check", "real"]),
    self: Argument.String("self"),
    expected: Argument.String("expected"),
  },
  ({ worktree, mode, self, expected }) =>
    Effect.gen(function* () {
      const home = yield* variable("HOME");
      if (!home?.startsWith("/")) {
        return yield* stop(2, "cleanup needs an absolute HOME; nothing was removed");
      }
      const checkout = yield* target(worktree);
      const { wt, main, branch, tip } = checkout;
      if (wt !== expected) {
        return yield* stop(2, "cleanup's target did not finish; nothing was removed");
      }
      const look = yield* looked(wt, firstLook(wt));
      const { space, tree, terminals } = look;
      const members = [...tree.end, ...tree.close];
      if (self && members.includes(self)) {
        return yield* stop(
          3,
          `refusing to clean up ${wt} from its own space (${self}); run it from Shep or another shell`,
        );
      }
      const busy = terminals
        .filter((t) => members.includes(t.address) && isBusy(t.status))
        .map((t) => `terminal ${t.address} is ${t.status}`);
      const problems = [...busy, ...tree.problems].join("; ");
      if (problems) {
        return yield* stop(3, `refusing to clean up ${wt}: ${problems}; nothing was removed`);
      }
      const why = yield* looked(wt, questionRefusal(wt, members));
      yield* refuse(why && `refusing to clean up ${wt}: ${why}`);
      const archive = yield* isDirectory(`${wt}/.bercail`);
      const dir = `${home}/Work/worktree-archives/${basename(main)}`;
      if (archive) {
        yield* refuse(yield* archiveRefusal(wt, dir));
      }
      // The checkout can become a link while Herdr answers. Recheck the source
      // and reject a look Bash cannot read before copying any evidence.
      const source = yield* realPath(wt).pipe(Effect.orElseSucceed(() => undefined));
      if (
        source !== wt ||
        !(yield* isDirectory(wt)) ||
        (space && invalidId(space)) ||
        terminals.some(
          (t) =>
            invalidId(t.address) ||
            [t.pid, t.start].some((n) => n !== null && !Number.isSafeInteger(n)) ||
            [t.status, t.parent, t.role, t.bs, t.hs].some((s) => s?.includes("\0")),
        )
      ) {
        return yield* stop(2, "cleanup's prepare did not finish; nothing was removed");
      }
      let preview = "";
      let saved = "";
      if (mode === "check") {
        const { found } = yield* looked(wt, wouldStop(wt, look));
        const actions = [
          archive && "archive its .bercail/",
          tree.end.length && `end ${tree.end.join(" ")}`,
          found && `stop ${found}`,
          "remove the worktree",
          space && `close Herdr space ${space}`,
        ];
        preview = `→ cleanup would retire ${wt}: ${actions.filter(Boolean).join(", ")}`;
        if (branch) {
          preview += `\n${yield* retire(main, branch, tip, wt)}`;
        }
      } else if (archive) {
        // The question ledger and other checks must keep the caller's mask.
        saved = yield* Effect.acquireUseRelease(
          Effect.sync(() => process.umask(0o077)),
          () => archiveEvidence(wt, dir),
          (mask) => Effect.sync(() => process.umask(mask)),
        ).pipe(Effect.catch(({ code, message }) => stop(code, message)));
      }
      yield* reply({ ...checkout, look, preview, saved });
    }),
).pipe(Command.unlisted, Command.provideEffectDiscard(requirePosix("prepare")));

// The first look's answer, on stdin.
const firstAnswer = Effect.gen(function* () {
  const stdin = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
  return yield* Schema.decodeEffect(Schema.fromJsonString(Look))(stdin);
});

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
    prepare,
    gone,
    record,
    branch,
    branches,
    space,
    again("look-again", laterLook),
    again("stop", lookThenStop),
  ]),
);
