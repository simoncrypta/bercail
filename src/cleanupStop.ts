// What still runs in a worktree cleanup removes: a dev server a desk started detached,
// which no hc terminal holds, writes there while git removes it. The stop itself is
// still _cleanup_stop in lib/cleanup.sh, whose _cleanup_procs has the same rule.
import { Buffer, isUtf8 } from "node:buffer";
import { Effect } from "effect";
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

// This user's processes whose folder is worktree WT or in it, but for those SPARED,
// this one and what it runs under.
const processesIn = (wt: string, spared: Spared) =>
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
    const folder = Buffer.from(wt).toString("latin1");
    const found: Array<Found> = [];
    for (const one of all) {
      const up = lineage(one.pid);
      if (alone.has(one.pid) || spared.owners.some((pid) => pid !== null && up.has(pid))) {
        continue;
      }
      const at = yield* one.at;
      if (at && `${at.folder}/`.startsWith(`${folder}/`)) {
        found.push({ ...one, name: safeName(at.name, utf8) });
      }
    }
    return found;
  });

const named = (list: ReadonlyArray<Found>) => list.map(({ pid, name }) => `process ${pid} (${name})`).join(", ");

// The pids of the first look's live terminals: those at ADDRESSES, or all of them.
const pidsOf = (first: typeof Look.Type, addresses?: ReadonlyArray<string>) =>
  first.terminals.flatMap((t) => (t.live && (addresses?.includes(t.address) ?? true) ? [t.pid] : []));

const sparing = (alone: Spared["alone"], live: Spared["owners"]): Spared => ({
  alone,
  owners: live.filter((pid) => !alone.includes(pid)),
});

// What cleanup would stop now. The terminals cleanup would end are spared alone
// too: what they run is the stop's once they have ended. The first look reads no
// terminals when no space is on WT.
export const wouldStop = (wt: string, first: typeof Look.Type) =>
  Effect.gen(function* () {
    const live = first.space === "" ? (yield* laterLook(wt, first)).spared : pidsOf(first);
    const alone = pidsOf(first, [...first.tree.end, ...first.tree.close]);
    return { found: named(yield* processesIn(wt, sparing(alone, live))) };
  });
