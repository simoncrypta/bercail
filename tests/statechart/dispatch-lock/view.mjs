export const state = ({ phase, status }) => (phase === "Writer survives" ? `Cut at ${status}` : phase);
export const step = (action) => ({ Spawn: "after spawn", Save: "after save", Exit: "writer ends" })[action] ?? action;
