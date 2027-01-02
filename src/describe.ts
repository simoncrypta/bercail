// Read, stamp, check and print the description of the staged change.
//
// The description is read as bytes (latin1 text) where bash's awk passed
// bytes through, so the stamp rewrites it byte for byte; its title and body
// are decoded as UTF-8 where bash handed them to jq.
import { Buffer } from "node:buffer";
import { statSync } from "node:fs";
import type { Schema } from "effect";
import { Console, Effect, FileSystem, Option } from "effect";
import { bdChildEnv, bdProblem, readEnv, repeatBdRead } from "./bd.ts";
import { bin, run } from "./dispatch/host.ts";
import { childEnv, git, gitOk, gitOut } from "./git.ts";
import { at, isJsonObject, jsonOf, parseJson } from "./json.ts";
import { Host, Paths, Proc, Which } from "./platform/capabilities.ts";
import { boundMs, variable } from "./platform/env.ts";
import type { PolicyValue } from "./policy.ts";
import { POLICY_DEFAULTS, POLICY_FILE, policyJson, trim, WS } from "./policy.ts";
import { readTrunk, trunk } from "./repo.ts";

export const DESC_FILE = ".bercail/description.md";
export const DESC_EVIDENCE = ".bercail/validate.json";
// A PR body fits on one screen.
const DESC_MAX_LINES = 40;
// Lockfiles, by name: nobody reviews them line by line.
export const DESC_LOCKFILES = new Set(
  "package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb deno.lock Cargo.lock Gemfile.lock composer.lock poetry.lock Pipfile.lock uv.lock go.sum flake.lock mix.lock pubspec.lock Podfile.lock packages.lock.json".split(
    " ",
  ),
);

const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString("utf8");
const lines = (text: string) => (text === "" ? [] : text.split("\n"));
// jq's ascii_downcase.
const lower = (s: string) => s.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());
// bash's ${s:0:n}: characters, not UTF-16 units.
const head = (s: string, n: number) => Array.from(s).slice(0, n).join("");
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
// jq's tsv escapes, which a read -r keeps as written.
const tsv = (field: string) => field.replaceAll(/[\\\t\n\r]/g, (c) => JSON.stringify(c).slice(1, -1));

// Why a step stopped: what bercail describe prints (nothing when bash's
// said nothing), and the status it exits with, 1 unless set -e took another.
export interface Refusal {
  readonly error: string;
  readonly code?: number;
}
const refuse = (error: string, code?: number): Refusal => (code === undefined ? { error } : { error, code });

// awk's records: lines, the last one without its break too.
const records = (bytes: string) => {
  const all = bytes.split("\n");
  if (all.at(-1) === "") {
    all.pop();
  }
  return all;
};

// _desc_meta: frontmatter value KEY, trimmed of blanks, or empty.
export const meta = (bytes: string, key: string) => {
  const all = records(bytes);
  if (all[0] !== "---") {
    return "";
  }
  for (const line of all.slice(1)) {
    if (line === "---") {
      return "";
    }
    const i = line.indexOf(":");
    if (i > 0 && line.slice(0, i) === key) {
      return line
        .slice(i + 1)
        .replace(/^[ \t]+/, "")
        .replace(/[ \t]+$/, "");
    }
  }
  return "";
};

// _desc_body as awk prints it: what follows the frontmatter, without the
// leading blank lines, each line ended by a break.
export const bodyBytes = (bytes: string) => {
  const out: Array<string> = [];
  let fm = false;
  let started = false;
  records(bytes).forEach((line, i) => {
    if (i === 0 && line === "---") {
      fm = true;
    } else if (fm && line === "---") {
      fm = false;
    } else if (!fm && (started || !/^[ \t]*$/.test(line))) {
      started = true;
      out.push(`${line}\n`);
    }
  });
  return out.join("");
};

// $(...) of bytes: UTF-8, without NULs and the last line breaks.
const captured = (bytes: string) => utf8(bytes.replaceAll("\0", "")).replace(/\n+$/, "");

// _desc_title: the frontmatter title as YAML reads it.
export const title = (bytes: string) => {
  const v = captured(meta(bytes, "title"));
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(v);
      // jq refuses a high surrogate escape no low one follows, and reads a lone
      // low one as U+FFFD; JSON.parse keeps both.
      if (typeof parsed !== "string" || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(parsed)) {
        return v;
      }
      return parsed
        .replaceAll(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")
        .replaceAll("\0", "")
        .replace(/\n+$/, "");
    } catch {
      return v;
    }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replaceAll("''", "'");
  }
  return v;
};

// desc_template_pick: GitHub's pull_request_template.md in .github/, the
// root, then docs/, in any case, among PATHS; choices are a
// PULL_REQUEST_TEMPLATE/ dir's files there, which GitHub never picks itself.
const rank = (p: string) => (/^\.github\//i.test(p) ? 0 : /^docs\//i.test(p) ? 2 : 1);

export const templatePick = (paths: ReadonlyArray<string>): Template => {
  const one = paths.filter((p) => /^((\.github|docs)\/)?pull_request_template\.md\n?$/i.test(p));
  const many = paths.filter((p) => /^((\.github|docs)\/)?pull_request_template\/[^/]+\.md\n?$/i.test(p));
  const byRank = [...one].sort((a, b) => rank(a) - rank(b));
  const choices = [...many].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  return { template: byRank[0] ?? null, choices };
};

export type Template = { readonly template: string | null; readonly choices: ReadonlyArray<string> };
interface Picked {
  readonly pick: Template;
  readonly status: number;
}

// The lines of a command's output, as jq -R reads them: none from nothing.
const outLines = (out: string) => (out === "" ? [] : out.split("\n"));

// desc_template: the policy's pr_template wins, a path in the repo or "none".
// Its status too: under pipefail a failed ls-files fails desc_template, after
// the pick printed.
export const descTemplate = (root: string, policy: Readonly<Record<string, PolicyValue>>) =>
  Effect.gen(function* () {
    // As bash's $(...) read it: without the line breaks at its end.
    const pinned = typeof policy.pr_template === "string" ? policy.pr_template.replace(/\n+$/, "") : "";
    const none: Template = { template: null, choices: [] };
    if (pinned === "none") {
      const picked: Picked = { pick: none, status: 0 };
      return picked;
    }
    if (pinned !== "") {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.stat(`${root}/${pinned}`).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      );
      const picked: Picked = { pick: { template: pinned, choices: [] }, status: 0 };
      return file ? picked : refuse(`the policy's pr_template ${pinned} is not a file in ${root}`);
    }
    const listed = yield* git(["-C", root, "ls-files", "-co", "--exclude-standard"]);
    const picked: Picked = { pick: templatePick(outLines(listed.stdout.replace(/\n$/, ""))), status: listed.exitCode };
    return picked;
  });

// The effective policy at ROOT, or the defaults when there is none to read.
export const policyAt = (root: string) =>
  policyJson(root).pipe(Effect.map((read) => ("json" in read ? read.json.policy : POLICY_DEFAULTS)));

