// bercail shep task dispatch (src/dispatch) against a World (shep_task_fixture.ts):
// bd, hc, gh and handoff-spawn answered in memory, Pi processes as a table,
// a simulated clock, and real git. Desk t9 owns app-1 in the fix checkout on
// session s1, as its handoff to pr:12 says, unless a test changes that.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { beforeEach, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Runtime, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { Processes } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { ProcessesLinux } from "../src/platform/linux/processes.ts";
import { SPAWN, without, World } from "./shep_task_fixture.ts";
import type { Json, Spawner } from "./shep_task_fixture.ts";

let w: World;
// The cleanup removes the world its own test made, whatever w holds by then.
beforeEach(() => {
  const world = new World();
  w = world;
  return () => world.remove();
});

it.effect("follow-ups reuse the original visible owner and reopen a closed task without authority", () =>
  Effect.gen(function* () {
    const out = yield* w.dispatch(w.request());
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s1" }, authority: false });
    yield* w.dispatch(w.request());
    yield* w.dispatch(w.request("r2"));
    expect(w.queuedIds("t9")).toEqual(["r1", "r2"]);
    expect(w.issue()).toMatchObject({
      status: "in_progress",
      metadata: { bercail_task: { owner: { session: "s1" } } },
    });
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("dispatch distinguishes a missing requestId from a malformed one and accepts a bare card token", () =>
  Effect.gen(function* () {
    expect(yield* w.refused(without(w.request(), "requestId"))).toBe(
      "requestId is required; reuse it after an uncertain response, never mint a retry",
    );
    for (const id of ["Q1167@1-trail-254", "Q1108@1:bercail-rzex", "q1108@1-x", "", "a".repeat(101)]) {
      expect(yield* w.refused(w.request(id))).toBe(
        "malformed requestId (max 100 characters): use a bare card token like Q1167@1 or an ID like Q1167-1-trail-254 (ASCII letters and digits, plus ._- after the first character)",
      );
    }
    expect(yield* w.dispatch(w.request("Q1167@1"))).toMatchObject({ status: "queued" });
  }),
);

it.effect("a follow-up says why it is sent, and its queue file keeps that kind", () =>
  Effect.gen(function* () {
    expect(yield* w.refused(without(w.request(), "kind"))).toBe(
      "desk t9 is live, so this is a follow-up: add kind, one of rebase, ci, review, decision, scope, for why you send it",
    );
    expect(yield* w.refused(w.request("r1", { kind: "chore" }))).toBe(
      "kind is one of rebase, ci, review, decision, scope: why the follow-up is sent",
    );
    expect(w.followUps()).toEqual([]);
    yield* w.dispatch(w.request("r1", { kind: "rebase" }));
    expect(w.read(w.followUps("t9")[0]).request).toMatchObject({ id: "r1", kind: "rebase" });
  }),
);

it.effect("a follow-up saved as pending before dispatch took a kind is retried without one", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    const sent = without(w.request("half"), "kind");
    // Its payload as an older dispatch hashed it, with no kind.
    const fields = { stage: "autopilot", message: sent.message, branch: "", forkReason: "", adoptReason: "" };
    const old = JSON.stringify({ repo: w.repo, issue: "app-1", target: "pr:12", ...fields });
    w.setTask({ ...w.task(), pending: { half: createHash("sha256").update(old).digest("hex") } });
    expect(yield* w.dispatch(sent)).toMatchObject({ status: "queued", owner: { desk: "t9" } });
    expect(w.queuedIds("t9")).toEqual(["r1", "half"]);
    expect(w.task()).not.toHaveProperty("pending");
  }),
);

it.effect("starting a deferred issue clears its date in the reservation", () =>
  Effect.gen(function* () {
    w.terminals.clear();
    w.handoffs();
    w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
    w.put({ ...w.issue(), status: "deferred", defer_until: "2099-01-08T00:00:00Z" });
    expect(yield* w.dispatch(w.job("r1", { branch: "fresh" }))).toMatchObject({ status: "started" });
    expect(w.issue().status).toBe("in_progress");
    expect(w.issue()).not.toHaveProperty("defer_until");
    const reservation = w.calls.find((c) => c.startsWith("bd update"));
    expect(reservation).toContain("--status in_progress");
    expect(reservation).toContain("--defer=");
  }),
);

it.effect("a first desk needs no kind", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    const first = without(w.request("r1", { branch: "fix" }), "kind");
    expect(yield* w.dispatch(first)).toMatchObject({ status: "started", creation: { desk: "t9" } });
  }),
);

it.effect("bd gets at least 10 seconds a call, past the old 3, so a slow bd is waited out", () =>
  Effect.gen(function* () {
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { desk: "t9" } });
    const bd = w.timeouts.filter((t) => t.command === "bd");
    expect(bd.length).toBeGreaterThan(0);
    for (const call of bd) {
      expect(call.timeout).toBeGreaterThanOrEqual(10_000);
    }
  }),
);

// bercail shep task as bin/bercail forwards it, with stdin: the World's
// capabilities, and the platform's own for what the other commands need.
const cli = (args: ReadonlyArray<string>, stdin: unknown) =>
  bercail(args).pipe(
    Effect.flatMap((tree) => Command.runWith(tree, { version: manifest.version })(args)),
    Effect.provide(
      Layer.merge(w.layer(), Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(JSON.stringify(stdin))) })),
    ),
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: w.env }))),
      ),
    ),
  );

it.effect("dispatch reads the request on stdin and prints its answer as one JSON line", () =>
  Effect.gen(function* () {
    yield* cli(["shep", "task", "dispatch"], w.request());
    const [line, ...rest] = yield* TestConsole.logLines;
    expect(rest).toEqual([]);
    expect(JSON.parse(String(line))).toMatchObject({ status: "queued", owner: { desk: "t9" }, authority: false });
  }),
);

it.effect("dispatch is the only task command, and an unknown flag is refused before anything runs", () =>
  Effect.gen(function* () {
    for (const op of ["status", "block", "receipt"]) {
      expect(yield* Effect.flip(cli(["shep", "task", op], w.request()))).toBeDefined();
      expect((yield* TestConsole.errorLines).join("\n")).toContain(
        `Unknown subcommand "${op}" for "bercail shep task"`,
      );
    }
    yield* Effect.flip(cli(["shep", "task", "dispatch", "--wait"], w.request()));
    expect((yield* TestConsole.errorLines).join("\n")).toContain(
      "Unrecognized flag: --wait in command bercail shep task dispatch",
    );
    expect(w.calls).toEqual([]);
    expect(w.followUps()).toEqual([]);
  }),
);

// A refused dispatch as Shep reads it (shep/SHEP.md, "When dispatch refuses"):
// nothing on stdout, the error document as the last line on stderr, and the exit code.
const refusal = (stdin: unknown, ...flags: Array<string>) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(cli(["shep", "task", "dispatch", ...flags], stdin));
    expect(yield* TestConsole.logLines).toEqual([]);
    const last = (yield* TestConsole.errorLines).at(-1);
    return { exit: Runtime.getErrorExitCode(error), document: JSON.parse(String(last)) as Json };
  });
const DISPATCH = ["bercail", "shep", "task", "dispatch"];

it.effect("a follow-up gets a retry step when the desk record or foreground names an ended process", () =>
  Effect.gen(function* () {
    const request = w.request();
    const old = w.pid;
    w.processes.delete(old);
    const retry = (argv: Array<string>) => ({
      exit: 1,
      document: {
        reason: "dispatch_refused",
        message: expect.stringContaining("ended"),
        next: [{ argv, when: expect.stringContaining("same JSON") }],
      },
    });
    const preview = yield* refusal(request, "--dry-run");
    expect(preview).toMatchObject(retry([...DISPATCH, "--dry-run"]));
    w.restore();
    const desk = w.terminals.get("t9")!;
    desk.foreground = { pid: old };
    expect(yield* refusal(request)).toMatchObject(retry(DISPATCH));
    desk.foreground = { pid: w.pid };
    yield* cli(preview.document.next[0].argv.slice(1), request);
    expect(w.followUps()).toEqual([]);
    expect(yield* w.dispatch(request)).toMatchObject({
      status: "queued",
      owner: { desk: "t9", session: "s1", pid: w.pid },
    });
    expect(w.queuedIds("t9")).toEqual(["r1"]);
  }),
);

it.effect("the dispatch lock never takes a raw spawn's file or follows a guard symlink", () =>
  Effect.gen(function* () {
    const marker = join(w.repo, ".git/bercail-task.lock");
    const guard = join(w.repo, ".git/bercail-task.guard");
    writeFileSync(marker, "raw", { mode: 0o600 });
    expect(yield* w.refused(w.request())).toContain("dispatch lock held");
    expect(readFileSync(marker, "utf8")).toBe("raw");
    renameSync(marker, `${guard}.other`);
    rmSync(guard, { force: true });
    symlinkSync(`${guard}.other`, guard);
    expect(yield* w.refused(w.request())).toContain("dispatch lock held");
    expect(lstatSync(guard).isSymbolicLink()).toBe(true);
    expect(w.followUps()).toEqual([]);
  }),
);

it.effect("a held dispatch lock is refused as dispatch_lock_held, naming the lock", () =>
  Effect.gen(function* () {
    mkdirSync(join(w.repo, ".git/bercail-task.lock"));
    expect(yield* refusal(w.request())).toEqual({
      exit: 1,
      document: {
        reason: "dispatch_lock_held",
        message: expect.stringMatching(/^dispatch lock held: \/.*\/bercail-task\.lock; /),
        next: [
          {
            command: "bercail shep task dispatch",
            argv: DISPATCH,
            when: "once the dispatch that holds the lock ends, with the same JSON on stdin",
          },
        ],
        data: { lock: expect.stringMatching(/\/\.git\/bercail-task\.lock$/) },
      },
    });
  }),
);

it.effect("an invalid spawn_timeout refuses without reserving, so the same request can start after correction", () =>
  Effect.gen(function* () {
    w.terminals.clear();
    w.handoffs();
    w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
    const request = w.create("r1");
    w.env.BERCAIL_SPAWN_TIMEOUT = "bad";
    expect(yield* refusal(request)).toMatchObject({
      exit: 1,
      document: {
        reason: "dispatch_refused",
        message: "[shep] spawn_timeout must be a whole number of seconds, not bad; no launch occurred",
      },
    });
    expect(w.task()).toBeUndefined();
    expect(w.spawns).toHaveLength(0);
    w.env.BERCAIL_SPAWN_TIMEOUT = "60";
    expect(yield* w.dispatch(request)).toMatchObject({ status: "started", creation: { desk: "t21" } });
    expect(w.task()?.creation).toMatchObject({ id: "r1", status: "started" });
  }),
);

it.effect("a spawn that runs out of time is an unknown_outcome naming its request", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    expect(yield* refusal(w.create("r1"))).toEqual({
      exit: 1,
      document: {
        reason: "unknown_outcome",
        message: expect.stringContaining("handoff-spawn did not finish in 1s"),
        next: [{ command: "bercail shep task dispatch", argv: DISPATCH, when: "with request r1's own JSON on stdin" }],
        data: { requestId: "r1" },
      },
    });
  }),
);

it.effect("a new request while the creation is UNKNOWN is an unknown_outcome naming the creation's request", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    yield* w.refused(w.create("r1"));
    expect(yield* refusal(w.create("r9"))).toEqual({
      exit: 1,
      document: {
        reason: "unknown_outcome",
        message: expect.stringContaining("creation outcome UNKNOWN; retry its own requestId (r1)"),
        next: [{ command: "bercail shep task dispatch", argv: DISPATCH, when: "with request r1's own JSON on stdin" }],
        data: { requestId: "r1" },
      },
    });
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a new request while a partial creation is UNKNOWN is an unknown_outcome naming the creation's request", () =>
  Effect.gen(function* () {
    w.orphan();
    w.partialThen("s-pinned", w.spawn);
    yield* w.refused(w.create("r1", "fix"));
    expect(yield* refusal(w.request("r3"))).toEqual({
      exit: 1,
      document: {
        reason: "unknown_outcome",
        message: expect.stringMatching(/^original owner missing\/stale; .*retry request r1$/),
        next: [{ command: "bercail shep task dispatch", argv: DISPATCH, when: "with request r1's own JSON on stdin" }],
        data: { requestId: "r1" },
      },
    });
  }),
);

it.effect("a target another issue owns is target_owned, naming that issue", () =>
  Effect.gen(function* () {
    w.put({ id: "app-2", title: "Alias", metadata: {} });
    expect(yield* refusal(w.request("r1", { issue: "app-2" }))).toEqual({
      exit: 1,
      document: {
        reason: "target_owned",
        message: expect.stringMatching(/^logical target already owned by app-1; /),
        next: [{ command: "bd show app-1", argv: ["bd", "show", "app-1"], when: "to continue that issue" }],
        data: { owner: "app-1", target: "pr:12" },
      },
    });
  }),
);

it.effect("an issue bound to another target is target_owned, naming the target it holds", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    expect(yield* refusal(w.request("r2", { target: "task:app-1" }))).toEqual({
      exit: 1,
      document: {
        reason: "target_owned",
        message: "issue already owns another logical target; use a separate issue with an explicit forkReason",
        next: [],
        data: { owner: "app-1", target: "pr:12" },
      },
    });
  }),
);

it.effect("a first dispatch names the dropped job to read and how to acknowledge it", () =>
  Effect.gen(function* () {
    w.partialLaunch();
    w.put({ id: "app-2", title: "Repair login", status: "closed", close_reason: "Dropped" });
    expect(yield* refusal(w.create(), "--wait-ready")).toMatchObject({
      exit: 1,
      document: {
        reason: "dispatch_refused",
        message: expect.stringContaining("decisionsRead"),
        data: { missing: ["app-2"] },
      },
    });
    expect(w.spawns).toHaveLength(0);
    expect(w.calls.some((call) => call.startsWith("bd update"))).toBe(false);
  }),
);

