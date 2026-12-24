// src/deskRoom.ts: the desks the memory free leaves room for.
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { deskRoom, lowMemory } from "../src/deskRoom.ts";
import { Host } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";

const GIB = 1024 ** 3;
const memory = (free: number) => ({ free: free * GIB, total: 32 * GIB });

it("there is room for a desk from 4 GiB free, just where dispatch's warning stops, and for another each 1.5 GiB on", () => {
  for (const [free, room] of [
    [0, 0],
    [3.99, 0],
    [4, 1],
    [5.49, 1],
    [5.5, 2],
    [7, 3],
    [18, 10],
  ] as const) {
    expect(deskRoom(memory(free)), `${free} GiB`).toBe(room);
    expect(lowMemory(memory(free)) === undefined, `${free} GiB`).toBe(room > 0);
  }
  expect(lowMemory(memory(3.2))).toBe("3.2 GiB free of 32.0 GiB, under 4.0 GiB");
});

it.effect("on macOS, whose reading leaves out what the kernel can reclaim, there is room for one desk at a time", () =>
  Effect.gen(function* () {
    const read = yield* (yield* Host).memory;
    expect(deskRoom({ ...read, free: GIB / 10 })).toBe(1);
    expect(deskRoom({ ...read, free: 30 * GIB })).toBe(1);
  }).pipe(
    Effect.provide(platformLayer({ os: "macos", target: "darwin-arm64" }).pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
