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
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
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
  extension({ on: (name: string, fn: () => void) => (handlers[name] = fn), sendMessage: send } as any);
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

// The 2026-12-02 trace: Shep came back after a reboot with no follower running,
// and a background Shep it had started then finished. The fake hc runs what
// `hc run` is given (the real `bercail notify run`), and streams the worker
// going from working to done for `hc events`.
test("a Shep that comes back with no follower gets a background Shep's finish once", async () => {
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  const inbox = join(dir, "state/bercail/shep/inbox");
  mkdirSync(bin);
  mkdirSync(home);
  const worker = (status: string) => ({
    address: "t5pf",
    name: "shep-bg-lesentiel-3049-trail-251",
    state: "live",
    status: { state: status, app: "pi" },
    cwd: dir,
    title: "bg",
    labels: {
      "bercail.role": "agent",
      "bercail.shep": "bg",
      "bercail.issue": "trail:251",
      "bercail.issue_title": "Wait: gates on trails 243 and 248",
    },
  });
  writeFileSync(
    join(dir, "stream.jsonl"),
    `${JSON.stringify({ seq: 1, terminals: [worker("working")] })}\n` +
      `${JSON.stringify({ method: "event", params: { seq: 2, terminal: "t5pf", type: "status", data: { status: { app: "pi", state: "done" } } } })}\n`,
  );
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
  vi.stubEnv("BERCAIL_SHEP_INBOX", inbox);
  // The worker's folder is in this run's temp folder: the follower's scratch
  // and temp folders are elsewhere, or it takes the worker for a test's.
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", join(dir, "scratch"));
  vi.stubEnv("TMPDIR", join(dir, "tmp"));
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
  await settle(300);
  shep.agent_settled();
  const log = join(dir, "follower.log");
  expect(send, existsSync(log) ? readFileSync(log, "utf8") : "no follower ran").toHaveBeenCalledTimes(1);
  expect(readFileSync(exited, "utf8")).toBe("0\n");
  const [message] = send.mock.calls[0];
  expect(message.customType).toBe(TYPE);
  expect(message.details).toMatchObject({ notices: [] });
  expect(message.details.events).toHaveLength(1);
  expect(message.content).toContain(
    "- trail:251: Wait: gates on trails 243 and 248. Background Shep t5pf finished. [event t5pf:finished:",
  );
}, 40000);