it.effect("any other refusal is dispatch_refused, with its words as the message", () =>
  Effect.gen(function* () {
    expect(yield* refusal(without(w.request(), "kind"))).toEqual({
      exit: 1,
      document: {
        reason: "dispatch_refused",
        message:
          "desk t9 is live, so this is a follow-up: add kind, one of rebase, ci, review, decision, scope, for why you send it",
        next: [],
        data: {},
      },
    });
  }),
);

it.effect("a v0.17 field is named, not ignored, and nothing runs", () =>
  Effect.gen(function* () {
    const out = yield* w.refused(w.request("r1", { outcome: "publish", authoring: "gt m -a" }));
    expect(out).toContain("unknown task field outcome, authoring");
    expect(w.calls).toEqual([]);
    expect(w.followUps()).toEqual([]);
  }),
);

it.effect("a different branch cannot silently replace an existing task owner", () =>
  Effect.gen(function* () {
    const out = yield* w.refused(w.request("r1", { branch: "another-prep" }));
    expect(out).toBe(
      "branch differs from original task; continue the original checkout or fork to a separate issue with a reason",
    );
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("stale, missing and ambiguous owners stop rather than spawn", () =>
  Effect.gen(function* () {
    w.owner("t8", "s2");
    expect(yield* w.refused(w.request())).toContain("ambiguous owners t8, t9");
    w.terminals.delete("t8");
    rmSync(w.deskRecord("t8"));
    w.edit(w.deskRecord("t9"), (r) => ({ ...r, start_ticks: "stale" }));
    expect(yield* w.refused(w.request())).toContain("stale");
    rmSync(w.deskRecord("t9"));
    expect(yield* w.refused(w.request())).toBe("missing desk record for t9; no replacement was started");
    expect(w.spawns).toEqual([]);
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a new session in the same desk takes the next follow-up with a warning; the old session keeps its own", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.owner("t9", "s2");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s2" }, authority: false });
    expect(out.warning).toBe(
      "Desk t9 now runs session s2, not s1; the follow-up goes to the new session, which may not hold the old one's context.",
    );
    expect(w.task()?.owner).toMatchObject({ desk: "t9", session: "s2", session_file: join(w.sessions, "s2.jsonl") });
    const owners = w.followUps("t9").map((f) => [w.read(f).request.id, w.read(f).owner.session]);
    expect(owners).toEqual([
      ["r1", "s1"],
      ["r2", "s2"],
    ]);
    // The record moved, so the next follow-up has nothing to warn about.
    expect(yield* w.dispatch(w.request("r3"))).not.toHaveProperty("warning");
  }),
);

it.effect("another terminal on the desk's checkout and issue cannot take its follow-ups", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.terminals.delete("t9");
    w.owner("t8", "s2");
    expect(yield* w.refused(w.request("r2"))).toBe(
      "original desk, space or checkout changed; no request or authority transfers to a replacement",
    );
    expect(w.task()?.owner).toMatchObject({ desk: "t9", session: "s1" });
    expect(w.queuedIds()).toEqual(["r1"]);
  }),
);

// bercail-xc2l: Herdr's own resume, or a /resume in a new desk, brings the job's
// session back under another terminal, whose record and label name no issue.
it.effect("a live Pi on the job's own session in its checkout and space becomes its desk and takes the follow-up", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t5", session: "s1", pid: w.pid }, authority: false });
    expect(out.warning).toBe("Desk t5 runs session s1 of desk t9, which is gone; it is now app-1's desk.");
    expect(w.task()?.owner).toMatchObject({ desk: "t5", session: "s1", space: "sp1", resumed_from: ["t9"] });
    expect(w.queuedIds("t5")).toEqual(["r2"]);
    // Its record and label name the job now, as its watcher and question cards read them.
    expect(w.read(w.deskRecord("t5")).issue).toBe("app-1");
    expect(w.hcWrites()).toEqual(["hc label t5 bercail.issue=app-1"]);
    expect(yield* w.dispatch(w.request("r3"))).not.toHaveProperty("warning");
    expect(w.queuedIds("t5")).toEqual(["r2", "r3"]);
    expect(w.spawns).toEqual([]);
  }),
);

it.effect("before any follow-up, a Pi resumed on the session the creation started becomes the job's desk", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    expect(yield* w.dispatch(w.request("r1", { branch: "fix" }))).toMatchObject({ status: "started" });
    w.resumeAs("t5");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t5", session: "s1", resumed_from: ["t9"] } });
    expect(w.read(w.deskRecord("t5")).issue).toBe("app-1");
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a resumed desk labelled with the job takes the follow-up without a label write", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5", { issue: "app-1" });
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t5", session: "s1" } });
    expect(out.warning).toBe("Desk t5 runs session s1 of desk t9, which is gone; it is now app-1's desk.");
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a dry run names the resumed desk and changes neither its record nor its label", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    const out = yield* w.dispatch(w.request("r2"), { dryRun: true });
    expect(out).toMatchObject({ status: "would-queue", owner: { desk: "t5" } });
    expect(w.read(w.deskRecord("t5")).issue).toBe("");
    expect(w.hcWrites()).toEqual([]);
    expect(w.task()?.owner).toMatchObject({ desk: "t9" });
  }),
);

it.effect(
  "a new terminal on another session, on another job's, or beside the old desk still live, is not the job's desk",
  () =>
    Effect.gen(function* () {
      yield* w.dispatch(w.request());
      const t9 = w.terminals.get("t9")!;
      const refusal = `checkout ${w.fix} has live desk t5; adoption never replaces a live desk: close it, or continue its own task`;
      w.resumeAs("t5", { session: "s2" });
      expect(yield* w.refused(w.request("r2"))).toBe(refusal);
      w.resumeAs("t5", { from: "t5", issue: "app-9" });
      expect(yield* w.refused(w.request("r2"))).toBe(refusal);
      expect(w.read(w.deskRecord("t5")).issue).toBe("app-9");
      // t9's terminal is back at a shell, without its labels: not gone.
      w.resumeAs("t5", { from: "t5" });
      w.term({ ...t9, foreground: { pid: 4100, name: "bash" }, labels: {} });
      expect(yield* w.refused(w.request("r2"))).toBe(
        "recorded desk t9 is still live but not a verifiable desk, and desk t5 runs its session; inspect them, no follow-up queued",
      );
      expect(w.read(w.deskRecord("t5")).issue).toBe("");
      expect(w.task()?.owner).toMatchObject({ desk: "t9" });
      expect(w.followUps("t5")).toEqual([]);
      expect(w.hcWrites()).toEqual([]);
    }),
);

it.effect("a dispatch to a resumed desk that refuses later leaves its record and label as they were", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    expect(yield* w.refused(w.request("r2", { branch: "other" }))).toContain("branch differs from original task");
    expect(w.read(w.deskRecord("t5")).issue).toBe("");
    expect(w.hcWrites()).toEqual([]);
    expect(w.task()?.owner).toMatchObject({ desk: "t9" });
  }),
);

it.effect("a resumed desk that restarts into another job after it was verified keeps that job's record and label", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    // At the checkout's branch read, after verification.
    w.onGit = (args) => {
      if (args.includes("--show-current")) {
        w.onGit = () => {};
        w.resumeAs("t5", { from: "t5", session: "s9", issue: "app-9" });
      }
    };
    expect(yield* w.refused(w.request("r2"))).toBe(
      "desk t5 changed since it was verified; dispatch again, nothing was queued",
    );
    expect(w.read(w.deskRecord("t5")).issue).toBe("app-9");
    expect(w.terminals.get("t5")?.labels?.["bercail.issue"]).toBe("app-9");
    expect(w.hcWrites()).toEqual([]);
    expect(w.followUps()).toHaveLength(1);
  }),
);

it.effect("a resumed desk labelled for another job after it was verified gets no record write", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    w.onGit = (args) => {
      if (args.includes("--show-current")) {
        w.onGit = () => {};
        w.terminals.get("t5")!.labels!["bercail.issue"] = "app-9";
      }
    };
    expect(yield* w.refused(w.request("r2"))).toBe(
      "desk t5 changed since it was verified; dispatch again, nothing was queued",
    );
    expect(w.read(w.deskRecord("t5")).issue).toBe("");
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a resumed desk whose terminal fronts another Pi after the record write is not labelled", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    // The verified Pi lives on; the terminal now shows another one.
    w.onHc = (args) => {
      if (args[0] === "get" && args[1] === "t5" && w.read(w.deskRecord("t5")).issue === "app-1") {
        w.onHc = () => {};
        w.terminals.get("t5")!.foreground = { pid: w.startPi() };
      }
    };
    expect(yield* w.refused(w.request("r2"))).toBe(
      "desk t5 changed since it was verified; dispatch again, nothing was queued",
    );
    expect(w.hcWrites()).toEqual([]);
    expect(w.followUps("t5")).toEqual([]);
  }),
);

it.effect("a resumed desk on another transcript of the same session id is not the job's desk", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    const other = join(w.sessions, "s1-copy.jsonl");
    writeFileSync(other, readFileSync(join(w.sessions, "s1.jsonl")));
    w.edit(w.deskRecord("t5"), (r) => ({ ...r, session_file: other }));
    expect(yield* w.refused(w.request("r2"))).toBe(
      "stale or unsupported visible owner t5; inspect its record/profile, do not replace it",
    );
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a desk record whose issue is not text is not a desk with no job", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    w.edit(w.deskRecord("t5"), (r) => ({ ...r, issue: ["app-9"] }));
    yield* w.refused(w.request("r2"));
    expect(w.read(w.deskRecord("t5")).issue).toEqual(["app-9"]);
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a label that fails after the record took the issue is finished by the retry, which queues", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.resumeAs("t5");
    w.labelFails = true;
    yield* w.refused(w.request("r2"));
    expect(w.read(w.deskRecord("t5")).issue).toBe("app-1");
    expect(w.followUps("t5")).toEqual([]);
    w.labelFails = false;
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({ status: "queued", owner: { desk: "t5" } });
    expect(w.terminals.get("t5")?.labels?.["bercail.issue"]).toBe("app-1");
    expect(w.queuedIds("t5")).toEqual(["r2"]);
  }),
);

it.effect("once cleanup retires a resumed desk's checkout, the job starts again in a new one", () =>
  Effect.gen(function* () {
    w.spawn = w.spawnNew();
    yield* w.dispatch(w.job());
    w.resumeAs("t5");
    expect(yield* w.dispatch(w.job("r2"))).toMatchObject({ status: "queued", owner: { desk: "t5" } });
    w.terminals.delete("t5");
    w.retireFix();
    expect(yield* w.dispatch(w.job("r3"))).toMatchObject({ status: "started", creation: { desk: "t10" } });
  }),
);

// bercail-n0jv, bercail-os98: a desk moves between branches in its own checkout,
// its stack's or others; a detached HEAD or another checkout's branch refuses.
const detached = "desk t9 is on a detached HEAD; no follow-up queued until it is on a branch";
const moved = (at: string) =>
  `Desk t9 is on ${at}, not fix; the follow-up reaches it there, and the desk picks which PR or work it is for.`;
it.effect("a desk on another branch of its own checkout takes follow-ups without changing its ownership", () =>
  Effect.gen(function* () {
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { session: "s1" } });
    w.git(w.fix, "switch", "-qc", "fold-wip", "main");
    const owner = { desk: "t9", session: "s1", branch: "fix" };
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({
      status: "queued",
      owner,
      authority: false,
      warning: moved("fold-wip"),
    });
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({
      status: "queued",
      retry: true,
      owner,
      authority: false,
    });
    expect(w.task()?.owner).toMatchObject(owner);
    expect(w.queuedIds("t9")).toEqual(["r1", "r2"]);
    // The queue file keeps the original owner and names the branch dispatch saw, for the desk's watcher.
    const queued = w.followUps("t9").map((f) => w.read(f));
    expect(queued.find((f) => f.request.id === "r2")).toMatchObject({
      owner,
      checkout_branch: "fold-wip",
      authority: false,
    });
    w.git(w.fix, "switch", "-q", "--detach", "fix");
    expect(yield* w.refused(w.request("r3"))).toBe(detached);
    expect(w.task()?.owner).toMatchObject(owner);
    expect(w.queuedIds("t9")).toEqual(["r1", "r2"]);
    expect(w.spawns).toEqual([]);
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a desk on a new session and another branch takes the follow-up, warned of both", () =>
  Effect.gen(function* () {
    w.handoffs(w.readHandoffs().map((l) => ({ ...l, session: "s1" })));
    yield* w.dispatch(w.request());
    const result = { desk: "t9", session: "s1", path: w.fix, branch: "fix", space: "sp1" };
    const creation = { id: "r0", payload: "p0", stage: "bstack", message: "Repair login", status: "started", next: "" };
    w.setTask({ ...w.task(), creation: { ...creation, result } });
    w.owner("t9", "s2");
    w.git(w.fix, "switch", "-qc", "fix-2");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s2", branch: "fix" } });
    expect(out.warning).toMatch(/^Desk t9 now runs session s2, not s1;.* Desk t9 is on fix-2, not fix;/);
    expect(w.read(w.followUps("t9")[1])).toMatchObject({ owner: { session: "s2" }, checkout_branch: "fix-2" });
  }),
);

it.effect("a stack branch handed to another checkout cannot take the original desk's follow-up", () =>
  Effect.gen(function* () {
    const other = `${w.repo}.child`;
    w.git(w.repo, "worktree", "add", "-qb", "fix-2", other, "fix");
    w.git(other, "switch", "-qc", "child-wip");
    w.git(w.fix, "switch", "-q", "fix-2");
    w.handoffs([...w.readHandoffs(), { path: other, branch: "fix-2", issue: "app-2", desk: "t8" }]);
    expect(yield* w.refused(w.request())).toContain("fix-2 belongs to desk t8");
    expect(w.followUps()).toEqual([]);
  }),
);

