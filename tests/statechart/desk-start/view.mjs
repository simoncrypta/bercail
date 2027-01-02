export const state = ({ handoff, mod, desks, stale, guessed }) => {
  if (stale) return "Stuck";
  if (guessed) return "Guessed";
  if (handoff !== "idle" && mod !== "idle") return "Two holders";
  if (desks > 1) return "Two desks";
  if (handoff === "idle" && mod === "idle") return desks ? "One desk" : "Vacant";
  return `${handoff === "idle" ? `Mod ${mod}` : `Job ${handoff}`}${desks ? " live" : ""}`;
};
export const step = (action) => ({ Died: "Die", Unknown: "Err" })[action] ?? action;
