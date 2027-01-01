// bercail catch-up: replays a desk's one staged patch on a trunk that moved. Diffs
// are read as bytes (latin1 text): two lines are the same only when their bytes are.
import { Buffer, isUtf8 } from "node:buffer";
import { Console, Effect, FileSystem, Schema, Stdio, Stream } from "effect";
import { DESC_FILE, meta, short, trunkRefs } from "./describe.ts";
import { entryAt, exists } from "./files.ts";
import { childEnv, git, gitOk, gitOut, heedSigint } from "./git.ts";
import { UPSTREAM } from "./land.ts";
import { mergeWeights, weightEdits, weightsPath } from "./mergeWeights.ts";
import { Proc } from "./platform/capabilities.ts";
import { updateHead } from "./platform/gitTransaction.ts";
import { isDirectory, isFile, originUrl, trunk as trunkOf } from "./repo.ts";

// How the checks read history: textual, a path per file, no context lines.
const DIFF = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-prefix",
  "--full-index",
  "--ignore-submodules=none",
  "--submodule=short",
  "-U0",
  "--inter-hunk-context=0",
];

interface FileDiff {
  // The commit that made the change; empty in a diff of two trees.
  readonly commit: string;
  // As git writes it, quoted when it must be.
  readonly path: string;
  created: boolean;
  deleted: boolean;
  changedMode: boolean;
  binary: boolean;
  // A regular file on both sides, its mode the same.
  regular: boolean;
  // Its blobs, all zeros for none. Git names neither when only the mode changed.
  from?: string;
  to?: string;
  // AT is the old side's line where the cut starts, or the one the added lines follow.
  readonly hunks: Array<{ readonly at: number; readonly cut: Array<string>; readonly added: Array<string> }>;
}

// The files of a DIFF, one record a commit and parent for a commit's.
function* files(diff: string): Generator<FileDiff> {
  let commit = "";
  let file: FileDiff | undefined;
  for (let at = 0; at < diff.length;) {
    const lf = diff.indexOf("\n", at);
    const end = lf < 0 ? diff.length : lf;
    const line = diff.slice(at, end);
    at = end + 1;
    const hunk = file?.hunks.at(-1);
    if (hunk && line.startsWith("-")) {
      hunk.cut.push(line.slice(1));
    } else if (hunk && line.startsWith("+")) {
      hunk.added.push(line.slice(1));
    } else if (line.startsWith("@@ ")) {
      file?.hunks.push({ at: Number.parseInt(line.slice("@@ -".length), 10), cut: [], added: [] });
    } else if (line.startsWith("diff --git ")) {
      if (file) {
        yield file;
      }
      // The path twice, with a space between.
      const paths = line.slice("diff --git ".length);
      const path = paths.slice(0, (paths.length - 1) / 2);
      const unknown = { created: false, deleted: false, changedMode: false, binary: false, regular: false };
      file = { commit, path, ...unknown, hunks: [] };
    } else if (file && line.startsWith("new file mode ")) {
      file.created = true;
    } else if (file && line.startsWith("deleted file mode ")) {
      file.deleted = true;
    } else if (file && line.startsWith("old mode ")) {
      file.changedMode = true;
    } else if (file && line.startsWith("index ")) {
      const [, blobs, mode] = line.split(" ");
      [file.from, file.to] = blobs?.split("..") ?? [];
      file.regular = mode === "100644" || mode === "100755";
    } else if (file && line.startsWith("Binary files ")) {
      file.binary = true;
    } else if (/^[0-9a-f]+$/.test(line)) {
      commit = line;
    }
  }
  if (file) {
    yield file;
  }
}

