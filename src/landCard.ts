// bercail land ask and land run: one land card
// for a desk's described change, and its worker on the person's Ship it, which
// commits, pushes a CI branch, waits for CI, pushes the trunk, cleans up the
// desk, syncs the main checkout and closes the job; a release's card also tags the landed
// commit and pushes the tag. In a trail repo it pushes the desk's
// branch instead, links it to its trail, waits for the trail's gates and merges it with
// bercail job merge (docs/plans/one-pick-landing.md section 10). The question ledger
// (shep/pi/question-cli.ts) pins and checks every fact and keeps the one result
// that shep/pi/land-chain.ts writes Shep's land event from.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { Clock, Console, Effect, Exit, FileSystem, Fiber, Option, Schema } from "effect";
import { bdChildEnv, bdProblem, readEnv, repeatBdRead } from "./bd.ts";
import { Failed } from "./commands/failed.ts";
import { descState, stamp, title as titleOf } from "./describe.ts";
import { childEnv, git, gitOk, gitOut } from "./git.ts";
import { entire } from "./jobs/trails.ts";
import { at, compact, isJsonObject, jqEqual, jsonOf, messageOf } from "./json.ts";
import type { Json } from "./land.ts";
import {
  captured,
  chars,
  descRoot,
  descriptionBytes,
  err,
  field,
  flatten,
  handoffFor,
  jqRaw,
  mapfile,
  must,
  or,
  say,
  stop,
  unflatten,
} from "./land.ts";
import type { Gate } from "./landWait.ts";
import { interval, landGate } from "./landWait.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { Paths, Proc, Which } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { holdFlock } from "./platform/flock.ts";
import { signalGroup, trapSignals } from "./platform/signals.ts";
import { POLICY_FILE, policyJson } from "./policy.ts";
import { gitBackend, mainCheckout, trunk as trunkOf } from "./repo.ts";
import { shepQuestion } from "./shepQuestion.ts";

// jq's string interpolation of a value: a string as it is, anything else as compact JSON.
const interp = (value: unknown) => (typeof value === "string" ? value : compact(value ?? null));
// jq's truthiness: anything but null and false (and jq's error).
const truthy = (value: Json) => value !== undefined && value !== null && value !== false;
// ${ref#refs/heads/}
const unheaded = (ref: string) => (ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref);
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const seconds = Effect.map(Clock.currentTimeMillis, (ms) => Math.floor(ms / 1000));
// A release tag's name, as the guard's release tag card and the ledger take it.
export const RELEASE_TAG = /^v\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

// How ROOT's repo lands from one card, or why it cannot. direct:
// integration direct with a trusted push = "main", on the gh backend, with a
// required_ci gate. trail: integration by pr with a trusted push = "branch" or "main",
// on the entire backend, where the trail is the pull request. policyJson's warnings
// and errors, and git_backend's, on stderr.
const profile = (root: string) =>
  Effect.gen(function* () {
    const read = yield* policyJson(root);
    if ("error" in read) {
      yield* Console.error(read.error);
      return { why: "its policy cannot be read" };
    }
    for (const warning of read.warnings) {
      yield* Console.error(warning);
    }
    // A probe a signal stopped printed no backend: $(git_backend) is empty.
    const found = yield* gitBackend(root);
    const backend = found === 130 ? "" : found;
    const { trusted, policy } = read.json;
    if (backend === "entire") {
      if (!trusted) {
        return { why: "its policy is not trusted" };
      }
      if (policy.integrate !== "pr") {
        return { why: `it integrates by ${interp(policy.integrate ?? null)}, not by its trails` };
      }
      if (policy.push !== "branch" && policy.push !== "main") {
        return { why: `its policy says push = ${interp(policy.push ?? null)}, not branch or main` };
      }
      return { profile: "trail" } as const;
    }
    if (backend !== "gh") {
      return { why: `its git backend is ${backend}, not gh` };
    }
    if (!trusted) {
      return { why: "its policy is not trusted" };
    }
    if (policy.integrate !== "direct") {
      return { why: `it integrates by ${interp(policy.integrate ?? null)}, not straight to the trunk` };
    }
    if (policy.push !== "main") {
      return { why: `its policy says push = ${interp(policy.push ?? null)}, not main` };
    }
    const required = policy.required_ci;
    if (required === undefined || (Array.isArray(required) && required.length === 0)) {
      return { why: "its policy names no required_ci workflow" };
    }
    return { profile: "direct" } as const;
  });

// One land card for a desk's described change, through the ledger's
// land-create, which pins every fact. It refuses, with the fix, what one pick
// cannot land. A desk's merge of the trunk's tip is flattened onto that tip and
// the description stamped there; a card the ledger refuses puts the merge back.
// The checks before the flatten can be interrupted, which leaves the desk as it
// was. From the flatten on it is one step: an interrupt before land-create puts
// the merge back; once land-create runs, the step ends as it would have, the
// card's line said or the merge put back, and land stops with 130 after it. With TAG, the
// card is a release's: its pick also tags the landed commit and pushes the tag.
export const landAsk = (dir: string, tag?: string) =>
  Effect.gen(function* () {
    const root = yield* descRoot(dir);
    const gd = yield* must(["-C", root, "rev-parse", "--absolute-git-dir"]);
    const common = yield* must(["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (gd === common) {
      return yield* stop(`${root} is the repo's main checkout: land a desk's own worktree`);
    }
    const branch = yield* gitOut(["-C", root, "symbolic-ref", "--quiet", "--short", "HEAD"], { quiet: true });
    if (!branch.ok) {
      return yield* stop(`${root} is on no branch: land a desk's branch`);
    }
    const trunk = yield* trunkOf(root);
    if (branch.out === trunk) {
      return yield* stop(`${root} is on ${trunk} itself: land a desk's branch`);
    }
    // The repo's policy, as its main checkout has it: a desk's edit to the file on its branch
    // does not change what lands it.
    const read = yield* profile((yield* mainCheckout(root)) ?? "");
    if ("why" in read) {
      return yield* stop(
        `one land card cannot land this repo: ${read.why}; land it as before, with bercail land ${root}`,
      );
    }
    const trail = read.profile === "trail";
    // The desk's last handoff record's issue.
    const named = or(field(yield* handoffFor(root), "issue"), false);
    const issue = named === false || named === undefined ? "" : captured(jqRaw(named));
    if (trail && !/^trail:[1-9][0-9]{0,8}$/.test(issue)) {
      return yield* stop(`${root} has no trail job in its handoff record: a land card merges the trail it lands`);
    }
    if (!trail && (issue === "" || issue.startsWith("trail:"))) {
      return yield* stop(`${root} has no beads issue in its handoff record: a land card closes the job it lands`);
    }
    const listed = yield* git(["-C", root, "ls-remote", "origin", `refs/heads/${trunk}`]);
    if (listed.exitCode !== 0) {
      return yield* stop(`could not read ${trunk} on origin; nothing was asked`);
    }
    const remote = awkFirst(listed.stdout, `refs/heads/${trunk}`);
    const state = yield* descState(root);
    if ("error" in state || state.state.fails.length > 0) {
      if ("error" in state && state.error !== "") {
        yield* Console.error(`bercail describe: ${state.error}`);
      }
      return yield* stop(
        `the description of ${root} does not check out (bercail describe check ${root}): the desk runs /validate`,
      );
    }
    // A desk that merged the trunk into its branch: the trunk takes one commit, never a merge,
    // so the merge's exact tree lands as one commit on the trunk's tip. On a trail, only where
    // the branch has nothing of its own; elsewhere the card commits the merge.
    const merging = yield* gitOk(["-C", root, "rev-parse", "--quiet", "--verify", "MERGE_HEAD"]);
    if (merging) {
      // grep -c . MERGE_HEAD: its lines that hold a character.
      const heads = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(`${gd}/MERGE_HEAD`)).pipe(
        Effect.map((text) => mapfile(text).filter((line) => line !== "").length),
        Effect.orElseSucceed(() => 0),
      );
      if (heads !== 1 || remote === "" || (yield* gitOut(["-C", root, "rev-parse", "MERGE_HEAD"])).out !== remote) {
        return yield* stop(
          `${root} is merging something other than ${trunk} on origin (${chars(remote, 12)}): the desk merges only ${trunk}'s tip, or ends the merge, and runs /validate again`,
        );
      }
      if ((yield* gitOut(["-C", root, "diff", "--name-only", "--diff-filter=U"])).out !== "") {
        return yield* stop(
          `${root} still has merge conflicts: the desk resolves and stages them, and runs /validate again`,
        );
      }
      const autostash = yield* FileSystem.FileSystem.use((fs) => fs.exists(`${gd}/MERGE_AUTOSTASH`)).pipe(
        Effect.orElseSucceed(() => false),
      );
      if (autostash) {
        return yield* stop(
          `${root}'s merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again`,
        );
      }
    }
    // A direct card must prove its parent before we touch a merge. The ledger
    // reads it again at creation, so flattening cannot silently change the pin.
    let stackProof: string | undefined;
    if (!trail) {
      const proof = yield* shepQuestion(["land-proof", root, issue, trunk, remote]);
      if (proof.code !== 0 || !/^[0-9a-f]{64}\n?$/.test(proof.stdout)) {
        return yield* stop("could not verify the stack; no land card was put up");
      }
      stackProof = captured(proof.stdout);
    }
    const flattens = merging && (!trail || (yield* gitOk(["-C", root, "merge-base", "--is-ancestor", "HEAD", remote])));
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const saved = flattens ? yield* flatten(root, gd, remote) : "";
        if (saved === undefined) {
          return yield* new Failed();
        }
        const undo = saved === "" ? Effect.void : Effect.asVoid(unflatten(root, gd, saved));
        // Until land-create runs, an interrupt puts the merge back.
        const ready = yield* restore(
          Effect.gen(function* () {
            if (saved !== "") {
              const stamped = yield* stamp(root);
              if ("error" in stamped) {
                return { stamp: stamped.error } as const;
              }
            }
            const head = yield* must(["-C", root, "rev-parse", "HEAD"]);
            return { head, title: titleOf(yield* descriptionBytes(root)) } as const;
          }),
        ).pipe(Effect.onError(() => undo));
        if ("stamp" in ready) {
          if (ready.stamp !== "") {
            yield* Console.error(`bercail describe: ${ready.stamp}`);
          }
          yield* undo;
          return yield* stop(
            `could not stamp the description on ${trunk}'s tip in ${root}; its merge is as it was, and nothing was asked`,
          );
        }
        // A trail's shapes are the ledger's to check, against the branch on origin and its cards.
        if (!trail && (remote === "" || ready.head !== remote)) {
          yield* undo;
          return yield* stop(
            `HEAD in ${root} is ${chars(ready.head, 12)}, not ${trunk} on origin (${chars(remote, 12)}): the desk brings its staged change onto ${trunk}'s tip and runs /validate again, so the tree the person reviews is the tree that lands`,
          );
        }
        const ns = yield* Clock.currentTimeNanos;
        const request = compact({
          requestId: `land-ask-${issue}-${ns}-${process.pid}`,
          prompt: tag === undefined ? `Land: ${ready.title}` : `Land and tag ${tag}: ${ready.title}`,
          origin: { event: `land-ask:${issue}`, session: "shep", entry: null },
          worktree: root,
          issue,
          ...(stackProof === undefined ? null : { stackProof }),
          ...(tag === undefined ? null : { tag }),
        });
        const created = yield* shepQuestion(["land-create"], { stdin: `${request}\n` });
        if (created.code !== 0) {
          let said = "no land card was put up (the ledger's reason is above)";
          if (saved !== "") {
            yield* undo;
            said += "; the desk's merge is as it was";
          }
          return yield* stop(said);
        }
        if (saved !== "") {
          yield* FileSystem.FileSystem.use((fs) => fs.remove(saved, { recursive: true })).pipe(Effect.ignore);
        }
        const card = yield* jsonOf(captured(created.stdout));
        const flat =
          (saved === "" ? "" : ` The desk's merge of ${trunk} lands as one commit with its exact tree.`) +
          (tag === undefined ? "" : ` Once it lands, it tags that commit ${tag} and pushes the tag.`);
        const token = `${interp(field(card, "id"))}@${interp(field(card, "revision"))}`;
        const options = field(card, "options");
        const review = field(field(card, "land"), "review");
        const stakes = field(review, "highStakes");
        const line =
          `${token} is up on the Decisions panel: ${Array.isArray(options) ? options.map((o) => interp(o)).join(" or ") : ""}.${flat} ` +
          (truthy(field(review, "required"))
            ? `It needs the person's LGTM: it touches ${Array.isArray(stakes) ? stakes.map((s) => interp(s)).join(", ") : ""}.`
            : "No LGTM needed.") +
          " Its pick runs the rest, and the result comes to you as one land event.\n";
        yield* say(line);
      }),
    );
  });

