// What lib/cleanup.sh reads of a worktree, of its archive's folder and of Shep's
// questions before it changes anything. Each check gives why cleanup refuses, or none.
import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { dirname } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { Unread } from "./cleanupLook.ts";
import { ExitWith } from "./commands/failed.ts";
import { FileError, realPath } from "./files.ts";
import { git, gitOk, gitOut } from "./git.ts";
import { jsonOf, nullable } from "./json.ts";
import { isDirectory, isFile, trunk } from "./repo.ts";
import { quiet, stateDir } from "./shep/context.ts";
import { shepQuestion } from "./shepQuestion.ts";

// Something is at PATH, a dangling link too. One that cannot be reached is not, as in bash's -e and -L.
const isThere = (path: string) => FileSystem.FileSystem.use((fs) => fs.lstat(path)).pipe(Effect.isSuccess);
const isLink = (path: string) => FileSystem.FileSystem.use((fs) => fs.readLink(path)).pipe(Effect.isSuccess);

// git's output, or bercail's exit with git's status, git having said why.
const answered = (args: ReadonlyArray<string>, env = {}) =>
  Effect.gen(function* () {
    const ran = yield* git(args, { env });
    return ran.exitCode === 0 ? ran.stdout.replace(/\n+$/, "") : yield* new ExitWith({ code: ran.exitCode });
  });

// Node reads each byte of a path that is not UTF-8 as U+FFFD, and that names another folder.
export const isMisread = (path: string) => path.includes("\ufffd");
export const MISREAD =
  "its path or its repo's is not UTF-8, so its checks could read another folder; remove it by hand";

const lines = (text: string) => (text === "" ? [] : text.split("\n"));

// [patch id, commit] for each commit but a merge that git log lists from worktree WT
// with RANGE, from its added and removed lines alone (-U0). None when git fails.
const patchIds = (wt: string, ...range: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const plain = ["--no-merges", "--no-color", "--no-ext-diff", "--no-textconv", "-p", "-U0", "--format=%H"];
    const log = yield* git(["-C", wt, "log", ...plain, ...range], { stdoutEncoding: "latin1" });
    const ids = yield* gitOut(["-C", wt, "patch-id", "--stable"], { stdin: Buffer.from(log.stdout, "latin1") });
    return log.exitCode === 0 && ids.ok ? lines(ids.out).map((line) => line.split(" ")) : undefined;
  });

