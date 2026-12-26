// What cleanup reads of the processes running (src/platform/linux/processes.ts),
// against a /proc of the test's own.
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
  const put = (pid: number, parent: number, state = "S") => {
    mkdirSync(join(dir, `${pid}`), { recursive: true });
    writeFileSync(join(dir, `${pid}/stat`), `${pid} (a) Z 9 9) ${state} ${parent} 100 42 0\n`);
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
    put(1000, 8);
    put(99, 7);
    put(101, 7, "Z");
    mkdirSync(join(dir, "102"));
    mkdirSync(join(dir, "self"));
    expect((yield* running).map(({ pid, parent }) => [pid, parent])).toEqual([
      [99, 7],
      [1000, 8],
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
    put(99, 7);
    mkdirSync(join(dir, "100"));
    symlinkSync("stat", join(dir, "100/stat"));
    expect((yield* Effect.exit(running))._tag).toBe("Failure");
    rmSync(dir, { recursive: true });
    expect((yield* Effect.exit(running))._tag).toBe("Failure");
  }),
);
