// A background Shep waits and reports. Its bash runs under the guard as shep-bg,
// which refuses commits, pushes, tags and file edits, so a follow-up such as a
// trail merge goes back to Shep with its finish. This is a tool surface, not an
// OS sandbox: trusted extensions still run with the user's permissions.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Type } from "typebox";

// Between two reads of a trail's gates or a CI run's status.
const POLL_MS = 30000;

// The same refusal and grace period as the desk follower (src/notify).
const GUARD_RELOADS = "bercail's guard changed on disk after this Pi loaded it (";
const RELOAD_WAIT = 60000;

type Gate = { gate_key?: string; blocking?: boolean; status?: string; outcome?: string | null };
type Change = {
  repository?: string;
  number?: number;
  status?: string;
  current?: boolean;
  readyForReview?: boolean;
  autoMerge?: { enabled?: boolean } | null;
  mergeability?: { head_sha?: string; mergeable?: boolean; gates?: Gate[] } | null;
};
type TrailGate = { state: "ready" | "pending" | "failed" | "moved"; text: string };

// Where one `entire trail show <n> --json` leaves a wait for the gates to pass
// on HEAD: the change the trail was reached through, or its one open change.
function trailGate(show: { changes?: Change[] }, head: string): TrailGate {
  const changes = show.changes ?? [];
  const open = changes.filter((c) => c.status !== "merged" && c.status !== "closed");
  const change = changes.find((c) => c.current) ?? (open.length === 1 ? open[0] : undefined);
  if (!change) return { state: "failed", text: `the trail has ${open.length} open changes; wait on one as <repo>/<n>` };
  const name = `${change.repository}/${change.number}`;
  if (change.status === "merged" || change.status === "closed")
    return { state: "failed", text: `${name} is already ${change.status}` };
  // From entire 0.14.1: a change with auto-merge on merges by itself, so nobody runs trail merge.
  const auto = change.autoMerge?.enabled === true ? "; auto-merge is on, so Entire merges it" : "";
  const pass = auto && `${auto} once every blocking gate passes`;
  const m = change.mergeability;
  // Null is unknown, never mergeable (entire agent-help trail show).
  if (!m?.head_sha) return { state: "pending", text: `${name} has no gate state yet${pass}` };
  if (!m.head_sha.startsWith(head)) return { state: "moved", text: `${name} is at ${m.head_sha}, not ${head}` };
  const gates = (m.gates ?? []).filter((g) => g.blocking);
  // From entire 0.13.5: nobody is asked to approve a draft until entire trail ready.
  const draft = change.readyForReview === false ? "; a draft, so approvals wait on entire trail ready" : "";
  const failed = gates.filter((g) => g.status === "failed" || g.outcome === "failed").map((g) => g.gate_key);
  if (failed.length)
    return { state: "failed", text: `${name} at ${m.head_sha}: ${failed.join(", ")} failed${draft}${pass}` };
  if (m.mergeable === true)
    return { state: "ready", text: `${name} at ${m.head_sha}: every blocking gate passed${auto}` };
  const waiting = gates.filter((g) => g.status !== "passed" && g.status !== "skipped").map((g) => g.gate_key);
  return {
    state: "pending",
    text: `${name} at ${m.head_sha}: waiting on ${waiting.join(", ") || "mergeability"}${draft}${pass}`,
  };
}

