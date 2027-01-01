export const title = "Answer from Home";
export function state(v) {
  if (v.st === "pending") {
    if (v.say.a === "refused") return "Refused";
    if (v.sent.a.kind === "answer") return "Sending";
    return v.touched.a ? "Selected" : "Waiting";
  }
  return { defaulted: "Shep picked", reversed: "Undoing", ok: "Adopted" }[v.st] ?? v.st;
}
export const step = (a, _from, to) => (a === "Save" ? { ok: "OK", reversed: "Undo", answered: "Answer" }[to.st] : a);