// The first bind with no handoff takes the checkout's branch as the task's.
it.effect(
  "a first follow-up with no handoff refuses a detached HEAD or another desk's branch, and queues nothing",
  () =>
    Effect.gen(function* () {
      w.handoffs();
      w.git(w.fix, "switch", "-q", "--detach", "fix");
      expect(yield* w.refused(w.request())).toBe(detached);
      w.git(w.fix, "switch", "-q", "fix");
      const other = `${w.repo}.other`;
      w.git(w.repo, "worktree", "add", "-qb", "other-wip", other, "main");
      w.handoffs([{ path: other, branch: "fix", issue: "app-2", desk: "t8", target: "pr:99" }]);
      expect(yield* w.refused(w.request())).toContain("fix belongs to desk t8");
      expect(w.task()?.owner ?? null).toBeNull();
      expect(w.followUps()).toEqual([]);
    }),
);

// A spawn records its desk on the creation; the first follow-up or retry binds it as the owner.
const startedThenNew = () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    const first = w.request("r1", { branch: "fix" });
    const started = yield* w.dispatch(first);
    expect(started).toMatchObject({ status: "started", creation: { desk: "t9", session: "s1" } });
    expect(started.warning).toBeUndefined();
    expect(w.task()?.owner).toBeNull();
    w.owner("t9", "s2");
    return first;
  });

it.effect("a new desk under 4 GiB of free memory starts with a warning that names the figures", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    w.memory = { free: 4 * 1024 ** 3, total: 31 * 1024 ** 3 };
    expect((yield* w.dispatch(w.request("r1", { branch: "fix" }), { dryRun: true })).warning).toBeUndefined();
    w.memory = { free: 3.2 * 1024 ** 3, total: 31 * 1024 ** 3 };
    const dry = yield* w.dispatch(w.request("r1", { branch: "fix" }), { dryRun: true });
    expect(dry).toMatchObject({ status: "would-start" });
    expect(dry.warning).toMatch(
      /^No room: 0 new desks: memory 3\.2 GiB free of 31\.0 GiB, under 4\.0 GiB\. Before another desk, dry-run/,
    );
    const out = yield* w.dispatch(w.request("r1", { branch: "fix" }));
    expect(out).toMatchObject({ status: "started", creation: { desk: "t9" } });
    expect(out.warning).toBe(dry.warning);
  }),
);

it.effect("a dry run of a new desk says the room, counting every live desk with a job, and the cards that wait", () =>
  Effect.gen(function* () {
    w.partialLaunch();
    const usage = join(w.state, "../omarchy/agents/usage");
    mkdirSync(usage, { recursive: true });
    const plan = {
      limits: [{ label: "Session (5-hour)", percent: 0.7 }],
      limitsStale: false,
      limitsFetchedAt: w.now,
    };
    writeFileSync(join(usage, "claude.json"), JSON.stringify(plan));
    mkdirSync(join(w.state, "shep"), { recursive: true });
    writeFileSync(join(w.state, "shep/questions.json"), '{"questions":[{"status":"pending"}]}');
    const desk = { state: "live", cwd: "/elsewhere", labels: { "bercail.role": "agent" } };
    for (const n of [1, 2, 3, 4, 5]) {
      const labels = { ...desk.labels, "bercail.issue": `kvm-${n}` };
      w.terminals.set(`k${n}`, { ...desk, address: `k${n}`, labels });
    }
    w.terminals.set("k6", { ...desk, address: "k6" });
    const dry = yield* w.dispatch(w.request("r1", { branch: "fix" }), { dryRun: true });
    expect(dry.room).toBe(
      "1 new desk: Claude Session (5-hour) 70% used, 15% kept to land 5 jobs; 1 card waits on the person",
    );
    expect(dry.warning).toBeUndefined();
  }),
);

it.effect("a dry run distinguishes a first run from a damaged or missing ledger with backups", () =>
  Effect.gen(function* () {
    w.orphan();
    const path = join(w.state, "shep/questions.json");
    mkdirSync(join(w.state, "shep"), { recursive: true });
    const preview = w.dispatch(w.request(), { dryRun: true });
    expect((yield* preview).room).not.toContain("pending cards: UNKNOWN");
    writeFileSync(`${path}.1`, '{"questions":[]}');
    expect((yield* preview).room).toContain("pending cards: UNKNOWN");
    for (const row of ["1e999", "null", '{"status":"unknown"}']) {
      writeFileSync(path, `{"questions":[${row}]}`);
      expect((yield* preview).room, row).toContain("pending cards: UNKNOWN");
    }
  }),
);

it("a dry run reports an unknown card count without waiting on a FIFO ledger", () => {
  // Adoption skips the first-launch decision check. A child bounds even a blocking open.
  const script = `
    import { execFileSync } from "node:child_process";
    import { mkdirSync } from "node:fs";
    import { Effect } from "effect";
    import { World } from "./shep_task_fixture.ts";
    const w = new World();
    w.orphan();
    mkdirSync(w.state + "/shep", { recursive: true });
    execFileSync("mkfifo", [w.state + "/shep/questions.json"]);
    const dry = await Effect.runPromise(w.dispatch(w.request(), { dryRun: true }));
    console.log(JSON.stringify({ status: dry.status, room: dry.room, spawns: w.spawns }));
  `;
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: import.meta.dirname,
    env: w.env,
    timeout: 15000,
    killSignal: "SIGKILL",
    encoding: "utf8",
  });
  expect(JSON.parse(result)).toEqual({
    status: "would-start",
    room: expect.stringContaining("pending cards: UNKNOWN"),
    spawns: [],
  });
});

it.effect("a new desk starts, warned that the room is unknown, when hc cannot list the desks", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    w.listFails = true;
    const out = yield* w.dispatch(w.request("r1", { branch: "fix" }));
    expect(out).toMatchObject({ status: "started", creation: { desk: "t9" } });
    expect(out.warning).toMatch(/^No room: 0 new desks: UNKNOWN, hc did not give the desks\. /);
  }),
);

it.effect("a follow-up under 4 GiB of free memory carries no memory warning: it starts no desk", () =>
  Effect.gen(function* () {
    w.memory = { free: 1024 ** 3, total: 31 * 1024 ** 3 };
    const out = yield* w.dispatch(w.request());
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9" } });
    expect(out.warning).toBeUndefined();
    expect(w.spawns).toEqual([]);
  }),
);

it.effect("an interrupted creation cannot bind a desk that changed session since handoff", () =>
  Effect.gen(function* () {
    const first = yield* startedThenNew();
    const task = w.task()!;
    const creation = without(task.creation, "result");
    creation.status = "creating";
    creation.next = "Inspect visible creation result";
    w.setTask({ ...task, creation });
    expect(yield* w.refused(first)).toContain("inspect handoffs.jsonl");
    expect(w.task()).toMatchObject({ owner: null, creation });
    expect(w.followUps()).toEqual([]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a retry of a started creation binds its desk on the session it opened since, with a warning", () =>
  Effect.gen(function* () {
    const first = yield* startedThenNew();
    const out = yield* w.dispatch(first);
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s2" }, retry: true });
    expect(out.warning).toContain("Desk t9 now runs session s2, not s1");
    expect(w.task()?.owner).toMatchObject({ desk: "t9", session: "s2" });
  }),
);

it.effect("the first follow-up after a creation warns of the creation's session when the handoff names none", () =>
  Effect.gen(function* () {
    yield* startedThenNew();
    w.handoffs(w.readHandoffs().map((l) => without(l, "session")));
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s2" } });
    expect(out.warning).toContain("Desk t9 now runs session s2, not s1");
    expect(w.task()?.owner).toMatchObject({ desk: "t9", session: "s2" });
  }),
);

it.effect("a creation made after cleanup retired an earlier desk at the same address binds on its new session", () =>
  Effect.gen(function* () {
    yield* startedThenNew();
    const [line] = w.readHandoffs();
    w.handoffs([
      { ...line, space: "sp0", session: "s0", at: "2026-11-01T00:00:00Z" },
      { ...line, at: "2026-11-03T00:00:00Z" },
    ]);
    w.retire(w.fix, "2026-11-02T00:00:00Z");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", space: "sp1", session: "s2" } });
    expect(out.warning).toContain("Desk t9 now runs session s2, not s1");
  }),
);

it.effect(
  "with no handoff, a new session binds only when the desk, space and checkout match the creation, on any branch",
  () =>
    Effect.gen(function* () {
      yield* startedThenNew();
      w.handoffs();
      const result = w.task()?.creation.result;
      for (const change of [{ desk: "t8" }, { space: "sp-other" }, { path: w.repo }]) {
        w.setTask({ ...w.task(), creation: { ...w.task()?.creation, result: { ...result, ...change } } });
        expect(yield* w.refused(w.request("r2"))).toBe(
          "original desk, space or checkout changed; no request or authority transfers to a replacement",
        );
      }
      expect(w.followUps()).toEqual([]);
      w.setTask({ ...w.task(), creation: { ...w.task()?.creation, result } });
      w.git(w.fix, "switch", "-qc", "fold-wip", "main");
      const out = yield* w.dispatch(w.request("r2"));
      expect(out).toMatchObject({ status: "queued", owner: { session: "s2", branch: "fix" } });
      expect(out.warning).toContain(moved("fold-wip"));
    }),
);

it.effect(
  "a desk restored onto its same session with a new pid takes the follow-up, and its record moves to that pid",
  () =>
    Effect.gen(function* () {
      yield* w.dispatch(w.request());
      const old = w.pid;
      w.restore();
      expect(w.pid).not.toBe(old);
      const out = yield* w.dispatch(w.request("r2"));
      expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s1", pid: w.pid } });
      expect(w.task()?.owner).toMatchObject({ pid: w.pid, start_ticks: w.ticks() });
    }),
);

it.effect("a desk restarted in a new process on a branch it made takes the follow-up there", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.restore();
    w.git(w.fix, "switch", "-qc", "fold-wip", "main");
    const out = yield* w.dispatch(w.request("r2"));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s1", pid: w.pid, branch: "fix" } });
    expect(out.warning).toBe(moved("fold-wip"));
    expect(w.task()?.owner).toMatchObject({ pid: w.pid, start_ticks: w.ticks(), branch: "fix" });
    expect(w.queuedIds("t9")).toEqual(["r1", "r2"]);
  }),
);

it.effect("repo path aliases deduplicate; issue aliases and a foreign PR URL cannot take a target", () =>
  Effect.gen(function* () {
    const alias = join(w.dir, "alias");
    symlinkSync(w.repo, alias);
    yield* w.dispatch(w.request());
    yield* w.dispatch(w.request("r1", { repo: alias }));
    w.put({ id: "app-2", title: "Alias", metadata: {} });
    expect(yield* w.refused(w.request("r2", { issue: "app-2", target: "pr:12" }))).toContain("already owned by app-1");
    expect(yield* w.refused(w.request("r2", { target: "https://github.com/other/repo/pull/12" }))).toContain(
      "another repository",
    );
    expect(w.followUps()).toHaveLength(1);
  }),
);

it.effect("a retry repairs only an absent queue file; a claimed send is never replayed", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    rmSync(w.followUps()[0]);
    yield* w.dispatch(w.request());
    const [file] = w.followUps();
    expect(file).toBeDefined();
    w.edit(file, (f) => ({ ...f, delivery: "unknown" }));
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", retry: true, delivery: "unknown" });
    expect(w.read(file).delivery).toBe("unknown");
    expect(w.followUps()).toEqual([file]);
    expect(yield* w.refused(w.request("r1", { message: "different effect" }))).toBe(
      "requestId payload changed; this is not a retry",
    );
  }),
);

it.effect(
  "a spawn that ended partial reserves the job: while its space holds more than idle shells, a retry reports UNKNOWN and a new request launches nothing",
  () =>
    Effect.gen(function* () {
      w.partialThen();
      yield* w.refused(w.create("r1", "fix"));
      // The bare desk a space starts by itself when shown without one.
      w.term({
        address: "t30",
        cwd: w.repo,
        state: "live",
        labels: { "bercail.role": "agent", "bercail.space": "sp-new" },
      });
      const open = yield* w.dispatch(w.create("r1", "fix"));
      expect(open).toMatchObject({ status: "unknown", authority: false, retry: true });
      expect(open.next).toContain(
        "space sp-new of the partial creation is still open (terminal t30, not an idle shell)",
      );
      // A shell running a script may still start a desk.
      w.shellIn("t30", w.repo);
      w.terminals.get("t30")!.foreground = { name: "bash", pid: 4100, argv: ["bash", "-c", "sleep 10; exec pi"] };
      expect((yield* w.dispatch(w.create("r1", "fix"))).next).toContain("(terminal t30, not an idle shell)");
      expect(w.spawns).toHaveLength(1);
      expect(w.issue()).toMatchObject({
        status: "in_progress",
        metadata: { bercail_task: { creation: { status: "unknown" } } },
      });
      // A line with no space cannot show that space closed.
      w.terminals.delete("t30");
      w.handoffs(w.readHandoffs().map((l) => without(l, "space")));
      expect((yield* w.dispatch(w.create("r1", "fix"))).next).toContain("recorded no space");
      // A line that does not say its spawn started no agent may have started one.
      w.handoffs(w.readHandoffs().map((l) => without(l, "agent_started")));
      const started = yield* w.dispatch(w.create("r1", "fix"));
      expect(started).toMatchObject({ status: "unknown" });
      expect(started.next).toContain("handoffs.jsonl has a line");
      yield* w.refused(w.create("r2", "fix"));
      expect(w.spawns).toHaveLength(1);
    }),
);

it.effect("a spawn past spawn_timeout is stopped under timeout(1), and a retry finishes it in the clean worktree", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    expect(yield* w.refused(w.create())).toBe(
      "handoff-spawn did not finish in 1s ([shep] spawn_timeout) and was stopped; retry this requestId to finish a partial creation",
    );
    // timeout(1) runs the spawn in its own process group and kills it whole, children too.
    const run = w.timeouts.find((t) => t.command === "timeout");
    expect(run?.argv.slice(0, 5)).toEqual(["--kill-after=10", "1", "env", "BERCAIL_TASK_RESERVED=1", SPAWN]);
    expect(w.task()?.creation).toMatchObject({ status: "unknown" });
    expect(w.task()?.creation.reason).toContain("spawn_timeout");
    const out = yield* w.dispatch(w.create());
    expect(out).toMatchObject({ status: "started", creation: { desk: "t21", path: `${w.repo}.fresh` }, retry: true });
    expect(w.spawns).toHaveLength(2);
    expect(w.spawnLines().at(-1)).toMatch(/^--branch fresh --stage bstack .*--reuse-worktree/);
    expect(w.task()?.creation.status).toBe("started");
    expect(w.task()?.creation).not.toHaveProperty("reason");
  }),
);

