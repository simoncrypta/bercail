export const title = "Answer on Home";
export const state = ({ phase, armed, fault }) => {
  if (phase === "Down") return fault ? "Interrupted" : armed ? "Confirming" : "Pressing";
  return phase;
};
export function step(action, from, to) {
  if (to.phase === "Down") {
    if (to.fault) return "disrupted";
    if (to.armed) return "same click / Enter";
    return from.armed ? "change or number" : "click or number";
  }
  if (action === "Release") {
    if (from.fault) return "drop release";
    if (from.armed) return "confirm";
    return to.sends ? "marked two-way" : "pick only";
  }
  if (to.phase === "Recorded") return "accepted";
  if (to.phase === "Refused") return "check failed";
  if (action === "Displace") return "next before send";
  return { Open: "open / Enter", Clear: "Esc or invalidated", Advance: "next card" }[action] ?? action;
}
