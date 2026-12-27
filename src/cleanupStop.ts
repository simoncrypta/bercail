// Stops what still runs in a worktree cleanup removes: a dev server a desk started
// detached, which no hc terminal holds, writes there while git removes it.
import { Buffer, isUtf8 } from "node:buffer";
import { Clock, Effect } from "effect";
import type { Look } from "./cleanupLook.ts";
import { laterLook } from "./cleanupLook.ts";
import type { Running } from "./platform/capabilities.ts";
import { Processes } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";

type Found = Running & { readonly name: string };

// Pids to leave alone: those in alone, but not what they run, and those in owners with
// all they run.
interface Spared {
  readonly alone: ReadonlyArray<number | null>;
  readonly owners: ReadonlyArray<number | null>;
}

const running = Effect.flatMap(Processes, (processes) => processes.running);

// argv may hold a secret. The kernel's name may hold a newline or end mid-character.
// Bash replaces unsafe bytes one by one in the C locale and on a cut name.
const safeName = (bytes: Uint8Array, utf8: boolean) => {
  const name = Buffer.from(bytes);
  return utf8 && isUtf8(name)
    ? name
        .toString()
        .replace(/\n+$/, "")
        .replaceAll(/[^\p{Alphabetic}\p{Nd}._+:@-]/gu, "?")
    : name
        .toString("latin1")
        .replace(/\n+$/, "")
        .replaceAll(/[^a-zA-Z0-9._+:@-]/g, "?");
};

const inWorktree = (one: Running, folder: string) =>
  Effect.map(one.at, (at) => (at && `${at.folder}/`.startsWith(`${folder}/`) ? at : undefined));

// This user's processes whose folder is worktree WT or in it, but for those SPARED,
// this one and what it runs under. A process's folder is read after its start: read
// first, it could be the folder of one that had the pid before.
const processesIn = (folder: string, spared: Spared) =>
  Effect.gen(function* () {
    const locale = (yield* variable("LC_ALL")) || (yield* variable("LC_CTYPE")) || (yield* variable("LANG")) || "C";
    const utf8 = /utf-?8/i.test(locale);
    const all = yield* running;
    const parents = new Map(all.map(({ pid, parent }) => [pid, parent]));
    const lineage = (pid: number) => {
      const up = new Set<number>();
      for (let p: number | undefined = pid; p && !up.has(p); p = parents.get(p)) {
        up.add(p);
      }
      return up;
    };
    const alone = new Set([...lineage(process.pid), ...spared.alone]);
    const found: Array<Found> = [];
    for (const one of all) {
      const up = lineage(one.pid);
      if (alone.has(one.pid) || spared.owners.some((pid) => pid !== null && up.has(pid))) {
        continue;
      }
      const at = yield* inWorktree(one, folder);
      if (at) {
        found.push({ ...one, name: safeName(at.name, utf8) });
      }
    }
    return found;
  });

// The sessions no process but those in LIST was seen in: one that starts in such a
// session later descends from them, even once its parent has ended. Read after LIST, so
// a child newer than it makes its session shared. Best effort: a member that ends
// unseen meanwhile could leave a successor.
const sessionsOf = (list: ReadonlyArray<Found>) => {
  const listed = new Map(list.map(({ pid, start }) => [pid, start]));
  return Effect.map(running, (all) => {
    const own = new Set<number>();
    const shared = new Set<number>();
    for (const { pid, start, session } of all) {
      (listed.get(pid) === start ? own : shared).add(session);
    }
    for (const session of shared) {
      own.delete(session);
    }
    return own;
  });
};

const stillRunning = (list: ReadonlyArray<Found>, except?: ReadonlySet<number>) =>
  Effect.gen(function* () {
    for (const one of list) {
      if (!except?.has(one.session) && (yield* one.still)) {
        return true;
      }
    }
    return false;
  });

// Sends TERM to what runs in WT, then KILL to those still there 5 seconds on. left is
// what runs there then: one that outlives KILL by 2 seconds, or one that started since,
// which is not signalled unseen. Those get 5 seconds to end first while each is in a
// session that held only what it found, as a trap's rm on its way out is.
const stopIn = (folder: string, spared: Spared) =>
  Effect.gen(function* () {
    const list = yield* processesIn(folder, spared);
    const sessions = list.length ? yield* sessionsOf(list) : new Set<number>();
    const stopped: Array<Found> = [];
    for (const [signal, seconds] of [
      ["SIGTERM", 5],
      ["SIGKILL", 2],
    ] as const) {
      if (!(yield* stillRunning(list))) {
        break;
      }
      for (const one of list) {
        // It may have left the worktree, for example in its TERM handler.
        if ((yield* inWorktree(one, folder)) && (yield* one.signal(signal)) && signal === "SIGTERM") {
          stopped.push(one);
        }
      }
      const end = (yield* Clock.currentTimeMillis) + seconds * 1000;
      while ((yield* stillRunning(list)) && (yield* Clock.currentTimeMillis) < end) {
        yield* Effect.sleep("100 millis");
      }
    }
    const end = (yield* Clock.currentTimeMillis) + 5000;
    for (;;) {
      const left = yield* processesIn(folder, spared);
      if (left.length === 0 || (yield* Clock.currentTimeMillis) >= end || (yield* stillRunning(left, sessions))) {
        return { stopped, left };
      }
      yield* Effect.sleep("100 millis");
    }
  });

const named = (list: ReadonlyArray<Found>) => list.map(({ pid, name }) => `process ${pid} (${name})`).join(", ");

// The pids of the first look's live terminals: those at ADDRESSES, or all of them.
const pidsOf = (first: typeof Look.Type, addresses?: ReadonlyArray<string>) =>
  first.terminals.flatMap((t) => (t.live && (addresses?.includes(t.address) ?? true) ? [t.pid] : []));

const sparing = (alone: Spared["alone"], live: Spared["owners"]): Spared => ({
  alone,
  owners: live.filter((pid) => !alone.includes(pid)),
});

// The last look, and the stop when it found no change: together, so nothing but the read
// of /proc comes between them. Every terminal live at that look is hc's, whatever space
// it claims; the ones left for the space's close are spared, but not what they run.
export const lookThenStop = (wt: string, first: typeof Look.Type) =>
  Effect.gen(function* () {
    const { ended, problems, spared } = yield* laterLook(wt, first);
    const { stopped, left } =
      problems.length > 0
        ? { stopped: [], left: [] }
        : yield* stopIn(Buffer.from(wt).toString("latin1"), sparing(pidsOf(first, first.tree.close), spared));
    return { ended, problems, stopped: named(stopped), left: named(left) };
  });

// What lookThenStop would stop now. The terminals cleanup would end are spared alone
// too: what they run is the stop's once they have ended. The first look reads no
// terminals when no space is on WT.
export const wouldStop = (wt: string, first: typeof Look.Type) =>
  Effect.gen(function* () {
    const live = first.space === "" ? (yield* laterLook(wt, first)).spared : pidsOf(first);
    const alone = pidsOf(first, [...first.tree.end, ...first.tree.close]);
    return { found: named(yield* processesIn(Buffer.from(wt).toString("latin1"), sparing(alone, live))) };
  });
