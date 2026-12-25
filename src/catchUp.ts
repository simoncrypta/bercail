// The checks lib/catch-up.sh makes on a staged patch before it replays it on a
// moved trunk. Diffs are read as bytes (latin1 text): two lines are the same
// only when their bytes are.
import { Buffer } from "node:buffer";
import { Effect } from "effect";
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
  changedMode: boolean;
  // Its blobs, all zeros for none. Git names neither when only the mode changed.
  from?: string;
  to?: string;
  readonly hunks: Array<{ readonly cut: Array<string>; readonly added: Array<string> }>;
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
      file?.hunks.push({ cut: [], added: [] });
    } else if (line.startsWith("diff --git ")) {
      if (file) {
        yield file;
      }
      // The path twice, with a space between.
      const paths = line.slice("diff --git ".length);
      file = { commit, path: paths.slice(0, (paths.length - 1) / 2), created: false, changedMode: false, hunks: [] };
    } else if (file && line.startsWith("new file mode ")) {
      file.created = true;
    } else if (file && line.startsWith("old mode ")) {
      file.changedMode = true;
    } else if (file && line.startsWith("index ")) {
      [file.from, file.to] = line.split(" ")[1]?.split("..") ?? [];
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
