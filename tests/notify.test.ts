// The desk follower (src/notify/): it reads `hc events` and writes each finish
// or block to Shep's inbox, with a current source projection beside it. hc and
// the Herdr app are stand-ins behind Proc that answer from each test's state;
// git is real, in a temp folder. The clock is Effect's TestClock: `follow`
// moves it a second before each line, so one desk's two finishes get two files.
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { Clock, ConfigProvider, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { eventText, type Agent } from "../src/notify/inbox.ts";
import { deskChanged, follow, run } from "../src/notify/follow.ts";
import { deskInfo, spaceInfo, type DeskInfo, type SpaceInfo } from "../src/notify/lookups.ts";
import { Proc, ProcError } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { isolateCli } from "./shell.ts";

const ROOT = join(import.meta.dirname, "..");
const posixOnly = it.skipIf(process.platform === "win32");

let dir = "";
let desk = "";
let state = "";
const shep = () => join(state, "bercail/shep");
const inbox = () => join(shep(), "inbox");
const sourceState = () => join(shep(), "source-state.json");

// What the stand-ins answer: hc by its argv, the Herdr app's `ls`, and the
// lines `hc events` streams. Every call is logged.
type Answer = { readonly stdout: string; readonly exitCode?: number } | undefined;
let hcAnswer: (args: ReadonlyArray<string>) => Answer = () => undefined;
let herdrSpaces: unknown = undefined;
let stream: ReadonlyArray<string> = [];
let calls: Array<string> = [];

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "notify-"));
  state = join(dir, "state");
  vi.stubEnv("XDG_STATE_HOME", state);
  // The follower's scratch and temp folders: elsewhere, as the desk checkout
  // below is in this run's own temp folder.
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", join(dir, "scratch"));
  vi.stubEnv("TMPDIR", join(dir, "tmp"));
  hcAnswer = () => undefined;
  herdrSpaces = undefined;
  stream = [];
  calls = [];
  // A checkout whose main worktree is named myapp, with a handoff record.
  git("init", "-q", join(dir, "myapp"));
  git("-C", join(dir, "myapp"), "commit", "-q", "--allow-empty", "-m", "init");
  desk = join(dir, "myapp.feat");
  git("-C", join(dir, "myapp"), "worktree", "add", "-q", "-b", "feat", desk);
  mkdirSync(join(state, "bercail"), { recursive: true });
  handoff({
    path: desk,
    branch: "feat",
    issue: "myapp-1",
    issue_title: "Fix the login",
    stage: "bstack",
    harness: "pi",
  });
  // Shep has started once: its inbox exists, so the follower writes to it.
  mkdirSync(inbox(), { recursive: true });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const handoff = (...records: ReadonlyArray<object>) =>
  writeFileSync(join(state, "bercail/handoffs.jsonl"), records.map((r) => `${JSON.stringify(r)}\n`).join(""));

// The host src/main.ts builds, reading this test's environment, with hc and the
// Herdr app as the stand-ins. Any other program but git is refused.
const host = () => {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  const fake = Layer.effect(
    Proc,
    Effect.gen(function* () {
      const real = yield* Proc;
      return Proc.of({
        run: (command, args, options) => {
          if (command === "git") {
            return real.run(command, args, options);
          }
          calls.push(`${command} ${args.join(" ")}`);
          const answer =
            command === "hc"
              ? hcAnswer(args)
              : command === "herdr-app" && herdrSpaces !== undefined
                ? { stdout: JSON.stringify({ spaces: herdrSpaces }) }
                : undefined;
          return answer === undefined
            ? Effect.fail(new ProcError({ command, cause: new Error("not found") }))
            : Effect.succeed({ exitCode: answer.exitCode ?? 0, stdout: answer.stdout, stderr: "" });
        },
        lines: (command, args) => {
          calls.push(`${command} ${args.join(" ")}`);
          return command === "hc" && args[0] === "events"
            ? Stream.fromIterable(stream)
            : Stream.fail(new ProcError({ command, cause: new Error("not found") }));
        },
      });
    }),
  );
  return fake.pipe(
    Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};

// One follower run over these hc lines, a second on the clock before each.
const following = (...lines: ReadonlyArray<string>) =>
  follow(Stream.fromIterable(lines).pipe(Stream.mapEffect((line) => Effect.as(TestClock.adjust("1 second"), line))));
// The same, all in one second.
const followingAtOnce = (...lines: ReadonlyArray<string>) => follow(Stream.fromIterable(lines));

const test = (name: string, body: () => Effect.Effect<void, unknown, unknown>) =>
  it.effect(name, () => body().pipe(Effect.provide(host())) as Effect.Effect<void>);

// Shep's inbox events, oldest first by when their file was written (a blocked
// event's id names its prompt, not a time).
type Event = {
  kind: string;
  event_id: string;
  text: string;
  agent: Record<string, unknown>;
  space: Record<string, unknown>;
  desk: Record<string, unknown> & { result: Record<string, unknown> | null };
};
const events = (): Array<Event> =>
  readdirSync(inbox())
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(inbox(), name))
    .sort((a, b) => Number(statSync(a, { bigint: true }).mtimeNs - statSync(b, { bigint: true }).mtimeNs))
    .map((file) => JSON.parse(readFileSync(file, "utf8")) as Event);
const kinds = () => events().map((e) => e.kind);
const clearInbox = () => {
  rmSync(inbox(), { recursive: true, force: true });
  mkdirSync(inbox());
};
type Source = {
  desks: Array<{ agent: Record<string, unknown>; space: Record<string, unknown>; desk: Record<string, unknown> }>;
};
const source = (): Source => JSON.parse(readFileSync(sourceState(), "utf8")) as Source;
const sourceStatus = () => source().desks[0]?.agent.status;

// One `hc events` line: every terminal, the desk t9 with STATUS, after TURN turns.
const event = (status: string, turn = 1, t9: (terminal: Record<string, unknown>) => object = (t) => t) =>
  JSON.stringify({
    seq: 1,
    terminals: [
      {
        address: "t5",
        state: "live",
        status: { state: "working", app: "pi" },
        labels: { "herdr.space": "sp1" },
        cwd: "/",
      },
      t9({
        address: "t9",
        state: "live",
        status: status === "" ? null : { state: status, app: "pi" },
        turn,
        labels: { "bercail.role": "agent", "bercail.space": "sp1" },
        cwd: desk,
        title: "Beads\tissue myapp-1",
      }),
    ],
  });
const missed = (line: string) =>
  JSON.stringify({ jsonrpc: "2.0", method: "missed", params: JSON.parse(line) as object });
const withLabels = (labels: object) => (t: Record<string, unknown>) => ({
  ...t,
  labels: { ...(t.labels as object), ...labels },
});

// What hc sends after its snapshot: an `event` per changed fact.
const statusEvent = (status: string, terminal = "t9", seq: number | null = null, msg = "Reading") =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "event",
    params: {
      seq,
      terminal,
      type: "status",
      data: {
        records: {},
        reported: true,
        status: status === "" ? null : { app: "pi", state: status, msg },
      },
    },
  });
const terminalEvent = (type: string, terminal = "t9") =>
  JSON.stringify({ method: "event", params: { terminal, type, data: {} } });
// hc's turn event, right after the status event that left working.
const turnEvent = (turn: number, state: string, terminal = "t9", seq: number | null = null) =>
  JSON.stringify({ jsonrpc: "2.0", method: "event", params: { seq, terminal, type: "turn", data: { state, turn } } });
const heartbeat = (seq: number) => JSON.stringify({ jsonrpc: "2.0", method: "heartbeat", params: { seq } });
const empty = JSON.stringify({ terminals: [] });

// An hc for desk t9: `get` says the next of STATUSES (the last one again once
// they run out) after `turn` turns for Pi `pid`, and `read` shows the next of
// SCREENS the same way.
const hcDesk = (statuses: ReadonlyArray<string>, screens: ReadonlyArray<string> = [""]) => {
  const t9 = { statuses, screens, pid: 4242, turn: 1, gets: 0, reads: 0, shep: "", msg: "" };
  hcAnswer = (args) => {
    if (args[0] === "get" && args[1] === "t9") {
      const status = t9.statuses[Math.min(t9.gets++, t9.statuses.length - 1)];
      return {
        stdout: JSON.stringify({
          address: "t9",
          state: "live",
          pid: t9.pid,
          foreground: { name: "pi", pid: t9.pid },
          cwd: desk,
          turn: t9.turn,
          status: { state: status, app: "pi", msg: t9.msg },
          labels: { "bercail.role": "agent", "bercail.space": "sp1", "bercail.shep": t9.shep },
        }),
      };
    }
    if (args[0] === "read" && args[1] === "t9") {
      const text = t9.screens[Math.min(t9.reads++, t9.screens.length - 1)];
      return { stdout: JSON.stringify({ text, complete: false, how: "screen", why: "blocked" }) };
    }
    return undefined;
  };
  return t9;
};

// The desk's statuses over a session: done seen first, then working->done, blocked twice, blocked->done.
const session = () =>
  following(
    ...["done", "working", "working", "done", "idle", "working", "blocked", "blocked", "done"].map((s) => event(s)),
  );

