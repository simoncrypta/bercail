// What Shep's chat shows folded and after ctrl+o, drawn by Pi's own message and tool rows.
import * as pi from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vite-plus/test";
import register from "../shep/pi/fold.ts";
import { eventLine, eventMessage, TYPE } from "../shep/pi/inbox.ts";

const messages = new Map<string, any>();
let resolver: any;
beforeAll(() => {
  pi.initTheme("dark");
  // Nothing else on pi exists here: a hook, a tool or a sent message would throw.
  register({
    registerMessageRenderer: (type: string, renderer: any) => messages.set(type, renderer),
    registerToolRenderer: (made: any) => (resolver = made),
  } as any);
});

const seen = (component: { render(width: number): readonly string[] }, width: number) => {
  const lines = component.render(width);
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  // oxlint-disable-next-line no-control-regex -- ANSI escapes are control characters
  return lines.map((line) => line.replace(/\x1b\[[\d;]*m/g, "").trim()).filter(Boolean);
};

function message(content: string, { expanded = false, width = 200, type = TYPE } = {}) {
  const sent = Object.freeze({ role: "custom", customType: type, content, display: true, timestamp: 0 });
  const shown = new pi.CustomMessageComponent(sent as any, messages.get(type));
  shown.setExpanded(expanded);
  return seen(shown, width);
}

const text = (value: string) => ({ type: "text" as const, text: value });
type Result = { content: ReturnType<typeof text>[]; isError: boolean; durationMs?: number };
function bash(command: string, result?: Result, { expanded = false, width = 80, partial = false } = {}) {
  const tool = resolver("bash", () => pi.createBashToolDefinition("/"));
  const shown = new pi.ToolExecutionComponent("bash", "1", { command }, {}, tool, { requestRender() {} } as any, "/");
  shown.setExpanded(expanded);
  if (result) shown.updateResult(result as any, partial);
  const lines = seen(shown, width);
  if (partial) shown.updateResult({ content: [], isError: false }); // stops Pi's clock
  return lines;
}
const ok = (...parts: string[]): Result => ({ content: parts.map(text), isError: false, durationMs: 5 });

const desk = (said: string, kind = "finished") => ({
  source: "bercail",
  kind,
  event_id: "t9:1",
  agent: { address: "t9", status: "done" },
  desk: { issue: "app-1" },
  space: { checkout_path: "/w/app.login" },
  text: said,
});
const card = (fields: object) => ({
  source: "bercail",
  kind: "decision",
  event_id: "decision:Q1-1",
  question: { token: "Q1@1", prompt: "Ship the login?", topic: "login" },
  by: "panel picker",
  choice: "LGTM, ship it",
  ...fields,
});
const closed = (closed: string) => card({ closed, choice: null, defaulted: "Wait: no answer from CI yet" });
const discuss = { by: "discuss closed", choice: null };
const guard = (fields: object) => ({
  source: "bercail",
  schema: "bercail.guard_ask/v1",
  kind: "guard",
  event_id: "guard:0123456789ab",
  terminal: "guard-ask-0123456789ab",
  operation: "push",
  target: "app to origin",
  outcome: "ran",
  exit: 1,
  log: "/w/log",
  ...fields,
});
const land = (fields: object) => ({
  source: "bercail",
  schema: "bercail.land/v2",
  kind: "land",
  event_id: "land:Q1@1",
  question: "Q1@1",
  repo: "app",
  issue: "app-1",
  branch: "login",
  trunk: "main",
  outcome: "landed",
  step: "sync",
  commit: "a".repeat(40),
  warnings: [],
  ...fields,
});

// Use inbox.ts to catch changes to the phrases the renderer reads.
it.each<[any, string]>([
  [desk("app-1: Fix it. Desk t9 (Login_App) is blocked.", "blocked"), "Desk blocked · Login_App · app-1: Fix it"],
  [desk("Background Shep t9 finished."), "Background Shep finished · t9"],
  [{ ...desk(""), kind: "reconciliation", notice_id: "notice:1" }, "Desk maybe done (from a gap) · app.login · app-1"],
  [card({ choice: 'Run "npm test" in the checkout' }), 'You picked "Run "npm test" in the checkout" · Ship the login?'],
  [card({ choice: 'Wait for Q2@1 "Ready?" (topic deploy) first' }), "Decision · ctrl+o for details"],
  [card({ by: "default after timeout" }), 'Nobody picked: defaulted to "LGTM, ship it" · Ship the login?'],
  [card({ confirmed: true }), 'You said OK to the default "LGTM, ship it" · Ship the login?'],
  [card({ reversed: "Wait" }), 'You reversed "Wait" to "LGTM, ship it" · Ship the login?'],
  [card({ guard: { worker: "guard-ask-0123456789ab" }, choice: "Deny" }), 'You picked "Deny" · Ship the login?'],
  [card(discuss), "You closed Discuss without picking · Ship the login?"],
  [card({ ...discuss, defaulted: "Wait" }), "You closed Discuss after the default · Ship the login?"],
  [card({ closed: "pending", choice: null }), "You closed the card without answering · Ship the login?"],
  [closed("defaulted"), "You closed the card after the default · Ship the login?"],
  [closed("reversed"), "You closed the card after reversing the default · Ship the login?"],
  [guard({}), "Guard exit 1 on your Allow · push of app to origin"],
  [guard({ outcome: "denied", exit: undefined }), "Guard: was denied by you; nothing ran · push of app to origin"],
  [land({}), "Landed on main · login · app-1"],
  [land({ warnings: ["tag stayed"] }), "Landed with a warning: tag stayed · login · app-1"],
  [desk("login at abc in my app is ready to land: CI passed.", "land"), "Ready to land: CI passed · login in my app"],
  [desk("CI did not pass on login. Do not land it: the desk fixes it.", "land"), "CI did not pass on login."],
  [desk("login at abc in app is already on main: only delete its CI ref.", "land"), "Already on main · login in app"],
  [desk("CI passed on b at abc in app, but the branch has moved on to def.", "land"), "Branch moved · b in app"],
])("an event folds to what happened and to what: %#", (event, folded) => {
  expect(message(eventMessage([eventLine(event)!]))).toEqual([folded]);
});

it("each event of a message has its own line, and ctrl+o shows the message whole", () => {
  const [done, pick] = [eventLine(desk("app-1: Fix it. Desk t9 (Login) finished."))!, eventLine(card({}))!];
  const content = eventMessage([done], [pick]);
  expect(message(content)).toEqual([
    "Desk finished · Login · app-1: Fix it",
    'You picked "LGTM, ship it" · Ship the login?',
  ]);
  const all = message(content, { expanded: true, width: 2000 }).join("\n");
  for (const line of [`[${TYPE}]`, ...content.split("\n").map((line) => line.replace(/^- /, ""))])
    expect(all).toContain(line);
});

it("a narrow pane cuts the name before the failure", () => {
  const routine = "weekly-review-of-expiring-certificates-in-the-test-environment";
  const run = "20261231T110000Z-123";
  const paused = {
    source: "bercail",
    kind: "routine",
    schema: "bercail.routine/v1",
    sink: "shep",
    at: "2026-12-31T11:00:00Z",
    routine,
    run,
    event_id: `routine:${routine}:${run}`,
    show: `bercail routine show ${routine} --run ${run}`,
    outcome: "paused",
    counts: null,
  };
  const narrow = (ev: object) => message(eventLine(ev)!, { width: 60 })[0];
  expect(narrow(paused)).toMatch(/^Routine paused.*failed.*weekly/);
  expect(narrow(guard({ defaulted: true, exit: 3 }))).toMatch(/^Guard exit 3 by default/);
  for (const repo of ["app", "Payments App"]) {
    const red = desk(`${routine} at abc in ${repo} landed on main. CI failed (build failure).`, "land");
    expect(narrow(red)).toMatch(/^CI failed.*landed on main/);
  }
});

it("an odd or long event stays on one line, with its outcome first", () => {
  const long = eventLine(desk(`${"très long 你好 ".repeat(16)}. Desk t9 (Login) is blocked.`, "blocked"))!;
  expect(message(long, { width: 40 })).toEqual([expect.stringMatching(/^Desk blocked · Login · très long.*…$/)]);
  expect(message("- new\x1b[31m words\r\x07 [event x]")).toEqual(["new [31m words"]);
  const reload = "Guard reloaded. Run again what the old guard held back.";
  expect(message(reload, { type: "bercail-guard" })).toEqual(["Guard reloaded."]);
  expect(message(eventLine(land({ outcome: "ci-failed", step: "ci" }))!, { width: 48 })[0]).toMatch(
    /^Landing stopped: .* · login/,
  );
});

it("a bash call folds to its label or first command, and a success to nothing under it", () => {
  expect(bash("bd show app-1", ok("a\nb"))).toEqual(["$ bd show app-1"]);
  expect(bash("# Read the job\ncd /w/app\nbd show app-1", ok("a"))).toEqual(["$ # Read the job +2 lines"]);
  expect(bash("cd /w/app\ngit status")).toEqual(["$ cd /w/app +1 line"]);
  expect(bash(`echo ${"x".repeat(200)}\nls`)).toEqual([expect.stringMatching(/^\$ echo x+… \+1 line$/)]);
  expect(bash("sleep 9", ok("so far"), { partial: true })).toEqual(["$ sleep 9"]);
  expect(bash("ls\npwd", ok("out\nput"), { expanded: true })).toEqual(["$ ls", "pwd", "out", "put", "Took 0.0s"]);
});

it("a failed command keeps its last lines", () => {
  const output = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const lines = bash("make", { ...ok(`${output}\n\nCommand exited with code 2`), isError: true });
  expect(lines).toEqual(expect.arrayContaining(["$ make", "line 29", "Command exited with code 2"]));
  expect(lines).not.toContain("line 9");
  const old = { content: [text(`${output}\n\nCommand exited with code 2`)], isError: true };
  expect(bash("make", old, { width: 40 })).toContain("Command exited with code 2");
});

it("a guard warning, and a call the guard did not run, show folded", () => {
  const warning = "bercail guard warning: Allowed with no guard card.";
  expect(bash("bercail cleanup x", ok(warning, "done"))).toEqual(["$ bercail cleanup x", warning]);
  const failed = bash("bercail cleanup x", { ...ok(warning, "it broke"), isError: true });
  expect(failed.filter((line) => line === warning)).toHaveLength(1);
  expect(failed).toContain("it broke");
  expect(bash("cat log", ok(warning)), "output that quotes a warning is output").toEqual(["$ cat log"]);
  const refused = { content: [text(`Handed off, not run: ${"the person answers. ".repeat(40)}`)], isError: true };
  const lines = bash("git push", refused);
  expect(lines[1]).toMatch(/^Handed off, not run: /);
  expect(lines).toHaveLength(6);
  expect(lines[5]).toMatch(/…$/);
});

it("another tool, and a bash with nothing to draw it, are left alone", () => {
  const other = { renderCall() {}, renderResult() {} };
  expect(resolver("read", () => other)).toBe(other);
  expect(resolver("bash", () => undefined)).toBeUndefined();
});
