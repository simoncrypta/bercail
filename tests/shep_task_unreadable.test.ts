// shep task dispatch when a record it decides on cannot be read: a terminal,
// a handoff line or an issue that is not what bercail reads refuses the
// dispatch, as the old command did, and never reads as "no owner".
import { execFileSync } from "node:child_process";
import {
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
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { taskCommand } from "../src/dispatch/ready.ts";
import { platformLayer } from "../src/platform/layer.ts";

let dir = "";
let repo = "";
const request = { issue: "app-1", target: "task:app-1", requestId: "r1", message: "Fix it", branch: "fix" };
const issueFile = () => readFileSync(join(dir, "app-1.json"), "utf8");

const host = () => {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  return platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};
// it.live: dispatch reads the real clock, for its time limits and file names.
const dispatch = (dryRun: boolean, fields: Record<string, unknown> = {}) =>
  taskCommand({ ...request, repo, ...fields }, { waitReady: false, dryRun }).pipe(Effect.provide(host()));
const script = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
};

// A repo with its issue for bd, hc answering from $TASK_DIR/terminals (ls.json, and
// <address>.json for get), no handoffs yet, and a handoff-spawn that only says it ran.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "task-unreadable-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(dir, "terminals"));
  writeFileSync(join(dir, "terminals/ls.json"), JSON.stringify({ terminals: [] }));
  writeFileSync(join(dir, "app-1.json"), JSON.stringify({ id: "app-1", title: "Repair login", status: "open" }));
  writeFileSync(join(dir, "list.json"), JSON.stringify([JSON.parse(issueFile())]));
  vi.stubEnv("TASK_DIR", dir);
  vi.stubEnv(
    "BD_BIN",
    script(
      "bd",
      `case "$1" in
  show) cat "$TASK_DIR/$2.json" ;;
  list) cat "$TASK_DIR/list.json" ;;
  *) echo "bd $1 should not run" >&2; exit 2 ;;
esac`,
    ),
  );
  vi.stubEnv(
    "HC_BIN",
    script(
      "hc",
      `case "$1" in ls) cat "$TASK_DIR/terminals/ls.json" ;; get) cat "$TASK_DIR/terminals/$2.json" ;; esac`,
    ),
  );
  vi.stubEnv("BERCAIL_HANDOFF_SPAWN", script("spawn", `touch "$TASK_DIR/spawned"; exit 1`));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Refused, with nothing written and no desk started.
const refuses = (dryRun: boolean, message: string, fields: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const before = issueFile();
    const error = yield* Effect.flip(dispatch(dryRun, fields));
    expect(error.message).toBe(message);
    expect(existsSync(join(dir, "spawned"))).toBe(false);
    expect(issueFile()).toBe(before);
    expect(existsSync(join(repo, ".git/bercail-task.lock"))).toBe(false);
  });

it.live("a dispatch with nothing unreadable would start a desk", () =>
  Effect.gen(function* () {
    expect(yield* dispatch(true)).toMatchObject({ dry_run: true, status: "would-start", branch: "fix" });
  }),
);

it.live("a terminal hc lists that is not an object refuses the dispatch, in a dry run too", () =>
  Effect.gen(function* () {
    writeFileSync(join(dir, "terminals/ls.json"), JSON.stringify({ terminals: [null] }));
    const message = "hc returned a terminal bercail cannot read; owner UNKNOWN, no launch";
    yield* refuses(true, message);
    yield* refuses(false, message);
  }),
);

it.live("a terminal whose labels are not all text refuses, rather than reading as unlabelled", () =>
  Effect.gen(function* () {
    writeFileSync(
      join(dir, "terminals/ls.json"),
      JSON.stringify({ terminals: [{ address: "t9", cwd: repo, state: "live" }] }),
    );
    writeFileSync(
      join(dir, "terminals/t9.json"),
      JSON.stringify({ address: "t9", cwd: repo, state: "live", labels: { "bercail.role": "agent", order: 3 } }),
    );
    yield* refuses(true, "hc returned a terminal bercail cannot read; owner UNKNOWN, no launch");
  }),
);

it.live("a handoffs.jsonl line that is not an object refuses, rather than reading as no handoff", () =>
  Effect.gen(function* () {
    const state = join(process.env.XDG_STATE_HOME ?? "", "bercail");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "handoffs.jsonl"), "null\n");
    yield* refuses(true, "malformed handoff record; ownership UNKNOWN, no launch").pipe(
      Effect.ensuring(Effect.sync(() => rmSync(join(state, "handoffs.jsonl")))),
    );
  }),
);

