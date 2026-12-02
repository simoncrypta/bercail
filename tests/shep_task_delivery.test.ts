import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { followUpWatch, startTicks } from "../config/pi/extensions/bercail-desk.ts";

describe("original-session delegated work", () => {
  let dir: string;
  let file: string;
  let ctx: any;
  let pi: any;
  let request: any;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "task-work-"));
    for (const key of [
      "HOME",
      "XDG_STATE_HOME",
      "XDG_DATA_HOME",
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_RUNTIME_DIR",
      "TMPDIR",
    ])
      vi.stubEnv(key, join(dir, key));
    vi.stubEnv("HC_TERMINAL_ID", "t9");
    execFileSync("git", ["init", "-q", "-b", "fix", join(dir, "work")]);
    file = join(process.env.XDG_STATE_HOME!, "bercail/desk-follow-ups/t9/one.json");
    mkdirSync(join(file, ".."), { recursive: true });
    request = {
      issue: "app-1",
      request: { id: "r1", outcome: "publish", stage: "autopilot" },
      delivery: "queued",
      authority: false,
      owner: {
        desk: "t9",
        space: "sp1",
        cwd: join(dir, "work"),
        branch: "fix",
        pid: process.pid,
        start_ticks: startTicks(readFileSync("/proc/self/stat", "utf8")),
        session: "original",
      },
    };
    writeFileSync(file, JSON.stringify(request));
    const record = join(process.env.XDG_STATE_HOME!, "bercail/desk-sessions/t9.json");
    mkdirSync(join(record, ".."), { recursive: true });
    writeFileSync(
      record,
      JSON.stringify({
        address: "t9",
        cwd: join(dir, "work"),
        session: "original",
        space: "sp1",
        issue: "app-1",
        pid: process.pid,
      }),
    );
    ctx = {
      cwd: join(dir, "work"),
      isIdle: () => false, // the desk is mid-run
      sessionManager: { getSessionId: () => "original", getSessionFile: () => "/saved.jsonl" },
    };
    pi = { sendMessage: vi.fn() };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

  test("a busy desk gets a follow-up at its next turn, as custom DATA in the same session, once", () => {
    const watch = followUpWatch(pi, ctx);
    watch();
    watch();
    expect(pi.sendMessage).toHaveBeenCalledTimes(1);
    const [message, options] = pi.sendMessage.mock.calls[0];
    expect(message.customType).toBe("bercail-task-work");
    expect(message.details.authority).toBe(false);
    expect(message.content).toContain("not a human answer or authorization");
    // steer: after the tool calls running now, before the next model call; not
    // followUp, which waits until the desk has finished its work.
    expect(options).toEqual({ triggerTurn: true, deliverAs: "steer" });
    expect(read(file).delivery).toBe("submitted");
    expect(ctx.sessionManager.getSessionId()).toBe("original");
  });

  test("a follow-up waits out a busy desk's detached HEAD, as in a rebase, then goes once", () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: ctx.cwd, stdio: "pipe" });
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "t");
    git("switch", "-q", "--detach", "HEAD");
    const watch = followUpWatch(pi, ctx);
    watch();
    expect(read(file).delivery).toBe("queued");
    expect(pi.sendMessage).not.toHaveBeenCalled();
    git("switch", "-q", "fix");
    watch();
    expect(read(file).delivery).toBe("submitted");
    expect(pi.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("a stack follow-up waits for the checkout branch dispatch verified, then steers the original session once", () => {
    const branch = (name: string) =>
      execFileSync("git", ["symbolic-ref", "HEAD", `refs/heads/${name}`], { cwd: ctx.cwd, stdio: "pipe" });
    writeFileSync(file, JSON.stringify({ ...request, checkout_branch: "fix-2" }));
    const watch = followUpWatch(pi, ctx);
    branch("other");
    watch();
    expect(pi.sendMessage).not.toHaveBeenCalled();
    expect(read(file).delivery).toBe("queued");

    branch("fix-2");
    watch();
    watch();
    expect(pi.sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        customType: "bercail-task-work",
        details: expect.objectContaining({ requestId: "r1", authority: false }),
      }),
      { triggerTurn: true, deliverAs: "steer" },
    );
    expect(read(file)).toMatchObject({ delivery: "submitted", owner: { branch: "fix", session: "original" } });
  });

  test("a later follow-up cannot overtake an earlier one waiting for its checkout branch", () => {
    const branch = (name: string) =>
      execFileSync("git", ["symbolic-ref", "HEAD", `refs/heads/${name}`], { cwd: ctx.cwd });
    const next = join(file, "..", "two.json");
    writeFileSync(file, JSON.stringify({ ...request, checkout_branch: "fix-2" }));
    writeFileSync(next, JSON.stringify({ ...request, request: { ...request.request, id: "r2" } }));
    const watch = followUpWatch(pi, ctx);
    watch();
    expect(pi.sendMessage).not.toHaveBeenCalled();
    expect(read(next).delivery).toBe("queued");

    branch("fix-2");
    watch();
    branch("fix");
    watch();
    expect(pi.sendMessage.mock.calls.map(([message]: any[]) => message.details.requestId)).toEqual(["r1", "r2"]);
  });

  test("a session replaced on another branch makes the follow-up stale, not queued for ever", () => {
    execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/elsewhere"], { cwd: ctx.cwd });
    const record = join(process.env.XDG_STATE_HOME!, "bercail/desk-sessions/t9.json");
    writeFileSync(record, JSON.stringify({ ...read(record), session: "replacement" }));
    ctx.sessionManager.getSessionId = () => "replacement";
    followUpWatch(pi, ctx)();
    expect(pi.sendMessage).not.toHaveBeenCalled();
    expect(read(file).delivery).toBe("stale");
  });

  test("an uncertain send is never automatically replayed, including after restart", () => {
    pi.sendMessage.mockImplementation(() => {
      throw new Error("response lost");
    });
    followUpWatch(pi, ctx)();
    expect(read(file).delivery).toBe("unknown");
    followUpWatch(pi, ctx)();
    expect(pi.sendMessage).toHaveBeenCalledTimes(1);
  });

  test.each(["session", "pid", "start_ticks", "cwd", "space"])(
    "a replacement %s cannot take the original request",
    (field) => {
      request.owner[field] = field === "pid" ? 1 : "replacement";
      writeFileSync(file, JSON.stringify(request));
      followUpWatch(pi, ctx)();
      expect(read(file).delivery).toBe("stale");
      expect(pi.sendMessage).not.toHaveBeenCalled();
    },
  );
});
