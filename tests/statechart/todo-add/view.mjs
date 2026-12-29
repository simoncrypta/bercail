export const state = (v) => v.phase;
export const step = (action, from, to) =>
  ({
    Claim: "claim request",
    Refuse: "definite refusal",
    Create: "Fizzy creates",
    Stop: from.phase === "Created" ? "reply lost or crash" : "interrupted",
    Record: "ledger append",
    Finish: "clear marker",
    Retry: to.warned ? "stop same add" : "send again",
    Busy: "block same add",
    Recover: "say recorded",
    End: null,
  })[action];
export const title = "One todo add";