// Only punctuation and spaces, as LC_ALL=C has them: no byte of a letter beyond ASCII.
const isBare = (text: string) => /^[\t-\r -/:-@[-`{-~]*$/.test(text);

// A blob or a line of a path, as one key.
const of = (path: string, value: string) => `${path}\0${value}`;

interface Range {
  readonly head: string;
  // The oldest commit whose work the index may lack.
  readonly base: string;
  readonly staged: string;
  // The commits this desk made itself.
  readonly own: ReadonlySet<string>;
  // Only first slices require evidence linking cuts to a different path.
  readonly moved: ReadonlySet<string> | undefined;
  // The index may lack trunk's work up to this commit; empty when it holds all of it.
  readonly missed: string;
}

// A fresh patch can conflict with an earlier worktree's base without
// continuing the edit at HEAD. Check it for reverts just as we check a
// patch /validate described on this HEAD and index.
// A line or file trunk added is the desk's to drop once the index has held it:
// any but those up to MISSED, unless the desk has committed the file since. A
// line of only punctuation, cut by a commit the index has held, proves no revert
// unless its hunk also drops a line trunk added.
// The first reason in each file, or none when git cannot say.
const revertReasons = ({ head, base, staged, own, missed, moved }: Range, reused: boolean) =>
  Effect.gen(function* () {
    const lacks = missed === "" ? undefined : yield* git(["rev-list", `${base}..${missed}`]);
    // Newest first.
    const commits = yield* git(["rev-list", "--topo-order", `${base}..${head}`]);
    if ((lacks && lacks.exitCode !== 0) || commits.exitCode !== 0) {
      return undefined;
    }
    const history = yield* git(["diff-tree", "--stdin", "-m", "-r", "-p", ...DIFF], {
      stdin: Buffer.from(commits.stdout),
      stdoutEncoding: "latin1",
    });
    const patch = yield* git(["diff", ...DIFF, head, staged, "--"], { stdoutEncoding: "latin1" });
    if (history.exitCode !== 0 || patch.exitCode !== 0) {
      return undefined;
    }

    const unheld = new Set(lacks?.stdout.split("\n"));
    // Paths, then a path and a blob or a line of it.
    const written = new Set<string>();
    const created = new Set<string>();
    const changedMode = new Set<string>();
    const former = new Set<string>();
    const cut = new Set<string>();
    const cutAnywhere = new Set<string>();
    const bareCut = new Set<string>();
    const landed = new Set<string>();
    const unseenLanded = new Set<string>();
    const wasBinary = new Map<string, boolean>();

    for (const { commit, path, from, hunks, ...file } of files(history.stdout)) {
      if (reused) {
        wasBinary.set(path, file.binary || wasBinary.get(path) === true);
      }
      const trunk = !own.has(commit);
      if (!trunk) {
        written.add(path);
      }
      const unseen = trunk && unheld.has(commit) && !written.has(path);
      if (file.changedMode) {
        changedMode.add(path);
      }
      // A stale path holds one of its earlier blobs, or none. On a reused
      // branch the new index may have started empty even for an existing file.
      if (unseen && reused) {
        former.add(of(path, "0".repeat(head.length)));
      }
      if (from !== undefined && (unseen || !/^0+$/.test(from))) {
        former.add(of(path, from));
      }
      if (!trunk) {
        continue;
      }
      if (file.created) {
        created.add(path);
      }
      for (const hunk of hunks) {
        for (const text of hunk.cut) {
          if (isBare(text) && !unseen) {
            bareCut.add(of(path, text));
          } else {
            cut.add(of(path, text));
            cutAnywhere.add(text);
          }
        }
        for (const text of hunk.added) {
          landed.add(of(path, text));
          if (unseen) {
            unseenLanded.add(of(path, text));
          }
        }
      }
    }

    const reason = ({ path, to, hunks, ...file }: FileDiff) => {
      if (file.changedMode && changedMode.has(path)) {
        return "changes a mode that changed since an earlier checkout";
      }
      if (to !== undefined && former.has(of(path, to))) {
        return "goes back to an earlier version";
      }
      for (const hunk of hunks) {
        const dropped = hunk.cut.find((text) => unseenLanded.has(of(path, text)));
        if (dropped !== undefined) {
          return `drops a line trunk added: ${dropped}`;
        }
        const dropsTrunk = hunk.cut.some((text) => landed.has(of(path, text)));
        const back = hunk.added.find(
          (text) =>
            cut.has(of(path, text)) ||
            // Trunk may have moved the line here from another path.
            (created.has(path) && cutAnywhere.has(text) && (!moved || moved.has(of(path, text)))) ||
            (dropsTrunk && bareCut.has(of(path, text))),
        );
        if (back !== undefined) {
          return `brings back a line trunk cut: ${back}`;
        }
      }
      return undefined;
    };
    const reasons = new Map<string, string>();
    for (const file of files(patch.stdout)) {
      // A binary diff has no lines to check for a partial revert. A new
      // worktree can still carry a binary path untouched by this history.
      if (wasBinary.get(file.path) || (file.binary && wasBinary.has(file.path))) {
        reasons.set(file.path, "binary changes overlap earlier work and cannot be checked line by line");
        return reasons;
      }
      const why = reason(file);
      // A file that became a link is two records.
      if (why !== undefined && !reasons.has(file.path)) {
        reasons.set(file.path, why);
      }
    }
    return reasons;
  });

class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}
const refuse = (message: string) => Effect.fail(new Refused({ message }));
const gitFailed = (args: ReadonlyArray<string>) =>
  refuse(`git ${args.find((arg) => !arg.startsWith("-"))} failed; inspect git status`);

// What git prints, as bytes, given STDIN's. A git that fails ends the check, which then refuses.
const read = (args: ReadonlyArray<string>, stdin = "") =>
  git(args, { stdin: Buffer.from(stdin, "latin1"), stdoutEncoding: "latin1" }).pipe(
    Effect.flatMap((ran) => (ran.exitCode === 0 ? Effect.succeed(ran.stdout) : gitFailed(args))),
  );

// A copy can leave the source at the same blob as the new file. For a
// deletion, look for all the new file's lines in order in the old one.
const movedFrom = (source: FileDiff, target: FileDiff) => {
  if (source.path === target.path) {
    return false;
  }
  if (!source.deleted) {
    return source.to !== undefined && source.to === target.to;
  }
  const lines = target.hunks[0]?.added ?? [];
  let next = 0;
  for (const line of source.hunks[0]?.cut ?? []) {
    if (line === lines[next]) {
      next++;
    }
  }
  return next === lines.length;
};

// A path-limited log follows the parent that carried the file through a
// merge. A combined diff stops at a creation in the merge itself, without
// mistaking a file missing on just one parent for a new file.
const firstSliceMoves = (base: string, head: string, staged: string) =>
  Effect.gen(function* () {
    const moved = new Set<string>();
    const range = `${base}..${head}`;
    const names = ["--no-renames", "--name-only", "-z"];
    const changed = yield* read(["diff", ...names, "--diff-filter=M", head, staged, "--"]);
    const created = new Set((yield* read(["log", ...names, "--format=", "--diff-filter=A", range])).split("\0"));
    const targets: Array<FileDiff> = [];
    for (const path of changed.split("\0")) {
      if (!path || !created.has(path)) {
        continue;
      }
      const bytes = Buffer.from(path, "latin1");
      if (!isUtf8(bytes)) {
        // Git needs a text path here. The stamped check can still use quoted names.
        continue;
      }
      const creation = yield* read([
        "--literal-pathspecs",
        "log",
        "-1",
        "--format=%H",
        "--diff-merges=combined",
        "--diff-filter=A",
        "-p",
        ...DIFF,
        range,
        "--",
        bytes.toString(),
      ]);
      // Only an ordinary creation is positive evidence, never a combined diff.
      const [target] = files(creation);
      if (target?.created && target.hunks[0]?.added.some((line) => !isBare(line))) {
        targets.push(target);
      }
    }
    // A cut on an independent branch cannot have supplied this creation.
    for (const [commit, group] of Map.groupBy(targets, (file) => file.commit)) {
      const history = yield* read(["log", "--no-merges", "--format=%H", "-p", ...DIFF, `${base}..${commit}`]);
      for (const source of files(history)) {
        for (const target of group) {
          if (!movedFrom(source, target)) {
            continue;
          }
          const kept = new Set(target.hunks[0]?.added);
          for (const text of source.hunks.flatMap(({ cut }) => cut)) {
            if (!kept.has(text)) {
              moved.add(of(target.path, text));
            }
          }
        }
      }
    }
    return moved;
  });

// ROW up to its last word or number, or none when it ends in neither.
const stem = (row: string) => {
  const last = row.search(/(?<![^ \t])[0-9A-Za-z]+(?:\.[0-9]+)?$/);
  return last < 0 ? undefined : row.slice(0, last);
};

// The same rows, each with only its last word or number changed. A second edit
// on a row could hide the return of an older value.
const sameRows = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
  before.length === after.length &&
  before.every((row, i) => stem(row) !== undefined && stem(row) === stem(after[i] ?? ""));

// The first edit that doesn't continue HEAD, if any. Keep it quiet until we
// know whether the separate revert check lets the patch through.
const continuationProblem = ({ head, base, staged, own, moved }: Range) =>
  Effect.gen(function* () {
    const range = `${base}..${head}`;
    // Reused desks still check every trunk cut, but may move their own lines.
    const trunkCut = new Set<string>();
    if (!moved) {
      const commits = (yield* read(["rev-list", range])).split("\n").filter((id) => !own.has(id));
      // Keep rev-list's final newline: diff-tree skips an id without it.
      const history = yield* read(["diff-tree", "--stdin", "-m", "-r", "-p", ...DIFF], commits.join("\n"));
      for (const { hunks } of files(history)) {
        for (const text of hunks.flatMap(({ cut }) => cut)) {
          trunkCut.add(text);
        }
      }
    }

    // Deleted names too, to catch a whole deleted file restored under a new one.
    const names = ["--no-renames", "--name-only", "-z"];
    const patched = yield* read(["diff", ...names, "--ignore-submodules=none", head, staged, "--"]);
    const deleted = yield* read(["log", "-m", ...names, "--diff-filter=D", "--format=", range]);
    const paths = Buffer.from(patched + deleted, "latin1");
    // Git gets a path as text, so it would find nothing under any other name.
    if (!isUtf8(paths)) {
      const name = (patched + deleted).split("\0").find((path) => !isUtf8(Buffer.from(path, "latin1")));
      const quoted = JSON.stringify(name).replaceAll(
        /[\u007f-\u00ff]/g,
        (byte) => `\\${byte.charCodeAt(0).toString(8)}`,
      );
      return `${quoted}: cannot check the history of a non-UTF-8 path`;
    }

    // From HEAD to every tree since BASE, BASE's included: each diff has HEAD's
    // line numbers.
    const tree = (yield* read(["rev-parse", `${head}^{tree}`])).trim();
    const trees = yield* read(["rev-list", "--boundary", "--no-commit-header", `--format=${tree} %T`, range]);
    const older = yield* read(
      [
        "--literal-pathspecs",
        "diff-tree",
        "--stdin",
        "-r",
        "-p",
        ...DIFF,
        "--",
        ...paths.toString().split("\0").slice(0, -1),
      ],
      trees,
    );
    // Again to HEAD^ and BASE: diff follows the person's diff.algorithm, diff-tree
    // does not, and each can find a line cut or added that the other does not.
    const parent = yield* read(["diff", ...DIFF, head, `${head}^`, "--"]);
    const oldest = yield* read(["diff", ...DIFF, head, base, "--"]);
    // Paths, or a path and a line of it, by its number or its text.
    const unclear = new Map<string, string>();
    const formerBlobs = new Set<string | undefined>();
    const landed = new Set<string>();
    const removed = new Set<string>();
    // The files some older tree lacks: how many lines they have now, and which.
    const length = new Map<string, number>();
    const present = new Set<string>();
    for (const { path, to, hunks, ...file } of files(older + parent + oldest)) {
      if (file.binary) {
        unclear.set(path, "binary history cannot be checked line by line");
      }
      if (file.created) {
        formerBlobs.add(to);
      }
      for (const { at, cut, added } of hunks) {
        cut.forEach((_, i) => landed.add(of(path, `${at + i}`)));
        added.forEach((text) => removed.add(of(path, text)));
        if (file.deleted) {
          length.set(path, cut.length);
          cut.forEach((text) => present.add(of(path, text)));
        }
      }
    }

    // What the commit at HEAD did, read backwards: a cut here is a line it added.
    // A commit can leave other paths staged (--only), so no other file may change.
    const touched = new Set<string>();
    const grew = new Set<string>();
    const shrank = new Set<string>();
    const rewrote = new Set<string>();
    for (const { path, hunks } of files(parent)) {
      touched.add(path);
      for (const { at, cut, added } of hunks) {
        if (added.length === 0) {
          grew.add(path);
        } else if (cut.length === 0) {
          shrank.add(path);
        } else if (sameRows(cut, added)) {
          rewrote.add(of(path, `${at},${cut.length}`));
        } else if (cut.length === added.length) {
          unclear.set(path, "HEAD rewrote more than the last word or number of a row");
        }
      }
    }

    for (const { path, to, hunks, ...file } of files(yield* read(["diff", ...DIFF, head, staged, "--"]))) {
      if (!file.regular || hunks.length === 0) {
        if (file.changedMode) {
          return `${path}: changes the file mode`;
        }
        if (file.binary) {
          return `${path}: binary changes cannot be checked line by line`;
        }
        if (file.created || file.deleted) {
          return `${path}: ${file.created ? "adds" : "deletes"} a file instead of editing it`;
        }
        return `${path}: no text changes to a regular file`;
      }
      const why = unclear.get(path);
      if (why) {
        return `${path}: ${why}`;
      }
      if (formerBlobs.has(to)) {
        return `${path}: recreates a deleted file`;
      }
      if (!touched.has(path)) {
        return `${path}: HEAD did not touch this path`;
      }
      // A path an older tree lacks can be a move split across commits. Only an
      // append keeps the whole file at HEAD without relying on its former name.
      const end = length.get(path);
      for (const { at, cut, added } of hunks) {
        if (end !== undefined && (cut.length > 0 || at !== end)) {
          return `${path}: only an append is allowed because an earlier tree lacks this file`;
        }
        if (added.length === 0) {
          if (!shrank.has(path)) {
            return `${path}: cuts lines but HEAD did not cut lines here`;
          }
          if (cut.some((_, i) => landed.has(of(path, `${at + i}`)))) {
            return `${path}: cuts a line added since an earlier checkout`;
          }
        } else if (cut.length === 0) {
          if (!grew.has(path)) {
            return `${path}: adds lines but HEAD did not add lines here`;
          }
        } else if (!rewrote.has(of(path, `${at},${cut.length}`))) {
          return `${path}: does not rewrite the same rows as HEAD`;
        } else if (!sameRows(cut, added)) {
          return `${path}: changed more than the last word or number of a row`;
        }
        const back = (text: string) =>
          removed.has(of(path, text)) ||
          (end !== undefined && !present.has(of(path, text)) && (moved?.has(of(path, text)) ?? trunkCut.has(text)));
        if (added.some(back)) {
          return `${path}: restores a line removed since an earlier checkout`;
        }
      }
    }
    return undefined;
  });

// A reflog, newest move first: each the commit it ended on, a space and what Git
// says of it. None when Git cannot read it.
const reflog = (ref: string) =>
  gitOut(["reflog", "show", "--format=%H %gs", ref], { stdoutEncoding: "latin1" }).pipe(
    Effect.map(({ ok, out }) => (ok ? out.split("\n") : [])),
  );
const idOf = (move = "") => move.slice(0, move.indexOf(" "));
const said = (move = "") => move.slice(move.indexOf(" ") + 1);
// An amend is no "commit: ", nor is a commit without a message: git drops the space.
const isCommit = (move?: string) => said(move).startsWith("commit: ");

// Both reflogs show how the index came to sit on HEAD. A commit, a fast-forward
// merge and catch-up's own fast-forward each leave it holding the new HEAD's
// work. Any other move may not, so return where the last one ended: the index can
// lack trunk work up to there, or none (empty) once a later catch-up checked it
// against every older checkout. A desk that moved in another way since its last
// commit or catch-up is undefined, except off the slice's own land commit when
// trunk moved first: that puts the index back as it was, so look past the pair.
// Only the last such commit must match the index; the desk may have fixed earlier ones.
const missedUpTo = (head: string, staged: string, branchLog: ReadonlyArray<string>, headLog: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let at = 0;
    while (branchLog[at]?.startsWith(`${head} reset: moving to `) && isCommit(branchLog[at + 1])) {
      if (at === 0 && (yield* gitOut(["rev-parse", `${idOf(branchLog[1])}^{tree}`])).out !== staged) {
        return undefined;
      }
      at += 2;
    }
    if (!branchLog[at]?.startsWith(`${head} `) || branchLog.slice(0, at).some((move, i) => move !== headLog[i])) {
      return undefined;
    }
    let committed = false;
    for (; at < branchLog.length && branchLog[at] === headLog[at]; at++) {
      const how = said(branchLog[at]);
      const before = branchLog[at + 1];
      if (how.startsWith("catch-up: fast-forward to ")) {
        return "";
      }
      if (how.startsWith("merge ") && how.endsWith(": Fast-forward")) {
        continue;
      }
      // Off the desk's own commit, to its parent: no trunk work leaves the index.
      if (how.startsWith("reset: moving to ") && isCommit(before)) {
        if ((yield* gitOut(["rev-parse", `${idOf(before)}^`])).out === idOf(branchLog[at])) {
          continue;
        }
      }
      if (!isCommit(branchLog[at])) {
        break;
      }
      // Every parent, so a merge's never match.
      const { out: parent } = yield* gitOut(["show", "-s", "--format=%P", idOf(branchLog[at])]);
      if (idOf(before) !== parent || idOf(headLog[at + 1]) !== parent) {
        break;
      }
      committed = true;
    }
    const last = idOf(branchLog[at]);
    // A worktree starts out holding the commit it was created on.
    const created = at === branchLog.length - 1 && at < headLog.length;
    if (created && headLog.slice(at).every((move) => idOf(move) === last)) {
      return "";
    }
    return committed ? last : undefined;
  });

const inspectHistory = (from: string, tip: string) =>
  `\nIn the desk, compare git diff --cached with git log -m -p ${from.slice(0, 12)}..${tip.slice(0, 12)}\n`;

const mayRevert = (base: string, reasons: ReadonlyArray<string>, next = "") =>
  Effect.gen(function* () {
    // Bytes, as the patch has them: 120 of a line can end inside a character.
    const lines = reasons.map((why) => `catch-up: ${why}\n`).join("");
    const stdio = yield* Stdio.Stdio;
    yield* Stream.run(Stream.make(Buffer.from(lines, "latin1")), stdio.stderr({ endOnDone: false }));
    return yield* refuse(`the index may revert trunk work; inspect the patch against ${base.slice(0, 12)}${next}`);
  });

// A clean replay lists no conflicts. Ask Git which path it would put back.
const replayDifference = (tree: string, staged: string) =>
  Effect.gen(function* () {
    const args = ["diff", "--name-only", "--no-renames", "--ignore-submodules=none", tree, staged, "--"];
    const { stdout } = yield* git(args, { stdoutEncoding: "latin1" });
    const [path] = stdout.split("\n", 1);
    return `${path ? `${path}: ` : ""}replay from an earlier checkout differs from the index`;
  });

// Raw entries include both blob ids, both modes and the literal path, even for binary files.
const patchEntries = (base: string, tree: string) =>
  read(["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none", base, tree, "--"]);

// Accept an older stamp only across uninterrupted catch-ups of the same patch.
// Never restamp validation evidence for a tree it didn't check.
const checkStamp = (head: string, staged: string, branchLog: ReadonlyArray<string>, headLog: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const bases = [head];
    for (const [i, move] of branchLog.entries()) {
      const previous = idOf(branchLog[i + 1]);
      if (!previous || move !== headLog[i] || !move.startsWith(`${bases[i]} catch-up: fast-forward to `)) {
        break;
      }
      bases.push(previous);
    }
    if (yield* isFile(DESC_FILE)) {
      const fs = yield* FileSystem.FileSystem;
      const described = yield* fs.readFileString(DESC_FILE).pipe(Effect.orElseSucceed(() => ""));
      const base = meta(described, "base");
      const tree = meta(described, "tree");
      const matches =
        base === head
          ? tree === staged
          : bases.includes(base) &&
            tree.length === staged.length &&
            /^[0-9a-f]+$/.test(tree) &&
            (yield* readerTests) !== "" &&
            (yield* gitOut(["cat-file", "-t", tree])).out === "tree" &&
            (yield* gitOk(["merge-base", "--is-ancestor", base, head])) &&
            (yield* patchEntries(base, tree)) === (yield* patchEntries(head, staged));
      if (!matches) {
        return yield* refuse(
          "the description does not match HEAD and the index; inspect the staged patch before /validate",
        );
      }
    }
  });

// A no-op merge overwrites ORIG_HEAD and a switch can carry the index from any
// earlier checkout. So replaying the patch from every commit in the reflogs must
// not restore trunk work missing from the index. Fails with why it may.
const checkHistory = (
  head: string,
  staged: string,
  tip: string,
  branchLog: ReadonlyArray<string>,
  headLog: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    // Git shows the branch's reflog for a HEAD one it has not or cannot read, and
    // fails to log a move in one it cannot write only after the branch has moved.
    // Reftable keeps them in no such file.
    const headFile = (yield* gitOut(["rev-parse", "--git-path", "logs/HEAD"])).out;
    const fs = yield* FileSystem.FileSystem;
    const open =
      (yield* gitOk(["reflog", "exists", "HEAD"])) &&
      (!(yield* exists(headFile)) ||
        (yield* fs.access(headFile, { readable: true, writable: true }).pipe(Effect.isSuccess)));
    if (!branchLog.at(-1)?.includes(" branch: Created from ") || headLog.length === 0 || !open) {
      return yield* refuse("cannot verify the desk base; inspect the branch and HEAD reflogs and staged patch");
    }
    // Unstaging and stashing log a reset in HEAD alone. Match past it only
    // at the same commit, keeping switches and the reset after a blank checkout.
    const aligned: Array<string> = [];
    for (const [i, move] of headLog.entries()) {
      const older = headLog[i + 1];
      if (move !== branchLog[aligned.length] && said(older) !== "" && move === `${idOf(older)} reset: moving to HEAD`) {
        continue;
      }
      aligned.push(move);
    }
    // `git worktree add` logs a blank entry and a reset in HEAD alone. Bound
    // the index history there only when the branch agrees on the commit and
    // every move since. Keep older bases as evidence of trunk cuts: even a
    // soft reset after --no-checkout can leave the same two entries.
    const at = aligned.length - 2;
    const start = idOf(branchLog[at]);
    const checkout = aligned.at(-1);
    const reused =
      at < branchLog.length - 1 &&
      checkout === `${start} ` &&
      aligned[at] === `${start} reset: moving to HEAD` &&
      aligned.slice(0, at).every((move, i) => move === branchLog[i]);
    const branch = reused ? [...branchLog.slice(0, at), checkout] : branchLog;
    const last = yield* missedUpTo(head, staged, branch, aligned);
    const missed = reused && last === "" ? start : last;
    const here = new Set(headLog.map(idOf));
    let earlierOnly = reused;
    const bases: Array<string> = [];
    let conflict: { readonly base: string; readonly missed: string } | undefined;
    let undone: { readonly base: string; readonly tree: string } | undefined;
    for (const old of [...new Set([...branchLog.map(idOf), ...here])].sort()) {
      if (old === head) {
        continue;
      }
      const { ok, out: base } = yield* gitOut(["merge-base", old, head]);
      if (!ok) {
        return yield* refuse("cannot verify an earlier checkout; inspect the HEAD reflog");
      }
      if (base === head) {
        continue;
      }
      bases.push(base);
      const replay = ["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${base}`];
      const { exitCode, stdout } = yield* git([`--attr-source=${head}`, ...replay, head, staged], {
        stdoutEncoding: "latin1",
      });
      const [tree = "", path] = stdout.split("\n", 2);
      if (exitCode === 0 && tree === staged) {
        continue;
      }
      if (exitCode > 1) {
        return yield* mayRevert(base, ["git merge-tree failed on an earlier checkout"]);
      }
      if (missed === undefined) {
        const why =
          exitCode === 0
            ? yield* replayDifference(tree, staged)
            : `${path ? `${path}: ` : ""}the reflogs do not establish the index history for this replay conflict`;
        return yield* mayRevert(
          base,
          [why],
          `${inspectHistory(base, tip)}In a bercail desk, leave the staged work untouched. ` +
            "Report this refusal and the history range above to Shep so it can start a new desk.\n" +
            "Outside a desk only, choose a new branch and a directory outside this worktree:\n" +
            `git worktree add -b NEW_BRANCH NEW_DIR ${tip}\n` +
            "In NEW_DIR, recreate and stage only the intended edits, then run /validate.",
        );
      }
      if (here.has(old)) {
        earlierOnly = false;
      }
      conflict = { base, missed };
      // A clean replay that differs puts back trunk work the slice drops.
      if (exitCode === 0) {
        undone = { base, tree };
      }
    }
    if (conflict === undefined) {
      return;
    }

    // Even a clean replay can bracket a skipped value if the file returned to its
    // starting contents. Check the whole range once, across all bases.
    const { ok, out: base } = yield* gitOut(["merge-base", "--octopus", head, ...bases]);
    if (!ok) {
      return yield* mayRevert(conflict.base, ["cannot find a common base for the earlier checkouts"]);
    }
    // Only HEAD records which commits were made in this worktree.
    const own = new Set(headLog.flatMap((move) => (isCommit(move) ? [idOf(move)] : [])));
    const moved = own.size === 0 ? yield* firstSliceMoves(base, head, staged) : undefined;
    const range = { head, base, staged, missed: conflict.missed, own, moved };
    const unstamped =
      inspectHistory(base, tip) +
      "If every edit is intended, run /validate on this HEAD and index, then retry catch-up.";
    if (undone === undefined) {
      const problem = yield* continuationProblem(range).pipe(Effect.catch((error) => Effect.succeed(error.message)));
      if (problem === undefined) {
        return;
      }
      if (!earlierOnly && !(yield* isFile(DESC_FILE))) {
        return yield* mayRevert(conflict.base, [problem], unstamped);
      }
    } else if (!(yield* isFile(DESC_FILE))) {
      return yield* mayRevert(undone.base, [yield* replayDifference(undone.tree, staged)], unstamped);
    }
    const reasons = yield* revertReasons(range, reused);
    if (reasons === undefined) {
      return yield* mayRevert(conflict.base, ["cannot read the history or patch to check for reverts"]);
    }
    if (reasons.size === 0) {
      return;
    }
    return yield* mayRevert(
      conflict.base,
      [...reasons].map(([path, why]) => `${path}: ${why.slice(0, 120)}`),
    );
  });