// The record bercail-desk.ts keeps: which Pi session runs in t9, in which pid.
const deskRecord = (session: string) => {
  mkdirSync(join(state, "bercail/desk-sessions"), { recursive: true });
  writeFileSync(join(state, "bercail/desk-sessions/t9.json"), JSON.stringify({ address: "t9", pid: 4242, session }));
};

const result = (value: object) => {
  mkdirSync(join(desk, ".bercail"), { recursive: true });
  writeFileSync(join(desk, ".bercail/handoff-result.json"), `${JSON.stringify(value)}\n`);
};

describe("finishes and blocks", () => {
  test("a desk seen done first is not reported; working->done, blocked once, blocked->done are", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* session();
      expect(kinds()).toEqual(["finished", "blocked", "finished"]);
    }));

  test("the event names the desk, its space and handoff", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* session();
      const [first, second] = events();
      expect(first).toMatchObject({
        agent: { address: "t9", status: "done", previous_status: "working", app: "pi", title: "Beads issue myapp-1" },
        space: { id: "sp1", repo: "myapp", checkout_path: desk, linked: true },
        desk: { issue: "myapp-1", issue_title: "Fix the login", stage: "bstack", branch: "feat" },
        text: "myapp-1: Fix the login. Desk t9 finished.",
      });
      expect(second).toMatchObject({ kind: "blocked", text: "myapp-1: Fix the login. Desk t9 is blocked." });
    }));

  test("an agent that reports no app has app null in its event, the other fields in place", () =>
    Effect.gen(function* () {
      yield* following(
        event("working"),
        event("done", 1, (t) => ({ ...t, status: { state: "done" } })),
      );
      expect(events()[0]).toMatchObject({
        agent: { app: null, status: "done" },
        space: { id: "sp1", checkout_path: desk },
      });
    }));

  test("heartbeats and other non-snapshot lines keep desk statuses; finished and blocked are queued", () =>
    Effect.gen(function* () {
      yield* following(event("working"), heartbeat(3706), event("done"));
      expect(kinds()).toEqual(["finished"]);
      expect(events()[0]).toMatchObject({ space: { repo: "myapp", linked: true } });
      clearInbox();
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* following(event("working"), heartbeat(1), "not json", heartbeat(2), event("blocked"));
      expect(kinds()).toEqual(["blocked"]);
    }));

  test("a snapshot under params is read like a top-level one", () =>
    Effect.gen(function* () {
      yield* following(
        event("working"),
        JSON.stringify({ jsonrpc: "2.0", method: "snapshot", params: JSON.parse(event("done")) as object }),
      );
      expect(kinds()).toEqual(["finished"]);
    }));

  test("status events after the snapshot queue finished and blocked", () =>
    Effect.gen(function* () {
      // (The 10:43 miss: the follower read the snapshot and nothing after it.)
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* following(
        event("working"),
        heartbeat(4054),
        JSON.stringify({
          jsonrpc: "2.0",
          method: "event",
          params: { seq: 4055, terminal: "t9", type: "size", data: { cols: 200, rows: 120 } },
        }),
        ...["working", "working", "done", "idle", "working", "blocked", "working", "done"].map((s) => statusEvent(s)),
      );
      expect(kinds()).toEqual(["finished", "blocked", "finished"]);
      expect(events()[0]).toMatchObject({
        agent: { address: "t9", status: "done", previous_status: "working" },
        space: { id: "sp1", repo: "myapp", checkout_path: desk },
        desk: { issue: "myapp-1" },
      });
    }));

  test("a replayed finish does not replace the next turn's finish even with no new report", () =>
    Effect.gen(function* () {
      // Same desk, issue and report throughout. Drain both turns in one second.
      yield* TestClock.setTime(1794886882_000);
      yield* followingAtOnce(
        event("working"),
        statusEvent("done", "t9", 10),
        statusEvent("working", "t9", 11),
        statusEvent("done", "t9", 10),
        statusEvent("done", "t9", 12),
        // Without the sequence check, the replay of done 10 makes done 12 read
        // as done -> done, and nothing after it brings that finish back.
        statusEvent("working", "t9", 11),
      );
      expect(events().map((e) => [e.kind, e.event_id.split(":")[2]])).toEqual([
        ["finished", "1794886882.10"],
        ["finished", "1794886882.12"],
      ]);
    }));

  test("a desk started later is looked up, labels and all; a finished terminal is forgotten", () =>
    Effect.gen(function* () {
      hcAnswer = (args) =>
        args[0] === "get" && args[1] === "t12"
          ? {
              stdout: JSON.stringify({
                address: "t12",
                state: "live",
                cwd: desk,
                title: "New desk",
                labels: {
                  "bercail.role": "agent",
                  "bercail.space": "sp2",
                  "bercail.issue": "bg-1",
                  "bercail.issue_title": "Wait for CI",
                },
                status: { app: "pi", state: "idle" },
              }),
            }
          : undefined;
      yield* following(
        event("working"),
        statusEvent("working", "t12"),
        statusEvent("done", "t12"),
        turnEvent(1, "done", "t12"),
        JSON.stringify({
          jsonrpc: "2.0",
          method: "event",
          params: { seq: 5, terminal: "t9", type: "finished", data: {} },
        }),
        statusEvent("done"),
      );
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        agent: { address: "t12", title: "New desk", role: "desk" },
        space: { id: "sp2" },
        desk: { issue: "bg-1", issue_title: "Wait for CI", stage: null },
      });
    }));

  test("a desk a test started in a scratch or temp folder reaches neither the inbox nor the source", () =>
    Effect.gen(function* () {
      // As hc showed t4m5 on 2026-11-28: a real Pi a test started, in its scratch folder.
      const inScratch = join(dir, "scratch/1625413/deskx");
      const inTmp = join(dir, "tmp/bats-run-1/deskx");
      mkdirSync(inScratch, { recursive: true });
      mkdirSync(inTmp, { recursive: true });
      const at = (cwd: string) => (t: Record<string, unknown>) => ({
        ...t,
        cwd,
        labels: { "bercail.role": "agent", "bercail.space": "sp-bmn1-test" },
      });
      hcAnswer = (args) =>
        args[0] === "get" && args[1] === "t12"
          ? {
              stdout: JSON.stringify({
                address: "t12",
                state: "live",
                cwd: inTmp,
                labels: { "bercail.role": "agent", "bercail.space": "sp-bmn1-test" },
                status: { app: "pi", state: "working" },
              }),
            }
          : undefined;
      yield* following(
        event("working", 1, at(inScratch)),
        event("done", 1, at(inScratch)),
        statusEvent("working", "t12"),
        statusEvent("done", "t12"),
      );
      expect(events()).toEqual([]);
      expect(source().desks).toEqual([]);
    }));

  test("a background Shep shares a checkout with a desk: only its block and the desk's finish are queued", () =>
    Effect.gen(function* () {
      const main = join(dir, "main");
      git("init", "-q", main);
      git("-C", main, "commit", "-q", "--allow-empty", "-m", "init");
      handoff({ path: main, issue: "old-1", issue_title: "Old job", stage: "bstack", harness: "pi" });
      mkdirSync(join(main, ".bercail"));
      writeFileSync(
        join(main, ".bercail/handoff-result.json"),
        '{"status":"ready","summary":"old","session_id":"s","issue":"old-1"}\n',
      );
      const snapshot = (s: string) =>
        JSON.stringify({
          seq: 1,
          terminals: [
            {
              address: "t9",
              state: "live",
              status: { state: s, app: "pi" },
              cwd: main,
              title: "desk",
              labels: { "bercail.role": "agent", "bercail.space": "sp1" },
            },
            {
              address: "t20",
              name: "shep-bg-bc-1",
              state: "live",
              status: { state: s, app: "pi" },
              cwd: main,
              title: "bg",
              labels: {
                "bercail.role": "agent",
                "bercail.shep": "bg",
                "bercail.issue": "bc-1",
                "bercail.issue_title": "Wait for CI",
              },
            },
          ],
        });
      hcAnswer = (args) =>
        args.join(" ") === "get t20 --json" ? { stdout: '{"status":{"state":"blocked"}}' } : undefined;
      yield* following(snapshot("working"), statusEvent("blocked", "t20"), missed(snapshot("done")));
      const queued = events();
      expect(queued).toHaveLength(2);
      expect(source().desks.map((d) => d.agent.address)).toEqual(["t9"]);
      const byAddress = new Map(queued.map((e) => [e.agent.address, e]));
      expect(byAddress.get("t20")).toMatchObject({
        kind: "blocked",
        agent: { role: "shep-bg" },
        space: { id: null, checkout_path: main },
        desk: { issue: "bc-1", issue_title: "Wait for CI", stage: null, result: null },
        text: "bc-1: Wait for CI. Background Shep t20 is blocked.",
      });
      const own = byAddress.get("t9");
      expect(own).toMatchObject({
        kind: "finished",
        agent: { role: "desk" },
        desk: { issue: "old-1", result: { status: "ready" } },
        text: "old-1: Old job. Desk t9 finished.",
      });
      expect(own?.desk.result).not.toHaveProperty("issue");
      // One shape for both, so Shep reads them alike.
      const shape = (e: Event | undefined) => [e, e?.agent, e?.space, e?.desk].map((o) => Object.keys(o ?? {}).sort());
      expect(shape(byAddress.get("t20"))).toEqual(shape(own));
    }));
});