// awk -v ref=REF '$2 == ref { print $1 }' on git ls-remote's TEXT, as $(...) keeps it.
const awkFirst = (text: string, ref: string) =>
  captured(
    text
      .split("\n")
      .map((line) => line.split(/[ \t]+/).filter((word) => word !== ""))
      .filter((words) => words[1] === ref)
      .map((words) => `${words[0] ?? ""}\n`)
      .join(""),
  );

class OpenFailed extends Schema.TaggedError<OpenFailed>()("OpenFailed", { message: Schema.String }) {}

// FILE open as a shell's > (w) or >> (a) opens it, for a child's output, until the scope closes.
const openFd = (file: string, flag: "w" | "a", mode = 0o666) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => openSync(file, flag, mode),
      catch: (cause) => new OpenFailed({ message: `cannot open ${file}: ${messageOf(cause)}` }),
    }),
    (fd) => Effect.sync(() => closeSync(fd)),
  );

// A stop: the chain's outcome and why, its one result.
class Stop {
  readonly _tag = "Stop";
  readonly outcome: string;
  readonly why: string;
  constructor(outcome: string, why = "") {
    this.outcome = outcome;
    this.why = why;
  }
}
const halt = (outcome: string, why = "") => Effect.fail(new Stop(outcome, why));

// The worker's state once it claimed its card.
interface Landing {
  readonly token: string;
  readonly log: string;
  commit: string;
  landed: boolean;
  // What landed it, for a stop after: the trunk push, or a trail card's merge.
  after: string;
  // The git backend its profile lands on: gh, or entire for a trail card.
  backend: string;
  trusted: string;
  // The card's tag, once the chain made it and origin holds it.
  tagged: string;
  readonly warnings: Array<string>;
  // The process group landExec runs, while it runs.
  child: number | undefined;
}

type Chain = Landing & { readonly logFd: number };

// A line in the chain's log, as printf ... >>"$LAND_LOG".
const logLine = (chain: Landing, text: string) =>
  FileSystem.FileSystem.use((fs) => fs.writeFile(chain.log, new TextEncoder().encode(text), { flag: "a" })).pipe(
    Effect.ignore,
  );

// The ledger's step the chain starts now, and what it says.
const landStep = (chain: Chain, name: string, detail?: string) =>
  Effect.gen(function* () {
    yield* logLine(chain, `${yield* isoNow} ${name} ${detail ?? ""}\n`);
    const ran = yield* shepQuestion(["land-step", chain.token, name, ...(detail === undefined ? [] : [detail])]);
    const read = ran.code === 0 ? yield* jsonOf(captured(ran.stdout)) : undefined;
    if (field(read, "accepted") !== true) {
      return yield* halt("unknown", `the ledger refused its ${name} step`);
    }
  });

// timeout(1) owns the deadline. As in bash, the push group
// inherits the trunk lock in case only the worker gets SIGKILL.
const landExec = (
  chain: Chain,
  limit: number,
  command: string,
  args: ReadonlyArray<string>,
  options?: { readonly cwd?: string; readonly lockFd?: number },
) =>
  Effect.gen(function* () {
    const env = yield* childEnv;
    return yield* (yield* Proc)
      .run("timeout", ["-k", "10", String(limit), command, ...args], {
        cwd: options?.cwd,
        env: command === "bd" ? bdChildEnv(env) : env,
        killGroup: true,
        inheritFd: options?.lockFd,
        keepOutputOnSignal: true,
        stdoutFd: chain.logFd,
        stderrFd: chain.logFd,
        started: (pid) => {
          chain.child = pid;
        },
      })
      .pipe(
        Effect.map((read) => read.exitCode),
        // timeout(1)'s status for a command it could not run.
        Effect.orElseSucceed(() => 127),
        Effect.ensuring(
          Effect.sync(() => {
            chain.child = undefined;
          }),
        ),
      );
  });

// Every pinned fact read again (land-check), and the git backend still the
// one land ask required. ARGS: the chain's commit, then --landed. Why not, or "" when fresh.
const fresh = (chain: Chain, wt: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    // git_backend 2>/dev/null: its warnings go nowhere.
    const found = yield* Console.consoleWith((current) => {
      const quiet = Object.assign({}, current, { error: () => undefined });
      return gitBackend(wt).pipe(Effect.provideService(Console.Console, quiet));
    });
    const backend = found === 130 ? "unknown" : found;
    if (backend !== chain.backend) {
      return { why: `the git backend is now ${backend}, not ${chain.backend}` };
    }
    const ran = yield* shepQuestion(["land-check", chain.token, ...args]);
    if (ran.code !== 0) {
      return { why: "the check could not run" };
    }
    const read = yield* jsonOf(captured(ran.stdout));
    if (field(read, "status") === "fresh") {
      return undefined;
    }
    // jq -r '.reasons | join(", ")'; jq's error prints nothing.
    const reasons = field(read, "reasons");
    return {
      why:
        Array.isArray(reasons) && reasons.every((r) => r === null || typeof r !== "object")
          ? reasons.map((r) => (r === null ? "" : interp(r))).join(", ")
          : "",
    };
  });

