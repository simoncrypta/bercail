// Cleanup's checks, branch retirement, dispatch ledger and --gone recovery.
import { Buffer, isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { access, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { Unread } from "./cleanupLook.ts";
import { ExitWith } from "./commands/failed.ts";
import { entryAt, FileError, makeDirectory, readText, realPath, writeText } from "./files.ts";
import { git, gitOk, gitOut } from "./git.ts";
import { compact, isJsonObject, jsonLine, jsonOf, nullable } from "./json.ts";
import { isoNow } from "./notify/inbox.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { isDirectory, isFile, physical, readTrunk, trunk } from "./repo.ts";
import { quiet, state, stateDir } from "./shep/context.ts";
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

// How to finish by hand at FOLDER, which a cleanup removed only partway.
export const leftoverHow = (folder: string) =>
  `once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone ${folder}`;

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

// Deleting the branch needs more than git cherry: it ignores whitespace even inside
// strings. Require the replay to give the exact landed tree for every copied commit.
const landedOn = (main: string, tip: string, trunkTip: string) =>
  Effect.gen(function* () {
    const held = yield* gitOut(["-C", main, "rev-list", tip, "--not", trunkTip]);
    if (!held.ok || !held.out) {
      return held.ok;
    }
    const ids = yield* patchIds(main, trunkTip, "--not", tip);
    for (const commit of lines(held.out)) {
      if (!ids || !(yield* isReplayed(main, commit, ids))) {
        return false;
      }
    }
    return true;
  }).pipe(
    Effect.updateService(Env, (env) => ({
      ...env,
      vars: Effect.map(env.vars, (vars) => ({ ...vars, GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "" })),
    })),
  );

// Rebase and bisect detach HEAD but still own a branch, even in a prunable checkout.
const checkedOut = (main: string, ref: string, preview?: string) =>
  Effect.gen(function* () {
    const info = yield* worktrees(main);
    const attached = info?.trees.some((t) => t.path !== preview && t.fields.includes(`branch ${ref}`));
    if (!info || attached) {
      return attached;
    }
    const fs = yield* FileSystem.FileSystem;
    const files = ["rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs", "BISECT_START"];
    for (const root of info.dirs) {
      for (const file of files) {
        const path = join(root, file);
        if (yield* fs.exists(path)) {
          const held = lines(yield* fs.readFileString(path));
          if (held.includes(ref) || held.includes(ref.slice("refs/heads/".length))) {
            return true;
          }
        }
      }
    }
    return false;
  }).pipe(
    Effect.orElseSucceed(() => undefined),
    // Another cleanup can remove a worktree between Git's listing and the directory count.
    Effect.repeat({ times: 2, while: (busy) => busy === undefined }),
  );

// Only preflight accepts a bare repo as the first entry. Branch deletion and
// --gone need a checkout there too.
export const parseWorktrees = (stdout: string, preflight = false) => {
  if (!stdout.endsWith("\0\0")) {
    return undefined;
  }
  const trees = [];
  for (const row of stdout.slice(0, -2).split("\0\0")) {
    const [path, ...fields] = row.split("\0");
    if (!path?.startsWith(preflight ? "worktree /" : "worktree ")) {
      return undefined;
    }
    const bare = preflight && trees.length === 0 && fields[0] === "bare";
    if (!bare && !fields.some((f) => f === "detached" || f.startsWith("branch "))) {
      return undefined;
    }
    if (preflight && !bare && !/^HEAD [a-f0-9]{40}([a-f0-9]{24})?$/.test(fields[0] ?? "")) {
      return undefined;
    }
    trees.push({ path: path.slice("worktree ".length), fields });
  }
  return trees;
};

// Git silently omits a linked checkout with a missing gitdir backlink. Count its directory too.
const worktrees = (main: string) =>
  Effect.gen(function* () {
    const list = yield* git(["-C", main, "worktree", "list", "--porcelain", "-z"], { quiet: true });
    const trees = parseWorktrees(list.stdout);
    if (list.exitCode !== 0 || list.stderr || isMisread(list.stdout) || !trees) {
      return undefined;
    }
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* answered(["-C", main, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const linked = join(dir, "worktrees");
    // A broken link here hides every linked checkout from Git.
    const names = (yield* entryAt(linked)) ? yield* fs.readDirectory(linked) : [];
    const dirs = [dir, ...names.map((name) => join(linked, name))];
    return trees.length === dirs.length ? { dir, trees, dirs } : undefined;
  });

// A moved repo can leave a directory where git finds an enclosing repo instead.
// Require the handoff's repo itself to appear among the worktrees.
const goneStatus = (repo: string, wt: string) =>
  Effect.gen(function* () {
    // Bash stripped trailing newlines; that could select a different repo.
    if (repo.endsWith("\n") || isMisread(repo) || isMisread(wt)) {
      return undefined;
    }
    const root = yield* realPath(repo);
    const info = yield* worktrees(root);
    if (!info?.trees.some((tree) => tree.path === root)) {
      return undefined;
    }
    // A damaged gitdir can give Git a placeholder path without changing the count.
    // Match each backlink to one listed checkout after the main one, even if prunable.
    const linked = new Set(info.trees.slice(1).map((tree) => join(tree.path, ".git")));
    for (const dir of info.dirs.slice(1)) {
      const backlink = (yield* readText(join(dir, "gitdir"))).replace(/\r?\n$/, "");
      if (!backlink.endsWith("/.git") || !linked.delete(resolve(dir, backlink))) {
        return undefined;
      }
    }
    if (info.trees.some((tree) => tree.path === wt)) {
      return "listed";
    }
    return (yield* entryAt(wt)) ? "present" : "absent";
  }).pipe(Effect.orElseSucceed(() => undefined));

// Dispatch compares the UTC seconds in a retirement with those in each handoff at that path.
export const recordRetired = (path: string, repo: string, branch: string, gone = false) =>
  Effect.gen(function* () {
    const dir = yield* state;
    if ([dir, path, repo, branch].some(isMisread)) {
      return yield* new FileError({ message: "cannot record a retirement with ambiguous UTF-8" });
    }
    yield* makeDirectory(dir, { recursive: true });
    const line = compact({ v: 1, at: yield* isoNow, path, repo, branch, ...(gone ? { gone } : null) });
    yield* writeText(`${dir}/retired.jsonl`, `${line}\n`, { flag: "a" });
  });

const goneError = (message: string, code = 1) => Effect.fail({ message, code });
const Handoff = Schema.Struct({ path: Schema.String, repo: nullable(Schema.String), branch: nullable(Schema.String) });

// Read to the end even after a match: a later handoff can name another repo or branch.
const lastHandoff = (path: string) =>
  Effect.gen(function* () {
    const file = `${yield* state}/handoffs.jsonl`;
    const unread = () => goneError(`could not read ${file}; nothing was removed`, 2);
    if (isMisread(file)) {
      return yield* unread();
    }
    let last: Schema.JsonObject | undefined;
    if (yield* isFile(file)) {
      const bytes = yield* FileSystem.FileSystem.use((fs) => fs.readFile(file)).pipe(Effect.catch(unread));
      if (!isUtf8(bytes)) {
        return yield* unread();
      }
      // The decoder skips the one BOM jq allows, at the start of the file, not each row.
      for (const [i, line] of new TextDecoder().decode(bytes).split("\n").entries()) {
        if (/^[ \t\r]*$/.test(line)) {
          continue;
        }
        const row = yield* jsonLine(line);
        if (row === undefined) {
          return yield* goneError(`${file}:${i + 1} is not JSON; nothing was removed`, 5);
        }
        if (row !== null && !isJsonObject(row)) {
          return yield* goneError(`malformed handoff in ${file}:${i + 1}; nothing was removed`, 5);
        }
        if (row?.path === path) {
          last = row;
        }
      }
    }
    if (!last) {
      return yield* goneError(`no handoff names ${path}, so no job waits on it; nothing to record`);
    }
    if (!Schema.is(Handoff)(last)) {
      return yield* unread();
    }
    const repo = last.repo ?? "";
    const branch = (last.branch ?? "").replace(/\n+$/, "");
    if ([repo, branch].some((value) => value.includes("\0") || isMisread(value))) {
      return yield* unread();
    }
    return { repo, branch };
  });

// Pin the parent as the child's cwd before checking its physical name. The dot keeps $(...)
// from stripping newlines. A later swap cannot redirect rmdir, and a late file stops it.
const removeEmpty = (path: string) => {
  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  // Bash's $(pwd -P) stripped trailing newlines, so it never matched these parents.
  if (parent.endsWith("\n")) {
    return Effect.succeed(false);
  }
  const script = 'here=$(pwd -P && printf .) && [ "$here" = "$1\n." ] && exec rmdir -- "$2"';
  return Effect.flatMap(Proc, (proc) =>
    proc.run("/bin/sh", ["-c", script, "sh", parent, path.slice(slash + 1)], { cwd: parent, inheritOutput: true }),
  ).pipe(
    Effect.map((ran) => ran.exitCode === 0),
    Effect.orElseSucceed(() => false),
  );
};

// A checkout a handoff started, removed without cleanup. The person says nothing was lost.
export const recoverGone = (path: string) =>
  Effect.gen(function* () {
    if (isMisread(path)) {
      return yield* goneError(`refusing to clean up ${path}: ${MISREAD}`, 2);
    }
    const fs = yield* FileSystem.FileSystem;
    const unread = () => goneError(`could not read ${path}; nothing was removed`, 2);
    const entry = yield* fs
      .lstat(path)
      .pipe(Effect.catch((error) => (error.reason._tag === "NotFound" ? Effect.undefined : unread())));
    if (entry?.type === "SymbolicLink") {
      return yield* goneError(`${path} is a link; check it by hand before recording it as gone`);
    }
    const empty = entry?.type === "Directory" && !(yield* fs.readDirectory(path).pipe(Effect.catch(unread))).length;
    if (entry && !empty) {
      const top = yield* gitOut(["-C", path, "rev-parse", "--show-toplevel"], { quiet: true });
      if (entry.type !== "Directory" || top.out === (yield* physical(path)).replace(/\n+$/, "")) {
        return yield* goneError(`${path} is still there; bercail cleanup ${path} retires it`);
      }
      return yield* goneError(
        `${path} is still there, but holds no checkout; if a cleanup removed it partway, ${leftoverHow(path)}`,
      );
    }
    const { repo, branch } = yield* lastHandoff(path);
    if (repo) {
      const status = yield* goneStatus(repo, path);
      if (!status) {
        return yield* goneError(
          `could not check ${path} against the full list of worktrees in ${repo}; check the repo and retry`,
          2,
        );
      }
      if (status === "listed") {
        return yield* goneError(`git still lists ${path} as a worktree; run git -C ${repo} worktree prune, then retry`);
      }
      if (status === "present" && (!empty || (yield* isLink(path)))) {
        return yield* goneError(`${path} is still there; check it by hand before recording it as gone`);
      }
    }
    // A signal must not skip the ledger once the folder is gone.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        if (empty && !(yield* removeEmpty(path))) {
          return yield* goneError(
            `could not remove the empty folder ${path}, or it is reached through a link; once it is gone, retry`,
          );
        }
        yield* recordRetired(path, repo, branch, true).pipe(
          Effect.tapError((error) => Console.error(error.message)),
          Effect.catch(() => goneError(`could not record ${path} in retired.jsonl`)),
        );
        const removed = empty ? `removed the empty folder ${path}; ` : "";
        const next = branch ? `; a dispatch of its job starts a new desk on ${branch} or a new branch` : "";
        yield* Console.log(`→ ${removed}recorded ${path} as retired${next}`);
      }),
    );
  });