// t9's Pi session s1 holding MESSAGES, written at AT, and the desk record naming
// it for Pi PID in FOLDER.
const piSession = (messages: ReadonlyArray<object>, folder = desk, pid = 4242, at = 0) => {
  const file = join(dir, "s1.jsonl");
  const entries = [
    { type: "session", id: "s1" },
    ...messages.map((message, i) => ({ type: "message", id: `e${i}`, timestamp: new Date(at).toISOString(), message })),
  ];
  writeFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  mkdirSync(join(state, "bercail/desk-sessions"), { recursive: true });
  writeFileSync(
    join(state, "bercail/desk-sessions/t9.json"),
    JSON.stringify({ address: "t9", pid, session: "s1", cwd: folder, session_file: file }),
  );
};
const prompt = { role: "user", content: [{ type: "text", text: "Run the tests" }] };
// An assistant message that calls IDS and stopped for STOPREASON.
const assistant = (stopReason: string, ...ids: ReadonlyArray<string>) => ({
  role: "assistant",
  content: ids.map((id) => ({ type: "toolCall", id, name: "bash" })),
  stopReason,
});
const toolCall = assistant("toolUse", "c1");
const resultOf = (id: string) => ({ role: "toolResult", toolCallId: id, content: [{ type: "text", text: "ok" }] });
const toolResult = resultOf("c1");
const reply = { role: "assistant", content: [{ type: "text", text: "Done." }], stopReason: "stop" };

describe("cut turns", () => {
  test("a desk back idle on a tool call with no result is reported cut once, across follower restarts", () =>
    Effect.gen(function* () {
      hcDesk(["idle"]);
      piSession([prompt, toolCall]);
      yield* following(event("idle"));
      // Shep takes it like a finish: the idle row's turn is the event's.
      expect([events()[0]?.agent.turn, source().desks[0]?.agent.turn]).toEqual([1, 1]);
      yield* following(event("idle"), missed(event("done")));
      expect(events()).toMatchObject([
        {
          kind: "cut",
          agent: { address: "t9", status: "idle" },
          desk: { issue: "myapp-1" },
          text: "myapp-1: Fix the login. Desk t9 had its turn cut mid-tool.",
        },
      ]);
      expect(events()[0].event_id).toMatch(/^t9:cut:s1\.e1:/);
    }));

  test("a desk hc restarts is reported cut when its lookup already says idle", () =>
    Effect.gen(function* () {
      hcDesk(["idle"]);
      piSession([prompt, toolCall]);
      yield* following(event("working"), terminalEvent("restarted"));
      expect(kinds()).toEqual(["cut"]);
      expect([events()[0]?.agent.turn, source().desks[0]?.agent.turn]).toEqual([1, 1]);
    }));

  test("a batch whose later call has no result is cut", () =>
    Effect.gen(function* () {
      hcDesk(["idle"]);
      piSession([prompt, assistant("toolUse", "c1", "c2"), resultOf("c1")]);
      yield* following(event("idle"));
      expect(kinds()).toEqual(["cut"]);
    }));

  test("an ended turn, an answered batch, an aborted or failed call, or another folder's record is not cut", () =>
    Effect.gen(function* () {
      hcDesk(["idle"]);
      for (const [messages, folder] of [
        [[prompt, toolCall, toolResult, reply], desk],
        [[prompt, assistant("toolUse", "c1", "c2"), resultOf("c1"), resultOf("c2")], desk],
        [[prompt, assistant("aborted", "c1")], desk],
        [[prompt, assistant("error", "c1")], desk],
        [[prompt, toolCall], join(dir, "myapp")],
      ] as const) {
        piSession(messages, folder);
        yield* following(event("idle"));
      }
      expect(kinds()).toEqual([]);
    }));

  test("a record left by an earlier Pi in the same folder is not the live desk's cut", () =>
    Effect.gen(function* () {
      hcDesk(["idle"]);
      piSession([prompt, toolCall], desk, 1111);
      yield* following(event("idle"));
      expect(kinds()).toEqual([]);
    }));

  test("a desk the snapshot shows idle that hc now says is working is not cut", () =>
    Effect.gen(function* () {
      hcDesk(["working"]);
      piSession([prompt, toolCall]);
      yield* following(event("idle"));
      expect(kinds()).toEqual([]);
    }));
});

// A command refused because the guard's file changed: Pi ends the turn, reloads
// the guard, and the guard's message starts the next one.
describe("guard reloads", () => {
  const guard = readFileSync(join(ROOT, "bstack/pi/extensions/guard.ts"), "utf8");
  const says = (name: string) => new RegExp(`^const ${name} =\\n  "(.*)";$`, "m").exec(guard)?.[1] ?? "";
  const answers = (text: string) => ({ ...toolResult, content: [{ type: "text", text }] });
  const refusal = answers(says("staleGuard"));
  const refused = [prompt, toolCall, refusal, reply];
  // The session as MESSAGES leave it now, and hc's lines for that turn's end, its third.
  const ends = (messages: ReadonlyArray<object> = refused, folder = desk) =>
    Effect.gen(function* () {
      piSession(messages, folder, 4242, yield* Clock.currentTimeMillis);
      return [event("working", 2), statusEvent("done"), turnEvent(3, "done")];
    });
  const seconds = (count: number) => Array.from({ length: count }, () => heartbeat(9));
  const sent = () => events().map((e) => [e.kind, e.agent.status, e.agent.turn]);

  test("a turn that ends for the guard's reload is no finish once the desk goes on; its real end is", () =>
    Effect.gen(function* () {
      const resumed = [...(yield* ends()), statusEvent("idle"), ...seconds(5), statusEvent("working")];
      yield* following(...resumed, ...seconds(90));
      expect(sent()).toEqual([]);
      expect(source().desks[0]?.agent).toMatchObject({ status: "working", turn: 3 });
      yield* ends([...refused, toolCall, toolResult, reply]);
      yield* following(event("working", 3), statusEvent("done"), turnEvent(4, "done"));
      expect(sent()).toEqual([["finished", "done", 4]]);
    }));

  test("a desk that never goes on after the refusal is reported finished a minute later, once", () =>
    Effect.gen(function* () {
      yield* following(...(yield* ends()), ...seconds(55));
      expect(sent()).toEqual([]);
      // Shep reconstructs a notice from a row at rest: there is none yet.
      expect(sourceStatus()).toBe("working");
      yield* following(...(yield* ends()), ...seconds(120));
      expect(sent()).toEqual([["finished", "done", 3]]);
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 3 });
    }));

  test("a finish that waited is named by its turn's end, also when a status is the first line past the wait", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("5 seconds");
      const lines = yield* ends();
      const idle = Effect.as(TestClock.adjust("2 minutes"), statusEvent("idle"));
      yield* follow(Stream.concat(Stream.fromIterable(lines), Stream.fromEffect(idle)));
      expect(events().map((e) => e.event_id)).toEqual([`t9:finished:5:${process.pid}`]);
    }));

  test("a follower that restarts during the wait takes it up, and sends no finish the last one sent", () =>
    Effect.gen(function* () {
      yield* following(...(yield* ends()));
      yield* following(event("done", 3), ...seconds(5), statusEvent("working"), ...seconds(90));
      expect(sent()).toEqual([]);
      yield* following(...(yield* ends()));
      yield* following(event("done", 3), ...seconds(5));
      expect(source().desks).toEqual([]);
      yield* following(event("done", 3), ...seconds(60));
      yield* following(event("done", 3), ...seconds(60));
      expect(sent()).toEqual([["finished", "done", 3]]);
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 3 });
      clearInbox();
      yield* following(...(yield* ends()));
      yield* following(event("done", 3), terminalEvent("finished"));
      expect(sent()).toEqual([["finished", "done", 3]]);
      yield* ends();
      yield* following(event("idle", 3), ...seconds(60));
      expect(sourceStatus()).toBe("idle");
    }));

  test("a desk that ends, restarts, leaves hc's list or loses its agent before it goes on is reported finished", () =>
    Effect.gen(function* () {
      for (const gone of [
        terminalEvent("finished"),
        terminalEvent("lost"),
        terminalEvent("restarted"),
        missed(empty),
        statusEvent(""),
      ]) {
        yield* following(...(yield* ends()), gone);
        expect(sent()).toEqual([["finished", "done", 3]]);
        clearInbox();
      }
    }));

  test("a prompt or an error before the desk goes on is a block; a prompt already gone leaves the finish to come", () =>
    Effect.gen(function* () {
      const t9 = hcDesk(["blocked"], ["Trust this folder?"]);
      yield* following(...(yield* ends()), statusEvent("blocked"), ...seconds(90));
      yield* following(...(yield* ends()), statusEvent("error"), ...seconds(90));
      expect(sent()).toEqual([
        ["blocked", "blocked", 3],
        ["blocked", "error", 3],
      ]);
      clearInbox();
      t9.statuses = ["done"];
      yield* following(...(yield* ends()), statusEvent("blocked"), ...seconds(90));
      expect(sent()).toEqual([["finished", "done", 3]]);
    }));

  test("a compaction before the desk goes on is no finish, however long; one it never goes on from is, or a block if it fails", () =>
    Effect.gen(function* () {
      const compacted = [
        statusEvent("working", "t9", null, "Compacting context"),
        ...seconds(90),
        statusEvent("idle"),
        turnEvent(4, "idle"),
      ];
      yield* following(...(yield* ends()), ...compacted, statusEvent("working"), ...seconds(90));
      expect(sent()).toEqual([]);
      yield* following(...(yield* ends()), ...compacted, ...seconds(90));
      expect(kinds()).toEqual(["finished"]);
      clearInbox();
      const failed = [compacted[0], statusEvent("error"), turnEvent(4, "error")];
      yield* following(...(yield* ends()), ...failed, ...seconds(90));
      expect(kinds()).toEqual(["blocked"]);
    }));

  test("a resync keeps the wait; one that finds a later turn ended reports it", () =>
    Effect.gen(function* () {
      yield* following(...(yield* ends()), missed(event("done", 3)), missed(event("working", 3)), ...seconds(90));
      expect(sent()).toEqual([]);
      yield* following(...(yield* ends()), missed(event("working", 4)));
      expect(kinds()).toEqual(["finished"]);
      clearInbox();
      yield* following(...(yield* ends()), missed(event("done", 3)), ...seconds(90));
      expect(sent()).toEqual([["finished", "done", 3]]);
    }));

  test("a desk that restarts, then a resync that finds it at rest, is one finish", () =>
    Effect.gen(function* () {
      hcDesk(["done"]);
      yield* following(...(yield* ends()), terminalEvent("restarted"), missed(event("done", 3)), ...seconds(90));
      expect(sent()).toEqual([["finished", "done", 3]]);
    }));

  test("a desk that went on and was cut is reported cut by a new follower, not finished", () =>
    Effect.gen(function* () {
      hcDesk(["done"]);
      yield* ends([...refused, toolCall]);
      yield* following(event("done", 3), ...seconds(90));
      expect(kinds()).toEqual(["cut"]);
    }));

  test("a follower behind the session still knows the reload's turn end, though the desk went on since", () =>
    Effect.gen(function* () {
      yield* following(
        ...(yield* ends([...refused, { role: "system" }, toolCall, toolResult])),
        statusEvent("working"),
      );
      expect(sent()).toEqual([]);
    }));

  test("any other turn end is reported at once", () =>
    Effect.gen(function* () {
      for (const [messages, folder] of [
        // The person stopped it: the guard reloads, and the desk waits.
        [[prompt, toolCall, refusal, assistant("aborted")], desk],
        [[...refused, prompt], desk],
        [[...refused, prompt, reply], desk],
        [[...refused, reply], desk],
        [[prompt, toolCall, answers(says("guardBroken")), reply], desk],
        [[prompt, toolCall, answers(`guard.ts says: ${says("staleGuard")}`), reply], desk],
        [refused, join(dir, "myapp")],
        [[], desk],
      ] as const) {
        yield* following(...(yield* ends(messages, folder)));
        expect(sent()).toEqual([["finished", "done", 3]]);
        clearInbox();
      }
    }));
});

