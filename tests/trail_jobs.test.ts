// Trails as jobs in an Entire repo: trail:N wherever a beads id goes, through
// src/jobs (bercail job) and src/dispatch (bercail shep task dispatch). Entire,
// hc, handoff-spawn and the kernel's view of a desk's Pi are fakes at the Proc,
// Processes and Env boundaries; git is real, in a temp HOME, because merge-base,
// worktrees, staged files and a remote's refs are what these checks read. See
// tests/shep_trails.test.ts for how the board and brief show these jobs.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Layer, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import * as PlatformError from "effect/PlatformError";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { jobCommand } from "../src/commands/job.ts";
import { taskCommand } from "../src/dispatch/ready.ts";
import { job, list, showText } from "../src/jobs/show.ts";
import { Env, Host as Machine, Proc, Processes, Which } from "../src/platform/capabilities.ts";
import type { ProcResult } from "../src/platform/capabilities.ts";
import { UserConfigLive } from "../src/platform/config.ts";
import { PathsPosix } from "../src/platform/posix/paths.ts";
import { ProcLive } from "../src/platform/proc.ts";

type Json = Record<string, any>;

// One test's machine: a temp HOME with the repo ~/Work/app, Entire's trails
// per project, the terminals hc shows, the Pi processes the kernel shows, and
// every call to entire, hc and handoff-spawn, in order.
interface World {
  home: string;
  repo: string;
  state: string;
  runtime: string;
  bin: string;
  spawnPath: string;
  projects: Map<string, Map<number, Json>>;
  desks: Map<string, Json>;
  ls: Array<Json>;
  pis: Map<number, { ticks: string; cwd: string }>;
  log: Array<string>;
  repoView?: Json;
  entireDown: boolean;
  downAfterMerge: boolean;
  mergeHeld: boolean;
  staleAfterMerge?: string;
  mergeReport?: Json | string;
  stack?: Json;
  shape: string;
  page: number;
  spawnDesk: string;
  spawnFails: boolean;
}
let w: World;

const REASON = "Simon: start on the staged work";
// Every program's whole environment: nothing of the desk the suite runs from,
// and git reads no system config.
const env = (): Record<string, string> => ({
  PATH: `${w.bin}:${process.env.PATH}`,
  HOME: w.home,
  USER: "t",
  TZ: "UTC",
  LANG: "C",
  TMPDIR: join(w.home, "tmp"),
  XDG_CONFIG_HOME: join(w.home, ".config"),
  XDG_STATE_HOME: join(w.home, ".local/state"),
  XDG_DATA_HOME: join(w.home, ".local/share"),
  XDG_CACHE_HOME: join(w.home, ".cache"),
  XDG_RUNTIME_DIR: w.runtime,
  BERCAIL_HANDOFF_SPAWN: w.spawnPath,
  ORIGIN_GIT: join(w.home, "origin.git"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(w.home, ".gitconfig"),
  GIT_CEILING_DIRECTORIES: w.home,
  GIT_ALLOW_PROTOCOL: "entire:file",
});
const sh = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  spawnSync(command, args, { cwd, env: env(), encoding: "utf8" });
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-c", "user.email=t@example.invalid", ...args], { cwd, env: env(), encoding: "utf8" }).trim();
const sha12 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const jobFile = (name: string) => join(w.state, "jobs", `app-${sha12(w.repo)}`, name);
const record = (n: number) => JSON.parse(readFileSync(jobFile(`${n}.json`), "utf8"));
const handoffs = () => join(w.state, "handoffs.jsonl");
const calls = (pattern: RegExp) => w.log.filter((line) => pattern.test(line));
const clear = () => (w.log.length = 0);
const wt = (branch: string) => `${w.repo}.${branch}`;

// trail N TITLE STATUS PHASE [BODY] [REPO], as entire keeps it; a repo of another
// project than et/proj has its own trails.
const trail = (n: number, title: string, status: string, phase: string, body = "", repo = "app", project = "proj") =>
  project_(project).set(n, {
    number: n,
    id: `T${n}`,
    title,
    body,
    type: "task",
    priority: "none",
    status,
    phase,
    repo,
    repoIds: [`R-${repo}`],
    url: `https://entire.example/et/${project}/-/trails/${n}`,
    changes: [],
  });
const project_ = (name: string) => {
  if (!w.projects.has(name)) w.projects.set(name, new Map());
  return w.projects.get(name)!;
};
const trails = () => project_("proj");

// The answers of a program that ran.
const ok = (out: unknown): ProcResult => ({
  exitCode: 0,
  stdout: `${typeof out === "string" ? out : JSON.stringify(out)}\n`,
  stderr: "",
});
const failed = (stderr: string, exitCode = 1, stdout = ""): ProcResult => ({ exitCode, stdout, stderr: `${stderr}\n` });

// entire: trail show, list (with --project, paged), update, merge, repo view, as
// the stand-in of the old suite answered them. It refuses comments, as it does
// from an agent session.
const entire = (args: ReadonlyArray<string>, cwd: string): ProcResult => {
  w.log.push(`entire ${args.join(" ")}`);
  if (w.entireDown) return failed("dial tcp: network is unreachable");
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : "");
  const origin = sh("git", ["remote", "get-url", "origin"], cwd).stdout.trim();
  const project = origin.split("/")[4] || "proj";
  const mine = project_(project);
  switch (`${args[0]} ${args[1]}`) {
    case "trail stack":
      return ok(w.stack ?? { stack: null });
    case "trail show": {
      const t = args[2].includes("/")
        ? [...mine.values()].find((p) => p.changes.some((c: Json) => `${c.repository}/${c.number}` === args[2]))
        : mine.get(Number(args[2]));
      return t ? ok(t) : failed(`project trail #${args[2]} not found in et/proj`);
    }
    case "trail list": {
      if (flag("--project") !== `et/${project}`) return failed("--project is required");
      if (w.shape) return ok(w.shape);
      const status = flag("--status");
      const repo = flag("--repo");
      const at = Number(flag("--page-token") || 0);
      const items = [...mine.values()]
        .filter((t) => (!status || t.status === status) && (!repo || repo.endsWith(`/${t.repo}`)))
        .map((t) => Object.fromEntries(Object.entries(t).filter(([key]) => key !== "changes")))
        .sort((a, b) => b.number - a.number);
      return ok({
        items: items.slice(at, at + w.page),
        nextPageToken: items.length > at + w.page ? String(at + w.page) : null,
      });
    }
    case "trail update": {
      const t = mine.get(Number(args[2]))!;
      // As Entire's API: a trail with changes takes its phase from them, and keeps its status.
      if (flag("--status") && t.changes?.length) {
        return failed("Error: HTTP 409: only trails without changes can be opened or closed");
      }
      if (flag("--status")) t.status = flag("--status");
      if (args.includes("--body")) t.body = flag("--body");
      return ok(t);
    }
    case "trail merge": {
      if (w.mergeHeld) return failed("blocking gates pending: approvals");
      const report = w.mergeReport ?? { merged: true, change: args[2], number: Number(args[2].split("/")[1]) };
      if (w.staleAfterMerge) return ok(args.includes("--json") ? report : w.staleAfterMerge);
      const landed = typeof report === "object" && Array.isArray(report.mergedTrails) ? report.mergedTrails : [];
      for (const t of mine.values()) {
        for (const c of Array.isArray(t.changes) ? t.changes : []) {
          if (`${c.repository}/${c.number}` === args[2] || (c.repository === "app" && landed.includes(c.number))) {
            c.status = "merged";
          }
        }
        if (Array.isArray(t.changes) && t.changes.every((c: Json) => c.status === "merged")) t.phase = "complete";
      }
      w.entireDown = w.downAfterMerge;
      return ok(args.includes("--json") ? report : `Merged ${args[2]}`);
    }
    case "repo view":
      return ok(w.repoView ?? { id: `R-${origin.split("/").at(-1)}` });
    case "trail comment":
      return failed("refusing `entire trail comment add` from a Pi session: trail comments are for people");
    default:
      return failed("", 2);
  }
};

// hc answers ls and get from the terminals this test made.
const hc = (args: ReadonlyArray<string>): ProcResult => {
  w.log.push(`hc ${args.join(" ")}`);
  if (args[0] === "ls") return ok({ terminals: w.ls });
  if (args[0] === "get") {
    const desk = w.desks.get(args[1]);
    return desk ? ok(desk) : failed("", 5, '{"error":{"kind":"not_found"}}\n');
  }
  return failed("", 8);
};

// A live desk for hc: its full record, and its line in hc ls.
const desk = (address: string, cwd: string, state: string, issue: string) => {
  w.desks.set(address, {
    address,
    cwd,
    state: "live",
    status: { app: "pi", state },
    labels: { "bercail.role": "agent", "bercail.issue": issue, "bercail.space": "sp-new" },
  });
  w.ls.push({ address, cwd, state: "live" });
};
// The desk ends; its checkout stays.
const gone = (address: string) => {
  w.desks.delete(address);
  w.ls = w.ls.filter((t) => t.address !== address);
};

// handoff-spawn: starts desk $spawnDesk in a new worktree of the branch, cut
// from --base when given, else from main's HEAD, adds its
// handoff comment to the job, and logs and prints its line, as the real one does.
const spawn = (args: ReadonlyArray<string>): ProcResult => {
  w.log.push(`spawn ${args.join(" ")}`);
  if (w.spawnFails) return failed("");
  const flag = (name: string) => args[args.indexOf(name) + 1];
  const issue = flag("--issue");
  const branch = flag("--branch");
  const path = wt(branch);
  if (!existsSync(path)) {
    const add = sh("git", ["worktree", "add", "-q", path, branch], w.repo);
    if (add.status !== 0) {
      git(w.repo, "worktree", "add", "-qb", branch, path, ...(args.includes("--base") ? [flag("--base")] : []));
    }
  }
  mkdirSync(join(jobFile("")), { recursive: true });
  appendFileSync(
    jobFile(`${issue.slice(6)}.comments.jsonl`),
    `${JSON.stringify({ text: `bercail handoff: stage bstack, linked worktree ${path}`, author: "Simon", created_at: "2026-11-20T12:00:00Z" })}\n`,
  );
  desk(w.spawnDesk, path, "working", issue);
  const line = {
    ok: true,
    agent_started: true,
    path,
    branch,
    space: "sp-new",
    desk: w.spawnDesk,
    session: `s-${w.spawnDesk}`,
    issue,
  };
  appendFileSync(handoffs(), `${JSON.stringify(line)}\n`);
  return ok(line);
};

