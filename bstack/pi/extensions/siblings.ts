// Ends a lead's finished builders and judges when the lead's Pi settles, as a
// backstop to the lead ending each once it has read its result. Each is a Pi of
// 250 MB or more, and a desk that never ended them kept dozens live in the one
// cgroup that holds every Herdr terminal, until systemd-oomd killed it all
// (bercail-fcaz). The lead ends them itself, so hc types no exit note into the
// lead, which would wake it again; `hc read` still shows a finished screen.
import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// The roles a lead starts for one round each; autopilot runs on its own.
const ROLE = /^bstack-(builder|judge)(-|$)/;

type Hc = (args: string[]) => Promise<string>;

const hcOf =
  (bin: string): Hc =>
  (args) =>
    new Promise((done, failed) =>
      execFile(bin, args, { timeout: 30_000, encoding: "utf8" }, (error, stdout) =>
        error ? failed(error) : done(stdout),
      ),
    );

type Terminal = {
  address?: unknown;
  parent?: unknown;
  state?: unknown;
  status?: unknown;
  turn?: unknown;
  labels?: unknown;
};

// hc ls gives status as a word, hc get as {app, state}.
const word = (status: unknown) => (typeof status === "string" ? status : (status as { state?: unknown } | null)?.state);

// A live child of LEAD that finished a turn and waits on nobody: not working,
// blocked or in error. Idle is done once a person looked at it.
const finished = (t: Terminal, lead: string) =>
  t.parent === lead &&
  t.state === "live" &&
  typeof t.turn === "number" &&
  t.turn >= 1 &&
  (word(t.status) === "done" || word(t.status) === "idle");

// LEAD's finished builders and judges, each checked again before it is ended,
// so a sibling the lead just sent more work stays. One that cannot be read or
// ended, gone meanwhile say, does not stop the rest.
async function endFinished(hc: Hc, lead: string) {
  const listed = (JSON.parse(await hc(["ls", "--json"])) as { terminals?: Terminal[] }).terminals ?? [];
  for (const t of listed) {
    if (!finished(t, lead) || typeof t.address !== "string") continue;
    try {
      const now = JSON.parse(await hc(["get", t.address, "--json"])) as Terminal;
      const role = (now.labels as Record<string, unknown> | null)?.["bercail.role"];
      if (typeof role === "string" && ROLE.test(role) && finished(now, lead)) await hc(["kill", t.address, "--json"]);
    } catch {
      continue;
    }
  }
}

export default function (pi: ExtensionAPI) {
  const lead = process.env.HC_TERMINAL_ID;
  if (!lead) return;
  const hc = hcOf(process.env.HC_BIN || "hc");
  // Not after an Escape: the person may have stopped the lead to answer a sibling.
  pi.on("agent_settled", async (event) => {
    if (event.aborted) return;
    await endFinished(hc, lead).catch(() => undefined);
  });
}