describe("blocks", () => {
  test("a prompt that stays up is reported once, through working flickers and a follower restart", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command? git push origin feat"]);
      yield* following(
        event("working"),
        ...["blocked", "working", "blocked", "working", "blocked"].map((s) => statusEvent(s)),
      );
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toEqual(["blocked"]);
    }));

  test("a different prompt, or the same screen in a new Pi session or process, is reported again", () =>
    Effect.gen(function* () {
      deskRecord("s1");
      const t9 = hcDesk(
        ["blocked"],
        ["Allow this command? git push origin feat", "Allow this command? git push origin main"],
      );
      yield* following(event("working"), statusEvent("blocked"), statusEvent("working"), statusEvent("blocked"));
      expect(kinds()).toEqual(["blocked", "blocked"]);
      // /new in the same Pi.
      deskRecord("s2");
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toHaveLength(3);
      // A new Pi the record does not name yet.
      t9.pid = 5151;
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toHaveLength(4);
    }));

  test("a block's event and source row name the prompt hc showed when it began", () =>
    Effect.gen(function* () {
      deskRecord("s1");
      // Still blocked through a resync that reads no screen: the name stays.
      hcDesk(["blocked"], ["Allow this command? git push origin feat", ""]);
      yield* following(event("working"), statusEvent("blocked"), missed(event("blocked", 2)));
      const [feat] = events().map((e) => e.agent.block);
      expect(feat).toMatch(/^s1\.[0-9a-f]{16}$/);
      expect(source().desks[0]?.agent.block).toBe(feat);
      // Working, then on a prompt hc cannot read: no name, not the last one's.
      hcDesk(["blocked"], ["Allow this command? git push origin feat", ""]);
      yield* following(event("blocked", 2), statusEvent("working"), statusEvent("blocked"));
      expect(sourceStatus()).toBe("blocked");
      expect(source().desks[0]?.agent).not.toHaveProperty("block");
    }));

  test("a snapshot, a resync's too, names the prompt hc shows now", () =>
    Effect.gen(function* () {
      const block = () => source().desks[0]?.agent.block;
      hcDesk(["blocked"], ["Allow this command? git push origin main"]);
      yield* following(event("blocked", 2));
      const main = block();
      expect(main).toMatch(/^4242\.[0-9a-f]{16}$/);
      expect(kinds()).toEqual([]);
      // The desk left one prompt for another while the stream missed it.
      hcDesk(["blocked"], ["Allow this command? git push origin feat", "Allow this command? git push origin main"]);
      yield* following(event("working"), statusEvent("blocked"), missed(event("blocked", 3)));
      expect(events().map((e) => e.agent.block)).not.toContain(main);
      expect(block()).toBe(main);
    }));

  test("a block's name goes with its row: a desk a lookup saw working has none on a later unreadable block", () =>
    Effect.gen(function* () {
      hcDesk(["blocked", "working", "blocked"], ["Allow this command? git push origin feat", ""]);
      yield* following(empty, terminalEvent("labels"), terminalEvent("labels"), missed(event("blocked", 2)));
      expect(sourceStatus()).toBe("blocked");
      expect(source().desks[0]?.agent).not.toHaveProperty("block");
      // Nor one a lookup meets blocked again on a screen hc cannot give.
      hcDesk(["blocked"], ["Allow this command? git push origin feat", ""]);
      yield* following(empty, terminalEvent("labels"), terminalEvent("labels"));
      expect(sourceStatus()).toBe("blocked");
      expect(source().desks[0]?.agent).not.toHaveProperty("block");
    }));

  test("a provider error's block and a blocked desk met by a lookup name their prompt", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command? git push origin feat"]);
      yield* following(empty, terminalEvent("labels"));
      const feat = source().desks[0]?.agent.block;
      expect(feat).toMatch(/^4242\.[0-9a-f]{16}$/);
      result({
        status: "blocked",
        issue: "myapp-1",
        completion: "incomplete",
        provider_error: { completion: "incomplete", episode_id: "session-237:user-1" },
      });
      yield* following(event("working"), statusEvent("blocked"));
      expect(events().map((e) => [e.event_id, e.agent.block])).toEqual([
        ["provider-error:session-237:user-1:blocked", feat],
      ]);
      expect(source().desks[0]?.agent.block).toBe(feat);
    }));

  // 2026-12-23, desk t103r: 43 blocked events from one pause, as each retry's
  // dialog showed a new time.
  test("a limit pause's retries are one block; a new pause, or a guard prompt after it, is another", () =>
    Effect.gen(function* () {
      deskRecord("s1");
      const pause = (since: string, until: string, screen = `Paused until ${until}`) => {
        hcDesk(["blocked"], [screen]).msg = `limit: paused until ${until}, since ${since}`;
        return following(event("working"), statusEvent("blocked"), statusEvent("working"));
      };
      const first = "2026-12-23T18:18:05.120Z";
      yield* pause(first, "13:23");
      yield* pause(first, "13:33");
      yield* pause(first, "13:53", "");
      expect(events().map((e) => [e.kind, e.agent.block])).toEqual([["blocked", "s1.limit-20261223181805120"]]);
      yield* pause("2026-12-23T21:41:00.000Z", "19:00");
      expect(kinds()).toHaveLength(2);
      hcDesk(["blocked"], ["Allow this command?"]).msg = "Allow this command?";
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toHaveLength(3);
      // Shep reconstructs no second notice from the row: it has the event's name.
      expect(source().desks[0]?.agent.block).toBe(events().at(-1)?.agent.block);
    }));

  test("a run that ends in an error reaches Shep as one block; a background Shep queues its own", () =>
    Effect.gen(function* () {
      yield* following(event("working"), statusEvent("error"), event("error"), missed(event("error")));
      expect(kinds()).toEqual(["blocked"]);
      clearInbox();
      const bg = withLabels({ "bercail.shep": "bg" });
      yield* following(event("working", 0, bg), statusEvent("error"));
      expect(kinds()).toEqual([]);
    }));

  test("a block whose screen hc cannot read keeps the time-based name, never a shared prompt key", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], [""]);
      yield* following(event("working"), statusEvent("blocked"), statusEvent("working"), statusEvent("blocked"));
      expect(kinds()).toEqual(["blocked", "blocked"]);
    }));

  test("a blocked flicker during a working turn is not reported, nor left in the source", () =>
    Effect.gen(function* () {
      hcDesk(["working"], ["Reading src/notify/follow.ts"]);
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toEqual([]);
      // A block hc no longer shows, left in the source, comes back to Shep reconstructed.
      expect(sourceStatus()).toBe("working");
      // A desk first met by its blocked status, which hc already disproves.
      yield* following(empty, statusEvent("blocked", "t9", 32));
      expect(source().desks).toEqual([]);
      // Met by its created event first, then that block.
      yield* following(empty, terminalEvent("created"), statusEvent("blocked", "t9", 33));
      expect(sourceStatus()).toBe("working");
      // A missed snapshot that says blocked: the desk keeps its row, and has not worked.
      yield* following(event("idle", 0), missed(event("blocked", 1)), terminalEvent("labels"));
      expect(source().desks).toEqual([]);
      // The row kept is the one taken, not the old status under the snapshot's new labels.
      yield* following(
        event("done", 1, withLabels({ "bercail.issue": "issue-1" })),
        missed(event("blocked", 2, withLabels({ "bercail.issue": "issue-2" }))),
      );
      expect(source().desks).toHaveLength(1);
      expect(source().desks[0]).toMatchObject({ agent: { status: "done" }, desk: { issue: "issue-1" } });
      expect(kinds()).toEqual([]);
      yield* following(event("working"), statusEvent("blocked"), statusEvent("working"), statusEvent("done"));
      expect(kinds()).toEqual(["finished"]);
    }));

  test("one hc read decides both a block's event and its source row", () =>
    Effect.gen(function* () {
      // hc says blocked, then working: the one read that decides says blocked.
      let t9 = hcDesk(["blocked", "working"], ["Allow this command?"]);
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toEqual(["blocked"]);
      expect(sourceStatus()).toBe("blocked");
      // A desk first met by that block: the lookup says blocked, the deciding read working.
      clearInbox();
      t9 = hcDesk(["blocked", "working"], ["Allow this command?"]);
      yield* following(empty, statusEvent("blocked", "t9", 40));
      expect(kinds()).toEqual([]);
      expect(source().desks).toEqual([]);
      // Met by its created event, whose lookup says blocked; the block after it is disproved.
      t9.gets = 0;
      yield* following(empty, terminalEvent("created"), statusEvent("blocked", "t9", 41));
      expect(kinds()).toEqual([]);
      expect(source().desks).toEqual([]);
    }));

  test("an incomplete provider review projects a stable blocked episode rather than a new finish", () =>
    Effect.gen(function* () {
      result({
        status: "blocked",
        summary: "review incomplete",
        session_id: "session-237",
        issue: "myapp-1",
        completion: "incomplete",
        reason: "provider_safety_block",
        provider_error: {
          reason: "provider_safety_block",
          completion: "incomplete",
          episode_id: "session-237:user-1",
          candidate: "tree-237",
          phase: "final-review",
          role: "judge",
        },
      });
      const change = {
        address: "t9",
        prev: "working",
        status: "done",
        turn: 1,
        app: "pi",
        space: "sp1",
        cwd: desk,
        title: "Review",
        issue: "myapp-1",
        issueTitle: "Fix the login",
        shep: "",
      };
      yield* deskChanged(change);
      yield* deskChanged(change);
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        kind: "blocked",
        event_id: "provider-error:session-237:user-1:blocked",
        desk: { result: { provider_error: { candidate: "tree-237" } } },
      });
      expect(events()[0]?.text).toContain("is blocked");
      // Through the follower, behind a block hc no longer shows, the episode still goes.
      clearInbox();
      hcDesk(["working"], ["Reading src/notify/follow.ts"]);
      yield* following(event("working"), statusEvent("blocked"));
      expect(events().map((e) => e.event_id)).toEqual(["provider-error:session-237:user-1:blocked"]);
    }));
});

