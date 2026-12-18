// Shep keeps the desk follower alive with no Herdr window. The keeper runs
// against a fake hc (HC_BIN) that logs each argv and says whether
// bercail-notify is live; the end-to-end case also runs the real follower and
// Shep's inbox on a fake `hc events` stream.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import background from "../shep/pi/background.ts";
import register from "../shep/pi/follower.ts";
import registerInbox, { TYPE } from "../shep/pi/inbox.ts";

const ROOT = join(import.meta.dirname, "..");
const RUN = [
  "run --bg --no-parent --no-notify --rm --name bercail-notify --label bercail.role=notify bash -lc",
  'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail notify run',
].join(" ");
let dir: string;
const runtimes: Record<string, (...args: any[]) => any>[] = [];

// Registers an extension on a fake Pi: its handlers, and what it sends.
function start(extension: typeof register, send = vi.fn()) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  extension({
    on: (name: string, fn: () => void) => (handlers[name] = fn),
    sendMessage: send,
    registerTool: vi.fn(),
  } as any);
  runtimes.push(handlers);
  return handlers;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shep-follower-"));
});

afterEach(async () => {
  for (const handlers of runtimes.splice(0)) await handlers.session_shutdown?.();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const calls = () =>
  existsSync(join(dir, "hc.log")) ? readFileSync(join(dir, "hc.log"), "utf8").trim().split("\n") : [];
const settle = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(done: () => boolean, ms = 2000) {
  for (let waited = 0; waited < ms && !done(); waited += 20) await settle(20);
}

describe("the keeper", () => {
  let handlers: Record<string, (...args: any[]) => any>;

  beforeEach(() => {
    writeFileSync(
      join(dir, "hc"),
      `#!/bin/sh
printf '%s\\n' "$*" >>"${dir}/hc.log"
if [ "$1" = get ]; then
  [ -e "${dir}/live" ] && { echo '{"address":"t9","name":"bercail-notify","state":"live"}'; exit 0; }
  echo '{"error":{"kind":"not_found","message":"no terminal bercail-notify"}}'; exit 1
fi
`,
    );
    chmodSync(join(dir, "hc"), 0o700);
    vi.stubEnv("HC_BIN", join(dir, "hc"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    handlers = start(register);
  });
  const settled = async (n: number) => {
    await until(() => calls().length >= n);
    await settle(100);
  };

  test("a Shep that starts with no follower live starts bercail-notify the way the desk mod does", async () => {
    handlers.session_start();
    await settled(2);
    expect(calls()).toEqual(["get bercail-notify --json", RUN]);
  });

  test("a live follower is left alone", async () => {
    writeFileSync(join(dir, "live"), "");
    handlers.session_start();
    await settled(1);
    expect(calls()).toEqual(["get bercail-notify --json"]);
  });

  test("a follower that ends while Shep runs is started again within a minute", async () => {
    writeFileSync(join(dir, "live"), "");
    handlers.session_start();
    await settled(1);
    unlinkSync(join(dir, "live"));
    vi.advanceTimersByTime(60000);
    await settled(3);
    expect(calls()).toEqual(["get bercail-notify --json", "get bercail-notify --json", RUN]);
  });

  test("a Shep that shut down no longer checks", async () => {
    writeFileSync(join(dir, "live"), "");
    handlers.session_start();
    await settled(1);
    handlers.session_shutdown();
    unlinkSync(join(dir, "live"));
    vi.advanceTimersByTime(180000);
    await settle();
    expect(calls()).toEqual(["get bercail-notify --json"]);
  });
});

// After a reboot, even the first snapshot the keeper gets from `bercail notify run`
// can be too late: the background worker finished and its terminal is gone.
test("a background Shep removed during a follower gap reaches the restarted Shep once", async () => {
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  const inbox = join(dir, "state/bercail/shep/inbox");
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(dir, "stream.jsonl"), '{"seq":1,"terminals":[]}\n');
  writeFileSync(
    join(bin, "hc"),
    `#!/bin/sh
printf '%s\\n' "$1" >>"${dir}/hc.log"
case "$1" in
  get) exit 1 ;;
  run) while [ "$1" != bash ]; do shift; done; { "$@" >"${dir}/follower.log" 2>&1; echo "$?" >"${dir}/follower.exit"; } & ;;
  events) cat "${dir}/stream.jsonl" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  symlinkSync(join(ROOT, "bin/bercail"), join(bin, "bercail"));
  // The login shell hc runs may reset PATH: put the fixture first again.
  writeFileSync(join(home, ".bash_profile"), `export PATH="${bin}:${dirname(process.execPath)}:$PATH"\n`);
  vi.stubEnv("HC_BIN", join(bin, "hc"));
  vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("HERDR_APP_BIN", join(dir, "no-herdr-app"));
  vi.stubEnv("BERCAIL_SHEP_INBOX", undefined);
  vi.stubEnv("BERCAIL_SHEP_STATE", dirname(inbox));
  vi.stubEnv("BERCAIL_ISSUE", "trail:251");
  vi.stubEnv("BERCAIL_ISSUE_TITLE", "Wait: gates on trails 243 and 248");
  vi.stubEnv("BERCAIL_BG_MAIN", join(dir, "lesentiel"));
  vi.stubEnv("HC_TERMINAL_ID", "t5pf");
  const worker = start(background);
  const finish = () => worker.agent_settled({ aborted: false }, { sessionManager: { getSessionId: () => "worker-1" } });
  await finish();
  expect(existsSync(join(inbox, "shep-bg-worker-1.json"))).toBe(true);

  vi.stubEnv("BERCAIL_SHEP_INBOX", inbox);
  const send = vi.fn();
  const ctx = {
    hasUI: false,
    isIdle: () => true,
    sessionManager: {
      getSessionId: () => "after-reboot",
      getSessionFile: () => join(dir, "after-reboot.jsonl"),
      getSessionDir: () => dir,
    },
  };
  const shep = start(registerInbox, send);
  await shep.session_start({}, ctx);
  start(register).session_start({}, ctx);
  // Once the follower has read the whole stream, drain the inbox once more.
  const exited = join(dir, "follower.exit");
  await until(() => existsSync(exited), 30000);
  // Shep drains 200 ms after the inbox changes, which a quick follower beats: wait for the drain too.
  await until(() => readdirSync(inbox).length === 0);
  await finish(); // The same settle after claim must not queue a second event.
  expect(readdirSync(inbox)).toEqual([]);
  shep.agent_settled();
  const log = join(dir, "follower.log");
  expect(send, existsSync(log) ? readFileSync(log, "utf8") : "no follower ran").toHaveBeenCalledTimes(1);
  expect(readFileSync(exited, "utf8")).toBe("0\n");
  const [message] = send.mock.calls[0];
  expect(message.customType).toBe(TYPE);
  expect(message.details).toEqual({ notices: [], events: ["shep-bg-worker-1"] });
  expect(message.content).toContain(
    "- trail:251: Wait: gates on trails 243 and 248. Background Shep t5pf finished. [event shep-bg-worker-1]",
  );
  expect(message.content).toContain(`desk t5pf, repo lesentiel, issue trail:251, checkout ${process.cwd()}`);
}, 40000);

// The 2026-12-02 trace: desks t5ks and t5m6 finished, and Shep got those
// events; they finished again while no follower ran, and Shep heard nothing,
// since the earlier event had the same desk and issue. Each follower run here
// is the real `bercail notify run` on a fake `hc events` stream, whose `hc get`
// already says done at turn 1.
const desk = (status: string, turn: number) => ({
  address: "t5ks",
  state: "live",
  status: { state: status, app: "pi" },
  turn,
  labels: { "bercail.role": "agent", "bercail.issue": "app-7" },
});
const hcEvent = (type: string, seq: number, data: object) => ({
  method: "event",
  params: { seq, terminal: "t5ks", type, data },
});
const status = (state: string, seq: number) => hcEvent("status", seq, { status: { app: "pi", state } });
const turn = (n: number, state: string, seq: number) => hcEvent("turn", seq, { state, turn: n });
// The real follower and Shep's real inbox in DIR. GET is what `hc get` says
// of the desk, and `hc read` shows the screen file.
async function gap(get: object) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "get.json"), JSON.stringify({ ...get, cwd: dir }));
  writeFileSync(join(dir, "screen"), "Allow this command?");
  writeFileSync(
    join(bin, "hc"),
    `#!/bin/sh
case "$1" in
  events) cat "${dir}/stream.jsonl" ;;
  get) cat "${dir}/get.json" ;;
  read) printf '{"text":"%s"}\\n' "$(cat "${dir}/screen")" ;;
esac
`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    HC_BIN: join(bin, "hc"),
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: join(dir, "home"),
    XDG_STATE_HOME: join(dir, "state"),
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    BERCAIL_SCRATCH_ROOT: join(dir, "scratch"),
    TMPDIR: join(dir, "tmp"),
  };
  const follower = (...lines: ReadonlyArray<object>) => {
    const inDir = (line: any) =>
      line.terminals ? { terminals: line.terminals.map((t: object) => ({ ...t, cwd: dir })) } : line;
    writeFileSync(join(dir, "stream.jsonl"), lines.map((line) => `${JSON.stringify(inDir(line))}\n`).join(""));
    execFileSync(join(ROOT, "bin/bercail"), ["notify", "run"], { env });
  };
  const inbox = join(dir, "state/bercail/shep/inbox");
  mkdirSync(inbox, { recursive: true });
  vi.stubEnv("BERCAIL_SHEP_INBOX", inbox);
  const send = vi.fn();
  const ctx = {
    hasUI: false,
    isIdle: () => true,
    sessionManager: { getSessionId: () => "s", getSessionFile: () => join(dir, "s.jsonl"), getSessionDir: () => dir },
  };
  const shep = start(registerInbox, send);
  await shep.session_start({}, ctx);
  const drained = () => {
    shep.agent_settled();
    return send.mock.calls.map(([message]) => [message.details.events.length, message.details.notices.length]);
  };
  return { follower, drained };
}

test.each([
  ["seen on the stream", [{ terminals: [desk("working", 0)] }, status("done", 2), turn(1, "done", 3)]],
  ["met by a lookup already ahead", [{ terminals: [] }, status("working", 2), status("done", 3), turn(1, "done", 4)]],
  [
    "right after a block hc no longer shows",
    [{ terminals: [desk("working", 0)] }, status("blocked", 2), turn(1, "blocked", 3), status("done", 4)],
  ],
])(
  "a desk's finish %s reaches Shep once, and its later finish in a follower gap once",
  async (_, first) => {
    const { follower, drained } = await gap(desk("done", 1));
    follower(...first);
    expect(drained()).toEqual([[1, 0]]);
    // Other followers see the same finish, as it was and once looked at: nothing new.
    follower({ terminals: [desk("done", 1)] });
    expect(drained()).toEqual([[1, 0]]);
    follower({ terminals: [desk("idle", 1)] });
    expect(drained()).toEqual([[1, 0]]);
    // The desk worked and finished again while no follower ran.
    follower({ terminals: [desk("done", 2)] });
    expect(drained()).toEqual([
      [1, 0],
      [0, 1],
    ]);
    follower({ terminals: [desk("done", 2)] });
    expect(drained()).toHaveLength(2);
  },
  40000,
);

// Shep drains between the two follower runs, as it can mid-run: it gets the
// notice from the row the follower wrote first, then the event.
test("a finish Shep got as a notice from a lookup ahead of the stream does not reach it again as its event", async () => {
  const { follower, drained } = await gap(desk("done", 1));
  // The desk is created; hc get already says done, so its row is done at turn 1.
  follower({ terminals: [] }, hcEvent("created", 2, {}));
  expect(drained()).toEqual([[0, 1]]);
  // The stream reaches the finish.
  follower({ terminals: [] }, status("working", 3), status("done", 4), turn(1, "done", 5));
  expect(drained()).toEqual([[0, 1]]);
}, 40000);

test("a block Shep got as a notice does not reach it again when the desk flickers back onto that prompt", async () => {
  const { follower, drained } = await gap({ ...desk("blocked", 1), pid: 4242 });
  follower({ terminals: [desk("blocked", 1)] });
  expect(drained()).toEqual([[0, 1]]);
  follower({ terminals: [desk("working", 1)] }, status("blocked", 2), turn(2, "blocked", 3));
  expect(drained()).toEqual([[0, 1]]);
}, 40000);

// The provider error came after the notice: news on the same prompt.
test.each([
  ["with its episode", { episode_id: "session-237:user-2" }],
  ["read from the log", { reason: "provider_safety_block" }],
])(
  "a provider error %s on a prompt Shep got as a notice still reaches it",
  async (_, error) => {
    const { follower, drained } = await gap({ ...desk("blocked", 1), pid: 4242 });
    follower({ terminals: [desk("blocked", 1)] });
    expect(drained()).toEqual([[0, 1]]);
    mkdirSync(join(dir, ".bercail"));
    writeFileSync(
      join(dir, ".bercail/handoff-result.json"),
      JSON.stringify({ issue: "app-7", status: "blocked", provider_error: { completion: "incomplete", ...error } }),
    );
    follower({ terminals: [desk("working", 1)] }, status("blocked", 2), turn(2, "blocked", 3));
    expect(drained()).toEqual([
      [0, 1],
      [1, 0],
    ]);
  },
  40000,
);

test("a desk's block reaches Shep once, and its new block prompt in a follower gap once", async () => {
  const { follower, drained } = await gap({ ...desk("blocked", 1), pid: 4242 });
  follower({ terminals: [desk("working", 0)] }, status("blocked", 2), turn(1, "blocked", 3));
  expect(drained()).toEqual([[1, 0]]);
  // Another follower sees the same prompt, after a working flicker too: nothing new.
  follower({ terminals: [desk("blocked", 1)] });
  expect(drained()).toEqual([[1, 0]]);
  follower({ terminals: [desk("blocked", 2)] });
  expect(drained()).toEqual([[1, 0]]);
  // The desk answered, worked, and stopped on a new prompt while no follower ran.
  writeFileSync(join(dir, "screen"), "Allow this other command?");
  follower({ terminals: [desk("blocked", 3)] });
  expect(drained()).toEqual([
    [1, 0],
    [0, 1],
  ]);
  follower({ terminals: [desk("blocked", 3)] });
  expect(drained()).toHaveLength(2);
}, 40000);
