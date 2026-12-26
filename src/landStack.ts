// Each desk commits on its own base. Only the copies form a chain, so a retry
// after an interrupted land can reuse the desks' commits, dates and all.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { Schema } from "effect";
import { Console, Effect, FileSystem } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { quoted } from "./desk/resume.ts";
import { meta, mergeHeads, printed, trunkRefs } from "./describe.ts";
import { git, gitOk, gitOut } from "./git.ts";
import { hcQuiet } from "./herdr.ts";
import { at as field, jsonOf } from "./json.ts";
import { descRoot, descriptionBytes, handoffFor, landFull, must, noPushCi, stacked, startWait, stop } from "./land.ts";
import { stackRecord } from "./landWait.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { POLICY_FILE, policyJson } from "./policy.ts";
import { gitBackend, mainCheckout, trunk as trunkOf } from "./repo.ts";

const at = (root: string, ...args: Array<string>) => must(["-C", root, ...args]);
const short = (sha: string) => sha.slice(0, 12);
const refuse = (why: string) => stop(`${why}; nothing was committed`);

// Keep whitespace, modes, binary changes and gitlinks. Hunk offsets can move.
const pathsOnly = ["--no-renames", "--ignore-submodules=none"];
const patchId = (root: string, from: string, to: string) =>
  Effect.gen(function* () {
    const flags = [...pathsOnly, "--binary", "--no-ext-diff", "--no-textconv", "--submodule=short"];
    const diff = yield* git(["-C", root, "diff-tree", "-p", ...flags, from, to], { stdoutEncoding: "latin1" });
    const stdin = Buffer.from(diff.stdout, "latin1");
    const id = yield* gitOut(["-C", root, "patch-id", "--verbatim"], { stdin });
    return diff.exitCode === 0 && id.ok ? id.out : "";
  });

// Check the whole chain before the first commit. Apply the current policy to
// the described trees: the desk's own list of high-stakes paths may be older.
const prepare = (dirs: ReadonlyArray<string>, main: string, trunk: string, tip: string) =>
  Effect.gen(function* () {
    const read = yield* policyJson(main);
    const blob = yield* git(["-C", main, "cat-file", "blob", `${tip}:${POLICY_FILE}`], { stdoutEncoding: "latin1" });
    const hash = createHash("sha256").update(blob.stdout, "latin1").digest("hex");
    if ("error" in read || read.warnings.length || blob.exitCode || hash !== read.json.sha256) {
      return yield* refuse(`check ${POLICY_FILE} in ${main} and sync it with ${trunk} first`);
    }
    const { integrate, review, high_stakes, required_ci } = read.json.policy;
    if (
      integrate !== "direct" ||
      review === "always" ||
      read.json.untrusted.includes("required_ci") ||
      (Array.isArray(required_ci) && required_ci.length)
    ) {
      return yield* refuse("a stack needs direct integration without mandatory review or required_ci cards");
    }
    const paths = Array.isArray(high_stakes) ? high_stakes.map((p) => `:(glob)${p}`) : [];
    let below = tip;
    return yield* Effect.forEach(dirs, (dir) =>
      Effect.gen(function* () {
        const root = yield* descRoot(dir);
        const branch = yield* at(root, "branch", "--show-current");
        if ((yield* mainCheckout(root)) !== main || !branch || branch === trunk || (yield* mergeHeads(root)).length) {
          return yield* refuse(`${root} needs a desk branch of ${main} with no merge under way`);
        }
        const bytes = yield* descriptionBytes(root);
        const print = yield* printed("commit", root, "", "");
        for (const line of "report" in print ? print.report : []) {
          yield* line.startsWith("warn: the base moved") ? Effect.void : Console.error(line);
        }
        const text = "report" in print ? print.text : print;
        if (typeof text !== "string") {
          return yield* refuse(`${root} cannot join: ${text.error}`);
        }
        const tree = meta(bytes, "tree");
        const base = meta(bytes, "base");
        const head = yield* at(root, "rev-parse", "HEAD");
        if (
          bytes !== (yield* descriptionBytes(root)) ||
          (head !== base && (yield* at(root, "rev-parse", `${head}^{tree}`, `${head}^@`)) !== `${tree}\n${base}`) ||
          !(yield* gitOk(["-C", root, "merge-base", "--is-ancestor", base, tip]))
        ) {
          return yield* refuse(`${root} needs one described change based on ${trunk}`);
        }
        const high = yield* at(root, "diff", ...pathsOnly, "--name-only", base, tree, "--", POLICY_FILE, ...paths);
        if (high) {
          return yield* refuse(`${root} needs the person's review (${high}): land it alone`);
        }
        const why = yield* stacked(root, trunk, branch);
        if (why) {
          return yield* refuse(`${root} cannot join: ${why}`);
        }
        const args = ["--write-tree", "--name-only", "--no-messages", `--merge-base=${base}`, below, tree];
        const merged = yield* gitOut(["-C", main, "merge-tree", ...args]);
        const [copy = "", ...files] = merged.out.split("\n");
        const patch = yield* patchId(main, base, tree);
        if (!merged.ok || !patch || patch !== (yield* patchId(main, below, copy))) {
          const reason = merged.ok ? "its patch would change" : `it conflicts in ${files.join(", ")}`;
          return yield* refuse(`${root} does not go onto the changes below it: ${reason}. Leave it out`);
        }
        below = copy;
        return { root, branch, head, base, tree, copy, text };
      }),
    );
  });