// What real Pi 1.11 reports when a desk back from a restart gets a follow-up
// past its compaction threshold: it compacts before the run, not in it.
describe("compaction", () => {
  const said = (status: string, turn: number, msg: string) => [
    statusEvent(status, "t9", null, msg),
    ...(status === "working" ? [] : [turnEvent(turn, status)]),
  ];
  const COMPACTING = "Compacting context";

  test("a compaction before a run is no finish; the run's end, right after another, is", () =>
    Effect.gen(function* () {
      const before = [
        event("idle", 46),
        ...said("working", 46, COMPACTING),
        ...said("idle", 47, ""),
        ...said("working", 47, "stand-in claude-bridge/claude-opus-5-6"),
      ];
      yield* following(...before);
      expect(kinds()).toEqual([]);
      yield* following(
        ...before,
        ...said("working", 47, COMPACTING),
        ...said("working", 47, "desk"),
        ...said("done", 48, "desk"),
      );
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([["finished", 48]]);
    }));

  test("a compaction by hand on a resting desk is no event, even when it fails, and leaves its row as it was", () =>
    Effect.gen(function* () {
      const end = [event("working", 3), ...said("done", 4, "desk")];
      yield* following(...end, ...said("working", 4, COMPACTING), ...said("error", 5, "Compaction failed"));
      expect(kinds()).toEqual(["finished"]);
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 4 });
    }));

  test("a desk blocked during a compaction before a run is reported", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Log in to openai"]);
      yield* following(event("done"), ...said("working", 1, COMPACTING), ...said("blocked", 2, "Log in"));
      expect(kinds()).toEqual(["blocked"]);
    }));
});

describe("the inbox", () => {
  it.effect.skipIf(process.platform === "win32")(
    "a link before .. leads to Shep's handoffs, inbox and delivered events",
    () => {
      mkdirSync(join(state, "child"));
      symlinkSync(join(state, "child"), join(dir, "link"));
      vi.stubEnv("XDG_STATE_HOME", `${dir}/link/..`);
      return Effect.gen(function* () {
        const finish = followingAtOnce(event("working"), event("done"));
        yield* finish;
        expect(events()).toMatchObject([{ desk: { issue: "myapp-1" } }]);
        expect(source().desks[0]?.desk.issue).toBe("myapp-1");

        const [name] = readdirSync(inbox());
        mkdirSync(join(shep(), "delivered"));
        renameSync(join(inbox(), name), join(shep(), "delivered", name));
        yield* finish;
        expect(readdirSync(inbox())).toEqual([]);
      }).pipe(Effect.provide(host()));
    },
  );

  test("Shep gets each desk event once, none before it first starts, and none it already has", () =>
    Effect.gen(function* () {
      const change = (prev: string, status: string) =>
        deskChanged({
          address: "t9",
          prev,
          status,
          turn: 1,
          app: "claude-code",
          space: "sp1",
          cwd: "",
          title: "Beads issue",
          issue: "",
          issueTitle: "",
          shep: "",
        });
      rmSync(shep(), { recursive: true });
      yield* change("working", "done");
      expect(existsSync(shep())).toBe(false);
      mkdirSync(inbox(), { recursive: true });
      mkdirSync(join(shep(), "delivered"));
      yield* TestClock.setTime(1793312520_000);
      yield* change("working", "done");
      yield* change("working", "done");
      yield* change("working", "blocked");
      execFileSync("mv", [join(inbox(), "t9_blocked_1793312520.json"), join(shep(), "delivered/")]);
      yield* change("done", "blocked");
      expect(readdirSync(inbox())).toEqual(["t9_finished_1793312520.json"]);
      const [only] = events();
      expect(only).toMatchObject({ kind: "finished", text: "Desk t9 finished." });
      expect(only?.event_id).toMatch(/^t9:finished:1793312520:/);
      expect(statSync(join(inbox(), "t9_finished_1793312520.json")).mode & 0o777).toBe(0o600);
    }));

  it("payload text names the issue and the desk", () => {
    const agent: Agent = {
      address: "t9",
      app: "pi",
      status: "done",
      previous_status: "working",
      title: null,
      role: "desk",
      turn: 1,
    };
    const space: SpaceInfo = {
      id: "sp1",
      name: "Readable-titles_Bercail",
      repo: "bercail",
      checkout_path: "/w",
      linked: true,
    };
    const deskWith = (issue: string | null, title: string | null): DeskInfo => ({
      branch: "readable-titles",
      issue,
      issue_title: title,
      stage: "bstack",
      harness: "pi",
      result: null,
    });
    const long = "Show the issue title next to every bd and desk id";
    expect(eventText("finished", agent, space, deskWith("bercail-wb1", long))).toBe(
      `bercail-wb1: ${long}. Desk t9 (Readable-titles_Bercail) finished.`,
    );
    expect(eventText("blocked", agent, space, deskWith("bercail-wb1", long))).toBe(
      `bercail-wb1: ${long}. Desk t9 (Readable-titles_Bercail) is blocked.`,
    );
    expect(eventText("finished", agent, space, deskWith(null, null))).toBe(
      "Desk t9 (Readable-titles_Bercail) finished.",
    );
    expect(eventText("finished", agent, space, deskWith("bercail-wb1", null))).toBe(
      "bercail-wb1. Desk t9 (Readable-titles_Bercail) finished.",
    );
    expect(eventText("finished", agent, { ...space, name: null }, deskWith("bercail-wb1", long))).toBe(
      `bercail-wb1: ${long}. Desk t9 finished.`,
    );
    expect(eventText("finished", agent, space, deskWith("bercail-wb1", "Show the title."))).toBe(
      "bercail-wb1: Show the title. Desk t9 (Readable-titles_Bercail) finished.",
    );
    expect(eventText("finished", agent, space, deskWith("bercail-wb1", "Show the issue…"))).toBe(
      "bercail-wb1: Show the issue… Desk t9 (Readable-titles_Bercail) finished.",
    );
  });

  test("with no window here, a desk's space is named from the Shell bercail made for it", () =>
    Effect.gen(function* () {
      hcAnswer = (args) => {
        if (args.join(" ") === "ls --json --label herdr.space=sp9") {
          return { stdout: JSON.stringify({ terminals: [{ address: "t3" }] }) };
        }
        if (args.join(" ") === "ls --json --label herdr.space=sp-other") {
          return { stdout: JSON.stringify({ terminals: [] }) };
        }
        return args.join(" ") === "get t3 --json"
          ? {
              stdout: JSON.stringify({
                address: "t3",
                labels: { "herdr.space": "sp9", "bercail.space_name": "Feat_Myapp" },
              }),
            }
          : undefined;
      };
      expect(yield* spaceInfo("sp9", "")).toMatchObject({ id: "sp9", name: "Feat_Myapp" });
      expect(yield* spaceInfo("sp-other", "")).toMatchObject({ id: "sp-other", name: null });
      // The Herdr app's own name for it comes first.
      herdrSpaces = [{ id: "sp9", name: "Window name" }];
      expect(yield* spaceInfo("sp9", "")).toMatchObject({ name: "Window name" });
    }));

  test("a desk's result carries a review's typed incomplete fields without changing their candidate labels", () =>
    Effect.gen(function* () {
      result({
        status: "blocked",
        summary: "review incomplete",
        session_id: "s1",
        issue: "myapp-1",
        reason: "provider_safety_block",
        completion: "incomplete",
        provider_error: {
          reason: "provider_safety_block",
          candidate: "new-tree",
          phase: "final-review",
          role: "judge",
        },
        verification: [{ candidate: "old-tree" }],
      });
      const info = yield* deskInfo(desk, "pi", "myapp-1", "Offline review");
      expect(info.result).toEqual({
        status: "blocked",
        summary: "review incomplete",
        session_id: "s1",
        reason: "provider_safety_block",
        completion: "incomplete",
        provider_error: {
          reason: "provider_safety_block",
          candidate: "new-tree",
          phase: "final-review",
          role: "judge",
        },
        prior_result: null,
      });
      // Another issue's result in the same folder is not this desk's.
      expect((yield* deskInfo(desk, "pi", "bg-9")).result).toBeNull();
    }));
});

