// Names who writes from this Pi: bd records BEADS_ACTOR as a comment's author,
// and Pi's bash takes process.env afresh at each call. Shep is "shep"; any other
// role is its name and its hc terminal ("desk t9", "shep-bg t7", "builder t4");
// a run with no terminal is "headless" or its role. It replaces an actor the Pi
// inherited: a desk's shell may carry the person's, a headless run Shep's.
// Provenance only: nothing grants or checks anything by author.
export default function () {
  const role = process.env.BERCAIL_ROLE || "";
  const terminal = process.env.HC_TERMINAL_ID || "";
  const kind = role || (terminal ? "desk" : "headless");
  process.env.BEADS_ACTOR = role === "shep" ? "shep" : terminal ? `${kind} ${terminal}` : kind;
}