type Change = Effect.Success<ReturnType<typeof prepare>>[number];
const commitOwn = ({ root, branch, head, base, tree, text }: Change) =>
  Effect.gen(function* () {
    if (
      (yield* at(root, "write-tree")) !== tree ||
      (yield* at(root, "rev-parse", "HEAD")) !== head ||
      (yield* at(root, "branch", "--show-current")) !== branch ||
      (yield* mergeHeads(root)).length
    ) {
      return yield* stop(`${root} changed during land; check the desk before retrying`);
    }
    if (head !== base) {
      return head;
    }
    const options = { stdin: Buffer.from(text), inheritOutput: true };
    if (!(yield* gitOk(["-C", root, "commit", "-q", "-F", "-"], options))) {
      return yield* stop(`git commit failed in ${root}; fix it and retry. Earlier desks keep their commits`);
    }
    // Never reset a branch a hook or the desk may have moved.
    const own = yield* at(root, "rev-parse", `refs/heads/${branch}`);
    if ((yield* at(root, "rev-parse", `${own}^{tree}`, `${own}^@`)) !== `${tree}\n${base}`) {
      return yield* stop(`unexpected commit ${own} in ${root}; inspect it and rerun /validate`);
    }
    return own;
  }).pipe(Effect.uninterruptible);

// Keep the author's bytes and the message (including hook trailers), not a signature on another tree.
const copyOf = (main: string, own: string, tree: string, parent: string) =>
  Effect.gen(function* () {
    const raw = yield* git(["-C", main, "cat-file", "commit", own], { stdoutEncoding: "latin1" });
    const end = raw.stdout.indexOf("\n\n");
    const kept = raw.stdout.slice(0, end).match(/^(?:author|committer|encoding) .*$/gm);
    if (raw.exitCode || end < 0 || !kept) {
      return yield* stop(`cannot read ${own}; retry`);
    }
    const stdin = Buffer.from(`tree ${tree}\nparent ${parent}\n${kept.join("\n")}${raw.stdout.slice(end)}`, "latin1");
    const made = yield* gitOut(["-C", main, "hash-object", "-t", "commit", "-w", "--stdin"], { stdin });
    return made.ok ? made.out : yield* stop(`git could not copy ${own} onto ${parent}; retry`);
  });

