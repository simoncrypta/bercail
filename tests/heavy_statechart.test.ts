// The queue for heavy work against its TLA+ model (tests/statechart/heavy-queue):
// every step in the checker's own state graph is replayed on src/heavy.ts, on
// real files and real flocks. After each step the wait files and the locks must
// be the model's, and where the model has no step for a job, neither has the
// code: a waiter that is not first, or finds no slot, takes none.
//
// One process plays every job, so what a process gives a job is played too: its
// pid, its parents (a Processes that knows only these), and its death, which
// closes its descriptors and cleans up nothing. tests/slots.test.ts kills real
// ones. A join takes join's own steps one by one the first time, and join whole
// once each of the three is replayed. Both graphs have two jobs and one older
// run. Only the slot count changes.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, FileSystem, Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, expect, test } from "vite-plus/test";
import { inside, join, live, lockFolder, nextTicket, poll, type Queue } from "../src/heavy.ts";
import { Processes } from "../src/platform/capabilities.ts";
import { holdFlock, lockFd, openLock } from "../src/platform/flock.ts";
import { Unsupported } from "../src/platform/Platform.ts";

const SPEC = path(import.meta.dirname, "statechart", "heavy-queue");
type Of<A> = Record<string, A>;
type Vars = {
  pc: Of<string>;
  outer: Of<number>;
  stray: Of<boolean>;
  folder: number[];
  ticket: Of<number>;
  slot: Of<number>;
  had: Of<number>;
};
type Graph = { states: { start: boolean; vars: Vars }[]; steps: [number, string, number][] };
type Move = { action: string; to: Vars };

