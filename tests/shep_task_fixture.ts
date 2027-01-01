// A world for `bercail shep task dispatch` (src/dispatch) at its boundaries:
// bd, hc, gh and handoff-spawn are answered in memory through a fake Proc, the
// kernel's view of Pi processes is a table behind a fake Processes, the clock
// is simulated, and git is real, in a throwaway repo with a worktree per desk.
// Files under the state and runtime folders are real, in the test's temp dir.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Clock, ConfigProvider, Duration, Effect, Layer, Stream } from "effect";
import * as PlatformError from "effect/PlatformError";
import { taskCommand } from "../src/dispatch/ready.ts";
import { Env, Host, Proc, Processes, Which } from "../src/platform/capabilities.ts";
import type { ProcResult } from "../src/platform/capabilities.ts";
import { Platform } from "../src/platform/Platform.ts";
import { UserConfigLive } from "../src/platform/config.ts";
import { PathsPosix } from "../src/platform/posix/paths.ts";
import { ProcLive } from "../src/platform/proc.ts";

export type Json = Record<string, any>;

export interface Term {
  address: string;
  cwd: string;
  state: string;
  pid?: number;
  labels?: Record<string, string>;
  foreground?: { pid?: number; name?: string; argv?: Array<string> };
  status?: unknown;
}

// A process as /proc shows it: what isPi, the start-time check and the
// foreground walk read.
export interface Pi {
  ticks: string;
  exe: string;
  cwd: string;
  parent?: number;
}

// What a handoff-spawn stand-in did: printed stdout and exited, or ran past
// [shep] spawn_timeout, so timeout(1) stopped it (exit 124).
export type SpawnResult = { stdout?: string; stderr?: string; exitCode?: number } | "timeout";
export type Spawner = (args: ReadonlyArray<string>) => SpawnResult;

export interface Flags {
  readonly dryRun?: boolean;
  readonly waitReady?: boolean;
}

// The handoff-spawn path dispatch is given; never run, only matched.
export const SPAWN = "/fake/handoff-spawn";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const ok = (stdout = ""): ProcResult => ({ exitCode: 0, stdout, stderr: "" });
const exit = (exitCode: number, stderr = ""): ProcResult => ({ exitCode, stdout: "", stderr });

// value without key: a record as it was before that field existed.
export const without = (value: Json, key: string): Json =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

// The value of flag in a spawn's argv.
export const flag = (args: ReadonlyArray<string>, name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};