// A Pi for desk ADDRESS in DIR on ISSUE, as dispatch verifies one: the kernel's
// pid, start time, program and folder, its desk record, session file and claim.
const livePi = (address: string, dir: string, issue: string) => {
  const pid = 4000 + w.pis.size;
  const ticks = String(pid * 7);
  const file = join(w.home, `${address}.jsonl`);
  w.pis.set(pid, { ticks, cwd: realpathSync(dir) });
  mkdirSync(join(w.state, "desk-sessions"), { recursive: true });
  mkdirSync(join(w.runtime, "bercail/open-sessions"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: `s-${address}`, cwd: dir })}\n`);
  writeFileSync(
    join(w.runtime, "bercail/open-sessions", `${pid}.json`),
    JSON.stringify({ pid, start_ticks: ticks, sessions: [`s-${address}`] }),
  );
  writeFileSync(
    join(w.state, "desk-sessions", `${address}.json`),
    JSON.stringify({
      address,
      cwd: dir,
      session: `s-${address}`,
      session_file: file,
      space: "sp-new",
      issue,
      harness: "pi",
      pid,
      start_ticks: ticks,
      follow_up: 1,
    }),
  );
  w.desks.get(address)!.foreground = { pid };
};

const missing = (method: string) =>
  Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "test", method }));

// The host: Proc runs git for real, with git's system config off (dispatch
// drops GIT_* from a child's environment), answers entire, hc and
// handoff-spawn here, and runs nothing else; Processes is the kernel these Pis
// run in; Env and Config are this test's.
const host = () => {
  const proc = Layer.effect(
    Proc,
    Effect.gen(function* () {
      const real = yield* Proc;
      return Proc.of({
        lines: (command, args) => Stream.die(new Error(`unexpected Proc.lines: ${command} ${args.join(" ")}`)),
        run: (command, args, options) => {
          if (command === "entire") return Effect.sync(() => entire(args, options?.cwd ?? w.repo));
          if (command === "hc") return Effect.sync(() => hc(args));
          // dispatch runs timeout … env BERCAIL_TASK_RESERVED=1 <spawn> ARGS.
          if (command === "timeout" && args[4] === w.spawnPath) return Effect.sync(() => spawn(args.slice(5)));
          if (command === "git") {
            return real.run(command, args, { ...options, env: { ...env(), ...options?.env } });
          }
          return Effect.die(new Error(`unexpected Proc.run: ${command} ${args.join(" ")}`));
        },
      });
    }),
  ).pipe(Layer.provide(ProcLive));
  const processes = Layer.succeed(
    Processes,
    Processes.of({
      startTicks: (pid) => (w.pis.has(pid) ? Effect.succeed(w.pis.get(pid)!.ticks) : missing("startTicks")),
      parent: () => Effect.succeed(1),
      exe: (pid) => (w.pis.has(pid) ? Effect.succeed("/opt/pi/bin/pi") : missing("exe")),
      cwd: (pid) => (w.pis.has(pid) ? Effect.succeed(w.pis.get(pid)!.cwd) : missing("cwd")),
      inEnvironment: () => Effect.succeed(false),
      tmpdirs: () => Effect.succeed(new Set<string>()),
      held: Effect.succeed(new Set<string>()),
      running: Effect.succeed([]),
      alive: () => Effect.succeed(false),
    }),
  );
  const machine = Layer.succeed(
    Machine,
    Machine.of({
      name: Effect.succeed("linux/test"),
      worktrunk: "wt",
      program: (name) => name,
      uid: undefined,
      memory: Effect.succeed({ free: 16 * 1024 ** 3, total: 32 * 1024 ** 3 }),
    }),
  );
  return Layer.mergeAll(
    proc,
    processes,
    machine,
    Layer.succeed(Env, Env.of({ vars: Effect.sync(env), namesIntact: Effect.succeed(true) })),
    Layer.succeed(Which, Which.of({ find: () => Effect.succeedNone })),
    UserConfigLive.pipe(Layer.provideMerge(PathsPosix)),
  ).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: env() }))),
  );
};
type Host = Layer.Success<ReturnType<typeof host>>;
const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Host>) =>
  it.live(name, () => Effect.suspend(body).pipe(Effect.provide(host())));

type JobArgs = ["job", ...Array<string>];
const runJob = ([, ...args]: JobArgs, stdin: string) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(Command.runWith(jobCommand, { version: manifest.version })(args));
    return {
      ok: Exit.isSuccess(exit),
      out: (yield* TestConsole.logLines).join("\n"),
      err: (yield* TestConsole.errorLines).join("\n"),
    };
  }).pipe(
    Effect.provide(
      Layer.merge(TestConsole.layer, Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(stdin)) })),
    ),
  );

const cli = (args: JobArgs, stdin = "") =>
  Effect.map(runJob(args, stdin), ({ ok, out, err }) => {
    expect(ok, err).toBe(true);
    return out;
  });
const cliError = (args: JobArgs, stdin = "") =>
  Effect.map(runJob(args, stdin), ({ ok, out, err }) => {
    expect(ok, `expected a refusal, got: ${out || err}`).toBe(false);
    expect(out).toBe("");
    return err;
  });

// shep task dispatch of trail:1 on branch login; EDIT changes the request.
const request = () => ({
  repo: w.repo,
  target: "trail:1",
  requestId: "r1",
  stage: "bstack",
  message: "Do the research",
  branch: "login",
});
const dispatch = (edit: (r: Json) => Json = (r) => r, dryRun = false) =>
  Effect.map(taskCommand(edit(request()), { waitReady: false, dryRun }), (answer) => answer as Json);
const refusal = (edit: (r: Json) => Json = (r) => r, dryRun = false) =>
  Effect.map(Effect.flip(dispatch(edit, dryRun)), (error) => error.message);
// The same, stacked on PARENTS with the person's reason.
const stacked = (parents: unknown, edit: (r: Json) => Json = (r) => r, dryRun = false) =>
  dispatch((r) => edit({ ...r, stackedOn: parents, stackReason: REASON }), dryRun);
const stackRefusal = (parents: unknown, edit: (r: Json) => Json = (r) => r) =>
  Effect.map(Effect.flip(stacked(parents, edit)), (error) => error.message);

// Trail N gets desk DESK in a worktree of BRANCH, which stages its work there.
const parent = (n: number, branch: string, address: string) =>
  Effect.gen(function* () {
    w.spawnDesk = address;
    yield* dispatch((r) => ({ ...r, target: `trail:${n}`, requestId: `p${n}`, branch }));
    w.spawnDesk = "t21";
    writeFileSync(join(wt(branch), `work-${n}.txt`), `work of trail ${n}\n`);
    git(wt(branch), "add", `work-${n}.txt`);
  });

// origin's entire:// URL reaches a bare repo here, through a stand-in for
// Entire's git remote helper, and holds main.
const originUp = () => {
  const bare = join(w.home, "origin.git");
  if (existsSync(bare)) return;
  git(w.home, "init", "-q", "--bare", bare);
  git(w.repo, "push", "-q", "origin", "main");
};

// Even a test that never opens origin must not reach the installed remote helper.
const fakeTransport = () => {
  writeFileSync(
    join(w.bin, "git-remote-entire"),
    `#!/usr/bin/env bash
while read -r cmd arg; do
  case "$cmd" in
    capabilities) printf 'connect\\n\\n' ;;
    connect) printf '\\n'; exec git "\${arg#git-}" "$ORIGIN_GIT" ;;
    *) exit 1 ;;
  esac
