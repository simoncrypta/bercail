// The background Shep's extension with no Pi: it pins the brief it was started
// with, and its trail wait runs against a fake entire on PATH.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import register from "../shep/pi/background.ts";

const HEAD = "81fdc496d3fbdac99d2703b5fbd191e49de4dfc0";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shep-bg-"));
  vi.stubEnv("BERCAIL_ISSUE", "bc-1");
  vi.stubEnv("BERCAIL_ISSUE_TITLE", "Wait for CI");
  mkdirSync(join(dir, "inbox"));
  vi.stubEnv("BERCAIL_SHEP_STATE", dir);
  vi.stubEnv("BERCAIL_BG_MAIN", process.cwd());
  vi.stubEnv("HC_TERMINAL_ID", "t20");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// Registers the extension on a fake Pi: its handlers, tools and pinned entries.
function start() {
  const handlers: Record<string, (event?: any, ctx?: any) => any> = {};
  const tools: Record<string, any> = {};
  const entries: [string, any][] = [];
  const sent: string[] = [];
  register({
    registerTool: (tool: any) => (tools[tool.name] = tool),
    on: (name: string, fn: () => void) => (handlers[name] = fn),
    appendEntry: (type: string, data: unknown) => entries.push([type, data]),
    sendUserMessage: (text: string) => sent.push(text),
  } as any);
  const abort = vi.fn();
  const context = (session = "run-1") => ({ abort, sessionManager: { getSessionId: () => session } });
  const settle = (aborted: boolean, session?: string) => handlers.agent_settled({ aborted }, context(session));
  const resume = (session?: string) =>
    handlers.before_agent_start?.(
      { messageType: "custom", message: { customType: "bercail-guard" } },
      context(session),
    );
  return { handlers, tools, entries, sent, settle, resume, abort };
}

// `entire trail show --json` for change lesentiel/31: its head, whether it is
// mergeable, and its one blocking gate's status.
function show(head: string, mergeable: boolean, rwx: string) {
  return JSON.stringify({
    number: 32,
    changes: [
      {
        repository: "lesentiel",
        number: 31,
        status: "open",
        current: true,
        mergeability: {
          head_sha: head,
          mergeable,
          gates: [
            { gate_key: "rwx", blocking: true, status: rwx },
            { gate_key: "up_to_date", blocking: false, status: "skipped" },
          ],
        },
      },
    ],
  });
}