// The guard's own decision on COMMAND as Shep, run as BIN guard decide from
// CWD, and the facts it pins: it must say EXPECTED (or one of them) and pin exactly WANT;
// with no WANT, its decision alone, for a push the guard pins no facts of. Why not, or "".
const decide = (
  chain: Chain,
  bin: string,
  command: string,
  expected: string | ReadonlyArray<string>,
  want: Schema.Json | undefined,
  cwd: string,
) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Proc)
      .run(bin, ["guard", "decide"], {
        env: yield* childEnv,
        stdin: Buffer.from(`${compact({ command, cwd })}\n`),
        stderrFd: chain.logFd,
        keepOutputOnSignal: true,
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })));
    if (ran.exitCode !== 0) {
      return "the guard could not decide on it";
    }
    const out = yield* jsonOf(captured(ran.stdout));
    const action = field(out, "action");
    if (action === undefined) {
      return "";
    }
    const allowed = typeof expected === "string" ? [expected] : expected;
    if (!allowed.some((one) => jqEqual(action, one))) {
      const reason = field(out, "reason");
      // + on a string and anything else is jq's error, which prints nothing.
      if (truthy(reason) && typeof reason !== "string") {
        return "";
      }
      return `the guard says ${interp(action)}, not ${allowed.join(" or ")}${truthy(reason) ? `: ${interp(reason)}` : ""}`;
    }
    const facts = field(out, "facts");
    if (want !== undefined && (facts === undefined || !jqEqual(facts, want))) {
      return `the guard pins it to other facts: ${interp(or(facts, field(out, "why") ?? null))}`;
    }
    return undefined;
  });

// realpath of DIR's git dir, as $(realpath "$(git -C DIR rev-parse --absolute-git-dir)").
const realGitDir = (dir: string) =>
  Effect.gen(function* () {
    const gd = yield* gitOut(["-C", dir, "rev-parse", "--absolute-git-dir"]);
    return gd.out === ""
      ? ""
      : yield* FileSystem.FileSystem.use((fs) => fs.realPath(gd.out)).pipe(Effect.orElseSucceed(() => ""));
  });

// The facts the guard pins a push of SHA to REF from DIR to.
const pushFacts = (dir: string, url: string, sha: string, ref: string) =>
  Effect.map(realGitDir(dir), (gitDir): Schema.Json => ({
    kind: "push",
    dir,
    gitDir,
    url,
    refspecs: [`${sha}:${ref}`],
  }));

// The facts the guard pins a delete of REF at SHA from DIR to.
const deleteFacts = (dir: string, url: string, ref: string, old: string) =>
  Effect.map(realGitDir(dir), (gitDir): Schema.Json => ({
    kind: "push",
    dir,
    gitDir,
    url,
    refspecs: [],
    deletes: [{ ref, old }],
  }));

// REF's commit on the remote at URL, or nothing; ok when git read it,
// within its minute. git's errors on stderr.
const remoteRef = (dir: string, url: string, ref: string) =>
  Effect.map(git(["-C", dir, "ls-remote", "--end-of-options", url, ref], { timeout: 60_000 }), (ran) => ({
    ok: ran.exitCode === 0,
    out: awkFirst(ran.stdout, ref),
  }));

// Why a release's TAG cannot be made in MAIN's repo and pushed to URL, or undefined: a ref of
// its name in the repo (a symbolic one included) or on the remote, or one that cannot be read.
const tagTaken = (main: string, url: string, tag: string) =>
  Effect.gen(function* () {
    const ref = `refs/tags/${tag}`;
    // show-ref --exists: 0 when the ref is there, dangling or not; 2 when it is not.
    const local = yield* git(["-C", main, "show-ref", "--exists", ref], { quiet: true });
    if (local.exitCode !== 2) {
      return { why: local.exitCode === 0 ? `${ref} is already in ${main}` : `could not read ${ref} in ${main}` };
    }
    const remote = yield* remoteRef(main, url, ref);
    if (!remote.ok) {
      return { why: `could not read ${url}` };
    }
    return remote.out === "" ? undefined : { why: `${ref} is already on ${url}` };
  });

// The release's annotated TAG of the landed commit SHA, made in MAIN as the guard's release tag
// card makes it, on the guard's decision and facts; then the tag object pushed to URL with no
// force, on the guard's decision and the card's facts read again: the guard pins no tag push.
// The commit has landed: what does not hold is a warning, and the job stays open for Shep,
// with the release card for a tag made but not pushed.
const releaseTag = (chain: Chain, wt: string, bin: string, main: string, url: string, sha: string, tag: string) =>
  Effect.gen(function* () {
    const ref = `refs/tags/${tag}`;
    const miss = (why: string) => Effect.sync(() => chain.warnings.push(`its tag ${tag} was not pushed: ${why}`));
    // Once made, the tag stays in the main checkout, for Shep's release card.
    const unpushed = (why: string) =>
      Effect.sync(() => chain.warnings.push(`its tag ${tag} was made in ${main} but not pushed: ${why}`));
    const gitDir = yield* realGitDir(main);
    const made = yield* decide(
      chain,
      bin,
      `git -C ${main} tag -a ${tag} -m ${tag} ${sha}`,
      ["ask", "allow"],
      {
        kind: "command",
        dir: main,
        argv: ["git", "--no-replace-objects", "tag", "-a", tag, "-m", tag, sha],
        tag: `It makes the annotated tag ${ref} of commit ${sha} in the repo whose git dir is ${gitDir}, and pushes nothing.`,
      },
      main,
    );
    if (made !== undefined) {
      return yield* miss(`the tag: ${made}`);
    }
    const tagged = yield* landExec(chain, 60, "git", [
      "-C",
      main,
      "--no-replace-objects",
      "tag",
      "-a",
      tag,
      "-m",
      tag,
      sha,
    ]);
    if (tagged !== 0) {
      return yield* miss(`git tag exited ${tagged}`);
    }
    // The tag object, read with no replace refs: annotated, and of the landed commit.
    const object = (yield* gitOut(["-C", main, "rev-parse", "--verify", "--end-of-options", ref], { quiet: true })).out;
    const read = (...args: ReadonlyArray<string>) =>
      Effect.map(gitOut(["-C", main, "--no-replace-objects", ...args], { quiet: true }), (r) => r.out);
    if (
      !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(object) ||
      (yield* read("cat-file", "-t", object)) !== "tag" ||
      (yield* read("rev-parse", "--verify", `${object}^{commit}`)) !== sha
    ) {
      return yield* unpushed(`${ref} is not an annotated tag of ${chars(sha, 12)}`);
    }
    const before = yield* remoteRef(main, url, ref);
    if (!before.ok || before.out !== "") {
      return yield* unpushed(before.ok ? `${ref} is already on ${url}` : `could not read ${url}`);
    }
    const stale = yield* fresh(chain, wt, sha, "--landed");
    if (stale !== undefined) {
      return yield* unpushed(stale.why);
    }
    const push = yield* decide(
      chain,
      bin,
      `git -C ${main} push origin ${object}^{tag}:${ref}`,
      ["ask", "allow"],
      undefined,
      main,
    );
    if (push !== undefined) {
      return yield* unpushed(`the push: ${push}`);
    }
    const pushed = yield* landExec(chain, 300, "git", [
      "-C",
      main,
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      url,
      `${object}^{tag}:${ref}`,
    ]);
    if (pushed !== 0) {
      return yield* unpushed(`the push exited ${pushed}`);
    }
    const after = yield* remoteRef(main, url, ref);
    if (after.out !== object) {
      return yield* unpushed(`the push exited 0, but ${ref} reads ${chars(after.out, 12) || "nothing"} on ${url}`);
    }
    chain.tagged = tag;
  });

// As bercail policy trust writes it: MAIN's policy file FILE trusted at HASH, written whole into
// the trust registry (a temp file beside it, then a rename). Its errors in the log.
const trustHash = (chain: Chain, main: string, file: string, hash: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Paths;
    const dir = `${(yield* variable("XDG_STATE_HOME")) ?? `${paths.home}/.local/state`}/bercail`;
    const trust = `${dir}/policy-trust.json`;
    yield* fs.makeDirectory(dir, { recursive: true });
    const text = (yield* fs.exists(trust)) ? yield* fs.readFileString(trust) : "";
    const all = yield* jsonOf(text || "{}");
    // jq's .[$m] = …: null becomes an object; anything else but an object is its error.
    if (all === undefined || (all !== null && !isJsonObject(all))) {
      yield* logLine(chain, `bercail: ${trust} holds no JSON object\n`);
      return false;
    }
    const next = Object.fromEntries(Object.entries(all ?? {}));
    next[main] = { file, sha256: hash, trusted_at: yield* isoNow };
    yield* writeWhole(dir, "policy-trust.json.", trust, `${JSON.stringify(next, null, 2)}\n`);
    return true;
  }).pipe(
    Effect.catch((error) =>
      logLine(chain, `bercail: cannot write policy trust: ${error.message}\n`).pipe(Effect.as(false)),
    ),
  );