export const retire = (main: string, branch: string, tip: string, preview?: string) =>
  Effect.gen(function* () {
    const keep = (why: string) => `branch ${branch} stays: ${why}`;
    const { name, readable } = yield* readTrunk(main);
    if (!readable || isMisread(name)) {
      return keep("cannot read the trunk");
    }
    if (branch === name) {
      return keep("it is the trunk");
    }
    const ref = `refs/heads/${branch}`;
    const local = `refs/heads/${name}`;
    const remote = `refs/remotes/origin/${name}`;
    const refs = yield* git(
      ["-C", main, "for-each-ref", "--format=%(refname) %(objectname) %(symref)", ref, local, remote],
      { quiet: true },
    );
    if (refs.exitCode !== 0 || refs.stderr || isMisread(branch) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(tip)) {
      return keep("cannot read its tip");
    }
    const rows = lines(refs.stdout);
    if (!rows.includes(`${ref} ${tip} `)) {
      return keep("it moved or is not a direct branch");
    }
    let proof;
    for (const row of rows) {
      const [key, sha, sym] = row.split(" ");
      if ((key === local || key === remote) && sha && !sym && (yield* landedOn(main, tip, sha))) {
        proof = `verify ${key} ${sha}`;
        break;
      }
    }
    if (!proof) {
      return keep(`not proven on ${name}`);
    }
    const busy = yield* checkedOut(main, ref, preview);
    if (busy !== false) {
      return keep(busy ? "checked out elsewhere" : "cannot read git worktrees");
    }
    if (preview !== undefined) {
      return `would delete branch ${branch} at ${tip}`;
    }
    const update = ["-C", main, "update-ref", "--no-deref"];
    const stdin = Buffer.from(`${proof}\ndelete ${ref} ${tip}\n`);
    if (!(yield* gitOk([...update, "--stdin"], { stdin, quiet: true }))) {
      return keep("it or the trunk moved, or git could not delete it");
    }
    // A checkout can take the same tip between the list and deletion. Restore only a still-absent ref.
    const after = yield* checkedOut(main, ref);
    if (after === false) {
      return `deleted branch ${branch} at ${tip}`;
    }
    return (yield* gitOk([...update, ref, tip, ""], { quiet: true }))
      ? keep(after ? "checked out during removal" : "cannot read git worktrees after removal")
      : `deleted branch ${branch} at ${tip} but could not restore it; check its worktrees and ref`;
  });

