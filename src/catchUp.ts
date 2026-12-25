// The checks lib/catch-up.sh makes on a staged patch before it replays it on a
// moved trunk. Diffs are read as bytes (latin1 text): two lines are the same
// only when their bytes are.
import { Buffer, isUtf8 } from "node:buffer";
import { Effect } from "effect";
import { Failed } from "./commands/failed.ts";
import { git } from "./git.ts";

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

// The commits this desk made itself, from its two reflogs.
const ownCommits = (branch: string) =>
  Effect.gen(function* () {
    const own = new Set<string>();
    for (const ref of [branch, "HEAD"]) {
      const log = yield* git(["reflog", "show", "--format=%H %gs", ref], { stdoutEncoding: "latin1" });
      if (log.exitCode !== 0) {
        return undefined;
      }
      for (const line of log.stdout.split("\n")) {
        // An amend is no "commit: ", nor is a commit without a message: git drops the space.
        const id = /^([0-9a-f]+) commit: /.exec(line)?.[1];
        if (id !== undefined) {
          own.add(id);
        }
      }
    }
    return own;
  });

interface Range {
  readonly head: string;
  // The oldest commit whose work the index may lack.
  readonly base: string;
  readonly staged: string;
  readonly branch: string;
  // The index may lack trunk's work up to this commit; empty when it holds all of it.
  readonly missed: string;
}

// A description stamped on this HEAD and index means /validate described the
// whole patch, so the desk may rework its own landed lines. A stale index can be
// stamped too: refuse a patch that undoes a trunk commit, and name the line.
// A line or file trunk added is the desk's to drop once the index has held it:
// any but those up to MISSED, unless the desk has committed the file since. A
// line of only punctuation, cut by a commit the index has held, proves no revert
// unless its hunk also drops a line trunk added.
// The first reason in each file, or none when git cannot say.
export const undoneByDescribed = ({ head, base, staged, branch, missed }: Range) =>
  Effect.gen(function* () {
    const own = yield* ownCommits(branch);
    const lacks = missed === "" ? undefined : yield* git(["rev-list", `${base}..${missed}`]);
    // Newest first.
    const commits = yield* git(["rev-list", "--topo-order", `${base}..${head}`]);
    if (!own || (lacks && lacks.exitCode !== 0) || commits.exitCode !== 0) {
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

    for (const { commit, path, from, hunks, ...file } of files(history.stdout)) {
      const trunk = !own.has(commit);
      if (!trunk) {
        written.add(path);
      }
      const unseen = trunk && unheld.has(commit) && !written.has(path);
      if (file.changedMode) {
        changedMode.add(path);
      }
      // A stale path holds one of its earlier blobs, or none.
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
            (created.has(path) && cutAnywhere.has(text)) ||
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
      const why = reason(file);
      // A file that became a link is two records.
      if (why !== undefined && !reasons.has(file.path)) {
        reasons.set(file.path, why);
      }
    }
    return reasons;
  });

// What git prints, as bytes. A git that fails ends the check, which then refuses.
const read = (args: ReadonlyArray<string>, stdin = "") =>
  git(args, { stdin: Buffer.from(stdin), stdoutEncoding: "latin1" }).pipe(
    Effect.flatMap((ran) => (ran.exitCode === 0 ? Effect.succeed(ran.stdout) : Effect.fail(new Failed()))),
  );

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

// Whether the patch only goes on with what the commit at HEAD did in each file:
// add lines, cut lines, or change the last word or number of the same rows. A
// commit can leave other paths staged (--only), so no other file may change.
export const continuesLanded = ({ head, base, staged, branch }: Omit<Range, "missed">) =>
  Effect.gen(function* () {
    const range = `${base}..${head}`;
    const own = yield* ownCommits(branch);
    if (!own) {
      return false;
    }
    // Trunk can move a line to a new path and cut it from the old one, kept or
    // not, and no rename score follows that. So collect every line trunk's
    // commits cut, in any path. The desk may move the lines its own commits cut.
    const commits = (yield* read(["rev-list", range])).split("\n").filter((id) => !own.has(id));
    // The Bash collected none on a desk with no commit of its own (bercail-vpo1.120).
    // Git skips an id with no line break after it; split left an empty last one.
    const trunk = own.size === 0 ? "" : commits.join("\n");
    const trunkCut = new Set<string>();
    for (const { hunks } of files(yield* read(["diff-tree", "--stdin", "-m", "-r", "-p", ...DIFF], trunk))) {
      for (const text of hunks.flatMap(({ cut }) => cut)) {
        trunkCut.add(text);
      }
    }

    // Deleted names too, to catch a whole deleted file restored under a new one.
    const names = ["--no-renames", "--name-only", "-z"];
    const patched = yield* read(["diff", ...names, "--ignore-submodules=none", head, staged, "--"]);
    const deleted = yield* read(["log", "-m", ...names, "--diff-filter=D", "--format=", range]);
    const paths = Buffer.from(patched + deleted, "latin1");
    // Git gets a path as text, so it would find nothing under any other name.
    if (!isUtf8(paths)) {
      return false;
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
    const unclear = new Set<string>();
    const formerBlobs = new Set<string | undefined>();
    const landed = new Set<string>();
    const removed = new Set<string>();
    // The files some older tree lacks: how many lines they have now, and which.
    const length = new Map<string, number>();
    const present = new Set<string>();
    for (const { path, to, hunks, ...file } of files(older + parent + oldest)) {
      if (file.binary) {
        unclear.add(path);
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
    const grew = new Set<string>();
    const shrank = new Set<string>();
    const rewrote = new Set<string>();
    for (const { path, hunks } of files(parent)) {
      for (const { at, cut, added } of hunks) {
        if (added.length === 0) {
          grew.add(path);
        } else if (cut.length === 0) {
          shrank.add(path);
        } else if (sameRows(cut, added)) {
          rewrote.add(of(path, `${at},${cut.length}`));
        } else if (cut.length === added.length) {
          unclear.add(path);
        }
      }
    }

    for (const { path, to, hunks, ...file } of files(yield* read(["diff", ...DIFF, head, staged, "--"]))) {
      if (!file.regular || hunks.length === 0 || unclear.has(path) || formerBlobs.has(to)) {
        return false;
      }
      // A path an older tree lacks can be a move split across commits. Only an
      // append keeps the whole file at HEAD without relying on its former name.
      const end = length.get(path);
      for (const { at, cut, added } of hunks) {
        if (end !== undefined && (cut.length > 0 || at !== end)) {
          return false;
        }
        if (added.length === 0) {
          if (!shrank.has(path) || cut.some((_, i) => landed.has(of(path, `${at + i}`)))) {
            return false;
          }
        } else if (cut.length === 0) {
          if (!grew.has(path)) {
            return false;
          }
        } else if (!rewrote.has(of(path, `${at},${cut.length}`)) || !sameRows(cut, added)) {
          return false;
        }
        const back = (text: string) =>
          removed.has(of(path, text)) || (end !== undefined && trunkCut.has(text) && !present.has(of(path, text)));
        if (added.some(back)) {
          return false;
        }
      }
    }
    return true;
  });