// Read the pinned facts by name. A line break cannot shift a field into the next one,
// and a damaged card with no workflows cannot pass the gate with zero successes.
const cardTarget = {
  worktree: Schema.NonEmptyString,
  branch: Schema.NonEmptyString,
  head: Schema.NonEmptyString,
  stagedTree: Schema.NonEmptyString,
  base: Schema.NonEmptyString,
  baseRef: Schema.NonEmptyString,
  issue: Schema.NonEmptyString,
  desk: Schema.NullOr(Schema.String),
};
const cardOf = Schema.decodeUnknownOption(
  Schema.Struct({
    target: Schema.Struct(cardTarget),
    land: Schema.Struct({
      url: Schema.NonEmptyString,
      github: Schema.NonEmptyString,
      ciRef: Schema.NonEmptyString,
      reviewer: Schema.NullOr(Schema.String),
      bercail: Schema.NonEmptyString,
      policyTrust: Schema.NullOr(Schema.String),
      description: Schema.Struct({ message: Schema.NonEmptyString }),
      requiredCi: Schema.NonEmptyArray(Schema.Struct({ path: Schema.NonEmptyString, id: Schema.Int })),
      tag: Schema.optional(Schema.String.check(Schema.isPattern(RELEASE_TAG))),
    }),
  }),
);
// A trail card's: the merge under way it finishes, and its trail, change and gates.
const Gate = Schema.Struct({ key: Schema.String, type: Schema.String, definition: Schema.NullOr(Schema.String) });
const TrailCard = Schema.Struct({
  target: Schema.Struct({ ...cardTarget, mergeHead: Schema.optional(Schema.NonEmptyString) }),
  land: Schema.Struct({
    url: Schema.NonEmptyString,
    reviewer: Schema.NullOr(Schema.String),
    bercail: Schema.NonEmptyString,
    description: Schema.Struct({ message: Schema.NonEmptyString }),
    policy: Schema.Struct({ file: Schema.String, trusted: Schema.Boolean }),
    trail: Schema.Struct({
      id: Schema.NonEmptyString,
      trailId: Schema.NonEmptyString,
      change: Schema.NullOr(Schema.NonEmptyString),
      gates: Schema.NullOr(Schema.Array(Gate)),
    }),
  }),
});
const trailCardOf = Schema.decodeUnknownOption(TrailCard);

const changed = (why: { why: string } | undefined) => (why === undefined ? Effect.void : halt("changed", why.why));

// The main checkout's policy file and its trust as the card pinned them, a policy that still
// lands a trail, and the entire backend: read on this machine alone, with no remote read.
const trailPolicyHolds = (main: string, pinned: { readonly file: string; readonly trusted: boolean }) =>
  Effect.gen(function* () {
    const read = yield* Console.consoleWith((current) => {
      const quiet = Object.assign({}, current, { error: () => undefined });
      return Effect.all([policyJson(main), gitBackend(main)]).pipe(Effect.provideService(Console.Console, quiet));
    });
    const [policy, backend] = read;
    if ("error" in policy) {
      return { why: "the policy cannot be read" };
    }
    const { sha256: file, trusted, policy: values } = policy.json;
    if (file !== pinned.file || trusted !== pinned.trusted) {
      return { why: "policy changed" };
    }
    if (values.integrate !== "pr" || (values.push !== "branch" && values.push !== "main")) {
      return { why: "policy changed: it no longer lands a trail" };
    }
    if (backend !== "entire") {
      return { why: `the git backend is now ${backend === 130 ? "unknown" : backend}, not entire` };
    }
    return undefined;
  });

// The check, then the commit of the pinned tree on HEAD, and MERGE_HEAD when it finishes a
// merge, read back before anything is pushed. The commit, and the main checkout the pushes
// run from.
const checkAndCommit = (
  chain: Chain,
  dir: string,
  pinned: {
    readonly wt: string;
    readonly head: string;
    readonly mergeHead?: string;
    readonly tree: string;
    readonly bin: string;
    readonly reviewer: string;
    readonly message: string;
  },
) =>
  Effect.gen(function* () {
    const { wt, head, mergeHead, tree, bin, reviewer } = pinned;
    yield* landStep(chain, "check");
    yield* changed(yield* fresh(chain, wt));
    // The pushes run from the main checkout, which shares the worktree's objects: the guard
    // decides them on the repo's policy there, not on a desk's edit to it.
    const main = yield* mainCheckout(wt);
    if (!main) {
      return yield* halt("unknown", "could not read the repo's main checkout");
    }

    const on = mergeHead === undefined ? "" : ` and ${chars(mergeHead, 12)}`;
    yield* landStep(chain, "commit", `tree ${chars(tree, 12)} on ${chars(head, 12)}${on}`);
    const msg = `${dir}/${chain.token.replace("@", "-")}.message`;
    const printed = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* openFd(msg, "w");
        return yield* (yield* Proc).run(
          bin,
          ["describe", "commit", ...(reviewer === "" ? [] : ["--reviewed-by", reviewer]), wt],
          { env: yield* childEnv, stdoutFd: file, stderrFd: chain.logFd, keepOutputOnSignal: true },
        );
      }),
    ).pipe(
      Effect.map((ran) => ran.exitCode === 0),
      Effect.orElseSucceed(() => false),
    );
    if (!printed) {
      return yield* halt("changed", "its description no longer prints a commit text");
    }
    const text = yield* FileSystem.FileSystem.use((fs) => fs.readFile(msg)).pipe(
      Effect.map((bytes) => Buffer.from(bytes)),
      Effect.orElseSucceed(() => Buffer.alloc(0)),
    );
    if (sha256(text) !== pinned.message) {
      return yield* halt("changed", "its commit text changed");
    }
    yield* changed(yield* fresh(chain, wt));
    const index = yield* gitOut(["-C", wt, "write-tree"]);
    if (!index.ok || index.out !== tree) {
      return yield* halt("changed", "the index is not the pinned tree");
    }
    const committed = yield* landExec(chain, 600, "git", ["-C", wt, "commit", "-q", "--cleanup=verbatim", "-F", msg]);
    if (committed !== 0) {
      if ((yield* gitOut(["-C", wt, "rev-parse", "HEAD"])).out !== head) {
        return yield* halt("unknown", `git commit exited ${committed} after HEAD moved`);
      }
      if (committed === 124 || committed > 128) {
        return yield* halt("unknown", "git commit was killed or ran out of time");
      }
      return yield* halt(
        "refused",
        `git commit exited ${committed}, and nothing was committed (a hook may have refused it; see the log)`,
      );
    }
    const sha = yield* must(["-C", wt, "rev-parse", "HEAD"]);
    chain.commit = sha;
    // What git wrote, read back: a hook that changed it changed what the person picked.
    const readback = yield* git(["-C", wt, "--no-replace-objects", "cat-file", "commit", sha], {
      stdoutEncoding: "latin1",
    });
    if (readback.exitCode !== 0) {
      return yield* halt("unknown", `could not read back the commit ${chars(sha, 12)}, so nothing was pushed`);
    }
    const object = readback.stdout;
    const end = object.indexOf("\n\n");
    const header = captured(
      (end < 0 ? object : object.slice(0, end + 1))
        .split("\n")
        .filter((line) => line.startsWith("tree ") || line.startsWith("parent "))
        .map((line) => `${line}\n`)
        .join(""),
    );
    const body = end < 0 ? "" : object.slice(end + 2);
    const parents = mergeHead === undefined ? "" : `\nparent ${mergeHead}`;
    if (header !== `tree ${tree}\nparent ${head}${parents}` || body !== text.toString("latin1")) {
      return yield* halt(
        "unknown",
        `the commit ${chars(sha, 12)} is not the pinned tree, parent and text: a hook changed it, so nothing was pushed`,
      );
    }
    return { sha, main };
  });

// The desk's cleanup, once its commit landed: every pinned fact read again, and the guard's
// ask on exactly the cleanup the card named (FACTS). What did not hold is a warning.
const cleanupDesk = (chain: Chain, wt: string, sha: string, bin: string, desk: string | null, facts: Schema.Json) =>
  Effect.gen(function* () {
    const stale = yield* fresh(chain, wt, sha, "--landed");
    const cleanup =
      stale === undefined ? yield* decide(chain, bin, `bercail cleanup ${wt}`, "ask", facts, "/") : stale.why;
    if (cleanup !== undefined) {
      chain.warnings.push(`the desk and its worktree stay: ${cleanup}`);
    } else if ((yield* landExec(chain, 600, bin, ["cleanup", wt])) !== 0) {
      chain.warnings.push(
        `bercail cleanup of ${wt} did not finish (its log says why), so the desk ${desk} or its worktree may stay`,
      );
    }
  });

