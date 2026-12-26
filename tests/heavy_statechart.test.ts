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
// once each of the three is replayed. Only replay.cfg's graph is replayed
// (two jobs, one slot, one older run); more of each are checked in the model.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, FileSystem, Scope } from "effect";
import { afterAll, expect, test } from "vite-plus/test";
import { ahead, inside, join, lockFolder, nextTicket, poll, type Queue } from "../src/heavy.ts";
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
const graph: Graph = JSON.parse(readFileSync(path(SPEC, "graph.json"), "utf8"));
// The model's own end, which changes nothing.
const steps = graph.steps.filter(([, action]) => action !== "Rest");
const outOf = new Map<number, number[]>();
steps.forEach(([from], k) => outOf.set(from, [...(outOf.get(from) ?? []), k]));
const actionsFrom = (state: number) =>
  (outOf.get(state) ?? []).map((k) => ({ action: steps[k]![1], to: graph.states[steps[k]![2]]!.vars }));

const flock = spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).stdout.trim();
const root = mkdtempSync(path(tmpdir(), "heavy-model-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const OLD = 900;
const pidOf = (job: string | number) => 1000 + Number(job);
const changed = <A>(from: Of<A>, to: Of<A>) => Object.keys(to).filter((key) => from[key] !== to[key]);

// For each step, the shortest way to it and the step. A path that a longer one
// starts with is dropped: the longer one makes the same comparisons.
function stepPaths() {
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
  return paths.filter((p) => !begun.has(p.join()));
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
  constructor(dir: string) {
    this.q = { flock, dir };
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
  slot = () => `${this.q.dir}/slot.1`;
  line = (pid: number) => `a job in /w, pid ${pid}, since 10:00:00\n`;
  poll = (job: string) =>
    poll(this.q, this.files.get(job)!, 1, this.line(pidOf(job))).pipe(Scope.provide(this.held.get(job)!));
  inside = (job: string) => this.run(inside(this.slot(), pidOf(job)));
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
        expect(await this.run(ahead(this.q, this.files.get(waiter)!))).toBeUndefined();
        return;
      }
      case "Take":
        expect(await this.run(this.poll(job))).toEqual({ slot: this.slot() });
        return;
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
      case "OldTakes":
        this.old = await this.run(Scope.make());
        await this.run(holdFlock(flock, this.slot(), "-n").pipe(Scope.provide(this.old)));
        writeFileSync(this.slot(), this.line(OLD));
        return;
      case "OldEnds":
        await this.close(this.old);
        return;
    }
    throw new Error(`no adapter for the model's action ${action}`);
  }

  // The wait files, and whether the slot and the folder are locked. The kernel's
  // list says so by inode, without the program a probe starts. It comes in pages,
  // and leaves a held lock out when others change between two: where the model
  // has one that it does not list, flock itself says.
  async observe(want: { slot: boolean; folder: boolean }) {
    const names = readdirSync(this.q.dir);
    const locks = readFileSync("/proc/locks", "utf8");
    const locked = async (file: string, held: boolean) =>
      new RegExp(`FLOCK .*:${statSync(file).ino} `).test(locks) || (held && (await this.probe(file)));
    return {
      files: names.filter((name) => name.startsWith("wait.")).sort(),
      slot: names.includes("slot.1") && (await locked(this.slot(), want.slot)),
      folder: await locked(this.q.dir, want.folder),
    };
  }
  probe = (file: string) =>
    this.run(
      openLock(file, "r").pipe(
        Effect.flatMap((fd) => lockFd(flock, fd, file, ["-n", "-s"])),
        Effect.isFailure,
        Effect.scoped,
      ),
    );

  // What the model has no step for, the code does not do either.
  async refuses(state: number) {
    const { pc, outer, had, folder } = graph.states[state]!.vars;
    const next = actionsFrom(state);
    const can = (action: string, job: string) =>
      next.some((step) => step.action === action && step.to.pc[job] !== pc[job]);
    const did: string[] = [];
    for (const job of Object.keys(pc)) {
      if (pc[job] === "asked") {
        const shares = had[job] !== 0 && (await this.inside(job));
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

const expected = ({ ticket, slot, folder }: Vars) => ({
  files: Object.keys(ticket)
    .filter((job) => ticket[job] !== 0)
    .map((job) => `wait.${String(ticket[job]).padStart(12, "0")}.${pidOf(job)}`)
    .sort(),
  slot: Object.values(slot).some((holder) => holder !== 0),
  folder: folder.length > 0,
});

test("the chart, graph.json and the proof come from the spec, configs and views as they are now", () => {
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

// Linux: it reads /proc/locks. CI must have flock.
test.skipIf(process.platform !== "linux" || (!flock && !process.env.CI))(
  "every step in the model's graph replays on src/heavy.ts",
  async () => {
    const paths = stepPaths();
    const replayed = new Set<number>();
    const seen = new Set<number>();
    const mismatches: string[] = [];
    // The three steps of one job's join from step N of a path, all replayed before.
    const joins = (at: number[], n: number) => {
      const three = at.slice(n, n + 3);
      const jobs = three.map(
        (k) => changed(graph.states[steps[k]![0]]!.vars.pc, graph.states[steps[k]![2]]!.vars.pc)[0],
      );
      return (
        three.map((k) => steps[k]![1]).join() === "ReadTickets,MakeFile,LockFile" &&
        new Set(jobs).size === 1 &&
        three.every((k) => replayed.has(k))
      );
    };
    let next = 0;
    const worker = async () => {
      for (let at = paths[next++]; at; at = paths[next++]) {
        const world = new World(mkdtempSync(path(root, "queue-")));
        const names: string[] = [];
        for (let n = 0; n < at.length; n++) {
          const whole = joins(at, n);
          const [from, action] = steps[at[n]!]!;
          if (whole) n += 2;
          const to = steps[at[n]!]![2];
          const vars = graph.states[to]!.vars;
          names.push(whole ? "join" : action);
          await world.step(action, graph.states[from]!.vars, vars, whole);
          const want = JSON.stringify(expected(vars));
          const got = JSON.stringify(await world.observe(expected(vars)));
          const did = seen.has(to) ? [] : await world.refuses(to);
          seen.add(to);
          replayed.add(at[n]!);
          if (want !== got || did.length > 0) {
            mismatches.push(`${names.join(" → ")}\n  model ${want}\n  code  ${got} ${did.join("; ")}`);
            break;
          }
        }
        rmSync(world.q.dir, { recursive: true, force: true });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(replayed.size).toBe(steps.length);
  },
  300_000,
);