describe("the source projection", () => {
  test("a background Shep finish leaves neither an event nor a row for Shep to reconstruct", () =>
    Effect.gen(function* () {
      const bg = withLabels({ "bercail.shep": "bg" });
      for (const status of ["done", "idle"]) {
        yield* following(event("working", 0, bg), statusEvent(status));
        expect(events()).toEqual([]);
        expect(source().desks).toEqual([]);
        // On restart a lookup alone can replace the old working row.
        hcDesk([status]).shep = "bg";
        yield* following(event("working", 0, bg), terminalEvent("restarted"));
        expect(source().desks).toEqual([]);
      }
    }));

  test("only a first-seen background Shep block reconciles, without invented events", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command?"]);
      result({ issue: "myapp-1", summary: "untrusted-answer", status: "ready" });
      for (const status of ["done", "idle", "blocked"]) {
        yield* following(
          event(status, 1, (t) => ({
            ...withLabels({
              "bercail.issue": "bg-2",
              "bercail.issue_title": "untrusted-issue-title",
              "bercail.shep": "bg",
            })(t),
            title: "untrusted-title",
          })),
        );
        // When it was written (Shep's fallback for a row's time), and the whole
        // row: no event id, title, issue title or result in it.
        const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
        expect((source() as Source & { observed_at?: string }).observed_at).toMatch(at);
        if (status !== "blocked") {
          expect(source().desks).toEqual([]);
          continue;
        }
        expect(source().desks).toEqual([
          {
            observed_at: expect.stringMatching(at),
            agent: {
              address: "t9",
              app: "pi",
              status,
              role: "shep-bg",
              turn: 1,
              block: "4242.3381e2344afc9b24",
            },
            space: { id: "sp1", name: null, repo: "myapp", checkout_path: desk, linked: true },
            desk: { branch: "feat", issue: "bg-2", stage: null, harness: "pi" },
          },
        ]);
      }
      expect(readdirSync(inbox())).toEqual([]);
      expect(statSync(sourceState()).mode & 0o777).toBe(0o600);
      expect(readdirSync(shep()).filter((name) => name.startsWith(".source-state."))).toEqual([]);
    }));

  test("notify run keeps ordinary events separate from current source reconciliation", () =>
    Effect.gen(function* () {
      stream = [event("working"), statusEvent("done")];
      yield* run;
      expect(sourceStatus()).toBe("done");
      expect(events()).toHaveLength(1);
      expect(events()[0]?.kind).toBe("finished");
      expect(events()[0]?.event_id).toMatch(/^t9:finished:/);
      expect(calls).toContain("hc events --json --label bercail.role=agent");
    }));

  test("missed snapshots replace source mappings and status deltas clear stale terminal observations", () =>
    Effect.gen(function* () {
      yield* following(
        event("working"),
        missed(
          event("done", 1, (t) => ({
            ...withLabels({ "bercail.issue": "other-2", "bercail.space": "sp2" })(t),
            address: "t12",
          })),
        ),
        statusEvent("working", "t12"),
      );
      expect(source().desks).toHaveLength(1);
      expect(source().desks[0]).toMatchObject({
        agent: { address: "t12", status: "working" },
        space: { id: "sp2" },
        desk: { issue: "other-2" },
      });
      expect(kinds()).toEqual([]);
    }));

  test("reconciliation survives follower restart and malformed source does not erase valid state", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* following(event("done"));
      yield* following(event("blocked"));
      expect(sourceStatus()).toBe("blocked");
      const before = readFileSync(sourceState(), "utf8");
      yield* following(
        "not json",
        '{"method":"missed","params":{}}',
        '{"terminals":null}',
        '{"terminals":[null]}',
        '{"terminals":[{"address":"bad","state":"live","labels":{},"status":"bad"}]}',
        '{"terminals":[{"address":"t9","state":"live","labels":{"bercail.role":"agent"},"status":{"state":{}}}]}',
        '{"method":"event","params":{"terminal":"t9","type":"status","data":{"status":"bad"}}}',
        '{"method":"event","params":{"terminal":"t9","type":"status","data":{"status":{"state":{}}}}}',
      );
      expect(readFileSync(sourceState(), "utf8")).toBe(before);
    }));

  test("whole empty snapshots and gone terminal events remove source mappings", () =>
    Effect.gen(function* () {
      for (const gone of ["finished", "removed", "lost"]) {
        yield* following(event("done"), terminalEvent(gone));
        expect(source().desks).toEqual([]);
      }
      yield* following(event("done"), empty);
      expect(source().desks).toEqual([]);
    }));

  test("failed label and restart lookups discard the old source mapping", () =>
    Effect.gen(function* () {
      for (const type of ["labels", "restarted"]) {
        yield* following(event("done"), terminalEvent(type));
        expect(source().desks).toEqual([]);
      }
      expect(calls.filter((call) => call === "hc get t9 --json")).toHaveLength(2);
    }));

  test("empty missed snapshots forget all mapping before a terminal address is reused", () =>
    Effect.gen(function* () {
      const next = join(dir, "new-app");
      git("init", "-q", next);
      git("-C", next, "commit", "-q", "--allow-empty", "-m", "init");
      hcAnswer = (args) =>
        args[0] === "get" && args[1] === "t9"
          ? {
              stdout: JSON.stringify({
                address: "t9",
                state: "live",
                cwd: next,
                title: "Replacement desk",
                status: { state: "blocked", app: "pi" },
                labels: {
                  "bercail.role": "agent",
                  "bercail.space": "new-space",
                  "bercail.issue": "new-2",
                  "bercail.issue_title": "Replacement job",
                  "bercail.shep": "bg",
                },
              }),
            }
          : undefined;
      yield* following(
        event("done"),
        '{"method":"missed","params":{"terminals":[]}}',
        statusEvent("working"),
        statusEvent("blocked"),
        turnEvent(1, "blocked"),
      );
      expect(calls).toContain("hc get t9 --json");
      expect(source().desks).toHaveLength(1);
      expect(source().desks[0]).toMatchObject({
        agent: { address: "t9", status: "blocked", role: "shep-bg" },
        space: { id: "new-space", checkout_path: next, repo: "new-app" },
        desk: { issue: "new-2" },
      });
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        kind: "blocked",
        space: { id: "new-space", checkout_path: next },
        desk: { issue: "new-2", issue_title: "Replacement job" },
        agent: { title: "Replacement desk" },
      });
    }));

  test("source reconciliation creates no inbox before Shep first starts", () =>
    Effect.gen(function* () {
      rmSync(shep(), { recursive: true });
      yield* following(event("done"));
      expect(existsSync(shep())).toBe(false);
    }));

  test("a labels lookup that already sees done never puts the source ahead of the queued events", () =>
    Effect.gen(function* () {
      hcAnswer = (args) =>
        args[0] === "get" && args[1] === "t9"
          ? {
              stdout: JSON.stringify({
                address: "t9",
                state: "live",
                cwd: desk,
                status: { state: "done", app: "pi" },
                labels: { "bercail.role": "agent", "bercail.space": "sp1", "bercail.issue": "myapp-1" },
              }),
            }
          : undefined;
      yield* following(event("working"), terminalEvent("labels"));
      // Else Shep reads a gap notice, then the finish.
      expect(sourceStatus()).toBe("working");
      yield* following(event("working"), terminalEvent("labels"), statusEvent("blocked"), statusEvent("done"));
      // hc already says done, so the block is stale by the time it would be sent.
      expect(kinds()).toEqual(["finished"]);
      expect(sourceStatus()).toBe("done");
    }));

  test("events and source rows name hc's turn: a finish seen again is the same, a later one is not", () =>
    Effect.gen(function* () {
      const turns = () => [events().map((e) => e.agent.turn), source().desks[0]?.agent.turn];
      // The finish is queued before hc's turn event says which turn it ended.
      // Simon looks at it: the same finish. A new follower's snapshot says so too.
      yield* following(event("working", 2), statusEvent("done"), turnEvent(3, "done"), statusEvent("idle"));
      expect(turns()).toEqual([[3], 3]);
      clearInbox();
      yield* following(event("idle", 3));
      expect(turns()).toEqual([[], 3]);
      // It works again and finishes while no follower runs: a later turn.
      yield* following(event("done", 4));
      expect(turns()).toEqual([[], 4]);
    }));

  test("a block and the finish right after it share hc's turn; a flicker hc counted still moves it", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["Allow this command?"]);
      yield* following(event("working", 0), statusEvent("blocked"), turnEvent(1, "blocked"), statusEvent("done"));
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([
        ["blocked", 1],
        ["finished", 1],
      ]);
      clearInbox();
      // hc no longer shows the block, so it is not sent, but hc counted the turn.
      hcDesk(["working"]);
      yield* following(
        event("working", 0),
        statusEvent("blocked"),
        turnEvent(1, "blocked"),
        statusEvent("working"),
        statusEvent("done"),
      );
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([["finished", 2]]);
      expect(source().desks[0]?.agent.turn).toBe(2);
      clearInbox();
      // A stale block, then done: hc leaves the turn where the block put it.
      hcDesk(["done"]);
      yield* following(event("working", 0), statusEvent("blocked"), turnEvent(1, "blocked"), statusEvent("done"));
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([["finished", 1]]);
      expect(source().desks[0]?.agent.turn).toBe(1);
    }));

  test("a finish takes its turn from hc's turn event, though a lookup ran ahead of the stream", () =>
    Effect.gen(function* () {
      // Met on a status event by a lookup that already says done at turn 1.
      hcDesk(["done"]);
      yield* following(
        empty,
        statusEvent("working"),
        statusEvent("done"),
        turnEvent(1, "done"),
        statusEvent("working"),
        statusEvent("done"),
        turnEvent(2, "done"),
      );
      expect(events().map((e) => e.agent.turn)).toEqual([1, 2]);
      expect(source().desks[0]?.agent.turn).toBe(2);
    }));

  test("a finish whose turn only hc get gave waits for hc's turn event", () =>
    Effect.gen(function* () {
      // Labelled an agent mid-turn: the lookup says working at turn 0.
      const t9 = hcDesk(["working"]);
      t9.turn = 0;
      yield* following(empty, terminalEvent("labels"), statusEvent("done"), turnEvent(1, "done"));
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 1 });
      // hc get answers each lookup with the next of these.
      const lookups = (...answers: Array<[string, number]>) => {
        hcAnswer = (args) => {
          if (args[0] !== "get") {
            return undefined;
          }
          const [status, turn] = answers.shift() ?? ["none left", 0];
          return {
            stdout: JSON.stringify({
              address: "t9",
              state: "live",
              cwd: desk,
              turn,
              status: { state: status, app: "pi" },
              labels: { "bercail.role": "agent", "bercail.space": "sp1" },
            }),
          };
        };
      };
      // Two lookups and no status event yet: the row is the last lookup's, its turn too.
      lookups(["working", 0], ["done", 1]);
      yield* following(empty, terminalEvent("labels"), terminalEvent("labels"));
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 1 });
      // Blocked at turn 1 by the last lookup, then done: hc sends no turn event,
      // and the finish is the block's turn.
      lookups(["blocked", 0], ["blocked", 1]);
      yield* following(empty, terminalEvent("labels"), terminalEvent("labels"), statusEvent("done"));
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 1 });
      // Once the stream gave a status, a lookup ahead of it does not move its turn.
      lookups(["blocked", 1], ["blocked", 2]);
      yield* following(empty, terminalEvent("labels"), statusEvent("done"), terminalEvent("labels"));
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 1 });
      // The stream gave a turn but no status it took (a block hc no longer
      // shows): a row from a lookup is still the lookup's status and turn.
      lookups(["working", 1], ["done", 2]);
      yield* following(event("blocked", 1), terminalEvent("labels"));
      expect(source().desks[0]?.agent).toMatchObject({ status: "done", turn: 2 });
      // A lookup ahead of the stream, and the stream ends before the turn event:
      // no event and no done row, so the next snapshot brings it back at hc's turn.
      hcDesk(["done"]);
      yield* following(empty, statusEvent("working"), statusEvent("done"));
      expect(kinds()).toEqual([]);
      expect(sourceStatus()).toBe("working");
    }));

  test("a finish from a turn the stream gave is queued at once, so a resync or hc's end cannot drop it", () =>
    Effect.gen(function* () {
      yield* following(event("working", 0), statusEvent("done"), missed(event("working", 1)));
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([["finished", 1]]);
      clearInbox();
      // A held finish, then a resync that finds the desk working again: the
      // snapshot's turn is the held one's.
      hcDesk(["done"]);
      yield* following(empty, statusEvent("working"), statusEvent("done"), missed(event("working", 1)));
      expect(events().map((e) => [e.kind, e.agent.turn])).toEqual([["finished", 1]]);
    }));

  test("a replayed turn event does not move the turn the next finish counts from", () =>
    Effect.gen(function* () {
      yield* following(
        event("working", 1),
        statusEvent("done", "t9", 10),
        turnEvent(2, "done", "t9", 11),
        statusEvent("working", "t9", 12),
        turnEvent(1, "done", "t9", 8),
        statusEvent("done", "t9", 13),
        turnEvent(3, "done", "t9", 14),
      );
      expect(events().map((e) => e.agent.turn)).toEqual([2, 3]);
    }));

  test("a desk that has not worked yet is not projected idle, so Shep reconstructs no finish", () =>
    Effect.gen(function* () {
      yield* following(event("idle", 0));
      expect(source().desks).toEqual([]);
      // Met after the snapshot: hc get says idle, turn 0.
      const t9 = hcDesk(["idle"]);
      t9.turn = 0;
      yield* following(empty, terminalEvent("created"));
      expect(source().desks).toEqual([]);
      // Idle after three turns, by that same lookup: a finish Shep may reconstruct.
      t9.turn = 3;
      yield* following(empty, terminalEvent("created"));
      expect(sourceStatus()).toBe("idle");
      t9.turn = 0;
      // Met by a lookup that says working, before the stream's startup idle comes.
      t9.statuses = ["working"];
      yield* following(empty, terminalEvent("created"), statusEvent("idle", "t9", 21));
      expect(source().desks).toEqual([]);
      // A lookup ahead of the stream says working: the stream's idle is still Pi starting.
      yield* following(event("idle", 0), terminalEvent("labels"));
      expect(source().desks).toEqual([]);
      // Once it has worked, idle is current and Shep may reconstruct from it.
      yield* following(event("working", 0), statusEvent("idle"));
      expect(sourceStatus()).toBe("idle");
      yield* following(event("idle", 1));
      expect(sourceStatus()).toBe("idle");
    }));
});