export class World {
  readonly dir: string;
  readonly home: string;
  readonly state: string;
  readonly runtime: string;
  readonly claims: string;
  readonly sessions: string;
  readonly repo: string;
  readonly fix: string;
  readonly env: Record<string, string>;
  // bd's issues for each repo it is run in; this repo's by default.
  readonly stores = new Map<string, Map<string, Json>>();
  readonly terminals = new Map<string, Term>();
  readonly processes = new Map<number, Pi>();
  // Every bd, hc, gh and handoff-spawn call, as "bd show app-1 --json".
  readonly calls: Array<string> = [];
  // The argv of each handoff-spawn run, and the time limit of each bd call.
  readonly spawns: Array<ReadonlyArray<string>> = [];
  readonly timeouts: Array<{ command: string; argv: ReadonlyArray<string>; timeout?: number }> = [];
  spawn: Spawner = () => {
    throw new Error("this test set no handoff-spawn");
  };
  // handoff-spawn --check-model: every model, unless a test lists some.
  models: ReadonlyArray<string> | null = null;
  // pi --list-models, as dispatch reads it for Shep's model.
  listing = "";
  pr: Json = { headRefName: "fix", headRefOid: "", isCrossRepository: false };
  // bd update runs this before it writes, with the issue as it is then.
  beforeUpdate: (issue: Json) => void = () => {};
  // The simulated wall clock, in ms. Each sleep moves it on and runs onSleep.
  now = Date.parse("2026-11-20T12:00:00Z");
  sleeps = 0;
  onSleep: () => void = () => {};
  pid = 0;
  // hc label fails, as when the core is restarting.
  labelFails = false;
  // hc ls by label fails, likewise.
  listFails = false;
  // herdr-app ls: by default every space named by a terminal is open.
  spaceListing?: ProcResult;
  // Run before each git and hc call dispatch makes: a desk may change between two reads.
  onGit: (args: ReadonlyArray<string>) => void = () => {};
  onHc: (args: ReadonlyArray<string>) => void = () => {};
  // The machine's memory as Host reports it, in bytes: plenty, unless a test says.
  memory = { free: 16 * 1024 ** 3, total: 32 * 1024 ** 3 };
  private nextPid = 4000;
  private nextTicks = 900_000;

  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), "shep-task-")));
    this.home = join(this.dir, "home");
    this.state = join(this.home, ".local/state/bercail");
    this.runtime = join(this.dir, "run");
    this.claims = join(this.runtime, "bercail/open-sessions");
    this.sessions = join(this.dir, "sessions");
    this.repo = join(this.dir, "repo");
    this.fix = `${this.repo}.fix`;
    mkdirSync(join(this.state, "desk-sessions"), { recursive: true });
    mkdirSync(this.runtime, { mode: 0o700 });
    mkdirSync(this.sessions);
    mkdirSync(join(this.dir, "tmp"));
    // The whole environment dispatch sees: nothing of the desk running the tests.
    this.env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: this.home,
      XDG_CONFIG_HOME: join(this.home, ".config"),
      XDG_STATE_HOME: join(this.home, ".local/state"),
      XDG_DATA_HOME: join(this.home, ".local/share"),
      XDG_CACHE_HOME: join(this.home, ".cache"),
      XDG_RUNTIME_DIR: this.runtime,
      TMPDIR: join(this.dir, "tmp"),
      BERCAIL_HANDOFF_SPAWN: SPAWN,
    };
    this.gitInit(this.repo);
    appendFileSync(join(this.repo, ".git/info/exclude"), ".bercail/\n");
    this.git(this.repo, "remote", "add", "origin", "https://github.com/o/app.git");
    this.git(this.repo, "worktree", "add", "-qb", "fix", this.fix);
    this.stores.set(this.repo, new Map());
    this.put({ id: "app-1", title: "Repair login", status: "closed", metadata: {} });
    // Desk t9 runs Pi in the fix checkout, on session s1, as its handoff says.
    this.pid = this.startPi();
    this.owner("t9", "s1");
    this.handoffs([{ path: this.fix, branch: "fix", issue: "app-1", space: "sp1", desk: "t9", target: "pr:12" }]);
  }

  remove() {
    rmSync(this.dir, { recursive: true, force: true });
  }

  // The variables every git here runs with, the tests' own and dispatch's:
  // no system or user config, and no repo above the temp dir.
  get gitEnv() {
    return {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(this.home, ".gitconfig"),
      GIT_CEILING_DIRECTORIES: this.dir,
      GIT_ALLOW_PROTOCOL: "file",
    };
  }

  // git as a person runs it here.
  git(cwd: string, ...args: ReadonlyArray<string>) {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      env: { ...this.env, ...this.gitEnv },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  gitInit(path: string) {
    this.git(this.dir, "init", "-q", "-b", "main", path);
    this.git(path, "config", "user.email", "test@example.com");
    this.git(path, "config", "user.name", "test");
    writeFileSync(join(path, "file.txt"), "base\n");
    this.git(path, "add", "file.txt");
    this.git(path, "commit", "-qm", "base");
  }

  // Commits file name on the branch checked out in path.
  commit(path: string, name: string, text = `${name}\n`) {
    writeFileSync(join(path, name), text);
    this.git(path, "add", name);
    this.git(path, "commit", "-qm", name);
    return this.git(path, "rev-parse", "HEAD");
  }

  // ---- bd ----

  issues(repo = this.repo) {
    let store = this.stores.get(repo);
    if (!store) {
      store = new Map();
      this.stores.set(repo, store);
    }
    return store;
  }

  put(issue: Json, repo = this.repo) {
    this.issues(repo).set(issue.id, structuredClone(issue));
  }

  issue(id = "app-1", repo = this.repo): Json {
    const issue = this.issues(repo).get(id);
    if (!issue) {
      throw new Error(`no issue ${id}`);
    }
    return issue;
  }

  task(id = "app-1", repo = this.repo): Json | undefined {
    return this.issue(id, repo).metadata?.bercail_task;
  }

  setTask(task: Json | undefined, id = "app-1") {
    this.issue(id).metadata = { ...this.issue(id).metadata, bercail_task: task };
  }

  private bd(args: ReadonlyArray<string>, cwd: string): ProcResult {
    const store = this.issues(cwd);
    const [op, id] = args;
    if (op === "show") {
      const issue = store.get(id);
      return issue ? ok(JSON.stringify(issue)) : exit(1, `no issue ${id}`);
    }
    if (op === "list") {
      return ok(JSON.stringify([...store.keys()].sort().map((key) => store.get(key))));
    }
    if (op === "update") {
      const issue = store.get(id);
      if (!issue) {
        return exit(1, `no issue ${id}`);
      }
      this.beforeUpdate(issue);
      for (let i = 2; i < args.length; i++) {
        if (args[i] === "--metadata") {
          const file = args[++i].replace(/^@/, "");
          issue.metadata = { ...issue.metadata, ...JSON.parse(readFileSync(file, "utf8")) };
        } else if (args[i] === "--status") {
          issue.status = args[++i];
        } else if (args[i] === "--defer=") {
          delete issue.defer_until;
        } else if (args[i] !== "--json") {
          return exit(2, `bd update: unknown ${args[i]}`);
        }
      }
      return ok(JSON.stringify(issue));
    }
    return exit(2, `bd ${op}: not served`);
  }

  // ---- hc ----

  term(t: Term) {
    this.terminals.set(t.address, structuredClone(t));
  }

  // An idle shell, as a space's first terminal shows in hc: its own process, a bare shell.
  shellIn(address: string, cwd: string, space = "sp-new") {
    this.term({
      address,
      cwd,
      state: "live",
      pid: 4100,
      foreground: { name: "bash", pid: 4100, argv: ["/usr/bin/bash"] },
      labels: { "herdr.space": space },
    });
  }

  private hc(args: ReadonlyArray<string>): ProcResult {
    if (args[0] === "ls") {
      const want: Array<[string, string]> = [];
      for (let i = 1; i < args.length; i++) {
        if (args[i] === "--label") {
          const [key, ...rest] = args[++i].split("=");
          want.push([key, rest.join("=")]);
        }
      }
      if (this.listFails && want.length > 0) {
        return exit(1, "core restarting");
      }
      const terminals = [...this.terminals.keys()]
        .sort()
        .map((key) => this.terminals.get(key)!)
        .filter((t) => want.every(([key, value]) => t.labels?.[key] === value));
      return ok(JSON.stringify({ terminals }));
    }
    if (args[0] === "get") {
      const t = this.terminals.get(args[1]);
      return t ? ok(JSON.stringify(t)) : exit(1, `no terminal ${args[1]}`);
    }
    // A label: dispatch sets one only on a desk it recognizes as the job's.
    if (args[0] === "label") {
      const t = this.terminals.get(args[1]);
      if (!t || this.labelFails) {
        return exit(1, `no terminal ${args[1]}`);
      }
      for (const pair of args.slice(2)) {
        const [key, ...rest] = pair.split("=");
        t.labels = { ...t.labels, [key]: rest.join("=") };
      }
      return ok();
    }
    return exit(8, `hc ${args[0]}: dispatch never runs, sends to or ends a terminal`);
  }

  // ---- processes and desks ----

  // A Pi process in cwd (the fix checkout by default): a new pid and start time.
  startPi(cwd = this.fix, exe = join(this.dir, "bin/pi")) {
    const pid = this.nextPid++;
    this.nextTicks += 137;
    this.processes.set(pid, { ticks: String(this.nextTicks), exe, cwd: realpathSync(cwd) });
    return pid;
  }

  ticks(pid = this.pid) {
    const p = this.processes.get(pid);
    if (!p) {
      throw new Error(`no process ${pid}`);
    }
    return p.ticks;
  }

  // An open-sessions claim: pid has these sessions open.
  claim(pid: number, sessions: ReadonlyArray<string>, ticks = this.ticks(pid)) {
    mkdirSync(this.claims, { recursive: true });
    writeFileSync(join(this.claims, `${pid}.json`), JSON.stringify({ pid, start_ticks: ticks, sessions }));
  }

  // Desk `desk` runs Pi `pid` on session `session` in cwd: its session file,
  // its claim, its terminal and its desk record, as a live bercail desk has them.
  owner(desk: string, session: string, { pid = this.pid, cwd = this.fix, issue = "app-1", space = "sp1" } = {}) {
    const file = join(this.sessions, `${session}.jsonl`);
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: session, cwd }) + "\n");
    this.claim(pid, [session]);
    this.term({
      address: desk,
      cwd,
      state: "live",
      foreground: { pid },
      labels: { "bercail.role": "agent", "bercail.issue": issue, "bercail.space": space },
      status: { state: "working" },
    });
    this.write(this.deskRecord(desk), {
      address: desk,
      cwd,
      session,
      session_file: file,
      space,
      issue,
      harness: "pi",
      pid,
      start_ticks: this.ticks(pid),
      follow_up: 1,
    });
  }

  deskRecord(desk: string) {
    return join(this.state, "desk-sessions", `${desk}.json`);
  }

  // A Pi in a new terminal of the desk's space and checkout, on its session:
  // Herdr's resume or a /resume, outside the wrapper, so its record and label
  // name no issue. The old desk's terminal is gone.
  resumeAs(desk: string, { from = "t9", session = "s1", issue = "" } = {}) {
    this.terminals.delete(from);
    this.processes.delete(this.pid);
    rmSync(join(this.claims, `${this.pid}.json`), { force: true });
    this.pid = this.startPi();
    this.owner(desk, session, { issue });
    if (!issue) {
      const t = this.terminals.get(desk)!;
      delete t.labels!["bercail.issue"];
    }
  }

  // A reboot and bercail desk restore: the same desk and session in a new Pi.
  restore(desk = "t9", session = "s1", cwd = this.fix) {
    this.processes.delete(this.pid);
    rmSync(join(this.claims, `${this.pid}.json`), { force: true });
    this.pid = this.startPi(cwd);
    this.owner(desk, session, { cwd });
  }

  // ---- files ----

  read(path: string): Json {
    return JSON.parse(readFileSync(path, "utf8"));
  }

  write(path: string, value: unknown) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }

  edit(path: string, change: (value: Json) => Json | void) {
    const value = this.read(path);
    this.write(path, change(value) ?? value);
  }

  get handoffFile() {
    return join(this.state, "handoffs.jsonl");
  }

  // Replaces handoffs.jsonl with these lines; none removes it.
  handoffs(lines?: ReadonlyArray<Json>) {
    if (!lines) {
      rmSync(this.handoffFile, { force: true });
      return;
    }
    writeFileSync(this.handoffFile, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  }

  readHandoffs(): Array<Json> {
    return existsSync(this.handoffFile)
      ? readFileSync(this.handoffFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  }

  // Appends a line as handoff-spawn logs it, and gives back what it prints.
  logHandoff(line: Json) {
    appendFileSync(this.handoffFile, JSON.stringify(line) + "\n");
    return JSON.stringify(line);
  }

  // A normal cleanup of the fix checkout.
  retire(path: string, at: string) {
    appendFileSync(
      join(this.state, "retired.jsonl"),
      JSON.stringify({ v: 1, at, path, repo: this.repo, branch: "fix" }) + "\n",
    );
  }

  // An ISO time to the second, as bercail's records hold it.
  iso(ms = this.now) {
    return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
  }

  // The follow-up files queued for desk, or for every desk, in name order.
  followUps(desk?: string): Array<string> {
    const root = join(this.state, "desk-follow-ups");
    if (!existsSync(root)) {
      return [];
    }
    const desks = desk ? [desk] : readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory());
    return desks.flatMap((d) =>
      existsSync(join(root, d))
        ? readdirSync(join(root, d))
            .filter((f) => f.endsWith(".json"))
            .sort()
            .map((f) => join(root, d, f))
        : [],
    );
  }

  // The request ids queued to desk, in the order the desk takes them.
  queuedIds(desk?: string) {
    return this.followUps(desk).map((f) => this.read(f).request.id);
  }

  spawnLines() {
    return this.spawns.map((args) => args.join(" "));
  }

  // dispatch asked hc to change a terminal: run, send, keys, kill, rm or label.
  hcWrites() {
    return this.calls.filter((c) => /^hc (run|send|keys|kill|rm|label)\b/.test(c));
  }

  // The issues, every entry under bercail's state with each file's contents,
  // and each checkout's git index, as they are now: to show a dry run left them.
  snapshot() {
    const walk = (root: string): Array<string> =>
      existsSync(root)
        ? readdirSync(root, { withFileTypes: true }).flatMap((e) => {
            const path = join(root, e.name);
            return e.isDirectory() ? [path + "/", ...walk(path)] : [`${path} ${sha(readFileSync(path))}`];
          })
        : [];
    const stores = [...this.stores].map(([repo, store]) => [repo, [...store.values()]]);
    const indexes = walk(join(this.repo, ".git")).filter((line) => /\/index [0-9a-f]+$/.test(line));
    return JSON.stringify({ stores, state: walk(this.state).sort(), indexes: indexes.sort() });
  }

  // ---- the host dispatch runs on ----

  private proc = Layer.effect(
    Proc,
    Effect.map(Proc, (real) => {
      return Proc.of({
        lines: (command) => Stream.die(new Error(`dispatch streamed ${command}, which this world does not serve`)),
        run: (command, args, options) =>
          Effect.suspend(() => {
            this.timeouts.push({ command, argv: args, timeout: options?.timeout });
            const cwd = options?.cwd ?? "";
            switch (command) {
              // No time limit on git: a time limit is a sleep on the simulated
              // clock. dispatch drops GIT_* from what it passes; the world adds its own.
              case "git":
                this.onGit(args);
                return real.run(command, args, {
                  ...options,
                  timeout: undefined,
                  env: { ...options?.env, ...this.gitEnv },
                });
              case "bd":
                this.calls.push(`bd ${args.join(" ")}`);
                return Effect.sync(() => this.bd(args, cwd));
              case "hc":
                this.calls.push(`hc ${args.join(" ")}`);
                this.onHc(args);
                return Effect.sync(() => this.hc(args));
              case "herdr-app": {
                this.calls.push(`herdr-app ${args.join(" ")}`);
                if (args.join(" ") !== "ls") {
                  return Effect.die(new Error(`unexpected herdr-app ${args.join(" ")}`));
                }
                const ids = [...this.terminals.values()].flatMap(({ labels }) => [
                  labels?.["herdr.space"],
                  labels?.["bercail.space"],
                ]);
                const spaces = [...new Set(ids.filter(Boolean))].map((id) => ({ id }));
                return Effect.succeed(this.spaceListing ?? ok(JSON.stringify({ spaces })));
              }
              case "gh":
                this.calls.push(`gh ${args.join(" ")}`);
                return Effect.sync(() => ok(JSON.stringify(this.pr)));
              case SPAWN:
                return Effect.sync(() => this.checkModel(args));
              case "pi":
                this.calls.push(`pi ${args.join(" ")}`);
                return Effect.sync(() => ok(this.listing));
              case "timeout":
                return Effect.sync(() => this.spawnUnderTimeout(args));
              default:
                return Effect.die(new Error(`dispatch ran ${command}, which this world does not serve`));
            }
          }),
      });
    }),
  ).pipe(Layer.provide(ProcLive));

  private checkModel(args: ReadonlyArray<string>): ProcResult {
    if (args[0] !== "--check-model") {
      throw new Error(`handoff-spawn ran outside timeout: ${args.join(" ")}`);
    }
    this.calls.push(`check ${args[1]}`);
    return !this.models || this.models.includes(args[1])
      ? ok()
      : exit(1, `handoff-spawn: Pi has no model ${args[1]}. pi --list-models lists the ones you can use.\n`);
  }

  // timeout --kill-after=10 SECS env BERCAIL_TASK_RESERVED=1 handoff-spawn ARGS…
  private spawnUnderTimeout(argv: ReadonlyArray<string>): ProcResult {
    const [kill, secs, envCmd, reserved, spawn, ...args] = argv;
    if (
      kill !== "--kill-after=10" ||
      !/^\d+$/.test(secs) ||
      envCmd !== "env" ||
      reserved !== "BERCAIL_TASK_RESERVED=1"
    ) {
      throw new Error(`handoff-spawn run another way: ${argv.join(" ")}`);
    }
    if (spawn !== SPAWN) {
      throw new Error(`dispatch ran ${spawn}, not the handoff-spawn it was given`);
    }
    this.calls.push(`spawn ${args.join(" ")}`);
    this.spawns.push(args);
    const result = this.spawn(args);
    if (result === "timeout") {
      return exit(124);
    }
    return { exitCode: result.exitCode ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  }

  private kernel = Layer.succeed(
    Processes,
    Processes.of({
      startTicks: (pid) => this.lookup(pid, "stat", (p) => p.ticks),
      parent: (pid) => this.lookup(pid, "stat", (p) => p.parent ?? 1),
      exe: (pid) => this.lookup(pid, "exe", (p) => p.exe),
      cwd: (pid) => this.lookup(pid, "cwd", (p) => p.cwd),
      inEnvironment: () => Effect.succeed(false),
      tmpdirs: () => Effect.succeed(new Set<string>()),
      held: Effect.succeed(new Set<string>()),
      running: Effect.succeed([]),
      alive: () => Effect.succeed(false),
    }),
  );

  // A gone pid has no /proc entry: ENOENT, as reading it gives.
  private lookup<A>(pid: number, entry: string, read: (p: Pi) => A) {
    return Effect.suspend(() => {
      const p = this.processes.get(pid);
      return p
        ? Effect.succeed(read(p))
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFile",
              pathOrDescriptor: `/proc/${pid}/${entry}`,
              description: `ENOENT: no such file or directory, open '/proc/${pid}/${entry}'`,
            }),
          );
    });
  }

  readonly clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => this.now,
    currentTimeMillis: Effect.sync(() => this.now),
    currentTimeNanosUnsafe: () => BigInt(this.now) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(this.now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(this.now) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(this.now) * 1_000_000n),
    sleep: (duration) =>
      Effect.sync(() => {
        this.now += Duration.toMillis(duration);
        this.sleeps++;
        this.onSleep();
      }),
  };

  // Built for each dispatch, so a test may change the environment between runs.
  layer() {
    const env = { ...this.env };
    return Layer.mergeAll(
      this.proc,
      this.kernel,
      UserConfigLive.pipe(Layer.provideMerge(PathsPosix)),
      Layer.succeed(
        Host,
        Host.of({
          name: Effect.succeed("linux/test"),
          worktrunk: "wt",
          program: (name) => name,
          uid: undefined,
          memory: Effect.sync(() => this.memory),
        }),
      ),
      Layer.succeed(Env, Env.of({ vars: Effect.succeed(env), namesIntact: Effect.succeed(true) })),
      // No flock, so no queue for heavy work.
      Layer.succeed(Which, Which.of({ find: () => Effect.succeedNone })),
      Layer.succeed(Platform, Platform.of({ os: "linux", target: "linux-x64" })),
    ).pipe(
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    );
  }

  // `bercail shep task dispatch [--dry-run] [--wait-ready]` with this request
  // on stdin: its answer, or its failure.
  dispatch(request: unknown, flags: Flags = {}) {
    return taskCommand(JSON.parse(JSON.stringify(request)), {
      dryRun: !!flags.dryRun,
      waitReady: !!flags.waitReady,
    }).pipe(Effect.provide(this.layer()), Effect.provideService(Clock.Clock, this.clock)) as Effect.Effect<
      Json,
      { readonly message: string }
    >;
  }

  // The words a refused dispatch fails with.
  refused(request: unknown, flags: Flags = {}) {
    return Effect.flip(this.dispatch(request, flags)).pipe(Effect.map((error) => error.message));
  }

  // ---- requests, as Shep sends them ----

  // A follow-up for app-1's PR, request id `id`. Each request names a kind, which only a follow-up needs.
  request(id = "r1", fields: Json = {}): Json {
    return {
      repo: this.repo,
      issue: "app-1",
      target: "https://github.com/o/app/pull/12/",
      requestId: id,
      stage: "autopilot",
      message: "Amend with gt m -a and publish the new head",
      kind: "review",
      ...fields,
    };
  }

  // A first dispatch for a new bstack desk on branch (fresh by default).
  create(id = "r1", branch = "fresh", fields: Json = {}): Json {
    return this.request(id, { branch, stage: "bstack", ...fields });
  }

  adopt(id = "r1", fields: Json = {}): Json {
    return this.request(id, { adoptReason: "desk t9 exited; Simon asked to update the PR", ...fields });
  }

  // A bstack job on its own target, task:app-1.
  job(id = "r1", fields: Json = {}): Json {
    return {
      repo: this.repo,
      issue: "app-1",
      target: "task:app-1",
      requestId: id,
      stage: "bstack",
      message: "Build the login",
      kind: "scope",
      ...fields,
    };
  }

  // ---- handoff-spawn stand-ins ----

  // Starts desk `desk` in `path` (making the worktree when missing, from
  // --base when given) in space sp-new, logs its handoff and prints it.
  spawnOk(desk: string, path: string): Spawner {
    return (args) => {
      const issue = flag(args, "--issue")!;
      const branch = flag(args, "--branch")!;
      const base = flag(args, "--base");
      if (!existsSync(path)) {
        this.git(this.repo, "worktree", "add", "-qb", branch, path, ...(base ? [base] : []));
      }
      this.term({
        address: desk,
        cwd: path,
        state: "live",
        labels: { "bercail.role": "agent", "bercail.space": "sp-new", "bercail.issue": issue },
      });
      const line = { ok: true, agent_started: true, path, branch, space: "sp-new", desk, session: "s-new", issue };
      return { stdout: this.logHandoff(line) };
    };
  }

  // Brings desk t9 (saved) back up on s1 in the fix checkout, and prints its
  // tuple, logged after the lines there (append) or as the only one.
  startsT9(
    saved: Term,
    { append = false, meanwhile = () => {} }: { append?: boolean; meanwhile?: () => void } = {},
  ): Spawner {
    return () => {
      this.term(saved);
      meanwhile();
      const line = {
        ok: true,
        agent_started: true,
        path: this.fix,
        branch: "fix",
        space: "sp1",
        desk: "t9",
        session: "s1",
        issue: "app-1",
        target: "pr:12",
      };
      return { stdout: append ? this.logHandoff(line) : (this.handoffs([line]), JSON.stringify(line)) };
    };
  }

  // No live desk, no handoff; a spawn that ends partial in space sp-new.
  partialLaunch() {
    this.terminals.clear();
    this.handoffs();
    this.spawn = () => {
      const line = {
        ok: false,
        agent_started: false,
        path: `${this.repo}.partial`,
        space: "sp-new",
        branch: "fresh",
        issue: "app-1",
      };
      return { stdout: this.logHandoff(line) };
    };
  }

  // The first spawn makes the fresh worktree and its space's shell t20, then
  // runs past [shep] spawn_timeout (1 s). Later ones start desk t21 there.
  slowLaunch() {
    this.terminals.clear();
    this.handoffs();
    this.env.BERCAIL_SPAWN_TIMEOUT = "1";
    const finish = this.spawnOk("t21", `${this.repo}.fresh`);
    let first = true;
    this.spawn = (args) => {
      if (!first) {
        return finish(args);
      }
      first = false;
      this.git(this.repo, "worktree", "add", "-qb", "fresh", `${this.repo}.fresh`);
      this.shellIn("t20", `${this.repo}.fresh`);
      return "timeout";
    };
    return finish;
  }

  // The first spawn ends partial as handoff-spawn logs it: no desk, ok and
  // agent_started false, the fix checkout, space sp-new and the session it
  // pinned. It exits 1. Later spawns run `finish`.
  partialThen(pinned = "s-pinned", finish: Spawner = this.spawnOk("t21", `${this.repo}.fresh`)) {
    this.terminals.clear();
    writeFileSync(this.handoffFile, "");
    let first = true;
    this.spawn = (args) => {
      if (!first) {
        return finish(args);
      }
      first = false;
      const line = {
        ok: false,
        agent_started: false,
        path: this.fix,
        branch: "fix",
        issue: "app-1",
        space: "sp-new",
        session: pinned,
        target: "pr:12",
        error: "partial visible creation; inspect these facts, do not relaunch",
      };
      return { stdout: this.logHandoff(line), exitCode: 1 };
    };
  }

  // Desk t9 is gone. A spawn starts t10 in the same checkout on a new
  // session, s2, and logs that adoption as handoff-spawn does.
  orphan() {
    this.terminals.delete("t9");
    this.owner("t10", "s2");
    const t10 = this.terminals.get("t10")!;
    this.terminals.delete("t10");
    this.spawn = (args) => {
      this.term(t10);
      const line = {
        at: this.iso(),
        ok: true,
        agent_started: true,
        path: this.fix,
        branch: "fix",
        space: "sp1",
        desk: "t10",
        session: "s2",
        issue: "app-1",
        target: "pr:12",
        adoptReason: args.at(-1),
      };
      return { stdout: this.logHandoff(line) };
    };
    return t10;
  }

  // bercail cleanup retired the fix checkout a minute ago: desk t9 and its Pi
  // ended, the worktree went, branch fix stayed, after t9's handoff.
  retireFix() {
    this.processes.delete(this.pid);
    this.terminals.delete("t9");
    this.git(this.repo, "worktree", "remove", "--force", this.fix);
    this.retire(this.fix, this.iso(this.now - 60_000));
  }

  // Starts desk t10 (session s2, space sp1) in a new worktree repo.<branch>, on
  // the branch as it is when it exists, and logs the handoff with its time.
  spawnNew(): Spawner {
    return (args) => {
      const branch = flag(args, "--branch")!;
      const wt = `${this.repo}.${branch}`;
      try {
        this.git(this.repo, "worktree", "add", "-q", wt, branch);
      } catch {
        this.git(this.repo, "worktree", "add", "-qb", branch, wt);
      }
      this.term({
        address: "t10",
        cwd: wt,
        state: "live",
        labels: { "bercail.role": "agent", "bercail.issue": "app-1", "bercail.space": "sp1" },
      });
      const line = {
        at: this.iso(),
        ok: true,
        agent_started: true,
        path: wt,
        branch,
        space: "sp1",
        desk: "t10",
        session: "s2",
        issue: "app-1",
        target: "task:app-1",
      };
      return { stdout: this.logHandoff(line) };
    };
  }
}