done
`,
  );
  chmodSync(join(w.bin, "git-remote-entire"), 0o755);
};
// Trail N's changes, as 'R/C:STATUS', each with its branch b<C> on origin at
// main's tip, the head Entire shows.
const changes = (n: number, ...specs: Array<string>) => {
  originUp();
  trails().get(n)!.changes = specs.map((spec) => {
    const [, repository, number, status] = /^(\w+)\/(\d+):(\w+)$/.exec(spec)!;
    git(w.repo, "push", "-q", "origin", `main:refs/heads/b${number}`);
    return {
      repository,
      repositoryId: `R-${repository}`,
      number: Number(number),
      branch: `b${number}`,
      base: "main",
      status,
      url: "u",
      mergeability: { head_sha: git(w.repo, "rev-parse", "main") },
    };
  });
};

beforeEach(() => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "trail-jobs-")));
  const repo = join(home, "Work/app");
  w = {
    home,
    repo,
    state: join(home, ".local/state/bercail"),
    runtime: join(home, "run"),
    bin: join(home, "bin"),
    spawnPath: join(home, "handoff-spawn"),
    projects: new Map(),
    desks: new Map(),
    ls: [],
    pis: new Map(),
    log: [],
    entireDown: false,
    downAfterMerge: false,
    mergeHeld: false,
    shape: "",
    page: 100,
    spawnDesk: "t21",
    spawnFails: false,
  };
  mkdirSync(w.state, { recursive: true });
  mkdirSync(w.bin);
  fakeTransport();
  mkdirSync(join(home, "tmp"));
  mkdirSync(w.runtime, { mode: 0o700 });
  git(home, "init", "-q", "-b", "main", repo);
  git(repo, "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(repo, "config", "user.name", "Simon");
  git(repo, "remote", "add", "origin", "entire://entire.example/et/proj/app");
});
afterEach(() => {
  rmSync(w.home, { recursive: true, force: true });
});

describe("dispatch of a trail", () => {
  live("a trail title can match a past decision by its prompt alone before a desk starts", () =>
    Effect.gen(function* () {
      trail(1, "Production web app signs in through the gateway's token (POST /auth/api-token)", "open", "planning");
      const card = {
        id: "Q1172",
        revision: 2,
        kind: "review",
        status: "answered",
        prompt: "The production app can sign in through the gateway's token endpoint. Land it or drop it?",
        target: { repo: join(w.repo, ".git"), issue: "trail:2", topic: "trail-2-review" },
        answer: { choice: "Drop it, close the trail", at: "2026-12-03T16:15:01Z" },
      };
      mkdirSync(join(w.state, "shep"));
      writeFileSync(join(w.state, "shep/questions.json"), JSON.stringify({ questions: [card] }));
      const dry = yield* dispatch(undefined, true);
      expect(dry.warning).toContain("Decided before: Q1172@2");
      expect(calls(/^spawn |^entire trail list/)).toHaveLength(0);
    }),
  );

  live("a trail goes from dispatch to its desk's report and close, and its job record stays on this machine", () =>
    Effect.gen(function* () {
      trail(1, "Research the login flow", "open", "planning", "Find where the session expires.");
      expect(yield* dispatch()).toMatchObject({
        status: "started",
        creation: { desk: "t21", issue: "trail:1" },
        authority: false,
      });
      expect(calls(/^spawn --branch login --stage bstack --issue trail:1 --target trail:1 /)).toHaveLength(1);
      expect(record(1)).toMatchObject({
        v: 2,
        repo: w.repo,
        target: "trail:1",
        branch: "login",
        creation: { status: "started", message: "Do the research" },
      });
      expect(calls(/^entire trail (update|comment|link)/)).toEqual([]);
      // What the board reads: the trail, ready, with its record.
      expect(yield* list(w.repo)).toMatchObject([
        {
          id: "trail:1",
          title: "Research the login flow",
          phase: "planning",
          waiting_on: [],
          record: { branch: "login" },
        },
      ]);

      // The desk reports from its worktree: the comment goes to the repo's job.
      const report = yield* cli(
        ["job", "comment", "trail:1", "--repo", wt("login")],
        "Found it: the session expires after 15 minutes.\n",
      );
      expect(report).toBe(`commented on trail:1 (on this machine; bercail job show trail:1 --repo ${w.repo})`);
      expect(calls(/^entire trail comment/)).toEqual([]);
      // What the brief reads: the second comment is the report.
      const shown = yield* job(w.repo, "trail:1");
      expect(shown).toMatchObject({
        status: "open",
        phase: "planning",
        issue_type: "task",
        url: "https://entire.example/et/proj/-/trails/1",
      });
      expect(shown.comments).toHaveLength(2);
      expect(shown.comments[1]).toMatchObject({
        text: "Found it: the session expires after 15 minutes.",
        author: "Simon",
      });
      expect(yield* cli(["job", "show", "trail:1", "--repo", w.repo])).toMatch(
        /Find where the session expires\.[^]*bercail handoff: stage bstack[^]*Found it/,
      );

      // A job with no code ends once its report is in: Shep closes the trail.
      trails().get(1)!.status = "closed";
      gone("t21");
      expect(yield* list(w.repo)).toEqual([]);
    }),
  );

  live("dispatch refuses a closed trail, a trail target for another job, and a beads target for a trail", () =>
    Effect.gen(function* () {
      trail(1, "Research", "closed", "complete");
      expect(yield* refusal()).toContain("trail:1 is closed; reopen it with entire trail update 1 --status open");
      trail(1, "Research", "open", "planning");
      expect(yield* refusal((r) => ({ ...r, issue: "trail:1", target: "trail:2" }))).toContain(
        "a trail job's target is its own trail: dispatch trail:1 with target trail:1",
      );
      expect(yield* refusal((r) => ({ ...r, issue: "trail:1", target: "pr:12" }))).toContain(
        "a trail job's target is its own trail",
      );
      expect(calls(/^spawn /)).toEqual([]);
      expect(existsSync(jobFile("1.json"))).toBe(false);
    }),
  );

  live("dispatch refuses a new desk on a complete trail even when its status is open", () =>
    Effect.gen(function* () {
      trail(1, "Research", "open", "complete");
      expect(yield* refusal()).toContain("trail:1 is complete");
      expect(calls(/^spawn /)).toEqual([]);
      expect(existsSync(jobFile("1.json"))).toBe(false);
    }),
  );

  const follow = (r: Json) => ({ ...r, requestId: "r2", kind: "scope", successor: "trail:2", branch: undefined });

  live("a complete trail's live desk gets a follow-up for an open successor", () =>
    Effect.gen(function* () {
      trail(1, "Research", "open", "review");
      trail(2, "Results", "open", "planning");
      yield* dispatch();
      livePi("t21", wt("login"), "trail:1");
      trails().get(1)!.phase = "complete";
      expect(yield* dispatch(follow)).toMatchObject({ status: "queued", owner: { desk: "t21" } });
    }),
  );

  live("a closed trail's live desk gets the successor once, without moving either job", () =>
    Effect.gen(function* () {
      trail(1, "Research", "open", "planning");
      trail(2, "Results", "open", "planning");
      yield* dispatch();
      livePi("t21", wt("login"), "trail:1");
      trails().get(1)!.status = "closed";
      const before = record(1);
      const owner = { desk: "t21", session: "s-t21", cwd: wt("login") };
      expect(yield* dispatch(follow, true)).toMatchObject({ dry_run: true, status: "would-queue", owner });
      expect(record(1)).toEqual(before);
      expect(existsSync(join(w.state, "desk-follow-ups"))).toBe(false);
      expect(yield* refusal((r) => ({ ...follow(r), kind: undefined }))).toContain("add kind");

      const sent = yield* dispatch(follow);
      expect(sent).toMatchObject({ status: "queued", owner, authority: false });
      expect(JSON.parse(readFileSync(sent.path, "utf8"))).toMatchObject({
        issue: "trail:1",
        owner,
        request: { id: "r2", kind: "scope", successor: "trail:2", message: "Do the research" },
        delivery: "queued",
        authority: false,
      });
      expect(record(1)).toMatchObject({ target: "trail:1", owner, creation: before.creation });
      expect(existsSync(jobFile("2.json"))).toBe(false);
      expect(calls(/^entire trail (update|comment|link)/)).toEqual([]);

      gone("t21");
      expect(yield* dispatch(follow)).toMatchObject({ retry: true, path: sent.path, owner });
      trail(3, "Other work", "open", "planning");
      expect(yield* refusal((r) => ({ ...follow(r), successor: "trail:3" }))).toContain("requestId payload changed");
    }),
  );

  live("a successor cannot start a desk, retry a creation or adopt a gone desk's checkout", () =>
    Effect.gen(function* () {
      trail(1, "Research", "closed", "complete");
      trail(2, "Results", "open", "planning");
      expect(yield* refusal(follow)).toContain("live desk");
      expect(existsSync(jobFile("1.json"))).toBe(false);
      trail(1, "Research", "open", "planning");
      yield* dispatch();
      gone("t21");
      trails().get(1)!.status = "closed";
      const before = record(1);
      expect(yield* refusal((r) => ({ ...follow(r), requestId: "r1" }))).toContain("requestId payload changed");
      expect(yield* refusal(follow)).toContain("live desk");
      expect(record(1)).toEqual(before);
      expect(calls(/^spawn /)).toHaveLength(1);
      expect(existsSync(join(w.state, "desk-follow-ups"))).toBe(false);
    }),
  );

  live("only a closed or complete trail takes a distinct open successor in its own repo", () =>
    Effect.gen(function* () {
      trail(1, "Research", "open", "planning");
      trail(2, "Results", "open", "planning");
      expect(yield* refusal(follow)).toContain("closed trail");
      expect(yield* refusal((r) => ({ ...follow(r), issue: "app-1", target: "task:app-1" }))).toContain("closed trail");
      trails().get(1)!.status = "closed";
      for (const successor of [null, ["trail:2"], "task:app-2", "trail:1"]) {
        expect(yield* refusal((r) => ({ ...follow(r), successor }))).toContain("another trail:N");
      }
      for (const status of ["closed", "unknown"]) {
        trails().get(2)!.status = status;
        expect(yield* refusal(follow)).toContain("successor trail:2 is not open");
      }
      trail(2, "Results", "open", "complete");
      expect(yield* refusal(follow)).toContain("successor trail:2 is complete");
      trail(2, "Web only", "open", "planning", "", "web");
      expect(yield* refusal(follow)).toContain(`trail:2 is not a trail of ${w.repo}`);
      expect(calls(/^spawn /)).toEqual([]);
    }),
  );

  live(
    "a Blocked by line keeps a trail blocked until its blockers close or merge, and names an unknown number or an unreadable line",
    () =>
      Effect.gen(function* () {
        trail(2, "Ship the schema", "open", "review");
        trail(3, "Old work", "closed", "closed");
        trail(1, "Research the login flow", "open", "planning", "Find where it expires.\nBlocked by: #2, #3");
        expect(yield* refusal()).toContain("trail:1 is blocked by #2; dispatch it once they are closed or merged");
        expect(calls(/^spawn /)).toEqual([]);
        expect((yield* showText(yield* job(w.repo, "trail:1"))).split("\n")[2]).toBe("blocked: waits on #2");
        // A blocker open in the repo is in its open list: no project-wide read. A
        // comment reads no blockers at all.
        trail(6, "Follow the schema", "open", "planning", "Blocked by: #2");
        clear();
        const six = yield* cli(["job", "show", "trail:6", "--repo", w.repo, "--json"]);
        expect(JSON.parse(six).waiting_on).toEqual(["#2"]);
        expect(calls(/^entire trail list /)).toEqual([
          "entire trail list --project et/proj --repo entire://entire.example/et/proj/app --status open --limit 100 --json",
        ]);
        clear();
        yield* cli(["job", "comment", "trail:6", "--repo", w.repo], "note");
        expect(calls(/^entire trail list /)).toEqual([]);
        trails().delete(6);
        expect((yield* list(w.repo)).find((t) => t.id === "trail:1")?.waiting_on).toEqual(["#2"]);
        expect(yield* cli(["job", "list", "--repo", w.repo])).toBe(
          "trail:2: Ship the schema · review · ready\ntrail:1: Research the login flow · planning · blocked by #2",
        );

        // Merged is done too: once #2's phase is complete, the trail is ready.
        trail(2, "Ship the schema", "open", "complete");
        expect((yield* showText(yield* job(w.repo, "trail:1"))).split("\n")[2]).toBe("ready: #2, #3 closed or merged");
        expect((yield* list(w.repo)).find((t) => t.id === "trail:1")?.waiting_on).toEqual([]);
        expect(yield* dispatch()).toMatchObject({ status: "started" });

        trail(4, "Wait on nothing real", "open", "planning", "Blocked by: #99");
        trail(5, "Wait on a typo", "open", "planning", "Blocked by: 12 and #2");
        const listed = yield* cli(["job", "list", "--repo", w.repo]);
        expect(listed).toContain("trail:4: Wait on nothing real · planning · blocked by #99 (no such trail)");
        expect(listed).toContain(
          "trail:5: Wait on a typo · planning · blocked by an unreadable line: Blocked by: 12 and #2 (write it as Blocked by: #12, #15)",
        );
      }),
  );

  live("a body stored as one line still waits on the Blocked by clause that ends it", () =>
    Effect.gen(function* () {
      trail(2, "Ship the schema", "open", "review");
      trail(
        1,
        "Research the login flow",
        "open",
        "planning",
        "Find where it expires; not before #2 merges. Blocked by: #2",
      );
      expect(yield* refusal()).toContain("trail:1 is blocked by #2");
      expect(JSON.parse(yield* cli(["job", "show", "trail:1", "--repo", w.repo, "--json"])).waiting_on).toEqual(["#2"]);
      expect(yield* cli(["job", "list", "--repo", w.repo])).toContain(
        "trail:1: Research the login flow · planning · blocked by #2",
      );
    }),
  );

  live("adopting a gone desk's checkout on a blocked trail goes on, and warns with its blockers", () =>
    Effect.gen(function* () {
      trail(2, "Ship the schema", "open", "review");
      trail(1, "Research the login flow", "open", "planning", "Find where it expires.");
      yield* dispatch();
      // The desk is gone, its checkout stays, and the trail now waits on #2.
      gone("t21");
      trail(1, "Research the login flow", "open", "planning", "Find where it expires.\nBlocked by: #2");
      const answer = yield* dispatch((r) => {
        const adopt: Json = { ...r, requestId: "r2" };
        delete adopt.branch;
        return adopt;
      });
      expect(answer.status).toBe("started");
      expect(answer.warning).toContain("Adopted:");
      expect(answer.warning).toContain("trail:1 is blocked by #2");
    }),
  );

  live("a trail whose desk bercail cleanup retired gets a new desk in a fresh worktree of its kept branch", () =>
    Effect.gen(function* () {
      trail(1, "Research the login flow", "open", "planning", "Find where it expires.");
      yield* dispatch();
      // Cleanup ended t21, removed its worktree, kept branch login, and said so.
      const t21 = w.desks.get("t21")!;
      gone("t21");
      git(w.repo, "worktree", "remove", "--force", wt("login"));
      writeFileSync(
        join(w.state, "retired.jsonl"),
        `${JSON.stringify({ v: 1, at: new Date().toISOString(), path: wt("login"), repo: w.repo, branch: "login" })}\n`,
      );
      // A desk of that checkout still live, without its job's label, is not gone.
      const { "bercail.issue": _, ...labels } = t21.labels;
      w.desks.set("t21", { ...t21, labels });
      w.ls = [{ address: "t21", cwd: w.repo, state: "live" }];
      expect(yield* refusal((r) => ({ ...r, requestId: "r2" }))).toContain(
        "desk t21 of a retired checkout is still live",
      );
      gone("t21");
      expect(yield* dispatch((r) => ({ ...r, requestId: "r2", message: "Merge main into the branch" }))).toMatchObject({
        status: "started",
        creation: { desk: "t21", path: wt("login") },
      });
      expect(
        calls(/^spawn --branch login --stage bstack --issue trail:1 --target trail:1 .*--existing-branch/),
      ).toHaveLength(1);
      expect(record(1)).toMatchObject({
        creation: { id: "r2", message: "Merge main into the branch" },
        owner: null,
      });
      expect(record(1).retired).toContain("r1");
    }),
  );

  live("a retry of a creation that left no desk does not start one once the trail is blocked", () =>
    Effect.gen(function* () {
      trail(2, "Ship the schema", "open", "review");
      trail(1, "Research the login flow", "open", "planning", "Find where it expires.");
      w.spawnFails = true;
      yield* refusal();
      expect(record(1).creation.status).toBe("unknown");
      trail(1, "Research the login flow", "open", "planning", "Find where it expires.\nBlocked by: #2");
      const retry = yield* dispatch();
      expect(retry.status).toBe("unknown");
      expect(retry.next).toMatch(/^Not finished: trail:1 is blocked by #2/);
      expect(calls(/^spawn /)).toHaveLength(1);
    }),
  );

  live("job show accepts a GitHub mirror only when its repoId is on the trail", () =>
    Effect.gen(function* () {
      git(w.repo, "remote", "set-url", "origin", "git@github.com:proj/app.git");
      trail(1, "Shared work", "open", "review");
      trails().get(1)!.repoIds = ["R-web", "R-app"];
      const show: JobArgs = ["job", "show", "trail:1", "--repo", w.repo, "--json"];
      w.repoView = { repoId: "R-app" };
      expect(JSON.parse(yield* cli(show)).title).toBe("Shared work");

      w.repoView = { repoId: "R-other" };
      expect(yield* cliError(show)).toContain(`trail:1 is not a trail of ${w.repo}`);
      w.repoView = {};
      expect(yield* cliError(show)).toContain(`entire repo view for ${w.repo} returned no repo id`);
    }),
  );

  live(
    "two repos of one Entire project keep their trails apart in the board's read, in dispatch and in a desk's report",
    () =>
      Effect.gen(function* () {
        const other = join(w.home, "Work/web");
        git(w.home, "init", "-q", "-b", "main", other);
        git(other, "remote", "add", "origin", "entire://entire.example/et/proj/web");
        trail(1, "App only", "open", "review", "", "app");
        trail(2, "Web only", "open", "review", "", "web");
        expect((yield* list(w.repo)).map((t) => t.id)).toEqual(["trail:1"]);
        expect((yield* list(other)).map((t) => t.id)).toEqual(["trail:2"]);
        expect(yield* refusal((r) => ({ ...r, target: "trail:2" }))).toContain(
          `trail:2 is not a trail of ${w.repo}; use the checkout of the repo it belongs to`,
        );
        // A desk in the wrong checkout cannot put its report in this repo's comments.
        const wrong = yield* cliError(["job", "comment", "trail:1", "--repo", other], "report");
        expect(wrong).toContain(`trail:1 is not a trail of ${other}`);
        // A question binds to the trail project-wide, by its Entire id, whatever the checkout's local comments hold.
        mkdirSync(jobFile(""), { recursive: true });
        writeFileSync(jobFile("2.comments.jsonl"), "not json\n");
        expect(JSON.parse(yield* cli(["job", "id", "trail:2", "--repo", w.repo]))).toEqual({
          id: "trail:2",
          trail_id: "T2",
          url: "https://entire.example/et/proj/-/trails/2",
        });
      }),
  );
});

describe("a dispatch stacked on its blockers' work", () => {
  live(
    "a blocked trail starts on its blocker's staged checkout with stackedOn, the trail stays as it was, and a dispatch without it still refuses",
    () =>
      Effect.gen(function* () {
        trail(2, "Ship the schema", "open", "review");
        yield* parent(2, "schema", "t22");
        gone("t22");
        trail(1, "Research the login flow", "open", "planning", "Find where it expires.\nBlocked by: #2");
        const before = structuredClone(trails().get(1));
        clear();
        const refused = yield* refusal();
        expect(refused).toMatch(/trail:1 is blocked by #2.*stackedOn.*stackReason/);
        expect(refused).not.toContain("entire trail update");
        // A dry run verifies the same, and starts and records nothing.
        expect(yield* stacked(["trail:2"], (r) => r, true)).toMatchObject({
          dry_run: true,
          status: "would-start",
          stacked: { parents: [{ path: wt("schema") }] },
        });
        expect(calls(/^spawn /)).toEqual([]);
        expect(existsSync(jobFile("1.json"))).toBe(false);

        const stack = {
          reason: REASON,
          parents: [{ trail: "trail:2", path: wt("schema"), branch: "schema", staged: 1 }],
        };
        const answer = yield* stacked(["trail:2"]);
        expect(answer).toMatchObject({ status: "started", creation: { desk: "t21" }, authority: false });
        expect(answer.stacked).toEqual(stack);
        expect(calls(/^spawn --branch login --stage bstack --issue trail:1 --target trail:1 /)).toHaveLength(1);
        expect(record(1).creation.status).toBe("started");
        expect(record(1).stack).toEqual(stack);
        // Nothing was written to a trail, and no parent's work was copied into the new checkout.
        expect(calls(/^entire trail (update|comment|link|create|merge)/)).toEqual([]);
        expect(trails().get(1)).toEqual(before);
        expect(existsSync(join(wt("login"), "work-2.txt"))).toBe(false);
        expect(git(wt("login"), "status", "--porcelain")).toBe("");
        expect((yield* cli(["job", "list", "--repo", w.repo])).split("\n")).toContain(
          "trail:1: Research the login flow · planning · blocked by #2 · dispatched",
        );

        // The desk's first prompt is bercail job show: it names where the parent's work is.
        expect(yield* cli(["job", "show", "trail:1", "--repo", wt("login")])).toContain(
          `\nblocked: waits on #2\nParent worktrees at dispatch (${REASON}):\n- trail:2: ${wt("schema")} · branch schema · 1 staged file, desk gone\n\nFind where it expires.`,
        );
        // The same request without stackedOn is another request.
        expect(yield* refusal()).toContain("requestId payload changed; this is not a retry");
        // Once #2 has merged, its work is on main: the path is no longer named.
        trail(2, "Ship the schema", "open", "complete");
        const merged = yield* cli(["job", "show", "trail:1", "--repo", wt("login")]);
        expect(merged).toContain("ready: #2 closed or merged");
        expect(merged).not.toContain(wt("schema"));
      }),
  );

  live(
    "a stacked dispatch reads a blocker's work from its live desk once that desk verifies, never from its label alone",
    () =>
      Effect.gen(function* () {
        trail(2, "Ship the schema", "open", "review");
        w.spawnDesk = "t22";
        yield* dispatch((r) => ({ ...r, target: "trail:2", requestId: "p2", branch: "schema" }));
        w.spawnDesk = "t21";
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2");
        clear();
        // A live terminal labelled for trail:2, with no desk record behind it.
        expect(yield* stackRefusal(["trail:2"])).toMatch(
          /cannot stack trail:1 on trail:2: missing desk record for t22.*No desk was started$/,
        );
        expect(calls(/^spawn /)).toEqual([]);
        livePi("t22", wt("schema"), "trail:2");
        const answer = yield* stacked(["trail:2"]);
        expect(answer.status).toBe("started");
        expect(answer.stacked.parents).toEqual([
          { trail: "trail:2", path: wt("schema"), branch: "schema", desk: "t22" },
        ]);
        expect((yield* cli(["job", "show", "trail:1", "--repo", wt("login")])).split("\n")).toContain(
          `- trail:2: ${wt("schema")} · branch schema · desk t22 live`,
        );
        // Once the new desk's Pi is up, a retry queues its message there; a follow-up takes no stackedOn.
        livePi("t21", wt("login"), "trail:1");
        expect(yield* stacked(["trail:2"])).toMatchObject({ status: "queued", owner: { desk: "t21" }, retry: true });
        expect(yield* stackRefusal(["trail:2"], (r) => ({ ...r, requestId: "r2" }))).toContain(
          "stackedOn starts a new desk, and trail:1 has live desk t21; dispatch without stackedOn",
        );
        expect(calls(/^spawn /)).toHaveLength(1);
      }),
  );

  live("a stacked trail's branch is cut from its blocker's committed branch head, and that head is recorded", () =>
    Effect.gen(function* () {
      trail(2, "Ship the schema", "open", "review");
      w.spawnDesk = "t22";
      yield* dispatch((r) => ({ ...r, target: "trail:2", requestId: "p2", branch: "schema" }));
      w.spawnDesk = "t21";
      livePi("t22", wt("schema"), "trail:2");
      // The parent's desk committed its work; nothing is staged.
      writeFileSync(join(wt("schema"), "schema.txt"), "schema\n");
      git(wt("schema"), "add", "schema.txt");
      git(wt("schema"), "commit", "-qm", "schema");
      const head = git(wt("schema"), "rev-parse", "HEAD");
      trail(1, "Research the login flow", "open", "planning", "Blocked by: #2");
      clear();
      const parents = [{ trail: "trail:2", path: wt("schema"), branch: "schema", desk: "t22", head }];
      const dry = yield* stacked(["trail:2"], (r) => r, true);
      expect(dry.spawn).toEqual(expect.arrayContaining(["--base", "schema"]));
      expect(dry.stacked.parents).toEqual(parents);
      const answer = yield* stacked(["trail:2"]);
      expect(answer).toMatchObject({ status: "started", creation: { desk: "t21" } });
      expect(answer).not.toHaveProperty("warning");
      expect(answer.stacked.parents).toEqual(parents);
      expect(record(1).stack.parents).toEqual(parents);
      expect(calls(/^spawn --branch login .* --base schema( |$)/)).toHaveLength(1);
      expect(git(wt("login"), "rev-parse", "HEAD")).toBe(head);
      expect((yield* cli(["job", "show", "trail:1", "--repo", wt("login")])).split("\n")).toContain(
        `- trail:2: ${wt("schema")} · branch schema · head ${head} at dispatch · desk t22 live`,
      );
    }),
  );

  live(
    "of two committed blockers, the branch is cut from the head that holds the other's; a head it cannot hold is named in a Not stacked warning",
    () =>
      Effect.gen(function* () {
        const commit = (branch: string) => {
          git(wt(branch), "commit", "-qm", branch);
          return git(wt(branch), "rev-parse", "HEAD");
        };
        trail(2, "Ship the schema", "open", "review");
        trail(3, "Ship the API", "open", "review");
        trail(4, "Ship the UI", "open", "review");
        // Gone desks whose work is committed, none staged: #3 is built on #2, #4 on main.
        yield* parent(2, "schema", "t22");
        const schema = commit("schema");
        yield* parent(3, "api", "t23");
        git(wt("api"), "merge", "-q", "schema");
        const api = commit("api");
        yield* parent(4, "ui", "t24");
        const ui = commit("ui");
        for (const address of ["t22", "t23", "t24"]) gone(address);

        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #3");
        clear();
        const answer = yield* stacked(["trail:2", "trail:3"]);
        expect(answer).toMatchObject({ status: "started" });
        expect(answer).not.toHaveProperty("warning");
        expect(answer.stacked.parents.map((p: Json) => p.head)).toEqual([schema, api]);
        expect(calls(/^spawn --branch login .* --base api( |$)/)).toHaveLength(1);
        expect(git(wt("login"), "rev-parse", "HEAD")).toBe(api);

        trail(5, "Wire the login page", "open", "planning", "Blocked by: #2, #4");
        clear();
        const split = yield* stacked(["trail:2", "trail:4"], (r) => ({
          ...r,
          target: "trail:5",
          requestId: "r5",
          branch: "page",
        }));
        expect(split).toMatchObject({ status: "started" });
        expect(split.warning).toMatch(new RegExp(`^Not stacked: page was cut without trail:4's head ${ui}, `));
        expect(calls(/^spawn --branch page .* --base schema( |$)/)).toHaveLength(1);
        // The record keeps both heads as dispatch saw them; the warning names the one the branch lacks.
        expect(record(5).stack.parents).toEqual([
          { trail: "trail:2", path: wt("schema"), branch: "schema", staged: 0, head: schema },
          { trail: "trail:4", path: wt("ui"), branch: "ui", staged: 0, head: ui },
        ]);
        expect(split.stacked).toEqual(record(5).stack);
      }),
  );

  live(
    "a stacked dispatch refuses unless stackedOn names exactly the open blockers and each one's recorded work is there to read",
    () =>
      Effect.gen(function* () {
        const both = "Find where it expires.\nBlocked by: #2, #3";
        const handoff = (line: Json) => appendFileSync(handoffs(), `${JSON.stringify(line)}\n`);
        const withoutTrail3 = () =>
          readFileSync(handoffs(), "utf8")
            .split("\n")
            .filter((line) => line && !line.includes('"trail:3"'))
            .map((line) => `${line}\n`)
            .join("");
        trail(2, "Ship the schema", "open", "review");
        trail(3, "Ship the API", "open", "review");
        trail(4, "Unrelated", "open", "review");
        yield* parent(2, "schema", "t22");
        gone("t22");
        trail(1, "Research the login flow", "open", "planning", both);
        clear();
        const together = "stackedOn and stackReason go together";
        // The two fields go together, on a trail, with trails named once.
        expect(yield* refusal((r) => ({ ...r, stackedOn: ["trail:2", "trail:3"] }))).toContain(
          "stackedOn and stackReason go together: on a trail",
        );
        expect(yield* stackRefusal(["trail:2", "trail:3"], (r) => ({ ...r, stackReason: "  " }))).toContain(together);
        expect(yield* stackRefusal(["trail:1"])).toContain(together);
        expect(yield* stackRefusal(["#2", "trail:3"])).toContain(together);
        expect(yield* stackRefusal(["trail:2", "trail:2"])).toContain(together);
        expect(yield* stackRefusal("trail:2")).toContain(together);
        expect(
          yield* stackRefusal(["trail:2", "trail:3"], (r) => ({ ...r, target: "task:app-1", issue: "app-1" })),
        ).toContain(together);
        // Every open blocker, and no other trail.
        const exactly = "stackedOn must name exactly what trail:1 still waits on (#2, #3)";
        expect(yield* stackRefusal(["trail:2"])).toContain(exactly);
        expect(yield* stackRefusal(["trail:2", "trail:3", "trail:4"])).toContain(exactly);
        // trail:3 was never dispatched: no desk, no record.
        const never = "cannot stack trail:1 on trail:3: it has no live desk, and no record of one that started";
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(never);
        // A line that names a staged checkout but no desk that started, and one of another repo.
        git(w.repo, "worktree", "add", "-qb", "api", wt("api"));
        writeFileSync(join(wt("api"), "x"), "x\n");
        git(wt("api"), "add", "x");
        handoff({ path: wt("api"), branch: "api", issue: "trail:3" });
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(never);
        const other = join(w.home, "Work/web");
        git(w.home, "init", "-q", "-b", "main", other);
        git(other, "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
        git(other, "worktree", "add", "-qb", "api", `${other}.api`);
        writeFileSync(join(`${other}.api`, "x"), "x\n");
        git(`${other}.api`, "add", "x");
        handoff({ ok: true, agent_started: true, path: `${other}.api`, branch: "api", desk: "t30", issue: "trail:3" });
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(never);
        // A desk that started and is gone, with nothing staged in its checkout.
        handoff({ ok: true, agent_started: true, path: wt("api"), branch: "api", desk: "t23", issue: "trail:3" });
        git(wt("api"), "rm", "-q", "--cached", "x");
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(
          `cannot stack trail:1 on trail:3: its desk is gone, and ${wt("api")} has nothing staged or committed that the main checkout lacks`,
        );
        // Staged, but the checkout is no longer on the recorded branch.
        git(wt("api"), "add", "x");
        git(wt("api"), "switch", "-qc", "other");
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(
          `cannot stack trail:1 on trail:3: ${wt("api")} is no longer api in this repo`,
        );
        git(wt("api"), "switch", "-q", "api");
        const both2 = yield* stacked(["trail:2", "trail:3"], (r) => r, true);
        expect(both2.status).toBe("would-start");
        expect(both2.stacked.parents.map((p: Json) => p.trail)).toEqual(["trail:2", "trail:3"]);
        // A folder inside the worktree is on its branch, and is not the worktree.
        mkdirSync(join(wt("api"), "sub"));
        writeFileSync(handoffs(), withoutTrail3());
        handoff({
          ok: true,
          agent_started: true,
          path: join(wt("api"), "sub"),
          branch: "api",
          desk: "t23",
          issue: "trail:3",
        });
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(
          `cannot stack trail:1 on trail:3: ${join(wt("api"), "sub")} is not the worktree of api`,
        );
        // The job still names the owner of a checkout bercail cleanup retired, and
        // someone made a worktree of that branch at that path again, with staged files.
        writeFileSync(handoffs(), withoutTrail3());
        handoff({ ok: true, agent_started: true, path: wt("api"), branch: "api", desk: "t23", issue: "trail:3" });
        expect(yield* stacked(["trail:2", "trail:3"], (r) => r, true)).toMatchObject({ status: "would-start" });
        writeFileSync(
          jobFile("3.json"),
          JSON.stringify({
            v: 2,
            repo: w.repo,
            target: "trail:3",
            branch: "api",
            owner: {
              desk: "t23",
              space: "sp-new",
              cwd: wt("api"),
              branch: "api",
              session: "s-t23",
              session_file: "/x",
              pid: 1,
              start_ticks: "1",
            },
          }),
        );
        writeFileSync(
          join(w.state, "retired.jsonl"),
          `${JSON.stringify({ v: 1, at: new Date().toISOString(), path: wt("api"), repo: w.repo, branch: "api" })}\n`,
        );
        expect(yield* stackRefusal(["trail:2", "trail:3"])).toContain(
          "cannot stack trail:1 on trail:3: it has no live desk, and no record of one that started in a checkout still kept",
        );

        // A blocker of another repo of the project, one Entire does not have, and an unreadable line.
        trail(5, "Web work", "open", "review", "", "web");
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #5");
        expect(yield* stackRefusal(["trail:2", "trail:5"])).toContain(
          `cannot stack trail:1 on trail:5: trail:5 is not a trail of ${w.repo}`,
        );
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #99");
        expect(yield* stackRefusal(["trail:2", "trail:99"])).toContain(
          "stackedOn must name exactly what trail:1 still waits on (#2, #99 (no such trail)); a missing trail or an unreadable line cannot be stacked on",
        );
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2\nBlocked by: 3 and more");
        expect(yield* stackRefusal(["trail:2"])).toContain(
          "a missing trail or an unreadable line cannot be stacked on",
        );
        // A trail that waits on nothing takes no stackedOn.
        trail(1, "Research the login flow", "open", "planning", "Find where it expires.");
        expect(yield* stackRefusal(["trail:2"])).toContain(
          "stackedOn must name exactly what trail:1 still waits on (nothing)",
        );
        expect(calls(/^spawn /)).toEqual([]);
        expect(existsSync(jobFile("1.json"))).toBe(false);
        expect(calls(/^entire trail (update|comment|link|create|merge)/)).toEqual([]);

        // A gone desk's checkout is adopted, blocked or not: stackedOn is not for it.
        yield* dispatch();
        gone("t21");
        trail(1, "Research the login flow", "open", "planning", both);
        clear();
        expect(yield* stackRefusal(["trail:2", "trail:3"], (r) => ({ ...r, requestId: "r2" }))).toContain(
          `trail:1 has its gone desk's checkout ${wt("login")}, which a new desk adopts; dispatch without stackedOn`,
        );
        expect(calls(/^spawn /)).toEqual([]);
        expect(record(1).creation.id).toBe("r1");
        expect(record(1)).not.toHaveProperty("adoptions");
        expect(record(1)).not.toHaveProperty("stack");
      }),
  );

  live("a gone parent with an unresolved index has no staged tree to build on", () =>
    Effect.gen(function* () {
      trail(1, "Child", "open", "planning", "Blocked by: #2");
      trail(2, "Schema", "open", "review");
      yield* parent(2, "schema", "t22");
      gone("t22");
      git(wt("schema"), "commit", "-qm", "schema");
      writeFileSync(join(w.repo, "work-2.txt"), "other\n");
      git(w.repo, "add", "work-2.txt");
      git(w.repo, "commit", "-qm", "other");
      const merge = sh("git", ["-c", "user.email=t@example.invalid", "merge", "main"], wt("schema"));
      expect(merge.status).toBe(1);
      expect(git(wt("schema"), "ls-files", "-u")).not.toBe("");
      const error = yield* Effect.flip(stacked(["trail:2"], (r) => r, true));
      expect(error.message).toMatch(/trail:2:.*unmerged entries/);
    }),
  );

  live("a handoff in the same second as retirement cannot vouch for a gone parent's checkout", () =>
    Effect.gen(function* () {
      trail(1, "Child", "open", "planning", "Blocked by: #2");
      trail(2, "Schema", "open", "review");
      yield* parent(2, "schema", "t22");
      gone("t22");
      const at = "2026-01-15T12:00:00Z";
      writeFileSync(
        handoffs(),
        readFileSync(handoffs(), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => `${JSON.stringify({ ...JSON.parse(line), at })}\n`)
          .join(""),
      );
      git(w.repo, "worktree", "remove", "--force", wt("schema"));
      writeFileSync(join(w.state, "retired.jsonl"), `${JSON.stringify({ path: wt("schema"), at })}\n`);
      git(w.repo, "worktree", "add", "-q", wt("schema"), "schema");
      writeFileSync(join(wt("schema"), "unrelated"), "");
      git(wt("schema"), "add", "unrelated");
      const error = yield* Effect.flip(stacked(["trail:2"], (r) => r, true));
      expect(error.message).toContain("cannot stack trail:1 on trail:2");
    }),
  );

  live(
    "a retry of a stacked creation that left no desk reads again where the open blockers are, and goes on once one has landed",
    () =>
      Effect.gen(function* () {
        trail(2, "Ship the schema", "open", "review");
        trail(3, "Ship the API", "open", "review");
        trail(4, "Added later", "open", "review");
        yield* parent(2, "schema", "t22");
        gone("t22");
        yield* parent(3, "api", "t23");
        gone("t23");
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #3");
        w.spawnFails = true;
        clear();
        yield* Effect.flip(stacked(["trail:2", "trail:3"]));
        expect(record(1).creation.status).toBe("unknown");
        expect(record(1).stack.parents.map((p: Json) => p.trail)).toEqual(["trail:2", "trail:3"]);
        w.spawnFails = false;
        // A blocker added since is not one the person chose to stack on.
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #3, #4");
        const added = yield* stacked(["trail:2", "trail:3"]);
        expect(added.status).toBe("unknown");
        expect(added.next).toMatch(
          /^Not finished: stackedOn must name exactly what trail:1 still waits on \(#2, #3, #4\)/,
        );
        expect(calls(/^spawn /)).toHaveLength(1);
        // #2 landed and its checkout is gone: the retry needs only #3's work, and names no path of #2.
        trail(1, "Research the login flow", "open", "planning", "Blocked by: #2, #3");
        trail(2, "Ship the schema", "open", "complete");
        git(w.repo, "worktree", "remove", "--force", wt("schema"));
        const retried = yield* stacked(["trail:2", "trail:3"]);
        expect(retried).toMatchObject({ status: "started", retry: true });
        expect(record(1).creation.status).toBe("started");
        expect(record(1).stack.parents).toEqual([{ trail: "trail:3", path: wt("api"), branch: "api", staged: 1 }]);
        expect(retried.stacked).toEqual(record(1).stack);
        const shown = yield* cli(["job", "show", "trail:1", "--repo", wt("login")]);
        expect(shown).toContain(`- trail:3: ${wt("api")} · branch api · 1 staged file, desk gone`);
        expect(shown).not.toContain(wt("schema"));
      }),
  );

  live("a creation recorded without a payload hash is not retried with stackedOn", () =>
    Effect.gen(function* () {
      trail(2, "Ship the schema", "open", "review");
      trail(1, "Research the login flow", "open", "planning", "Blocked by: #2");
      mkdirSync(jobFile(""), { recursive: true });
      writeFileSync(
        jobFile("1.json"),
        JSON.stringify({
          v: 2,
          repo: w.repo,
          target: "trail:1",
          branch: "login",
          owner: null,
          creation: { id: "r1", payload: "", stage: "bstack", message: "Do the research", status: "unknown", next: "" },
        }),
      );
      expect(yield* stackRefusal(["trail:2"])).toContain("requestId payload changed; this is not a retry");
    }),
  );
});

