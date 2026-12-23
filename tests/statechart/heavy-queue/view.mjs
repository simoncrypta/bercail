// The chart in Simon's words: one heavy job (job 1). A second job shows only
// where it changes what job 1 does.
import { names, words } from "./words.mjs";

export const state = (v) => names[v.pc[1]];
// Steps that leave job 1 as it was are the other job's.
export const step = (action, from, to) => (from.pc[1] === to.pc[1] ? null : (words[action] ?? action));
export const group = (v) =>
  ["running", "sharing"].includes(v.pc[1])
    ? "run"
    : ["reading", "made", "waiting"].includes(v.pc[1])
      ? "queue"
      : "rest";
export const colors = { rest: "blue", queue: "orange", run: "teal" };
export const title = "A heavy job";