// The main checkout fast-forwarded to TIP, the trunk's commit that holds the landing, when it
// is on the trunk, clean, and behind it. What did not hold is a warning.
const syncMain = (chain: Chain, main: string, trunk: string, tip: string) =>
  Effect.gen(function* () {
    // $(git status ... 2>&1): both streams, read only when the branch is the trunk.
    const changes = Effect.map(
      git(["-C", main, "status", "--porcelain", "--untracked-files=no"], { quiet: true }),
      (ran) => captured(ran.stdout + ran.stderr),
    );
    if (
      (yield* gitOut(["-C", main, "symbolic-ref", "--quiet", "HEAD"], { quiet: true })).out !== `refs/heads/${trunk}`
    ) {
      chain.warnings.push(`the main checkout ${main} is not on ${trunk}, so it was not fast-forwarded`);
    } else if ((yield* changes) !== "") {
      chain.warnings.push(`the main checkout ${main} has changes, so it was not fast-forwarded`);
    } else if (!(yield* gitOk(["-C", main, "merge-base", "--is-ancestor", "HEAD", tip], { quiet: true }))) {
      chain.warnings.push(`the main checkout ${main} has commits ${trunk} does not, so it was not fast-forwarded`);
    } else if ((yield* landExec(chain, 120, "git", ["-C", main, "merge", "--ff-only", "-q", tip])) !== 0) {
      chain.warnings.push(`git merge --ff-only in ${main} failed, so it was not fast-forwarded`);
    }
  });

// COMMIT's tree and parents as its object names them, which replace refs and grafts cannot
// fake; none when it cannot be read.
const headersOf = (dir: string, commit: string) =>
  Effect.map(git(["-C", dir, "--no-replace-objects", "cat-file", "commit", commit], { quiet: true }), (ran) => {
    const lines = ran.exitCode !== 0 ? [] : ran.stdout.slice(0, Math.max(0, ran.stdout.indexOf("\n\n"))).split("\n");
    const named = (key: string) => lines.filter((line) => line.startsWith(key)).map((line) => line.slice(key.length));
    return { tree: named("tree ")[0] ?? "", parents: named("parent ") };
  });

