// What cleanup's stop reads of processes and signals (src/platform/linux/processes.ts),
// against a /proc of the test's own and one child it starts.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { onTestFinished, vi } from "vite-plus/test";
import { Processes } from "../src/platform/capabilities.ts";
import { ProcessesLinux } from "../src/platform/linux/processes.ts";

// An unmounted /proc in a chroot can still be a readable, empty directory.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readdirSync: (path: string) => (path === "/proc" ? [] : fs.readdirSync(path)) };
});

const fakeProc = (system = false) => {
  const dir = mkdtempSync(join(tmpdir(), "cleanup-stop-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  // PID's stat, with a name that could pass for fields.
  const put = (pid: number, start: number, state = "S") => {
    mkdirSync(join(dir, `${pid}`), { recursive: true });
    const rest = "0 ".repeat(15);
    const ids = state === "X" || state === "Z" ? "0 -1 -1" : "7 100 42";
    writeFileSync(join(dir, `${pid}/stat`), `${pid} (a) Z 9 9) ${state} ${ids} ${rest}${start} 0\n`);
  };
  const running = Effect.flatMap(Processes, (processes) => processes.running).pipe(
    Effect.provide(ProcessesLinux.pipe(Layer.provide(NodeServices.layer))),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(system ? {} : { BERCAIL_PROC_DIR: dir }))),
  );
  return { dir, put, running };
};

it.effect("the processes running are in pid order, with none that ended as /proc was read, and no zombie", () =>
  Effect.gen(function* () {
    const { dir, put, running } = fakeProc();
    put(1000, 5000);
    put(99, 4000);
    put(101, 5001, "Z");
    put(103, 5002, "X");
    mkdirSync(join(dir, "102"));
    mkdirSync(join(dir, "self"));
    expect((yield* running).map(({ pid, start, parent, session }) => [pid, start, parent, session])).toEqual([
      [99, "4000", 7, 42],
      [1000, "5000", 7, 42],
    ]);
  }),
);

it.effect("an unmounted /proc is not evidence that nothing runs in the worktree", () =>
  Effect.gen(function* () {
    expect((yield* Effect.exit(fakeProc(true).running))._tag).toBe("Failure");
  }),
);

it.effect("a /proc that cannot be read is a failure, not one with nothing running", () =>
  Effect.gen(function* () {
    const { dir, put, running } = fakeProc();
    put(99, 4000);
    mkdirSync(join(dir, "100"));
    symlinkSync("stat", join(dir, "100/stat"));
    expect((yield* Effect.exit(running))._tag).toBe("Failure");
    rmSync(dir, { recursive: true });
    expect((yield* Effect.exit(running))._tag).toBe("Failure");
  }),
);

it.effect("a signal goes only while the pid has the start it was found with", () =>
  Effect.gen(function* () {
    const { dir, put, running } = fakeProc();
    const child = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore" });
    onTestFinished(() => void child.kill("SIGKILL"));
    const ended = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    const pid = child.pid!;
    put(pid, 5000);
    const [found] = yield* running;
    expect(found?.start).toBe("5000");
    put(pid, 5001);
    expect([yield* found!.still, yield* found!.signal("SIGKILL")]).toEqual([false, false]);
    put(pid, 5000, "Z");
    expect([yield* found!.still, yield* found!.signal("SIGKILL")]).toEqual([false, false]);
    put(pid, 5000);
    expect([yield* found!.still, yield* found!.signal("SIGTERM")]).toEqual([true, true]);
    // TERM is what ended it: neither KILL before it did.
    expect(yield* Effect.promise(() => ended)).toBe("SIGTERM");
  }),
);
