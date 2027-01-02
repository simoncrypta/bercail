import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import {
  door,
  GUARD_CHOICES,
  isDue,
  LAND_CHOICES,
  LGTM_LAND_CHOICES,
  mergeLGTM,
  mergesIn,
  QuestionStore,
  projection,
  RELEASE_TAG,
  reviewOf,
  tokenOf,
  type Question,
  type QuestionLand,
  type QuestionSpec,
  shipped,
} from "./questions.ts";
import {
  askedCommit,
  blockingGates,
  branchCommits,
  captureTarget,
  checkLand,
  checkQuestion,
  commitIs,
  isAncestor,
  landFacts,
  landProof,
  mergeReversible,
  mergeReview,
  policyChange,
  policyTouched,
  proposalFacts,
  pushedPolicy,
  tagTaken,
  repoOf,
  withTarget,
  writePolicyTrust,
} from "./question-target.ts";
import { sweepGuard } from "./guard-sweep.ts";
import { sweepLand, tellLand } from "./land-chain.ts";
import {
  approvePush,
  close,
  closed,
  discussionOf,
  expireDue,
  openDiscussion,
  pick,
  reask,
  reasked,
  settle,
  unsettled,
} from "./discuss.ts";

// A fresh card's word on the trunk it follows: carried onto it, behind it, or both.
const rebaseNote = (check: { status: string; rebased?: unknown; behind?: { commits: number } }) => {
  const n = check.behind?.commits;
  const notes = [
    ...(check.rebased ? ["rebased: patch unchanged"] : []),
    ...(n ? [`behind ${n} ${n === 1 ? "commit" : "commits"}, no overlap`] : []),
  ];
  return check.status === "fresh" && notes.length ? `fresh (${notes.join("; ")})` : null;
};