// Inputs off the usual path, where the follower must still answer as the bash
// one did (or, where noted, better).
describe("inputs off the usual path", () => {
  test("the last matching handoff wins past non-objects but not a parse error", () =>
    Effect.gen(function* () {
      const record = (issue: string) => JSON.stringify({ path: desk, issue });
      writeFileSync(
        join(state, "bercail/handoffs.jsonl"),
        [record("old"), "5", "1e400", "[]", '"text"', "null", record("current"), "bad", record("late")].join("\n"),
      );
      expect((yield* deskInfo(desk, "pi")).issue).toBe("current");
    }));

  test("sequence numbers past 2^53 keep their own digits", () =>
    Effect.gen(function* () {
      // Spliced in as text: a JS number would round them before hc's line exists.
      const big = (status: string, digits: string) =>
        statusEvent(status, "t9", 1).replace('"seq":1', `"seq":${digits}`);
      yield* following(event("working"), big("working", "9007199254740992"), big("done", "9007199254740993"));
      expect(events().map((e) => e.event_id.split(":")[2]?.split(".")[1])).toEqual(["9007199254740993"]);
    }));

  test("a lookup hc answers with a failing exit is not trusted, whatever it printed", () =>
    Effect.gen(function* () {
      hcAnswer = (args) =>
        args[0] === "get"
          ? {
              exitCode: 2,
              stdout: JSON.stringify({
                address: "t9",
                state: "live",
                status: { state: "blocked" },
                labels: { "bercail.role": "agent" },
              }),
            }
          : undefined;
      yield* following(empty, statusEvent("working"), statusEvent("done", "t9", 2));
      expect(kinds()).toEqual([]);
      expect(source().desks).toEqual([]);
    }));

  test("a block whose pid hc gives as empty is stale", () =>
    Effect.gen(function* () {
      hcAnswer = (args) =>
        args[0] === "read"
          ? { stdout: JSON.stringify({ text: "prompt" }) }
          : args[0] === "get"
            ? {
                stdout: JSON.stringify({
                  address: "t9",
                  state: "live",
                  pid: "",
                  status: { state: "blocked" },
                  labels: { "bercail.role": "agent" },
                }),
              }
            : undefined;
      yield* following(event("working"), statusEvent("blocked"));
      expect(kinds()).toEqual([]);
      expect(sourceStatus()).toBe("working");
    }));

  test("a prompt's name ignores NUL bytes on the screen, as bash read it", () =>
    Effect.gen(function* () {
      hcDesk(["blocked"], ["a\u0000b"]);
      yield* following(event("working"), statusEvent("blocked"));
      // sha256("ab"): the name a running prompt had before the port.
      expect(readdirSync(inbox())).toEqual(["t9_blocked_4242.fb8e20fc2e4c3f24.json"]);
    }));

  test("a result file holding null is an empty result", () =>
    Effect.gen(function* () {
      mkdirSync(join(desk, ".bercail"), { recursive: true });
      writeFileSync(join(desk, ".bercail/handoff-result.json"), "null\n");
      expect((yield* deskInfo(desk, "pi")).result).toEqual({ status: null, summary: "", session_id: null });
    }));

  test("source rows sort by code point, as jq sorts them", () =>
    Effect.gen(function* () {
      const agent = (address: string) => ({
        address,
        state: "live",
        status: { state: "done" },
        turn: 1,
        labels: { "bercail.role": "agent" },
      });
      yield* following(JSON.stringify({ terminals: [agent("\u{10000}"), agent("\ue000"), agent("t9")] }));
      expect(source().desks.map((d) => d.agent.address)).toEqual(["t9", "\ue000", "\u{10000}"]);
    }));
});