// _desc_trunk_refs: the trunk's refs that exist, origin's as last fetched, then the local one.
export const trunkRefs = (root: string) =>
  Effect.gen(function* () {
    const name = yield* trunk(root);
    const refs: Array<string> = [];
    for (const ref of [`refs/remotes/origin/${name}`, `refs/heads/${name}`]) {
      if (yield* gitOk(["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) {
        refs.push(ref);
      }
    }
    return refs;
  });

// _desc_merge_heads: the commits a merge under way brings in, one a line.
const readMergeHeads = (root: string) =>
  Effect.gen(function* () {
    const where = yield* gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"]);
    if (!where.ok) {
      return undefined;
    }
    // grep . reads the file's bytes: a leading BOM is part of its first line.
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* fs.stat(where.out).pipe(
      Effect.flatMap((info) => (info.type === "File" ? fs.readFile(where.out) : Effect.succeed(undefined))),
      Effect.catch(({ reason }) => Effect.succeed(reason._tag === "NotFound" ? null : undefined)),
    );
    if (bytes === null) {
      return [];
    }
    if (bytes === undefined) {
      return undefined;
    }
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    return text.replace(/\n$/, "").split("\n");
  });

export const mergeHeads = (root: string) =>
  readMergeHeads(root).pipe(Effect.map((heads) => heads?.filter(Boolean) ?? []));

// ${ref#refs/*/}
export const short = (ref: string) => ref.replace(/^refs\/[^/]*\//, "");

// Only a missing ref permits a fallback. A ref whose object is missing still exists.
const comparisonRefs = (root: string) =>
  Effect.gen(function* () {
    const { name, readable } = yield* readTrunk(root);
    // A direct origin/HEAD names a commit, not a branch. In that case
    // readTrunk's local branch-name fallback is still usable for a diff.
    if (
      !readable &&
      !(yield* gitOk(["-C", root, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/HEAD^{commit}"]))
    ) {
      return refuse("cannot read the trunk ref; check origin's default branch and rerun /validate");
    }
    const origin = `refs/remotes/origin/${name}`;
    const refs: Array<string> = [];
    for (const ref of [origin, `refs/heads/${name}`]) {
      const exists = yield* git(["-C", root, "show-ref", "--exists", ref], { quiet: true });
      if (exists.exitCode !== 0 && exists.exitCode !== 2) {
        return refuse("cannot read the trunk ref; check origin's default branch and rerun /validate");
      }
      if (exists.exitCode === 0) {
        refs.push(ref);
      }
    }
    return { origin, refs };
  });

// Only one incoming head, or the second parent recorded by a stamp, can be the trunk side.
const trunkSide = (root: string, heads: ReadonlyArray<string>, base: string) =>
  Effect.gen(function* () {
    let side: string;
    if (heads.length > 0) {
      if (heads.length > 1) {
        return undefined;
      }
      side = heads[0] ?? "";
    } else if (base !== "") {
      const second = yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", "HEAD^2"]);
      if (!second.ok || second.out !== base) {
        return undefined;
      }
      side = second.out;
    } else {
      return undefined;
    }
    const found = yield* comparisonRefs(root);
    if ("error" in found) {
      return found;
    }
    const [ref] = found.refs;
    if (!ref) {
      return heads.length ? { warning: "no trunk ref here: cannot identify the trunk side of the merge" } : undefined;
    }
    const ancestor = yield* git(["-C", root, "merge-base", "--is-ancestor", side, ref], { quiet: true });
    if (ancestor.exitCode === 1) {
      return undefined;
    }
    const tip = yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (ancestor.exitCode !== 0 || !tip.ok) {
      return refuse(`cannot read the merge side of ${short(ref)}; restore its history and rerun /validate`);
    }
    return { commit: side, name: tip.out === side ? short(ref) : `${head(side, 12)} on ${short(ref)}` };
  });

// _desc_numstat: the staged files as [added, removed, path], against BASE. A
// record is read as `IFS=TAB read -r a d path` reads it: up to its first line
// break, the tabs around a field dropped. A rename's is empty: its two paths
// follow, and the new one counts.
const numstat = (root: string, base: string) =>
  Effect.gen(function* () {
    const ran = yield* git(["-C", root, "diff", "--cached", "--numstat", "-z", ...(base ? [base] : [])]);
    const fields = ran.stdout.split("\0").slice(0, -1);
    const rows: Array<readonly [string, string, string]> = [];
    for (let i = 0; i < fields.length; i++) {
      const read = /^\t*([^\t]*)\t*([^\t]*)\t*(.*?)\t*$/.exec((fields[i] ?? "").split("\n")[0] ?? "");
      const [, added = "", removed = ""] = read ?? [];
      let path = read?.[3] ?? "";
      if (path === "") {
        i += 2;
        path = fields[i] ?? "";
      }
      rows.push([added, removed, path]);
    }
    return { rows, ok: ran.exitCode === 0 };
  });

// sort -u, in bercail's locale as bash's ran; in byte order where sort cannot run.
const sortUnique = (all: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (all.length < 2) {
      return [...all];
    }
    const ran = yield* (yield* Proc)
      .run("sort", ["-u"], {
        env: yield* childEnv,
        stdin: Buffer.from(`${all.join("\n")}\n`),
        stdoutEncoding: "latin1",
      })
      .pipe(Effect.option);
    // Its first line keeps a leading BOM: it is a path's.
    return Option.isSome(ran) && ran.value.exitCode === 0
      ? new TextDecoder("utf-8", { ignoreBOM: true })
          .decode(Buffer.from(ran.value.stdout, "latin1"))
          .replace(/\n$/, "")
          .split("\n")
      : [...new Set(all)].sort(byBytes);
  });

export interface Change {
  readonly files: number;
  readonly lines: number;
  readonly left_out: { readonly files: number; readonly lines: number };
  readonly stakes: "high" | "low";
  readonly high_stakes: ReadonlyArray<string>;
  readonly against: string | null;
  readonly review: "required" | "optional";
  readonly diff_budget: PolicyValue;
  readonly over_budget: boolean;
}

function reviewGroup(path: string, binary: boolean, generated: Set<string>) {
  if (generated.has(path)) {
    return "generated";
  }
  if (binary || DESC_LOCKFILES.has(path.split("/").at(-1) ?? "")) {
    return "other";
  }
  if (/(^|\/)(tests?|__tests__|specs?)\/|(^|[/._-])(test|spec)[._-][^/]+$/i.test(path)) {
    return "tests";
  }
  return /(^|\/)docs?\/|\.(mdx?|markdown)$/i.test(path) ? "docs" : "code";
}

// desc_change: the staged change at ROOT as its reviewer meets it. With BASE,
// from that commit to the index; a merge of the trunk from the trunk's side.
const measure = (root: string, policy: Readonly<Record<string, PolicyValue>>, base: string, against = "") =>
  Effect.gen(function* () {
    const { rows, ok } = yield* numstat(root, base);
    let readable = ok;
    let classified = true;
    let generated = new Set<string>();
    let high: Array<string> = [];
    if (rows.length > 0) {
      // $(...) dropped the last line breaks, and tr made the rest NULs.
      const paths = rows
        .map((row) => row[2])
        .join("\n")
        .replace(/\n+$/, "");
      const attrs = yield* git(["-C", root, "check-attr", "-z", "--stdin", "linguist-generated"], {
        stdin: Buffer.from(`${paths.replaceAll("\n", "\0")}\0`),
      });
      classified = attrs.exitCode === 0;
      const parts = attrs.stdout.split("\0");
      const found = new Set<string>();
      for (let i = 0; i + 2 < parts.length; i += 3) {
        if (parts[i + 2] === "set" || parts[i + 2] === "true") {
          found.add(parts[i] ?? "");
        }
      }
      generated = found;
      // One pathspec a line, as bash read jq -r's: a glob holding a line break is two.
      const globs = Array.isArray(policy.high_stakes)
        ? policy.high_stakes.flatMap((glob) => String(glob).split("\n"))
        : [];
      if (globs.length > 0) {
        const names = yield* git([
          "-C",
          root,
          "diff",
          "--cached",
          "--no-renames",
          "--name-only",
          ...(base ? [base] : []),
          "--",
          ...globs.map((glob) => `:(glob)${glob}`),
        ]);
        readable &&= names.exitCode === 0;
        high = names.stdout.split("\n");
      }
    }
    const fs = yield* FileSystem.FileSystem;
    // Against the trunk's side, the trunk's own policy edit is not the change's.
    // A file git does not track counts too, ignored or not: the policy is read from disk.
    if (against !== "") {
      const onDisk = yield* fs.lstat(`${root}/${POLICY_FILE}`).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (
        !(yield* gitOk(["-C", root, "diff", "--quiet", base, "--", POLICY_FILE])) ||
        !(yield* gitOk(["-C", root, "diff", "--cached", "--quiet", base, "--", POLICY_FILE])) ||
        (onDisk && (yield* gitOut(["-C", root, "ls-files", "--", POLICY_FILE])).out === "")
      ) {
        high.push(POLICY_FILE);
      }
    } else if (
      (yield* gitOut(["-C", root, "status", "--porcelain", "--untracked-files=all", "--", POLICY_FILE])).out !== "" ||
      (base !== "" && !(yield* gitOk(["-C", root, "diff", "--quiet", base, "--", POLICY_FILE])))
    ) {
      high.push(POLICY_FILE);
    }
    const highStakes = (yield* sortUnique(high)).filter((path) => path !== "");
    const split = {
      code: { files: 0, lines: 0 },
      tests: { files: 0, lines: 0 },
      docs: { files: 0, lines: 0 },
      generated: { files: 0, lines: 0 },
      other: { files: 0, lines: 0 },
    };
    const code: Array<{ path: string; lines: number }> = [];
    for (const [a, d, path] of rows) {
      const group = reviewGroup(path, a === "-", generated);
      const n = a === "-" ? 0 : Number(a) + Number(d);
      split[group].files++;
      split[group].lines += n;
      if (group === "code") {
        code.push({ path, lines: n });
      }
    }
    const counted = split.code.lines + split.tests.lines + split.docs.lines;
    const stakes = highStakes.length > 0 ? "high" : "low";
    const budget = policy.diff_budget ?? POLICY_DEFAULTS.diff_budget ?? 400;
    const change: Change = {
      files: rows.length,
      lines: counted,
      left_out: {
        files: split.generated.files + split.other.files,
        lines: split.generated.lines + split.other.lines,
      },
      stakes,
      high_stakes: highStakes,
      against: against === "" ? null : against,
      review:
        policy.review === "always" || (policy.review === "by-stakes" && stakes === "high") ? "required" : "optional",
      diff_budget: budget,
      over_budget: (typeof budget === "number" || typeof budget === "bigint") && counted > budget,
    };
    const readFirst = code.sort((a, b) => b.lines - a.lines || byBytes(a.path, b.path)).slice(0, 3);
    return { change, readable, classified, split, readFirst };
  });

// Shep's queue and brief ask for the staged patch, even on a committed branch.
export const stagedMeasure = (root: string, policy: Readonly<Record<string, PolicyValue>>, base = "") =>
  Effect.gen(function* () {
    const side = yield* trunkSide(root, yield* mergeHeads(root), base);
    const from = side && "commit" in side ? side : undefined;
    return yield* measure(root, policy, from?.commit ?? base, from?.name);
  });

export const descChange = (root: string, policy: Readonly<Record<string, PolicyValue>>, base = "") =>
  stagedMeasure(root, policy, base).pipe(Effect.map(({ change }) => change));

// A direct merge of either trunk invalidates a saved slice. Parent order
// cannot tell us what to diff against: only the unique merge base can.
const mergedTrunk = (root: string, incoming: Array<string>, refs: Array<string>) =>
  Effect.gen(function* () {
    for (const ref of refs) {
      for (const parent of incoming) {
        const check = yield* git(["-C", root, "merge-base", "--is-ancestor", parent, ref], { quiet: true });
        if (check.exitCode === 0) {
          return true;
        }
        if (check.exitCode !== 1) {
          return refuse(`cannot read the merge side of ${short(ref)}; restore its history and rerun /validate`);
        }
      }
    }
    return false;
  });

// With more than two arguments Git compares the first commit with a
// hypothetical merge of the rest, just what a pending merge will commit.
const comparisonBase = (root: string, ref: string, parents: Array<string>) =>
  Effect.gen(function* () {
    const common = yield* gitOut(["-C", root, "merge-base", "--all", ref, ...parents]);
    if (!common.ok || !common.out || common.out.includes("\n")) {
      return refuse(`cannot find one merge base with ${short(ref)}; check the fetched history and rerun /validate`);
    }
    return { base: common.out };
  });

// A staged patch starts at HEAD. After commit the saved parent can narrow
// the range to one stack layer, but not across a new merge of the trunk.
const descriptionBase = (root: string, tree: string, bytes: string, heads: Array<string>) =>
  Effect.gen(function* () {
    const stamped = captured(meta(bytes, "tree"));
    const saved = stamped ? captured(meta(bytes, "base")) : "";
    const rev = yield* git(["-C", root, "rev-parse", "--verify", "--quiet", "HEAD"]);
    if (rev.exitCode === 1 && !saved && !heads.length) {
      // rev-parse also exits 1 for a broken ref. Only a missing branch is unborn.
      const branch = yield* gitOut(["-C", root, "symbolic-ref", "--quiet", "--no-recurse", "HEAD"]);
      if (
        branch.ok &&
        branch.out.startsWith("refs/heads/") &&
        (yield* git(["-C", root, "show-ref", "--exists", branch.out], { quiet: true })).exitCode === 2
      ) {
        return { base: "" };
      }
    }
    if (rev.exitCode !== 0) {
      return refuse("cannot read HEAD; check the checkout and rerun /validate");
    }
    const head = rev.stdout.trim();
    const committed = yield* gitOut(["-C", root, "rev-parse", `${head}^{tree}`]);
    if (!committed.ok) {
      return refuse("cannot read HEAD's tree; restore the commit and rerun /validate");
    }
    if (!heads.length && committed.out !== tree) {
      return { base: head };
    }
    const found = yield* comparisonRefs(root);
    if ("error" in found) {
      return found;
    }
    const [ref] = found.refs;
    if (heads.length) {
      const pinned = stamped === tree && saved && saved !== head;
      if (ref && (heads.length === 1 || pinned)) {
        const pending = yield* mergedTrunk(root, heads, found.refs);
        if (pending === true) {
          return yield* comparisonBase(root, ref, [head, ...heads]);
        }
        if (pending !== false) {
          return pending;
        }
      }
      if (!pinned || committed.out !== tree) {
        return { base: head };
      }
    }
    let direct = false;
    if (saved && saved !== head) {
      if (saved.length !== head.length || !/^[0-9a-f]+$/.test(saved)) {
        return refuse("invalid stamped base; remove the base line and rerun /validate");
      }
      const prior = yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", `${saved}^{tree}`]);
      const ancestor = yield* git(["-C", root, "merge-base", "--is-ancestor", saved, head], { quiet: true });
      if (!prior.ok || (ancestor.exitCode !== 0 && ancestor.exitCode !== 1)) {
        return refuse("cannot read the stamped base; restore its history and rerun /validate");
      }
      if (prior.out !== stamped && ancestor.exitCode === 0) {
        // Inspect only merges made on this branch. A stacked parent can bring
        // trunk into the history without the child itself merging the trunk.
        const range = `${saved}..${head}`;
        const merges = yield* gitOut(["-C", root, "rev-list", "--first-parent", "--merges", "--parents", range]);
        if (!merges.ok) {
          return refuse("cannot read merges since the stamped base; restore the history and rerun /validate");
        }
        const incoming = records(merges.out).flatMap((merge) => merge.split(" ").slice(2));
        if (!incoming.length) {
          return { base: saved }; // Amending the layer changes its tree, not its parent.
        }
        const merged = yield* mergedTrunk(root, incoming, found.refs);
        if (typeof merged !== "boolean") {
          return merged;
        }
        direct = merged;
        if (!direct && stamped === tree) {
          const warning = ref ? undefined : "no trunk ref here: cannot identify the trunk side of the merge";
          return { base: saved, warning };
        }
        if (!direct) {
          const onTrunk = yield* mergedTrunk(root, [saved], found.refs);
          if (onTrunk === false) {
            return refuse(
              "cannot identify the layer base after a side merge; stage just this layer on its parent and rerun /validate",
            );
          }
          if (onTrunk !== true) {
            return onTrunk;
          }
        }
      }
    }
    if (!ref || (!direct && ref !== found.origin)) {
      return { base: head, warning: `no ${short(found.origin)} here: measuring only staged changes against HEAD` };
    }
    return yield* comparisonBase(root, ref, [head]);
  });

export const descRange = (root: string, tree: string, bytes: string) =>
  Effect.gen(function* () {
    const heads = yield* readMergeHeads(root);
    if (!heads) {
      return refuse("cannot read MERGE_HEAD; check the merge and rerun /validate");
    }
    // A BOM doesn't change the base already stamped for this tree. Land
    // still checks the raw merge head against the exact tip before committing.
    if (heads.length === 1 && heads[0]?.startsWith("\uFEFF") && captured(meta(bytes, "tree")) === tree) {
      const base = captured(meta(bytes, "base"));
      if (heads[0] === `\uFEFF${base}`) {
        heads[0] = base;
      }
    }
    for (const id of heads) {
      if (
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id) ||
        !(yield* gitOk(["-C", root, "cat-file", "-e", `${id}^{commit}`], { quiet: true }))
      ) {
        return refuse("cannot read a commit in MERGE_HEAD; restore the merge history and rerun /validate");
      }
    }
    const from = yield* descriptionBase(root, tree, bytes, heads);
    if ("error" in from) {
      return from;
    }
    const side = yield* trunkSide(root, heads, from.base);
    if (side && "error" in side) {
      return side;
    }
    return { ...from, side };
  });

const descriptionChange = (root: string, policy: Readonly<Record<string, PolicyValue>>, tree: string, bytes: string) =>
  Effect.gen(function* () {
    const from = yield* descRange(root, tree, bytes);
    if ("error" in from) {
      return from;
    }
    const { base, side } = from;
    const result = yield* measure(root, policy, base, side?.commit === base ? side.name : undefined);
    if (!result.readable) {
      const partial = result.change.stakes === "high" ? `; partial diff: ${changeLine(result.change)}` : "";
      return refuse(`cannot read the change from its base${partial}; check the history and rerun /validate`);
    }
    return { change: result.change, base, warning: side?.warning ?? ("warning" in from ? from.warning : undefined) };
  });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// desc_change_line: one line on CHANGE for a report, its size and stakes.
export const changeLine = (change: Change) => {
  const n = change.files - change.left_out.files;
  const high = change.high_stakes;
  return (
    `${plural(change.lines, "line")} in ${plural(n, "file")}` +
    (change.left_out.files > 0 ? ` (${change.left_out.files} more left out: lockfiles, generated or binary)` : "") +
    `, stakes ${change.stakes}` +
    (change.stakes === "high" ? `: ${high.length > 3 ? `${high.slice(0, 3).join(", ")}, …` : high.join(", ")}` : "") +
    (change.against ? `, measured against ${change.against}, the trunk side of this merge` : "") +
    (change.review === "required" ? "; the person reviews it before it is committed or merged" : "")
  );
};

interface Staged {
  readonly tree: string;
}

// _desc_tree: the staged tree, written from a copy of the index so no lock is
// taken; after the commit it equals HEAD^{tree}. None, and why, when git cannot.
export const stagedTree = (root: string) =>
  Effect.gen(function* () {
    const index = yield* gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "index"]);
    if (!index.ok) {
      return refuse("");
    }
    const fs = yield* FileSystem.FileSystem;
    const failed = refuse(`cannot write the index's tree in ${root} (a merge in progress?)`);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const copy = yield* fs.makeTempDirectoryScoped();
        // No index is the empty tree, as git has it; one that cannot be copied is an error.
        const there = yield* fs.exists(index.out).pipe(Effect.orElseSucceed(() => false));
        if (
          there &&
          !(yield* fs.copyFile(index.out, `${copy}/index`).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ))
        ) {
          return failed;
        }
        const tree = yield* gitOut(["-C", root, "write-tree"], {
          env: { GIT_INDEX_FILE: `${copy}/index` },
          quiet: true,
        });
        const staged: Staged = { tree: tree.out };
        return tree.ok ? staged : failed;
      }),
    ).pipe(Effect.orElseSucceed(() => failed));
  });