it.effect("a partial creation stays UNKNOWN when its worktree has changes, a busy terminal or a desk", () =>
  Effect.gen(function* () {
    const fresh = `${w.repo}.fresh`;
    w.slowLaunch();
    yield* w.refused(w.create());
    appendFileSync(join(fresh, "file.txt"), "edit\n");
    let out = yield* w.dispatch(w.create());
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("has changes");
    w.git(fresh, "checkout", "-q", "file.txt");
    w.terminals.get("t20")!.foreground = { name: "npm" };
    out = yield* w.dispatch(w.create());
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("not an idle shell");
    w.shellIn("t20", fresh);
    w.term({
      address: "t22",
      cwd: fresh,
      state: "live",
      labels: { "bercail.role": "agent", "bercail.issue": "app-1" },
    });
    out = yield* w.dispatch(w.create());
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("t22 is live for app-1");
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a partial creation that left no worktree starts again on retry", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    yield* w.refused(w.create());
    w.terminals.delete("t20");
    w.git(w.repo, "worktree", "remove", `${w.repo}.fresh`);
    w.git(w.repo, "branch", "-qD", "fresh");
    expect(yield* w.dispatch(w.create())).toMatchObject({ status: "started", creation: { desk: "t21" } });
    expect(w.spawns).toHaveLength(2);
    expect(w.spawns[1]).not.toContain("--reuse-worktree");
  }),
);

it.effect(
  "once a partial creation's space is closed, a retry of its id finishes it in its clean worktree, and the next binds that desk",
  () =>
    Effect.gen(function* () {
      const t9 = w.terminals.get("t9")!;
      w.partialThen("s-pinned", w.startsT9(t9, { append: true }));
      yield* w.refused(w.create("r1", "fix"));
      expect(yield* w.dispatch(w.create("r1", "fix"))).toMatchObject({
        status: "started",
        creation: { desk: "t9" },
        retry: true,
      });
      expect(w.spawnLines().at(-1)).toMatch(/^--branch fix .*--reuse-worktree/);
      // The partial line's pinned session and space name no desk: they do not conflict with the one that finished it.
      expect(yield* w.dispatch(w.create("r1", "fix"))).toMatchObject({
        status: "queued",
        owner: { desk: "t9", session: "s1" },
      });
      expect(w.spawns).toHaveLength(2);
    }),
);

it.effect(
  "a retry of its id finishes a partial creation in its space when that holds only an idle shell, and the next binds that desk",
  () =>
    Effect.gen(function* () {
      const t9 = w.terminals.get("t9")!;
      w.partialThen("s-pinned", w.startsT9(t9, { append: true }));
      yield* w.refused(w.create("r1", "fix"));
      // The space the spawn opened, sp1, is left with its Shell at the prompt.
      const [line] = w.readHandoffs();
      w.shellIn("t30", w.fix, "sp1");
      // An earlier partial spawn's space is open too: one desk cannot fill both.
      w.handoffs([
        { ...line, space: "sp0" },
        { ...line, space: "sp1" },
      ]);
      w.shellIn("t31", w.fix, "sp0");
      expect((yield* w.dispatch(w.create("r1", "fix"))).next).toContain(
        "spaces sp0, sp1 of the partial creations are still open",
      );
      w.terminals.delete("t31");
      expect(yield* w.dispatch(w.create("r1", "fix"))).toMatchObject({
        status: "started",
        creation: { desk: "t9" },
        retry: true,
      });
      expect(w.spawnLines().at(-1)).toMatch(/^--branch fix .*--reuse-worktree/);
      // The partial line pinned another session in the space its finish started t9 in.
      expect(yield* w.dispatch(w.create("r1", "fix"))).toMatchObject({
        status: "queued",
        owner: { desk: "t9", session: "s1", space: "sp1" },
      });
      expect(w.spawns).toHaveLength(2);
    }),
);

it.effect(
  "a partial creation's desk that came up after all is bound by a retry of its id, only with the session its line names",
  () =>
    Effect.gen(function* () {
      const t9 = w.terminals.get("t9")!;
      w.partialThen("s-other");
      yield* w.refused(w.create("r1", "fix"));
      // t9, the space's desk, comes up after the spawn ended.
      w.term(t9);
      w.handoffs(w.readHandoffs().map((l) => ({ ...l, space: "sp1" })));
      let out = yield* w.dispatch(w.create("r1", "fix"));
      expect(out.status).toBe("unknown");
      expect(out.next).toContain("mapping conflicts");
      w.handoffs(w.readHandoffs().map((l) => without(l, "session")));
      out = yield* w.dispatch(w.create("r1", "fix"));
      expect(out.status).toBe("unknown");
      expect(out.next).toContain("not the session and space the partial creation pinned");
      w.handoffs(w.readHandoffs().map((l) => ({ ...l, session: "s1" })));
      out = yield* w.dispatch(w.create("r1", "fix"));
      expect(out).toMatchObject({ status: "queued", owner: { desk: "t9", session: "s1" }, retry: true });
      expect(w.task()).toMatchObject({ owner: { desk: "t9" }, creation: { status: "started" } });
      expect(w.task()?.creation).not.toHaveProperty("reason");
      expect(w.followUps()).toHaveLength(1);
      expect(w.spawns).toHaveLength(1);
    }),
);

it.effect(
  "a partial line's pinned session and space stop counting once a later spawn followed it and its space is closed, never its checkout",
  () =>
    Effect.gen(function* () {
      const partial = {
        ok: false,
        agent_started: false,
        path: w.fix,
        branch: "fix",
        issue: "app-1",
        space: "sp-new",
        session: "s-old",
        target: "pr:12",
      };
      const launched = { ...w.readHandoffs()[0], ok: true, agent_started: true, session: "s1" };
      w.handoffs([partial, launched]);
      expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { desk: "t9" } });
      w.shellIn("t30", w.repo);
      // A desk may still come up there.
      expect(yield* w.refused(w.request("r2"))).toContain("space sp-new of the partial creation is still open");
      w.terminals.delete("t30");
      // A partial line's branch still counts.
      w.handoffs([{ ...partial, branch: "other" }, launched]);
      expect(yield* w.refused(w.request("r3"))).toContain("mapping conflicts");
      // A second partial creation whose pinned desk came up, after the first one's space closed.
      w.handoffs([partial, { ...partial, session: "s1", space: "sp1" }]);
      expect(yield* w.dispatch(w.request("r4"))).toMatchObject({ status: "queued", owner: { desk: "t9" } });
      // The first one pinned another session in the space that desk holds.
      w.handoffs([
        { ...partial, space: "sp1" },
        { ...partial, session: "s1", space: "sp1" },
      ]);
      expect(yield* w.refused(w.request("r5"))).toContain(
        "space sp1 of the partial creation is still open (terminal t9)",
      );
    }),
);

it.effect("a new request with adoptReason adopts the checkout a partial creation left, once its space is closed", () =>
  Effect.gen(function* () {
    w.orphan();
    w.partialThen("s-pinned", w.spawn);
    yield* w.refused(w.create("r1", "fix"));
    w.shellIn("t31", w.repo);
    expect(yield* w.refused(w.adopt("r2"))).toContain("space sp-new of the partial creation is still open");
    // No reason, no adoption.
    const out = yield* w.refused(without(w.adopt("r3"), "adoptReason"));
    expect(out).toContain("original owner missing/stale");
    expect(out).toContain("retry request r1");
    w.terminals.delete("t31");
    const adopted = yield* w.dispatch(w.adopt("r2"));
    expect(adopted).toMatchObject({ status: "started", creation: { desk: "t10" } });
    expect(adopted.warning).toMatch(/^Adopted: desk t9 exited/);
    expect(w.spawnLines().at(-1)).toMatch(/--adopt-reason desk t9 exited/);
    expect(yield* w.refused(w.create("r1", "fix"))).toContain("request r1 is retired");
    expect(w.spawns).toHaveLength(2);
  }),
);

it.effect("an issues card token is the first desk's request id", () =>
  Effect.gen(function* () {
    w.terminals.delete("t9");
    w.handoffs();
    w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
    yield* w.dispatch(w.create("Q12@3", "fresh", { target: "task:app-1" }));
    expect(w.task()?.creation.id).toBe("Q12@3");
  }),
);

it.effect("a new desk on a PR's own branch starts at its head, and stage autopilot starts an autopilot", () =>
  Effect.gen(function* () {
    w.terminals.delete("t9");
    w.handoffs();
    w.spawn = w.spawnOk("t21", w.fix);
    expect(yield* w.refused(w.request("r1", { branch: "fresh" }))).toContain(
      "stage autopilot starts a desk only on an open PR's own branch",
    );
    expect(w.spawns).toEqual([]);
    const profile = join(w.home, ".local/share/bercail/pi");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "models"), "list_autopilot=private/shared:high\nlist_shep=private/shared:low\n");
    expect(yield* w.dispatch(w.request("r1", { branch: "fix" }))).toMatchObject({
      status: "started",
      creation: { desk: "t21" },
      warning: expect.stringContaining("private/shared"),
    });
    expect(w.spawnLines()).toEqual([
      expect.stringMatching(/^--branch fix --stage autopilot .*--target pr:12 .*--existing-branch/),
    ]);
  }),
);

it.effect(
  "a v0.17 request ledger is dropped on the next save, and a retry of its UNKNOWN autopilot launches nothing off the PR's branch",
  () =>
    Effect.gen(function* () {
      const setup = w.readHandoffs();
      w.terminals.delete("t9");
      w.handoffs();
      w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
      // The record as v0.17 saved it: a request ledger, with an UNKNOWN creation.
      w.setTask({
        v: 1,
        repo: w.repo,
        target: "pr:12",
        owner: null,
        branch: "fresh",
        requests: [
          {
            id: "r1",
            sequence: 0,
            payload: "old",
            outcome: "publish",
            stage: "autopilot",
            message: "Amend with gt m -a and publish the new head",
            authoring: "gt m -a",
            status: "unknown",
            next: "",
          },
        ],
      });
      const out = yield* w.dispatch(w.request("r1", { branch: "fresh" }));
      expect(out.status).toBe("unknown");
      expect(out.next).toContain("stage autopilot starts a desk only on pr:12's own branch");
      expect(yield* w.refused(w.request("r9", { branch: "fresh" }))).toContain("creation outcome UNKNOWN");
      expect(w.spawns).toEqual([]);
      // A follow-up to a live owner saves the record without the ledger.
      w.owner("t9", "s1");
      w.handoffs(setup);
      w.task()!.branch = "fix";
      expect(yield* w.dispatch(w.request("r2"))).toMatchObject({ status: "queued", owner: { desk: "t9" } });
      expect(w.task()).toMatchObject({ v: 2, owner: { desk: "t9" } });
      expect(w.task()).not.toHaveProperty("requests");
    }),
);

it.effect("a target held by an issue closed as superseded moves to its successor once none of its desks is live", () =>
  Effect.gen(function* () {
    w.put({ id: "app-2", title: "Autopilot the PR", status: "open", metadata: {} });
    w.spawn = w.spawnOk("t21", w.fix);
    const successor = w.request("r1", { issue: "app-2", branch: "fix" });
    let out = yield* w.refused(successor);
    expect(out).toContain("already owned by app-1");
    expect(out).toContain("bd supersede app-1 --with app-2");
    w.issue().dependencies = [{ issue_id: "app-1", depends_on_id: "app-2", type: "supersedes" }];
    out = yield* w.refused(successor);
    expect(out).toContain("superseded issue app-1 still has live desk t9");
    w.terminals.delete("t9");
    expect(yield* w.dispatch(successor)).toMatchObject({
      status: "started",
      creation: { desk: "t21", issue: "app-2" },
    });
    expect(w.spawnLines().at(-1)).toContain("--existing-branch --released app-1");
  }),
);

it.effect("repo serialization covers concurrent issue aliases, not just the same issue", () =>
  Effect.gen(function* () {
    w.partialLaunch();
    w.put({ id: "app-2", title: "Alias", metadata: {} });
    yield* Effect.all(
      [w.dispatch(w.create()), w.dispatch(w.create("r2", "other", { issue: "app-2" }))].map(Effect.result),
      {
        concurrency: "unbounded",
      },
    );
    expect(w.spawns).toHaveLength(1);
    expect(["app-1", "app-2"].filter((id) => w.task(id)?.creation)).toHaveLength(1);
  }),
);

it.effect("same issue id in another repo does not inherit this repo's owner", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    const other = `${w.dir}/other`;
    w.gitInit(other);
    w.git(other, "remote", "add", "origin", "https://github.com/o/app.git");
    w.put({ id: "app-1", title: "Unrelated", metadata: {} }, other);
    w.spawn = () => ({ stdout: JSON.stringify({ ok: false, agent_started: false }) });
    yield* w.refused(w.create("r1", "other", { repo: other }));
    expect(w.task("app-1", other)).toMatchObject({ repo: other, owner: null });
    expect(w.task()).toMatchObject({ repo: w.repo, owner: { desk: "t9" } });
  }),
);

it.effect("task namespace merge keeps an unrelated metadata edit during the update", () =>
  Effect.gen(function* () {
    w.issue().metadata.external = "old external marker";
    w.beforeUpdate = (issue) => {
      issue.metadata.external = "newer unrelated value";
    };
    yield* w.dispatch(w.request());
    expect(w.issue().metadata).toMatchObject({
      external: "newer unrelated value",
      bercail_task: { owner: { desk: "t9" } },
    });
  }),
);