async function main() {
  const state = process.env.BERCAIL_SHEP_STATE;
  if (!state?.trim()) throw new Error("set BERCAIL_SHEP_STATE to the question state directory");
  const [op, ...args] = process.argv.slice(2);
  const store = new QuestionStore(state);
  let result: unknown;
  if (op === "list") {
    console.log(projection(store.snapshot()));
    return;
  }
  if (op === "waiting") {
    const block = await decisions(store.snapshot(), state, args[0] === "--board");
    if (block !== undefined) console.log(block);
    return;
  }
  if (op === "json") result = store.snapshot();
  // What waits on the person, and the land chains still running: `bercail shep questions --json`.
  else if (op === "pending") {
    const all = store.snapshot().questions;
    result = { pending: all.filter(waiting), landing: all.filter(landing) };
  } else if (op === "get") {
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("get requires an explicit Qn@revision token");
    result = store.snapshot().questions.find((q) => tokenOf(q) === args[0]);
    if (!result) throw new Error("unknown question revision");
  } else if (op === "proposal") {
    if (args.length !== 3) throw new Error("proposal needs WORKTREE ISSUE REPORT-UUID");
    result = proposal(proposalFacts(args[0], args[1], args[2]));
  } else if (op === "panel") result = await panel(store, state);
  // What Shep's runtime runs on its timer: records the defaults that are due, then sweeps
  // the land chains (a pick with no worker, a worker gone, a result not told) and the guard
  // cards still waiting whose worker is gone.
  else if (op === "expire") {
    let failed: unknown = null;
    const due = await expireDue(state).catch((error) => ((failed = error), []));
    const sweep = (run: (state: string) => string[]) => {
      try {
        return run(state);
      } catch (error) {
        failed ??= error;
        return [];
      }
    };
    const land = sweep(sweepLand);
    const guard = sweep(sweepGuard);
    if (failed) throw failed;
    result = [...due.map(tokenOf), ...land, ...guard];
  } else if (op === "thread") {
    if (args.length !== 1) throw new Error("thread requires a topic (or - to clear)");
    store.select(args[0] === "-" ? null : args[0]!);
    result = store.snapshot();
  } else if (op === "check") {
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("check requires an explicit Qn@revision token");
    const question = store.snapshot().questions.find((q) => tokenOf(q) === args[0]);
    if (!question) throw new Error("unknown question revision");
    const check = await checkQuestion(question);
    // A reversible question's door with the policy just read: act on its default only
    // while it is fresh and still two-way.
    const note = rebaseNote(check);
    // Shep runs this on every pick: of the policy, its trust and one-line brief. The whole
    // of it is bercail policy show's.
    const read = check.policy.status === "checked" && (check.policy.current as { trusted: boolean; brief: string });
    result = {
      ...check,
      ...(read ? { policy: { status: "checked", current: { trusted: read.trusted, brief: read.brief } } } : {}),
      ...(note ? { note } : {}),
      ...(question.reversible ? { door: door(question, () => mergesIn(check)) } : {}),
    };
  } else if (op === "push-approval") {
    // The guard's: the answer that approves this push, spent on it.
    const [dir, remote, ...refspecs] = args;
    if (!dir || !remote || !refspecs.length) throw new Error("push-approval requires DIR REMOTE REFSPEC...");
    result = await approvePush(state, { dir, remote, refspecs });
  } else if (op === "review-approval" || op === "stack-approval") {
    const [dir, tree, trunk] = args;
    if (args.length !== 3 || !dir || !tree || !trunk || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(tree))
      throw new Error(`${op} requires DIR TREE TRUNK with the full tree id`);
    const worktree = realpathSync(dir);
    const questions = store.snapshot().questions;
    // A card on this worktree whose check reads fresh, rebased onto TREE with the same patch:
    // the policy's rebase_keeps_pick carried the person's word on it there.
    const carried = new Set<string>();
    for (const q of questions)
      if (q.rebaseKeepsPick && q.answer && q.target.worktree === worktree) {
        const check: { fresh: boolean; rebased?: { tree: string } } = await checkQuestion(q);
        if (check.fresh && check.rebased?.tree === tree) carried.add(tokenOf(q));
      }
    const review = reviewOf(questions, repoOf(dir), worktree, tree, trunk, carried);
    result = review;
    // Check the winning card, never fall back to an older fresh answer. A stack
    // also needs the patch as answered, and distinguishes a local commit from a land.
    // A trunk edit and revert can leave the exact answered tree on a stale squash or policy push.
    const q = review.approved && questions.find((item) => tokenOf(item) === review.approved);
    if (q && (op === "stack-approval" || (q.push && q.rebaseKeepsPick) || askedCommit(q.target) === "with-fix")) {
      const word = q.settled ?? q.answer!;
      const check = await checkQuestion(q);
      const ships =
        (q.target.action === "land" || q.target.action === "merge") &&
        (word.choice === LGTM_LAND_CHOICES[0] || word.choice === mergeLGTM(trunk));
      result =
        !check.fresh || check.current?.worktree !== worktree || check.current.stagedTree !== tree
          ? { approved: null, reason: `${review.approved}: ${check.reasons.join(", ") || "another desk or tree"}` }
          : op === "stack-approval"
            ? { ...review, ships, head: word.head, tree: word.stagedTree }
            : review;
    }
  } else if (op === "policy-trust") {
    // After a push the person's answer approved: the policy file it pinned, trusted once the
    // trunk on origin is its commit, and recorded so the answer trusts it once.
    const [token] = args;
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(token!))
      throw new Error("policy-trust requires an explicit Qn@revision token");
    const question = store.snapshot().questions.find((q) => tokenOf(q) === token);
    if (!question?.push) throw new Error("policy-trust requires a push question's token");
    if (!question.push.policyTrust) result = { trusted: null };
    else {
      const read = question.policyTrusted
        ? { reason: `already trusted it, at ${question.policyTrusted.at}` }
        : pushedPolicy(question);
      if ("reason" in read) result = { trusted: null, reason: `${token} ${read.reason}` };
      else {
        const claim = store.claimPolicyTrust(token!, read.sha256, () =>
          writePolicyTrust(state, read.main, read.sha256),
        );
        result = claim.accepted
          ? { trusted: read.sha256, repo: read.main }
          : { trusted: null, reason: `${token} ${claim.reason}` };
      }
    }
  } else if (op === "guard-claim" || op === "guard-wait") {
    if (args.length !== 2 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error(`${op} requires a Qn@revision token and the ticket`);
    result =
      op === "guard-claim"
        ? store.claimGuard(args[0]!, args[1]!)
        : store.waitGuard(args[0]!, args[1]!, JSON.parse(readFileSync(0, "utf8")).brief);
  } else if (op === "guard-default") {
    // The guard's worker, at its deadline: nobody answered, and what it runs still reads
    // as the card said (its why, on stdin). The ledger records the default once.
    if (args.length !== 2 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("guard-default requires a Qn@revision token and the ticket, and {why} on stdin");
    const input = JSON.parse(readFileSync(0, "utf8"));
    if (!input || Object.keys(input).join() !== "why" || typeof input.why !== "string")
      throw new Error("guard-default reads {why} on stdin");
    result = store.defaultGuard(args[0]!, args[1]!, input.why);
  } else if (op === "land-proof") {
    if (args.length !== 4 || args.some((arg) => !arg)) throw new Error("land-proof requires WORKTREE ISSUE TRUNK BASE");
    console.log(landProof(args[0]!, args[1]!, args[2]!, args[3]!));
    return;
  } else if (op === "land-claim") {
    // A land card's worker: the person's Ship it, claimed once.
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("land-claim requires a Qn@revision token");
    result = store.claimLand(args[0]!);
  } else if (op === "land-check") {
    // The land worker's check before an effect: every pinned fact, HEAD its own commit once
    // it made one, and the trunk that commit once it pushed it (--landed).
    const landed = args[2] === "--landed";
    if (args.length < 1 || args.length > (landed ? 3 : 2) || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("land-check requires a Qn@revision token, then optionally the chain's commit and --landed");
    if (args[1] !== undefined && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(args[1]))
      throw new Error("land-check takes the chain's full commit id");
    const question = store.snapshot().questions.find((q) => tokenOf(q) === args[0]);
    if (question?.kind !== "land") throw new Error("land-check requires a land card's token");
    const { status, reasons, warnings } = checkLand(question, args[1], landed);
    result = { status, reasons, warnings };
  } else if (op === "land-tell") {
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("land-tell requires a Qn@revision token");
    result = tellLand(state, args[0]!);
  } else if (op === "land-step") {
    if (args.length < 2 || args.length > 3 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("land-step requires a Qn@revision token and the step, then optionally what it says");
    result = store.landStep(args[0]!, args[1] as never, args[2]);
  } else if (op === "discuss") {
    if (args.length !== 1 || !/^Q[1-9]\d*@[1-9]\d*$/.test(args[0]!))
      throw new Error("discuss requires a Qn@revision token");
    const question = store.snapshot().questions.find((q) => tokenOf(q) === args[0]);
    if (!question) throw new Error("unknown question revision");
    result = openDiscussion(state, question);
  } else if (op === "closed") {
    if (args.length !== 2) throw new Error("closed requires a Qn@revision token and the opening's id");
    result = { told: closed(state, args[0]!, args[1]!) };
  } else if (
    [
      "create",
      "revise",
      "advise",
      "reply",
      "answer",
      "withdraw",
      "guard-create",
      "land-create",
      "land-result",
    ].includes(op ?? "")
  ) {
    // answer may be one word, for the Decisions panel: Herdr's exec has no stdin.
    if (op === "answer" && args.length > 1) throw new Error("answer takes its JSON as one argument, or on stdin");
    if (op !== "answer" && args.length) throw new Error(`${op} reads JSON from stdin, not argv`);
    const input = JSON.parse(args[0] ?? readFileSync(0, "utf8"));
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("expected a JSON object");
    if (op === "advise") {
      result = store.advise(input);
    } else if (op === "guard-create") {
      // The guard's worker: its card, bound to the repo of the folder it acts in.
      if (Object.keys(input).sort().join() !== "brief,dir,guard,origin,prompt,requestId")
        throw new Error("guard-create fields must be requestId, prompt, brief, origin, dir and guard");
      result = store.create(input.requestId, input, () => guardSpec(input));
    } else if (op === "land-create") {
      // A land card, its facts pinned here from the worktree and its job. They are read
      // before the ledger's lock, which a remote read must not hold; a replay of the same
      // request still gets its receipt, and a failed read fails only a new one.
      const keys = Object.keys(input).filter((key) => key !== "tag" && key !== "stackProof");
      if (keys.sort().join() !== "issue,origin,prompt,requestId,worktree")
        throw new Error(
          "land-create fields must be requestId, prompt, origin, worktree and issue, optionally stackProof and tag for a release",
        );
      let read: QuestionSpec | Error;
      try {
        read = landSpec(input, store.snapshot().questions);
      } catch (error) {
        read = error as Error;
      }
      result = store.create(input.requestId, input, () => {
        if (read instanceof Error) throw read;
        return read;
      });
    } else if (op === "land-result") {
      const keys = Object.keys(input).filter((key) => !["why", "trusted", "tagged"].includes(key));
      if (keys.sort().join() !== "commit,log,outcome,token,warnings")
        throw new Error(
          "land-result fields must be token, outcome, commit, warnings and log, and why when it stopped, trusted when it trusted the policy or tagged when it pushed its tag",
        );
      const { token, ...outcome } = input;
      result = store.landResult(token, outcome);
    } else if (op === "withdraw") {
      if (Object.keys(input).sort().join() !== "reason,requestId,token")
        throw new Error("withdraw fields must be requestId, token and reason only");
      result = store.withdraw(input.requestId, input.token, input.reason);
    } else if (op === "answer") {
      // A pick names its choice; the person's OK or Reverse on a default names its
      // outcome, and a Reverse may name another choice. Their Close on any card is
      // here too: like an answer, it is the person's, so the guard blocks it for agents.
      // So is their Ask again on a stale card, which answers nothing: Shep hears of it.
      const keys = Object.keys(input).sort().join();
      if (keys === "outcome,requestId,source,token" && input.outcome === "closed")
        result = close(state, input.requestId, input.token, input.source);
      else if (keys === "outcome,requestId,source,token" && input.outcome === "reask")
        result = await reask(state, input.token, input.source);
      else if (keys === "outcome,requestId,source,token" && ["ok", "reversed"].includes(input.outcome))
        result = await settle(state, input.requestId, input.token, input.outcome, null, input.source);
      else if (keys === "choice,outcome,requestId,source,token" && input.outcome === "reversed")
        result = await settle(state, input.requestId, input.token, "reversed", input.choice, input.source);
      else if (keys === "choice,requestId,source,token")
        result = await pick(state, input.requestId, input.token, input.choice, input.source);
      else
        throw new Error(
          'answer fields must be requestId, token, choice and source, or requestId, token, source and outcome "ok", "reversed" (which may add choice), "closed" or "reask"',
        );
    } else if (op === "reply") {
      if (Object.keys(input).sort().join() !== "answer,requestId,source,token")
        throw new Error("reply fields must be requestId, token, answer and source only; no verification flags");
      result = store.propose(input.requestId, input.token, input.answer, input.source);
    } else {
      if (
        !input.origin ||
        !["event", "session"].every((key) => typeof input.origin[key] === "string" && input.origin[key].trim()) ||
        (input.origin.entry !== null && (typeof input.origin.entry !== "string" || !input.origin.entry.trim()))
      )
        throw new Error("origin requires nonempty event/session and entry or null");
      const { requestId, token, ...intent } = input;
      const resolveSpec = (): QuestionSpec => ({
        kind: input.kind,
        prompt: input.prompt,
        options: input.options,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.effects === undefined ? {} : { effects: input.effects }),
        ...(input.advice === undefined ? {} : { advice: input.advice }),
        ...(input.brief === undefined ? {} : { brief: input.brief }),
        ...(input.recommendation == null ? {} : { recommendation: input.recommendation }),
        ...(input.reversible === true ? { reversible: true as const } : {}),
        origin: input.origin,
        ...withTarget(captureTarget(input), input.push),
      });
      result =
        op === "create"
          ? store.create(requestId, intent, resolveSpec, mergeReversible)
          : store.revise(requestId, token, intent, resolveSpec, mergeReversible);
    }
  } else
    throw new Error(
      "usage: question-cli.ts list | json | pending | get Qn@revision | proposal WORKTREE ISSUE REPORT-UUID | waiting | panel | expire | create | revise | advise | reply | answer | withdraw | guard-create | land-create | land-result | thread TOPIC | check Qn@revision | discuss Qn@revision | closed Qn@revision OPENING | push-approval DIR REMOTE REFSPEC... | policy-trust Qn@revision | guard-default Qn@revision TICKET | guard-wait Qn@revision TICKET | guard-claim Qn@revision TICKET | land-claim Qn@revision | land-step Qn@revision STEP [DETAIL] | land-check Qn@revision [COMMIT [--landed]] | land-tell Qn@revision",
    );
  console.log(JSON.stringify(result));
}

// Read data only. Shep still has to inspect the scripts and the desk's claims about the workload.
function proposal({ target, report, evidence, policy, files, high, raw }: ReturnType<typeof proposalFacts>) {
  const refuse = (field: string): never => {
    throw new Error(`Autoresearch evidence: check ${field} with the desk`);
  };
  let terms;
  try {
    terms = JSON.parse(evidence.text);
  } catch {
    return refuse("the JSON comment");
  }
  const object = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!object(terms)) refuse("the JSON object");
  const fixed = {
    base: target.head,
    workload: "offline-synthetic",
    checks: "unchanged",
    credentials: false,
    paid: false,
    model: "claude-bridge/claude-opus-5-6",
    plan: "Claude Max",
    retries: 3,
    providerRetries: 0,
    stop: "first-cap",
  };
  for (const [key, value] of Object.entries(fixed)) if (terms[key] !== value) refuse(key);
  const labels = ["metric", "unit", "toolchain"];
  for (const key of labels) if (typeof terms[key] !== "string" || !terms[key].trim()) refuse(key);
  if (!["lower", "higher"].includes(terms.direction)) refuse("direction");
  if (!Number.isSafeInteger(terms.seed)) refuse("seed");
  const counts = ["warmup", "concurrency", "attempts", "seconds"];
  for (const key of counts) if (!Number.isSafeInteger(terms[key]) || terms[key] < 1) refuse(key);
  if (terms.attempts > 10 || terms.seconds > 1800) refuse("attempts (max 10) and seconds (max 1800)");
  const { samples, gain, frozen, edit, exclude } = terms;
  if (!Array.isArray(samples) || samples.length < 5 || !samples.every(Number.isFinite)) refuse("samples");
  const noise = Math.max(...samples) - Math.min(...samples);
  if (!Number.isFinite(gain) || gain <= noise) refuse("gain above the full sample range");

  const file = (p: unknown): p is string => typeof p === "string" && /^[\w./-]+$/.test(p) && files.has(p);
  if (!object(frozen)) refuse("frozen");
  for (const [path, blob] of Object.entries(frozen))
    if (!file(path) || files.get(path) !== blob || raw(path) !== blob) refuse("frozen paths and blob IDs");
  const inputs = ["measure", "check", "dataset"];
  for (const key of inputs) if (!file(terms[key]) || !Object.hasOwn(frozen, terms[key])) refuse(key);
  if (new Set(inputs.map((key) => terms[key])).size !== inputs.length) refuse("distinct measure, check and dataset");
  if (!Array.isArray(exclude) || !exclude.every(file)) refuse("exclude");
  if (
    !Array.isArray(edit) ||
    !edit.length ||
    !edit.every(file) ||
    edit.some((p: string) => Object.hasOwn(frozen, p) || high.has(p) || exclude.includes(p))
  )
    refuse("edit paths outside frozen, excluded and high-stakes files");
  const other = ["direction", "seed", "samples", "gain", "frozen", "edit", "exclude"];
  const keys = [...Object.keys(fixed), ...labels, ...counts, ...inputs, ...other];
  if (Object.keys(terms).some((key) => !keys.includes(key))) refuse("unexpected fields");
  const digest = createHash("sha256").update(JSON.stringify({ target, report, evidence, policy })).digest("hex");
  return { authority: false, target, report: report.id, evidence: evidence.id, terms, noise, digest };
}

// A guard card's spec: Allow or Deny on the guard's reason, bound to the folder's repo and
// to the ticket. The store checks its shape.
function guardSpec(input: Record<string, any>): QuestionSpec {
  const dir = realpathSync(String(input.dir));
  return {
    kind: "guard",
    prompt: input.prompt,
    options: GUARD_CHOICES,
    brief: input.brief,
    origin: input.origin,
    guard: input.guard,
    target: {
      repo: repoOf(dir),
      issue: null,
      topic: `guard-${input.guard?.ticket}`,
      worktree: dir,
      desk: null,
      space: null,
      session: null,
      action: null,
      head: null,
      stagedTree: null,
      base: null,
      baseRef: null,
    },
  };
}

// A pending card, or a default the person has not said OK to or reversed.
const waiting = (q: Question) => q.status === "pending" || unsettled(q);
// A land card the person shipped whose chain has no result yet: picked, or landing.
const landing = (q: Question) => shipped(q) && !q.landing?.result;

// A land card's spec: Ship it or Not yet on the facts read now, refused while its desk does
// not check out. Its CI branch is named from the request, so a replay names the same one.
// The brief is each effect the pick allows, with its target, written from those facts. The
// store checks every fact is there.
function landSpec(input: Record<string, any>, questions: Question[]): QuestionSpec {
  const { target, land: read, warnings, policy, trail, stackError } = landFacts(input.worktree, input.issue);
  if (!trail && !read.stackProof) throw new Error(stackError);
  if (input.stackProof !== undefined && input.stackProof !== read.stackProof)
    throw new Error("the stack proof changed since preflight; ask a new land card");
  if (warnings.length) throw new Error(`a land card binds to its desk: ${warnings.join("; ")}`);
  // The profile one pick lands, read from the policy this card pins, whose hash its checks compare.
  const p = policy.policy;
  const tag = input.tag;
  if (tag !== undefined) {
    if (typeof tag !== "string" || !RELEASE_TAG.test(tag)) throw new Error("a land card's tag is v<version>");
    if (trail) throw new Error("a trail card tags nothing: tag the release once its trail merged");
    const taken = tagTaken(target.worktree!, read.url, tag);
    if (taken) throw new Error(`${taken}: a land card makes its tag`);
  }
  if (trail) return trailSpec(input, questions, target, read, policy, trail);
  if (!policy.trusted || p.push !== "main" || p.integrate !== "direct" || !p.required_ci?.length)
    throw new Error(
      'a land card lands only where the trusted policy says push = "main", integrate = "direct" and names required_ci',
    );
  const branch = (target.branch ?? "").replace(/^refs\/heads\//, "");
  const id = createHash("sha256").update(String(input.requestId)).digest("hex").slice(0, 12);
  const change = policyChange(target.worktree!);
  const land = {
    ...read,
    ciRef: `refs/heads/bercail-land/${branch}/${id}`,
    policyTrust: change?.sha256 ?? null,
    ...(tag === undefined ? {} : { tag: tag as string }),
  };
  return {
    kind: "land",
    prompt: input.prompt,
    options: land.review.required ? LGTM_LAND_CHOICES : LAND_CHOICES,
    brief: landBrief(target, land, change?.diff ?? null),
    origin: input.origin,
    target,
    land,
  };
}

// A trail card's spec, where the trusted policy lands a trail: one commit on HEAD, or the
// commit that finishes a merge of the trunk's tip, pushed to the desk's branch, which must
// hold only commits earlier land cards made for it.
function trailSpec(
  input: Record<string, any>,
  questions: Question[],
  target: QuestionSpec["target"],
  read: QuestionLand,
  policy: { trusted?: boolean; policy: Record<string, any> },
  trail: NonNullable<ReturnType<typeof landFacts>["trail"]>,
): QuestionSpec {
  const p = policy.policy;
  if (!policy.trusted || p.integrate !== "pr" || !["branch", "main"].includes(p.push))
    throw new Error(
      'a land card lands a trail only where the trusted policy says integrate = "pr" and push = "branch" or "main"',
    );
  const { worktree, head, stagedTree, baseRef: trunk, mergeHead } = target as { [K in keyof typeof target]-?: string };
  const branch = (target.branch ?? "").replace(/^refs\/heads\//, "");
  const id = read.trail!.id;
  const base = target.base ?? "";
  if (!base) throw new Error(`could not read ${trunk} on ${read.url}`);
  if (trail.status !== "open") throw new Error(`${id} is ${trail.status}: a land card lands an open trail's change`);
  const c = trail.found;
  const change = read.trail!.change;
  if (c && c.status !== "open")
    throw new Error(`${change}, ${branch}'s change on ${id}, is already ${c.status}: hand the desk a new branch`);
  if (c && c.base !== trunk)
    throw new Error(
      `${change} is stacked on ${c.base}, not ${trunk}: the trail it sits on lands first, from its own card`,
    );
  if (c && c.autoMerge?.enabled === true)
    throw new Error(`${change} has auto-merge on, so Entire could merge it on its own: switch auto-merge off for it`);
  if (c && !c.mergeability) throw new Error(`Entire shows no gates for ${change} yet: ask again once it does`);
  if (c && !blockingGates(c.mergeability).some((g) => g.type === "plugin" || g.type === "checks"))
    throw new Error(`${change} has no blocking CI gate, a plugin or checks gate, so nothing would check its head`);
  // The shapes: one commit on HEAD, which holds the trunk's tip, the branch on origin at HEAD
  // (or absent while HEAD is that tip); or the commit that finishes merging that tip in.
  const remote = trail.remoteBranch;
  const pushed = `${branch} on origin is ${remote.slice(0, 12) || "missing"}`;
  if (mergeHead) {
    if (mergeHead !== base)
      throw new Error(`${worktree} is merging something other than ${trunk} on origin (${base.slice(0, 12)})`);
    if (remote !== head)
      throw new Error(`${pushed}, not HEAD ${head.slice(0, 12)}: a merge goes onto the pushed branch`);
  } else {
    if (!isAncestor(worktree, base, head))
      throw new Error(
        `HEAD in ${worktree} does not hold ${trunk} on origin (${base.slice(0, 12)}): the desk merges ${trunk}'s tip into its branch, never a rebase, stages the result and runs /validate again`,
      );
    if (remote !== (head === base ? "" : head))
      throw new Error(`${pushed}, not ${head === base ? "absent" : `HEAD ${head.slice(0, 12)}`}`);
  }
  const commits = branchCommits(worktree, base, head);
  for (const sha of commits) {
    const made = questions.find(
      (q) =>
        q.kind === "land" &&
        shipped(q) &&
        q.landing?.result?.commit === sha &&
        q.target.repo === target.repo &&
        q.target.issue === target.issue &&
        q.target.branch === target.branch,
    );
    const parents = made ? [made.target.head!, ...(made.target.mergeHead ? [made.target.mergeHead] : [])] : [];
    if (!made || !commitIs(worktree, sha, made.target.stagedTree!, parents, made.land!.description.message))
      throw new Error(
        `${sha.slice(0, 12)} on ${branch} is no commit an earlier land card made for it: land the branch as before, with bercail land`,
      );
  }
  if (policyTouched(worktree, base, stagedTree))
    throw new Error("it changes .bercail/policy.toml: land it through today's flow, whose guard card trusts the file");
  const review = mergeHead ? mergeReview(worktree, head, mergeHead, stagedTree) : null;
  if (typeof review === "string") throw new Error(review);
  const land = { ...read, ciRef: null, policyTrust: null };
  return {
    kind: "land",
    prompt: input.prompt,
    options: land.review.required ? LGTM_LAND_CHOICES : LAND_CHOICES,
    brief: trailBrief(target, land, commits, review),
    origin: input.origin,
    target,
    land,
  };
}

// A trail card's effects, with each target; the commits already on the branch; and on a
// merge, the part a person wrote.
function trailBrief(
  t: QuestionSpec["target"],
  l: QuestionLand,
  commits: string[],
  review: { diff: string; lines: number; conflicted: boolean } | null,
): string {
  const short = (sha: string | null | undefined) => (sha ?? "?").slice(0, 12);
  const branch = (t.branch ?? "").replace(/^refs\/heads\//, "");
  const { id, url, change } = l.trail!;
  const lines = [
    t.mergeHead
      ? `Commit tree ${short(t.stagedTree)} on ${branch} as the merge of ${short(t.head)} and ${t.baseRef}'s tip ${short(t.mergeHead)}.`
      : `Commit tree ${short(t.stagedTree)} on ${branch} (parent ${short(t.head)}; ${t.baseRef} on ${l.url} is ${short(t.base)}).`,
    `Push it to ${l.url} as ${branch}, with no force.`,
    change
      ? `It is already ${id}'s change ${change} (${url}).`
      : `Link ${branch} to ${id} (${url}) as a change into ${t.baseRef}, with auto-merge off.`,
    change
      ? `Wait up to two hours for its blocking gates (${l.trail!.gates!.map((g) => g.key).join(", ")}) to pass on that commit.`
      : "Wait up to two hours for its blocking gates, the set Entire gives once it is linked, to pass on that commit.",
    `Merge it with bercail job merge ${id}; once no change is open, ${id} reads complete.`,
    `Clean up the desk ${t.desk} and its worktree ${t.worktree}.`,
    `Fast-forward the main checkout to ${t.baseRef} once it holds the commit.`,
  ];
  if (l.review.required)
    lines.push(
      `It touches high-stakes paths (${l.review.highStakes.join(", ")}): the commit names ${l.reviewer} as Reviewed-by, as a record of this pick.`,
    );
  lines.push("If anything it was pinned to changes, it stops there and the job stays open.");
  const parts = [lines.join(" ")];
  if (commits.length)
    parts.push(`Already on ${branch}, each from an earlier land card: ${commits.map(short).join(", ")}.`);
  if (review)
    parts.push(
      `What the desk wrote in the merge, ${review.lines} lines against git's own merge of HEAD and ${t.baseRef}${review.conflicted ? " (its conflict markers included)" : ""}:\n${review.diff}`,
    );
  return parts.join("\n\n");
}

// What a pick on the card allows, effect by effect, with each target, and the policy diff
// it trusts.
function landBrief(t: QuestionSpec["target"], l: QuestionLand, policyDiff: string | null): string {
  const short = (sha: string | null) => (sha ?? "?").slice(0, 12);
  const ci = l.ciRef!.replace(/^refs\/heads\//, "");
  const lines = [
    `Commit tree ${short(t.stagedTree)} on ${(t.branch ?? "").replace(/^refs\/heads\//, "")} (parent ${short(t.head)}, ${t.baseRef} on ${l.url}).`,
    `Push it to ${l.url} as the new branch ${ci}.`,
    `Wait up to two hours for CI (${l.requiredCi.map((w) => w.path).join(", ")}) to pass on that commit.`,
    `Push the same commit to ${t.baseRef} there, with no force.`,
    ...(l.tag
      ? [
          `Then make the annotated tag ${l.tag} of that commit, its message ${l.tag}, and push the tag to ${l.url} as refs/tags/${l.tag}, with no force; a tag of that name there or in the repo before the ${t.baseRef} push stops it with nothing pushed.`,
        ]
      : []),
    `Delete the branch ${ci} there, once a check right before it finds the branch still at that commit and ${t.baseRef} holding it; the lease guards the branch, not ${t.baseRef}.`,
    `Clean up the desk ${t.desk} and its worktree ${t.worktree}.`,
    `Fast-forward the main checkout to it.`,
    `Close ${t.issue} once those held.`,
  ];
  if (l.review.required)
    lines.push(
      `It touches high-stakes paths (${l.review.highStakes.join(", ")}): the commit names ${l.reviewer} as Reviewed-by, as a record of this pick.`,
    );
  if (l.policyTrust)
    lines.push(
      `It changes the repo's .bercail/policy.toml: once its commit is on ${t.baseRef}, it trusts that file, sha256 ${l.policyTrust}, as bercail policy trust would.`,
    );
  lines.push("If anything it was pinned to changes, it stops there and the job stays open.");
  return lines.join(" ") + (policyDiff ? `\n\nThe policy diff:\n${policyDiff}` : "");
}

// What the Decisions panel shows: each pending question with its brief, Shep's
// recommendation, live check (its desk warnings too) and deadline, and the staged change's size and stakes for
// a review or action; and each default until the person says OK, or Shep withdraws it.
// Answering is `answer`; this only reads.
async function panel(store: QuestionStore, state: string) {
  const bin = process.env.BERCAIL_SHEP_BIN || "bercail";
  const cards = [];
  const shown = (q: Question) =>
    waiting(q) || landing(q) || (q.status === "answered" && q.settled?.outcome === "reversed");
  const { questions } = store.snapshot();
  // Even a closed card counts. Compare question numbers, not revisions or timeout dates.
  const laterInScope = (q: Question) =>
    questions.some(
      (other) =>
        Number(other.id.slice(1)) > Number(q.id.slice(1)) &&
        (["repo", "issue", "trailId", "topic"] as const).every((key) => other.target[key] === q.target[key]),
    );
  for (const q of questions.filter(shown)) {
    // A default is checked too: the person's OK or Reverse on it needs it fresh. A land
    // card whose chain runs is not: it shows how far it got, and takes no pick.
    const check = landing(q)
      ? { status: "landing", reasons: [] as string[], warnings: [] as string[], policy: undefined, current: null }
      : await checkQuestion(q);
    let change = null;
    if (!q.answer && q.kind !== "planning" && q.kind !== "guard" && q.target.worktree) {
      // describe check exits 1 while the change has no description; its JSON still holds the size.
      const r = spawnSync(bin, ["describe", "check", "--json", q.target.worktree], {
        cwd: q.target.worktree,
        encoding: "utf8",
        timeout: 10000,
      });
      try {
        const c = JSON.parse(r.stdout).change;
        change = { lines: c.lines, stakes: c.stakes };
      } catch {}
    }
    const { repo, topic, worktree, space, url, issue, action, desk, session } = q.target;
    // A stale approval can still have its original desk. Guard checks don't inspect the desk.
    const { current } = check;
    const route =
      q.kind !== "guard" &&
      current?.session &&
      (["repo", "issue", "trailId", "worktree", "desk", "space", "session"] as const).every(
        (key) => current[key] === q.target[key],
      )
        ? { desk, session }
        : { desk: null, session: null };
    const note = rebaseNote(check);
    const twoWay = door(q, () => mergesIn(check)).door === "two-way";
    // The person's Ask again, until Shep revises or withdraws it, whatever the live check
    // says now; and the trunk the desk catches up with.
    const asked = q.status === "pending" ? reasked(state, q) : null;
    const refreshing = asked
      ? { since: asked, onto: check.reasons.includes("base changed") ? (check.current?.base ?? null) : null }
      : null;
    cards.push({
      token: tokenOf(q),
      kind: q.kind,
      project: basename(basename(repo) === ".git" ? dirname(repo) : repo) || undefined,
      reversible:
        q.reversible === true && q.status === "pending" && check.status === "fresh" && !!current && twoWay && !isDue(q),
      prompt: q.prompt,
      title: q.title,
      effects: q.effects,
      advice: q.advice,
      brief: note ? [q.brief, note].filter(Boolean).join("\n") : (q.brief ?? null),
      options: q.options,
      recommendation: q.recommendation ?? null,
      push: q.push ?? null,
      guard: q.guard
        ? { expires: q.guard.expires, defaults: q.guard.defaults !== undefined, display: q.guard.display }
        : null,
      discussed: discussionOf(state, q) !== null,
      createdAt: q.createdAt,
      // A deadline only while it is still a two-way door, with the policy just read.
      deadline: q.answer || (!note && twoWay) ? (q.deadline ?? null) : null,
      defaulted: q.answer ? { choice: q.answer.choice, at: q.answer.at } : null,
      canUndo: unsettled(q) ? !laterInScope(q) : undefined,
      reversed: q.settled ? { choice: q.settled.choice, at: q.settled.at } : null,
      target: { repo, topic, worktree, space, url: url ?? null, issue: issue ?? null, action, ...route },
      status: check.status,
      reasons: check.reasons,
      warnings: check.warnings,
      change,
      landing: landing(q) ? landingOf(q) : null,
      refreshing,
    });
  }
  return { state, at: new Date().toISOString(), cards };
}

// How far a shipped land card's chain got: picked and waiting for its worker, or its
// last step and what that step says.
function landingOf(q: Question) {
  const step = q.landing?.steps.at(-1);
  return step ? { step: step.step, detail: step.detail ?? null, at: step.at } : { step: null, detail: null, at: null };
}

// How long a space's Herdr name is kept, so a settle runs no lookup for one it named.
const SPACE_TTL_MS = 10 * 60000;
// A name is optional: every lookup of one run shares this, and the cards print without it.
const SPACE_LOOKUP_MS = 1500;

// The Herdr names of spaces IDS, as the follower reads them (spaceInfo in src/notify/lookups.ts):
// the window's, else the one bercail gave a space it made through hc. Kept, misses too,
// in the state dir's space-names.json for SPACE_TTL_MS; one lookup serves every stale id.
// A run cut short by SPACE_LOOKUP_MS keeps nothing, and a cache it cannot write is skipped.
function spaceNames(state: string, ids: string[], now: number): Record<string, string | null> {
  const file = join(state, "space-names.json");
  let cache: Record<string, { name: string | null; at: number }> = {};
  try {
    cache = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  const due = [...new Set(ids)].filter((id) => !(now - (cache[id]?.at ?? -Infinity) < SPACE_TTL_MS));
  if (due.length) {
    const end = performance.now() + SPACE_LOOKUP_MS;
    let cut = false;
    const json = (bin: string, args: string[]) => {
      const timeout = Math.floor(end - performance.now());
      if (timeout <= 0) return void (cut = true);
      const r = spawnSync(bin, args, { encoding: "utf8", timeout, killSignal: "SIGKILL" });
      if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") cut = true;
      try {
        return JSON.parse(r.stdout);
      } catch {
        return null;
      }
    };
    const hc = process.env.HC_BIN || "hc";
    const spaces = json(process.env.HERDR_APP_BIN || "herdr-app", ["ls"])?.spaces;
    const found: typeof cache = {};
    for (const id of due) {
      let name = Array.isArray(spaces) ? spaces.find((x) => x?.id === id)?.name : undefined;
      if (typeof name !== "string" || !name) {
        const shell = json(hc, ["ls", "--json", "--label", `herdr.space=${id}`])?.terminals?.[0]?.address;
        name = shell ? json(hc, ["get", shell, "--json"])?.labels?.["bercail.space_name"] : undefined;
      }
      found[id] = { name: typeof name === "string" && name ? name : null, at: now };
    }
    if (cut) return Object.fromEntries(ids.map((id) => [id, (found[id] ?? cache[id])?.name ?? null]));
    Object.assign(cache, found);
    const tmp = `${file}.${process.pid}`;
    try {
      writeFileSync(tmp, JSON.stringify(cache) + "\n", { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      rmSync(tmp, { force: true });
    }
  }
  return Object.fromEntries(ids.map((id) => [id, cache[id]?.name ?? null]));
}

type Check = Awaited<ReturnType<typeof checkQuestion>>;

// checkQuestion runs its commands synchronously. Give each worker one card at a
// time so a slow repo holds up neither the other workers nor their next cards.
async function boardChecks(cards: Question[], checked: (index: number, check: Check) => void) {
  let next = 0;
  const work = async () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: "board" });
    try {
      while (next < cards.length) {
        const index = next++;
        worker.postMessage(cards[index]);
        const [check] = await once(worker, "message");
        checked(index, check);
      }
    } finally {
      await worker.terminate();
    }
  };
  await Promise.all(Array.from({ length: Math.min(cards.length, 6) }, work));
}

// "Waiting on you" for the board and Shep's reply, from the ledger alone: one line per
// card that waits on the person, named by its desk's Herdr space (else its job or folder),
// with its live check when not fresh and a two-way door's countdown. Its check skips
// beads (checkQuestion says why).
export async function decisions(snapshot: { questions: Question[] }, state: string, board = false) {
  const now = Date.now();
  const cut = (s: string, max: number) => {
    // eslint-disable-next-line no-control-regex
    const flat = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
    const chars = Array.from(flat);
    return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : flat;
  };
  const cards = snapshot.questions.filter(waiting);
  const names = spaceNames(
    state,
    cards.flatMap((q) => (q.target.space ? [q.target.space] : [])),
    now,
  );
  const line = (q: Question, check?: Check) => {
    const folder = (q.target.worktree ?? "").split("/").filter(Boolean).pop();
    const where = (q.target.space && names[q.target.space]) || q.target.issue || folder || q.target.topic;
    const parts = [`- ${cut(where, 64)}: ${cut(q.prompt, 100)}`];
    if (!check) parts.push("unchecked");
    else if (check.status !== "fresh")
      parts.push(check.status + (check.reasons.length ? `: ${cut(check.reasons.join(", "), 80)}` : ""));
    if (unsettled(q)) parts.push(`defaulted to ${cut(q.answer!.choice, 40)}, waits for your OK or Reverse`);
    else if (check && q.deadline && !rebaseNote(check) && door(q, () => mergesIn(check)).door === "two-way") {
      // The panel's countdown (bercail-shep's countdown()): a card that is not fresh never defaults.
      const ms = Date.parse(q.deadline) - now;
      const min = Math.floor(ms / 60000);
      const left =
        min < 1
          ? "under a minute"
          : min < 60
            ? `${min} min`
            : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
      parts.push(
        check.status === "fresh"
          ? `two-way door: defaults to ${cut(q.recommendation!.choice, 40)} ${ms > 0 ? `in ${left}` : "at Shep's next check"}`
          : `two-way door: ${ms > 0 ? `due in ${left}, but` : "past its deadline;"} it waits for you while it is ${check.status}`,
      );
    }
    return parts.join(" · ");
  };
  const lines = ["Decisions:"];
  for (const q of cards) lines.push(line(q, board ? undefined : await checkQuestion(q, { beads: false })));
  if (lines.length === 1) lines.push("- nothing");
  // The chains the person started: they wait on no one, so they are listed apart.
  const running = snapshot.questions.filter(landing);
  if (running.length) {
    lines.push("Landing:");
    for (const q of running) {
      const { step, detail } = landingOf(q);
      const what = step ? `${step}${detail ? `: ${cut(detail, 80)}` : ""}` : "picked; waiting for its worker";
      lines.push(`- ${cut(q.target.issue ?? q.target.topic, 64)}: ${cut(q.prompt, 100)} · ${what}`);
    }
  }
  if (!board) return lines.join("\n");
  // The board keeps stdout up to its deadline. Send the whole unchecked
  // block first, then one replacement line per completed check, as JSONL.
  console.log(JSON.stringify(lines));
  await boardChecks(cards, (index, check) => console.log(JSON.stringify([index + 1, line(cards[index]!, check)])));
}

if (parentPort && workerData === "board") {
  const port = parentPort;
  port.on("message", async (q: Question) => port.postMessage(await checkQuestion(q, { beads: false })));
} else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Shep questions: ${error.message}`);
    process.exitCode = 1;
  });
}
