// Which live desk owns a task: found by its records and labels, and proven by
// its desk record, its Pi process and its session's claim and header.
import { basename, join } from "node:path";
import { Effect, Schema } from "effect";
import { stackContains } from "../../bstack/pi/extensions/guard.ts";
import { exists, FileError, nodeMessage, readDirectory, readJson, readText, realPath } from "../files.ts";
import { decodeFields, decodeRecord, loose, nullable, parseJson } from "../json.ts";
import type { PlatformError } from "effect/PlatformError";
import { Processes } from "../platform/capabilities.ts";
import type { Unsupported } from "../platform/Platform.ts";
import { variable } from "../platform/env.ts";
import { closed, failed, owned, terminal, terminals } from "./history.ts";
import type { Handoff, Terminal } from "./history.ts";
import { fail, git, mainOf, state } from "./host.ts";
import type { Creation, Owner } from "./model.ts";

const text = loose(Schema.String);
const number = loose(Schema.Number);
// desk-sessions/<desk>.json, as the desk's Pi writes it. Its fields only feed
// the checks below, which refuse when one is missing: loose is enough.
const DeskRecord = Schema.Struct({
  address: text,
  harness: text,
  issue: text,
  space: text,
  pid: number,
  session: text,
  session_file: text,
  follow_up: number,
  start_ticks: text,
  cwd: text,
});
// open-sessions/<pid>.json: the sessions a live Pi has open. A pid or start
// time of another type was never a live claim; sessions that are not a list fail.
const Claim = Schema.Struct({ pid: number, start_ticks: text, sessions: nullable(Schema.Array(Schema.Unknown)) });
const claimOf = (path: string) =>
  Effect.flatMap(
    readJson(path),
    decodeRecord(Claim, `session claim ${path} cannot be read; inspect it before continuing the original session`),
  );
const Header = Schema.Struct({ type: text, id: text, cwd: text });

// A /proc read, failing with Node's message as the old readFileSync did.
const kernel = <A>(read: (processes: Processes["Service"]) => Effect.Effect<A, Unsupported | PlatformError>) =>
  Effect.flatMap(Processes, read).pipe(
    Effect.catchTag("PlatformError", (error) => Effect.fail(new FileError({ message: nodeMessage(error) }))),
  );
export const processTicks = (pid: number) => kernel((p) => p.startTicks(pid));
// Whether pid runs a Pi binary, still named after an upgrade removed it.
export const isPi = (pid: number) => kernel((p) => Effect.map(p.exe(pid), (exe) => basename(exe) === "pi"));

// Every live terminal in this repository's checkouts, as hc get prints it.
export const terminalsIn = (repo: string) =>
  Effect.gen(function* () {
    // hc ls is a summary with no labels. Read candidates from this repository,
    // then verify their complete records; never infer absence from summary fields.
    const here = yield* Effect.filter(yield* terminals(repo), (t) =>
      t.state !== "live" || !t.cwd
        ? Effect.succeed(false)
        : mainOf(t.cwd).pipe(
            Effect.map((main) => main === repo),
            Effect.orElseSucceed(() => false),
          ),
    );
    const full = yield* Effect.forEach(here, (t) => terminal(repo, String(t.address)));
    return full.filter((t) => t.state === "live");
  });

export const live = (repo: string) =>
  Effect.map(terminalsIn(repo), (all) =>
    all.filter((t) => t.labels?.["bercail.role"] === "agent" && t.labels["bercail.shep"] !== "bg"),
  );

const realOr = (path: string | null | undefined) => realPath(path ?? "");