it.effect("initial adoption rejects conflicting original mapping and unrelated foreground or session claim", () =>
  Effect.gen(function* () {
    const [line] = w.readHandoffs();
    w.handoffs([{ ...line, space: "different" }]);
    expect(yield* w.refused(w.request())).toContain("mapping conflicts");
    w.handoffs([line]);
    w.terminals.get("t9")!.foreground = {};
    expect(yield* w.refused(w.request())).toContain("foreground");
    w.owner("t9", "s1");
    rmSync(join(w.claims, `${w.pid}.json`));
    expect(yield* w.refused(w.request())).toContain("open-sessions");
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("legacy PR branch ownership is resolved before another issue can prepare a duplicate", () =>
  Effect.gen(function* () {
    w.put({ id: "app-2", title: "Alias", metadata: {} });
    w.handoffs(w.readHandoffs().map((l) => without(l, "target")));
    w.pr = { headRefName: "fix", isCrossRepository: false };
    expect(yield* w.refused(w.request("r1", { issue: "app-2", branch: "another-prep" }))).toContain(
      "already owned by app-1",
    );
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("successful initial tuple binds its original startup on retry without a second launch", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9, {
      meanwhile: () => {
        w.issue().metadata.external = "keep this concurrent annotation";
      },
    });
    const first = w.request("r1", { branch: "fix" });
    expect(yield* w.dispatch(first)).toMatchObject({ status: "started", creation: { desk: "t9" } });
    expect(w.issue().metadata.external).toBe("keep this concurrent annotation");
    expect(yield* w.dispatch(first)).toMatchObject({ status: "queued", owner: { session: "s1" } });
    yield* w.dispatch(first);
    expect(w.spawns).toHaveLength(1);
    expect(w.followUps()).toHaveLength(1);
  }),
);

it.effect(
  "a retry of the creation, once its desk is restored onto its session with a new pid, queues there and saves that pid",
  () =>
    Effect.gen(function* () {
      w.partialLaunch();
      w.owner("t9", "s1");
      const t9 = w.terminals.get("t9")!;
      w.terminals.delete("t9");
      w.spawn = w.startsT9(t9);
      const first = w.request("r1", { branch: "fix" });
      yield* w.dispatch(first);
      // A follow-up binds the owner before the creation's own message is queued.
      yield* w.dispatch(w.request("r2"));
      w.restore();
      expect(yield* w.dispatch(first)).toMatchObject({ status: "queued", retry: true, owner: { pid: w.pid } });
      expect(w.task()?.owner).toMatchObject({ pid: w.pid, start_ticks: w.ticks() });
    }),
);

it.effect("a competing exact-session process is ambiguous even without a coding role label", () =>
  Effect.gen(function* () {
    w.claim(w.startPi(), ["s1"]);
    expect(yield* w.refused(w.request())).toContain("exact-session process claims");
    expect(w.hcWrites()).toEqual([]);
  }),
);

// ProcessesLinux reads /proc/<pid>/exe as "<path> (deleted)" once an upgrade
// removed the binary; the World's processes give the name it reads.
it.effect("an exe link whose binary an upgrade removed still names that program", () =>
  Effect.gen(function* () {
    const processes = yield* Processes;
    expect(yield* processes.exe(42)).toBe("/home/u/.local/bin/pi");
  }).pipe(
    Effect.provide(
      ProcessesLinux.pipe(
        Layer.provide(FileSystem.layerNoop({ readLink: () => Effect.succeed("/home/u/.local/bin/pi (deleted)") })),
      ),
    ),
  ),
);

it.effect("a desk whose Pi binary was upgraded away under it still takes a follow-up after the person spoke", () =>
  Effect.gen(function* () {
    appendFileSync(
      join(w.sessions, "s1.jsonl"),
      JSON.stringify({ type: "message", message: { role: "user", content: "LGTM" } }) + "\n",
    );
    w.processes.get(w.pid)!.exe = join(w.dir, "removed/pi");
    expect(yield* w.dispatch(w.request())).toMatchObject({
      status: "queued",
      owner: { desk: "t9", pid: w.pid },
    });
  }),
);

it.effect("a competing session writer whose Pi binary was upgraded away is still ambiguous", () =>
  Effect.gen(function* () {
    w.claim(w.startPi(w.fix, join(w.dir, "old/pi")), ["s1"]);
    expect(yield* w.refused(w.request())).toContain("exact-session process claims");
  }),
);

it.effect("dispatch adopts a gone desk's checkout by itself, in a new session, and says so", () =>
  Effect.gen(function* () {
    w.orphan();
    w.term({ address: "t178", cwd: w.fix, state: "live", labels: { "bercail.role": "agent", "bercail.space": "sp1" } });
    // An occupied checkout is not adoptable.
    expect(yield* w.refused(w.request())).toContain("live desk t178");
    w.terminals.delete("t178");
    const out = yield* w.dispatch(w.request());
    expect(out).toMatchObject({
      status: "started",
      creation: { desk: "t10", session: "s2" },
      adopted: { from: [{ desk: "t9" }], staged: 0 },
    });
    expect(out.warning).toMatch(/^Adopted: desk t9 is gone, so desk t10 starts a new session/);
    expect(out.warning).toContain("Tell the person");
    expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch fix .*--adopt-reason desk t9 is gone$/)]);
    expect(w.task()?.adoptions[0]).toMatchObject({
      reason: "desk t9 is gone",
      request: "r1",
      branch: "fix",
      from: [{ desk: "t9" }],
    });
    // Its retry queues the message, and says again what was adopted.
    const retry = yield* w.dispatch(w.request());
    expect(retry).toMatchObject({ status: "queued", owner: { desk: "t10", session: "s2" } });
    expect(retry.warning).toMatch(/^Adopted: desk t9 is gone/);
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({ status: "queued", owner: { desk: "t10" } });
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a recorded desk still live without its labels, or a spawn that started no desk, is not adopted", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.orphan();
    w.term({ ...t9, labels: without(t9.labels!, "bercail.role") });
    expect(yield* w.refused(w.request())).toContain("recorded desk t9 is still live");
    w.terminals.delete("t9");
    // handoff-spawn logs a partial creation too: no desk, ok false.
    const failed = { ok: false, agent_started: false, path: w.fix, branch: "fix", issue: "app-1", target: "pr:12" };
    w.handoffs([{ ...failed, space: "", desk: "" }]);
    expect(yield* w.refused(w.request())).toContain("original owner missing/stale");
    // A failed spawn may log the desk it found in the space without starting it.
    w.handoffs([{ ...failed, space: "sp1", desk: "t9" }]);
    expect(yield* w.refused(w.request())).toContain("original owner missing/stale");
    expect(w.spawns).toEqual([]);
  }),
);

it.effect("an adoption names the staged change the person has not reviewed, and leaves it staged", () =>
  Effect.gen(function* () {
    w.orphan();
    writeFileSync(join(w.fix, "draft.txt"), "draft\n");
    w.git(w.fix, "add", "draft.txt");
    const out = yield* w.dispatch(w.request());
    expect(out.adopted.staged).toBe(1);
    expect(out.warning).toContain("It holds 1 staged file the person has not reviewed");
    expect(w.task()?.adoptions[0].staged).toBe(1);
    expect(w.git(w.fix, "diff", "--cached", "--name-only")).toBe("draft.txt");
  }),
);

it.effect("an adoption names the gone desk's recorded session file, for the new desk to read first", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.orphan();
    yield* w.dispatch(w.request("r2"));
    expect(w.spawnLines()).toEqual([
      expect.stringContaining(`--adopt-session ${join(w.sessions, "s1.jsonl")} --adopt-reason desk t9 is gone`),
    ]);
  }),
);

it.effect("an adoption names no session file when the record has none", () =>
  Effect.gen(function* () {
    w.orphan();
    yield* w.dispatch(w.request());
    expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch fix (?!.*--adopt-session).*--adopt-reason/)]);
  }),
);

it.effect("an adoptReason, when Shep has one, is the reason recorded", () =>
  Effect.gen(function* () {
    const reason = "desk t9 exited; Simon asked to update the PR";
    w.orphan();
    expect((yield* w.dispatch(w.adopt())).adopted.reason).toBe(reason);
    expect(w.spawns[0].slice(-2)).toEqual(["--adopt-reason", reason]);
    expect(w.task()?.adoptions[0].reason).toBe(reason);
  }),
);

it.effect("--wait-ready returns once the new desk's Pi claims its session, with the message queued there", () =>
  Effect.gen(function* () {
    w.orphan();
    // The new desk's Pi writes its record a moment after the spawn returns.
    const record = readFileSync(w.deskRecord("t10"), "utf8");
    rmSync(w.deskRecord("t10"));
    w.onSleep = () => {
      if (w.sleeps === 2 && w.task()?.creation.status === "started") {
        writeFileSync(w.deskRecord("t10"), record);
      }
    };
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(w.sleeps).toBe(2);
    expect(out).toMatchObject({
      status: "queued",
      ready: true,
      owner: { desk: "t10", session: "s2" },
      creation: { desk: "t10" },
      adopted: { from: [{ desk: "t9" }] },
    });
    expect(out).not.toHaveProperty("retry");
    expect(w.queuedIds("t10")).toEqual(["r1"]);
    // Its answer was lost: the retry finds the queued message and says again what was adopted.
    const retry = yield* w.dispatch(w.request(), { waitReady: true });
    expect(retry).toMatchObject({ status: "queued", retry: true, owner: { desk: "t10" } });
    expect(retry.warning).toMatch(/^Adopted: desk t9 is gone/);
    expect(w.queuedIds("t10")).toEqual(["r1"]);
    expect(w.spawns).toHaveLength(1);
  }),
);

// Desk t9 is gone, and a spawn starts t10, whose Pi has a record and a claim but
// no session file yet: Pi creates it once it takes the first prompt. Gives that
// file's path and text.
const startsSlowly = () => {
  w.orphan();
  const file = join(w.sessions, "s2.jsonl");
  const text = readFileSync(file, "utf8");
  rmSync(file);
  return { file, text };
};