// The patch FROM..TO without hunk positions and blob ids; paths, modes, whitespace
// and binary changes stay.
const changedLines = (from: string, to: string) =>
  read([
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=none",
    "--submodule=short",
    "--binary",
    "-U0",
    "--inter-hunk-context=0",
    from,
    to,
    "--",
  ]).pipe(
    Effect.map((diff) =>
      diff
        .split("\n")
        .filter((line) => !/^(index|@@) /.test(line))
        .join("\n"),
    ),
  );

// $(git ...) of a git that must not fail.
const must = (...args: ReadonlyArray<string>) =>
  gitOut(args).pipe(Effect.flatMap(({ ok, out }) => (ok ? Effect.succeed(out) : gitFailed(args))));

// A path or value read as bytes, as text for a message.
const text = (bytes: string) => Buffer.from(bytes, "latin1").toString();

// lstat's, so a link is one, or none when nothing is there.
const entryType = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.lstat(path)).pipe(
    Effect.map((info) => info.type),
    Effect.orElseSucceed(() => undefined),
  );

// Compare the blobs, not a patch that a diff driver can hide. Keep every other
// rule in order, including duplicates. Only accept simple unquoted patterns.
const otherRules = (id: string) =>
  Effect.gen(function* () {
    // Keep well below Git's attribute file limit. A BOM can gain or lose its
    // special meaning when the first line moves, so stick to plain ASCII.
    if (Number(yield* read(["cat-file", "-s", id])) > 1024 * 1024) {
      return undefined;
    }
    const blob = yield* read(["cat-file", "blob", id]);
    if (/[^\t\n -~]/.test(blob) || blob.includes("[attr]")) {
      return undefined;
    }
    return blob
      .split("\n")
      .filter((line) => !/^(?:#.*|[\t ]*|[a-zA-Z0-9_./*-]+[\t ]+linguist-generated=true)$/.test(line))
      .join("\n");
  });

const onlyGenerated = (change: string) =>
  Effect.gen(function* () {
    const [from, to, oldId, newId] = change.split(" ");
    if ((from !== ":100644" && from !== ":000000") || to !== "100644" || !oldId || !newId) {
      return false;
    }
    // The replay used trunk's rules, not a version edited by both sides.
    if (!(yield* gitOk(["diff", "--cached", "--quiet", "--no-ext-diff", "HEAD", "--", ".gitattributes"]))) {
      return false;
    }
    // An explicit value can mask a bare attribute that expands a macro. Git
    // allows definitions in the root file and these three other places.
    for (const args of [
      ["rev-parse", "--git-path", "info/attributes"],
      ["var", "GIT_ATTR_GLOBAL"],
      ["var", "GIT_ATTR_SYSTEM"],
    ]) {
      const path = (yield* read(args)).slice(0, -1);
      if (!path || !isUtf8(Buffer.from(path, "latin1")) || (yield* entryAt(text(path)))) {
        return false;
      }
    }
    const before = from === ":000000" ? "" : yield* otherRules(oldId);
    return before !== undefined && before === (yield* otherRules(newId));
  }).pipe(Effect.orElseSucceed(() => false));

// Removing a tracked override can activate a local filter midway through checkout.
// Check both the worktree's and the index's rules, even for a generated-only edit.
const checkAttributes = (raw: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let paths = "";
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [change = "", path = ""] = raw.slice(i, i + 2);
      if (
        path.split("/").at(-1) === ".gitattributes" &&
        (path !== ".gitattributes" || !(yield* onlyGenerated(change)))
      ) {
        return yield* refuse(`${text(path)} changed; inspect the rules and handle the checkout separately`);
      }
      paths += `${path}\0`;
    }
    for (const source of [[], ["--cached"]]) {
      const check = ["check-attr", ...source, "-z", "--stdin", "filter", "working-tree-encoding"];
      const found = (yield* read(check, paths)).split("\0");
      for (let i = 0; i + 2 < found.length; i += 3) {
        const [path = "", attr, value = ""] = found.slice(i, i + 3);
        if (value !== "unspecified" && value !== "unset") {
          return yield* refuse(`${text(path)} uses ${attr}; handle its checkout separately`);
        }
      }
    }
  });