// A JSON value's text, or "".
const textAt = (value: unknown, key: string) => {
  const found = at(value, key);
  return typeof found === "string" ? found : "";
};
// A trail's changes as entire trail show lists them, and one by its <repo>/<n>.
const listAt = (value: unknown, key: string): ReadonlyArray<Schema.Json> => {
  const list = at(value, key);
  return Array.isArray(list) ? (list as ReadonlyArray<Schema.Json>) : [];
};
const changesOf = (trail: Schema.Json) => listAt(trail, "changes");
const nameOf = (c: unknown) => {
  const n = at(c, "number");
  return `${textAt(c, "repository")}/${typeof n === "number" ? n : ""}`;
};
const changeNamed = (trail: Schema.Json, change: string) => changesOf(trail).find((c) => nameOf(c) === change);
// A change's blocking gates as the card pins them, each as its JSON, sorted.
const blocking = (c: unknown) => {
  return listAt(at(c, "mergeability"), "gates")
    .filter((g) => at(g, "blocking") === true)
    .map((g) => ({
      gate: g,
      key: compact({
        key: at(g, "gate_key") ?? null,
        type: at(g, "gate_type") ?? null,
        definition: at(g, "gate_definition_id") ?? null,
      }),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
};
const isCi = (type: unknown) => type === "plugin" || type === "checks";

// One read of the trail's gates on the chain's commit SHA, as the card pinned the trail, its
// change, branch and base. green: every blocking gate passed at SHA, or skipped as disabled,
// a CI gate among the passed, no conflict, mergeable. wait: Entire has no answer at SHA yet.
// Otherwise the outcome it stops at. GATES is the pinned set, JSON by JSON; a new link's is
// pinned by the first read that has one.
type GateRead =
  | { readonly state: "green" }
  | { readonly state: "wait"; readonly why: string }
  | { readonly state: "stop"; readonly outcome: string; readonly why: string };
const green: GateRead = { state: "green" };
const waitFor = (why: string): GateRead => ({ state: "wait", why });
const stopAt = (outcome: string, why: string): GateRead => ({ state: "stop", outcome, why });
const disabled = (g: unknown) => at(g, "status") === "skipped" && at(g, "state") === "disabled";
const readGates = (
  w: {
    readonly main: string;
    readonly url: string;
    readonly n: string;
    readonly trailId: string;
    readonly change: string;
    readonly branch: string;
    readonly trunk: string;
    readonly base: string;
    readonly sha: string;
  },
  pinned: { gates: ReadonlyArray<string> | null; names?: string },
) =>
  Effect.gen(function* () {
    const shown = yield* entire(w.main, ["trail", "show", w.n, "--json"]).pipe(Effect.option);
    if (Option.isNone(shown)) {
      return waitFor(`entire trail show ${w.n} could not be read`);
    }
    const trail = shown.value;
    if (textAt(trail, "id") !== w.trailId || textAt(trail, "status") !== "open") {
      return stopAt("changed", `trail:${w.n} is no longer the pinned open trail`);
    }
    const c = changeNamed(trail, w.change);
    if (c === undefined || textAt(c, "status") !== "open") {
      return stopAt("changed", `${w.change} is ${c === undefined ? "gone" : textAt(c, "status")}, not open`);
    }
    if (textAt(c, "branch") !== w.branch || textAt(c, "base") !== w.trunk) {
      return stopAt("changed", `${w.change} is now ${textAt(c, "branch")} into ${textAt(c, "base")}`);
    }
    if (at(at(c, "autoMerge"), "enabled") === true) {
      return stopAt("changed", `${w.change} has auto-merge on`);
    }
    const trunkNow = yield* remoteRef(w.main, w.url, `refs/heads/${w.trunk}`);
    const branchNow = yield* remoteRef(w.main, w.url, `refs/heads/${w.branch}`);
    if (!trunkNow.ok || !branchNow.ok) {
      return waitFor(`${w.url} could not be read`);
    }
    if (trunkNow.out !== w.base) {
      return stopAt("behind", `${w.trunk} is now ${chars(trunkNow.out, 12)} on the remote, not ${chars(w.base, 12)}`);
    }
    if (branchNow.out !== w.sha) {
      return stopAt("changed", `${w.branch} is now ${chars(branchNow.out, 12)} on the remote, not ${chars(w.sha, 12)}`);
    }
    const m = at(c, "mergeability");
    if (m === undefined || m === null || textAt(m, "head_sha") !== w.sha) {
      return waitFor(`Entire shows no merge state for ${w.change} at ${chars(w.sha, 12)} yet`);
    }
    const gates = blocking(c);
    const keys = gates.map((g) => g.key);
    if (pinned.gates === null) {
      if (!gates.length) {
        return waitFor(`Entire shows no gates for ${w.change} yet`);
      }
      if (!gates.some((g) => isCi(at(g.gate, "gate_type")))) {
        return stopAt("refused", `Entire gives ${w.change} no blocking CI gate, a plugin or checks gate`);
      }
      pinned.gates = keys;
      pinned.names = gates.map((g) => `${textAt(g.gate, "gate_key")} (${textAt(g.gate, "gate_type")})`).join(", ");
    } else if (compact(keys) !== compact(pinned.gates)) {
      return stopAt(
        "changed",
        `${w.change}'s blocking gates are now ${gates.map((g) => textAt(g.gate, "gate_key")).join(", ")}`,
      );
    }
    const failed = gates.filter((g) => at(g.gate, "status") === "failed");
    if (failed.length) {
      return stopAt("ci-failed", `${failed.map((g) => textAt(g.gate, "gate_key")).join(", ")} failed on ${w.change}`);
    }
    const conflict = at(m, "conflict_status");
    if (typeof conflict === "string" && !["clean", "unknown", "pending"].includes(conflict)) {
      return stopAt("behind", `${w.change} conflicts with ${w.trunk} (${conflict})`);
    }
    const passed = (g: unknown) => at(g, "status") === "passed" && at(g, "evaluated_at_sha") === w.sha;
    const waiting = gates.filter((g) => !passed(g.gate) && !disabled(g.gate));
    if (waiting.length) {
      const why = waiting.map((g) => {
        const at_ = textAt(g.gate, "evaluated_at_sha");
        return `${textAt(g.gate, "gate_key")} ${at_ && at_ !== w.sha ? `was evaluated at ${chars(at_, 12)}` : `is ${textAt(g.gate, "status") || "not evaluated"}`}`;
      });
      return waitFor(`${why.join(", ")}, not passed at ${chars(w.sha, 12)}`);
    }
    if (!gates.some((g) => isCi(at(g.gate, "gate_type")) && passed(g.gate))) {
      return stopAt(
        "refused",
        `${w.change}'s only CI gates are skipped as disabled, so nothing checked ${chars(w.sha, 12)}`,
      );
    }
    if (conflict !== "clean" || at(m, "mergeable") !== true) {
      return waitFor(`Entire does not show ${w.change} clean and mergeable yet`);
    }
    return green;
  });

// A trail card's chain after the commit: push the desk's branch, link it to its trail when it
// is not yet, wait for the trail's blocking gates on that commit, merge it with bercail job
// merge, then clean up the desk and sync the main checkout. Landed once the trunk on the
// remote holds the commit and its change reads merged.
const trailChain = (chain: Chain, dir: string, card: typeof TrailCard.Type) =>
  Effect.gen(function* () {
    const { target, land } = card;
    const { worktree: wt, branch, head, base, baseRef: trunk, issue, desk, mergeHead } = target;
    const { url, bercail: bin } = land;
    const { trailId } = land.trail;
    const n = issue.slice("trail:".length);
    const short = unheaded(branch);
    chain.backend = "entire";
    chain.after = "merge";
    process.chdir("/");
    const { sha, main } = yield* checkAndCommit(chain, dir, {
      wt,
      head,
      mergeHead,
      tree: target.stagedTree,
      bin,
      reviewer: land.reviewer ?? "",
      message: land.description.message,
    });

    // The branch is pushed as it is: it is absent while HEAD is the trunk's tip, else at HEAD.
    yield* landStep(chain, "push", `${chars(sha, 12)} to ${short}`);
    yield* changed(yield* fresh(chain, wt, sha));
    const was = yield* remoteRef(wt, url, branch);
    if (!was.ok) {
      return yield* halt("push-failed", `could not read ${url}`);
    }
    const pushedAt = head === base && mergeHead === undefined ? "" : head;
    if (was.out !== pushedAt) {
      return yield* halt(
        "changed",
        `${short} on the remote is ${chars(was.out, 12) || "missing"}, not ${chars(pushedAt, 12) || "missing"} as pinned`,
      );
    }
    if (land.trail.change !== null) {
      const shown = yield* entire(main, ["trail", "show", n, "--json"]).pipe(Effect.option);
      const c = Option.isSome(shown) ? changeNamed(shown.value, land.trail.change) : undefined;
      if (c === undefined || at(at(c, "autoMerge"), "enabled") === true) {
        return yield* halt("changed", `${land.trail.change} is gone, unread, or has auto-merge on`);
      }
    }
    const branchPush = yield* decide(
      chain,
      bin,
      `git -C ${main} push origin ${sha}:${branch}`,
      "allow",
      yield* pushFacts(main, url, sha, branch),
      main,
    );
    if (branchPush !== undefined) {
      return yield* halt("refused", `the branch push: ${branchPush}`);
    }
    const pushed = yield* landExec(chain, 300, "git", [
      "-C",
      main,
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      url,
      `${sha}^{commit}:${branch}`,
    ]);
    if (pushed !== 0) {
      return yield* pushed === 124 || pushed > 128
        ? halt("unknown", "the branch push was killed or ran out of time")
        : halt("push-failed", `the push to ${short} exited ${pushed}`);
    }

    // A new link: auto-merge off, so only job merge merges it; read back to name its change.
    let change = land.trail.change ?? "";
    if (change !== "") {
      yield* landStep(chain, "link", `already linked as ${change}`);
    } else {
      yield* landStep(chain, "link", `${short} into ${trunk}`);
      const repo = yield* entire(main, ["repo", "view", "--json"]).pipe(Effect.option);
      const repoId = Option.isSome(repo) ? textAt(repo.value, "repoId") : "";
      const mine = (trail: Schema.Json) =>
        changesOf(trail).filter(
          (c) => repoId !== "" && at(c, "repositoryId") === repoId && textAt(c, "branch") === short,
        );
      const before = yield* entire(main, ["trail", "show", n, "--json"]).pipe(Effect.option);
      if (Option.isNone(before) || repoId === "") {
        return yield* halt("unknown", `could not read trail:${n} or this repo before its link`);
      }
      if (textAt(before.value, "id") !== trailId || textAt(before.value, "status") !== "open") {
        return yield* halt("changed", `trail:${n} is no longer the pinned open trail`);
      }
      if (mine(before.value).length) {
        return yield* halt(
          "changed",
          `${short} already has a change on trail:${n}: ${mine(before.value).map(nameOf).join(", ")}`,
        );
      }
      const argv = ["trail", "link", n, "--no-auto-merge", "--branch", short, "--base", trunk, "--json"];
      const linkWhy = yield* decide(
        chain,
        bin,
        `entire ${argv.join(" ")}`,
        "allow",
        { kind: "command", dir: main, argv: ["entire", ...argv] },
        main,
      );
      if (linkWhy !== undefined) {
        return yield* halt("refused", `the link: ${linkWhy}`);
      }
      const linked = yield* landExec(chain, 120, "entire", argv, { cwd: main });
      const after = yield* entire(main, ["trail", "show", n, "--json"]).pipe(Effect.option);
      const open = Option.isSome(after)
        ? mine(after.value).filter(
            (c) =>
              textAt(c, "status") === "open" &&
              textAt(c, "base") === trunk &&
              at(at(c, "autoMerge"), "enabled") !== true,
          )
        : [];
      if (linked !== 0 || open.length !== 1) {
        return yield* halt(
          "unknown",
          `entire trail link exited ${linked}, and trail:${n} shows ${open.length} open change${open.length === 1 ? "" : "s"} of ${short} into ${trunk} with auto-merge off`,
        );
      }
      change = nameOf(open[0]);
      yield* landStep(chain, "link", change);
    }

    const w = { main, url, n, trailId, change, branch: short, trunk, base, sha };
    const pinned: { gates: ReadonlyArray<string> | null; names?: string } = {
      gates:
        land.trail.gates?.map((g) => compact({ key: g.key, type: g.type, definition: g.definition })).sort() ?? null,
    };
    yield* landStep(chain, "gates", `waiting for ${change}'s blocking gates at ${chars(sha, 12)}`);
    const poll = interval((yield* variable("BERCAIL_LAND_POLL")) ?? "30");
    const limitText = (yield* variable("BERCAIL_LAND_TIMEOUT")) ?? "7200";
    if (poll === undefined || !/^(0|[1-9]\d*)$/.test(limitText)) {
      return yield* Effect.die(new Error("BERCAIL_LAND_POLL or BERCAIL_LAND_TIMEOUT is no number of seconds"));
    }
    const start = yield* seconds;
    let said = "";
    while (true) {
      const unpinned = pinned.gates === null;
      const read = yield* readGates(w, pinned);
      if (unpinned && pinned.gates !== null) {
        yield* landStep(chain, "gates", `pinned the blocking gates Entire gives: ${pinned.names ?? ""}`);
      }
      if (read.state === "stop") {
        return yield* halt(read.outcome, read.why);
      }
      if (read.state === "green") {
        break;
      }
      if (read.why !== said) {
        said = read.why;
        yield* landStep(chain, "gates", said);
      }
      if (!((yield* seconds) - start < Number(limitText))) {
        return yield* halt("ci-timeout", read.why);
      }
      yield* Effect.sleep(poll);
    }

    // Entire merges whatever head the change has: the reads just before are seconds old.
    yield* landStep(chain, "merge", `${change} into ${trunk}`);
    // The policy and backend the card pinned, read again: the guard's answer below speaks for them.
    yield* changed(yield* fresh(chain, wt, sha));
    const mergeWhy = yield* decide(
      chain,
      bin,
      `bercail job merge ${issue} --change ${change} --repo ${main}`,
      "ask",
      {
        kind: "trail merge",
        checkout: main,
        trailId,
        change,
        head: sha,
        base: trunk,
        stack: { beneath: [], base: trunk },
        job: issue,
      },
      "/",
    );
    if (mergeWhy !== undefined) {
      return yield* halt("refused", `the merge: ${mergeWhy}`);
    }
    const last = yield* readGates(w, pinned);
    if (last.state !== "green") {
      return yield* halt(
        last.state === "stop" ? last.outcome : "changed",
        `on the read right before the merge: ${last.why}`,
      );
    }
    // That read is the last one of the remote: the policy and backend, local, once more after it.
    yield* changed(yield* trailPolicyHolds(main, land.policy));
    const merged = yield* landExec(chain, 600, bin, ["job", "merge", issue, "--change", change, "--repo", main], {
      cwd: main,
    });
    const after = yield* entire(main, ["trail", "show", n, "--json"]).pipe(Effect.option);
    const c = Option.isSome(after) ? changeNamed(after.value, change) : undefined;
    const tip = yield* remoteRef(main, url, `refs/heads/${trunk}`);
    // As git fetch origin would record it, now that the remote said so: cleanup and sync read it.
    if (tip.out !== "") {
      yield* git(
        ["-C", main, "fetch", "--quiet", "--no-tags", url, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`],
        { quiet: true, stderrFd: chain.logFd, timeout: 120_000 },
      );
    }
    // Exactly the chain's commit, fast-forwarded, or a merge of it onto the pinned base with
    // its tree: a trunk that holds it under a newer head, or another tree, is something the
    // gates never read.
    const merge = tip.out === "" ? { tree: "", parents: [] } : yield* headersOf(main, tip.out);
    const exact =
      tip.out === sha || (compact(merge.parents) === compact([base, sha]) && merge.tree === target.stagedTree);
    if (textAt(c, "status") !== "merged" || !exact) {
      return yield* halt(
        "unknown",
        `bercail job merge exited ${merged}: ${change} reads ${textAt(c, "status") || "unread"} at ${chars(textAt(at(c, "mergeability"), "head_sha"), 12) || "no head"}, and ${trunk} on the remote is ${chars(tip.out, 12) || "unread"}, not the chain's ${chars(sha, 12)} nor its merge onto ${chars(base, 12)} with tree ${chars(target.stagedTree, 12)}`,
      );
    }
    chain.landed = true;
    const trail = Option.isSome(after) ? after.value : null;
    const others = changesOf(trail)
      .filter((o) => textAt(o, "status") === "open" && nameOf(o) !== change)
      .map(nameOf);
    if (others.length) {
      chain.warnings.push(`${issue} stays open for ${others.join(", ")}`);
    }
    const closed = textAt(trail, "status") === "closed" || textAt(trail, "phase") === "complete";

    // job merge retires the desk itself where the repo's shep_may_run lists cleanup.
    yield* landStep(chain, "cleanup", wt);
    if (yield* FileSystem.FileSystem.use((fs) => fs.exists(wt)).pipe(Effect.orElseSucceed(() => true))) {
      // The guard pins the job closed too once the trail reads closed or complete.
      const facts = { kind: "cleanup", worktree: wt, branch, head: sha, job: issue };
      yield* cleanupDesk(chain, wt, sha, bin, desk, closed ? { ...facts, closedJob: issue } : facts);
    }

    yield* landStep(chain, "sync", main);
    yield* syncMain(chain, main, trunk, tip.out);
    return new Stop("landed");
  });

// The chain itself, from the card's read to its landing: each effect in order, each with
// its own facts checked again just before it runs. It ends with a Stop; anything else is
// a worker that stopped before it recorded a result.
const runChain = (chain: Chain, dir: string) =>
  Effect.gen(function* () {
    const got = yield* shepQuestion(["get", chain.token]);
    const read = got.code === 0 ? yield* jsonOf(got.stdout) : undefined;
    if (field(field(read, "land"), "profile") === "trail") {
      const trail = trailCardOf(read);
      if (Option.isNone(trail)) {
        return yield* halt("unknown", "its card could not be read");
      }
      return yield* trailChain(chain, dir, trail.value);
    }
    const card = cardOf(read);
    if (Option.isNone(card)) {
      return yield* halt("unknown", "its card could not be read");
    }
    const { target, land } = card.value;
    const { worktree: wt, branch, head, stagedTree: tree, base, baseRef: trunk, issue, desk } = target;
    const { url, github, ciRef, bercail: bin, requiredCi: ids } = land;
    const reviewer = land.reviewer ?? "";
    const trust = land.policyTrust ?? "";
    process.chdir("/");
    const ciBranch = unheaded(ciRef);

    const { sha, main } = yield* checkAndCommit(chain, dir, {
      wt,
      head,
      tree,
      bin,
      reviewer,
      message: land.description.message,
    });

    yield* landStep(chain, "push", `${chars(sha, 12)} to ${ciBranch}`);
    yield* changed(yield* fresh(chain, wt, sha));
    const ciRemote = yield* remoteRef(wt, url, ciRef);
    if (!ciRemote.ok) {
      return yield* halt("push-failed", `could not read ${url}`);
    }
    if (ciRemote.out !== "") {
      return yield* halt("changed", `its CI branch ${ciBranch} is already on the remote`);
    }
    const branchPush = yield* decide(
      chain,
      bin,
      `git -C ${main} push origin ${sha}:${ciRef}`,
      "allow",
      yield* pushFacts(main, url, sha, ciRef),
      main,
    );
    if (branchPush !== undefined) {
      return yield* halt("refused", `the branch push: ${branchPush}`);
    }
    const pushed = yield* landExec(chain, 300, "git", [
      "-C",
      main,
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      url,
      `${sha}^{commit}:${ciRef}`,
    ]);
    if (pushed !== 0) {
      return yield* pushed === 124 || pushed > 128
        ? halt("unknown", "the branch push was killed or ran out of time")
        : halt("push-failed", `the push to ${ciBranch} exited ${pushed}`);
    }

    yield* landStep(chain, "ci", `waiting for CI (0 of ${ids.length} runs passed)`);
    const poll = interval((yield* variable("BERCAIL_LAND_POLL")) ?? "30");
    const limitText = (yield* variable("BERCAIL_LAND_TIMEOUT")) ?? "7200";
    if (poll === undefined || !/^(0|[1-9]\d*)$/.test(limitText)) {
      return yield* Effect.die(new Error("BERCAIL_LAND_POLL or BERCAIL_LAND_TIMEOUT is no number of seconds"));
    }
    const start = yield* seconds;
    let said = "";
    while (true) {
      const ci: Gate = yield* landGate(github, sha, ciBranch, ids);
      if (ci.state === "failed") {
        return yield* halt("ci-failed", ci.why ?? "null");
      }
      if (ci.state === "green") {
        break;
      }
      // The ledger keeps a step's detail each time it changes, not each poll.
      const now = `waiting for CI (${ci.passed} of ${ci.total} runs passed)`;
      if (now !== said) {
        said = now;
        yield* landStep(chain, "ci", said);
      }
      if (!((yield* seconds) - start < Number(limitText))) {
        return yield* halt("ci-timeout", ci.why ?? "null");
      }
      yield* Effect.sleep(poll);
    }

    yield* landStep(chain, "trunk", `${chars(sha, 12)} to ${trunk}`);
    // One landing at a time per repo, against a bash worker's flock on the same file too; a
    // person's push meanwhile still fails the push as behind.
    const common = yield* git(["-C", wt, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      stdoutEncoding: "latin1",
    });
    if (common.exitCode !== 0 || !common.stdout.startsWith("/")) {
      return yield* halt("unknown", "could not read the common git directory for the trunk lock");
    }
    // Bash hashes git's bytes, including the final line break.
    const lock = `${dir}/${sha256(Buffer.from(common.stdout, "latin1")).slice(0, 16)}.lock`;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const flock = yield* (yield* Which).find("flock");
        const lockFd = Option.isNone(flock)
          ? undefined
          : yield* holdFlock(flock.value, lock, "-x", 600).pipe(
              Effect.catchTags({
                FlockFailed: () => Effect.void,
                FlockOpen: (error) => Effect.die(new Error(error.message)),
              }),
            );
        if (lockFd === undefined) {
          return yield* halt("unknown", "another landing in this repo held its lock for ten minutes");
        }
        const trunkRef = `refs/heads/${trunk}`;
        const before = yield* remoteRef(wt, url, trunkRef);
        if (!before.ok) {
          return yield* halt("push-failed", `could not read ${url}`);
        }
        if (before.out !== base) {
          return yield* halt(
            "behind",
            `${trunk} is now ${chars(before.out, 12)} on the remote, not ${chars(base, 12)}`,
          );
        }
        const again = yield* landGate(github, sha, ciBranch, ids);
        if (again.state !== "green") {
          return yield* halt("ci-failed", `CI was no longer green on a second read: ${again.why ?? again.state}`);
        }
        yield* changed(yield* fresh(chain, wt, sha));
        if (land.tag !== undefined) {
          yield* changed(yield* tagTaken(main, url, land.tag));
        }
        const trunkPush = yield* decide(
          chain,
          bin,
          `git -C ${main} push origin ${sha}:${trunkRef}`,
          "allow",
          yield* pushFacts(main, url, sha, trunkRef),
          main,
        );
        if (trunkPush !== undefined) {
          return yield* halt("refused", `the trunk push: ${trunkPush}`);
        }
        const landedPush = yield* landExec(
          chain,
          300,
          "git",
          ["-C", main, "push", "--no-follow-tags", "--recurse-submodules=no", url, `${sha}^{commit}:${trunkRef}`],
          { lockFd },
        );
        if (landedPush !== 0) {
          if (landedPush === 124 || landedPush > 128) {
            return yield* halt("unknown", "the trunk push was killed or ran out of time");
          }
          const after = yield* remoteRef(wt, url, trunkRef);
          if (after.out !== base) {
            return yield* halt("behind", `${trunk} moved to ${chars(after.out, 12)} during the push`);
          }
          return yield* halt("push-failed", `the push to ${trunk} exited ${landedPush}`);
        }
        const after = yield* remoteRef(wt, url, trunkRef);
        if (!after.ok) {
          return yield* halt("unknown", `the push to ${trunk} exited 0, but ${url} could not be read`);
        }
        if (after.out !== sha) {
          return yield* halt(
            "unknown",
            `the push to ${trunk} exited 0, but ${trunk} reads ${chars(after.out, 12)} on the remote`,
          );
        }
        chain.landed = true;
        // Only verified success releases every inherited copy. Closing our fd
        // alone would leave a detached hook holding up the next landing.
        if ((yield* landExec(chain, 10, "flock", ["-u", "3"], { lockFd })) !== 0) {
          chain.warnings.push("could not release the trunk lock; a push helper may still hold it");
        }
      }),
    );
    // As git push origin would record it, now that the remote said so: cleanup reads it.
    yield* git(["-C", wt, "update-ref", `refs/remotes/origin/${trunk}`, sha], { quiet: true, stderrFd: chain.logFd });

    if (land.tag !== undefined) {
      yield* landStep(chain, "tag", `${land.tag} of ${chars(sha, 12)}`);
      yield* releaseTag(chain, wt, bin, main, url, sha, land.tag);
    }

    // The CI branch goes only while it holds the landed commit, which the trunk now has: the
    // guard pins that, and the lease makes the remote refuse it once the branch moved.
    yield* landStep(chain, "cleanup", ciBranch);
    const ciNow = yield* remoteRef(wt, url, ciRef);
    if (!ciNow.ok) {
      chain.warnings.push(`its CI branch ${ciBranch} stays: ${url} could not be read`);
    } else if (ciNow.out !== "") {
      const why = yield* decide(
        chain,
        bin,
        `git -C ${main} push --force-with-lease=${ciRef}:${sha} origin :${ciRef}`,
        "ask",
        yield* deleteFacts(main, url, ciRef, sha),
        main,
      );
      if (why !== undefined) {
        chain.warnings.push(`its CI branch ${ciBranch} stays: ${why}`);
      } else if (
        (yield* landExec(chain, 300, "git", [
          "-C",
          main,
          "push",
          "--no-follow-tags",
          "--recurse-submodules=no",
          `--force-with-lease=${ciRef}:${sha}`,
          url,
          `:${ciRef}`,
        ])) !== 0
      ) {
        chain.warnings.push(`its CI branch ${ciBranch} stays: the delete failed (its log says why)`);
      }
    }

    yield* landStep(chain, "cleanup", wt);
    yield* cleanupDesk(chain, wt, sha, bin, desk, { kind: "cleanup", worktree: wt, branch, head: sha, job: issue });

    yield* landStep(chain, "sync", main);
    yield* syncMain(chain, main, trunk, sha);
    // A change to the policy file the person approved: now that its commit is on the trunk,
    // trust exactly the file the card showed, as bercail policy trust would.
    if (trust !== "") {
      const blob = yield* git(["-C", main, "cat-file", "blob", `${sha}:${POLICY_FILE}`], {
        quiet: true,
        stdoutEncoding: "latin1",
      });
      const landed = blob.exitCode === 0 ? sha256(Buffer.from(blob.stdout, "latin1")) : "";
      // The main checkout is read twice, for the trust only.
      const trusted = Effect.gen(function* () {
        const repo = (yield* mainCheckout(main)) ?? "";
        return yield* trustHash(chain, repo, `${(yield* mainCheckout(main)) ?? ""}/${POLICY_FILE}`, trust);
      });
      if (landed !== trust) {
        chain.warnings.push(
          `${POLICY_FILE} on ${trunk} at ${chars(sha, 12)} has sha256 ${chars(landed, 12)}, not the card's ${chars(trust, 12)}, so it is not trusted`,
        );
      } else if (!(yield* trusted)) {
        chain.warnings.push(
          `the trust of ${POLICY_FILE}, sha256 ${chars(trust, 12)}, could not be written (the log says why), so it is not trusted`,
        );
      } else {
        chain.trusted = trust;
        yield* landStep(chain, "sync", `trusted ${POLICY_FILE}, sha256 ${chars(trust, 12)}`);
      }
    }

    // The job closes only once the rest held; otherwise it stays open for Shep to finish.
    yield* landStep(chain, "close", issue);
    if (chain.warnings.length > 0) {
      chain.warnings.push(`${issue} stays open until that is done`);
    } else if ((yield* jobStatus(chain, main, issue)) === "closed") {
      chain.warnings.push(`${issue} was already closed`);
    } else if (
      (yield* landExec(
        chain,
        60,
        "bd",
        ["close", issue, "--reason", `Landed on ${trunk} as ${sha} from land card ${chain.token}`],
        { cwd: main },
      )) !== 0
    ) {
      chain.warnings.push(`bd close ${issue} failed, so the job is still open`);
    }
    return new Stop("landed");
  });

// The push already landed. Never infer from a failed lookup that the job needs closing.
const jobStatus = (chain: Chain, main: string, issue: string) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Proc)
      .run("bd", ["show", issue, "--json"], {
        cwd: main,
        env: bdChildEnv(yield* childEnv, readEnv),
        timeout: 60_000,
        killGroup: true,
        keepOutputOnSignal: true,
        keepOutputOnTimeout: true,
      })
      .pipe(
        repeatBdRead,
        Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })),
      );
    if (ran.stderr) {
      yield* logLine(chain, ran.stderr);
    }
    const read = yield* jsonOf(ran.stdout);
    const job: unknown = Array.isArray(read) && read.length === 1 ? read[0] : undefined;
    const status = at(job, "status");
    if (ran.exitCode !== 0 || at(job, "id") !== issue || typeof status !== "string" || !status) {
      chain.warnings.push(
        `bd show ${issue}: ${bdProblem(read, ran.stderr, ran.exitCode)}; check its status before closing it`,
      );
      return yield* halt("landed");
    }
    return status;
  });