export const backlog = (main: string, backup?: string) =>
  Effect.gen(function* () {
    const refs = yield* git(["-C", main, "for-each-ref", "--format=%(refname:strip=2) %(objectname)", "refs/heads"]);
    if (refs.exitCode !== 0 || refs.stderr || isMisread(refs.stdout)) {
      return "cannot read all local branches";
    }
    if (backup !== undefined) {
      const fs = yield* FileSystem.FileSystem;
      const file = join(yield* fs.realPath(dirname(backup)), basename(backup));
      const info = yield* worktrees(main);
      if (!info || info.dir !== (yield* answered(["-C", main, "rev-parse", "--absolute-git-dir"]))) {
        return "--apply needs the main checkout and a readable list of all worktrees";
      }
      // A moved checkout's old path can now be another repo. Check the destination itself.
      const metadata = yield* fs.realPath(info.dir);
      for (let path = file; path !== dirname(path); path = dirname(path)) {
        if (dirname(path) === metadata || (yield* fs.exists(join(dirname(path), ".git")))) {
          return "name a new restore file outside Git checkouts and this repository's Git directory";
        }
      }
      yield* fs.writeFileString(file, refs.stdout, { flag: "wx", mode: 0o600 });
      yield* Console.log(`saved local branches to ${file}`);
    }
    for (const row of lines(refs.stdout.trimEnd())) {
      const [branch = "", tip = ""] = row.split(" ");
      yield* Console.log(yield* retire(main, branch, tip, backup === undefined ? "" : undefined));
    }
    return undefined;
  });