describe("bercail notify", () => {
  // The CLI as a person runs it: bin/bercail hands notify to the compiled
  // bercail, here a clone's src/main.ts, with a stand-in hc on PATH.
  // A stand-in hc on PATH that runs this sh, and bercail with it.
  const standIn = (hc: string) => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/hc"), `#!/bin/sh\n${hc}\n`, { mode: 0o755 });
  };
  const cli = (args: ReadonlyArray<string>, hc: string) => {
    standIn(hc);
    const bin = join(dir, "bin");
    return spawnSync("bash", [join(ROOT, "bin/bercail"), ...args], {
      env: {
        ...process.env,
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HERDR_APP_BIN: join(dir, "no-herdr-app"),
      },
      encoding: "utf8",
    });
  };

  posixOnly("bercail notify run fails when hc events does, and bare or removed commands fail", () => {
    const crashed = cli(["notify", "run"], "exit 23");
    expect(crashed.status).not.toBe(0);
    expect(crashed.stderr).toContain("bercail notify: hc events stopped: hc exited 23");
    for (const args of [["notify"], ["notify", "add", "bot"], ["notify", "status"]]) {
      expect(cli(args, "exit 1").status, args.join(" ")).not.toBe(0);
    }
  });

  // bercail update ends the live follower so the desk mod starts it on the new
  // code. Like hc, killing a --rm terminal removes it, and kill then answers
  // not_found (exit 3); one that outlives its kill is reported, and never fails update.
  posixOnly("update restarts the live follower, and says so when it outlives its kill", () => {
    const restart = (unkillable: boolean) => {
      const killed = join(dir, "killed");
      const hc = `case "$1" in
  kill) printf '%s\\n' "$2" >>"${killed}"; exit 3 ;;
  get) [ -s "${killed}" ] && [ -z "${unkillable ? "1" : ""}" ] && exit 3; printf '{"state":"live"}\\n' ;;
esac`;
      standIn(hc);
      // An older CLI can't handle the restart. Exercise the bootstrap even with Node installed.
      writeFileSync(join(dir, "bin/node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const script = 'for lib in common detect shep; do source "$1/lib/$lib.sh"; done; notify_restart_follower';
      return spawnSync("bash", ["-c", script, "_", ROOT], {
        env: { ...process.env, PATH: `${join(dir, "bin")}:/usr/bin:/bin` },
        encoding: "utf8",
      });
    };
    const done = restart(false);
    expect(readFileSync(join(dir, "killed"), "utf8")).toBe("bercail-notify\n");
    expect(done.stdout).toBe("restarted the notify follower (hc terminal bercail-notify)\n");
    rmSync(join(dir, "killed"));
    const stuck = restart(true);
    expect(stuck.status).toBe(0);
    expect(stuck.stderr).toBe("could not restart the notify follower; run: hc kill bercail-notify\n");
  });

  // Drive the update caller with stand-ins for deployment and the routine restart.
  // Log both the compiled steps and hc calls to catch a second attempt in Bash.
  const get = "get bercail-notify --json\n";
  const restart = `${get}kill bercail-notify\n${get}`;
  const success = "restarted the notify follower (hc terminal bercail-notify)\n";
  const warning = "could not restart the notify follower; run: hc kill bercail-notify\n";
  for (const [scenario, calls, stdout, stderr] of [
    ["not live", get, "", ""],
    ["invalid JSON", get, "", ""],
    ["failed get with live output", get, "", ""],
    ["gone despite kill error", restart, success, ""],
    ["live despite kill success", restart, "", warning],
    ["compiled process fails after restart", restart, success, ""],
  ] as const) {
    it.skipIf(process.platform !== "linux")(`Linux update follower: ${scenario}`, (ctx) => {
      mkdirSync(join(dir, "tmp"));
      const shell = isolateCli(ctx);
      shell.needCompiled(ctx);
      const { home, env, stub, log } = shell;
      env.BERCAIL_LIB = home;
      env.INSTALL_SRC = ROOT;
      env.HC_BIN = join(shell.dir, "bin/follower-hc");
      env.SCENARIO = scenario;
      writeFileSync(
        join(home, "common.sh"),
        `source "$ROOT/lib/common.sh"
source "$ROOT/lib/detect.sh"
source "$ROOT/lib/shep.sh"
BERCAIL_LIBS=()
deploy_bash_runtime() { :; }
deploy_configs() { :; }
deploy_omarchy_integration() { :; }
install_shell_integration() { :; }
show_summary() { :; }`,
      );
      writeFileSync(join(home, "routine.sh"), 'routine_restart_loop() { echo routine >>"$LOG"; }');
      env.NODE = process.execPath;
      stub(
        "node",
        `if [ "$3" = restart-follower ]; then
  echo "$4" >>"$LOG"
  if [ "$4" = run ] && [ "$SCENARIO" = 'compiled process fails after restart' ]; then
    "$NODE" "$@"
    exit 19
  fi
fi
exec "$NODE" "$@"`,
      );
      stub(
        "follower-hc",
        `echo "$*" >>"$LOG"
# jq must be able to reject bad input even if a helper keeps hc's streams open.
[ /proc/self/fd/2 -ef /dev/null ] || echo 'stderr not discarded' >>"$LOG"
[ "$1" != get ] || [ -p /proc/self/fd/1 ] || echo 'no pipe to jq' >>"$LOG"
echo diagnostic >&2
if [ "$1" = kill ]; then
  echo ignored
  touch "$HOME/killed"
  [ "$SCENARIO" = 'live despite kill success' ] || exit 3
  exit 0
fi
case "$SCENARIO" in
  'not live') echo '{"state":"exited"}'; exit 0 ;;
  'invalid JSON') echo '{'; exit 0 ;;
  'failed get with live output') echo '{"state":"live"}'; exit 3 ;;
  'live despite kill success') ;;
  *) [ ! -f "$HOME/killed" ] || exit 3 ;;
esac
echo '{"state":"live"}'`,
      );
      const result = spawnSync("bash", [join(ROOT, "bin/bercail"), "update"], { env, encoding: "utf8" });
      expect(result).toMatchObject({ status: 0, stdout, stderr });
      expect(readFileSync(log, "utf8")).toBe(`probe\nrun\n${calls}routine\n`);
    });
  }

  posixOnly("bercail notify run puts a finished desk in Shep's inbox", () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(dir, "stream.jsonl"), `${event("working")}\n${statusEvent("done")}\n`);
    writeFileSync(join(bin, "hc"), `#!/bin/sh\n[ "$1" = events ] || exit 1\ncat "${join(dir, "stream.jsonl")}"\n`, {
      mode: 0o755,
    });
    execFileSync("bash", [join(ROOT, "bin/bercail"), "notify", "run"], {
      env: {
        ...process.env,
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HERDR_APP_BIN: join(dir, "no-herdr-app"),
      },
      encoding: "utf8",
    });
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      kind: "finished",
      agent: { address: "t9" },
      space: { checkout_path: desk },
      desk: { issue: "myapp-1" },
      text: "myapp-1: Fix the login. Desk t9 finished.",
    });
  });
});