it.live("an issue bd lists that is not an object refuses, rather than reading as no other owner", () =>
  Effect.gen(function* () {
    writeFileSync(join(dir, "list.json"), JSON.stringify([JSON.parse(issueFile()), null]));
    yield* refuses(true, "bd list returned an issue bercail cannot read; no launch occurred");
  }),
);

it.live("an old handoffs.jsonl line whose agent_started is a number is read as before, not refused", () =>
  Effect.gen(function* () {
    const state = join(process.env.XDG_STATE_HOME ?? "", "bercail");
    mkdirSync(state, { recursive: true });
    const line = { path: join(dir, "gone"), repo: join(dir, "other"), issue: "app-2", ok: true, agent_started: 1 };
    writeFileSync(join(state, "handoffs.jsonl"), `${JSON.stringify(line)}\n`);
    expect(yield* dispatch(true)).toMatchObject({ dry_run: true, status: "would-start" });
  }).pipe(Effect.ensuring(Effect.sync(() => rmSync(join(process.env.XDG_STATE_HOME ?? "", "bercail/handoffs.jsonl"))))),
);

// Another issue of this repo whose task names app-1's target, with aliases of the given value.
const ownedBy = (aliases: unknown, target = "task:app-1") =>
  writeFileSync(
    join(dir, "list.json"),
    JSON.stringify([
      JSON.parse(issueFile()),
      { id: "app-2", status: "open", metadata: { bercail_task: { repo: realpathSync(repo), target, aliases } } },
    ]),
  );

it.live("another issue that owns the target still owns it when its aliases cannot be read", () =>
  Effect.gen(function* () {
    ownedBy({});
    yield* refuses(
      true,
      "logical target already owned by app-2; continue that issue, close it with bd supersede app-2 --with app-1, or use an explicit forkReason on a separate exploration issue",
    );
  }),
);

it.live("aliases that cannot be searched refuse, where the old includes threw, and a list or text is searched", () =>
  Effect.gen(function* () {
    ownedBy({}, "pr:9");
    yield* refuses(true, "app-2's task has aliases bercail cannot read; no launch occurred");
    ownedBy("task:app-0 task:app-1", "pr:9");
    yield* refuses(
      true,
      "logical target already owned by app-2; continue that issue, close it with bd supersede app-2 --with app-1, or use an explicit forkReason on a separate exploration issue",
    );
    ownedBy(["task:app-1"], "pr:9");
    yield* refuses(
      true,
      "logical target already owned by app-2; continue that issue, close it with bd supersede app-2 --with app-1, or use an explicit forkReason on a separate exploration issue",
    );
    ownedBy(["task:app-9"], "pr:9");
    expect(yield* dispatch(true)).toMatchObject({ status: "would-start" });
  }),
);

it.live("a v0.17 ledger keeps a numeric request id as it is, and the creation's retry goes on", () =>
  Effect.gen(function* () {
    const task = {
      v: 1,
      repo: realpathSync(repo),
      target: "task:app-1",
      owner: null,
      branch: "fix",
      requests: [
        { id: 7, sequence: 0, stage: "bstack", message: "Earlier", status: "complete" },
        { id: "r1", sequence: 1, stage: "bstack", message: "Fix it", status: "unknown", next: "Retry this requestId" },
      ],
    };
    writeFileSync(
      join(dir, "app-1.json"),
      JSON.stringify({ ...JSON.parse(issueFile()), metadata: { bercail_task: task } }),
    );
    expect(yield* dispatch(true)).toMatchObject({ dry_run: true, status: "would-start", retry: true });
  }),
);

// Dispatch input is checked as it was given, not as text made of it.
it.live("a stage that is a list holding bstack is no stage", () =>
  refuses(true, "dispatch needs a work message, and stage bstack or autopilot", { stage: ["bstack"] }),
);
it.live("an issue that is a list holding its id is no issue bd knows", () =>
  Effect.suspend(() => refuses(true, "bd does not know app-1 in " + realpathSync(repo), { issue: ["app-1"] })),
);
it.live("a target that is a list holding task:ID is no target", () =>
  refuses(true, "target must be pr:N, a GitHub PR URL, task:ID, or trail:N (never a branch name)", {
    target: ["task:app-1"],
  }),
);
it.live("a branch that is a list holding the task's branch differs from it", () =>
  Effect.gen(function* () {
    const task = { v: 2, repo: realpathSync(repo), target: "task:app-1", owner: null, branch: "fix" };
    writeFileSync(
      join(dir, "app-1.json"),
      JSON.stringify({ ...JSON.parse(issueFile()), metadata: { bercail_task: task } }),
    );
    yield* refuses(
      true,
      "branch differs from original task; continue the original checkout or fork to a separate issue with a reason",
      { branch: ["fix"], requestId: "r2" },
    );
  }),
);