const verify = (repo: string, candidate: Terminal, id: string) =>
  Effect.gen(function* () {
    const address = String(candidate.address);
    if (!/^[a-z0-9_-]+$/i.test(address)) {
      return yield* fail("invalid desk address");
    }
    const path = join(yield* state, "desk-sessions", `${address}.json`);
    if (!(yield* exists(path))) {
      return yield* fail(`missing desk record for ${address}; no replacement was started`);
    }
    const r = yield* Effect.flatMap(
      readJson(path),
      decodeRecord(DeskRecord, `desk record ${path} cannot be read; no replacement was started`),
    );
    const t = yield* terminal(repo, address);
    const { pid, space, session, start_ticks: ticks, cwd } = r;
    const stale = `stale or unsupported visible owner ${address}; inspect its record/profile, do not replace it`;
    if (
      t.state !== "live" ||
      r.harness !== "pi" ||
      r.issue !== id ||
      r.address !== address ||
      t.labels?.["bercail.role"] !== "agent" ||
      t.labels["bercail.shep"] === "bg" ||
      t.labels["bercail.issue"] !== id ||
      t.labels["bercail.space"] !== space ||
      !space ||
      pid === undefined ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !session ||
      r.follow_up !== 1 ||
      !ticks ||
      cwd === undefined
    ) {
      return yield* fail(stale);
    }
    if ((yield* realOr(t.cwd)) !== (yield* realPath(cwd)) || (yield* mainOf(cwd)) !== repo) {
      return yield* fail(stale);
    }
    if ((yield* processTicks(pid)) !== ticks) {
      return yield* fail(`stale process for ${address}`);
    }
    if (!(yield* isPi(pid)) || (yield* kernel((p) => p.cwd(pid))) !== (yield* realPath(cwd))) {
      return yield* fail("record does not name a live Pi in the original checkout");
    }
    let foreground = t.foreground?.pid;
    for (let depth = 0; foreground && foreground !== pid && depth < 32; depth++) {
      const above = foreground;
      foreground = yield* kernel((p) => p.parent(above));
    }
    if (foreground !== pid) {
      return yield* fail("record PID is not the visible desk's foreground Pi/ancestor");
    }
    const runtime = yield* variable("XDG_RUNTIME_DIR");
    const claims = runtime && join(runtime, "bercail/open-sessions");
    // A claim file holding null was no claim, as `!claim` read it.
    const claim =
      claims &&
      (yield* Effect.flatMap(
        readJson(join(claims, `${pid}.json`)),
        decodeFields(Claim, "original live session claim/file missing or stale"),
      ));
    if (
      !claims ||
      !claim ||
      claim.pid !== pid ||
      claim.start_ticks !== ticks ||
      !claim.sessions?.includes(session) ||
      !r.session_file
    ) {
      return yield* fail("original live session claim/file missing or stale");
    }
    for (const file of (yield* readDirectory(claims)).filter((f) => f.endsWith(".json"))) {
      const other = yield* claimOf(join(claims, file));
      const otherPid = other.pid;
      if (
        otherPid === pid ||
        otherPid === undefined ||
        !Number.isSafeInteger(otherPid) ||
        !other.sessions?.includes(session)
      ) {
        continue;
      }
      const active = yield* Effect.gen(function* () {
        return (yield* processTicks(otherPid)) === other.start_ticks && (yield* isPi(otherPid));
      }).pipe(Effect.orElseSucceed(() => false));
      if (active) {
        return yield* fail(
          "ambiguous exact-session process claims, independent of role labels; stop the competing writer before continuing the original session",
        );
      }
    }
    const header = yield* readText(r.session_file).pipe(
      Effect.flatMap((content) => parseJson(content.split("\n")[0])),
      Effect.flatMap(decodeRecord(Header, "original persisted session header mismatch")),
    );
    if (header.type !== "session" || header.id !== session || (yield* realOr(header.cwd)) !== (yield* realPath(cwd))) {
      return yield* fail("original persisted session header mismatch");
    }
    return {
      desk: address,
      space,
      cwd: yield* realPath(cwd),
      session,
      session_file: yield* realPath(r.session_file),
      pid,
      start_ticks: ticks,
    };
  });

// What findOwner holds the live desk to: the owner a follow-up bound, or the desk a started creation names.
type Bound = Pick<Owner, "desk" | "space" | "cwd" | "session" | "branch">;
const Started = Schema.Struct({ desk: text, space: text, path: text, session: text, branch: text });

// The desk a started creation's spawn printed, for a task no follow-up has
// bound yet; none when the creation did not start or names no complete desk.
export const startedOwner = (creation: Creation | undefined, branch: string) =>
  Effect.gen(function* () {
    if (creation?.status !== "started") {
      return undefined;
    }
    const r = yield* decodeFields(
      Started,
      "the task's creation result cannot be read; inspect it, no transfer to a replacement",
    )(creation.result);
    if (!r.desk || !r.space || !r.path || !r.session) {
      return undefined;
    }
    const cwd = yield* realPath(r.path).pipe(Effect.orElseSucceed(() => r.path ?? ""));
    const bound: Bound = { desk: r.desk, space: r.space, cwd, session: r.session, branch: r.branch || branch };
    return bound;
  });

