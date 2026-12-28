// shep task dispatch on a busy machine: bd gets more time as the load per core
// grows, and a bd call that still runs out says to retry the identical request.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { patience } from "../src/dispatch/host.ts";
import { taskCommand } from "../src/dispatch/ready.ts";
import { Proc, ProcTimeout } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { busyOnce } from "./bd_busy.ts";

let dir = "";
let repo = "";
const request = () => ({
  repo,
  issue: "app-1",
  target: "task:app-1",
  requestId: "r1",
  message: "Fix it",
  branch: "fix",
});
const issue = () => JSON.parse(readFileSync(join(dir, "app-1.json"), "utf8"));
const script = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
};

// Which bd call runs out of time: "before" it runs, or "after" it wrote.
type Slow = (args: ReadonlyArray<string>) => "before" | "after" | null;

// The real host, as src/main.ts builds it from this test's environment, but
// for a Proc that runs bd past its time limit when `slow` says so.
const host = (slow: Slow) => {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  const slowBd = Layer.effect(
    Proc,
    Effect.gen(function* () {
      const real = yield* Proc;
      return Proc.of({
        lines: (command, args) => real.lines(command, args),
        run: (command, args, options) => {
          const when = command === process.env.BD_BIN ? slow(args) : null;
          const timedOut = Effect.fail(new ProcTimeout({ command, timeout: options?.timeout ?? 0 }));
          if (when === "before") return timedOut;
          if (when === "after") return real.run(command, args, options).pipe(Effect.andThen(timedOut));
          return real.run(command, args, options);
        },
      });
    }),
  );
  return slowBd.pipe(
    Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
    Layer.provideMerge(NodeServices.layer),
    // Merged, not only provided: dispatch reads its variables through Config too.
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};
// it.live: dispatch reads the real clock, for its time limits and file names.
const dispatch = (slow: Slow, body: object = request()) =>
  Effect.flip(taskCommand(body, { waitReady: false, dryRun: false })).pipe(Effect.provide(host(slow)));

// A repo, its issue in a file that a bd stand-in reads and writes, no live
// desks, and a handoff-spawn that only says it ran.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "task-timeout-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(dir, "app-1.json"), JSON.stringify({ id: "app-1", title: "Repair login", status: "open" }));
  vi.stubEnv("TASK_DIR", dir);
  vi.stubEnv(
    "BD_BIN",
    script(
      "bd",
      `file="$TASK_DIR/$2.json"
case "$1" in
  show) cat "$file" ;;
  list) jq -s . "$TASK_DIR"/*.json ;;
  update) shift 2
    while (($#)); do
      case "$1" in
        --metadata) jq --slurpfile m "\${2#@}" '.metadata = ((.metadata // {}) + $m[0])' "$file" >"$file.new"; shift 2 ;;
        --status) jq --arg s "$2" '.status = $s' "$file" >"$file.new"; shift 2 ;;
        *) shift; continue ;;
      esac
      mv "$file.new" "$file"
    done
    cat "$file" ;;
esac`,
    ),
  );
  vi.stubEnv("HC_BIN", script("hc", `echo '{"terminals":[]}'`));
  vi.stubEnv("BERCAIL_HANDOFF_SPAWN", script("spawn", `touch "$TASK_DIR/spawned"; exit 1`));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("bd's time limit grows with the load per core, from 10 seconds to a minute", () => {
  expect(patience(0.5, 16)).toBe(10_000);
  expect(patience(32, 16)).toBe(20_000);
  expect(patience(300, 16)).toBe(60_000);
});

const largeList = () => {
  const metadata = { notes: "x".repeat(4 * 1024 * 1024) };
  writeFileSync(join(dir, "app-2.json"), JSON.stringify({ id: "app-2", metadata }));
};

it.live("dispatch finds a conflicting owner past 4 MiB of issue metadata and refuses to launch", () =>
  Effect.gen(function* () {
    largeList();
    const metadata = { bercail_task: { repo: realpathSync(repo), target: request().target } };
    writeFileSync(join(dir, "app-3.json"), JSON.stringify({ id: "app-3", metadata }));
    const error = yield* dispatch(() => null);
    expect(error.message).toContain("logical target already owned by app-3");
    expect(issue().metadata).toBeUndefined();
    expect(existsSync(join(dir, "spawned"))).toBe(false);
  }),
);

it.live("dispatch can start an unowned target with more than 4 MiB of issue metadata", () =>
  Effect.gen(function* () {
    largeList();
    const answer = yield* taskCommand(request(), { waitReady: false, dryRun: true }).pipe(
      Effect.provide(host(() => null)),
    );
    expect(answer.status).toBe("would-start");
  }),
);

it.live("dispatch reports bd's JSON failure on a read", () =>
  Effect.gen(function* () {
    script("bd", `echo '{"error":"store offline"}'; exit 1`);
    expect((yield* dispatch(() => null)).message).toContain("bd show: store offline");
  }),
);

it.live("dispatch reaches the reservation when bd's workspace gate is busy once on show", () =>
  Effect.gen(function* () {
    busyOnce(join(dir, "bd"), "show");
    const error = yield* dispatch((args) => (args[0] === "update" ? "before" : null));
    expect(error.message).toMatch(/^bd update did not answer/);
  }),
);

it.live("dispatch does not replay a reservation on a busy gate", () =>
  Effect.gen(function* () {
    busyOnce(join(dir, "bd"), "update");
    yield* dispatch(() => null);
    expect(issue().metadata).toBeUndefined();
    expect(existsSync(join(dir, "spawned"))).toBe(false);
  }),
);

it.live("a bd call that runs out of time is an unknown_outcome, and frees the dispatch lock", () =>
  Effect.gen(function* () {
    const error = yield* dispatch((args) => (args[0] === "show" ? "before" : null));
    expect(error).toMatchObject({ reason: "unknown_outcome", data: { requestId: "r1" } });
    expect(error.message).toMatch(
      /^bd show did not answer in [0-9.]+s \(load [0-9.]+\); this request may be partly recorded, so retry the identical request \(the same JSON\), never a reworded one$/,
    );
    expect(existsSync(join(repo, ".git/bercail-task.lock"))).toBe(false);
  }),
);

it.live("a dry run whose bd show times out refuses without an unknown outcome", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(taskCommand(request(), { waitReady: false, dryRun: true })).pipe(
      Effect.provide(host((args) => (args[0] === "show" ? "before" : null))),
    );
    expect(error.message).toMatch(/^bd show did not answer/);
    expect(error).not.toHaveProperty("reason");
    expect(issue().metadata).toBeUndefined();
  }),
);