// A fake entire on PATH that logs each argv and answers the Nth `trail show`
// with the Nth reply, then the last one again.
function fakeEntire(...replies: string[]) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  replies.forEach((reply, i) => writeFileSync(join(dir, `reply-${i + 1}`), reply));
  writeFileSync(
    join(bin, "entire"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${dir}/entire.log"
n=$(wc -l <"${dir}/entire.log")
f="${dir}/reply-$n"; [[ -f "$f" ]] || f="${dir}/reply-${replies.length}"
cat "$f"
`,
  );
  chmodSync(join(bin, "entire"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return () => (existsSync(join(dir, "entire.log")) ? readFileSync(join(dir, "entire.log"), "utf8") : "");
}

// Runs one shep_wait call to its end, moving the poll's clock on whenever it pauses.
async function wait(args: Record<string, string>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let settled = false;
  const run = start().tools.shep_wait.execute("call-1", args, undefined);
  run.then(
    () => (settled = true),
    () => (settled = true),
  );
  while (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(30000);
  }
  return run;
}

test("session_start pins the brief named by BERCAIL_BG_BRIEF", () => {
  const brief = join(dir, "BACKGROUND.md");
  writeFileSync(brief, "Wait and report.\n");
  vi.stubEnv("BERCAIL_BG_BRIEF", brief);
  const { handlers, entries } = start();
  handlers.session_start();
  expect(entries).toEqual([["bercail-background-profile", { generation: "shep-bg-2", brief: "Wait and report.\n" }]]);
});

test("session_start without BERCAIL_BG_BRIEF names the variable and how to start the worker", () => {
  vi.stubEnv("BERCAIL_BG_BRIEF", "");
  const { handlers, entries } = start();
  expect(() => handlers.session_start()).toThrow(
    "BERCAIL_BG_BRIEF is unset; start the background Shep with bercail shep bg, which passes it",
  );
  expect(entries).toEqual([]);
});

test("the worker allows web_ask, web_search, bash and shep_wait, and no edit, write or agent tool", () => {
  const { handlers, tools } = start();
  expect(Object.keys(tools)).toEqual(["shep_wait"]);
  for (const toolName of ["bash", "read", "shep_wait", "web_search", "web_ask"])
    expect(handlers.tool_call({ toolName })).toBeUndefined();
  for (const toolName of ["write", "edit", "spawn_agent"]) expect(handlers.tool_call({ toolName }).block).toBe(true);
});

// bercail-qni9: wait for a trail's gates on the expected head, then report;
// the merge is Shep's, after the person's yes.
test("a trail wait reads the gates until they pass on the expected head, and never merges", async () => {
  const unknown = JSON.stringify({
    changes: [{ repository: "lesentiel", number: 31, status: "open", mergeability: null }],
  });
  const log = fakeEntire(unknown, show(HEAD, false, "pending"), show(HEAD, true, "passed"));
  const result = await wait({ kind: "trail", target: "lesentiel/31", head: HEAD.slice(0, 12) });
  expect(result.content[0].text).toBe(
    `ready: lesentiel/31 at ${HEAD}: every blocking gate passed. Report it on the issue and stop; Shep runs the follow-up.`,
  );
  expect(log()).toBe("trail show lesentiel/31 --json\n".repeat(3));
});

// bercail-0ymk: from a checkout of another project (bercail's, on GitHub), a
// trail is named with its project, which goes to Entire as --project.
test("a trail wait on another project's trail passes that project to entire", async () => {
  const log = fakeEntire(show(HEAD, true, "passed"));
  await wait({ kind: "trail", target: "et/lesentiel/44", head: HEAD });
  await wait({ kind: "trail", target: "et/lesentiel/lesentiel/31", head: HEAD });
  expect(log()).toBe(
    "trail show 44 --project et/lesentiel --json\ntrail show lesentiel/31 --project et/lesentiel --json\n",
  );
});

test("a trail wait stops when the head moves, even with the gates passing", async () => {
  const log = fakeEntire(show(HEAD, false, "pending"), show("0123456789abcdef", true, "passed"));
  await expect(wait({ kind: "trail", target: "32", head: HEAD })).rejects.toThrow(
    `moved: lesentiel/31 is at 0123456789abcdef, not ${HEAD}. Report it on the issue and stop.`,
  );
  expect(log()).toBe("trail show 32 --json\n".repeat(2));
});

test("a trail wait stops when a blocking gate fails", async () => {
  fakeEntire(show(HEAD, false, "failed"));
  await expect(wait({ kind: "trail", target: "32", head: HEAD })).rejects.toThrow(
    `failed: lesentiel/31 at ${HEAD}: rwx failed. Report it on the issue and stop.`,
  );
});

// entire 0.13.5's readyForReview, in the shape entire's own test gives it: a draft
// nobody approved fails its approvals gate, and the stop says why.
test("a trail wait that stops on a draft's approvals names entire trail ready", async () => {
  const draft = JSON.parse(show(HEAD, false, "passed"));
  draft.changes[0].readyForReview = false;
  draft.changes[0].mergeability.gates.push({ gate_key: "approvals", blocking: true, status: "failed" });
  fakeEntire(JSON.stringify(draft));
  await expect(wait({ kind: "trail", target: "32", head: HEAD })).rejects.toThrow(
    `failed: lesentiel/31 at ${HEAD}: approvals failed; a draft, so approvals wait on entire trail ready. Report it on the issue and stop.`,
  );
});

// entire 0.14.1's autoMerge: a change with it on merges by itself, so the report says so.
test("a trail wait on a change with auto-merge on says Entire merges it", async () => {
  const auto = JSON.parse(show(HEAD, true, "passed"));
  auto.changes[0].autoMerge = { enabled: true, available: true };
  fakeEntire(JSON.stringify(auto));
  const result = await wait({ kind: "trail", target: "32", head: HEAD });
  expect(result.content[0].text).toBe(
    `ready: lesentiel/31 at ${HEAD}: every blocking gate passed; auto-merge is on, so Entire merges it. Report it on the issue and stop; Shep runs the follow-up.`,
  );
});

test("a cancelled trail wait stops its entire call and is not ready", async () => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "entire"), `#!/usr/bin/env bash\ntouch "${dir}/started"\nexec sleep 60\n`);
  chmodSync(join(bin, "entire"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  const abort = new AbortController();
  const run = start().tools.shep_wait.execute("call-1", { kind: "trail", target: "32", head: HEAD }, abort.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "started"))).toBe(true));
  abort.abort();
  await expect(run).rejects.toThrow("wait cancelled; outcome incomplete");
});