it.effect("--wait-ready waits for the session file Pi writes after its claim, then queues the message once", () =>
  Effect.gen(function* () {
    const { file, text } = startsSlowly();
    // Pi opens the file, then writes its header: an empty one is not ready either.
    w.onSleep = () => {
      if (w.sleeps === 2) {
        writeFileSync(file, "");
      } else if (w.sleeps === 4) {
        writeFileSync(file, text);
      }
    };
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(out).toMatchObject({ status: "queued", ready: true, owner: { desk: "t10", session_file: file } });
    expect(w.sleeps).toBe(4);
    expect(w.queuedIds("t10")).toEqual(["r1"]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a retry while the new desk's Pi has no session file yet says it is starting, and queues once it has", () =>
  Effect.gen(function* () {
    const { file, text } = startsSlowly();
    yield* w.dispatch(w.request());
    const early = yield* w.dispatch(w.request());
    expect(early).toMatchObject({ status: "started", ready: false, retry: true, creation: { desk: "t10" } });
    expect(early.next).toBe(
      "desk t10's Pi is still starting, and nothing was queued; retry this requestId once it is up (--wait-ready waits for it)",
    );
    expect(w.followUps("t10")).toEqual([]);
    // That retry, with --wait-ready, waits as the first dispatch does.
    w.onSleep = () => writeFileSync(file, text);
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(out).toMatchObject({ status: "queued", ready: true, owner: { desk: "t10" } });
    expect(out).not.toHaveProperty("next");
    expect(w.queuedIds("t10")).toEqual(["r1"]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a retry before the new desk's Pi filled in its record says it is starting", () =>
  Effect.gen(function* () {
    startsSlowly();
    // The desk wrapper's record, before Pi runs: no start time, follow-up mark or session file.
    w.edit(w.deskRecord("t10"), (r) => ["start_ticks", "follow_up", "session_file"].reduce(without, r));
    yield* w.dispatch(w.request());
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "started", ready: false });
    rmSync(w.deskRecord("t10"));
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "started", ready: false });
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a starting desk whose Pi died, or that a second desk doubles, is refused by name", () =>
  Effect.gen(function* () {
    startsSlowly();
    const pid = w.read(w.deskRecord("t10")).pid;
    w.processes.get(pid)!.ticks = "reused";
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(out).toMatchObject({ status: "started", ready: false });
    expect(out.next).toBe("the message was not queued: stale process for t10");
    expect(yield* w.refused(w.request())).toBe("stale process for t10");
    w.owner("t11", "s3");
    expect(yield* w.refused(w.request())).toContain("ambiguous owners t10, t11");
    expect(w.followUps()).toEqual([]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a new desk's session file still missing after five minutes is refused", () =>
  Effect.gen(function* () {
    const { file } = startsSlowly();
    yield* w.dispatch(w.request());
    w.now += 5 * 60_000;
    expect(yield* w.refused(w.request())).toBe(`ENOENT: no such file or directory, open '${file}'`);
    expect(w.followUps("t10")).toEqual([]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a new desk that took a message ran: its missing session file is refused at once", () =>
  Effect.gen(function* () {
    const { file, text } = startsSlowly();
    yield* w.dispatch(w.request());
    writeFileSync(file, text);
    yield* w.dispatch(w.request("r2"));
    rmSync(file);
    expect(yield* w.refused(w.request())).toBe(`ENOENT: no such file or directory, open '${file}'`);
    expect(w.queuedIds("t10")).toEqual(["r2"]);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("--wait-ready keeps the adoption's answer when the new desk cannot take the message", () =>
  Effect.gen(function* () {
    w.orphan();
    w.edit(w.deskRecord("t10"), (r) => ({ ...r, start_ticks: "stale" }));
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(out).toMatchObject({
      status: "started",
      ready: false,
      creation: { desk: "t10" },
      adopted: { from: [{ desk: "t9" }] },
    });
    expect(out.warning).toMatch(/^Adopted:/);
    expect(out.next).toContain("not queued: stale process for t10");
    expect(w.followUps("t10")).toEqual([]);
  }),
);

it.effect("--wait-ready gives up after a minute with the desk started and how to finish", () =>
  Effect.gen(function* () {
    w.orphan();
    rmSync(w.deskRecord("t10"));
    const start = w.now;
    const out = yield* w.dispatch(w.request(), { waitReady: true });
    expect(w.now - start).toBe(60_000);
    expect(out).toMatchObject({ status: "started", ready: false });
    expect(out.next).toContain("retry this requestId once it is up");
    expect(w.followUps("t10")).toEqual([]);
  }),
);

it.effect("adoption still refuses a live, stale, ambiguous or unbound owner", () =>
  Effect.gen(function* () {
    expect(yield* w.refused(w.adopt())).toContain("live original owner t9");
    w.owner("t8", "s2");
    expect(yield* w.refused(w.adopt())).toContain("ambiguous");
    w.terminals.delete("t8");
    w.edit(w.deskRecord("t9"), (r) => ({ ...r, start_ticks: "stale" }));
    expect(yield* w.refused(w.adopt())).toContain("stale");
    w.orphan();
    w.pr.headRefName = "other";
    expect(yield* w.refused(w.adopt())).toContain("not bound");
    w.pr.headRefName = "fix";
    expect(yield* w.refused(w.adopt("r1", { adoptReason: " " }))).toContain("adoptReason");
    expect(w.spawns).toEqual([]);
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("an adopting desk inherits no earlier follow-up from the gone owner", () =>
  Effect.gen(function* () {
    yield* w.dispatch(w.request());
    w.orphan();
    expect((yield* w.dispatch(w.adopt("r2"))).status).toBe("started");
    yield* w.dispatch(w.adopt("r2"));
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { desk: "t9" }, retry: true });
    expect(w.queuedIds("t10")).toEqual(["r2"]);
  }),
);

it.effect("after adopting a task dispatch created, follow-ups go to the adopting desk", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    yield* w.dispatch(w.request("r0", { branch: "fix" }));
    yield* w.dispatch(w.request("r0", { branch: "fix" }));
    w.orphan();
    yield* w.dispatch(w.adopt());
    yield* w.dispatch(w.adopt());
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({
      status: "queued",
      owner: { desk: "t10", session: "s2" },
    });
  }),
);

it.effect("adoption needs a recorded owner and never takes the main checkout", () =>
  Effect.gen(function* () {
    w.orphan();
    w.handoffs();
    expect(yield* w.refused(w.adopt("r1", { branch: "fix" }))).toContain("nothing recorded");
    const main = w.git(w.repo, "branch", "--show-current");
    w.handoffs([{ path: w.repo, branch: main, issue: "app-1", desk: "t9", target: "pr:12" }]);
    w.pr.headRefName = main;
    expect(yield* w.refused(w.adopt())).toContain("main checkout");
    expect(w.spawns).toEqual([]);
    expect(w.task()).toBeUndefined();
  }),
);

it.effect("adoption keeps the UNKNOWN refusal after an uncertain creation", () =>
  Effect.gen(function* () {
    w.partialLaunch();
    yield* w.refused(w.request("r1", { branch: "fix" }));
    w.handoffs([{ ok: false, path: w.fix, branch: "fix", issue: "app-1", target: "pr:12" }]);
    expect(yield* w.refused(w.adopt("r2"))).toContain("UNKNOWN");
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("a retry of the creation an adoption replaced is refused, and never reaches the adopting desk", () =>
  Effect.gen(function* () {
    const t9 = w.terminals.get("t9")!;
    w.partialLaunch();
    w.spawn = w.startsT9(t9);
    // r0's answer is lost before its retry queues anything.
    yield* w.dispatch(w.request("r0", { branch: "fix" }));
    w.orphan();
    yield* w.dispatch(w.adopt());
    yield* w.dispatch(w.adopt());
    expect(yield* w.refused(w.request("r0", { branch: "fix" }))).toContain("request r0 is retired");
    expect(w.queuedIds("t10")).not.toContain("r0");
  }),
);

// The record as v0.17 saved it, with request id at status.
const v017Record = (id: string, status: string) =>
  w.setTask({
    v: 1,
    repo: w.repo,
    target: "pr:12",
    owner: null,
    branch: "fix",
    requests: [
      {
        id,
        sequence: 0,
        payload: "hashed the v0.17 way",
        outcome: "publish",
        stage: "autopilot",
        message: "Amend with gt m -a and publish the new head",
        status,
        next: "Retry this requestId",
      },
    ],
  });

it.effect("a v0.17 UNKNOWN creation still stops an adoption", () =>
  Effect.gen(function* () {
    w.orphan();
    v017Record("lost-spawn", "unknown");
    expect(yield* w.refused(w.adopt())).toContain("creation outcome UNKNOWN");
    expect(w.spawns).toEqual([]);
  }),
);

// What dispatch saved of creation id, turned back into v0.17's ledger.
const asV017 = (id: string) => {
  w.setTask({
    ...without(w.task()!, "creation"),
    v: 1,
    requests: [
      {
        id,
        sequence: 0,
        payload: "hashed the v0.17 way",
        outcome: "stage",
        stage: "bstack",
        message: "Amend with gt m -a and publish the new head",
        status: "unknown",
        next: "Retry this requestId",
      },
    ],
  });
};

it.effect("a v0.17 UNKNOWN creation is finished by a retry of its id, as its next says", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    yield* w.refused(w.create("lost-spawn"));
    asV017("lost-spawn");
    expect(yield* w.dispatch(w.create("lost-spawn"))).toMatchObject({
      retry: true,
      status: "started",
      creation: { desk: "t21" },
    });
    expect(w.task()?.creation.id).toBe("lost-spawn");
    expect(w.task()).not.toHaveProperty("requests");
  }),
);

it.effect("a stray file among the desks' follow-up folders does not stop dispatch", () =>
  Effect.gen(function* () {
    mkdirSync(join(w.state, "desk-follow-ups"));
    writeFileSync(join(w.state, "desk-follow-ups/.DS_Store"), "");
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { desk: "t9" } });
  }),
);

// As v0.17 left an adoption: r0 started t9 and was never queued, with r0Fields;
// r1 adopted the checkout on t10, which is up, as its handoff line says.
const v017Adoption = (r0Fields: Record<string, string>) => {
  const t10 = w.orphan();
  const creation = (desk: string, session: string) => ({ desk, session, space: "sp1", path: w.fix });
  w.setTask({
    v: 1,
    repo: w.repo,
    target: "pr:12",
    owner: null,
    branch: "fix",
    requests: [
      {
        id: "r0",
        sequence: 0,
        payload: "v0.17",
        outcome: "stage",
        stage: "autopilot",
        message: "Amend with gt m -a and publish the new head",
        status: "blocked",
        ...r0Fields,
        creation: creation("t9", "s1"),
      },
      {
        id: "r1",
        sequence: 1,
        payload: "v0.17",
        outcome: "stage",
        stage: "autopilot",
        message: "Adopt",
        status: "awaiting-session",
        creation: creation("t10", "s2"),
      },
    ],
    adoptions: [
      {
        request: "r1",
        reason: "desk t9 exited",
        at: "2026-11-18T00:00:00Z",
        path: w.fix,
        branch: "fix",
        from: [{ desk: "t9", session: "s1", space: "sp1" }],
      },
    ],
  });
  w.term(t10);
  w.logHandoff({ ...w.readHandoffs()[0], desk: "t10", session: "s2", adoptReason: "desk t9 exited" });
};

it.effect("after a v0.17 adoption, the creation it blocked stays retired, also once the record is saved again", () =>
  Effect.gen(function* () {
    v017Adoption({
      reason:
        "original owner gone; its checkout was adopted by request r1, so this request did not move to the new session",
    });
    expect(yield* w.refused(w.request("r0"))).toContain("request r0 is retired");
    expect(yield* w.dispatch(w.request("r2"))).toMatchObject({ status: "queued", owner: { desk: "t10" } });
    expect(w.task()?.retired).toEqual(["r0"]);
    expect(w.task()).not.toHaveProperty("requests");
    // After the save.
    expect(yield* w.refused(w.request("r0"))).toContain("request r0 is retired");
    expect(w.queuedIds("t10")).toEqual(["r2"]);
  }),
);

it.effect("a retry of v0.17 work matches on its message and stage, since its payload was hashed another way", () =>
  Effect.gen(function* () {
    // A v0.17 follow-up file for r1: the same hash in its name, a payload of the old kind.
    yield* w.dispatch(w.request());
    const [file] = w.followUps();
    w.edit(file, (f) => ({ ...f, v: 1, request: { ...f.request, payload: "v0.17", outcome: "publish" } }));
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", retry: true, owner: { desk: "t9" } });
    expect(yield* w.refused(w.request("r1", { message: "something else" }))).toContain("payload changed");
    // A v0.17 creation that started: a changed message is not its retry either.
    v017Record("r5", "awaiting-session");
    expect(yield* w.refused(w.request("r5", { message: "something else" }))).toContain("payload changed");
    expect(w.followUps()).toHaveLength(1);
  }),
);

it.effect("a v0.17 creation blocked by hand before an adoption is not sent to the adopting desk", () =>
  Effect.gen(function* () {
    // task block left its own reason on r0, so the v0.17 adoption skipped it.
    v017Adoption({ reason: "do not run without the original backend", next: "await direction" });
    expect(yield* w.refused(w.request("r0"))).toContain("request r0 is retired");
    expect(w.followUps("t10")).toEqual([]);
  }),
);

it.effect(
  "a follow-up saved for its owner but not yet queued is retired by an adoption, and a plain retry queues it",
  () =>
    Effect.gen(function* () {
      const dir = join(w.state, "desk-follow-ups");
      mkdirSync(dir);
      // A file where t9's folder goes: the write fails after the save.
      writeFileSync(join(dir, "t9"), "");
      yield* w.refused(w.request("half"));
      expect(w.issue()).toMatchObject({
        status: "in_progress",
        metadata: { bercail_task: { owner: { session: "s1" } } },
      });
      rmSync(join(dir, "t9"));
      expect(yield* w.refused(w.request("half", { message: "different work, same id" }))).toContain("payload changed");
      expect(existsSync(join(dir, "t9"))).toBe(false);
      // A new id is not a retry of pending work, and the same desk takes the retry.
      expect(yield* w.dispatch(w.request("constructor"))).toMatchObject({ status: "queued", owner: { desk: "t9" } });
      expect(yield* w.dispatch(w.request("half"))).toMatchObject({ status: "queued", owner: { desk: "t9" } });
      // Again for another follow-up, then t9 is gone and t10 adopts its checkout.
      renameSync(join(dir, "t9"), join(w.dir, "t9-queue"));
      writeFileSync(join(dir, "t9"), "");
      yield* w.refused(w.request("lost"));
      rmSync(join(dir, "t9"));
      renameSync(join(w.dir, "t9-queue"), join(dir, "t9"));
      w.orphan();
      yield* w.dispatch(w.adopt());
      expect(yield* w.refused(w.request("lost"))).toContain("request lost is retired");
      expect(w.queuedIds("t10")).not.toContain("lost");
    }),
);

it.effect("an issue closed while a follow-up is queued stays closed", () =>
  Effect.gen(function* () {
    let closed = false;
    // Someone closes the issue once a follow-up is queued.
    w.beforeUpdate = (issue) => {
      if (!closed && w.followUps().length) {
        issue.status = "closed";
        closed = true;
      }
    };
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "queued", owner: { desk: "t9" } });
    expect(closed).toBe(true);
    expect(w.issue().status).toBe("closed");
    expect(w.task()).not.toHaveProperty("pending");
    expect(w.calls.filter((c) => c.startsWith("bd update") && c.includes("--status in_progress"))).toHaveLength(1);
  }),
);

it.effect("a follow-up dispatched later goes after the earlier one, even when the clock went back", () =>
  Effect.gen(function* () {
    w.now = 1795114321000;
    yield* w.dispatch(w.request("earlier"));
    w.now = 1795114320000;
    yield* w.dispatch(w.request("later"));
    // The desk takes its files in name order.
    expect(w.queuedIds("t9")).toEqual(["earlier", "later"]);
  }),
);

it.effect("a task whose checkout bercail cleanup retired gets a new desk on a new branch", () =>
  Effect.gen(function* () {
    w.spawn = w.spawnNew();
    yield* w.dispatch(w.job());
    w.retireFix();
    expect(yield* w.dispatch(w.job("r2", { branch: "next" }))).toMatchObject({
      status: "started",
      creation: { desk: "t10", path: `${w.repo}.next` },
    });
    // A new branch is cut.
    expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch next /)]);
    expect(w.spawns[0]).not.toContain("--existing-branch");
    expect(w.task()).toMatchObject({ owner: null, branch: "next", creation: { id: "r2" } });
  }),
);

it.effect(
  "a task whose checkout bercail cleanup retired starts again on its kept branch, and follow-ups reach only the new desk",
  () =>
    Effect.gen(function* () {
      w.spawn = w.spawnNew();
      yield* w.dispatch(w.job());
      w.retireFix();
      expect(yield* w.dispatch(w.job("r2"))).toMatchObject({
        status: "started",
        creation: { desk: "t10", branch: "fix" },
      });
      // The kept branch, as it is.
      expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch fix .*--existing-branch/)]);
      // The new desk's Pi comes up in the new checkout, at the old one's path.
      w.pid = w.startPi();
      w.owner("t10", "s2");
      expect(yield* w.dispatch(w.job("r2"))).toMatchObject({
        status: "queued",
        owner: { desk: "t10", session: "s2" },
      });
      expect(yield* w.dispatch(w.job("r3"))).toMatchObject({ status: "queued", owner: { desk: "t10" } });
      expect(w.queuedIds("t9")).toEqual(["r1"]);
      expect(w.queuedIds("t10")).toEqual(["r2", "r3"]);
      expect(w.spawns).toHaveLength(1);
    }),
);

it.effect("a checkout gone some other way still refuses, and the refusal names the command that retires it", () =>
  Effect.gen(function* () {
    w.spawn = w.spawnNew();
    w.handoffs(w.readHandoffs().map((l) => ({ ...l, at: "2026-11-20T10:00:00Z" })));
    yield* w.dispatch(w.job());
    w.processes.delete(w.pid);
    w.terminals.delete("t9");
    rmSync(w.fix, { recursive: true, force: true });
    w.git(w.repo, "worktree", "prune");
    const out = yield* w.refused(w.job("r2"));
    expect(out).toContain(`the checkout ${w.fix} of desk t9 is gone, and bercail cleanup did not retire it`);
    expect(out).toContain(
      `run it alone (the guard asks the person on a Decisions card, or runs it where the repo's shep_may_run lists cleanup): bercail cleanup --gone '${w.fix}'`,
    );
    // A retirement of that path before t9's handoff is of an earlier checkout,
    // and one in the same second cannot say which came first.
    const retired = join(w.state, "retired.jsonl");
    for (const at of ["2026-11-19T10:00:00Z", "2026-11-20T10:00:00Z"]) {
      rmSync(retired, { force: true });
      w.retire(w.fix, at);
      expect(yield* w.refused(w.job("r2"))).toContain("bercail cleanup did not retire it");
    }
    appendFileSync(retired, '{"path":\n');
    expect(yield* w.refused(w.job("r2"))).toContain(`malformed line in ${retired}`);
    writeFileSync(retired, readFileSync(retired, "utf8").replace(/\{"path":\n$/, ""));
    expect(w.spawns).toEqual([]);
    // Use the actual recovery record. Subsecond precision would sort before Z in the same second.
    yield* TestClock.setTime(w.now + 987);
    yield* cli(["cleanup", "run", "--", "off", "", "", "", "", "--gone", w.fix], null);
    const last = JSON.parse(readFileSync(retired, "utf8").trimEnd().split("\n").at(-1)!);
    expect(last).toEqual({ v: 1, at: w.iso(), path: w.fix, repo: "", branch: "fix", gone: true });
    expect(yield* w.dispatch(w.job("r2"))).toMatchObject({ status: "started", creation: { desk: "t10" } });
  }),
);

it.effect("a retry of a creation after cleanup that left no desk checks out the kept branch again", () =>
  Effect.gen(function* () {
    const spawnNew = w.spawnNew();
    w.spawn = spawnNew;
    yield* w.dispatch(w.job());
    w.retireFix();
    w.spawn = () => ({ exitCode: 1 });
    yield* w.refused(w.job("r2"));
    expect(w.task()?.creation).toMatchObject({ id: "r2", status: "unknown" });
    w.spawn = spawnNew;
    expect(yield* w.dispatch(w.job("r2"))).toMatchObject({
      status: "started",
      creation: { desk: "t10", branch: "fix" },
    });
    expect(w.spawnLines().filter((l) => /^--branch fix .*--existing-branch/.test(l))).toHaveLength(2);
  }),
);

it.effect("a job with no task record whose checkout cleanup retired starts again on the branch its handoff names", () =>
  Effect.gen(function* () {
    w.spawn = w.spawnNew();
    w.retireFix();
    expect(yield* w.dispatch(w.job())).toMatchObject({ status: "started", creation: { branch: "fix" } });
    expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch fix .*--existing-branch/)]);
  }),
);

it.effect("a follow-up saved for a desk cleanup retired is not sent again as the new desk's first request", () =>
  Effect.gen(function* () {
    const dir = join(w.state, "desk-follow-ups");
    w.spawn = w.spawnNew();
    mkdirSync(dir);
    // A file where t9's folder goes: the write fails after the save.
    writeFileSync(join(dir, "t9"), "");
    yield* w.refused(w.job("half"));
    rmSync(join(dir, "t9"));
    w.retireFix();
    expect(yield* w.refused(w.job("half"))).toContain("request half was for desk t9, gone with its retired checkout");
    expect(w.spawns).toEqual([]);
    expect(yield* w.dispatch(w.job("r2"))).toMatchObject({ status: "started", creation: { desk: "t10" } });
    expect(w.task()).toMatchObject({ creation: { id: "r2" } });
    expect(w.task()?.retired).toContain("half");
    expect(w.task()).not.toHaveProperty("pending");
  }),
);

it.effect("--dry-run names the live owner a follow-up would reach, and queues and records nothing", () =>
  Effect.gen(function* () {
    const before = w.snapshot();
    const out = yield* w.dispatch(w.request(), { dryRun: true });
    expect(out).toMatchObject({
      dry_run: true,
      status: "would-queue",
      owner: { desk: "t9", session: "s1" },
      authority: false,
    });
    expect(out).not.toHaveProperty("path");
    expect(w.snapshot()).toBe(before);
    expect(w.calls.filter((c) => c.startsWith("bd update"))).toEqual([]);
    expect(existsSync(join(w.repo, ".git/bercail-task.lock"))).toBe(false);
  }),
);

it.effect("--dry-run says which desk, branch and adoption a real run would start, and starts none", () =>
  Effect.gen(function* () {
    w.orphan();
    writeFileSync(join(w.fix, "draft.txt"), "draft\n");
    w.git(w.fix, "add", "draft.txt");
    const before = w.snapshot();
    const out = yield* w.dispatch(w.request(), { dryRun: true });
    expect(out).toMatchObject({
      dry_run: true,
      status: "would-start",
      branch: "fix",
      adopted: { from: [{ desk: "t9" }], staged: 1 },
    });
    expect(out.spawn).toContain("--adopt-reason");
    expect(out.warning).toMatch(/^Adopted: desk t9 is gone/);
    expect(w.snapshot()).toBe(before);
    expect(w.spawns).toEqual([]);
    expect(w.calls.filter((c) => c.startsWith("bd update"))).toEqual([]);
    expect(yield* w.dispatch(w.request())).toMatchObject({ status: "started", creation: { desk: "t10" } });
  }),
);

it.effect(
  "--dry-run of a first desk gives the handoff-spawn argv, and of an UNKNOWN creation's retry finishes nothing",
  () =>
    Effect.gen(function* () {
      w.slowLaunch();
      let before = w.snapshot();
      let out = yield* w.dispatch(w.create(), { dryRun: true });
      expect(out).toMatchObject({ dry_run: true, status: "would-start", branch: "fresh" });
      expect(out.spawn.slice(0, 4)).toEqual(["--branch", "fresh", "--stage", "bstack"]);
      expect(w.snapshot()).toBe(before);
      yield* w.refused(w.create());
      // A stat change git status would write back to the worktree's index.
      const hourAgo = new Date(Date.now() - 3_600_000);
      utimesSync(join(`${w.repo}.fresh`, "file.txt"), hourAgo, hourAgo);
      before = w.snapshot();
      out = yield* w.dispatch(w.create(), { dryRun: true });
      expect(out).toMatchObject({ dry_run: true, status: "would-start", retry: true });
      expect(out.spawn).toContain("--reuse-worktree");
      expect(w.snapshot()).toBe(before);
      expect(w.task()?.creation.status).toBe("unknown");
      expect(w.spawns).toHaveLength(1);
    }),
);

it.effect("--dry-run refuses what a real run refuses, with the same words", () =>
  Effect.gen(function* () {
    const lock = join(w.repo, ".git/bercail-task.lock");
    w.owner("t8", "s2");
    const before = w.snapshot();
    const dry = yield* w.refused(w.request(), { dryRun: true });
    expect(w.snapshot()).toBe(before);
    expect(dry).toContain("ambiguous owners t8, t9");
    expect(yield* w.refused(w.request())).toBe(dry);
    w.terminals.delete("t8");
    // Another dispatch's lock, and a dangling link where it goes: mkdir fails on both.
    for (const hold of [() => mkdirSync(lock), () => symlinkSync(join(w.dir, "nowhere"), lock)]) {
      hold();
      const held = yield* w.refused(w.request(), { dryRun: true });
      expect(held).toContain("dispatch lock held");
      expect(yield* w.refused(w.request())).toBe(held);
      // Neither run removed another dispatch's lock.
      expect(lstatSync(lock)).toBeTruthy();
      rmSync(lock, { recursive: true });
    }
    expect(w.followUps()).toEqual([]);
    expect(existsSync(join(w.state, "desk-follow-ups"))).toBe(false);
  }),
);

const ASTRA = "openai/gpt-6.2-astra";

it.effect("dispatch leaves an unpinned desk on its deployed lead and warns if it matches Shep", () =>
  Effect.gen(function* () {
    w.terminals.delete("t9");
    w.handoffs();
    w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
    const config = join(w.home, ".config/bercail");
    const profile = join(w.home, ".local/share/bercail/pi");
    mkdirSync(config, { recursive: true });
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(config, "config.toml"), '[shep]\nmodel = "private/shepherd#high"\n');
    const lead = (...args: string[]) => writeFileSync(join(profile, "lead.json"), JSON.stringify(["pi", ...args]));
    lead("--model", ASTRA);
    const dry = (fields: Json = {}) => w.dispatch(w.create("r1", "fresh", fields), { dryRun: true });
    const normal = yield* dry();
    expect(normal.spawn).not.toContain("--model");
    expect(normal.warning).toBeUndefined();

    lead("--model=private/shepherd:low");
    expect((yield* dry()).warning).toContain("private/shepherd");
    lead("-e", "guard.ts");
    expect((yield* dry()).warning).toContain("Pi's default");
    lead("--model", "private/shepherd:medium");
    expect((yield* dry({ model: ASTRA })).warning).toBeUndefined();
    w.memory = { free: 2 * 1024 ** 3, total: 16 * 1024 ** 3 };
    const preview = yield* dry();
    expect(preview.warning).toContain("No room:");
    expect(preview.warning).toMatch(/private\/shepherd.*Shep/);
    expect(yield* w.dispatch(w.create())).toMatchObject({ status: "started", warning: preview.warning });
    expect(w.spawns[0]).not.toContain("--model");
  }),
);