// The live desk that owns the task, or null when none is live: its records
// then name a gone owner, or no owner at all. A recorded desk whose terminal is
// still live is not gone, whatever its labels say.
export const findOwner = (
  repo: string,
  id: string,
  target: string,
  saved: Bound | null | undefined,
  fork: boolean,
  history: ReadonlyArray<Handoff>,
) =>
  Effect.gen(function* () {
    const handoffs = owned(history, id, target, fork);
    const lost = handoffs.find((r) => r.unresolved);
    if (lost) {
      const path = String(lost.path);
      return yield* fail(
        `the checkout ${path} of ${lost.desk ? `desk ${lost.desk}` : id} is gone, and bercail cleanup did not retire it. Once nothing was lost there, run it alone (the guard asks the person on a Decisions card, or runs it where the repo's shep_may_run lists cleanup): bercail cleanup --gone '${path.replaceAll("'", String.raw`'\''`)}', then dispatch again`,
      );
    }
    const candidates = yield* Effect.filter(yield* live(repo), (t) => {
      if (saved?.desk === t.address || handoffs.some((r) => r.desk === t.address)) {
        return Effect.succeed(true);
      }
      // Labels find candidates, never establish ownership.
      if (t.labels?.["bercail.issue"] !== id) {
        return Effect.succeed(false);
      }
      return mainOf(t.cwd ?? "").pipe(
        Effect.map((main) => main === repo),
        Effect.orElseSucceed(() => false),
      );
    });
    if (candidates.length > 1) {
      return yield* fail(
        `ambiguous owners ${candidates.map((t) => String(t.address)).join(", ")}; reconcile the original desks explicitly, no launch occurred`,
      );
    }
    if (!candidates.length) {
      const recorded = new Set([saved?.desk, ...handoffs.map((r) => r.desk)].filter(Boolean));
      const still = !recorded.size
        ? []
        : (yield* terminals(repo))
            .filter((t) => t.state === "live" && recorded.has(t.address))
            .map((t) => String(t.address));
      if (still.length) {
        return yield* fail(
          `recorded desk ${still.join(", ")} is still live but not a verifiable desk; inspect it, no adoption or launch occurred`,
        );
      }
      return null;
    }
    const desk = yield* verify(repo, candidates[0], id);
    // The owner is the desk: its terminal, space and checkout. A restore changes
    // its process, and a new Pi session in that terminal (/new, a restart) its session.
    const identity = ["desk", "space", "cwd"] as const;
    if (saved && identity.some((key) => desk[key] !== saved[key])) {
      return yield* changedOwner;
    }
    const warnings: Array<string> = [];
    const before = saved?.session ?? handoffs.findLast((r) => r.desk === desk.desk && started(r))?.session;
    if (before && before !== desk.session) {
      warnings.push(
        `Desk ${desk.desk} now runs session ${desk.session}, not ${before}; the follow-up goes to the new session, which may not hold the old one's context.`,
      );
    }
    const checkoutBranch = yield* git(desk.cwd, "branch", "--show-current");
    const branch = saved?.branch ?? handoffs.find((r) => r.branch)?.branch ?? checkoutBranch;
    const owner: Owner = { ...desk, branch };
    for (const [i, r] of handoffs.entries()) {
      if (
        (r.desk && r.desk !== owner.desk) ||
        (r.branch && r.branch !== branch) ||
        (yield* realOr(r.path)) !== owner.cwd
      ) {
        return yield* conflict;
      }
      // A desk's own handoff named the session it started with; the desk may have opened another since.
      const session = r.session && r.session !== owner.session && !(r.desk === owner.desk && started(r));
      if (!session && !(r.space && r.space !== owner.space)) {
        continue;
      }
      // A partial line's pinned session and space name nothing once a later spawn
      // of the issue followed it and its space is closed; closed fails while open.
      if (!failed(r) || !handoffs.slice(i + 1).some((l) => l.issue === r.issue)) {
        return yield* conflict;
      }
      yield* closed(repo, [r]);
    }
    if (checkoutBranch !== branch) {
      const refused = saved ? changedOwner : conflict;
      const handoff = handoffs.findLast((r) => r.desk === owner.desk && started(r));
      if (
        !checkoutBranch ||
        handoff?.branch !== branch ||
        handoff.retirementTied ||
        (handoff.repo && handoff.repo !== repo) ||
        (handoff.git !== "gh" && handoff.git !== "gt")
      ) {
        return yield* refused;
      }
      const refs = yield* git(
        owner.cwd,
        "show-ref",
        "--verify",
        "--hash",
        "--",
        `refs/heads/${branch}`,
        `refs/heads/${checkoutBranch}`,
      ).pipe(Effect.orElseSucceed(() => ""));
      const common = yield* git(owner.cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
      if (!refs || !(yield* Effect.promise(() => stackContains(common, handoff.git, branch, checkoutBranch)))) {
        return yield* refused;
      }
      // A separately handed-off branch remains the other desk's even if it switched away.
      const latest = new Map<string, Handoff>();
      for (const r of history) {
        if (r.path && !r.unresolved && started(r)) {
          latest.set(r.path, r);
        }
      }
      for (const r of latest.values()) {
        if (r.branch === checkoutBranch && (yield* realOr(r.path)) !== owner.cwd) {
          return yield* fail(
            `${checkoutBranch} belongs to desk ${String(r.desk)} in ${String(r.path)}; no follow-up queued`,
          );
        }
      }
      warnings.push(
        `Desk ${owner.desk} is on ${checkoutBranch}, not ${branch}, a branch in ${branch}'s stack; the follow-up reaches it there, and the desk picks which PR it is for.`,
      );
    }
    return { owner, checkoutBranch, ...(warnings.length ? { warning: warnings.join(" ") } : undefined) };
  });

const started = (r: Handoff) => r.desk && r.ok !== false && r.agent_started !== false;

const changedOwner = fail(
  "original desk, space, checkout or branch changed; no request or authority transfers to a replacement",
);
const conflict = fail(
  "original handoff mapping conflicts with the live session/space/branch; no adoption or replacement",
);