// Refuse known obstructions before touching any files, including ignored
// contents of a directory trunk replaces or a file in a parent slot.
const checkInTheWay = (raw: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let added = "";
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [change = "", bytes = ""] = raw.slice(i, i + 2);
      const path = text(bytes);
      if (/^:160000 | 160000 /.test(change)) {
        return yield* refuse(`update the submodule at ${path} separately`);
      }
      if (!change.endsWith(" A")) {
        continue;
      }
      // No file call here takes such a name, so what is in its way cannot be seen.
      if (!isUtf8(Buffer.from(bytes, "latin1"))) {
        return yield* refuse(`the name of ${path} is not UTF-8; handle its checkout separately`);
      }
      added += `${bytes}\0`;
      // The topmost parent that is no folder, else the path itself.
      let slot = path;
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        const parent = path.slice(0, end);
        const type = yield* entryType(parent);
        if (type !== undefined && type !== "Directory") {
          slot = parent;
        }
      }
      if ((yield* entryType(slot)) === undefined) {
        continue;
      }
      if ((yield* must("--literal-pathspecs", "ls-files", "--others", "--directory", "--", slot)) !== "") {
        return yield* refuse(`move untracked files at ${slot} out of the way first`);
      }
    }
    return Buffer.from(added, "latin1");
  });

