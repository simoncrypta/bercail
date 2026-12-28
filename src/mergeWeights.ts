import { Buffer } from "node:buffer";
import { Effect, FileSystem } from "effect";
import { git, gitOk, gitOut } from "./git.ts";

export const weightsPath = "tests/weights.tsv";

// Keep each line as bytes: even a change from 1 to 1.000 belongs to its desk.
const table = (text: string) => {
  const lines = text.split("\n");
  if (lines.pop() !== "" || text.includes("\r") || text.includes("\0")) {
    return undefined;
  }
  let header = "";
  let previous = "";
  const rows = new Map<string, string>();
  for (const line of lines) {
    if (!previous && line.startsWith("#")) {
      header += `${line}\n`;
      continue;
    }
    const key = /^(tests\/[^/\t]+\.(?:bats|test\.ts))\t\d+(?:\.\d+)?$/.exec(line)?.[1];
    if (!key || key <= previous) {
      return undefined;
    }
    rows.set(key, `${line}\n`);
    previous = key;
  }
  return { header, rows };
};

const weightsAt = (root: string, tree: string) =>
  Effect.gen(function* () {
    const entry = yield* gitOut(["-C", root, "ls-tree", tree, "--", weightsPath]);
    if (!entry.ok || !entry.out.startsWith("100644 blob ")) {
      return undefined;
    }
    const blob = yield* git(["-C", root, "cat-file", "blob", `${tree}:${weightsPath}`], { stdoutEncoding: "latin1" });
    return blob.exitCode ? undefined : table(blob.stdout);
  });

// Only a valid pair of tables defines row identities. Otherwise use the ordinary patch check.
export const weightEdits = (root: string, base: string, desk: string) =>
  Effect.gen(function* () {
    if (yield* gitOk(["-C", root, "diff", "--quiet", base, desk, "--", weightsPath])) {
      return undefined;
    }
    const before = yield* weightsAt(root, base);
    const ours = yield* weightsAt(root, desk);
    if (!before || !ours || before.header !== ours.header) {
      return undefined;
    }
    const keys = [...new Set([...before.rows.keys(), ...ours.rows.keys()])].filter(
      (key) => before.rows.get(key) !== ours.rows.get(key),
    );
    return { root, base, desk, before, ours, keys };
  });

type Edits = NonNullable<Effect.Success<ReturnType<typeof weightEdits>>>;
// Retry with the same weights on both sides. Git must still report a clean merge:
// some conflicts (such as a directory rename) have no entry in the list of files.
export const mergeWeights = (edits: Edits, below: string, ...gitFlags: Array<string>) =>
  Effect.gen(function* () {
    const { root, base, desk, before, ours, keys } = edits;
    const theirs = yield* weightsAt(root, below);
    if (!theirs || before.header !== theirs.header) {
      return undefined;
    }
    for (const key of keys) {
      if (before.rows.get(key) !== theirs.rows.get(key)) {
        return undefined;
      }
      const line = ours.rows.get(key);
      if (line === undefined) {
        theirs.rows.delete(key);
      } else {
        theirs.rows.set(key, line);
      }
    }
    const text = before.header + [...theirs.rows.values()].sort().join("");
    const stdin = Buffer.from(text, "latin1");
    const blob = yield* gitOut(["-C", root, "hash-object", "-w", "--stdin"], { stdin });
    if (!blob.ok) {
      return undefined;
    }
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const options = { cwd: root, env: { GIT_INDEX_FILE: `${dir}/index` } };
    const args = [...gitFlags, "merge-tree", "--write-tree", `--merge-base=${base}`];
    for (const side of [below, desk]) {
      if (
        !(yield* gitOk(["read-tree", side], options)) ||
        !(yield* gitOk(["update-index", "--cacheinfo", `100644,${blob.out},${weightsPath}`], options))
      ) {
        return undefined;
      }
      const tree = yield* gitOut(["write-tree"], options);
      if (!tree.ok) {
        return undefined;
      }
      args.push(tree.out);
    }
    const merged = yield* gitOut(args, { cwd: root });
    return merged.ok ? merged.out : undefined;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );
