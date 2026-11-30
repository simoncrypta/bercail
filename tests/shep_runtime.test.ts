// bercail shep runtime (src/runtime.ts): what source and install a machine
// has, and which running desks recorded what they loaded.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { platformLayer } from "../src/platform/layer.ts";
import { runtimeIdentity } from "../src/runtime.ts";

const host = platformLayer({ os: "linux", target: "linux-x64" }).pipe(Layer.provideMerge(NodeServices.layer));
// This process's start time, as /proc/self/stat's field 22 gives it.
const ownTicks = () => {
  const stat = readFileSync("/proc/self/stat", "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
};

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shep-runtime-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it.effect("same-version different installed bytes are drift; a live legacy process has UNKNOWN loaded generation", () =>
  Effect.gen(function* () {
    const source = join(dir, "source");
    const share = join(dir, "share");
    const state = join(dir, "state");
    mkdirSync(join(source, "shep"), { recursive: true });
    mkdirSync(join(share, "shep"), { recursive: true });
    mkdirSync(join(state, "desk-sessions"), { recursive: true });
    writeFileSync(join(source, "shep/SHEP.md"), "version 0.16.0\nnew rules");
    writeFileSync(join(share, "shep/SHEP.md"), "version 0.16.0\nold rules");
    writeFileSync(
      join(state, "desk-sessions/t9.json"),
      JSON.stringify({ pid: process.pid, address: "t9", session: "s" }),
    );
    const identity = yield* runtimeIdentity(source, share, state, join(dir, "config"));
    expect(identity.drift).toContain("shep/SHEP.md");
    expect(identity.loaded).toMatchObject([{ desk: "t9", generation: "UNKNOWN", guard_generation: "UNKNOWN" }]);
  }).pipe(Effect.provide(host)),
);

it.effect("loaded identity is startup evidence, never a hash of today's replaced files", () =>
  Effect.gen(function* () {
    const state = join(dir, "state");
    mkdirSync(join(state, "runtime"), { recursive: true });
    const loaded = {
      pid: process.pid,
      start_ticks: ownTicks(),
      desk: "t9",
      session: "s",
      generation: "old-evaluated-generation",
      guard_generation: "UNKNOWN",
      effective_prompt_sha256: "captured-prompt",
    };
    writeFileSync(join(state, `runtime/${process.pid}.json`), JSON.stringify(loaded));
    const identity = yield* runtimeIdentity(join(dir, "source"), join(dir, "share"), state, join(dir, "config"));
    expect(identity.loaded).toEqual([loaded]);
    expect(identity.authority).toBe(false);
  }).pipe(Effect.provide(host)),
);
