export const state = ({ phase, proof }) =>
  phase === "Stopped" || proof === "same" ? phase : `${phase}, ${proof === "missing" ? "no pin" : "stale"}`;
export const step = (action, from, to) =>
  ({
    Ask: "ask and pick",
    OldCard: "old pick",
    Claim: "claim",
    Drift: "proof changes",
    Commit: to.phase === "Stopped" ? "check fails" : "commit",
    PushCI: to.phase === "Stopped" ? "check fails" : "push CI",
    PushTrunk: to.phase === "Stopped" ? "check fails" : "push trunk",
    Ended: null,
  })[action];