// read-tree -u overwrites even an ignored file saved after checkInTheWay.
// Let it update tracked paths only. checkout-index without force creates the
// additions exclusively, after any tracked file/directory swaps have made room.
const checkoutFiles = (gitDir: string, staged: string, merged: string, added: Buffer) =>
  Effect.gen(function* () {
    if (!added.length) {
      return yield* gitOk(["read-tree", "-m", "-u", staged, merged]);
    }
    // --index-output renames from beside the real index, so stay on its filesystem.
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ directory: gitDir });
    const full = `${dir}/full`;
    const partial = `${dir}/tracked`;
    if (!(yield* gitOk(["read-tree", `--index-output=${full}`, merged]))) {
      return false;
    }
    yield* fs.copyFile(full, partial);
    const build = { env: { GIT_INDEX_FILE: partial } };
    if (!(yield* gitOk(["update-index", "--force-remove", "-z", "--stdin"], { ...build, stdin: added }))) {
      return false;
    }
    const tracked = yield* gitOut(["write-tree"], build);
    // The index-only merge below doesn't set skip-worktree on new paths.
    let create = added;
    let skip = "";
    if (
      (yield* exists(`${gitDir}/info/sparse-checkout`)) &&
      (yield* gitOut(["config", "--bool", "core.sparseCheckout"])).out === "true"
    ) {
      const included = yield* git(["sparse-checkout", "check-rules", "-z"], { stdin: added });
      if (included.exitCode !== 0) {
        return false;
      }
      create = Buffer.from(included.stdout);
      const visible = new Set(included.stdout.split("\0"));
      for (const path of added.toString().split("\0")) {
        if (!visible.has(path)) {
          skip += `${path}\0`;
        }
      }
    }
    if (!tracked.ok) {
      return false;
    }
    // Hold Git's lock from the snapshot through publication. Start with the
    // live index (including any concurrent add) and keep read-tree's sparse
    // flags on tracked paths. Publish the entries and their flags together.
    const index = `${gitDir}/index`;
    yield* Effect.acquireRelease(fs.writeFileString(`${index}.lock`, "", { flag: "wx" }), () =>
      fs.remove(`${index}.lock`).pipe(Effect.ignore),
    );
    // A copy's newer mtime can hide a same-stat edit from Git's racy-clean
    // check. Git replaces this link by rename, never writing through it.
    const next = `${dir}/index`;
    yield* fs.link(index, next);
    const env = { GIT_INDEX_FILE: next };
    if (
      !(yield* gitOk(["read-tree", "-m", "-u", staged, tracked.out], { env })) ||
      !(yield* gitOk(["checkout-index", "-z", "--stdin"], { env: { GIT_INDEX_FILE: full }, stdin: create })) ||
      !(yield* gitOk(["read-tree", "-m", "-i", tracked.out, merged], { env })) ||
      (skip && !(yield* gitOk(["update-index", "--skip-worktree", "-z", "--stdin"], { env, stdin: Buffer.from(skip) })))
    ) {
      return false;
    }
    yield* fs.rename(next, index);
    return true;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