describe("bercail job show and list", () => {
  live(
    "bercail job shows a trail with its changes and comments, and refuses a comment on a trail Entire does not have",
    () =>
      Effect.gen(function* () {
        trail(4, "Ship the export", "open", "review", "The CSV export, behind a flag.");
        trails().get(4)!.changes = [
          { repository: "app", number: 9, branch: "export", base: "main", status: "open", url: "u" },
        ];
        expect(yield* cli(["job", "show", "trail:4", "--repo", w.repo])).toBe(`trail:4: Ship the export
open · review · task · priority none · https://entire.example/et/proj/-/trails/4

The CSV export, behind a flag.

Changes:
- change app/9: export into main, open

No comments on this machine yet. Add one with: bercail job comment trail:4 <<'EOF'

People's discussion on Entire: entire trail comment list --trail 4`);
        expect(JSON.parse(yield* cli(["job", "show", "trail:4", "--repo", w.repo, "--json"]))).toMatchObject({
          id: "trail:4",
          trail_id: "T4",
          url: "https://entire.example/et/proj/-/trails/4",
        });
        const missing = yield* cliError(["job", "comment", "trail:5", "--repo", w.repo], "report");
        expect(missing).toContain(`entire trail show 5 failed in ${w.repo}: project trail #5 not found in et/proj`);
        const empty = yield* cliError(["job", "comment", "trail:4", "--repo", w.repo], "  \n");
        expect(empty).toContain("the comment is empty");
        const bare = yield* cliError(["job", "show", "4", "--repo", w.repo]);
        expect(bare).toContain("4 is not a trail job; a trail is trail:<n>");
        expect(existsSync(jobFile("5.comments.jsonl"))).toBe(false);
        expect(existsSync(jobFile("4.comments.jsonl"))).toBe(false);
      }),
  );

  live(
    "job list gives the board an Entire repo's open trails, the complete ones too, and fails when Entire does not answer or answers in another shape",
    () =>
      Effect.gen(function* () {
        trail(1, "Plan the API", "open", "planning");
        trail(2, "Ship the export", "open", "review");
        trail(3, "Merged last week", "open", "complete");
        trail(4, "Merged too", "open", "complete");
        trail(5, "Closed", "closed", "closed");
        const listed = JSON.parse(yield* cli(["job", "list", "--repo", w.repo, "--json"]));
        expect(listed.map((t: Json) => [t.id, t.phase, t.waiting_on, t.record])).toEqual([
          ["trail:4", "complete", [], null],
          ["trail:3", "complete", [], null],
          ["trail:2", "review", [], null],
          ["trail:1", "planning", [], null],
        ]);
        expect(calls(/^entire /)).toEqual([
          "entire trail list --project et/proj --repo entire://entire.example/et/proj/app --status open --limit 100 --json",
        ]);
        // Offline is a failure after one call, never an empty list.
        clear();
        w.entireDown = true;
        const offline = yield* cliError(["job", "list", "--repo", w.repo, "--json"]);
        expect(offline).toContain(`entire trail list --project failed in ${w.repo}: dial tcp: network is unreachable`);
        expect(calls(/^entire /)).toHaveLength(1);
        w.entireDown = false;
        w.shape = '{"error":"response shape changed"}';
        const shape = yield* cliError(["job", "list", "--repo", w.repo, "--json"]);
        expect(shape).toContain(`entire trail list for ${w.repo} returned no items array`);
      }),
  );

  live(
    "job list reads an Entire repo's trails with one list call, whatever their number, pages past 100, and lists the project once for blockers outside the repo",
    () =>
      Effect.gen(function* () {
        for (let n = 1; n <= 3; n++) trail(n, `Trail ${n}`, "open", "planning");
        clear();
        yield* list(w.repo);
        expect(calls(/^entire /)).toHaveLength(1);
        expect(calls(/^entire trail list /)).toHaveLength(1);
        // 57 more open trails, and 150 closed ones the list leaves out.
        for (let n = 4; n <= 60; n++) trail(n, `Trail ${n}`, "open", "review");
        for (let n = 300; n <= 449; n++) trail(n, `Closed ${n}`, "closed", "closed");
        clear();
        expect(yield* list(w.repo)).toHaveLength(60);
        expect(calls(/^entire /)).toHaveLength(1);
        for (let n = 300; n <= 449; n++) trails().delete(n);
        // Blockers in another repo of the project, or in none: one more list, for the project.
        for (let n = 61; n <= 70; n++) {
          trail(n, `Blocked ${n}`, "open", "planning", `Blocked by: #${n + 100}, #${n + 200}`);
          trail(n + 100, `Web ${n}`, "open", "review", "", "web");
        }
        clear();
        const blocked = yield* list(w.repo);
        expect(calls(/^entire trail list /)).toHaveLength(2);
        expect(calls(/^entire trail show /)).toHaveLength(0);
        expect(calls(/^entire trail list --project et\/proj --limit 100 --json$/)).toHaveLength(1);
        expect(blocked.find((t) => t.id === "trail:70")?.waiting_on).toEqual(["#170", "#270 (no such trail)"]);
        for (let n = 61; n <= 70; n++) {
          trails().delete(n);
          trails().delete(n + 100);
        }
        clear();
        w.page = 25;
        const paged = yield* list(w.repo);
        expect(calls(/^entire trail list /)).toHaveLength(3);
        expect(paged.filter((t) => t.phase === "review")).toHaveLength(57);
        expect(paged.filter((t) => t.phase === "planning")).toHaveLength(3);
      }),
  );
});