export default function (pi: ExtensionAPI) {
  const issue = process.env.BERCAIL_ISSUE || "";
  const cwd = process.cwd();
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value.slice(-16000) }], details: {} });
  // Whether a wait of this run came back cancelled: only then does a stop leave a report unwritten.
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    return new Error("wait cancelled; outcome incomplete");
  };
  const call = (command: string, args: string[], timeout = 30000, signal?: AbortSignal): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = execFile(
        command,
        args,
        {
          cwd,
          timeout,
          signal,
          maxBuffer: 1024 * 1024,
          env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BD_|BEADS_|GIT_)/.test(k))),
        },
        (error, stdout, stderr) => {
          if (signal?.aborted) reject(cancel());
          else if (error)
            reject(new Error(`${command}: ${stderr || error.message}; report the blocker, never ask in this terminal`));
          else resolve(stdout);
        },
      );
      child.stdin?.end();
    });
  const pause = (ms: number, signal: AbortSignal | undefined) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(cancel());
        },
        { once: true },
      );
    });
  pi.registerTool({
    name: "shep_wait",
    label: "Wait",
    description:
      "Wait for a CI run (target: its GitHub Actions run id, from gh run list --json databaseId, or the number after /runs/ in a check's link from gh pr checks; not a PR number; one call per run, and several calls may wait at once), a desk, an Entire trail's gates to pass on an expected head (target <n> or <repo>/<n>, after <forge>/<project>/ for another project's trail such as et/lesentiel/44; head: the commit), or a delay (seconds). Report a bound timeout as incomplete.",
    parameters: Type.Object({
      kind: Type.Union([Type.Literal("ci"), Type.Literal("desk"), Type.Literal("trail"), Type.Literal("delay")]),
      target: Type.String(),
      head: Type.Optional(Type.String()),
    }),
    async execute(_id, args, signal) {
      if (signal?.aborted) throw cancel();
      if (args.kind === "ci" && /^[1-9][0-9]*$/.test(args.target)) {
        // Not gh run watch: off a terminal it reprints the whole run every 3 seconds,
        // so a long run's output can outgrow the buffer.
        const end = Date.now() + 3600000;
        const view = ["run", "view", args.target];
        const fields = ["--json", "status,conclusion,url", "--jq", '[.status, .conclusion, .url] | join(" ")'];
        let run: string[];
        while ((run = (await call("gh", [...view, ...fields], 30000, signal)).trim().split(" "))[0] !== "completed") {
          if (Date.now() + POLL_MS > end)
            throw new Error(`timed out after an hour: run ${args.target} is ${run[0]}. Report the wait as incomplete.`);
          await pause(POLL_MS, signal);
        }
        // The conclusion first, so cutting a long summary never drops it.
        const head = `run ${args.target} completed: ${run[1]} ${run[2]}\n`;
        return text(head + (await call("gh", view, 30000, signal)).slice(-(16000 - head.length)));
      }
      if (args.kind === "desk" && /^[a-z0-9_-]+$/i.test(args.target))
        return text(await call("hc", ["wait", args.target], 3600000, signal));
      if (args.kind === "trail") {
        const head = (args.head ?? "").toLowerCase();
        // Entire infers the project from the checkout's origin; a trail of another
        // project (Lesentiel's, waited on from bercail's checkout) names its own.
        const target = /^(?:((?:et|gh)\/[a-z0-9][a-z0-9._-]*)\/)?((?:[a-z0-9._-]+\/)?[1-9][0-9]*)$/i.exec(args.target);
        if (!target || !/^[0-9a-f]{7,64}$/.test(head))
          throw new Error(
            "a trail wait needs target <n>, <repo>/<n>, or either after <forge>/<project>/ (et/lesentiel/44), and head: the commit its gates must pass on",
          );
        const project = target[1] ? ["--project", target[1]] : [];
        const end = Date.now() + 3600000;
        for (;;) {
          const gate = trailGate(
            JSON.parse(await call("entire", ["trail", "show", target[2], ...project, "--json"], 30000, signal)),
            head,
          );
          if (gate.state === "ready")
            return text(`ready: ${gate.text}. Report it on the issue and stop; Shep runs the follow-up.`);
          if (gate.state !== "pending")
            throw new Error(`${gate.state}: ${gate.text}. Report it on the issue and stop.`);
          if (Date.now() + POLL_MS > end)
            throw new Error(`timed out after an hour: ${gate.text}. Report the wait as incomplete.`);
          await pause(POLL_MS, signal);
        }
      }
      if (args.kind === "delay" && /^[0-9]+$/.test(args.target) && Number(args.target) <= 3600)
        return text(await call("sleep", [args.target], 3601000, signal));
      throw new Error("wait needs a ci run id, a desk address, a trail and head, or a delay of 0..3600 seconds");
    },
  });
  // Defensive admission: a wrapper/config mistake cannot add edit or agent tools.
  pi.on("tool_call", (event) => {
    if (!["read", "grep", "find", "ls", "bash", "shep_wait", "web_search", "web_ask"].includes(event.toolName))
      return {
        block: true,
        reason:
          "A background Shep waits and reports; it has no edit, write or agent tools. Put the next step in your report on the issue: Shep or the original desk does it.",
      };
  });
  // The terminal can disappear while the follower is down. One Pi session
  // owns one finish, even if the issue or the terminal address is used again.
  const finish = (session: string, outcome = "finished") => {
    const {
      BERCAIL_SHEP_STATE: state,
      HC_TERMINAL_ID: address,
      BERCAIL_BG_MAIN: main,
      BERCAIL_ISSUE_TITLE: title = "",
    } = process.env;
    if (!state || !address || !main) throw new Error("missing worker details; start with bercail shep bg --issue ID");
    const id = `shep-bg-${session}`;
    const name = `${id}.json`;
    const inbox = join(state, "inbox");
    if (existsSync(join(inbox, name)) || existsSync(join(state, "delivered", name))) return;
    const job = title ? `${issue}: ${title}` : issue;
    const event = {
      source: "bercail",
      schema: "bercail.agent_status/v2",
      kind: "finished",
      sink: "shep",
      at: new Date().toISOString(),
      event_id: id,
      agent: { address, app: "pi", status: "done", previous_status: "working", title: null, role: "shep-bg" },
      space: { id: null, name: null, repo: basename(main), checkout_path: cwd, linked: main !== cwd },
      desk: { branch: null, issue, issue_title: title, stage: null, harness: "pi", result: null },
      text: `${job}${job.endsWith("…") ? "" : "."} Background Shep ${address} ${outcome}.`,
    };
    mkdirSync(inbox, { recursive: true, mode: 0o700 });
    const tmp = join(inbox, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(event)}\n`, { mode: 0o600, flush: true });
    renameSync(tmp, join(inbox, name));
  };
  // Pi skips tool_result for a refusal. An executed tool (even one printing
  // the refusal) has a duration; the guard's block doesn't.
  let refusal: "reload" | "unavailable" | undefined;
  pi.on("tool_execution_end", (event) => {
    if (!event.isError || event.durationMs !== undefined) return;
    const reason = event.result.content[0]?.text;
    if (typeof reason !== "string") return;
    if (reason.startsWith(GUARD_RELOADS)) refusal = "reload";
    else if (/^bercail's guard (cannot read its own file|changed on disk)/.test(reason)) refusal = "unavailable";
  });

  // Reload replaces this extension, not the process. Only the new guard's
  // continuation cancels the fallback: a reload can fail or even exit Pi.
  const reloads = globalThis as Record<symbol, (() => void) | "interrupted" | undefined>;
  const key = (session: string) => Symbol.for(`bercail.shep-bg.reload.${session}`);
  const hold = (session: string) => {
    const clear = () => {
      clearTimeout(timer);
      process.off("exit", interrupted);
      delete reloads[key(session)];
    };
    const interrupted = () => {
      clear();
      reloads[key(session)] = "interrupted";
      finish(session, "was interrupted waiting for the guard to reload");
    };
    const timer = setTimeout(interrupted, RELOAD_WAIT).unref();
    process.once("exit", interrupted);
    reloads[key(session)] = clear;
  };
  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "custom" || event.message.customType !== "bercail-guard") return;
    const reload = reloads[key(ctx.sessionManager.getSessionId())];
    // Pi can compact before this hook. A turn that missed the deadline must
    // not resume a wait whose only finish has already gone to Shep.
    if (reload === "interrupted") ctx.abort();
    else reload?.();
  });

  // A stop key mid-wait cancels every wait. Ask once for the report before
  // sending the finish; a second stop ends it.
  let asked = false;
  pi.on("agent_settled", (event, ctx) => {
    asked = event.aborted && cancelled && !asked;
    cancelled = false;
    const session = ctx.sessionManager.getSessionId();
    const guard = refusal;
    refusal = undefined;
    if (asked) {
      pi.sendUserMessage(
        "Your run was stopped before it finished, so its waits were cancelled. Do not wait again. Write your report on the issue now: what you saw, what was cancelled with its exact targets, and the next action for Shep. Then stop.",
      );
      return;
    }
    if (reloads[key(session)]) return;
    if (guard === "reload" && !event.aborted) hold(session);
    else if (guard === "unavailable") finish(session, "was interrupted because the guard could not load");
    else finish(session);
  });
  pi.on("session_start", () => {
    if (!issue) throw new Error("BERCAIL_ISSUE is unset; start the background Shep with bercail shep bg --issue ID");
    const brief = process.env.BERCAIL_BG_BRIEF;
    if (!brief)
      throw new Error("BERCAIL_BG_BRIEF is unset; start the background Shep with bercail shep bg, which passes it");
    // Pin the actual brief at startup in the worker's session, not today's file.
    pi.appendEntry("bercail-background-profile", { generation: "shep-bg-2", brief: readFileSync(brief, "utf8") });
  });
}
