export type Waiter = { ticket: string; kind: "short" | "ordinary" | "legacy"; spent?: boolean };
type Slot = { fastSince?: number } | null;
type Take = { ticket: string; slot: number; route: "fifo" | "reserve" | "pass"; charge?: string };

// One poll over live tickets in order and slot locks in number order (null is free).
// Only after locking the proposed slot may the caller mark charge on that exact ticket.
export function admit(
  waiters: ReadonlyArray<Waiter>,
  slots: ReadonlyArray<Slot>,
  nowMs: number,
  mine: string,
): Take | undefined {
  const head = waiters[0];
  const slot = slots.indexOf(null) + 1;
  if (!head || !slot) {
    return undefined;
  }
  const n = slots.length;
  const reserve = slots[n - 1];
  const first = waiters.find((w) => w.kind !== "ordinary"); // A legacy ticket blocks either shortcut.
  const inBudget = slots.some((s) => s?.fastSince !== undefined && nowMs - s.fastSince < 30_000);
  if (n > 1 && first?.kind === "short" && !inBudget) {
    // A different head can still take its ordinary slot while the reserve is free.
    if (reserve === null && mine === first.ticket) {
      return { ticket: mine, slot: n, route: "reserve" };
    }
    if (reserve?.fastSince !== undefined && head.kind === "ordinary" && !head.spent) {
      return mine === first.ticket ? { ticket: mine, slot, route: "pass", charge: head.ticket } : undefined;
    }
  }
  if (mine !== head.ticket || (n > 1 && slot === n && head.kind !== "legacy")) {
    return undefined;
  }
  return { ticket: mine, slot, route: "fifo" };
}