const flock = spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).stdout.trim();
const root = mkdtempSync(path(tmpdir(), "heavy-model-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const line = (pid: number) => `a job in /w, pid ${pid}, since 10:00:00`;
const pidOf = (job: string | number) => 1000 + Number(job);
const changed = <A>(from: Of<A>, to: Of<A>) => Object.keys(to).filter((key) => from[key] !== to[key]);

// For each step, the shortest way to it and the step. A path that a longer one
// starts with is dropped: the longer one makes the same comparisons.
function stepPaths(graph: Graph) {
  const steps = graph.steps.filter(([, action]) => action !== "Rest");
  const outOf = new Map<number, number[]>();
  steps.forEach(([from], k) => outOf.set(from, [...(outOf.get(from) ?? []), k]));
  const actionsFrom = (state: number) =>
    (outOf.get(state) ?? []).map((k) => ({ action: steps[k]![1], to: graph.states[steps[k]![2]]!.vars }));
  const starts = graph.states.flatMap((s, i) => (s.start ? [i] : []));
  const to = new Map(starts.map((s) => [s, [] as number[]]));
  for (const queue = [...starts]; queue.length > 0;) {
    const at = queue.shift()!;
    for (const k of outOf.get(at) ?? []) {
      const next = steps[k]![2];
      if (to.has(next)) continue;
      to.set(next, [...to.get(at)!, k]);
      queue.push(next);
    }
  }
  const paths = steps.map(([from], k) => {
    if (!to.has(from)) throw new Error(`the graph lists state ${from}, but no path reaches it`);
    return [...to.get(from)!, k];
  });
  const begun = new Set(paths.flatMap((p) => p.slice(1).map((_, n) => p.slice(0, n + 1).join())));
  return { steps, actionsFrom, paths: paths.filter((p) => !begun.has(p.join())) };
}

class World {
  q: Queue;
  parents = new Map<number, number>();
  // What each job's process holds: the folder, and its wait file and slot.
  folder = new Map<string, Scope.Closeable>();
  held = new Map<string, Scope.Closeable>();
  files = new Map<string, string>();
  fds = new Map<string, number>();
  old: Scope.Closeable | undefined;
  readonly count: number;
  constructor(dir: string, count: number) {
    this.q = { flock, dir };
    this.count = count;
  }

  // Most paths stop mid-job. Drop their locks before starting the next path.
  async dispose() {
    for (const scope of [...this.folder.values(), ...this.held.values(), this.old]) await this.close(scope);
    rmSync(this.q.dir, { recursive: true, force: true });
  }

  run<A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Processes>) {
    const no = () => Effect.fail(new Unsupported({ capability: "Processes", os: "model" }));
    return Effect.runPromise(
      effect.pipe(
        Effect.provideService(Processes, {
          startTicks: no,
          parent: (pid) => Effect.succeed(this.parents.get(pid) ?? 1),
          exe: no,
          cwd: no,
          inEnvironment: no,
          tmpdirs: no,
          held: no(),
          running: Effect.succeed([]),
          alive: no,
        }),
        Effect.provide(NodeServices.layer),
      ) as Effect.Effect<A, E, never>,
    );
  }
  slot = (id: number | string) => `${this.q.dir}/slot.${id}`;
  poll = (job: string) =>
    poll(this.q, this.files.get(job)!, this.count, `${line(pidOf(job))}\n`).pipe(Scope.provide(this.held.get(job)!));
  close = (scope: Scope.Closeable | undefined) => (scope ? this.run(Scope.close(scope, Exit.void)) : undefined);
  // Its process is gone: what it started has no parent of ours.
  orphan(job: string) {
    for (const [pid, parent] of this.parents) if (parent === pidOf(job)) this.parents.set(pid, 1);
  }

  async step(action: string, from: Vars, to: Vars, whole: boolean) {
    const moved = changed(from.pc, to.pc);
    // Kill ends the jobs inside the one it kills too.
    const job = moved.find((j) => action !== "Kill" || from.pc[j] !== "sharing")!;
    switch (action) {
      case "Ask":
      case "AskInside":
      case "AskStray":
        this.parents.set(pidOf(job), to.outer[job] && !to.stray[job] ? pidOf(to.outer[job]!) : 1);
        return;
      case "Share":
        return;
      case "ReadTickets": {
        const held = await this.run(Scope.make());
        this.held.set(job, held);
        if (whole) {
          const file = join(this.q, pidOf(job), `job ${job}\n`, 0).pipe(Scope.provide(held));
          this.files.set(job, await this.run(file));
          return;
        }
        const folder = await this.run(Scope.make());
        this.folder.set(job, folder);
        await this.run(lockFolder(this.q, 0).pipe(Scope.provide(folder)));
        this.files.set(job, await this.run(nextTicket(this.q, pidOf(job))));
        return;
      }
      case "MakeFile":
        this.fds.set(job, await this.run(openLock(this.files.get(job)!).pipe(Scope.provide(this.held.get(job)!))));
        return;
      case "LockFile":
        await this.run(lockFd(flock, this.fds.get(job)!, this.files.get(job)!, ["-n"]));
        await this.close(this.folder.get(job));
        this.folder.delete(job);
        return;
      case "ClearDead": {
        const [dead] = changed(from.ticket, to.ticket);
        const waiter = Object.keys(from.pc).find((j) => j !== dead && from.pc[j] === "waiting")!;
        expect((await this.run(live(this.q)))[0]?.ticket).toBe(this.files.get(waiter));
        return;
      }
      case "Take": {
        // The model allows either free slot. To reach slot 2 when both are free,
        // block the first choice for this legacy poll only.
        const id = to.had[job]!;
        const take = this.poll(job);
        const seen =
          id === 2 && from.slot[1] === 0
            ? await this.run(
                openLock(this.slot(1)).pipe(
                  Effect.flatMap((fd) => lockFd(flock, fd, this.slot(1), ["-n"])),
                  Effect.andThen(take),
                  Effect.scoped,
                ),
              )
            : await this.run(take);
        expect(seen).toEqual({ slot: this.slot(id), route: "fifo" });
        return;
      }
      case "GiveUp":
        await this.close(this.held.get(job));
        // Joined step by step, its scope does not know the file; join's does.
        rmSync(this.files.get(job)!, { force: true });
        return;
      case "Finish":
        await this.close(from.pc[job] === "running" ? this.held.get(job) : undefined);
        this.orphan(job);
        return;
      case "Kill": {
        // Aside while its scope closes, so that no finalizer finds it.
        const file = this.files.get(job);
        const left = from.ticket[job] !== 0;
        if (left) renameSync(file!, `${this.q.dir}/aside`);
        await this.close(this.folder.get(job));
        await this.close(this.held.get(job));
        if (left) renameSync(`${this.q.dir}/aside`, file!);
        this.orphan(job);
        return;
      }
      case "OldTakes": {
        const id = changed(from.slot, to.slot)[0]!;
        const file = this.slot(id);
        this.old = await this.run(Scope.make());
        await this.run(holdFlock(flock, file, "-n").pipe(Scope.provide(this.old)));
        writeFileSync(file, `${line(pidOf(to.slot[id]!))}\n`);
        return;
      }
      case "OldEnds":
        await this.close(this.old);
        return;
    }
    throw new Error(`no adapter for the model's action ${action}`);
  }

  // Inodes repeat across devices, and on btrfs /proc/locks and stat can disagree
  // on the device. Probe every candidate. Also probe locks the model expects:
  // the list can miss one when other locks change between pages.
  async observe(want: ReturnType<typeof expected>, locks = readFileSync("/proc/locks", "utf8")) {
    const names = readdirSync(this.q.dir);
    const locked = (file: string, wanted: boolean) =>
      (wanted || new RegExp(`FLOCK .*:${statSync(file).ino} `).test(locks)) && this.probe(file);
    const files: Of<boolean> = {};
    const slots: Of<string> = {};
    for (const name of names) {
      const file = path(this.q.dir, name);
      if (name.startsWith("wait.")) files[name] = await locked(file, want.files[name] === true);
      if (name.startsWith("slot.") && (await locked(file, name in want.slots))) {
        slots[name] = readFileSync(file, "utf8").split("\n", 1)[0]!;
      }
    }
    return { files, slots, folder: await locked(this.q.dir, want.folder) };
  }
  probe = (file: string) =>
    Effect.runPromise(
      openLock(file, "r").pipe(
        Effect.flatMap((fd) => lockFd(this.q.flock, fd, file, ["-n", "-s"])),
        Effect.as(false),
        Effect.catchTag("FlockFailed", (error) => (error.busy ? Effect.succeed(true) : Effect.fail(error))),
        Effect.scoped,
      ),
    );

  // What the model has no step for, the code does not do either.
  async refuses({ pc, outer, had, folder }: Vars, next: Move[]) {
    const can = (action: string, job: string) =>
      next.some((step) => step.action === action && step.to.pc[job] !== pc[job]);
    const did: string[] = [];
    for (const job of Object.keys(pc)) {
      if (pc[job] === "asked") {
        const shares = had[job] !== 0 && (await this.run(inside(this.slot(had[job]!), pidOf(job))));
        if (shares !== can("Share", job)) did.push(`job ${job}, outer ${outer[job]}, inside: ${shares}`);
        if (folder.length > 0 && (await this.run(lockFolder(this.q, 0).pipe(Effect.scoped, Effect.isSuccess))))
          did.push(`job ${job} read the tickets beside job ${folder.join()}`);
      }
      if (pc[job] === "waiting" && !can("Take", job) && !next.some((step) => step.action === "ClearDead")) {
        const seen = await this.run(this.poll(job));
        if (seen.slot !== undefined) did.push(`job ${job} took ${seen.slot}`);
      }
    }
    return did;
  }
}

const expected = ({ pc, ticket, slot, folder }: Vars) => ({
  files: Object.fromEntries(
    Object.keys(ticket)
      .filter((job) => ticket[job] !== 0)
      .map((job) => [`wait.${String(ticket[job]).padStart(12, "0")}.${pidOf(job)}`, pc[job] === "waiting"]),
  ),
  slots: Object.fromEntries(
    Object.entries(slot)
      .filter(([, holder]) => holder !== 0)
      .map(([id, holder]) => [`slot.${id}`, line(pidOf(holder))]),
  ),
  folder: folder.length > 0,
});

test.skipIf(!flock && !process.env.CI)("the same inode on another device does not lock the folder", async () => {
  const dir = mkdtempSync(path(root, "queue-"));
  const world = new World(dir, 1);
  const { dev, ino } = statSync(dir);
  const other = dev === 0x802 ? "08:01" : "08:02";
  const locks = `1: FLOCK  ADVISORY  WRITE 123 ${other}:${ino} 0 EOF\n`;
  const want = { files: {}, slots: {}, folder: false };
  expect(await world.observe(want, locks)).toEqual(want);
});

test("a failed open is not lock contention", async () => {
  const world = new World(root, 1);
  await expect(world.probe(path(root, "missing"))).rejects.toMatchObject({ _tag: "FlockOpen" });
});

test("a failed flock probe is not lock contention", async () => {
  const world = new World(root, 1);
  world.q = { dir: root, flock: path(root, "missing-flock") };
  await expect(world.probe(root)).rejects.toMatchObject({ _tag: "FlockFailed", busy: false });
});

test("the chart, graphs and proof come from the spec, configs and views as they are now", () => {
  const stale = ["sha256sums", "proof/sha256sum"].flatMap((sums) =>
    readFileSync(path(SPEC, sums), "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(/\s+/) as [string, string])
      .filter(([sum, name]) => {
        const now = createHash("sha256").update(readFileSync(path(SPEC, name)));
        return now.digest("hex") !== sum;
      })
      .map(([, name]) => name),
  );
  expect(stale, "run tests/statechart/heavy-queue/check.sh with Lean 4").toEqual([]);
  expect(readFileSync(path(SPEC, "proof/report.md"), "utf8")).toContain("\nClean. Closed proof");
});

// LaneSpec starts inside a poll. Rebuild each live snapshot from scratch so
// that a permitted take cannot change what the next waiter sees.
test.skipIf(!flock && !process.env.CI)("every lane poll on real flocks", { timeout: 300_000 }, async () => {
  type Lane = Vars & { lane: { legacy: number; fast: number; spent: number[] } };
  const graph: Graph = JSON.parse(readFileSync(path(SPEC, "graph-lane.json"), "utf8"));
  const { actionsFrom } = stepPaths(graph);
  const polls = graph.states.flatMap(({ vars }, i) =>
    Object.entries(vars.ticket).flatMap(([j, t]) => (t ? [{ i, j }] : [])),
  );
  const replay = ({ i, j }: (typeof polls)[number]) =>
    Effect.gen(function* () {
      const { ticket, slot, lane } = graph.states[i]!.vars as Lane;
      const to = actionsFrom(i).find((m) => m.action === "LaneTake" && m.to.slot[m.to.had[j]!] === Number(j))?.to as
        | Lane
        | undefined;
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ directory: root });
      const file = (k: number) => `${dir}/wait.${k}.${pidOf(k)}`;
      const holder = (s: string | number) => `${dir}/slot.${s}`;
      for (const k of Object.values(ticket).filter(Boolean)) {
        yield* holdFlock(flock, file(k), "-n");
        const meta = lane.legacy === k ? "" : k >= 3 ? "v1 short\n" : "v1 ordinary\n";
        writeFileSync(file(k), `job ${k}\n${meta}`);
        if (lane.spent.includes(k)) yield* (yield* FileSystem.FileSystem).chmod(file(k), 0o400);
      }
      for (const [s, k] of Object.entries(slot)) {
        if (!k) continue;
        yield* holdFlock(flock, holder(s), "-n");
        const meta = k === lane.fast ? "v1 fast 30000\n" : s === "3" && k >= 3 ? "v1 fast 0\n" : "";
        if (meta) yield* holdFlock(flock, `${dir}/fast.${s}`, "-n");
        writeFileSync(holder(s), `job ${k}\n${meta}`);
      }
      yield* TestClock.adjust("30 seconds");
      const seen = yield* poll({ dir, flock }, file(Number(j)), 3, "new\n");
      expect(seen.slot, `${i}:${j}`).toBe(to && holder(to.had[j]!));
      if (seen.slot)
        expect(readFileSync(seen.slot, "utf8")).toBe(to!.lane.fast === Number(j) ? "new\nv1 fast 30000\n" : "new\n");
      for (const k of Object.values(to?.ticket ?? ticket).filter(Boolean)) {
        expect((statSync(file(k)).mode & 0o200) === 0).toBe((to?.lane ?? lane).spent.includes(k));
      }
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()));
  await Effect.runPromise(Effect.forEach(polls, replay, { concurrency: 8 }).pipe(Effect.provide(NodeServices.layer)));
});