// Why linked worktree WT has something a removal would lose, or that git worktree remove
// refuses: uncommitted work, a commit that trunk or a remote branch does not hold, a
// lock, a submodule, or evidence the archive cannot copy.
export const worktreeRefusal = (wt: string, main: string, gitDir: string) =>
  Effect.gen(function* () {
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

const archiveError = (why: string) => Effect.fail({ code: 3, message: `${why}; nothing was removed` });
const unfinished = Effect.fail({ code: 2, message: "cleanup's archive did not finish; nothing was removed" });

// Whether the copy in DEST is there, and not a link to one.
export const isArchived = (dest: string) =>
  Effect.tryPromise(() => lstat(`${dest}/.bercail`)).pipe(
    Effect.map((info) => info.isDirectory()),
    Effect.orElseSucceed(() => false),
  );

export const archiveEvidence = (wt: string, dir: string) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const date = yield* proc
      .run("date", ["-u", "+%Y%m%dT%H%M%SZ"], { stderrFd: 2 })
      .pipe(Effect.catch((error) => Console.error(error.message).pipe(Effect.andThen(unfinished))));
    const stamp = date.stdout.replace(/\n+$/, "");
    if (date.exitCode !== 0 || !/^\d{8}T\d{6}Z$/.test(stamp)) {
      return yield* unfinished;
    }
    const repo = basename(dir);
    const name = basename(wt).replace(/\n+$/, "");
    const saved = `${stamp}-${name.startsWith(`${repo}.`) ? name.slice(repo.length + 1) : name}`;
    const dest = `${dir}/${saved}`;
    yield* makeDirectory(dir, { recursive: true }).pipe(
      Effect.tapError((error) => Console.error(error.message)),
      Effect.catch(() => archiveError(`could not make the archive dir ${dir}`)),
    );
    // mkdir and cp follow symlinks before .., but Bash's cd collapsed .. before
    // $(pwd -P). Check both byte paths, including a match after stripping final LFs.
    const checkout = Buffer.from(wt);
    for (const path of new Set([dir, resolve(dir)])) {
      const parent = yield* Effect.tryPromise(() => realpath(path, { encoding: "buffer" })).pipe(
        Effect.catch(({ cause }) => {
          const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
          return path !== dir && (code === "ENOENT" || code === "ENOTDIR")
            ? Effect.succeed(undefined)
            : archiveError(`could not make the archive dir ${dir}`);
        }),
      );
      if (parent?.indexOf(checkout) === 0) {
        const suffix = parent.subarray(checkout.length);
        if (suffix[0] === 0x2f || suffix.every((byte) => byte === 0x0a)) {
          return yield* archiveError(`the archive dir ${dir} is inside ${wt}`);
        }
      }
    }
    // A signal must not leave part of a copy under the name of a whole one.
    yield* Effect.uninterruptible(copyEvidence(wt, dest));
    return saved;
  });

const copyEvidence = (wt: string, dest: string) =>
  Effect.gen(function* () {
    const created = yield* Effect.tryPromise(() => mkdir(dest, { mode: 0o700 })).pipe(
      Effect.tapError((error) => Console.error(String(error.cause))),
      Effect.isSuccess,
    );
    if (!created) {
      return yield* archiveError(`could not make the archive dir ${dest}`);
    }
    const copied = yield* (yield* Proc).run("cp", ["-a", `${wt}/.bercail`, `${dest}/`], { stderrFd: 2 }).pipe(
      Effect.map(({ exitCode }) => exitCode === 0),
      Effect.catch((error) => Console.error(error.message).pipe(Effect.as(false))),
    );
    if (!copied) {
      yield* Effect.tryPromise(() => rm(dest, { recursive: true, force: true })).pipe(
        Effect.catch((error) => Console.error(String(error.cause))),
      );
      return yield* archiveError(`could not copy ${wt}/.bercail to ${dest}`);
    }
    if (!(yield* isArchived(dest))) {
      return yield* unfinished;
    }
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