// A fake gh on PATH, as this gh build prints it: a hint on stderr every call.
// `run view N --json ...` answers the Nth status in STATUSES (then the last), a
// completed one with its conclusion and link, and a plain `run view N` the run's
// summary, padded with PAD more bytes. Returns its argv log.
function fakeGh(statuses: string[], pad = 0) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${dir}/gh.log"
echo "hint: use gh event listen instead of polling" >&2
if [[ "$4" == --json ]]; then
  n=$(grep -c -- "$3 --json" "${dir}/gh.log")
  s=(${statuses.join(" ")}); i=$((n - 1)); ((i < \${#s[@]})) || i=$((\${#s[@]} - 1))
  [[ "\${s[i]}" == completed ]] && echo "completed failure https://github.com/o/r/actions/runs/$3" || echo "\${s[i]}  https://github.com/o/r/actions/runs/$3"
else
  printf 'X run %s failed' "$3"; head -c ${pad} /dev/zero | tr '\\0' j; echo
fi
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return () => readFileSync(join(dir, "gh.log"), "utf8");
}

// bercail-uomd: off a terminal, gh run watch reprints the run every 3 seconds;
// a 20-minute wait failed with gh's stderr hint as its only text, consistent
// with that output outgrowing the buffer.
test("a ci wait reads the run's status until it completes, then returns its conclusion and summary", async () => {
  const log = fakeGh(["queued", "in_progress", "completed"]);
  const result = await wait({ kind: "ci", target: "47273806882" });
  expect(result.content[0].text).toBe(
    "run 47273806882 completed: failure https://github.com/o/r/actions/runs/47273806882\nX run 47273806882 failed\n",
  );
  expect(log()).toBe(
    `run view 47273806882 --json status,conclusion,url --jq [.status, .conclusion, .url] | join(" ")\n`.repeat(3) +
      "run view 47273806882\n",
  );
});

test("a ci wait on a long summary keeps the conclusion and cuts the summary's start", async () => {
  fakeGh(["completed"], 20000);
  const text = (await wait({ kind: "ci", target: "47273806882" })).content[0].text;
  expect(text).toHaveLength(16000);
  expect(text).toMatch(/^run 47273806882 completed: failure https:\S+\nj+\n$/);
});

// bercail-uomd: two CI waits in one message (one per PR) run at once, and each
// returns its own run's summary.
test("two ci waits at once each return their own run", async () => {
  fakeGh(["completed"]);
  const { tools } = start();
  const runs = await Promise.all(
    ["47271375041", "47271416954"].map((target, i) =>
      tools.shep_wait.execute(`call-${i}`, { kind: "ci", target }, undefined),
    ),
  );
  expect(runs.map((r) => r.content[0].text.split("\n")[1])).toEqual([
    "X run 47271375041 failed",
    "X run 47271416954 failed",
  ]);
});

test("a finish is private and unique to the worker session, even when the issue and terminal are reused", () => {
  const inbox = join(dir, "inbox");
  start().settle(false);
  start().settle(false);
  start().settle(false, "run-2");
  expect(readdirSync(inbox).sort()).toEqual(["shep-bg-run-1.json", "shep-bg-run-2.json"]);
  const file = join(inbox, "shep-bg-run-1.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
    schema: "bercail.agent_status/v2",
    kind: "finished",
    event_id: "shep-bg-run-1",
    agent: { role: "shep-bg", address: "t20" },
    space: { id: null, checkout_path: process.cwd(), linked: false },
    desk: { issue: "bc-1", issue_title: "Wait for CI", stage: null, result: null },
    text: "bc-1: Wait for CI. Background Shep t20 finished.",
  });
});

// Pi emits tool_execution_end even for a blocked call, without an execution time.
function guardChange(name = "staleGuard") {
  vi.useFakeTimers();
  const worker = start();
  const guard = readFileSync(new URL("../bstack/pi/extensions/guard.ts", import.meta.url), "utf8");
  const text = new RegExp(`^const ${name} =\\n  "(.*)";$`, "m").exec(guard)?.[1];
  if (!text) throw new Error(`No refusal for ${name}`);
  worker.handlers.tool_execution_end?.({ isError: true, result: { content: [{ type: "text", text }] } });
  return worker;
}

test("a guard change holds the finish through reload and a long wait, then delivers it once", () => {
  const inbox = join(dir, "inbox");
  const name = "shep-bg-run-1.json";
  const worker = guardChange();
  worker.settle(false);
  expect(worker.sent).toEqual([]);
  expect(readdirSync(inbox)).toEqual([]);
  // Reload replaces the extension but keeps the process and session.
  const fresh = start();
  fresh.resume();
  expect(fresh.abort).not.toHaveBeenCalled();
  vi.advanceTimersByTime(3600000);
  expect(readdirSync(inbox)).toEqual([]);
  fresh.settle(false);
  expect(readdirSync(inbox)).toEqual([name]);
  expect(JSON.parse(readFileSync(join(inbox, name), "utf8")).text).toBe(
    "bc-1: Wait for CI. Background Shep t20 finished.",
  );
  mkdirSync(join(dir, "delivered"));
  renameSync(join(inbox, name), join(dir, "delivered", name));
  fresh.settle(false);
  expect(readdirSync(inbox)).toEqual([]);
});

test("when the guard never restarts the worker, Shep hears once that it was interrupted", () => {
  const worker = guardChange();
  worker.settle(false, "timeout");
  vi.advanceTimersByTime(59999);
  expect(readdirSync(join(dir, "inbox"))).toEqual([]);
  vi.advanceTimersByTime(1);
  const file = join(dir, "inbox/shep-bg-timeout.json");
  const notice = readFileSync(file, "utf8");
  expect(JSON.parse(notice)).toMatchObject({
    kind: "finished",
    text: expect.stringMatching(/Background Shep t20 .*interrupted.*guard/),
  });
  const late = start();
  late.resume("timeout");
  expect(late.abort).toHaveBeenCalledOnce();
  late.settle(true, "timeout");
  expect(readFileSync(file, "utf8")).toBe(notice);
  expect(worker.sent).toEqual([]);
});

test.each(["guardGone", "guardBroken"])("%s stops without reloading and reports interruption immediately", (name) => {
  const worker = guardChange(name);
  worker.settle(false, name);
  const file = join(dir, `inbox/shep-bg-${name}.json`);
  expect(JSON.parse(readFileSync(file, "utf8")).text).toMatch(/interrupted.*guard/);
  expect(worker.sent).toEqual([]);
});

// bercail-uomd: a stop key mid-wait cancels every wait and ends the run; the
// worker gets one turn to report, so Shep never sees a silent finish.
test("a run stopped mid-wait asks the worker once for its report, and a second stop ends it", async () => {
  const { settle, tools, sent } = start();
  const stop = new AbortController();
  const waiting = tools.shep_wait.execute("call-1", { kind: "delay", target: "60" }, stop.signal);
  stop.abort();
  await expect(waiting).rejects.toThrow("wait cancelled; outcome incomplete");
  settle(true);
  expect(existsSync(join(dir, "inbox/shep-bg-run-1.json"))).toBe(false);
  expect(sent).toEqual([
    "Your run was stopped before it finished, so its waits were cancelled. Do not wait again. Write your report on the issue now: what you saw, what was cancelled with its exact targets, and the next action for Shep. Then stop.",
  ]);
  settle(true);
  expect(readdirSync(join(dir, "inbox"))).toEqual(["shep-bg-run-1.json"]);
  expect(sent).toHaveLength(1);
});

test("a run stopped with no wait cancelled, or a finished one, asks for nothing", () => {
  const { settle, sent } = start();
  settle(true);
  settle(false);
  expect(sent).toEqual([]);
});

test("a trail wait with no head, or a target that is not a trail, runs nothing", async () => {
  const log = fakeEntire(show(HEAD, true, "passed"));
  for (const args of [
    { kind: "trail", target: "32" },
    { kind: "trail", target: "32", head: "main" },
    { kind: "trail", target: "--force", head: HEAD },
    { kind: "trail", target: "et/--project/44", head: HEAD },
    { kind: "trail", target: "https://entire.com/et/lesentiel/-/trails/44", head: HEAD },
  ])
    await expect(start().tools.shep_wait.execute("call-1", args, undefined)).rejects.toThrow(
      "a trail wait needs target <n>, <repo>/<n>, or either after <forge>/<project>/ (et/lesentiel/44), and head: the commit its gates must pass on",
    );
  expect(log()).toBe("");
});