it.effect("an override matching Shep's default warns", () =>
  Effect.gen(function* () {
    w.terminals.delete("t9");
    w.handoffs();
    const dry = (model: string) => w.dispatch(w.create("r1", "fresh", { model }), { dryRun: true });
    const opus = "claude-bridge/claude-opus-5-5";
    expect((yield* dry(opus)).warning).toContain(opus);
    const newest = "claude-bridge/claude-opus-5-6";
    w.listing = `provider model context max-out thinking\n${[opus, newest].map((id) => `${id.replace("/", " ")} 1M 128K yes\n`).join("")}`;
    expect((yield* dry(newest)).warning).toContain(newest);
    expect((yield* dry(opus)).warning).toBeUndefined();
    // The catalog a role sees: no extension of the person's adds or hides a model.
    expect(w.calls.filter((c) => c.startsWith("pi ")).every((c) => c.startsWith("pi --offline -ne -e npm:"))).toBe(
      true,
    );
    // An unrelated lead (a different provider) needs no Pi catalog read.
    const piCalls = () => w.calls.filter((c) => c.startsWith("pi ")).length;
    const before = piCalls();
    expect((yield* dry("openai/gpt-6.3-astra")).warning).toBeUndefined();
    expect(piCalls(), "dispatch must not read Pi's catalog for an unrelated lead").toBe(before);
  }),
);

it.effect(
  "a first desk starts on the model dispatch names, the issue records it, and a retry of its UNKNOWN creation keeps it",
  () =>
    Effect.gen(function* () {
      w.slowLaunch();
      w.models = [ASTRA];
      const onModel = w.create("r1", "fresh", { model: ASTRA });
      const dry = yield* w.dispatch(onModel, { dryRun: true });
      expect(dry.status).toBe("would-start");
      expect(dry.spawn.join(" ")).toContain(`--model ${ASTRA}`);
      yield* w.refused(onModel);
      expect(w.task()?.creation).toMatchObject({ status: "unknown", model: ASTRA });
      // A retry without the model is other work.
      expect(yield* w.refused(w.create())).toContain("requestId payload changed");
      expect(yield* w.dispatch(onModel)).toMatchObject({ status: "started", retry: true });
      expect(
        w.spawnLines().filter((l) => l.startsWith("--branch fresh --stage bstack ") && l.includes(`--model ${ASTRA}`)),
      ).toHaveLength(2);
    }),
);

it.effect(
  "a model Pi does not list is refused before the creation is recorded, so the same id can name the right one",
  () =>
    Effect.gen(function* () {
      w.terminals.delete("t9");
      w.handoffs();
      w.spawn = w.spawnOk("t21", `${w.repo}.fresh`);
      w.models = [ASTRA];
      const astro = w.create("r1", "fresh", { model: "openai/gpt-6.2-astro" });
      const before = w.snapshot();
      const dry = yield* w.refused(astro, { dryRun: true });
      expect(w.snapshot()).toBe(before);
      const out = yield* w.refused(astro);
      expect(out).toContain("Pi has no model openai/gpt-6.2-astro.");
      expect(dry).toBe(out);
      expect(w.spawns).toEqual([]);
      expect(w.task()?.creation).toBeUndefined();
      expect(yield* w.dispatch(w.create("r1", "fresh", { model: ASTRA }))).toMatchObject({
        status: "started",
        creation: { desk: "t21" },
      });
      expect(w.spawnLines()).toEqual([expect.stringMatching(new RegExp(`^--branch fresh .*--model ${ASTRA}`))]);
    }),
);

it.effect("a retry of a v0.17 creation that adds a model is other work, since v0.17 had none", () =>
  Effect.gen(function* () {
    w.slowLaunch();
    yield* w.refused(w.create("lost-spawn"));
    asV017("lost-spawn");
    expect(yield* w.refused(w.create("lost-spawn", "fresh", { model: ASTRA }), { dryRun: true })).toContain(
      "requestId payload changed",
    );
  }),
);

it.effect("a follow-up to a live desk refuses a model and names bercail desk model, in a dry run too", () =>
  Effect.gen(function* () {
    const out = yield* w.refused(w.request("r1", { model: ASTRA }));
    expect(out).toContain(
      `desk t9 is live, and a follow-up runs on its model; switch it with bercail desk model t9 ${ASTRA}`,
    );
    expect(yield* w.refused(w.request("r1", { model: ASTRA }), { dryRun: true })).toBe(out);
    expect(existsSync(join(w.state, "desk-follow-ups"))).toBe(false);
    expect(w.calls.filter((c) => c.startsWith("bd update"))).toEqual([]);
    expect(yield* w.refused(w.request("r1", { model: "gpt-6.2-astra" }))).toContain(
      "model takes PROVIDER/MODEL[:thinking]",
    );
  }),
);