// The JSON in PATH, or none where it is no file or no JSON.
const readJson = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(path)).pipe(
    Effect.flatMap(jsonOf),
    Effect.orElseSucceed(() => undefined),
  );

interface Check {
  readonly command: string;
  readonly exit_code: number;
  readonly evidence: string;
  readonly expect: Schema.Json | undefined;
}

// _desc_evidence_ok: the checks validate.json records for TREE, or none when
// it records none, or not each with its kind, command, exit code and evidence.
const evidenceFor = (value: Schema.Json | undefined, tree: string) => {
  if (!isJsonObject(value) || value.tree !== tree || !Array.isArray(value.checks) || value.checks.length === 0) {
    return undefined;
  }
  const checks: Array<Check> = [];
  for (const c of value.checks) {
    if (
      !isJsonObject(c) ||
      typeof c.kind !== "string" ||
      c.kind === "" ||
      typeof c.command !== "string" ||
      c.command === "" ||
      typeof c.exit_code !== "number" ||
      typeof c.evidence !== "string"
    ) {
      return undefined;
    }
    checks.push({ command: c.command, exit_code: c.exit_code, evidence: c.evidence, expect: c.expect });
  }
  return checks;
};

// _desc_evidence_files: the files the checks' evidence names, [path, command],
// each as jq's @tsv wrote it and read -r kept it.
const evidenceFiles = (checks: ReadonlyArray<Check>) =>
  checks.flatMap((check) => {
    const named = new RegExp(`^(/|~/|\\.\\.?/|\\.bercail/)[^${WS}:;()]+`).exec(check.evidence)?.[0];
    if (named === undefined) {
      return [];
    }
    const path = named.replace(/[.,]+$/, "");
    const group = /^(?<a>[^{]*)\{(?<alts>[^{}]*)\}(?<z>[^{}]*)$/.exec(path)?.groups;
    // jq splits an empty text into no parts.
    const alts = group?.alts ? group.alts.split(",") : [];
    const paths = group ? alts.map((alt) => `${group.a}${alt}${group.z}`) : [path];
    return paths.filter((p) => !/[{}*?]/.test(p)).map((p) => [tsv(p), tsv(check.command)] as const);
  });

// _desc_scratch_evidence_hint: a file in a run's scratch folder, once the whole folder is gone.
const scratchHint = (full: string) =>
  Effect.gen(function* () {
    const uid = (yield* Host).uid;
    const root = `${(yield* variable("BERCAIL_SCRATCH_ROOT")) ?? `/var/tmp/bercail-${uid}`}/`;
    if (!full.startsWith(root)) {
      return undefined;
    }
    const rest = full.slice(root.length);
    const pid = rest.split("/")[0] ?? "";
    const fs = yield* FileSystem.FileSystem;
    if (
      !/^[0-9]+$/.test(pid) ||
      !rest.includes("/") ||
      (yield* fs.exists(`${root}${pid}`).pipe(Effect.orElseSucceed(() => true)))
    ) {
      return undefined;
    }
    return "its per-process scratch folder is gone. Bercail clears it when the agent exits, including on desk restart. Rerun /validate with logs under .bercail/verify/";
  });

// _desc_beads_ids: the repo's beads ids; none without beads.
const beadsIds = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const beads = yield* fs.exists(`${root}/.beads`).pipe(Effect.orElseSucceed(() => false));
    const bd = Option.getOrUndefined(yield* (yield* Which).find("bd"));
    if (!beads || bd === undefined) {
      return [];
    }
    const ran = yield* (yield* Proc)
      .run(bd, ["list", "--all", "--json", "--limit", "0"], {
        cwd: root,
        timeout: yield* boundMs,
        env: bdChildEnv(yield* childEnv, readEnv),
        keepOutputOnSignal: true,
        keepOutputOnTimeout: true,
      })
      .pipe(
        repeatBdRead,
        Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "", stderr: "" })),
      );
    const all = yield* jsonOf(ran.stdout);
    // A complete list still counts if bd was signaled or timed out after printing it.
    if (!Array.isArray(all) || !all.every(isJsonObject)) {
      return yield* Effect.fail(`bd list: ${bdProblem(all, ran.stderr, ran.exitCode)}; retry the description check`);
    }
    return all.flatMap((item) => (typeof item.id === "string" ? [item.id] : []));
  });

