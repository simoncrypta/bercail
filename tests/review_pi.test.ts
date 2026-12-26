// review.ts's rules with no Pi installed: what the reviewer may read, and which
// desk requests it takes.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { decide, inside as isInside, take } from "../bstack/pi/extensions/review.ts";

let dir: string;
let stack: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-pi-"));
  stack = join(dir, "stack");
  mkdirSync(join(stack, "pr-7/abc/source"), { recursive: true });
  writeFileSync(join(stack, "pr-7/abc/diff.patch"), "+x\n");
  symlinkSync("/etc", join(stack, "escape"));
  symlinkSync("/etc", join(stack, "@only"));
  symlinkSync("/etc", join(stack, "my escape"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// [why, tool, input]: decide() returns null for an allowed call, a reason for a blocked one.
const inside: [string, string, Record<string, string>][] = [
  ["a file in the stack dir", "read", { path: "pr-7/abc/diff.patch" }],
  ["grep with no path searches the stack dir", "grep", { pattern: "x" }],
  ["ls with no path lists the stack dir", "ls", {}],
  ["find under the stack dir", "find", { pattern: "*.patch", path: "pr-7" }],
  ["a leading @, which Pi before 1.11 drops", "read", { path: "@pr-7/abc/diff.patch" }],
  ["a missing file inside is still inside", "read", { path: "pr-7/abc/missing.txt" }],
];
const outside: [string, string, Record<string, string>][] = [
  ["an absolute path outside", "read", { path: "/etc/hostname" }],
  ["a relative path out of the stack dir", "read", { path: "../outside" }],
  ["~ is home, outside the stack dir", "read", { path: "~/.ssh/id_ed25519" }],
  ["a symlink out of the stack dir", "read", { path: "escape/hostname" }],
  ["grep over /", "grep", { pattern: "x", path: "/" }],
  ["a file:// URL outside", "read", { path: "file:///etc/hostname" }],
  ["a name with a leading @, which Pi 1.11 keeps", "read", { path: "@only/hostname" }],
  ["a Unicode space, which Pi may read as a space", "read", { path: "my\u00a0escape/hostname" }],
];

describe("the reviewer reads only the stack dir", () => {
  test("a read, grep, find or ls inside the stack dir is allowed", () => {
    for (const [why, tool, input] of inside) expect(decide(stack, tool, input), why).toBeNull();
  });

  test("one that leaves the stack dir, by path, ~, or symlink, is blocked", () => {
    for (const [why, tool, input] of outside) expect(decide(stack, tool, input), why).not.toBeNull();
  });

  test("an absolute path in a stack dir whose folder holds an accent, an apostrophe or AM. is allowed", () => {
    for (const name of ["Jos\u00e9", "Simon's", "9 AM.d"]) {
      const root = join(dir, name);
      mkdirSync(root);
      expect(decide(root, "read", { path: join(root, "diff.patch") }), name).toBeNull();
    }
  });

  test("bash, write and edit are not reviewer tools", () => {
    for (const [tool, input] of [
      ["bash", { command: "ls" }],
      ["write", { path: "x" }],
      ["edit", { path: "x" }],
    ] as const)
      expect(decide(stack, tool, input), tool).not.toBeNull();
  });

  test("an empty path is the stack dir; a sibling with the same prefix is outside", () => {
    expect(decide(stack, "ls", { path: "" })).toBeNull();
    expect(isInside(stack, stack)).toBe(true);
    expect(isInside(stack, `${stack}-other`)).toBe(false);
  });
});

describe("review desk dispatch", () => {
  const key = Symbol.for("bercail.fallback.pin");
  const sol = "openai/gpt-6.2-sol";
  const astra = "openai/gpt-6.3-astra";
  const profile = () => join(dir, "pi");
  function requestMode(gptOnly: boolean) {
    const config = join(dir, ".config/bercail");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.toml"), `[bstack]\ngpt_only = ${gptOnly} # requested mode\n`);
  }
  function publish(pin: string | null, model: string | null) {
    const argv = model ? ["pi", "--model", `${model}:high`, "-e", "review.ts"] : ["pi", "-e", "review.ts"];
    writeFileSync(join(profile(), "review.json"), JSON.stringify(argv));
    writeFileSync(
      join(profile(), "models"),
      pin
        ? `gpt_only=true\ngpt=${astra}#high\njudge=${pin}#high\n`
        : `claude=\nfable=\ngpt=${astra}\nopencode=o/kimi\nsonnet=c/sonnet\nglm=o/glm\n`,
    );
  }
  afterEach(() => {
    Reflect.deleteProperty(globalThis, key);
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  async function desk(pin: string | null, model: string | null) {
    vi.stubEnv("HOME", dir);
    mkdirSync(join(dir, "lib"));
    for (const script of ["pi-log.sh", "toml.sh"]) {
      copyFileSync(new URL(`../lib/${script}`, import.meta.url), join(dir, "lib", script));
    }
    mkdirSync(join(profile(), "extensions"), { recursive: true });
    const file = join(profile(), "extensions/review.ts");
    for (const name of ["review.ts", "guard.ts", "model-pin.ts"])
      copyFileSync(new URL(`../bstack/pi/extensions/${name}`, import.meta.url), join(profile(), "extensions", name));
    const review = (await import(file)).default;
    publish(pin, model);
    vi.useFakeTimers();
    if (pin) Reflect.set(globalThis, key, pin);
    let idle = false;
    const handlers = new Map<string, (...args: any[]) => void>();
    const sendUserMessage = vi.fn();
    const abort = vi.fn();
    const ctx = {
      abort,
      cwd: stack,
      hasUI: true,
      model: { provider: "openai", id: (model ?? sol).split("/")[1]! },
      sessionManager: { getSessionId: () => "session" },
      isIdle: () => idle,
      hasPendingMessages: () => false,
    };
    const identity = () => JSON.parse(readFileSync(join(stack, "desk/pi.json"), "utf8"));
    review({ on: handlers.set.bind(handlers), sendUserMessage });
    handlers.get("session_start")!({}, ctx);
    const reviewer = identity();
    expect(reviewer).toEqual({ pid: process.pid, session: "session", model: model ?? sol, pin });
    return {
      abort,
      sendUserMessage,
      queue(prompt: string) {
        const out = join(stack, prompt === "summary" ? "summary.jsonl" : "pr-7/abc/pass.jsonl");
        writeFileSync(join(stack, "desk/inbox/1.json"), JSON.stringify({ pid: process.pid, prompt, out, reviewer }));
        vi.advanceTimersByTime(500);
        expect(sendUserMessage).not.toHaveBeenCalled();
        return out;
      },
      select(id: string) {
        ctx.model.id = id;
        handlers.get("model_select")!({ model: ctx.model }, ctx);
        expect(identity()).toEqual({ ...reviewer, model: `openai/${id}` });
      },
      answer(...models: string[]) {
        for (const model of models) {
          const message = { role: "assistant", provider: "openai", model, stopReason: "stop", content: [] };
          handlers.get("agent_end")!({ messages: [message] }, ctx);
        }
        handlers.get("agent_settled")!({ aborted: false }, ctx);
      },
      finish() {
        idle = true;
        vi.advanceTimersByTime(500);
        idle = false;
      },
    };
  }

  test("the review desk publishes its actual selection and refuses requests for a previous selection", async () => {
    const host = await desk(sol, sol);
    const out = host.queue("pass");
    host.select("gpt-6.3-astra");
    host.finish();
    expect(host.sendUserMessage).not.toHaveBeenCalled();
    expect(readFileSync(out, "utf8")).toContain('"type":"agent_settled"');
    host.select("gpt-6.2-sol");
    host.queue("retry");
    host.finish();
    expect(host.sendUserMessage).toHaveBeenCalledWith("retry");
  });

  test("shell startup output cannot fill the review desk's profile check buffer", async () => {
    requestMode(true);
    const host = await desk(sol, sol);
    const helper = join(dir, "lib/pi-log.sh");
    writeFileSync(helper, `printf '%1100000s' banner\n${readFileSync(helper, "utf8")}`);
    host.queue("pass");
    host.finish();
    expect(host.sendUserMessage).toHaveBeenCalledExactlyOnceWith("pass");
  });

  test("the review desk takes a newer Sol, but no pair across two logins", async () => {
    const newer = "openai/gpt-6.4-sol";
    const host = await desk(newer, newer);
    host.queue("pass");
    host.finish();
    expect(host.sendUserMessage).toHaveBeenCalledExactlyOnceWith("pass");
    host.answer("gpt-6.4-sol");
    host.sendUserMessage.mockClear();
    host.queue("retry");
    writeFileSync(join(profile(), "models"), `gpt_only=true\ngpt=openai-codex/gpt-6.3-astra\njudge=${newer}\n`);
    host.finish();
    expect(host.sendUserMessage).not.toHaveBeenCalled();
  });

  test.each(["pass", "summary"])("a manual switch cannot count another model's %s as Sol's review", async (prompt) => {
    const host = await desk(sol, sol);
    const out = host.queue(prompt);
    host.finish();
    expect(host.sendUserMessage).toHaveBeenCalledWith(prompt);
    host.select("gpt-6.3-astra");
    host.select("gpt-6.2-sol");
    host.answer("gpt-6.3-astra", "gpt-6.2-sol");
    const events = readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.at(-2)).toMatchObject({ type: "message_end", message: { stopReason: "error" } });
    expect(events.at(-1)).toMatchObject({ type: "agent_settled" });
  });

  test("a cancel file ends the turn the desk took for a caller that stopped, and goes with it", async () => {
    const host = await desk(sol, sol);
    const cancel = `${host.queue("pass")}.cancel`;
    host.finish();
    expect(host.abort).not.toHaveBeenCalled();
    writeFileSync(cancel, "");
    vi.advanceTimersByTime(500);
    expect(host.abort).toHaveBeenCalledOnce();
    host.answer("gpt-6.2-sol");
    expect(existsSync(cancel)).toBe(false);
  });

  test.each([null, sol])("a disabled profile stops a queued request (pin: %s)", async (pin) => {
    const host = await desk(pin, sol);
    const out = host.queue("pass");
    writeFileSync(join(profile(), "models"), "gpt_only=true\n");
    host.finish();
    expect(host.sendUserMessage).not.toHaveBeenCalled();
    expect(readFileSync(out, "utf8")).toContain('"type":"agent_settled"');
  });

  for (const prompt of ["pass", "summary"]) {
    test(`queued ${prompt} stops when GPT-only is requested but invalidation left both mixed files intact`, async () => {
      requestMode(false);
      const host = await desk(null, astra);
      const out = host.queue(prompt);
      requestMode(true);
      host.finish();
      expect(host.sendUserMessage).not.toHaveBeenCalled();
      expect(readFileSync(out, "utf8")).toContain('"type":"agent_settled"');
    });
    test.each([
      ["mixed to GPT-only", null, sol, sol, sol],
      ["GPT-only to mixed", sol, sol, null, sol],
      ["new mixed reviewer", null, astra, null, sol],
    ] as const)(`queued ${prompt} refuses a changed profile: %s`, async (_, pin, model, nextPin, nextModel) => {
      const host = await desk(pin, model);
      const out = host.queue(prompt);
      publish(nextPin, nextModel);
      host.finish();
      expect(host.sendUserMessage).not.toHaveBeenCalled();
      expect(readFileSync(out, "utf8")).toContain('"type":"agent_settled"');
    });
    test.each([
      ["mixed", null, astra],
      ["Pi default", null, null],
      ["GPT-only", sol, sol],
    ] as const)(`queued ${prompt} accepts a stable profile: %s`, async (_, pin, model) => {
      if (model) requestMode(pin !== null);
      const host = await desk(pin, model);
      const out = host.queue(prompt);
      host.finish();
      expect(host.sendUserMessage).toHaveBeenCalledExactlyOnceWith(prompt);
      host.answer((model ?? sol).split("/")[1]!);
      const lines = readFileSync(out, "utf8").trim().split("\n");
      expect(JSON.parse(lines.at(-2)!)).toMatchObject({ type: "message_end", message: { stopReason: "stop" } });
    });
  }
});

describe("the desk takes live, well-formed requests in order", () => {
  let inbox: string;
  let out: string;

  beforeEach(() => {
    inbox = join(stack, "desk/inbox");
    mkdirSync(inbox, { recursive: true });
    out = join(stack, "pr-7/abc/pass.jsonl");
    const dead = spawnSync("true").pid;
    writeFileSync(join(inbox, "1-dead.json"), JSON.stringify({ prompt: "p", out, pid: dead }));
    writeFileSync(join(inbox, "2-bad.json"), "{not json");
    writeFileSync(
      join(inbox, "3-outside.json"),
      JSON.stringify({ prompt: "p", out: "/tmp/elsewhere.jsonl", pid: process.pid }),
    );
    writeFileSync(join(inbox, "4-empty.json"), JSON.stringify({ prompt: "", out, pid: process.pid }));
    writeFileSync(join(inbox, "5-ok.json"), JSON.stringify({ prompt: "review", out, pid: process.pid }));
    writeFileSync(join(inbox, "6-next.json"), JSON.stringify({ prompt: "next", out, pid: process.pid }));
    writeFileSync(join(inbox, "notes.txt"), "not a request");
  });

  test("the oldest live request is taken; a dead caller, bad JSON, an out file outside, and an empty prompt are dropped", () => {
    expect(take(stack)).toMatchObject({ name: "5-ok.json", prompt: "review", out });
    expect(readdirSync(inbox).sort(), "a taken request leaves the inbox; the next one waits").toEqual([
      "6-next.json",
      "notes.txt",
    ]);
  });

  test("the next request is taken in its turn, then nothing; no inbox gives nothing", () => {
    take(stack);
    expect(take(stack)?.prompt).toBe("next");
    expect(take(stack)).toBeNull();
    expect(take(join(dir, "nowhere"))).toBeNull();
  });
});