describe("bercail job merge and supersede", () => {
  live("job merge merges a trail's one open change and reports the trail complete, with no close Entire refuses", () =>
    Effect.gen(function* () {
      trail(3, "Ship the export", "open", "building");
      changes(3, "app/9:open", "app/7:merged");
      expect(yield* cli(["job", "merge", "trail:3", "--repo", w.repo])).toBe("merged app/9; trail:3 is complete");
      expect(calls(/^entire trail merge app\/9 --json$/)).toHaveLength(1);
      expect(calls(/^entire trail update/)).toEqual([]);
      expect(trails().get(3)).toMatchObject({ status: "open", phase: "complete" });
      expect(
        trails()
          .get(3)!
          .changes.every((c: Json) => c.status === "merged"),
      ).toBe(true);
      // Merged on entire.com, or by an earlier run: done, and nothing merges again.
      trail(4, "Merged by hand", "open", "complete");
      changes(4, "app/12:merged");
      clear();
      expect(yield* cli(["job", "merge", "trail:4", "--repo", w.repo])).toBe(
        "trail:4 is already merged: app/12; nothing to merge",
      );
      expect(yield* cli(["job", "merge", "trail:4", "--change", "app/12", "--repo", w.repo])).toBe(
        "trail:4 is already merged: app/12; nothing to merge",
      );
      // A change the trail does not hold is no merge done.
      expect(yield* cliError(["job", "merge", "trail:4", "--change", "app/99", "--repo", w.repo])).toContain(
        "app/99 is not an open change of trail:4; its open changes: none",
      );
      // Its changes closed unmerged: nothing to merge, and no close Entire refuses.
      trail(5, "Dropped", "open", "building");
      changes(5, "app/13:closed");
      const dropped = yield* cliError(["job", "merge", "trail:5", "--repo", w.repo]);
      expect(dropped).toContain("trail:5 has no open change to merge: app/13 closed");
      expect(dropped).not.toContain("supersede");
      expect(calls(/^entire trail (merge|update)/)).toEqual([]);
    }),
  );

  live("job merge reports the jobs beneath by change, even when one cannot be read, without closing any", () =>
    Effect.gen(function* () {
      trail(3, "Export", "open", "building");
      changes(3, "app/9:open", "api/11:open");
      trail(41, "Storage", "open", "building");
      changes(41, "app/5:open", "api/8:open");
      trail(42, "Format", "open", "building");
      changes(42, "app/7:open");
      trail(43, "Preview", "open", "building");
      changes(43, "app/8:open", "api/12:closed");
      // Retiring even the completed job would call the guard, which this host refuses.
      mkdirSync(jobFile(""), { recursive: true });
      writeFileSync(jobFile("42.json"), JSON.stringify({ owner: { cwd: w.repo } }));
      w.mergeReport = { merged: true, change: "app/9", number: 9, trail: 3, mergedTrails: [5, 6, 7, 8, 9] };
      const out = yield* cli(["job", "merge", "trail:3", "--change", "app/9", "--repo", w.repo]);
      expect(out).toBe(
        "merged app/9; trail:3 stays open for api/11\n" +
          "also merged beneath it: app/5; trail:41 stays open for api/8\n" +
          "also merged beneath it: app/6; job unknown\n" +
          "also merged beneath it: app/7; trail:42 is complete\n" +
          "also merged beneath it: app/8; trail:43 has no open change, phase building",
      );
      expect(calls(/^entire trail (merge|update)/)).toEqual(["entire trail merge app/9 --json"]);
      expect(calls(/^entire trail show [5678] /)).toEqual([]);
    }),
  );

  live("job merge keeps the solo merge summary when the next read still shows the change open", () =>
    Effect.gen(function* () {
      trail(3, "Export", "open", "building");
      changes(3, "app/9:open");
      for (const [outcome, line] of [
        [{ branchDeleted: true }, "Deleted branch b9"],
        [{ branchDeleted: false, branchKeptReason: "protected" }, "Kept branch b9: it is protected"],
      ] as const) {
        clear();
        w.staleAfterMerge = `Merged change app/9 of trail #3 into main (no merge commit)\n${line}`;
        w.mergeReport = { merged: true, change: "app/9", number: 9, trail: 3, base: "main", branch: "b9", ...outcome };
        const error = yield* cliError(["job", "merge", "trail:3", "--repo", w.repo]);
        expect(error).toContain(`app/9 is open after entire trail merge, so trail:3 stays open:\n${w.staleAfterMerge}`);
        expect(calls(/^entire trail merge /)).toHaveLength(1);
      }
    }),
  );

  live("job merge still names the changes Entire merged beneath when the trail cannot be read again", () =>
    Effect.gen(function* () {
      trail(3, "Export", "open", "building");
      changes(3, "app/9:open");
      w.downAfterMerge = true;
      w.mergeReport = { merged: true, change: "app/9", number: 9, trail: 3, mergedTrails: [5, 9] };
      const error = yield* cliError(["job", "merge", "trail:3", "--repo", w.repo]);
      expect(error).toContain("trail:3 could not be read again");
      expect(error).toContain("also merged beneath it: app/5; job unknown");
    }),
  );

  live("job merge keeps the merge but reports unknown scope for a missing or unreadable stack result", () =>
    Effect.gen(function* () {
      w.stack = {
        stack: { base: "main", position: 2, pull_requests: [{ trail_number: 5 }, { trail_number: 9, current: true }] },
      };
      for (const report of [{}, { mergedTrails: [5, "9"] }, { mergedTrails: [5, 8] }, "not JSON"]) {
        trail(3, "Export", "open", "building");
        changes(3, "app/9:open");
        w.mergeReport = typeof report === "string" ? report : { merged: true, change: "app/9", ...report };
        expect(yield* cli(["job", "merge", "trail:3", "--repo", w.repo])).toBe(
          "merged app/9; trail:3 is complete\nthe merge stands; what merged beneath app/9 is unknown",
        );
      }
      expect(calls(/^entire trail show app\//)).toEqual([]);
    }),
  );

  live(
    "job merge keeps the trail open while a change in any repo is open, and asks which change when it has several",
    () =>
      Effect.gen(function* () {
        trail(3, "Two repos", "open", "building");
        changes(3, "app/9:open", "api/10:open");
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", w.repo])).toContain(
          "trail:3 has 2 open changes (app/9, api/10); pass the one to merge with --change",
        );
        expect(yield* cliError(["job", "merge", "trail:3", "--change", "app/8", "--repo", w.repo])).toContain(
          "app/8 is not an open change of trail:3",
        );
        expect(calls(/^entire trail merge/)).toEqual([]);
        expect(yield* cli(["job", "merge", "trail:3", "--change", "app/9", "--repo", w.repo])).toBe(
          "merged app/9; trail:3 stays open for api/10",
        );
        expect(trails().get(3)!.status).toBe("open");
        // No change left open, but Entire does not read the trail complete: job merge says what it reads.
        trail(6, "One dropped", "open", "building");
        changes(6, "app/9:open", "api/10:closed");
        expect(yield* cli(["job", "merge", "trail:6", "--repo", w.repo])).toBe(
          "merged app/9; trail:6 has no open change, phase building",
        );
        expect(calls(/^entire trail update/)).toEqual([]);
      }),
  );

  live(
    "job merge refuses a change behind its base on origin, whose merged tree no gate checked, and merges it once it holds the base",
    () =>
      Effect.gen(function* () {
        trail(3, "Add r2 buckets", "open", "building");
        changes(3, "app/9:open");
        git(w.repo, "switch", "-qc", "b9");
        git(w.repo, "commit", "-q", "--allow-empty", "-m", "r2 buckets");
        const head = git(w.repo, "rev-parse", "HEAD");
        git(w.repo, "push", "-q", "origin", "b9");
        // Another trail merged onto main meanwhile, from another clone: this one has not seen it.
        const clone = join(w.home, "other");
        git(w.home, "clone", "-q", "-b", "main", join(w.home, "origin.git"), clone);
        git(clone, "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "strict schema");
        git(clone, "push", "-q", "origin", "main");
        trails().get(3)!.changes[0].mergeability.head_sha = head;
        clear();
        const behind = yield* cliError(["job", "merge", "trail:3", "--repo", w.repo]);
        const tip = git(join(w.home, "origin.git"), "rev-parse", "--short=12", "main");
        expect(behind).toContain(
          `app/9 at ${head.slice(0, 12)} is behind main on origin (${tip}): merging it now would put a tree on main that no check ran on`,
        );
        expect(behind).toMatch(/entire trail update-branch app\/9.*nothing was merged or closed$/);
        expect(calls(/^entire trail (merge|update)/)).toEqual([]);
        // The branch merges main in: its new head holds the base, so it merges.
        git(w.repo, "pull", "-q", "--no-rebase", "--no-edit", "origin", "main");
        git(w.repo, "push", "-q", "origin", "b9");
        trails().get(3)!.changes[0].mergeability.head_sha = git(w.repo, "rev-parse", "HEAD");
        expect(yield* cli(["job", "merge", "trail:3", "--repo", w.repo])).toBe("merged app/9; trail:3 is complete");
      }),
  );

  live(
    "job merge checks the base only where it can: no head yet, another repo's change, a head origin's branch moved past, a shallow clone, or an origin it cannot read merge nothing",
    () =>
      Effect.gen(function* () {
        trail(3, "Two repos", "open", "building");
        changes(3, "app/9:open", "api/10:open");
        expect(yield* cliError(["job", "merge", "trail:3", "--change", "api/10", "--repo", w.repo])).toContain(
          `api/10 is a change of api, not of ${w.repo}: merge it from a checkout of api`,
        );
        trails().get(3)!.changes[0].mergeability = null;
        expect(yield* cliError(["job", "merge", "trail:3", "--change", "app/9", "--repo", w.repo])).toContain(
          "entire trail show gives no head commit, branch and base for app/9 yet",
        );
        // Entire shows a head the branch on origin has moved past: its gates are of another tree.
        changes(3, "app/9:open");
        git(w.repo, "commit", "-q", "--allow-empty", "-m", "after the gates");
        git(w.repo, "push", "-q", "origin", "HEAD:refs/heads/b9");
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", w.repo])).toContain(
          `origin's b9 is ${git(w.repo, "rev-parse", "--short=12", "HEAD")}, not ${git(w.repo, "rev-parse", "--short=12", "HEAD~1")}, the head Entire shows`,
        );
        // A shallow clone lacks the history that joins the branch to main: unknown, not behind.
        const shallow = join(w.home, "Work/shallow");
        git(w.home, "clone", "-q", "--depth", "1", "-b", "b9", `file://${join(w.home, "origin.git")}`, shallow);
        git(shallow, "remote", "set-url", "origin", "entire://entire.example/et/proj/app");
        trails().get(3)!.changes[0].mergeability.head_sha = git(w.repo, "rev-parse", "HEAD");
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", shallow])).toContain(
          "is a shallow clone, so whether app/9 holds main's tip is not known: git fetch --unshallow origin there",
        );
        rmSync(join(w.home, "origin.git"), { recursive: true, force: true });
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", w.repo])).toMatch(
          /could not check app\/9 against main on origin: .*; nothing was merged or closed$/,
        );
        expect(calls(/^entire trail merge/)).toEqual([]);
      }),
  );

  live(
    "job merge closes nothing when Entire refuses the merge, merges nothing again after a merge it could not confirm, and leaves a closed trail alone",
    () =>
      Effect.gen(function* () {
        trail(3, "Held", "open", "building");
        changes(3, "app/9:open");
        w.mergeHeld = true;
        const held = yield* cliError(["job", "merge", "trail:3", "--repo", w.repo]);
        expect(held).toContain(`entire trail merge app/9 failed in ${w.repo}, and nothing was closed:`);
        expect(held).toContain("blocking gates pending: approvals");
        expect(calls(/^entire trail update/)).toEqual([]);
        // Entire cannot be read after the merge: it says so, and a rerun merges nothing again.
        w.mergeHeld = false;
        w.downAfterMerge = true;
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", w.repo])).toMatch(
          /entire trail merge app\/9 ran, but trail:3 could not be read again: .*network is unreachable.*; entire trail show 3 shows whether it merged$/,
        );
        w.downAfterMerge = false;
        w.entireDown = false;
        expect(trails().get(3)).toMatchObject({ status: "open", changes: [{ status: "merged" }] });
        clear();
        expect(yield* cli(["job", "merge", "trail:3", "--repo", w.repo])).toBe(
          "trail:3 is already merged: app/9; nothing to merge",
        );
        expect(calls(/^entire trail (merge|update)/)).toEqual([]);
        trails().get(3)!.status = "closed";
        expect(yield* cli(["job", "merge", "trail:3", "--repo", w.repo])).toBe("trail:3 is already closed");
        // A closed trail with a change still open merges nothing, and Entire will not reopen it.
        changes(3, "app/9:merged", "api/11:open");
        expect(yield* cliError(["job", "merge", "trail:3", "--repo", w.repo])).toContain(
          "trail:3 is closed with api/11 open, and Entire opens or closes only trails without changes; nothing was merged",
        );
        expect(calls(/^entire trail (merge|update)/)).toEqual([]);

        // Entire leaves the list out when there are none; another shape is not an empty one.
        trail(5, "Nothing shipped", "open", "planning");
        delete trails().get(5)!.changes;
        expect(yield* cliError(["job", "merge", "trail:5", "--repo", w.repo])).toContain(
          "trail:5 has no change to merge; when its work landed elsewhere, close it with bercail job supersede trail:5",
        );
        trail(4, "No list", "open", "building");
        trails().get(4)!.changes = { "app/9": "merged" };
        clear();
        expect(yield* cliError(["job", "merge", "trail:4", "--repo", w.repo])).toContain(
          "entire trail show for trail:4 returned changes that are not a list; nothing was merged or closed",
        );
        expect(calls(/^entire trail (merge|update)/)).toEqual([]);
      }),
  );

  live("job supersede updates only the body when the trail's only change is closed", () =>
    Effect.gen(function* () {
      trail(41, "Crop", "open", "complete", "Crop run_check.");
      trails().get(41)!.changes = [{ repository: "app", number: 9, status: "closed" }];
      const sha = git(w.repo, "rev-parse", "HEAD");
      const pointer = `Superseded by: commit ${sha}`;
      const out = yield* cli(["job", "supersede", "trail:41", "--with", sha, "--repo", w.repo]);
      expect(out).toBe(`updated trail:41 (status unchanged): ${pointer}`);
      expect(trails().get(41)).toMatchObject({
        status: "open",
        body: `Crop run_check.\n\n${pointer}`,
        changes: [{ status: "closed" }],
      });
    }),
  );

  live("job supersede closes a trail without changes and points to the trail or commit that holds its work", () =>
    Effect.gen(function* () {
      trail(41, "run_check crop", "open", "planning", "Crop run_check.");
      trail(25, "Wave 2 checks", "closed", "closed");
      const pointer = "Superseded by: #25 https://entire.example/et/proj/-/trails/25";
      expect(yield* cli(["job", "supersede", "trail:41", "--with", "trail:25", "--repo", w.repo])).toBe(
        `closed trail:41: ${pointer}`,
      );
      expect(trails().get(41)).toMatchObject({ status: "closed", body: `Crop run_check.\n\n${pointer}` });
      // A rerun keeps one pointer.
      yield* cli(["job", "supersede", "trail:41", "--with", "trail:25", "--repo", w.repo]);
      expect(
        trails()
          .get(41)!
          .body.match(/^Superseded by:/gm),
      ).toHaveLength(1);

      trail(42, "Plan", "open", "planning");
      const sha = git(w.repo, "rev-parse", "HEAD");
      yield* cli(["job", "supersede", "trail:42", "--with", sha.slice(0, 7), "--repo", w.repo]);
      expect(trails().get(42)).toMatchObject({ status: "closed", body: `Superseded by: commit ${sha}` });

      trail(43, "Plan", "open", "planning");
      clear();
      expect(yield* cliError(["job", "supersede", "trail:43", "--with", "nope", "--repo", w.repo])).toContain(
        `--with nope is neither trail:<n> nor a commit of ${w.repo}`,
      );
      expect(yield* cliError(["job", "supersede", "trail:43", "--with", "trail:43", "--repo", w.repo])).toContain(
        "trail:43 cannot supersede itself",
      );
      expect(calls(/^entire trail update/)).toEqual([]);
    }),
  );
});