it.live("a bd read that runs out of time for a request with no id is no unknown outcome: nothing was recorded", () =>
  Effect.gen(function* () {
    const { requestId: _, ...noId } = request();
    const error = yield* dispatch((args) => (args[0] === "show" ? "before" : null), noId);
    expect(error.message).toMatch(/^bd show did not answer/);
    expect(error).not.toHaveProperty("reason");
  }),
);

it.live("a reservation bd records and then times out on is left UNKNOWN, so its retry starts the desk", () =>
  Effect.gen(function* () {
    // The first reservation and the retry's reservation each time out once bd wrote them.
    let updates = 0;
    const slow: Slow = (args) => (args[0] === "update" && [1, 3].includes(++updates) ? "after" : null);
    expect((yield* dispatch(slow)).message).toMatch(/^bd update did not answer/);
    expect(issue().metadata.bercail_task.creation).toMatchObject({ id: "r1", status: "unknown" });
    expect(existsSync(join(dir, "spawned"))).toBe(false);
    expect((yield* dispatch(slow)).message).toMatch(/^bd update did not answer/);
    expect(issue().metadata.bercail_task.creation).toMatchObject({ id: "r1", status: "unknown" });
    expect(existsSync(join(dir, "spawned"))).toBe(false);
    // The next retry finds no desk and no worktree, so it runs handoff-spawn,
    // which fails here once it has said so.
    expect((yield* dispatch(slow)).message).toMatch(/spawn/);
    expect(existsSync(join(dir, "spawned"))).toBe(true);
  }),
);

it.live("handoff-spawn runs under Shep's beads actor, without the beads store Shep inherited", () =>
  Effect.gen(function* () {
    vi.stubEnv("BEADS_ACTOR", "shep");
    vi.stubEnv("BEADS_DIR", join(dir, "other/.beads"));
    vi.stubEnv(
      "BERCAIL_HANDOFF_SPAWN",
      script("spawn", `printf '%s %s' "\${BEADS_ACTOR-unset}" "\${BEADS_DIR-unset}" >"$TASK_DIR/spawned"; exit 1`),
    );
    yield* dispatch(() => null);
    expect(readFileSync(join(dir, "spawned"), "utf8")).toBe("shep unset");
  }),
);
