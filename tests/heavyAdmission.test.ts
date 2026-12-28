import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { admit } from "../src/heavyAdmission.ts";

const head = { ticket: "wait.000000000001.45", kind: "ordinary" } as const;
const short = { ticket: "wait.000000000003.46", kind: "short" } as const;
const next = { ...short, ticket: "wait.000000000004.47" };
const legacy = { ticket: "wait.000000000002.48", kind: "legacy" } as const;
const fast = { fastSince: 0 };
const pass = { fastSince: 30_000 };
const queue = [head, short, next];
const fifo = { ticket: head.ticket, slot: 1, route: "fifo" };

it("keeps one slot FIFO and needs a live ticket and a real vacancy", () => {
  expect(admit(queue, [null], 0, short.ticket)).toBeUndefined();
  expect(admit(queue, [null], 0, head.ticket)).toEqual(fifo);
  expect(admit([], [null], 0, head.ticket)).toBeUndefined();
  expect(admit(queue, [{}, fast], 30_000, short.ticket)).toBeUndefined();
});

it("reserves the last slot for the oldest short without blocking the head on another slot", () => {
  expect(admit(queue, [{}, {}, {}, null], 0, short.ticket)?.slot).toBe(4);
  const slots = [null, {}, {}, null];
  expect(admit(queue, slots, 0, short.ticket)).toEqual({ ticket: short.ticket, slot: 4, route: "reserve" });
  expect(admit([short], slots, 0, short.ticket)?.route).toBe("reserve");
  expect(admit(queue, slots, 0, next.ticket)).toBeUndefined();
  expect(admit(queue, slots, 0, head.ticket)).toEqual(fifo);
  expect(admit([head], [{}, null], 0, head.ticket)).toBeUndefined();
});

it("admits a short head by FIFO, not a pass, when the reserve is occupied", () => {
  expect(admit([short], [null, fast], 30_000, short.ticket)).toEqual({ ...fifo, ticket: short.ticket });
});

it("at exactly 30 seconds the oldest short gets the first ordinary vacancy instead of the head", () => {
  const slots = [{}, null, null, fast];
  expect(admit(queue, slots, 29_999, short.ticket)).toBeUndefined();
  expect(admit(queue, slots, 30_000, head.ticket)).toBeUndefined();
  expect(admit(queue, slots, 30_000, next.ticket)).toBeUndefined();
  expect(admit(queue, slots, 30_000, short.ticket)).toEqual({
    ticket: short.ticket,
    slot: 2,
    route: "pass",
    charge: head.ticket,
  });
});

it("an in-budget pass blocks another priority start even after the reserve clears", () => {
  expect(admit(queue, [pass, null, fast], 59_999, short.ticket)).toBeUndefined();
  expect(admit(queue, [pass, null], 59_999, short.ticket)).toBeUndefined();
  expect(admit(queue, [pass, null], 60_000, short.ticket)?.route).toBe("reserve");
});

it("a crash after marking or another overrun cannot renew the same head's pass", () => {
  const marked = [{ ...head, spent: true }, next];
  expect(admit(marked, [{}, null], 60_000, next.ticket)?.route).toBe("reserve");
  for (const slots of [
    [null, fast],
    [null, pass, fast],
  ]) {
    expect(admit(marked, slots, 60_000, next.ticket)).toBeUndefined();
    expect(admit(marked, slots, 60_000, head.ticket)).toEqual(fifo);
  }
  const replacement = { ...head, ticket: "wait.000000000001.49" };
  expect(admit([replacement, next], [null, fast], 60_000, next.ticket)?.charge).toBe(replacement.ticket);
});

it("neither reserve nor pass crosses a legacy ticket, and a legacy head can take the last slot", () => {
  const mixed = [head, legacy, short];
  expect(admit(mixed, [{}, null], 0, short.ticket)).toBeUndefined();
  expect(admit(mixed, [null, fast], 30_000, short.ticket)).toBeUndefined();
  expect(admit(queue, [null, {}], 30_000, short.ticket)).toBeUndefined();
  expect(admit([legacy, short], [{}, null], 0, legacy.ticket)).toEqual({ ...fifo, ticket: legacy.ticket, slot: 2 });
});

it("permits exactly the model's takes and charges at every live queue snapshot", () => {
  type Snapshot = {
    ticket: Record<string, number>;
    slot: Record<string, number>;
    lane: { legacy: number; fast: number; spent: number[] };
  };
  const file = new URL("./statechart/heavy-queue/graph-lane.json", import.meta.url);
  const { states, steps }: { states: { vars: Snapshot }[]; steps: [number, string, number][] } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  const takes = new Map<string, ReturnType<typeof admit>>();
  for (const [from, action, to] of steps) {
    if (action !== "LaneTake") continue;
    const before = states[from]!.vars;
    const after = states[to]!.vars;
    const slot = Object.keys(after.slot).find((s) => after.slot[s] !== before.slot[s])!;
    const ticket = String(after.slot[slot]);
    const charge = after.lane.spent.find((h) => !before.lane.spent.includes(h));
    const route = charge ? "pass" : after.lane.fast === Number(ticket) ? "reserve" : "fifo";
    expect(takes.has(`${from}:${ticket}`)).toBe(false);
    takes.set(`${from}:${ticket}`, { ticket, slot: Number(slot), route, ...(charge && { charge: String(charge) }) });
  }
  expect([...takes.values()].some((take) => take?.route === "pass")).toBe(true);
  states.forEach(({ vars: { ticket, slot, lane } }, i) => {
    const live = Object.values(ticket)
      .filter(Boolean)
      .map((j) => ({
        ticket: String(j),
        kind: j === lane.legacy ? legacy.kind : j >= 3 ? short.kind : head.kind,
        spent: lane.spent.includes(j),
      }));
    // At 30s a start at 0 has expired. Only a short in the reserve needs an expired start.
    const holders = Object.values(slot);
    const slots = holders.map((j, k) => {
      if (!j) return null;
      if (j === lane.fast) return pass;
      return k === holders.length - 1 && j >= 3 ? fast : {};
    });
    for (const w of live) expect(admit(live, slots, 30_000, w.ticket)).toEqual(takes.get(`${i}:${w.ticket}`));
  });
});