// _desc_conventional: commitlint is set up at ROOT.
const conventional = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const names = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
    for (const name of names) {
      if (name.startsWith("commitlint.config.") || name.startsWith(".commitlintrc")) {
        if (yield* fs.exists(`${root}/${name}`).pipe(Effect.orElseSucceed(() => false))) {
          return true;
        }
      }
    }
    const pkg = yield* fs.stat(`${root}/package.json`).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    if (!pkg) {
      return false;
    }
    const read = yield* readJson(`${root}/package.json`);
    return isJsonObject(read) && Object.hasOwn(read, "commitlint");
  });

// _desc_body_problems: the template's headings and order, empty sections,
// empty label lines, template comments, beads ids, provenance, length.
const HEADING = new RegExp(`^#{1,6}[${WS}]+[^${WS}]`);
const HASHES = new RegExp(`^#{1,6}[${WS}]+`);
// u: {0,40} counts characters, as jq does, not UTF-16 units.
const LABEL = new RegExp(`^[A-Za-z][^:#<]{0,40}:[${WS}]*$`, "u");
const heading = (s: string) => HEADING.test(s);
const htext = (s: string) => trim(s.replace(HASHES, ""));
const labelline = (s: string) => LABEL.test(s);
const scan = (s: string) => s.match(/[A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9]/g) ?? [];