const recordingDiff = ["diff", ...DIFF, "--binary", "-U3"];

const stageReaders = (merged: string, recorded: string, paths: ReadonlyArray<string> = ["tests/readers/*.reads"]) =>
  Effect.gen(function* () {
    const patch = yield* read([...recordingDiff, merged, recorded, "--", ...paths]);
    // --index requires both the row on disk and the index to match the replay.
    if (patch) {
      yield* read(["apply", "--index", "-p0", "--whitespace=nowarn"], patch);
    }
    return patch;
  });

// Only bercail's own tests have reader rows.
const inBercail = Effect.gen(function* () {
  const url = ((yield* originUrl(".")) ?? "").replace(/\.git$/, "");
  const github = UPSTREAM.replace("https://github.com/", "");
  return [UPSTREAM, `git@github.com:${github}`, `ssh://git@github.com/${github}`].includes(url);
});

const readerTests = Effect.gen(function* () {
  if (!(yield* inBercail) || !(yield* isDirectory("tests/readers")) || !(yield* isFile("tests/trace.sh"))) {
    return "";
  }
  const globs = [":(glob)tests/*.test.ts", ":(glob)tests/*.bats"];
  return yield* must("diff", "--cached", "--name-only", "--diff-filter=ACMR", "--", ...globs);
});