const STACK_REASON = "Simon: start on the fix while it waits for his LGTM";
// The issue app-2, open, with no task yet.
const childIssue = () => w.put({ id: "app-2", title: "Build on the login fix", status: "open", metadata: {} });
// A first desk for app-2 on branch login, stacked on `on` (task:app-1 by
// default, whose desk t9 is live in the fix checkout).
const child = (on: unknown = ["task:app-1"], fields: Json = {}): Json => ({
  repo: w.repo,
  issue: "app-2",
  target: "task:app-2",
  requestId: "c1",
  stage: "bstack",
  message: "Build on the fix",
  branch: "login",
  stackedOn: on,
  stackReason: STACK_REASON,
  ...fields,
});
const unstacked = (request: Json, fields: Json = {}): Json => ({
  ...without(without(request, "stackedOn"), "stackReason"),
  ...fields,
});

it.effect(
  "a beads desk stacks on another task's committed branch: its branch is cut from that head, and the issue records the parent",
  () =>
    Effect.gen(function* () {
      const login = `${w.repo}.login`;
      childIssue();
      w.spawn = w.spawnOk("t21", login);
      const head = w.commit(w.fix, "fix.txt");
      const out = yield* w.dispatch(child());
      expect(out).toMatchObject({ status: "started", creation: { desk: "t21" } });
      expect(out.stacked).toEqual({
        reason: STACK_REASON,
        parents: [{ task: "task:app-1", path: w.fix, branch: "fix", desk: "t9", head }],
      });
      expect(w.spawnLines()).toEqual([
        "--branch login --stage bstack --issue app-2 --target task:app-2 --clean --base fix",
      ]);
      // The new branch is on the parent's head.
      expect(w.git(login, "rev-parse", "HEAD")).toBe(head);
      expect(w.task("app-2")?.stack.parents[0]).toMatchObject({ task: "task:app-1", head });
      // Nothing of the parent's moved: its branch and index are as they were.
      expect(w.git(w.fix, "rev-parse", "HEAD")).toBe(head);
      expect(w.git(w.fix, "status", "--porcelain")).toBe("");
      // Once its desk is gone, the parent's checkout with the commit still serves.
      w.terminals.delete("t9");
      w.put({ id: "app-3", title: "Next", status: "open", metadata: {} });
      const dry = yield* w.dispatch(child(undefined, { issue: "app-3", target: "task:app-3", branch: "next" }), {
        dryRun: true,
      });
      expect(dry.status).toBe("would-start");
      expect(dry.stacked.parents[0].path).toBe(w.fix);
      expect(dry.stacked.parents[0]).not.toHaveProperty("desk");
      expect(dry.spawn.join(" ")).toContain("--base fix");
      // The child's desk goes too, after a commit of its own: adopting its checkout cuts nothing, and keeps the parent.
      w.terminals.delete("t21");
      w.commit(login, "child.txt");
      w.spawns.length = 0;
      const adopted = yield* w.dispatch(unstacked(child(), { requestId: "c2" }));
      expect(adopted).toMatchObject({ status: "started", adopted: { branch: "login" } });
      expect(w.spawnLines()).toEqual([expect.stringMatching(/^--branch login .*--adopt-reason/)]);
      expect(w.spawns[0]).not.toContain("--base");
      expect(w.task("app-2")?.stack.parents[0].head).toBe(head);
    }),
);

// The first spawn cuts login (from `from`, the main checkout's head by
// default), then fails before any desk; later ones start desk t21 there.
const cutsThenFails = (from?: string): Spawner => {
  const login = `${w.repo}.login`;
  const desk = w.spawnOk("t21", login);
  return (args) => {
    if (existsSync(login)) {
      return desk(args);
    }
    w.git(w.repo, "worktree", "add", "-qb", "login", login, ...(from ? [from] : []));
    return { exitCode: 1 };
  };
};

it.effect(
  "a retry of a stacked creation keeps the head its branch was cut at, though the parent moved on and staged again",
  () =>
    Effect.gen(function* () {
      childIssue();
      w.spawn = cutsThenFails("fix");
      const first = w.commit(w.fix, "fix.txt");
      yield* w.refused(child());
      w.commit(w.fix, "more.txt");
      writeFileSync(join(w.fix, "draft.txt"), "draft\n");
      w.git(w.fix, "add", "draft.txt");
      expect(yield* w.dispatch(child())).toMatchObject({ status: "started", retry: true });
      expect(w.spawnLines().at(-1)).toMatch(/^--branch login .*--reuse-worktree/);
      expect(w.task("app-2")?.stack.parents[0].head).toBe(first);
    }),
);

it.effect("a retry of a stacked creation does not finish in a checkout that lacks the parent's verified head", () =>
  Effect.gen(function* () {
    childIssue();
    w.spawn = cutsThenFails();
    w.commit(w.fix, "fix.txt");
    yield* w.refused(child());
    const out = yield* w.dispatch(child());
    expect(out.status).toBe("unknown");
    expect(out.next).toMatch(new RegExp(`^Not finished: ${w.repo}\\.login does not hold task:app-1's head`));
    expect(w.terminals.has("t21")).toBe(false);
  }),
);

// app-1 is a new job on branch fix, stacked on app-5, whose gone desk left its
// commit on branch par in repo.par. The first spawn cuts fix from the main
// checkout's head instead, as after a rewind of par, and ends partial, pinning
// session s1 in space sp1. t9's Pi is stopped; its checkout is gone. Later
// spawns run `finish`. Gives the request.
const stackedPartial = (finish: Spawner = () => ({ exitCode: 1 })) =>
  Effect.gen(function* () {
    const par = `${w.repo}.par`;
    w.processes.delete(w.pid);
    w.terminals.delete("t9");
    w.git(w.repo, "worktree", "remove", "--force", w.fix);
    w.git(w.repo, "branch", "-D", "-q", "fix");
    w.git(w.repo, "worktree", "add", "-qb", "par", par);
    w.commit(par, "par.txt");
    w.put({ id: "app-5", title: "Parent", status: "open", metadata: {} });
    w.handoffs([{ ok: true, agent_started: true, path: par, branch: "par", desk: "t50", issue: "app-5" }]);
    let first = true;
    w.spawn = (args) => {
      if (!first) {
        return finish(args);
      }
      first = false;
      w.git(w.repo, "worktree", "add", "-qb", "fix", w.fix);
      const line = {
        ok: false,
        agent_started: false,
        path: w.fix,
        branch: "fix",
        issue: "app-1",
        space: "sp1",
        session: "s1",
        target: "task:app-1",
      };
      return { stdout: w.logHandoff(line), exitCode: 1 };
    };
    const request = w.job("r1", {
      branch: "fix",
      stackedOn: ["task:app-5"],
      stackReason: "Simon: start on the parent",
    });
    yield* w.refused(request);
    expect(w.task()).toMatchObject({ creation: { status: "unknown" }, stack: { parents: [{ task: "task:app-5" }] } });
    return request;
  });

it.effect(
  "a partial stacked creation's late desk is bound, and told it is not stacked when its checkout lacks the parent's head",
  () =>
    Effect.gen(function* () {
      const request = yield* stackedPartial();
      w.pid = w.startPi();
      w.owner("t9", "s1");
      const out = yield* w.dispatch(request);
      expect(out).toMatchObject({ status: "queued", owner: { desk: "t9" }, retry: true });
      expect(out.warning).toMatch(/^Not stacked: fix was cut without task:app-5/);
      expect(w.task()?.owner.desk).toBe("t9");
      expect(w.task()).not.toHaveProperty("stack");
    }),
);

it.effect("a follow-up that reaches a partial stacked creation's late desk first settles its stack the same way", () =>
  Effect.gen(function* () {
    const request = yield* stackedPartial();
    w.pid = w.startPi();
    w.owner("t9", "s1");
    const out = yield* w.dispatch(unstacked(request, { requestId: "r2" }));
    expect(out).toMatchObject({ status: "queued", owner: { desk: "t9" } });
    expect(out.warning).toMatch(/^Not stacked: fix was cut without task:app-5/);
    expect(w.task()?.owner.desk).toBe("t9");
    expect(w.task()).not.toHaveProperty("stack");
  }),
);

it.effect("adopting a partial stacked creation's checkout that lacks the parent's head says it is not stacked", () =>
  Effect.gen(function* () {
    const request = yield* stackedPartial(() => {
      w.term({
        address: "t10",
        cwd: w.fix,
        state: "live",
        labels: { "bercail.role": "agent", "bercail.issue": "app-1", "bercail.space": "sp1" },
      });
      const line = {
        ok: true,
        agent_started: true,
        path: w.fix,
        branch: "fix",
        space: "sp1",
        desk: "t10",
        session: "s2",
        issue: "app-1",
        target: "task:app-1",
        adoptReason: "x",
      };
      return { stdout: w.logHandoff(line) };
    });
    const out = yield* w.dispatch(
      unstacked(request, { requestId: "r2", adoptReason: "the partial creation left its checkout" }),
    );
    expect(out).toMatchObject({ status: "started", creation: { desk: "t10" } });
    expect(out.warning).toMatch(/^Adopted: /);
    expect(out.warning).toContain("Not stacked: fix was cut without task:app-5");
    expect(w.spawns.at(-1)).toContain("--adopt-reason");
    expect(w.spawns.at(-1)).not.toContain("--base");
    expect(w.task()).not.toHaveProperty("stack");
  }),
);

it.effect(
  "a parent that commits during the spawn still holds the stack; one rewound off its verified head leaves the desk up, not stacked",
  () =>
    Effect.gen(function* () {
      childIssue();
      const login = w.spawnOk("t21", `${w.repo}.login`);
      w.spawn = (args) => {
        w.commit(w.fix, "late.txt", "late");
        return login(args);
      };
      let head = w.commit(w.fix, "fix.txt");
      const out = yield* w.dispatch(child());
      expect(out).toMatchObject({ status: "started", stacked: { parents: [{ head }] } });
      expect(out).not.toHaveProperty("warning");
      // The new branch holds the verified head.
      w.git(`${w.repo}.login`, "merge-base", "--is-ancestor", head, "HEAD");
      // A second child, whose spawn sees the parent rewound.
      w.put({ id: "app-3", title: "Next", status: "open", metadata: {} });
      const next = w.spawnOk("t22", `${w.repo}.next`);
      w.spawn = (args) => {
        w.git(w.fix, "reset", "-q", "--soft", w.git(w.repo, "rev-parse", "HEAD"));
        return next(args);
      };
      head = w.git(w.fix, "rev-parse", "HEAD");
      const rewound = yield* w.dispatch(child(undefined, { issue: "app-3", target: "task:app-3", branch: "next" }));
      expect(rewound).toMatchObject({ status: "started", creation: { desk: "t22" } });
      expect(rewound).not.toHaveProperty("stacked");
      expect(rewound.warning).toMatch(new RegExp(`^Not stacked: next was cut without task:app-1's head ${head}`));
      expect(w.task("app-3")?.creation.status).toBe("started");
      expect(w.task("app-3")).not.toHaveProperty("stack");
    }),
);

it.effect(
  "a beads stack is refused on a parent with nothing committed, with staged work, or with no desk, and names one task",
  () =>
    Effect.gen(function* () {
      childIssue();
      w.spawn = w.spawnOk("t21", `${w.repo}.login`);
      const refused = (on: unknown, words: string, fields: Json = {}) =>
        Effect.gen(function* () {
          expect(yield* w.refused(child(on, fields))).toContain(words);
        });
      const app1 = ["task:app-1"];
      yield* refused(
        app1,
        "cannot stack app-2 on task:app-1: fix has no commit the main checkout lacks: nothing to start on, so dispatch without stackedOn. No desk was started",
      );
      // Staged only, then committed with more staged: dispatch commits nothing of it.
      writeFileSync(join(w.fix, "draft.txt"), "draft\n");
      w.git(w.fix, "add", "draft.txt");
      yield* refused(
        app1,
        `cannot stack app-2 on task:app-1: ${w.fix} has 1 staged file not committed on fix, whose head the new branch starts from; commit them first (Shep's land, or a local commit), then dispatch again`,
      );
      w.commit(w.fix, "fix.txt");
      appendFileSync(join(w.fix, "draft.txt"), "more\n");
      w.git(w.fix, "add", "draft.txt");
      yield* refused(app1, `${w.fix} has 1 staged file not committed on fix`);
      w.git(w.fix, "commit", "-qm", "more");
      // A branch already cut takes no base: a PR's own head, in a dry run too.
      w.pr.headRefName = "login";
      yield* refused(
        app1,
        "stackedOn cuts a new branch from fix, and login is already cut (the head of pr:23); dispatch without stackedOn, or pass a new branch",
        { target: "pr:23" },
      );
      expect(yield* w.refused(child(app1, { target: "pr:23" }), { dryRun: true })).toContain(
        "login is already cut (the head of pr:23)",
      );
      w.pr.headRefName = "fix";
      // A branch that is here already.
      w.git(w.repo, "branch", "login");
      yield* refused(app1, "stackedOn cuts a new branch from fix, and login is already cut (a branch in this repo)");
      w.git(w.repo, "branch", "-D", "-q", "login");
      // A task no desk ever started.
      w.put({ id: "app-3", title: "Never dispatched", status: "open", metadata: {} });
      yield* refused(
        ["task:app-3"],
        "cannot stack app-2 on task:app-3: it has no live desk, and no record of one that started",
      );
      // One task, never itself, a trail or a bare id.
      for (const on of [["task:app-1", "task:app-3"], ["task:app-2"], ["trail:2"], ["app-1"]]) {
        yield* refused(on, "stackedOn and stackReason go together");
      }
      expect(w.spawns).toEqual([]);
      expect(w.calls.filter((c) => c.startsWith("bd update app-2"))).toEqual([]);
    }),
);