export const bodyProblems = (body: string, titleText: string, tpl: string, ids: ReadonlyArray<string>) => {
  const b = lines(body);
  const h = b.flatMap((value, i) =>
    heading(value) ? [{ i, l: /^#+/.exec(value)?.[0].length ?? 0, t: htext(value) }] : [],
  );
  const bh = h.map((x) => lower(x.t));
  const th = lines(tpl).filter(heading).map(htext);
  const tl = lines(tpl).filter(labelline).map(trim);
  const pos = th.map((t) => bh.indexOf(lower(t))).filter((p) => p >= 0);
  const tokens = [...new Set([...scan(titleText), ...scan(body)])].sort(byBytes);
  const fails = [
    ...(trim(body) === "" ? ["the body is empty"] : []),
    ...th.filter((t) => !bh.includes(lower(t))).map((t) => `the template section "${t}" is missing`),
    ...(pos.some((p, i) => i > 0 && p < (pos[i - 1] ?? 0)) ? ["the sections are not in the template order"] : []),
    ...h.flatMap((cur, k) => {
      const end = h.slice(k + 1).find((next) => next.l <= cur.l)?.i ?? b.length;
      return b.slice(cur.i + 1, end).some((line) => trim(line) !== "")
        ? []
        : [`the section "${cur.t}" is empty: fill it or write None: <why>`];
    }),
    ...tl.flatMap((l) =>
      b.some((line) => trim(line) === l) ? [`the line "${l}" is empty: fill it or remove it`] : [],
    ),
    ...(body.includes("<!--") ? ["a template comment (<!-- -->) is left in"] : []),
    ...tokens
      .filter((t) => ids.includes(t))
      .map((t) => `${t} is a beads id: state the ask in words; beads ids stay in reports`),
    ...(b.some((line) => /^(Written with bercail|Assisted-by:|Reviewed-by:)/.test(line))
      ? ["a provenance line is written by hand: bercail adds it when it prints the description"]
      : []),
  ];
  const warns = [
    ...tl.flatMap((l) =>
      b.some((line) => lower(line).startsWith(lower(l))) ? [] : [`the template line "${l}" was dropped`],
    ),
    ...(b.length > DESC_MAX_LINES ? [`the body is ${b.length} lines, longer than a screen (${DESC_MAX_LINES})`] : []),
  ];
  return { fails, warns };
};

// _desc_base_moved: a warning when the trunk has commits neither HEAD nor a
// merge under way is on. No fetch, so check stays offline.
export const baseMoved = (root: string) =>
  Effect.gen(function* () {
    const heads = yield* mergeHeads(root);
    for (const ref of yield* trunkRefs(root)) {
      const n = yield* gitOut(["-C", root, "rev-list", "--count", `HEAD..${ref}`, ...heads.map((c) => `^${c}`)], {
        quiet: true,
      });
      if (n.ok && Number(n.out) > 0) {
        return `the base moved: ${short(ref)} has ${n.out} commit(s) this change is not on; run bercail catch-up <worktree> for a staged patch (otherwise rebase, restack or merge), then rerun /validate`;
      }
    }
    return undefined;
  });

export interface State {
  readonly file: string;
  readonly title?: string;
  readonly style?: "commit" | "pr";
  readonly template?: string | null;
  readonly tree: string | null;
  readonly current_tree: string;
  readonly stale: boolean;
  readonly change: Change;
  readonly fails: ReadonlyArray<string>;
  readonly warns: ReadonlyArray<string>;
}

interface Read {
  readonly state: State;
}

// The description's bytes, or none when it is no file.
const readDescription = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const isFile = yield* fs.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    if (!isFile) {
      return undefined;
    }
    return yield* fs.readFile(file).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("latin1")),
      Effect.orElseSucceed(() => ""),
    );
  });

