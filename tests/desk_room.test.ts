// src/deskRoom.ts: the new desks that tokens, memory and the queue for heavy
// work leave room for, and why.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { deskRoom, memoryRoom, planRoom, roomText } from "../src/deskRoom.ts";
import { Host } from "../src/platform/capabilities.ts";
import { UserConfigLive } from "../src/platform/config.ts";
import { holdFlock } from "../src/platform/flock.ts";
import { platformLayer } from "../src/platform/layer.ts";

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const memory = (free: number) => ({ free: free * GIB, total: 32 * GIB });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "desk-room-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const put = (path: string, text: string) => {
  const file = join(home, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
  return file;
};

type Limit = { label: string; percent: number; resetsAt?: string; title?: string };
const reading = (limits: ReadonlyArray<Limit>, more: object = {}) => ({
  limits,
  limitsStale: false,
  limitsFetchedAt: Date.now(),
  ...more,
});
const session = (percent: number, resetsAt?: string): Limit => ({ label: "Session (5-hour)", percent, resetsAt });
const weekly = (percent: number, resetsAt?: string): Limit => ({ label: "Weekly (7-day)", percent, resetsAt });
const usage = (plan: string, ...limits: ReadonlyArray<Limit>) =>
  put(`.local/state/omarchy/agents/usage/${plan}.json`, JSON.stringify(reading(limits)));

// The room beside JOBS desks, with 10 GiB free (5 desks), as `bercail routine room` prints it.
const room = (jobs = 0) =>
  deskRoom(jobs).pipe(
    Effect.map(roomText),
    Effect.provide(
      Layer.merge(
        UserConfigLive,
        Layer.effect(
          Host,
          Effect.map(Host, (host) => Host.of({ ...host, memory: Effect.succeed(memory(10)) })),
        ),
      ).pipe(
        Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, PATH: process.env.PATH ?? "" } })),
        ),
      ),
    ),
  );
const BY_MEMORY = "5 new desks: memory 10.0 GiB free of 32.0 GiB";

it("memory leaves room for a desk from 4 GiB free, and for another each 1.5 GiB on", () => {
  for (const [free, desks] of [
    [0, 0],
    [3.99, 0],
    [4, 1],
    [5.49, 1],
    [5.5, 2],
    [18, 10],
  ] as const) {
    expect(memoryRoom(memory(free)).desks, `${free} GiB`).toBe(desks);
  }
  expect(roomText(memoryRoom(memory(3.2)))).toBe("0 new desks: memory 3.2 GiB free of 32.0 GiB, under 4.0 GiB");
});

it.effect("on macOS, whose reading leaves out what the kernel can reclaim, there is room for one desk at a time", () =>
  Effect.gen(function* () {
    const read = yield* (yield* Host).memory;
    expect(memoryRoom({ ...read, free: GIB / 10 }).desks).toBe(1);
    expect(memoryRoom({ ...read, free: 30 * GIB }).desks).toBe(1);
  }).pipe(
    Effect.provide(platformLayer({ os: "macos", target: "darwin-arm64" }).pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it("a plan has the room its tightest window has left once the open jobs can land", () => {
  const now = Date.now();
  const later = new Date(now + MINUTE).toISOString();
  const rooms = (jobs: number, ...limits: ReadonlyArray<Limit>) => planRoom("Claude", reading(limits), jobs, now);
  // 52% left, less 3% for each of 10 jobs, at 8% a desk.
  expect(rooms(10, session(0.48, later), weekly(0.13, later))).toEqual({
    by: "tokens",
    desks: 2,
    why: "Claude Session (5-hour) 48% used, 30% kept to land 10 jobs",
  });
  expect(rooms(0, session(0.48, later)).desks).toBe(6);
  // A longer window moves a tenth as fast: 5% left, less 0.5% a job, at 1.5% a desk.
  expect(rooms(4, session(0, later), weekly(0.95, later)).desks).toBe(2);
  // Enough left to work, but only to land what is open.
  expect(rooms(10, session(0.7, later)).desks).toBe(0);
  expect(rooms(0, session(1, later)).desks).toBe(0);
  expect(rooms(0, session(0.1, later), { ...weekly(1, later), title: "Fable Weekly" }).desks).toBe(11);
});

it("a window past its reset counts as unused, so a plan that was out has room again", () => {
  const now = Date.now();
  const out = (resetsAt: number) =>
    planRoom("GPT", reading([weekly(1, new Date(resetsAt).toISOString())]), 0, now).desks;
  expect(out(now + 1)).toBe(0);
  expect(out(now)).toBe(66);
});

it("a stale, old, empty or missing reading leaves no room on its plan", () => {
  const now = Date.now();
  const read = (limits: ReadonlyArray<Limit>, more: object) =>
    roomText(planRoom("Claude", reading(limits, more), 0, now));
  const none = "0 new desks: Claude has no fresh usage reading";
  expect(read([session(0)], { limitsFetchedAt: now - 35 * MINUTE })).toMatch(/^12 new desks/);
  expect(read([session(0)], { limitsFetchedAt: now - 35 * MINUTE - 1 })).toBe(none);
  expect(read([session(0)], { limitsStale: true })).toBe(none);
  expect(read([], {})).toBe(none);
  expect(roomText(planRoom("Claude", undefined, 0, now))).toBe(none);
});

it.live("tokens count the plan with the most room, never OpenCode, and with none every plan says why", () =>
  Effect.gen(function* () {
    // No Omarchy here: memory decides.
    expect(yield* room()).toBe(BY_MEMORY);
    usage("codex", weekly(1));
    usage("claude", session(0.7));
    expect(yield* room(2)).toBe("3 new desks: Claude Session (5-hour) 70% used, 6% kept to land 2 jobs");
    put(".config/bercail/config.toml", "[bstack]\ngpt_only = true\n");
    expect(yield* room(1)).toBe("0 new desks: GPT Weekly (7-day) 100% used, 0.5% kept to land 1 job");
    put(".config/bercail/config.toml", "");
    usage("claude", session(0.95));
    usage("opencode", session(0));
    expect(yield* room()).toBe(
      "0 new desks: GPT Weekly (7-day) 100% used, 0% kept to land 0 jobs; " +
        "Claude Session (5-hour) 95% used, 0% kept to land 0 jobs",
    );
    usage("claude", session(0.1));
    expect(yield* room()).toBe(BY_MEMORY);
  }),
);

it.live("there is no room once the first job still in the heavy-work queue has waited 10 minutes", () =>
  Effect.gen(function* () {
    const waiter = (ticket: number, minutes: number) => {
      const joined = new Date(Date.now() - minutes * MINUTE);
      const file = put(`.local/state/bercail/test-slots/wait.00000000000${ticket}.${process.pid}`, "a job\n");
      utimesSync(file, joined, joined);
      return file;
    };
    // Nobody locks it: its waiter died, whatever runs with its pid now.
    waiter(1, 60);
    yield* holdFlock("flock", waiter(2, 9.5));
    expect(yield* room()).toBe(BY_MEMORY);
    waiter(2, 10);
    expect(yield* room()).toBe("0 new desks: test queue 10 min");
  }).pipe(Effect.scoped),
);