// Whether a trunk commit among TRUNK_IDS is COMMIT of worktree WT replayed: the same -U0
// patch id, and COMMIT merged cleanly onto its parent gives its tree. A replay onto a
// moved trunk changes the context git cherry compares; the same lines changed in another
// place merge to another tree. The merges write to scratch objects, so --check changes
// nothing.
const isReplayed = (wt: string, commit: string, trunkIds: ReadonlyArray<ReadonlyArray<string>>) =>
  Effect.gen(function* () {
    const id = (yield* patchIds(wt, "-1", commit))?.[0]?.[0];
    const objects = yield* gitOut(["-C", wt, "rev-parse", "--path-format=absolute", "--git-path", "objects"]);
    const env = {
      GIT_OBJECT_DIRECTORY: yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped()).pipe(
        Effect.tapError((error) => Console.error(`could not make a scratch folder: ${error.message}`)),
      ),
      // One entry of a colon-separated list: quoted, as git reads a path with a colon.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects.out),
    };
    for (const [same, landed = ""] of trunkIds) {
      if (same !== id) {
        continue;
      }
      const onto = ["--write-tree", `--merge-base=${commit}^`, `${landed}^`, commit];
      const merged = yield* gitOut(["-C", wt, "merge-tree", ...onto], { env, quiet: true });
      if (merged.ok && merged.out === (yield* gitOut(["-C", wt, "rev-parse", `${landed}^{tree}`])).out) {
        return true;
      }
    }
    return false;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

// Why commits only worktree WT holds would be lost: they are on neither trunk nor a
// remote branch. A commit whose patch trunk already holds (git cherry -), or a replay
// of it, landed as another commit.
const unlanded = (wt: string, main: string) =>
  Effect.gen(function* () {
    const name = yield* trunk(main);
    const local = `refs/heads/${name}`;
    const tips = yield* Effect.filter([local, `refs/remotes/origin/${name}`], (ref) =>
      gitOk(["-C", wt, "show-ref", "--verify", "--quiet", ref]),
    );
    const keep = tips.includes(local) ? ["--remotes", local] : ["--remotes"];
    const samePatch = new Set<string>();
    for (const tip of tips) {
      const cherry = yield* gitOut(["-C", wt, "cherry", tip, "HEAD"]);
      if (!cherry.ok) {
        return `git cherry ${tip} HEAD failed; nothing was removed`;
      }
      for (const line of lines(cherry.out)) {
        if (line.startsWith("- ")) {
          samePatch.add(line.slice(2));
        }
      }
    }
    const listed = yield* gitOut(["-C", wt, "rev-list", "HEAD", "--not", ...keep]);
    if (!listed.ok) {
      return "git cannot list the commits only it holds; nothing was removed";
    }
    const held = lines(listed.out);
    const unknown = held.filter((commit) => !samePatch.has(commit));
    const trunkIds = unknown.length && tips.length ? yield* patchIds(wt, ...tips, "--not", "HEAD") : [];
    if (!trunkIds) {
      return `git cannot read the patches on ${name}; nothing was removed`;
    }
    const lost = yield* Effect.filter(unknown, (commit) =>
      Effect.map(isReplayed(wt, commit, trunkIds), (replayed) => !replayed),
    );
    if (lost.length) {
      return `${lost.length} commits are on neither ${name} nor the remote (git -C ${wt} log HEAD --not ${keep.join(" ")}); land or push them, then clean up again`;
    }
    if (held.length) {
      yield* Console.log(
        `→ ${held.length} commits are on ${name} under another id, as the same patch or replayed; they count as landed`,
      );
    }
    return undefined;
  });

// Why linked worktree WT has something a removal would lose, or that git worktree remove
// refuses: uncommitted work, a commit that trunk or a remote branch does not hold, a
// lock, a submodule, or evidence the archive cannot copy.
export const worktreeRefusal = (wt: string, main: string, common: string) =>
  Effect.gen(function* () {
    if (isMisread(wt)) {
      return MISREAD;
    }
    const gitDir = yield* answered(["-C", wt, "rev-parse", "--absolute-git-dir"]);
    // It holds the repo's path, and the name the worktree had before a git worktree move.
    if (isMisread(gitDir)) {
      return MISREAD;
    }
    if (gitDir === common) {
      return "it is the repo's main checkout";
    }
    if (yield* isFile(`${gitDir}/locked`)) {
      return `it is locked (git worktree unlock ${wt} first)`;
    }
    // Untracked files count: a new file nobody committed is work too. No index
    // refresh: --check changes nothing.
    const status = ["-C", wt, "status", "--porcelain", "--untracked-files=all"];
    const changed = lines(yield* answered(status, { GIT_OPTIONAL_LOCKS: "0" }));
    if (changed.length) {
      return `it holds work nobody reviewed (${changed.length} changed files, see git -C ${wt} status); land it, or move it away, then clean up again`;
    }
    const lost = yield* unlanded(wt, main);
    if (lost !== undefined) {
      return lost;
    }
    const read = yield* git(["-C", wt, "submodule", "status"], { quiet: true });
    const submodules = `${read.stdout}${read.stderr}`.replace(/\n+$/, "");
    if (read.exitCode !== 0) {
      return `git cannot read its submodules (${submodules}); remove it by hand`;
    }
    // An uninitialized one (-) has no checkout to lose.
    if (lines(submodules).some((line) => !line.startsWith("-"))) {
      return "git worktree remove refuses a worktree with initialized submodules; remove it by hand";
    }
    return (yield* isLink(`${wt}/.bercail`))
      ? "its .bercail is a link, so the archive would hold only the link; copy what it points to by hand"
      : undefined;
  });

// Why the archive's folder DIR could not be made, outside worktree WT, as cleanup makes
// it: its nearest folder that exists, by its real path.
export const archiveRefusal = (wt: string, dir: string) =>
  Effect.gen(function* () {
    if (isMisread(dir)) {
      return `the archive dir ${dir} is not UTF-8, so its check could read another folder; nothing was removed`;
    }
    let up = dir;
    while (!(yield* isThere(up))) {
      up = dirname(up);
    }
    const real = yield* Effect.tryPromise(() => access(up, constants.W_OK | constants.X_OK)).pipe(
      Effect.andThen(realPath(up)),
      Effect.orElseSucceed(() => undefined),
    );
    if (real === undefined || !(yield* isDirectory(up))) {
      return `could not make the archive dir ${dir}; nothing was removed`;
    }
    return `${real}${dir.slice(up.length)}/`.startsWith(`${wt}/`)
      ? `the archive dir ${dir} is inside ${wt}; nothing was removed`
      : undefined;
  });

const Target = Schema.Struct({ worktree: nullable(Schema.String), desk: nullable(Schema.String) });
const Pending = Schema.Struct({
  pending: Schema.Array(
    Schema.Struct({ id: Schema.String, revision: Schema.Number, kind: Schema.String, target: nullable(Target) }),
  ),
});

// Why a question Shep asked the person still waits on worktree WT, a folder in it, or one
// of its TERMINALS: once they are gone, its card shows its target as unavailable. Shep
// withdraws it, or asks it again, first. A land chain under way waits on no one; its worker
// runs this cleanup.
export const questionRefusal = (wt: string, terminals: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const dir = yield* stateDir;
    if (isMisread(dir)) {
      return yield* new FileError({ message: `${dir} is not UTF-8` });
    }
    // With no ledger there is no question, and reading would make its lock. One stat cannot
    // reach (a folder it may not search) is unread, not absent.
    const hasLedger = yield* FileSystem.FileSystem.use((fs) => fs.stat(`${dir}/questions.json`)).pipe(
      Effect.as(true),
      Effect.catchIf(
        ({ reason }) => reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );
    if (!hasLedger) {
      return undefined;
    }
    const ran = yield* quiet(shepQuestion(["pending"]));
    const read = ran.code === 0 ? yield* jsonOf(ran.stdout) : undefined;
    const waiting = (yield* Schema.decodeUnknownEffect(Pending)(read)).pending.filter(
      ({ target }) => `${target?.worktree ?? ""}/`.startsWith(`${wt}/`) || terminals.includes(target?.desk ?? ""),
    );
    return waiting.length
      ? `Shep's question ${waiting.map((q) => `${q.id}@${q.revision} (${q.kind})`).join(", ")} still waits on it; withdraw it or ask it again (bercail shep question withdraw), then clean up again; nothing was removed`
      : undefined;
  }).pipe(
    Effect.mapError(() => new Unread({ message: "could not read Shep's questions (bercail shep questions --json)" })),
  );
