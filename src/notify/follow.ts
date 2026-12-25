// The desk follower: it reads `hc events` for the desk agents (hc terminals
// labelled bercail.role=agent) and queues each finish or block for Shep, with
// a current source projection beside the inbox (inbox.ts).
//
// hc sends one snapshot, then an `event` per changed fact (status, title,
// finished, ...), heartbeats, and a fresh snapshot after `missed`. Statuses
// live in memory: a desk seen for the first time has no previous status, so no
// historical transition is invented.
import { Clock, Effect, FileSystem, Schema, Stream } from "effect";
import { bin } from "../dispatch/host.ts";
import { messageOf } from "../json.ts";
import { Host, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import type { Agent, Kind, SourceRow } from "./inbox.ts";
import { enqueue, inboxDir, isoNow, writeSourceState } from "./inbox.ts";
import type { Json } from "./lookups.ts";
import {
  at,
  blockedPrompt,
  cutToolCall,
  deskInfo,
  guardReloadSince,
  hc,
  isArray,
  isObject,
  or,
  parse,
  spaceInfo,
  text,
} from "./lookups.ts";

// previous status -> current status => finished | blocked | none.
// hc reports `done` for an agent that finished unseen and `idle` once seen, so
// done -> idle (Simon looked at it) is not a second finish. `error` is a run
// that stopped on an error Pi does not retry: the desk waits on someone.
const classify = (prev: string, cur: string): Kind | "none" => {
  if (prev === cur) {
    return "none";
  }
  if (cur === "blocked" || cur === "error") {
    return "blocked";
  }
  return (cur === "done" || cur === "idle") && (prev === "working" || prev === "blocked") ? "finished" : "none";
};

// What one `hc events` line says:
//   snapshot  a whole snapshot starts (top level, or under params for `missed`
//             and other notifications)
//   desk      a live desk in that snapshot, with its bercail labels and hc's turn count
//   event     an `event` notification: one fact changed; a `turn` event has
//             hc's new turn, right after the status that left working
// Heartbeats, anything malformed, and a snapshot with any malformed terminal give nothing.
type Row =
  | { readonly kind: "snapshot" }
  | ({ readonly kind: "desk"; readonly address: string; readonly status: string; readonly turn: string } & Labels)
  | {
      readonly kind: "event";
      readonly type: string;
      readonly address: string;
      readonly status: string;
      readonly app: string;
      readonly msg: string;
      readonly title: string;
      readonly seq: string;
      readonly turn: string;
    };

// Where a desk is and which job it runs, as its terminal's labels say.
interface Labels {
  readonly app: string;
  readonly space: string;
  readonly cwd: string;
  readonly title: string;
  readonly issue: string;
  readonly issueTitle: string;
  readonly shep: string;
}

// A field as one line: tabs and newlines become spaces.
const field = (value: Json | undefined): string =>
  text(value ?? null)
    .replaceAll(/[\t\n]/g, " ")
    .replaceAll("\u001f", " ");

const optionalString = (value: Json | undefined) => value === undefined || value === null || typeof value === "string";
const validStatus = (value: Json | undefined) =>
  value === undefined ||
  value === null ||
  (isObject(value) && optionalString(value.state) && optionalString(value.app));
const validTerminal = (value: Json) => {
  if (!isObject(value)) {
    return false;
  }
  const labels = or(value.labels, {});
  return (
    typeof value.address === "string" &&
    value.address !== "" &&
    typeof value.state === "string" &&
    isObject(labels) &&
    Object.values(labels).every(optionalString) &&
    optionalString(value.cwd) &&
    validStatus(value.status)
  );
};

// A terminal as hc describes it, in a snapshot or from hc get.
const deskOf = (
  terminal: Json,
): Labels & { readonly address: string; readonly status: string; readonly turn: string } => {
  const label = (key: string) => field(or(at(at(terminal, "labels"), key), ""));
  return {
    address: field(at(terminal, "address")),
    status: field(or(at(at(terminal, "status"), "state"), "")),
    app: field(or(at(at(terminal, "status"), "app"), or(at(at(terminal, "foreground"), "name"), ""))),
    space: label("bercail.space"),
    cwd: field(or(at(terminal, "cwd"), "")),
    title: field(or(at(terminal, "title"), "")),
    issue: label("bercail.issue"),
    issueTitle: label("bercail.issue_title"),
    shep: label("bercail.shep"),
    turn: field(or(at(terminal, "turn"), 0)),
  };
};

// bercail's scratch root (lib/scratch.sh) and the temp dir, as written and
// resolved. A desk agent in one is taken for a test's on the real hc, and
// Shep does not hear of it: a desk that needs its notices works elsewhere.
const scratchRoots = Effect.gen(function* () {
  const { uid } = yield* Host;
  const fs = yield* FileSystem.FileSystem;
  const scratch = (yield* variable("BERCAIL_SCRATCH_ROOT")) ?? (uid === undefined ? "" : `/var/tmp/bercail-${uid}`);
  const tmp = (yield* variable("TMPDIR")) ?? "/tmp";
  const roots = [scratch, tmp].flatMap((root) => root.replace(/\/+$/, "") || []);
  const resolved = yield* Effect.forEach(roots, (root) => fs.realPath(root).pipe(Effect.orElseSucceed(() => root)));
  return [...new Set([...roots, ...resolved])];
});

const under = (roots: ReadonlyArray<string>, path: string) =>
  roots.some((root) => path === root || path.startsWith(`${root}/`));

const isLiveAgent = (terminal: Json, roots: ReadonlyArray<string>) =>
  at(at(terminal, "labels"), "bercail.role") === "agent" &&
  at(terminal, "state") === "live" &&
  !under(roots, field(or(at(terminal, "cwd"), "")));

const snapshot = (terminals: ReadonlyArray<Json>, roots: ReadonlyArray<string>): ReadonlyArray<Row> =>
  terminals.every(validTerminal)
    ? [
        { kind: "snapshot" },
        ...terminals.flatMap((t) => (isLiveAgent(t, roots) ? [{ kind: "desk" as const, ...deskOf(t) }] : [])),
      ]
    : [];

// hc's sequence numbers may pass 2^53, where a JS number rounds: keep each
// one's own digits, by the object that holds it, as jq printed them.
const seqText = new WeakMap<object, string>();
function keepSeq(this: unknown, key: string, value: unknown, context?: { readonly source?: string }) {
  if (key === "seq" && typeof value === "number" && typeof this === "object" && this !== null && context?.source) {
    seqText.set(this, context.source);
  }
  return value;
}

const rows = (line: string, roots: ReadonlyArray<string>): ReadonlyArray<Row> => {
  const value = parse(line, keepSeq);
  if (!isObject(value)) {
    return [];
  }
  if (isArray(value.terminals)) {
    return snapshot(value.terminals, roots);
  }
  const params = value.params;
  if (params !== undefined && params !== null && !isObject(params)) {
    return [];
  }
  const nested = at(params, "terminals");
  if (isArray(nested)) {
    return snapshot(nested, roots);
  }
  if (value.method !== "event" || !isObject(params) || typeof params.terminal !== "string") {
    return [];
  }
  const data = isObject(params.data) ? params.data : {};
  const status = isObject(data.status) ? data.status : {};
  if (params.type === "status" && !validStatus(data.status)) {
    return [];
  }
  return [
    {
      kind: "event",
      type: field(or(params.type, "")),
      address: field(params.terminal),
      status: field(or(status.state, "")),
      app: field(or(status.app, "")),
      msg: field(or(status.msg, "")),
      title: field(or(data.title, params.type === "title" && typeof params.data === "string" ? params.data : "")),
      seq: typeof params.seq === "number" ? (seqText.get(params) ?? field(params.seq)) : "",
      turn: params.type === "turn" && typeof data.turn === "number" ? field(data.turn) : "",
    },
  ];
};

const role = (shep: string): Agent["role"] => (shep === "bg" ? "shep-bg" : "desk");
const orNull = (value: string) => (value === "" ? null : value);

// How a run ends, or a desk rests: any other status is work or a prompt.
const RESTS = new Set(["done", "idle", "error"]);

// What Pi says while it compacts. In a run, it says it works again before the
// run ends; a desk that rests right after this had no run, so nothing finished.
const COMPACTING = "Compacting context";

// How long after its turn ended for the guard's reload a desk has to go on
// before its finish is sent. It takes a few seconds; hc's heartbeat, every
// 15 s, moves a quiet stream past it.
const RELOAD_WAIT = 60_000;

// Background Shep queues its own finish. A resting source row would let
// Shep reconstruct a second one even without a follower event.
const bgFinish = (desk: Labels, status: string) => desk.shep === "bg" && RESTS.has(status);

// The agent an event names.
const agentOf = (
  change: Labels & { readonly address: string; readonly turn: number },
  prev: string,
  status: string,
): Agent => ({
  address: change.address,
  app: orNull(change.app),
  status,
  previous_status: orNull(prev),
  title: orNull(change.title),
  role: role(change.shep),
  turn: change.turn,
});

// A desk hc shows idle or done whose Pi session ends on a tool call with no
// result, most likely because the Pi that ran it went away (a Herdr core
// restart, say) and the one resumed on that session sits idle. One event per
// cut call. The status may be older than the session read, and the record
// older than the desk: hc must still say idle or done, for the Pi the record
// names.
const deskCut = (
  change: Labels & { readonly address: string; readonly prev: string; readonly status: string; readonly turn: number },
) =>
  Effect.gen(function* () {
    const cut = yield* cutToolCall(change.address, change.cwd);
    if (cut === undefined) {
      return;
    }
    const terminal = yield* hc("get", change.address, "--json");
    const now = at(at(terminal, "status"), "state");
    const pid = or(at(at(terminal, "foreground"), "pid"), or(at(terminal, "pid"), null));
    if ((now !== "idle" && now !== "done") || pid === null || pid !== cut.pid) {
      return;
    }
    const space = yield* spaceInfo(change.space, change.cwd);
    const desk = yield* deskInfo(change.cwd, change.app, change.issue, change.issueTitle);
    const agent = agentOf(change, change.prev, change.status);
    yield* enqueue("cut", agent, space, desk, `${change.address}:cut:${cut.call}:${process.pid}`);
  });

// One desk changed status: classify it and queue it for Shep. SEQ is hc's
// sequence number of the status event, when it had one. TURN is hc's turn
// for that status, so Shep tells this finish from the desk's others. PROMPT
// names a block (blockedPrompt), or is `stale` when hc no longer shows it:
// then only a provider error's episode goes. ENDED is when the turn ended, in
// ms, for a finish that waited: it names the event, so two followers that waited
// for one turn end write one file.
export const deskChanged = (
  change: Labels & {
    readonly address: string;
    readonly prev: string;
    readonly status: string;
    readonly turn: number;
    readonly seq?: string;
    readonly prompt?: string;
    readonly ended?: number;
  },
) =>
  Effect.gen(function* () {
    const { address, prev, status, seq = "", prompt = "", ended } = change;
    let kind = classify(prev, status);
    if (kind === "none") {
      return;
    }
    const agent = agentOf(change, prev, status);
    const space = yield* spaceInfo(change.space, change.cwd);
    const desk = yield* deskInfo(change.cwd, change.app, change.issue, change.issueTitle);
    // Keep distinct stream events apart even when queued in the same second.
    const seconds = Math.floor((ended ?? (yield* Clock.currentTimeMillis)) / 1000);
    let eventId = `${address}:${kind}:${seconds}${seq === "" ? "" : `.${seq}`}:${process.pid}`;
    const providerError = at(desk.result ?? undefined, "provider_error");
    if (at(providerError, "completion") === "incomplete") {
      kind = "blocked";
      const episode = or(at(providerError, "episode_id"), "");
      if (episode !== "") {
        eventId = `provider-error:${text(episode)}:blocked`;
      }
    } else if (prompt === "stale" || bgFinish(change, status)) {
      return;
    } else if (kind === "blocked" && prompt !== "") {
      eventId = `${address}:blocked:${prompt}:${process.pid}`;
    }
    // A provider error's block names its prompt too, as its source row does.
    const block = prompt === "" || prompt === "stale" ? undefined : prompt;
    yield* enqueue(kind, block === undefined ? agent : { ...agent, block }, space, desk, eventId);
  });

const isSeq = /^[1-9][0-9]{0,15}$/;

// Read `hc events` lines; queue each desk's status changes for Shep, and
// rewrite the source projection after each line that changed it.
export const follow = <E, R>(lines: Stream.Stream<string, E, R>) =>
  Effect.gen(function* () {
    const roots = yield* scratchRoots;
    const prev = new Map<string, string>();
    // A desk this follower has met, and where it is.
    const met = new Map<string, Labels>();
    const source = new Map<string, SourceRow>();
    const worked = new Set<string>();
    // hc's turn for each desk, and the desks whose turn the stream gave (a
    // snapshot or a turn event), not only an hc get, which can run ahead of it.
    const turns = new Map<string, number>();
    const confirmed = new Set<string>();
    // hc's own last status for each desk, taken or not: hc sends a turn event
    // right after a status that left working, and only then. `compacting` is a
    // desk at rest that compacts, most often right before its next run.
    const said = new Map<string, string>();
    // A status that left working with no turn from the stream, held until its
    // turn event. One whose turn event does not come is dropped, and
    // the desk's next snapshot brings its finish back.
    const held = new Map<string, { readonly desk: Labels; readonly now: string; readonly seq: string }>();
    // A finish that waits for the guard's reload (guardReloadSince), until then:
    // dropped once the desk works again, else sent. The desk keeps its status and
    // source row from before, so Shep reconstructs no notice from it.
    const reloads = new Map<
      string,
      { readonly desk: Labels; readonly now: string; readonly ended: number; readonly until: number }
    >();
    let lastStatusSeq = 0n;
    let observedAt = "";

    const forget = (address: string) =>
      Effect.gen(function* () {
        yield* release(address);
        prev.delete(address);
        met.delete(address);
        source.delete(address);
        worked.delete(address);
        turns.delete(address);
        confirmed.delete(address);
        said.delete(address);
        held.delete(address);
      });

    // The desk's row in the source projection. TURN is hc's turn in the one
    // lookup STATUS came from, when it did; else the desk's turn as last known.
    // Pi starts idle: a desk that has not worked yet has no finish to reconstruct.
    // BLOCK names the prompt a blocked desk shows, as just read ("" for none);
    // else a blocked row keeps the name it has, which goes with it.
    const project = (address: string, desk: Labels, status: string, turn?: string, block?: string) =>
      Effect.gen(function* () {
        if ((yield* inboxDir) === undefined) {
          return;
        }
        if (bgFinish(desk, status) || (status === "idle" && !worked.has(address) && (turn ?? "0") === "0")) {
          source.delete(address);
          return;
        }
        const space = yield* spaceInfo(desk.space, desk.cwd);
        const info = yield* deskInfo(desk.cwd, desk.app, desk.issue);
        const agent: SourceRow["agent"] = {
          address,
          app: orNull(desk.app),
          status,
          role: role(desk.shep),
          turn: turn === undefined ? (turns.get(address) ?? 0) : Number(turn) || 0,
        };
        const name = block ?? source.get(address)?.agent.block;
        source.set(address, {
          observed_at: observedAt,
          agent: status === "blocked" && name !== undefined && name !== "" ? { ...agent, block: name } : agent,
          space,
          desk: { branch: info.branch, issue: info.issue, stage: info.stage, harness: info.harness },
        });
      });

    // Whether the follower takes STATUS for a desk, and the prompt for its
    // event: a new block only while hc still shows it, read once here. Else the
    // desk keeps its status, whether it has worked, and its source row: a stale
    // block there would come back to Shep as a reconstructed notice. A
    // snapshot reads it again: the desk may have worked since.
    const takes = (address: string, status: string, snapshot: boolean) =>
      Effect.gen(function* () {
        if (status !== "blocked" || (prev.get(address) === "blocked" && !snapshot)) {
          return { taken: true, prompt: "" };
        }
        const shown = yield* blockedPrompt(address);
        return shown === undefined ? { taken: false, prompt: "stale" } : { taken: true, prompt: shown };
      });

    // hc just said a desk is not blocked: a row of a desk met by a lookup alone
    // that says blocked is gone. A row from the stream is kept as it was.
    const unblock = (address: string) => {
      if (!prev.has(address) && source.get(address)?.agent.status === "blocked") {
        source.delete(address);
      }
    };

    // Queue the event of a desk's new status, and project its row.
    const take = (
      address: string,
      desk: Labels,
      now: string,
      seq: string,
      hasWorked: boolean,
      snapshot = false,
      ended?: number,
    ) =>
      Effect.gen(function* () {
        const before = prev.get(address);
        const { taken, prompt } = yield* takes(address, now, snapshot);
        if (before !== undefined && (!taken || before !== now)) {
          yield* deskChanged({
            ...desk,
            address,
            prev: before,
            status: now,
            turn: turns.get(address) ?? 0,
            seq,
            prompt,
            ended,
          });
        }
        // Idle or done, and this follower never saw it work: a desk met for
        // the first time, or back from a restart, may have had its turn cut.
        if ((now === "idle" || now === "done") && !["working", "blocked", "idle", "done"].includes(before ?? "")) {
          yield* deskCut({ ...desk, address, prev: before ?? "", status: now, turn: turns.get(address) ?? 0 });
        }
        if (!taken) {
          unblock(address);
          return;
        }
        if (hasWorked) {
          worked.add(address);
        }
        prev.set(address, now);
        yield* project(address, desk, now, undefined, prompt === "" ? undefined : prompt);
      });

    // Send the finish that waited for the guard's reload: the desk did not go on.
    const release = (address: string) =>
      Effect.gen(function* () {
        const wait = reloads.get(address);
        if (wait !== undefined) {
          reloads.delete(address);
          yield* take(address, wait.desk, wait.now, "", true, false, wait.ended);
        }
      });

    // A desk's new status, from a snapshot or a status event.
    const status = (address: string, desk: Labels, now: string, seq: string, hasWorked: boolean, snapshot = false) =>
      Effect.gen(function* () {
        const wait = reloads.get(address);
        const before = prev.get(address);
        const change = classify(before ?? "", now);
        // A desk a new follower meets at rest may be in the last one's wait, unless
        // it went on and was cut since.
        const metAtRest =
          snapshot &&
          before === undefined &&
          (now === "done" || now === "idle") &&
          (yield* cutToolCall(address, desk.cwd)) === undefined;
        if (change === "finished" || metAtRest) {
          const ended = wait === undefined ? yield* guardReloadSince(address, desk.cwd) : undefined;
          const next = wait ?? (ended === undefined ? undefined : { ended, until: ended + RELOAD_WAIT });
          if (next !== undefined && next.until > (yield* Clock.currentTimeMillis)) {
            prev.set(address, before ?? "working");
            reloads.set(address, { ...next, desk, now });
            return;
          }
        }
        // Neither work nor a new block, which is sent as itself: the wait is over.
        if (now !== "working" && change !== "blocked") {
          yield* release(address);
        }
        yield* take(address, desk, now, seq, hasWorked, snapshot);
        // A block hc no longer shows was not taken: the wait goes on.
        if (prev.get(address) === now) {
          reloads.delete(address);
        }
      });

    // hc gave a desk's turn: take it, and the status held for it.
    const confirm = (address: string, turn: number) =>
      Effect.gen(function* () {
        turns.set(address, turn);
        confirmed.add(address);
        const hold = held.get(address);
        if (hold === undefined) {
          return false;
        }
        held.delete(address);
        yield* status(address, hold.desk, hold.now, hold.seq, false);
        return true;
      });

    // A desk this follower hasn't met (started after the snapshot), or whose
    // labels changed: ask hc where it is. Gives the desk, or nothing once hc
    // no longer has it as a live agent.
    const lookUp = (address: string, type: string) =>
      Effect.gen(function* () {
        const terminal = yield* hc("get", address, "--json");
        if (terminal === undefined || !isLiveAgent(terminal, roots)) {
          yield* forget(address);
          return undefined;
        }
        const { address: _, status: looked, turn, ...desk } = deskOf(terminal);
        met.set(address, desk);
        // Like its status, a turn the stream gave is kept. Until the stream
        // gives a status, the last lookup's turn goes with the lookup's status:
        // blocked then done sends no turn event.
        if (!confirmed.has(address) && !prev.has(address)) {
          turns.set(address, Number(turn) || 0);
        }
        // A desk labelled an agent mid-turn: no status event before the label
        // will say it was working.
        if (type === "labels" && !said.has(address)) {
          said.set(address, looked);
        }
        // hc get can be ahead of the stream: a desk this follower knows keeps
        // its status until the status event comes, so the source never says
        // done before the finish is queued (Shep would read a gap notice too).
        // A status event's own status is projected once it is taken. A desk
        // not met yet is projected from this lookup alone, its turn too.
        if (type !== "status") {
          const before = prev.get(address);
          if (before === undefined && (looked === "idle" || looked === "done")) {
            yield* deskCut({ ...desk, address, prev: "", status: looked, turn: Number(turn) || 0 });
          }
          const shown = before === undefined && looked === "blocked" ? yield* blockedPrompt(address, terminal) : "";
          yield* before === undefined
            ? project(address, desk, looked, turn, shown ?? "")
            : project(address, desk, before);
        }
        return desk;
      });

    const line = (input: string) =>
      Effect.gen(function* () {
        let snapped = false;
        let dirty = false;
        observedAt = yield* isoNow;
        const seen = new Set<string>();
        for (const row of rows(input, roots)) {
          if (row.kind === "snapshot") {
            snapped = true;
            continue;
          }
          if (row.kind === "desk") {
            const { kind: _, address, status: now, turn, ...desk } = row;
            seen.add(address);
            met.set(address, desk);
            said.set(address, now);
            // A desk working again ended its held status's turn at this turn. A
            // desk that is not reports itself, as a change from before the hold.
            if (now !== "working") {
              held.delete(address);
            }
            const last = turns.get(address);
            yield* confirm(address, Number(turn) || 0);
            // It went on, and another turn ended in the gap before this snapshot.
            if (now === "working" && turns.get(address) !== last) {
              yield* release(address);
            }
            yield* status(address, desk, now, "", now === "working" || turn !== "0", true);
            continue;
          }
          const { type, address } = row;
          if (address === "") {
            continue;
          }
          let seq = "";
          // Sequence numbers belong to this ordered stream, not to a later hc
          // get. Ignore replayed statuses and turns before they can change prev,
          // a turn, or deliver.
          if ((type === "status" || type === "turn") && isSeq.test(row.seq)) {
            if (BigInt(row.seq) <= lastStatusSeq) {
              continue;
            }
            lastStatusSeq = BigInt(row.seq);
            seq = row.seq;
          }
          if (type === "turn" && row.turn !== "") {
            dirty = (yield* confirm(address, Number(row.turn))) || dirty;
            continue;
          }
          if (type === "finished" || type === "removed" || type === "lost") {
            // Forget it, so a reused address starts fresh.
            yield* forget(address);
            dirty = true;
            continue;
          }
          if (type === "restarted") {
            yield* release(address);
            prev.delete(address);
            worked.delete(address);
            turns.delete(address);
            confirmed.delete(address);
            said.delete(address);
            held.delete(address);
          }
          let desk = met.get(address);
          if (desk === undefined || type === "labels" || type === "restarted") {
            desk = yield* lookUp(address, type);
            dirty = true;
            if (desk === undefined) {
              continue;
            }
          }
          desk = {
            ...desk,
            title: row.title || desk.title,
            app: type === "status" && row.app !== "" ? row.app : desk.app,
          };
          met.set(address, desk);
          if (type === "status") {
            const last = said.get(address);
            const left = last === "working" && row.status !== "working";
            const wait = reloads.get(address);
            const resting = prev.get(address) !== "working" || wait !== undefined;
            const compacting = row.status === "working" && row.msg === COMPACTING && resting;
            said.set(address, compacting ? "compacting" : row.status);
            held.delete(address);
            // The desk keeps its status, turn and source row from before.
            // An error while its finish waits is a block.
            const failed = wait !== undefined && row.status === "error";
            if (compacting || (last === "compacting" && RESTS.has(row.status) && !failed)) {
              // A desk that compacts before it goes on has its whole wait after.
              if (wait !== undefined) {
                reloads.set(address, { ...wait, until: (yield* Clock.currentTimeMillis) + RELOAD_WAIT });
              }
              continue;
            }
            if (left && !confirmed.has(address)) {
              held.set(address, { desk, now: row.status, seq });
            } else {
              // hc's turn event comes after this status: count it now.
              if (left) {
                turns.set(address, (turns.get(address) ?? 0) + 1);
              }
              yield* status(address, desk, row.status, seq, row.status === "working");
              dirty = true;
            }
          }
        }
        // A snapshot is whole: forget desks it no longer has.
        if (snapped) {
          for (const address of met.keys()) {
            if (!seen.has(address)) {
              yield* forget(address);
            }
          }
        }
        const time = yield* Clock.currentTimeMillis;
        for (const [address, { until }] of reloads) {
          if (until <= time && said.get(address) !== "compacting") {
            yield* release(address);
            dirty = true;
          }
        }
        if (snapped || dirty) {
          yield* writeSourceState(source.values(), observedAt);
        }
      });

    yield* Stream.runForEach(lines, line);
  });

export class NotifyError extends Schema.TaggedError<NotifyError>()("NotifyError", {
  message: Schema.String,
}) {}

// Follow desks once Shep has made its inbox; before that, wait. Ends with hc's
// event stream, and fails when hc does: Shep or the desk mod starts the follower again.
export const run = Effect.gen(function* () {
  while ((yield* inboxDir) === undefined) {
    yield* Effect.sleep("1 minute");
  }
  const proc = yield* Proc;
  const hcBin = yield* bin("hc");
  yield* follow(proc.lines(hcBin, ["events", "--json", "--label", "bercail.role=agent"])).pipe(
    Effect.mapError((error) => new NotifyError({ message: `${hcBin} events stopped: ${messageOf(error.cause)}` })),
  );
});
