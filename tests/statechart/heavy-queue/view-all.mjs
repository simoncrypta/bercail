// Every job by its own word: for the planted bugs, whose paths take the steps
// of more than one job, which the chart's view (view.mjs) hides.
import { names, words } from "./words.mjs";

export const state = (v) =>
  Object.keys(v.pc)
    .map((j) => `${j} ${names[v.pc[j]]}${v.stray[j] ? " (stray)" : ""}`)
    .join(", ") +
  `; slot: ${Object.values(v.slot).join(" ")}; files: ${Object.values(v.ticket).join(" ")}` +
  (v.lane ? `; fast ${v.lane.fast}, passed ${v.lane.spent.join(",") || "none"}, legacy ${v.lane.legacy}` : "") +
  (v.jumped ? "; illegal bypass" : "");
export const step = (action, from, to) => {
  const moved = Object.keys(to.pc).find((j) => from.pc[j] !== to.pc[j]);
  return `${moved ?? ""} ${words[action] ?? action}`.trim();
};
export const title = "Heavy jobs";
