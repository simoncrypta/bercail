export const state = ({ phase, current, result, writes }) => {
  if (phase === "start") return "Starting";
  if (phase === "done") return result === "warning" ? "Desk with warning" : "Desk with base";
  return `${current ? "Pinned" : "Stale"}, ${writes ? "tracked" : "untracked"}`;
};
export const step = (action) =>
  ({ Before: "stop before link", After: "stop after link", Move: "parent changes", Retry: "retry" })[action] ?? action;
