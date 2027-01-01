export const state = ({ phase, retries, deletes }) =>
  deletes > 1 ? "Deleted twice" : retries && phase !== "Lost" ? `${phase} retry ${retries}` : phase;
export const step = (action) => action;
