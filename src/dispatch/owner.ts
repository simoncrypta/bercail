// Which live desk owns a task: found by its records and labels, and proven by
// its desk record, its Pi process and its session's claim and header.
import { basename, join } from "node:path";
import { Effect, Schema } from "effect";
import {
  exists,
  FileError,
  nodeMessage,
  readDirectory,
  readJson,
  readText,
  realPath,
  rename,
  writeText,
} from "../files.ts";
import { decodeFields, decodeRecord, loose, messageOf, nullable, parseJson } from "../json.ts";
import type { PlatformError } from "effect/PlatformError";
import { Processes } from "../platform/capabilities.ts";
import type { Unsupported } from "../platform/Platform.ts";
import { variable } from "../platform/env.ts";
import { closed, failed, owned, terminal, terminals } from "./history.ts";
import type { Handoff, Terminal } from "./history.ts";
import { bin, DispatchError, DryRun, fail, git, mainOf, processEnded, run, state } from "./host.ts";
import type { Creation, Owner } from "./model.ts";

const text = loose(Schema.String);
const number = loose(Schema.Number);
// desk-sessions/<desk>.json, as the desk's Pi writes it. Its fields only feed
// the checks below, which refuse when one is missing: loose is enough, but for
// the issue, whose absence lets a desk become a job's.
const DeskRecord = Schema.Struct({
  address: text,
  harness: text,
  issue: nullable(Schema.String),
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

// During a restart the desk record or foreground can still name a process that has ended.
const kernel = <A>(read: (processes: Processes["Service"]) => Effect.Effect<A, Unsupported | PlatformError>) =>
  Effect.flatMap(Processes, read).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.flatMap(DryRun, (dry) =>
        Effect.fail(
          error.reason._tag === "NotFound" ? processEnded(dry) : new FileError({ message: nodeMessage(error) }),
        ),
      ),
    ),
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

const recordPath = (address: string) =>
  Effect.gen(function* () {
    if (!/^[a-z0-9_-]+$/i.test(address)) {
      return yield* fail("invalid desk address");
    }
    return join(yield* state, "desk-sessions", `${address}.json`);
  });

// The session of a desk whose label names no issue and whose record names
// none or this one: a Pi that came back outside bercail's wrapper (Herdr's own
// resume, or /resume in a new desk), or one a dispatch half claimed. It may
// become the job's desk only on a session the job recorded.
const unclaimedSession = (t: Terminal, id: string) =>
  Effect.gen(function* () {
    if (t.labels?.["bercail.issue"]) {
      return null;
    }
    const r = yield* Effect.flatMap(recordPath(String(t.address)), readJson).pipe(
      Effect.flatMap(decodeRecord(DeskRecord, "")),
      Effect.orElseSucceed(() => null),
    );
    return r && (!r.issue || r.issue === id) && r.session ? r.session : null;
  });

// Whether pid is the terminal's foreground process or one of its ancestors.
const fronts = (t: Terminal, pid: number) =>
  Effect.gen(function* () {
    let foreground = t.foreground?.pid;
    for (let depth = 0; foreground && foreground !== pid && depth < 32; depth++) {
      const above = foreground;
      foreground = yield* kernel((p) => p.parent(above));
    }
    return foreground === pid;
  });

const notYet = (message: string) => new DispatchError({ message, starting: true });

const verify = (repo: string, candidate: Terminal, id: string) =>
  Effect.gen(function* () {
    const address = String(candidate.address);
    const path = yield* recordPath(address);
    if (!(yield* exists(path))) {
      return yield* notYet(`missing desk record for ${address}; no replacement was started`);
    }
    const r = yield* Effect.flatMap(
      readJson(path),
      decodeRecord(DeskRecord, `desk record ${path} cannot be read; no replacement was started`),
    );
    const t = yield* terminal(repo, address);
    const { pid, space, session, start_ticks: ticks, cwd } = r;
    const stale = `stale or unsupported visible owner ${address}; inspect its record/profile, do not replace it`;
    // The job's, or not yet in record or label (findOwner takes that only on the job's recorded session).
    const issues = [r.issue ?? "", t.labels?.["bercail.issue"] ?? ""];
    const claimed = issues.every((issue) => issue === id);
    if (
      t.state !== "live" ||
      r.harness !== "pi" ||
      !issues.every((issue) => issue === id || !issue) ||
      r.address !== address ||
      t.labels?.["bercail.role"] !== "agent" ||
      t.labels["bercail.shep"] === "bg" ||
      t.labels["bercail.space"] !== space ||
      !space ||
      pid === undefined ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !session ||
      cwd === undefined
    ) {
      return yield* fail(stale);
    }
    // The desk wrapper writes the record before Pi runs; Pi adds these.
    if (r.follow_up !== 1 || !ticks) {
      return yield* notYet(stale);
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
    if (!(yield* fronts(t, pid))) {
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
    // Pi creates the file at its first prompt, seconds after its claim, then writes it line by line.
    const header = yield* readText(r.session_file).pipe(
      Effect.flatMap((content) => parseJson(content.split("\n")[0])),
      Effect.mapError((error) => notYet(messageOf(error))),
      Effect.flatMap(decodeRecord(Header, "original persisted session header mismatch")),
    );
    if (header.type !== "session" || header.id !== session || (yield* realOr(header.cwd)) !== (yield* realPath(cwd))) {
      return yield* fail("original persisted session header mismatch");
    }
    const desk = {
      desk: address,
      space,
      cwd: yield* realPath(cwd),
      session,
      session_file: yield* realPath(r.session_file),
      pid,
      start_ticks: ticks,
    };
    return { desk, claimed, record: path };
  });

// What a desk findOwner took as the job's still lacks: the issue in its record
// or its label. Its watcher delivers only a follow-up for the record's issue,
// and question cards and the next dispatch read both.
export interface Unclaimed {
  readonly record: string;
  readonly owner: Owner;
}

// Writes the job into the desk's record and label, as a spawn would have, once
// the dispatch is accepted. Either may be done already: a retry finishes it.
// Each write first checks the desk is still the Pi findOwner verified, and
// names no other job: a restart since then is left alone.
export const claim = (repo: string, { record, owner }: Unclaimed, id: string) =>
  Effect.gen(function* () {
    if (yield* DryRun) {
      return;
    }
    // Both markers name this job or none, and the terminal still fronts the
    // verified Pi: its record and its process. Checked again before each write.
    const still = Effect.gen(function* () {
      const value = yield* readJson(record);
      const r = yield* decodeRecord(DeskRecord, `desk record ${record} cannot be read; nothing was queued`)(value);
      const t = yield* terminal(repo, owner.desk);
      const label = t.labels?.["bercail.issue"];
      const ticks = yield* processTicks(owner.pid).pipe(Effect.orElseSucceed(() => ""));
      if (
        r.address !== owner.desk ||
        r.pid !== owner.pid ||
        r.start_ticks !== owner.start_ticks ||
        r.session !== owner.session ||
        (r.issue && r.issue !== id) ||
        t.state !== "live" ||
        (label && label !== id) ||
        ticks !== owner.start_ticks ||
        !(yield* fronts(t, owner.pid).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* fail(`desk ${owner.desk} changed since it was verified; dispatch again, nothing was queued`);
      }
      return { value, recorded: r.issue === id, labelled: label === id };
    });
    const before = yield* still;
    if (!before.recorded) {
      const tmp = `${record}.dispatch-${owner.desk}`;
      yield* writeText(tmp, `${JSON.stringify(Object.assign({}, before.value, { issue: id }))}\n`, { mode: 0o600 });
      yield* rename(tmp, record);
    }
    if (!(yield* still).labelled) {
      yield* run(yield* bin("hc"), ["label", owner.desk, `bercail.issue=${id}`], repo);
    }
  });

// What findOwner holds the live desk to: the owner a follow-up bound, or the desk a started creation names.
type Bound = Pick<Owner, "desk" | "space" | "cwd" | "session" | "branch" | "resumed_from"> & {
  readonly session_file?: string;
};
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
    // The desks the job recorded: the one it bound or a creation started, else its handoffs'.
    const known: ReadonlyArray<Bound> = saved
      ? [saved]
      : yield* Effect.forEach(
          handoffs.filter((r) => started(r) && r.session && r.path),
          (r) =>
            Effect.map(realOr(r.path).pipe(Effect.orElseSucceed(() => r.path ?? "")), (cwd) => ({
              desk: r.desk ?? "",
              space: r.space ?? "",
              cwd,
              session: r.session ?? "",
              branch: r.branch ?? "",
            })),
        );
    const candidates = yield* Effect.filter(yield* live(repo), (t) =>
      Effect.gen(function* () {
        if (saved?.desk === t.address || handoffs.some((r) => r.desk === t.address)) {
          return true;
        }
        // Labels find candidates, never establish ownership.
        if (t.labels?.["bercail.issue"] !== id) {
          const session = yield* unclaimedSession(t, id);
          return known.some((r) => r.session === session);
        }
        return yield* mainOf(t.cwd ?? "").pipe(
          Effect.map((main) => main === repo),
          Effect.orElseSucceed(() => false),
        );
      }),
    );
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
    const { desk, claimed, record } = yield* verify(repo, candidates[0], id);
    // A Pi on a recorded desk's session, space and checkout under another terminal
    // resumed that desk: it is the job's desk once no terminal of the old one is live.
    const resumed = known.find(
      (r) =>
        r.desk !== desk.desk &&
        r.session === desk.session &&
        (!r.session_file || r.session_file === desk.session_file) &&
        r.space === desk.space &&
        r.cwd === desk.cwd,
    );
    if (!claimed && !resumed && !known.some((r) => r.desk === desk.desk && r.session === desk.session)) {
      return yield* fail(
        `stale or unsupported visible owner ${desk.desk}; inspect its record/profile, do not replace it`,
      );
    }
    // The owner is the desk: its terminal, space and checkout. A restore changes
    // its process, and a new Pi session in that terminal (/new, a restart) its session.
    const identity = ["desk", "space", "cwd"] as const;
    if (!resumed && saved && identity.some((key) => desk[key] !== saved[key])) {
      return yield* changedOwner;
    }
    // Gone: a terminal still live there, agent or not, may hold work.
    if (resumed && (yield* terminals(repo)).some((t) => t.state === "live" && t.address === resumed.desk)) {
      return yield* fail(
        `recorded desk ${resumed.desk} is still live but not a verifiable desk, and desk ${desk.desk} runs its session; inspect them, no follow-up queued`,
      );
    }
    const from = resumed
      ? [...(resumed.resumed_from ?? []), resumed.desk]
      : saved?.desk === desk.desk
        ? (saved.resumed_from ?? [])
        : [];
    const mine = (address: string | null | undefined) => address === desk.desk || from.includes(address ?? "");
    const warnings: Array<string> = [];
    if (resumed) {
      warnings.push(
        `Desk ${desk.desk} runs session ${desk.session} of desk ${resumed.desk}, which is gone; it is now ${id}'s desk.`,
      );
    }
    const before = saved?.session ?? handoffs.findLast((r) => r.desk === desk.desk && started(r))?.session;
    if (before && before !== desk.session) {
      warnings.push(
        `Desk ${desk.desk} now runs session ${desk.session}, not ${before}; the follow-up goes to the new session, which may not hold the old one's context.`,
      );
    }
    const checkoutBranch = yield* git(desk.cwd, "branch", "--show-current");
    const branch = saved?.branch ?? handoffs.find((r) => r.branch)?.branch ?? checkoutBranch;
    const owner: Owner = { ...desk, branch, ...(from.length ? { resumed_from: from } : undefined) };
    for (const [i, r] of handoffs.entries()) {
      if ((r.desk && !mine(r.desk)) || (r.branch && r.branch !== branch) || (yield* realOr(r.path)) !== owner.cwd) {
        return yield* conflict;
      }
      // A desk's own handoff named the session it started with; the desk may have opened another since.
      const session = r.session && r.session !== owner.session && !(mine(r.desk) && started(r));
      if (!session && !(r.space && r.space !== owner.space)) {
        continue;
      }
      // A partial line's pinned session and space name nothing once a later spawn
      // of the issue followed it and its space is closed (closed fails while open),
      // or that spawn started this desk in it: the space is then the desk's.
      const later = handoffs.slice(i + 1);
      if (!failed(r) || !later.some((l) => l.issue === r.issue)) {
        return yield* conflict;
      }
      if (!later.some((l) => started(l) && mine(l.desk) && l.space === r.space)) {
        yield* closed(repo, [r]);
      }
    }
    // The watcher delivers on the branch dispatch saw, so a follow-up needs one.
    if (!checkoutBranch) {
      return yield* fail(`desk ${owner.desk} is on a detached HEAD; no follow-up queued until it is on a branch`);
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
    if (checkoutBranch !== branch) {
      warnings.push(
        `Desk ${owner.desk} is on ${checkoutBranch}, not ${branch}; the follow-up reaches it there, and the desk picks which PR or work it is for.`,
      );
    }
    const unclaimedDesk: Unclaimed | undefined = claimed ? undefined : { record, owner };
    return {
      owner,
      checkoutBranch,
      ...(unclaimedDesk ? { unclaimed: unclaimedDesk } : undefined),
      ...(warnings.length ? { warning: warnings.join(" ") } : undefined),
    };
  });

const started = (r: Handoff) => r.desk && r.ok !== false && r.agent_started !== false;

const changedOwner = fail(
  "original desk, space or checkout changed; no request or authority transfers to a replacement",
);
const conflict = fail(
  "original handoff mapping conflicts with the live session/space/branch; no adoption or replacement",
);