const rowsAt = (tree: string, rows: ReadonlyArray<string>, allowMissing = false) =>
  Effect.gen(function* () {
    const listed = yield* must("--literal-pathspecs", "ls-tree", tree, "--", ...rows);
    const files = listed.split("\n").filter(Boolean);
    if ((!allowMissing && files.length !== rows.length) || files.some((entry) => !entry.startsWith("100644 blob "))) {
      return undefined;
    }
    return listed;
  });

// Omit just the conflicting desk rows. A retry must merge cleanly: some
// conflicts (like a directory rename) have no entry in Git's list of paths.
const retryReaders = (head: string, staged: string, tip: string, replay: ReadonlyArray<string>, stdout: string) =>
  Effect.gen(function* () {
    const [list = ""] = stdout.split("\n\n", 1);
    const rows = list.split("\n").slice(1);
    const tests: Array<string> = [];
    for (const row of rows) {
      const name = /^tests\/readers\/([\w-][\w.-]*\.(?:bats|test\.ts))\.reads$/.exec(row)?.[1];
      if (!name) {
        return undefined;
      }
      tests.push(`tests/${name}`);
    }
    if (!rows.length || !(yield* inBercail)) {
      return undefined;
    }
    const theirs = yield* rowsAt(tip, rows);
    if (!theirs || !(yield* rowsAt(staged, rows)) || (yield* rowsAt(head, rows, true)) === undefined) {
      return undefined;
    }
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const options = { env: { GIT_INDEX_FILE: `${dir}/index` } };
    const restore = ["--literal-pathspecs", "restore", `--source=${head}`, "--staged", "--", ...rows];
    if (!(yield* gitOk(["read-tree", staged], options)) || !(yield* gitOk(restore, options))) {
      return undefined;
    }
    const scratch = yield* gitOut(["write-tree"], options);
    if (!scratch.ok) {
      return undefined;
    }
    const merged = yield* must(...replay, scratch.out);
    if ((yield* rowsAt(merged, rows)) !== theirs) {
      return undefined;
    }
    const inputs = ["tests/trace.sh", ...tests];
    const entries = (yield* must("--literal-pathspecs", "ls-tree", merged, "--", ...inputs)).split("\n");
    if (entries.length !== inputs.length || entries.some((entry) => !/^100(?:644|755) blob /.test(entry))) {
      return undefined;
    }
    // The recorder needs files on disk, including inputs arriving from trunk.
    const paths = [...inputs, ...rows];
    if (/^S /m.test(yield* must("ls-files", "-t", "--", ...paths))) {
      return undefined;
    }
    if ((yield* must("config", "--bool", "--default=false", "core.sparseCheckout")) === "true") {
      const names = `${paths.join("\0")}\0`;
      if ((yield* read(["sparse-checkout", "check-rules", "-z"], names)) !== names) {
        return undefined;
      }
    }
    return { merged, scratch: scratch.out, rows, tests };
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

const retrace = (tests: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const result = `${dir}/tree`;
    const env = { ...(yield* childEnv), BERCAIL_CATCH_UP_TREE: result };
    const options = { env, inheritOutput: true, keepOutputOnSignal: true };
    const traced = yield* (yield* Proc).run("bash", ["tests/trace.sh", ...tests], options).pipe(
      Effect.flatMap(heedSigint),
      Effect.map((ran) => ran.exitCode === 0),
      Effect.orElseSucceed(() => false),
    );
    if (!traced) {
      return yield* refuse("retracing failed after the fast-forward; check tests/readers/");
    }
    return (yield* fs.readFileString(result).pipe(Effect.orElseSucceed(() => ""))).trim();
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", () => refuse("cannot make a temporary folder for the trace")),
  );

// Moves the desk at DIR to trunk's tip, its staged patch replayed on top.
export const catchUp = (dir: string) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      // Git finds the desk from its folder alone, and the rules read plain diffs.
      for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_DIFF_OPTS"]) {
        delete process.env[name];
      }
      process.env.GIT_NO_REPLACE_OBJECTS = "1";
    });
    const entered = yield* Effect.try({ try: () => process.chdir(dir), catch: () => "no folder" }).pipe(
      Effect.isSuccess,
    );
    if (!entered || !(yield* exists(".git"))) {
      return yield* refuse(`name the root of a desk worktree: ${dir}`);
    }
    const { ok: onBranch, out: branch } = yield* gitOut(["symbolic-ref", "-q", "HEAD"]);
    if (!onBranch) {
      return yield* refuse("switch to a desk branch first");
    }
    const trunk = yield* trunkOf(".");
    if (!branch.startsWith("refs/heads/") || branch === `refs/heads/${trunk}`) {
      return yield* refuse(`use a desk branch, not ${trunk}`);
    }
    const [ref] = yield* trunkRefs(".");
    if (ref === undefined) {
      return yield* refuse(`fetch ${trunk} first`);
    }
    const head = yield* must("rev-parse", "HEAD");
    const tip = yield* must("rev-parse", ref);
    if (head === tip) {
      return yield* refuse(`already on ${trunk}'s tip; check the index for a staged revert`);
    }
    if (!(yield* gitOk(["merge-base", "--is-ancestor", head, tip]))) {
      return yield* refuse(`cannot fast-forward to ${trunk}; inspect the desk's commits`);
    }
    const gitDir = yield* must("rev-parse", "--absolute-git-dir");
    for (const state of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
    ]) {
      if (yield* exists(`${gitDir}/${state}`)) {
        return yield* refuse(`finish the Git operation (${state}) first`);
      }
    }
    const untracked = yield* must("ls-files", "--others", "--exclude-standard");
    if (!(yield* gitOk(["diff", "--quiet", "--ignore-submodules=none"])) || untracked !== "") {
      return yield* refuse("unstaged or untracked work; stage only the desk change first");
    }
    const { ok: resolved, out: staged } = yield* gitOut(["write-tree"]);
    if (!resolved) {
      return yield* refuse("resolve the index first");
    }
    if (staged === (yield* must("rev-parse", "HEAD^{tree}"))) {
      return yield* refuse("stage the desk change first");
    }
    const branchLog = yield* reflog(branch);
    const headLog = yield* reflog("HEAD");
    yield* checkStamp(head, staged, branchLog, headLog);
    const custom = yield* git(["config", "--get-regexp", String.raw`^merge\.(default|renormalize|.*\.driver)$`]);
    if (custom.exitCode !== 1) {
      return yield* refuse("cannot verify a plain Git merge; check merge drivers and renormalization");
    }
    yield* checkHistory(head, staged, tip, branchLog, headLog);

    // Replay from the actual desk HEAD, never from the tip the index is missing.
    const attrs = `--attr-source=${tip}`;
    const replay = [attrs, "merge-tree", "--write-tree", "--name-only", `--merge-base=${head}`, tip];
    const { exitCode, stdout } = yield* git([...replay, staged]);
    const readers = exitCode === 1 ? yield* retryReaders(head, staged, tip, replay, stdout) : undefined;
    let merged = readers?.merged ?? stdout.trimEnd();
    if (exitCode && !readers) {
      // Git separates the list of conflicting paths from its messages with a blank line.
      const [, path, next] = stdout.split("\n", 3);
      const edits = exitCode === 1 && path === weightsPath && next === "" && (yield* weightEdits(".", head, staged));
      const rows = edits && (yield* mergeWeights(edits, tip, attrs));
      if (!rows) {
        return yield* refuse(`conflict or failed replay; the desk is unchanged. Inspect the patch:\n${merged}`);
      }
      merged = rows;
    }
    if (merged === (yield* must("rev-parse", `${tip}^{tree}`))) {
      return yield* refuse(`${trunk} already has this change`);
    }
    const entries = (yield* patchEntries(staged, merged)).split("\0");
    yield* checkAttributes(entries);
    const added = yield* checkInTheWay(entries);
    const before = yield* changedLines(head, readers?.scratch ?? staged);
    if (
      (yield* gitOut(["symbolic-ref", "-q", "HEAD"])).out !== branch ||
      (yield* gitOut(["write-tree"])).out !== staged ||
      (yield* gitOut(["rev-parse", ref])).out !== tip
    ) {
      return yield* refuse("the branch, index or trunk changed; inspect and retry");
    }
    const patch = `git diff --binary --no-ext-diff --no-textconv --default-prefix --no-color -U3 --ignore-submodules=none --submodule=short ${head} ${staged}`;
    const recover = `check git status; original staged tree: ${staged}. Recover the patch with ${patch}`;
    // Reserve HEAD before touching the index. Rolling back a checkout after losing
    // the lock can undo trunk files a concurrent commit has already picked up.
    const checkout = Effect.gen(function* () {
      // Let checkout finish on interruption: it writes the files before the index.
      if (!(yield* Effect.uninterruptible(checkoutFiles(gitDir, staged, merged, added)))) {
        return yield* refuse(`checkout failed; ${recover}`);
      }
      if ((yield* gitOut(["write-tree"])).out !== merged) {
        return yield* refuse(`index changed during checkout; ${recover}`);
      }
    });
    const moved = yield* updateHead(head, tip, `catch-up: fast-forward to ${ref}`, checkout).pipe(
      Effect.catchTag("PlatformError", () => Effect.succeed(false)),
    );
    if (!moved) {
      return yield* refuse(`could not fast-forward the branch; ${recover}`);
    }
    const changedDesk = refuse(`HEAD or index changed after checkout; ${recover}`);
    const current = (...args: ReadonlyArray<string>) => must(...args).pipe(Effect.catch(() => changedDesk));
    const verify = (expected: string) =>
      Effect.gen(function* () {
        if ((yield* current("rev-parse", "HEAD")) !== tip || (yield* current("write-tree")) !== expected) {
          return yield* changedDesk;
        }
      });
    yield* verify(merged);
    const failed = (error: Refused) => refuse(`${error.message}; ${recover}`);
    // When the rest replayed unchanged, trace only the conflicting rows.
    const replayed = yield* changedLines(tip, merged).pipe(Effect.catch(failed));
    const normal = before === replayed ? "" : yield* readerTests.pipe(Effect.catch(failed));
    const tests = new Set([...(readers?.tests ?? []), ...normal.split("\n").filter(Boolean)]);
    const recorded = tests.size ? yield* retrace(tests).pipe(Effect.catch(failed)) : undefined;
    let tree = merged;
    if (recorded !== undefined) {
      // Retracing can take minutes. Check the replay before touching any rows.
      yield* verify(merged);
      if (recorded.length !== merged.length || !/^[0-9a-f]+$/.test(recorded)) {
        return yield* refuse(`no reader tree from tests/trace.sh; ${recover}`);
      }
      if (readers && !(yield* rowsAt(recorded, readers.rows).pipe(Effect.catch(failed)))) {
        return yield* refuse(`missing or invalid reader rows from tests/trace.sh; ${recover}`);
      }
      // A partial trace can also prune unrelated orphan rows.
      const paths = normal === "" ? readers?.rows : undefined;
      const expected = yield* stageReaders(merged, recorded, paths).pipe(Effect.catch(failed));
      tree = yield* current("write-tree");
      // Another writer can stage even a reader row while git applies the recordings.
      if ((yield* read([...recordingDiff, merged, tree, "--"])) !== expected) {
        return yield* changedDesk;
      }
      for (const { path } of files(expected)) {
        yield* Console.log(`catch-up: staged ${text(path)}`);
      }
    }
    // On a reader retry, before and replayed omit exactly the conflicting rows.
    // If they match, only those rows could have been staged above.
    const after = readers || tree === merged ? replayed : yield* changedLines(tip, tree);
    const verdict = before !== after ? "changed" : readers ? "rebuilt reader rows only" : "unchanged";
    const now = (yield* gitOut(["symbolic-ref", "-q", "HEAD"])).out || "HEAD";
    yield* verify(tree);
    for (const row of readers?.rows ?? []) {
      yield* Console.log(`catch-up: regenerated ${row}`);
    }
    const on = `${short(now)} on ${short(ref)} (${tip.slice(0, 12)})`;
    yield* Console.log(`catch-up: ${on}; added and removed lines: ${verdict}`);
  });