export const styleOf = (policy: Readonly<Record<string, PolicyValue>>) =>
  policy.integrate === "direct" ? "commit" : "pr";

// Check reports all failures unless it cannot read the staged tree or template.
export const descState = (root: string, skipIds = false) =>
  Effect.gen(function* () {
    const file = `${root}/${DESC_FILE}`;
    const evidence = `${root}/${DESC_EVIDENCE}`;
    const current = yield* stagedTree(root);
    if ("error" in current) {
      return current;
    }
    const policy = yield* policyAt(root);
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* readDescription(file);
    if (bytes === undefined) {
      const change = yield* descChange(root, policy);
      const state: State = {
        file,
        tree: null,
        current_tree: current.tree,
        stale: true,
        change,
        fails: [`no ${file}: run /validate`],
        warns: [],
      };
      const read: Read = { state };
      return read;
    }
    const measured = yield* descriptionChange(root, policy, current.tree, bytes);
    if ("error" in measured) {
      return measured;
    }
    const { change, warning } = measured;
    const warns = warning ? [warning] : [];
    const fails: Array<string> = [];
    const titleText = title(bytes);
    const tree = captured(meta(bytes, "tree"));
    const metaTpl = captured(meta(bytes, "template"));
    const style = styleOf(policy);
    const picked = yield* descTemplate(root, policy);
    if ("error" in picked || picked.status !== 0) {
      return "error" in picked ? picked : refuse("");
    }
    const tpl = picked.pick;
    const body = captured(bodyBytes(bytes));

    if (titleText === "") {
      fails.push("no title: put title: <intent, 72 characters or fewer> in the frontmatter");
    }
    const length = Array.from(titleText).length;
    if (length > 72) {
      fails.push(`the title is ${length} characters; 72 at most (it is the commit subject)`);
    }
    if (/[\r\n]/.test(titleText)) {
      fails.push("the title holds a line break; the commit subject and the forge's title are one line");
    }
    if (/^["'][\s\S]*["']$/.test(titleText)) {
      fails.push("the title is in quotes, and the commit subject would keep them: write title: <subject> without them");
    }
    if (tree === "") {
      fails.push("not stamped: run bercail describe stamp");
    } else if (tree !== current.tree) {
      fails.push(
        `stale: it describes tree ${head(tree, 12)}, the staged tree is ${head(current.tree, 12)}; rerun /validate`,
      );
    }
    const isFile = yield* fs.stat(evidence).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    const checks = evidenceFor(isFile ? yield* readJson(evidence) : undefined, tree || current.tree);
    if (!isFile) {
      fails.push(`no ${evidence}: /validate records its checks there`);
    } else if (checks === undefined) {
      fails.push(
        `${evidence} does not record checks for tree ${head(tree, 12)}: {tree, checks: [{kind, command, exit_code, evidence}]}`,
      );
    } else {
      // A red-first proof or a failure the base has too is marked expect: fail.
      for (const check of checks) {
        if (check.exit_code !== 0 && check.expect !== "fail") {
          warns.push(
            ...`the check \`${check.command}\` exited ${check.exit_code}: say so in the validation, or mark it "expect": "fail" when it is meant to fail`.split(
              "\n",
            ),
          );
        }
      }
      const { home } = yield* Paths;
      for (const [path, cmd] of evidenceFiles(checks)) {
        const full = path.startsWith("/")
          ? path
          : path.startsWith("~/")
            ? `${home}/${path.slice(2)}`
            : `${root}/${path}`;
        if (yield* fs.exists(full).pipe(Effect.orElseSucceed(() => false))) {
          continue;
        }
        const why = (yield* scratchHint(full)) ?? "rerun the check and point its evidence at the output";
        fails.push(`the evidence file ${path} of \`${cmd}\` does not exist: ${why}`);
      }
    }
    if (change.over_budget) {
      warns.push(
        `the change is ${change.lines} lines added and removed, over the diff budget of ${String(change.diff_budget)} (lockfiles and generated files left out): split it, or say in the description why it is one change`,
      );
    }
    const moved = yield* baseMoved(root);
    if (moved !== undefined) {
      warns.push(moved);
    }
    const runtime = yield* gitOut(["-C", root, "ls-files", "--", ".bercail"]);
    if (outLines(runtime.out).some((path) => path !== ".bercail/policy.toml")) {
      fails.push(".bercail/ runtime files are staged: git rm --cached them; only .bercail/policy.toml is versioned");
    }
    const status = yield* gitOut([
      "-C",
      root,
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ".",
      ":!.bercail",
    ]);
    if (outLines(status.out).some((line) => !/^[MADRC] /.test(line))) {
      warns.push(
        "changes outside the index are not in the described tree: git add them, or keep them out of the change",
      );
    }
    let template = "";
    let tplText = "";
    if (style === "pr") {
      template = tpl.template ?? "";
      if (metaTpl !== "" && metaTpl !== template) {
        if (tpl.choices.includes(metaTpl)) {
          template = metaTpl;
        } else {
          const all = [...(tpl.template === null ? [] : [tpl.template]), ...tpl.choices];
          fails.push(
            `the template ${metaTpl} is not this repo's: ${all.length === 0 ? "it has none" : all.join(", ")}`,
          );
        }
      } else if (template === "" && tpl.choices.length > 0) {
        fails.push(`pick a template: template: <one of ${tpl.choices.join(", ")}> in the frontmatter`);
      }
      if (template !== "") {
        const text = yield* fs.stat(`${root}/${template}`).pipe(
          Effect.flatMap((info) =>
            info.type === "File" ? fs.readFile(`${root}/${template}`) : Effect.succeed(undefined),
          ),
          Effect.orElseSucceed(() => undefined),
        );
        tplText = text === undefined ? "" : captured(Buffer.from(text).toString("latin1"));
      }
    }
    if ((yield* conventional(root)) && titleText !== "" && !/^[a-z]+(\([^)]+\))?!?: [\s\S]+/.test(titleText)) {
      fails.push("this repo uses Conventional Commits (commitlint): the title must read type(scope): subject");
    }
    const ids = skipIds
      ? []
      : yield* beadsIds(root).pipe(
          Effect.catch((error) => {
            fails.push(error);
            return Effect.succeed([]);
          }),
        );
    const problems = bodyProblems(body, titleText, tplText, ids);
    const state: State = {
      file,
      title: titleText,
      style,
      template: template === "" ? null : template,
      tree: tree === "" ? null : tree,
      current_tree: current.tree,
      stale: tree !== current.tree,
      change,
      fails: [...fails, ...problems.fails],
      warns: [...warns, ...problems.warns],
    };
    return { state };
  });

