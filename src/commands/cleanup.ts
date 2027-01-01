// bercail cleanup, and what the cleanup routine asks of it. bin/bercail starts `run` with
// what only Bash knows, then the person's words.
import { Buffer } from "node:buffer";
import { basename } from "node:path";
import { Console, Effect, Predicate } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  archiveEvidence,
  archiveRefusal,
  backlog,
  isArchived,
  isMisread,
  leftoverHow,
  MISREAD,
  parseWorktrees,
  questionRefusal,
  recoverGone,
  retire,
  worktreeRefusal,
} from "../cleanup.ts";
import type { TwoSpaces, Unread } from "../cleanupLook.ts";
import { firstLook, isBusy, worktreeSpace } from "../cleanupLook.ts";
import type { Checked } from "../cleanupRemove.ts";
import { remove, stop } from "../cleanupRemove.ts";
import { wouldStop } from "../cleanupStop.ts";
import { realPath } from "../files.ts";
import { childEnv, git, gitOut, OnChildSigint } from "../git.ts";
import { Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { Platform } from "../platform/Platform.ts";
import { isDirectory, physical } from "../repo.ts";
import { ExitWith, usage } from "./failed.ts";

// A refusal exits 3 for the routine: 1 is also what a program that never ran its check
// gives. run turns it into the public 1.
const refuse = (why: string | undefined) => (why === undefined ? Effect.void : stop(3, why));

// On Windows the compiled CLI is public: there is no Bash launcher in front of it.
const requirePosix = (verb: string) =>
  Effect.flatMap(Platform, ({ os }) =>
    os === "windows" ? usage(`bercail cleanup: unknown command "${verb}"; run bercail cleanup --help`) : Effect.void,
  );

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
        `refusing to clean up ${path}: not a git worktree; if a cleanup removed it partway, ${leftoverHow(here)}`,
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

interface Asked {
  readonly path: string;
  // Where the caller's cd took PATH, the folder it started from as the caller names
  // it, the CDPATH it searched, and the caller's own terminal, or "".
  readonly here: string;
  readonly cwd: string;
  readonly cdpath: string;
  readonly self: string;
  readonly check: boolean;
}

const unfinished = stop(2, "cleanup's prepare did not finish; nothing was removed");
const crashed = (error: unknown) => Console.error(String(error)).pipe(Effect.andThen(unfinished));

// Whether the caller's cd still takes PATH to WT. Ask Bash, since a link, a logical ..
// or CDPATH can lead it somewhere other than Node. A relative PATH needs both the folder
// the caller stands in and its name for it, CWD: refuse if they have come apart.
const RECHECK = `if [[ "$2" != /* ]]; then [[ "$1" -ef . ]] && cd -- "$1" || exit; fi
cd -- "$2" && pwd -P && printf .`;
const leadsTo = (wt: string, { path, cwd, cdpath }: Pick<Asked, "path" | "cwd" | "cdpath">) =>
  Effect.gen(function* () {
    const env = { ...(yield* childEnv), CDPATH: cdpath, BASH_ENV: "" };
    const { exitCode, stdout } = yield* (yield* Proc).run("bash", ["-c", RECHECK, "cleanup", cwd, path], { env });
    return exitCode === 0 && stdout === `${wt}\n.`;
  });

// A preview whose git alone was interrupted is a check that broke. Give the caller's own
// Ctrl-C, which reaches git too, time to stop cleanup first.
const gitInterrupted = Effect.sleep("100 millis").pipe(Effect.andThen(Effect.die(new ExitWith({ code: 130 }))));

// Every check, then the archive; with check, a preview in place of the archive.
const prepare = ({ path, here, cwd, cdpath, self, check }: Asked) =>
  Effect.gen(function* () {
    const home = yield* variable("HOME");
    if (!home?.startsWith("/")) {
      return yield* stop(2, "cleanup needs an absolute HOME; nothing was removed");
    }
    const checkout = yield* target(path);
    const { wt, main, branch, tip } = checkout;
    if (wt !== here) {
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
    // The checkout can become a link while Herdr answers. Recheck the source, and
    // reject a terminal no command line or message can name, before copying evidence.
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
      return yield* unfinished;
    }
    let preview = "";
    let dest = "";
    if (check) {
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
      const saved = yield* Effect.acquireUseRelease(
        Effect.sync(() => process.umask(0o077)),
        () => archiveEvidence(wt, dir),
        (mask) => Effect.sync(() => process.umask(mask)),
      ).pipe(Effect.catch(({ code, message }) => stop(code, message)));
      dest = `${dir}/${saved}`;
    }
    // The checkout or a link to it may have moved during the copy, and then the copy itself.
    if (!(yield* leadsTo(wt, { path, cwd, cdpath }))) {
      return yield* unfinished;
    }
    if (!check && !(dest ? yield* isArchived(dest) : !(yield* isDirectory(`${wt}/.bercail`)))) {
      return yield* unfinished;
    }
    if (check) {
      yield* Console.log(preview);
    }
    return { ...checkout, look, dest } satisfies Checked;
  }).pipe(
    Effect.updateService(OnChildSigint, (interrupt) => (check ? gitInterrupted : interrupt)),
    Effect.catchDefect((defect) => (Predicate.isTagged(defect, "ExitWith") ? unfinished : crashed(defect))),
    // A check that broke or was killed is no refusal. Only Ctrl-C on a removal keeps 130.
    Effect.catch((error) => {
      if (!Predicate.isTagged(error, "ExitWith")) {
        return crashed(error);
      }
      const { code } = error;
      const broke = code === 1 || code === 127 || (code >= 129 && code < 140 && (check || code !== 130));
      return broke ? unfinished : Effect.fail(error);
    }),
  );

// For lib/routine/cleanup.sh: --check on a physical path, from no terminal.
const check = Command.make("check", onWorktree, ({ worktree }) =>
  prepare({ path: worktree, here: worktree, cwd: "/", cdpath: "", self: "", check: true }),
).pipe(Command.unlisted, Command.provideEffectDiscard(requirePosix("check")));

const USAGE = "usage: bercail cleanup [--check] <worktree> | bercail cleanup --gone <path>";

const run = Command.make(
  "run",
  {
    nocasematch: Argument.Literals("nocasematch", ["on", "off"]),
    here: Argument.String("here"),
    cwd: Argument.String("cwd"),
    cdpath: Argument.String("cdpath"),
    self: Argument.String("self"),
    words: Argument.String("word").pipe(Argument.variadic()),
  },
  ({ nocasematch, here, cwd, cdpath, self, words }) =>
    Effect.gen(function* () {
      const isCheck = words[0] === "--check";
      const rest = isCheck ? words.slice(1) : words;
      const [path = "", gone = ""] = rest;
      if (path === "--gone" && !isCheck) {
        if (rest.length !== 2 || !gone.startsWith("/")) {
          return yield* usage(`error: --gone takes the checkout's absolute path, as its handoff names it; ${USAGE}`);
        }
        return yield* recoverGone(gone).pipe(Effect.catch(({ code, message }) => stop(code, message)));
      }
      if (rest.length !== 1 || path.startsWith("-")) {
        return yield* usage(`error: ${USAGE}`);
      }
      if (!isMisread(path) && !(yield* isDirectory(path))) {
        return yield* stop(1, `${path} is not a directory; ${USAGE}`);
      }
      // A byte comparison here can miss a match that Bash would have refused.
      if (!isCheck && nocasematch === "on") {
        return yield* stop(
          1,
          "refusing cleanup with nocasematch on; turn it off in Bash startup or BASHOPTS and try again",
        );
      }
      if (!here) {
        return yield* stop(2, "cleanup's target did not finish; nothing was removed");
      }
      const checked = yield* prepare({ path, here, cwd, cdpath, self, check: isCheck }).pipe(
        Effect.catch(({ code }) => Effect.fail(new ExitWith({ code: code === 3 ? 1 : code }))),
      );
      if (!isCheck) {
        yield* remove(checked);
      }
    }),
).pipe(Command.unlisted, Command.provideEffectDiscard(requirePosix("run")));

export const cleanupCommand = Command.make("cleanup").pipe(
  Command.withDescription("Cleanup's checks, removal and recovery"),
  Command.withSubcommands([run, check, branches, space]),
);