// The chain's one result, then its one land event; the worker ends.
// Past the trunk push the change landed: a later stop is a warning on landed,
// and the job stays open. Run once, uninterruptibly.
const finish = (chain: Landing, end: Stop) =>
  Effect.gen(function* () {
    let { outcome, why } = end;
    if (outcome !== "landed" && chain.landed) {
      chain.warnings.push(
        chain.after === "merge"
          ? `the chain stopped after the merge (${why}), so cleanup or sync may not have run`
          : `the chain stopped after the trunk push (${why}), so cleanup, sync or close may not have run, and the job stays open`,
      );
      outcome = "landed";
      why = "";
    }
    const input = compact({
      token: chain.token,
      outcome,
      commit: chain.commit === "" ? null : chain.commit,
      warnings: chain.warnings,
      log: chain.log,
      ...(why === "" ? null : { why }),
      ...(chain.trusted === "" ? null : { trusted: chain.trusted }),
      ...(chain.tagged === "" ? null : { tagged: chain.tagged }),
    });
    yield* logLine(chain, `${yield* isoNow} ${outcome} ${why}\n`);
    if ((yield* shepQuestion(["land-result"], { stdin: `${input}\n` })).code !== 0) {
      yield* err(`could not record ${outcome} for ${chain.token}; Shep's sweep records it as unknown`);
    }
    if ((yield* shepQuestion(["land-tell", chain.token])).code !== 0) {
      yield* err(`could not tell Shep of ${chain.token}; Shep's sweep tells it`);
    }
    // bash's printf, then exit 0 whether or not it could write.
    yield* say(`${chain.token}: ${outcome}${why === "" ? "" : ` (${why})`}\n`).pipe(Effect.ignore);
  }).pipe(Effect.uninterruptible);