// The models that answered the lead on the terminal at ADDRESS, "a, b", from the
// label it sets there itself (record in bstack's fallback.ts), or empty when hc
// has none. A builder's model has a key of its own, which this leaves out.
const answeredAt = (address: string) =>
  Effect.gen(function* () {
    const terminal = yield* parseJson(yield* run(yield* bin("hc"), ["get", address, "--json"], undefined));
    const models = at(at(terminal, "labels"), `bercail.worked.${address}`);
    return typeof models === "string" ? models.split(",").join(", ") : "";
  }).pipe(Effect.orElseSucceed(() => ""));

// Who wrote it, from the newest desk record for ROOT: "Pi, claude-opus-5-5",
// empty when no desk recorded this folder, or none when that record is one
// the original jq reader rejected.
const agentOf = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const state = (yield* variable("XDG_STATE_HOME")) ?? `${(yield* Paths).home}/.local/state`;
    const dir = `${state}/bercail/desk-sessions`;
    const names = (yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []))).filter(
      (name) => name.endsWith(".json") && !name.startsWith("."),
    );
    // ls -t: newest first to the nanosecond, a tie by name.
    const dated: Array<{ name: string; at: bigint }> = [];
    for (const name of names) {
      const at = yield* Effect.sync(() => {
        try {
          return statSync(`${dir}/${name}`, { bigint: true }).mtimeNs;
        } catch {
          return undefined;
        }
      });
      if (at !== undefined) {
        dated.push({ name, at });
      }
    }
    dated.sort((a, b) => (a.at === b.at ? byBytes(a.name, b.name) : a.at > b.at ? -1 : 1));
    for (const { name } of dated) {
      const record = yield* readJson(`${dir}/${name}`);
      // jq -e '.cwd == $c': null has no cwd, any other kind of value is an error.
      if (!isJsonObject(record) || record.cwd !== root) {
        continue;
      }
      return agentLine(record, typeof record.address === "string" ? yield* answeredAt(record.address) : "");
    }
    return "";
  });

// jq's `.x // ""`: a missing, null or false value is the fallback.
const isJsonArray = (v: Schema.Json): v is Schema.JsonArray => Array.isArray(v);

const orElse = (v: Schema.Json | undefined, fallback: Schema.Json) =>
  v === undefined || v === null || v === false ? fallback : v;

