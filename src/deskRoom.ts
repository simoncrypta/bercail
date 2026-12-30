// How many new desks there is room for: the least that tokens, memory and the
// queue for heavy work leave. Dispatch, the night and issues routines
// (src/routineReady.ts) and Shep's board all say this number and why.
import { dirname } from "node:path";
import { Clock, Effect, FileSystem, Option, Schema } from "effect";
import { modelId } from "./bstack.ts";
import { readDirectory, readJson, sourceExists } from "./files.ts";
import { waiting } from "./heavy.ts";
import { at } from "./json.ts";
import { Host, Paths, Which } from "./platform/capabilities.ts";
import type { Memory } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import { lockFd, openLock } from "./platform/flock.ts";

// One signal's room, with its figures. by is its name in a routine's title.
export interface Room {
  readonly by: string;
  readonly desks: number;
  readonly why: string;
}

// A starting point, not a measured line: with less free, a new desk, its
// builder and judge and its test runs can push the machine into swap, where
// systemd-oomd ends the one cgroup that holds every Herdr terminal, Shep and
// every desk with it (bercail-fcaz).
const LOW_MEMORY = 4 * 1024 ** 3;
// A desk with its builder and judge at work: 246 to 623 MB each, measured on
// 2026-12-24 with what they were running then.
const DESK = 1.5 * 1024 ** 3;
const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

// Desks to start one after the other, each with the memory above it. macOS's
// reading leaves out what the kernel can reclaim, so there it is one at a time.
export const memoryRoom = ({ free, total, freePagesOnly }: Memory): Room => {
  const low = !freePagesOnly && free < LOW_MEMORY;
  return {
    by: "memory",
    desks: freePagesOnly ? 1 : low ? 0 : 1 + Math.floor((free - LOW_MEMORY) / DESK),
    why: `memory ${gib(free)} free of ${gib(total)}${low ? `, under ${gib(LOW_MEMORY)}` : ""}`,
  };
};

// What a job takes of a plan's limit window, in percent of it: to land it, and
// for a new desk to build and land one. Measured on 2026-12-24 over 141 desks:
// a median $7.40 of tokens to a desk's first finish and $5.20 after it. Claude
// Max 5x's 5-hour window held $164 to $185, and ChatGPT Pro's week about $940.
// Claude's week holds more, so there the longer shares keep too much.
const FIVE_HOUR = { land: 3, desk: 8 };
const LONGER = { land: 0.5, desk: 1.5 };

// The plans a desk runs on, by the name of Omarchy's usage file. Not OpenCode,
// where a desk goes once both are out: $24 of tokens emptied its week, so it
// would show room these shares do not have, and new desks would spend what
// landing needs on Claude first.
const PLANS = [
  ["codex", "GPT", /^openai(?:-codex)?\/gpt-/],
  ["claude", "Claude", /^(?:claude-bridge|pi-claude-cli)\//],
] as const;
// Omarchy reads the limits every 15 minutes: past this, two reads failed.
const STALE = 35 * 60_000;

const Usage = Schema.Struct({
  limits: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      percent: Schema.Number,
      resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
      // A window of one model only, such as Fable Weekly.
      title: Schema.optional(Schema.String),
    }),
  ),
  limitsStale: Schema.Boolean,
  limitsFetchedAt: Schema.Number,
});

const usageDir = Effect.map(Paths, ({ state }) => `${dirname(state)}/omarchy/agents/usage`);
const readUsage = (dir: string, file: string) =>
  Effect.flatMap(readJson(`${dir}/${file}.json`), Schema.decodeUnknownEffect(Usage));

const freshWindows = (read: typeof Usage.Type | undefined, now: number) =>
  read === undefined || read.limitsStale || now - read.limitsFetchedAt > STALE ? [] : read.limits;

// A bare family matches any version, but a versioned title must match the whole id.
const modelName = (name: string) => name.toLowerCase().replaceAll(/[ ._]/g, "-");
const matchesTitle = (model: string, title: string) => {
  const id = modelName(modelId(model).slice(model.indexOf("/") + 1));
  const name = modelName(title.trim().replace(/ (?:Session|Weekly|Monthly)$/i, ""));
  const family = /^claude-(fable|opus|sonnet|haiku)(?:-\d+)*$/.exec(id) ?? /^gpt-(?:\d+-)+(astra|sol)$/.exec(id);
  return name === id || name === family?.[1];
};