type Job = Schema.JsonObject & { readonly worktree: string; readonly commit: string };
// An older wait would still list a job landed as another copy. Only the top
// covers a rebuilt middle job. A rerun after the bottom landed can reuse the top.
const record = (main: string, trunk: string, base: string, jobs: Array<Job>, top: string) =>
  Effect.gen(function* () {
    const file = yield* stackRecord(top);
    const folder = file.slice(0, file.lastIndexOf("/"));
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(folder, { recursive: true });
    const waits = new Set<string>();
    for (const name of (yield* fs.readDirectory(folder)).filter((n) => n.endsWith(".json"))) {
      const old = yield* jsonOf(yield* fs.readFileString(`${folder}/${name}`));
      const list = field(old, "jobs");
      const same = field(old, "main") === main && field(old, "trunk") === trunk;
      const prior = same && Array.isArray(list) ? (list as ReadonlyArray<Schema.Json>) : [];
      if (name === `${top}.json` && JSON.stringify(prior.slice(-jobs.length)) !== JSON.stringify(jobs)) {
        return yield* stop(`${file} belongs to other jobs; land alone`);
      }
      const i = prior.findIndex((p) => jobs.some((j) => j.worktree === field(p, "worktree")));
      for (const job of i < 0 ? [] : [prior.at(-1), i === 0 ? prior[0] : undefined]) {
        const sha = field(job, "commit");
        if (typeof sha === "string") {
          waits.add(sha);
        }
      }
    }
    for (const sha of waits) {
      const wait = `land-${short(sha)}`;
      // 3: hc has no such terminal, or removed it as it ended.
      if (![0, 3].includes((yield* hcQuiet(["kill", wait])).exitCode)) {
        return yield* stop(`hc could not end the old CI wait ${wait}; end it and retry`);
      }
    }
    if (!(yield* fs.exists(file))) {
      const data = JSON.stringify({ at: yield* isoNow, main, trunk, base, jobs }, null, 2);
      yield* writeWhole(folder, ".stack.", file, `${data}\n`);
    }
  });

export const landStack = (dirs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const first = yield* descRoot(dirs[0] ?? ".");
    const main = (yield* mainCheckout(first)) ?? first;
    const trunk = yield* trunkOf(main);
    const [ref] = yield* trunkRefs(main);
    if (!ref) {
      return yield* refuse(`fetch ${trunk} first`);
    }
    const tip = yield* at(main, "rev-parse", `${ref}^{commit}`);
    const backend = yield* gitBackend(main);
    if (backend === 130) {
      return yield* new ExitWith({ code: 130 });
    }
    const full = yield* landFull(main, backend);
    if (full.rc === 2 || backend === "entire") {
      return yield* refuse(full.why ?? "land through the trail instead");
    }
    const changes = yield* prepare(dirs, main, trunk, tip);
    for (const { copy } of new Set(changes.slice(0, 1).concat(changes.slice(-1)))) {
      const why = yield* noPushCi(main, copy, "bercail-land/stack/<sha>", trunk, full.rc ? "normal" : "full");
      if (why) {
        return yield* refuse(why);
      }
    }
    const jobs: Array<Job> = [];
    let top = tip;
    for (const change of changes) {
      const own = yield* commitOwn(change);
      top = yield* copyOf(main, own, change.copy, top);
      const issue = field(yield* handoffFor(change.root), "issue") ?? null;
      jobs.push({ issue, worktree: change.root, branch: change.branch, own, commit: top });
      yield* Console.log(`${short(top)} ${change.branch}`);
    }
    yield* record(main, trunk, tip, jobs, top);
    const ends = [...new Set([jobs[0]?.commit ?? top, top])];
    for (const sha of ends) {
      const branch =
        full.rc === 0 ? ["--full", "stack"] : ["--branch", "stack", "--ci-branch", `bercail-land/stack/${sha}`];
      yield* startWait(main, sha, "a stack", [...branch, "--stack", top]);
    }
    const refs = ends.map((sha) => `'${sha}^{commit}:refs/heads/bercail-land/stack/${sha}'`);
    yield* Console.log(`next: git -C ${quoted(main)} push origin ${refs.join(" ")}`);
  });