// Linux: it reads /proc/locks. CI must have flock.
test.skipIf(process.platform !== "linux" || (!flock && !process.env.CI)).for([
  [1, "graph.json"],
  [2, "graph-two.json"],
] as const)("every step with %i slot(s) in %s replays on src/heavy.ts", { timeout: 300_000 }, async ([count, file]) => {
  const graph: Graph = JSON.parse(readFileSync(path(SPEC, file), "utf8"));
  expect(Object.keys(graph.states[0]!.vars.slot)).toHaveLength(count);
  const { steps, actionsFrom, paths } = stepPaths(graph);
  const replayed = new Set<number>();
  const seen = new Set<number>();
  const mismatches: string[] = [];
  // The three steps of one job's join from step N of a path, all replayed before.
  const joins = (at: number[], n: number) => {
    const three = at.slice(n, n + 3);
    const jobs = three.map((k) => changed(graph.states[steps[k]![0]]!.vars.pc, graph.states[steps[k]![2]]!.vars.pc)[0]);
    return (
      three.map((k) => steps[k]![1]).join() === "ReadTickets,MakeFile,LockFile" &&
      new Set(jobs).size === 1 &&
      three.every((k) => replayed.has(k))
    );
  };
  let next = 0;
  const worker = async () => {
    for (let at = paths[next++]; at; at = paths[next++]) {
      const world = new World(mkdtempSync(path(root, "queue-")), count);
      try {
        const names: string[] = [];
        for (let n = 0; n < at.length; n++) {
          const whole = joins(at, n);
          const [from, action] = steps[at[n]!]!;
          if (whole) n += 2;
          const to = steps[at[n]!]![2];
          const vars = graph.states[to]!.vars;
          names.push(whole ? "join" : action);
          await world.step(action, graph.states[from]!.vars, vars, whole);
          const want = expected(vars);
          const got = await world.observe(want);
          const did = seen.has(to) ? [] : await world.refuses(vars, actionsFrom(to));
          seen.add(to);
          replayed.add(at[n]!);
          if (!isDeepStrictEqual(want, got) || did.length > 0) {
            mismatches.push(
              `${names.join(" → ")}\n  model ${JSON.stringify(want)}\n  code  ${JSON.stringify(got)} ${did.join("; ")}`,
            );
            break;
          }
        }
      } finally {
        await world.dispose();
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  expect(mismatches.slice(0, 5)).toEqual([]);
  expect(replayed.size).toBe(steps.length);
});