// git's own variables that address another repo or bring in other config: the worker drops
// them, so the facts are read, and the effects run, on the pinned repo.
const GIT_ADDRESSING = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_NAMESPACE",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]);

// The worker on the person's Ship it. It claims the card, then runs the chain;
// a stop is final: nothing is retried or replayed, and the result comes to Shep as one land
// event. Once claimed, every end records exactly one result: a stop, a failure or defect
// of its own, and SIGTERM, SIGINT or SIGHUP, which first SIGKILL the process group of the
// command landExec runs, then end the chain as unknown ("its worker stopped before it
// recorded a result"). Its status is then 0, as bash's exit 0 in its EXIT trap.
export const landChain = (token: string) =>
  Effect.gen(function* () {
    // No inherited git addressing or config, and no prompt: for every child from here on.
    yield* Effect.sync(() => {
      for (const name of Object.keys(process.env)) {
        if (GIT_ADDRESSING.has(name) || name.startsWith("GIT_CONFIG")) {
          delete process.env[name];
        }
      }
      process.env.GIT_TERMINAL_PROMPT = "0";
    });
    const claim = yield* shepQuestion(["land-claim", token]);
    if (claim.code !== 0) {
      return yield* new Failed();
    }
    const claimed = yield* jsonOf(captured(claim.stdout));
    if (field(claimed, "accepted") !== true) {
      const reason = field(claimed, "reason");
      yield* say(`not run: ${reason === undefined ? "" : captured(jqRaw(reason))}\n`);
      return;
    }
    const paths = yield* Paths;
    const dir = `${paths.bstackState ?? paths.state}/land`;
    const log = `${dir}/${token.replace("@", "-")}.log`;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const chain: Landing = {
          token,
          log,
          commit: "",
          landed: false,
          after: "trunk push",
          backend: "gh",
          trusted: "",
          tagged: "",
          warnings: [],
          child: undefined,
        };
        // Interrupt the chain, not the parent that records its result. The signal
        // handlers belong to the outer scope, through land-result and land-tell.
        const fiber = yield* Effect.forkChild(
          Effect.gen(function* () {
            const self = yield* Effect.fiber;
            yield* trapSignals(() => {
              if (chain.child !== undefined) {
                signalGroup(chain.child, "SIGKILL");
              }
              self.interruptUnsafe();
            });
            const fs = yield* FileSystem.FileSystem;
            // Claiming the card obliges us to record a result even if its log cannot open.
            yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
            const logFd = yield* openFd(log, "a", 0o600);
            return yield* runChain(Object.assign(chain, { logFd }), dir).pipe(Effect.catchTag("Stop", Effect.succeed));
          }),
        );
        const exit = yield* Fiber.await(fiber);
        yield* finish(
          chain,
          Exit.isSuccess(exit) ? exit.value : new Stop("unknown", "its worker stopped before it recorded a result"),
        );
      }),
    );
  });
