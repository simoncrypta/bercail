export const state = ({ phase }) => phase;
export const step = (action, from, to) =>
  ({
    Claim: "spend try",
    Lost: "launch lost",
    Deliver: to.phase === "Fresh" ? "no matching note" : "matching note",
    Retry: "refuse repeat",
  })[action];