// A plan can lack room for a desk and still run a worker. Warn only for full
// windows. The worker is free only when every applicable full window has reset.
export const modelLimit = (model: string) =>
  Effect.gen(function* () {
    const plan = PLANS.find(([, , match]) => match.test(model));
    if (!plan) {
      return undefined;
    }
    const read = yield* readUsage(yield* usageDir, plan[0]);
    const now = yield* Clock.currentTimeMillis;
    if (read.limitsFetchedAt > now) {
      return undefined;
    }
    let latest = 0;
    for (const { percent, resetsAt, title } of freshWindows(read, now)) {
      const reset = Date.parse(resetsAt ?? "");
      if (percent !== 1 || reset <= now || (title !== undefined && !matchesTitle(model, title))) {
        continue;
      }
      if (Number.isNaN(reset)) {
        return { model, resetsAt: null };
      }
      latest = Math.max(latest, reset);
    }
    return latest ? { model, resetsAt: new Date(latest).toISOString() } : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

// One plan's room, its tightest window's: what is left of it, less what landing
// JOBS takes. No clock but the reset's: a window's first minutes count like any
// others, and one past its reset is unused.
export const planRoom = (name: string, read: typeof Usage.Type | undefined, jobs: number, now: number): Room => {
  const windows = freshWindows(read, now).filter((window) => window.title === undefined);
  if (windows.length === 0) {
    return { by: "tokens", desks: 0, why: `${name} has no fresh usage reading` };
  }
  return tightest(
    windows.map(({ label, percent, resetsAt }) => {
      const share = /\b5-?h/.test(label) ? FIVE_HOUR : LONGER;
      const used = Date.parse(resetsAt ?? "") <= now ? 0 : Math.round(percent * 100);
      const kept = jobs * share.land;
      return {
        by: "tokens",
        desks: Math.max(0, Math.floor((100 - used - kept) / share.desk)),
        why: `${name} ${label} ${used}% used, ${kept}% kept to land ${jobs} job${jobs === 1 ? "" : "s"}`,
      };
    }),
  );
};

// The least of ROOMS, naming each signal that is that low.
const tightest = (rooms: ReadonlyArray<Room>): Room => {
  const desks = Math.min(...rooms.map((room) => room.desks));
  const least = rooms.filter((room) => room.desks === desks);
  return {
    by: [...new Set(least.map((room) => room.by))].join(", "),
    desks,
    why: least.map((room) => room.why).join("; "),
  };
};

// The plan with the most room, since a desk moves on to it; with none, every
// plan says why. No room to count where Omarchy keeps no usage.
const tokenRoom = (jobs: number) =>
  Effect.gen(function* () {
    const dir = yield* usageDir;
    if (!(yield* sourceExists(dir))) {
      return [];
    }
    const files = yield* readDirectory(dir);
    const now = yield* Clock.currentTimeMillis;
    const gptOnly = (yield* UserConfig).config.bstack?.gpt_only === true;
    const rooms = yield* Effect.forEach(gptOnly ? PLANS.slice(0, 1) : PLANS, ([file, name]) =>
      Effect.gen(function* () {
        const usage = files.includes(`${file}.json`) ? yield* readUsage(dir, file) : undefined;
        return planRoom(name, usage, jobs, now);
      }),
    );
    const [most] = rooms.toSorted((a, b) => b.desks - a.desks);
    return [most !== undefined && most.desks > 0 ? most : tightest(rooms)];
  });

// The first job in line has waited this long: more desks would only lengthen
// the line. Load says little: 73% idle was seen with 14 jobs waiting.
const LONG_WAIT = 10;

// No room while the first live waiter has waited too long. Its file is written
// once, as it joins; one nobody locks is a dead waiter's (src/heavy.ts). Only an
// old file is probed: a probe could take the lock from a job that is joining.
const queueRoom = Effect.gen(function* () {
  const dir = `${(yield* Paths).state}/test-slots`;
  const flock = Option.getOrUndefined(yield* (yield* Which).find("flock"));
  const names = (yield* sourceExists(dir)) ? yield* waiting({ dir }) : [];
  for (const file of flock === undefined ? [] : names.map((name) => `${dir}/${name}`)) {
    const joined = yield* FileSystem.FileSystem.use((fs) => fs.stat(file)).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)),
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    // It got its slot since the listing.
    if (joined === undefined) {
      continue;
    }
    const minutes = Math.floor(((yield* Clock.currentTimeMillis) - joined.getTime()) / 60_000);
    // Those behind it joined later still.
    if (minutes < LONG_WAIT) {
      return [];
    }
    const dead = yield* openLock(file, "r").pipe(
      Effect.flatMap((fd) => lockFd(flock ?? "", fd, file, ["-n", "-s"])),
      Effect.isSuccess,
      Effect.scoped,
    );
    if (!dead) {
      return [{ by: "test queue", desks: 0, why: `test queue ${minutes} min` }];
    }
  }
  return [];
});

// The room with JOBS live desks that each hold a job still to land.
export const deskRoom = (jobs: number) =>
  Effect.gen(function* () {
    const memory = memoryRoom(yield* (yield* Host).memory);
    return tightest([...(yield* tokenRoom(jobs)), memory, ...(yield* queueRoom)]);
  }).pipe(Effect.filterOrFail((room) => Number.isFinite(room.desks)));

export const roomText = ({ desks, why }: Room) => `${desks} new desk${desks === 1 ? "" : "s"}: ${why}`;

// The room as dispatch and the board show it, with the cards that wait on the
// person: they never change the number.
export const roomAndCards = (room: Room) =>
  Effect.gen(function* () {
    const ledger = yield* readJson(`${(yield* Paths).state}/shep/questions.json`).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const questions = at(ledger, "questions");
    const cards = Array.isArray(questions) ? questions.filter((q) => at(q, "status") === "pending").length : 0;
    return roomText(room) + (cards === 0 ? "" : `; ${cards} card${cards === 1 ? " waits" : "s wait"} on the person`);
  });