// The agent's line from a desk record: its harness and the models that ANSWERED,
// or with none known the one it started on, joined; none where bash's jq
// failed, which stopped its stamp.
const agentLine = (record: Schema.JsonObject, answered: string): string | undefined => {
  const harness = orElse(record.harness, "");
  const args = answered === "" ? orElse(record.args, []) : [];
  let model = answered;
  if (isJsonArray(args)) {
    const i = args.indexOf("--model");
    if (i >= 0) {
      const named = args[i + 1];
      if (typeof named !== "string") {
        return undefined;
      }
      model = named.replace(/^.*\//, "").replace(/:.*(?=\n?$)/, "");
    }
  } else if (typeof args !== "string" || args.includes("--model")) {
    return undefined;
  }
  const parts = [harness === "pi" ? "Pi" : harness, model].filter((part) => part !== "");
  if (parts.some((part) => typeof part === "object")) {
    return undefined;
  }
  return parts.map(String).join(", ");
};

// _desc_ignore: keep .bercail/ out of git status, tuicr and git add -A through
// info/exclude, in a repo that does not ignore it already.
const ignoreRuntime = (root: string) =>
  Effect.gen(function* () {
    if (yield* gitOk(["-C", root, "check-ignore", "-q", DESC_FILE])) {
      return;
    }
    // A read that names where to write: one that failed stops the stamp with git's status, as set -e did.
    const where = yield* git(["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]);
    if (where.exitCode !== 0) {
      return refuse("", where.exitCode);
    }
    const exclude = where.stdout.replaceAll("\0", "").replace(/\n+$/, "");
    const fs = yield* FileSystem.FileSystem;
    // A folder or file it cannot write stops the stamp before it writes, as set -e stopped bash's.
    return yield* fs.makeDirectory(exclude.replace(/\/[^/]*$/, "") || "/", { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(exclude, ".bercail/*\n!.bercail/policy.toml\n", { flag: "a" })),
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(refuse(`cannot write ${exclude}: ${error.message}`))),
    );
  });

interface Stamped {
  readonly lines: ReadonlyArray<string>;
}

// UTF-8 text as the latin1 bytes the description is written in.
const text = (s: string) => Buffer.from(s, "utf8").toString("latin1");

// Replace the frontmatter through a temp file and a rename. Return the lines
// to print or the reason stamp refused.
export const stamp = (root: string) =>
  Effect.gen(function* () {
    const file = `${root}/${DESC_FILE}`;
    const bytes = yield* readDescription(file);
    if (bytes === undefined) {
      return refuse(`no ${file}: write the description first (the describe skill)`);
    }
    const rawTitle = meta(bytes, "title");
    if (captured(rawTitle) === "") {
      return refuse(`${file} has no title: in its frontmatter`);
    }
    const ignored = yield* ignoreRuntime(root);
    if (ignored !== undefined) {
      return ignored;
    }
    const current = yield* stagedTree(root);
    if ("error" in current) {
      return current;
    }
    if (evidenceFor(yield* readJson(`${root}/${DESC_EVIDENCE}`), current.tree) === undefined) {
      return refuse(
        `${root}/${DESC_EVIDENCE} must record the checks for the staged tree ${current.tree}: {tree, checks: [{kind, command, exit_code, evidence}]}`,
      );
    }
    const policy = yield* policyAt(root);
    const style = styleOf(policy);
    const metaTpl = captured(meta(bytes, "template"));
    const picked = yield* descTemplate(root, policy);
    if ("error" in picked || picked.status !== 0) {
      return "error" in picked ? picked : refuse("");
    }
    // The frontmatter's template as its bytes, as printf wrote it; the repo's as UTF-8.
    const template = style !== "pr" ? "" : metaTpl !== "" ? metaTpl : (picked.pick.template ?? "");
    const templateBytes = metaTpl !== "" ? meta(bytes, "template").replaceAll("\0", "") : text(template);
    const agent = yield* agentOf(root);
    // jq's runtime error, under set -e: stamp stops with its status and no word.
    if (agent === undefined) {
      return refuse("", 5);
    }
    const measured = yield* descriptionChange(root, policy, current.tree, bytes);
    if ("error" in measured) {
      return measured;
    }
    const { change, base, warning } = measured;
    if (warning) {
      yield* Console.error(`warn: ${warning}`);
    }
    const next =
      `---\ntitle: ${rawTitle.replaceAll("\0", "")}\ntree: ${current.tree}\n` +
      (base === "" ? "" : `base: ${base}\n`) +
      (template === "" ? "" : `template: ${templateBytes}\n`) +
      (agent === "" ? "" : text(`agent: ${agent}\n`)) +
      `stakes: ${change.stakes}\nreview: ${change.review}\n---\n` +
      bodyBytes(bytes);
    const fs = yield* FileSystem.FileSystem;
    // mktemp's name and mode beside the file, then mv over it.
    const tmp = `${file}.${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
    const wrote = yield* fs.writeFile(tmp, Buffer.from(next, "latin1"), { flag: "wx", mode: 0o600 }).pipe(
      Effect.andThen(fs.rename(tmp, file)),
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(refuse(`cannot write ${file}: ${error.message}`))),
    );
    if (wrote !== undefined) {
      return wrote;
    }
    const stamped: Stamped = {
      lines: [
        `stamped ${DESC_FILE}: ${style} style, tree ${head(current.tree, 12)}${template === "" ? "" : `, template ${template}`}`,
        `the change: ${changeLine(change)}`,
      ],
    };
    return stamped;
  });

// The Entire-Checkpoint trailers of SINCE..HEAD, oldest
// first, once each. A squash or a reworded amend drops them, and with them the
// commit's link to the agent sessions that wrote it.
const checkpoints = (root: string, since: string) =>
  Effect.gen(function* () {
    if (!(yield* gitOk(["-C", root, "rev-parse", "--verify", "--quiet", `${since}^{commit}`]))) {
      return refuse(`--checkpoints ${since} names no commit; pass the base the branch's commits sit on`);
    }
    const log = yield* git([
      "-C",
      root,
      "log",
      "--reverse",
      "--format=%(trailers:key=Entire-Checkpoint,valueonly)",
      `${since}..HEAD`,
    ]);
    if (log.exitCode !== 0) {
      return refuse("");
    }
    // awk 'NF && !seen[$0]++': a line with a word, the first time.
    const seen = new Set<string>();
    const lines: Array<string> = [];
    for (const line of records(log.stdout)) {
      if (/[^ \t]/.test(line) && !seen.has(line)) {
        seen.add(line);
        lines.push(`Entire-Checkpoint: ${line}`);
      }
    }
    return { text: lines.join("\n") };
  });

// The provenance lines for FORM (line, trailer or none):
// that bercail wrote it, on which agent, and who reviewed it, from facts only.
const provenance = (form: string, agent: string, reviewer: string) => {
  const by = agent === "" ? "bercail" : `bercail (${agent})`;
  if (form === "none") {
    return "";
  }
  if (form === "trailer") {
    return `Assisted-by: ${by}${reviewer === "" ? "" : `\nReviewed-by: ${reviewer}`}`;
  }
  return `Written with ${by}; ${reviewer === "" ? "not yet reviewed" : `reviewed by ${reviewer}`}`;
};

export interface Printed {
  // The check's problems, for stderr, whether or not it printed.
  readonly report: ReadonlyArray<string>;
  // The text, ending in a line break, or why there is none.
  readonly text: string | Refusal;
}

// Print the title, body or commit for ROOT only
// when the check passes. body and commit end with the provenance; REVIEWER only
// when a person reviewed this change. With SINCE, they carry the checkpoint
// trailers of SINCE..HEAD too.
export const printed = (what: "title" | "body" | "commit", root: string, reviewer: string, since: string) =>
  Effect.gen(function* () {
    const read = yield* descState(root);
    if ("error" in read) {
      return read;
    }
    const { state } = read;
    const report = [...state.fails.map((f) => `fail: ${f}`), ...state.warns.map((w) => `warn: ${w}`)];
    const done = (text: string | Refusal): Printed => ({ report, text });
    if (state.fails.length > 0) {
      return done(refuse("not printing a description that fails the check"));
    }
    if (what === "commit" && reviewer === "" && state.style === "commit" && state.change.review === "required") {
      return done(
        refuse(
          `${changeLine(state.change)}, and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by "<their name>"`,
        ),
      );
    }
    const bytes = (yield* readDescription(`${root}/${DESC_FILE}`)) ?? "";
    let body = captured(bodyBytes(bytes));
    let trailers = "";
    if (since !== "") {
      const found = yield* checkpoints(root, since);
      if ("error" in found) {
        return done(found);
      }
      trailers = found.text;
    }
    const policy = yield* policyAt(root);
    const form = typeof policy.provenance === "string" && policy.provenance !== "" ? policy.provenance : "line";
    let lines = provenance(form, captured(meta(bytes, "agent")), reviewer);
    // Trailers share the provenance's block when it is one; git reads only the last paragraph.
    if (trailers !== "") {
      lines =
        form === "trailer" && lines !== ""
          ? `${lines}\n${trailers}`
          : `${lines}${lines === "" ? "" : "\n\n"}${trailers}`;
    }
    if (lines !== "") {
      body += `\n\n${lines}`;
    }
    const subject = state.title ?? "";
    return done(what === "title" ? `${subject}\n` : what === "body" ? `${body}\n` : `${subject}\n\n${body}\n`);
  });
