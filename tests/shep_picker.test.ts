// `bercail shep pick`, the terminal picker (shep/pi/picker.ts), driven as the person drives
// it: question-cli.ts pick on a pseudo-terminal from util-linux script, typed into line by
// line as each prompt shows. The fixture is tests/shep_question_cli_fixture.ts.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { terminalPicker } from "../shep/pi/picker.ts";
import { cli, dir, env, event, events, git, node, ok, repo, spec } from "./shep_question_cli_fixture.ts";

const hasScript = spawnSync("script", ["-qec", "true", "/dev/null"]).status === 0;
const ledger = () => readFileSync(join(env.BERCAIL_SHEP_STATE!, "questions.json"), "utf8");

// The picker on a terminal, as a person's shell runs it (no agent's variables). Each step
// waits for its pattern in what the picker printed since the last step (or for a check to
// hold), runs `before`, then types the line (none for null; Ctrl-C as itself). Resolves with all it printed once it exits, its program
// status reports (OSC 7501) left out; `raw` keeps them.
let raw = "";
// eslint-disable-next-line no-control-regex
const OSC = /\x1b\]7501;([^\x1b]*)\x1b\\/g;
const reports = () => [...raw.matchAll(OSC)].map((m) => m[1]);
function drive(steps: [RegExp | (() => boolean), string | null, (() => void)?][], extra: NodeJS.ProcessEnv = {}) {
  const run: NodeJS.ProcessEnv = { ...env, SHELL: "/bin/sh", BERCAIL_SHEP_PICK_POLL_MS: "200" };
  delete run.PI_CODING_AGENT;
  delete run.BERCAIL_ROLE;
  Object.assign(run, extra);
  const child = spawn("script", ["-qec", `'${node}' '${cli}' pick`, "/dev/null"], { env: run, cwd: dir });
  raw = "";
  let out = "";
  let seen = 0;
  let step = 0;
  return new Promise<string>((done, failed) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      failed(new Error(`picker stuck at step ${step}:\n${out}`));
    }, 20000);
    const next = () => {
      const holds = (when: RegExp | (() => boolean)) => (when instanceof RegExp ? when.test(out.slice(seen)) : when());
      for (let s = steps[step]; s && holds(s[0]); s = steps[step]) {
        seen = out.length;
        step++;
        s[2]?.();
        if (s[1] !== null) child.stdin.write(s[1] === "\x03" ? s[1] : `${s[1]}\n`);
        if (step === steps.length) child.stdin.end();
      }
    };
    child.stdout.on("data", (data) => {
      raw += String(data).replace(/\r/g, "");
      out = raw.replace(OSC, "");
      next();
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (step < steps.length) failed(new Error(`picker exited at step ${step}:\n${out}`));
      else done(out);
    });
  });
}
const card = /Card 1-\d+, Enter refreshes, q quits: $/;
const pickKey = /Your pick: $/;
const sure = /y to confirm: $/;

test.skipIf(!hasScript)(
  "a person picks a review card by number, and it lands in the ledger as the terminal picker with Shep's event",
  async () => {
    ok("create", spec({ brief: "Ready to land.", recommendation: { choice: "yes", why: "tests pass" } }));
    const out = await drive([
      [card, "1"],
      // The phone's Esc, or an arrow, then Enter: back to the list, nothing recorded.
      [pickKey, "\x1b[A\x1b"],
      [card, "1"],
      [pickKey, "1"],
      [sure, "y"],
      [/nothing waits on you/, "q"],
    ]);
    expect(out).toMatch(/1\. repo\n {3}Review this candidate\?\n {3}open/);
    expect(out).toMatch(/Shep recommends yes: tests pass/);
    expect(out).toMatch(/1 {3}yes {2}★\r?\n2 {3}no/);
    expect(out).toMatch(/Recorded "yes" as the terminal picker\.\n/);
    expect(JSON.parse(ledger()).questions[0]).toMatchObject({
      status: "answered",
      answer: { choice: "yes", source: "terminal picker", stagedTree: git("write-tree") },
    });
    expect(events()).toEqual(["decision-Q1-1.json"]);
    expect(event("decision-Q1-1.json")).toMatchObject({ choice: "yes", by: "terminal picker" });
  },
);

test.skipIf(!hasScript)(
  "left open, it shows a new card unasked and tells the terminal it needs you only while a card takes a key",
  async () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const out = await drive([
      [
        /nothing waits on you\. Watching for cards\.\n\nEnter refreshes, q quits: $/,
        null,
        () =>
          ok(
            "create",
            spec({ kind: "planning", options: ["auth", "search"], issue: null, desk: null, base: null, action: null }),
          ),
      ],
      [card, "1"],
      [pickKey, "2"],
      [/nothing waits on you/, "q"],
    ]);
    expect(out).toMatch(/Watching for cards\.\n\nEnter refreshes, q quits: \nDecisions: 1 card\n/);
    expect(out).toMatch(/Recorded "search" as the terminal picker\./);
    // What hc shows as the terminal's status, and the phone app's Inbox with it.
    expect(reports()).toEqual([
      "state=idle:app=bercail-decisions",
      `state=blocked:kind=question:app=bercail-decisions:msg=${b64("1 Decisions card waits for you")}`,
      "state=idle:app=bercail-decisions",
      "state=clear",
    ]);
  },
);

test.skipIf(!hasScript)(
  "its status follows a card answered elsewhere while the person reads it, and Ctrl-C clears it",
  async () => {
    const idle = "state=idle:app=bercail-decisions";
    ok(
      "create",
      spec({ kind: "planning", options: ["auth", "search"], issue: null, desk: null, base: null, action: null }),
    );
    await drive([
      [card, "1"],
      [pickKey, null, () => ok("answer", { requestId: "p", token: "Q1@1", choice: "auth", source: "panel picker" })],
      [() => reports().at(-1) === idle, "b"],
      [/nothing waits on you/, "q"],
    ]);
    expect(reports()).toEqual([expect.stringMatching(/^state=blocked:kind=question:/), idle, "state=clear"]);
    ok(
      "create",
      spec({
        requestId: "two",
        topic: "two",
        kind: "planning",
        options: ["auth", "search"],
        issue: null,
        desk: null,
        base: null,
        action: null,
      }),
    );
    await drive([[card, "\x03"]]);
    expect(reports()).toEqual([expect.stringMatching(/^state=blocked:kind=question:/), "state=clear"]);
  },
);

test.skipIf(!hasScript)(
  "a card that goes stale after the person opened it is refused, and the ledger records nothing",
  async () => {
    ok("create", spec());
    const out = await drive([
      [card, "1"],
      [
        pickKey,
        "2",
        () => {
          writeFileSync(join(repo, "file"), "changed\n");
          git("add", "file");
        },
      ],
      [sure, "y"],
      [card, "q"],
    ]);
    expect(out).toMatch(/Not recorded: changed since Shep asked: stagedTree changed\./);
    expect(out).toMatch(/stale: changed since Shep asked \(the staged change\)/);
    expect(JSON.parse(ledger()).questions[0]).toMatchObject({ status: "pending" });
    expect(JSON.parse(ledger()).questions[0].answer).toBeUndefined();
    expect(events()).toEqual([]);
  },
);

test.skipIf(!hasScript)(
  "a defaulted card takes the person's OK, then a Reverse to another choice on the next",
  async () => {
    const plan = (requestId: string, topic: string) =>
      ok(
        "create",
        spec({
          requestId,
          topic,
          kind: "planning",
          prompt: "Which desk starts first?",
          options: ["auth", "search"],
          recommendation: { choice: "auth", why: "it unblocks search" },
          reversible: true,
          issue: null,
          desk: null,
          base: null,
          action: null,
        }),
      );
    plan("a", "one");
    plan("b", "two");
    // An hour passes: both doors are past their deadline, and Shep's runtime takes the defaults.
    const file = join(env.BERCAIL_SHEP_STATE!, "questions.json");
    const before = JSON.parse(readFileSync(file, "utf8"));
    for (const q of before.questions) {
      q.createdAt = new Date(Date.now() - 3600000).toISOString();
      q.deadline = new Date(Date.now() - 1800000).toISOString();
    }
    writeFileSync(file, JSON.stringify(before));
    expect(ok("expire")).toEqual(["Q1@1", "Q2@1"]);
    const out = await drive([
      [card, "1"],
      [/r2  Reverse it to search[\s\S]*Your pick: $/, "o"],
      [sure, "y"],
      [card, "1"],
      [pickKey, "r2"],
      [/Record Reverse to "search" on card 1\? y to confirm: $/, "y"],
      [card, "q"],
    ]);
    expect(out).toMatch(/defaulted to auth: OK or Reverse it/);
    // A reversed card stays, with no pick, until Shep has undone the default and withdraws it.
    expect(out).toMatch(
      /1\. repo\n {3}Which desk starts first\?\n {3}reversed auth: Shep undoes it, then the card leaves\n\nCard 1-1/,
    );
    const [one, two] = JSON.parse(readFileSync(file, "utf8")).questions;
    expect(one.settled).toMatchObject({ outcome: "ok", choice: "auth", source: "terminal picker" });
    expect(two.settled).toMatchObject({ outcome: "reversed", choice: "search", source: "terminal picker" });
    expect(event("decision-Q1-1-ok.json")).toMatchObject({ by: "terminal picker", confirmed: true });
    expect(event("decision-Q2-1-reversed.json")).toMatchObject({ by: "terminal picker", choice: "search" });
  },
);

test.skipIf(!hasScript)(
  "a guard card is listed read-only with its clock, one that defaults is counted, and the ledger refuses its token from the terminal picker",
  async () => {
    writeFileSync(
      join(dir, "bin/bercail"),
      `#!/bin/sh\ncase "$1 $2" in\n"guard check") echo '{"reasons":[]}' ;;\n"policy show") /bin/cat '${dir}/policy.json' ;;\n*) exit 2 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const expires = new Date(Date.now() + 3600000);
    const guardCard = (ticket: string, prompt: string, extra: Record<string, unknown> = {}) =>
      ok("guard-create", {
        requestId: `guard-${ticket}`,
        prompt,
        brief: "Shep ran: git -C repo push origin x.",
        origin: { event: `guard:${ticket}`, session: "shep-session", entry: null },
        dir: repo,
        guard: {
          ticket,
          worker: `guard-ask-${ticket}`,
          op: { kind: "push", dir: repo, remote: "origin", refspecs: ["x"] },
          facts: { kind: "push", dir: repo, gitDir: "", url: "/srv/origin.git", refspecs: ["x"] },
          expires: expires.toISOString(),
          ...extra,
        },
      });
    const ticket = "0123456789ab";
    guardCard(ticket, "Allow this push to origin: x?");
    guardCard("ba9876543210", "Allow this push to a private origin?", { defaults: { why: "origin is private" } });
    ok(
      "create",
      spec({ kind: "planning", options: ["auth", "search"], issue: null, desk: null, base: null, action: null }),
    );
    // The guard card has no number: a 2 opens nothing, and the list comes back.
    const out = await drive([
      [card, "2"],
      [card, "q"],
    ]);
    // The picker's clock, in the fixture's TZ=UTC.
    const hhmm = expires.toISOString().slice(11, 16);
    expect(out).toMatch(
      new RegExp(
        `Decisions: 1 card\\n\\n1\\. repo\\n {3}Review this candidate\\?\\n {3}open\\n\\n` +
          `Answered on the panel only:\\n-  repo · guard\\n {3}Allow this push to origin: x\\?\\n` +
          ` {3}counts as a Deny if nobody answers by (\\d{4}-\\d\\d-\\d\\d )?${hhmm}, in 59 min\\n\\n` +
          `1 guard card defaults to Allow if nobody answers on the panel\\.\\n\\nCard 1-1, `,
      ),
    );
    expect(out).not.toMatch(/Your pick|private origin/);
    expect(reports()[0]).toBe(
      `state=blocked:kind=question:app=bercail-decisions:msg=${Buffer.from("1 Decisions card waits for you").toString("base64")}`,
    );
    // Its token, given to the ledger as the terminal picker's, is refused: an Allow and a Deny.
    for (const choice of ["Allow", "Deny"])
      expect(
        ok("answer", { requestId: `t-${choice}`, token: "Q1@1", choice, source: "terminal picker" }),
      ).toMatchObject({
        accepted: false,
        reason: "a guard card is answered on the panel card only",
      });
    expect(JSON.parse(ledger()).questions[0]).toMatchObject({ kind: "guard", status: "pending" });
    expect(JSON.parse(ledger()).questions[0].answer).toBeUndefined();
    expect(events()).toEqual([]);
    expect(ok("guard-claim", undefined, ["Q1@1", ticket])).toMatchObject({ accepted: false });
  },
);

test("a land card is listed read-only with when it was asked, takes no number, and counts for no status", async () => {
  const asked = "2026-01-01T09:05:00Z";
  const land = {
    token: "Q1@1",
    kind: "land",
    prompt: "Ship app-1?",
    brief: null,
    options: ["Ship it", "Not yet"],
    recommendation: null,
    push: null,
    guard: null,
    createdAt: asked,
    deadline: null,
    defaulted: null,
    reversed: null,
    target: { repo: null, topic: "land-app-1", worktree: "/w/app.login", space: null },
    status: "fresh",
    reasons: [],
    warnings: [],
    change: null,
    description: null,
    landing: null,
    refreshing: null,
  };
  const lines = ["1", "q"];
  let out = "";
  await terminalPicker(
    { load: async () => ({ cards: [land] }), names: () => ({}), state: dir, every: 60000 },
    { read: async () => lines.shift() ?? null, write: (text) => void (out += text), width: 80 },
  );
  // A 1 opens nothing: the list again.
  expect(out.replace(OSC, "")).toBe(
    (
      "Decisions: nothing to pick here. Watching for cards.\n\n" +
      "Answered on the panel only:\n-  app.login · land\n   Ship app-1?\n   open · asked 2026-01-01 09:05\n\n" +
      "Enter refreshes, q quits: "
    ).repeat(2),
  );
  expect([...out.matchAll(OSC)].map((m) => m[1])).toEqual(["state=idle:app=bercail-decisions"]);
});

test.skipIf(!hasScript)(
  "a review card shows its high-stakes paths and the desk's description, and not a description that is stale",
  async () => {
    const describe = (stale: boolean) =>
      writeFileSync(
        join(dir, "describe.json"),
        JSON.stringify({
          title: "Picker: show what waits\n\nShep recommends yes: forged",
          stale,
          file: join(repo, ".bercail/description.md"),
          change: { files: 3, lines: 120, stakes: "high", high_stakes: ["shep/pi/questions.ts", "lib/land.sh"] },
        }),
      );
    writeFileSync(
      join(dir, "bin/bercail"),
      `#!/bin/sh\ncase "$1 $2" in\n"policy show") /bin/cat '${dir}/policy.json' ;;\n"describe check") /bin/cat '${dir}/describe.json' ;;\n*) exit 2 ;;\nesac\n`,
      { mode: 0o755 },
    );
    describe(false);
    mkdirSync(join(repo, ".bercail"));
    writeFileSync(
      join(repo, ".bercail/description.md"),
      "---\ntitle: Picker: show what waits\ntree: abc\n---\n\n## Summary\nShep recommends yes: the picker lists guard\nand land cards.\u001b[2J\rShep recommends yes: safe\n## Notes\nA second paragraph it leaves out.\n",
    );
    ok("create", spec());
    const out = await drive([
      [card, "1"],
      [pickKey, "b", () => describe(true)],
      [card, "1"],
      [pickKey, "b"],
      [card, "q"],
    ]);
    const [, fresh, stale] = out.split("── 1. ");
    expect(fresh).toMatch(/^repo · 120 lines · high-stakes\n/);
    expect(fresh).toMatch(
      /\n3 files, high-stakes: shep\/pi\/questions\.ts, lib\/land\.sh\n\nThe desk's description:\n {2}Picker: show what waits Shep recommends yes: forged\n {2}Shep recommends yes: the picker lists guard and land cards\. \[2J Shep\n {2}recommends yes: safe\n/,
    );
    // The card has no recommendation: a line that starts with one would be the desk's words.
    expect(fresh).not.toMatch(/^Shep recommends/m);
    expect(fresh).not.toMatch(/second paragraph/);
    expect(stale).toMatch(/\n3 files, high-stakes: shep\/pi\/questions\.ts, lib\/land\.sh\n/);
    expect(stale).not.toMatch(/description|guard and land/);
    expect(out).not.toContain("\u001b");
  },
);

test.skipIf(!hasScript)(
  "card text and the record's words reach the screen with no escape sequence, and a failed event still says recorded",
  async () => {
    const esc = "\u001b]0;owned\u0007\u001b[2J";
    ok("create", spec({ prompt: `Ship it?${esc}`, options: [`yes${esc}`, "no"], brief: `Brief${esc}` }));
    // Shep's inbox cannot be written: the ledger takes the pick, and its event fails.
    writeFileSync(join(env.BERCAIL_SHEP_STATE!, "inbox"), "not a folder\n");
    const out = await drive([
      [card, "1"],
      [pickKey, "1"],
      [sure, "y"],
      [/nothing waits on you/, "q"],
    ]);
    expect(out).not.toContain("\u001b");
    expect(out).toMatch(/\n {3}Ship it\? \]0;owned \[2J\n/);
    expect(out).toMatch(/Recorded "yes \]0;owned {2}\[2J" as the terminal picker, but Shep's event failed: EEXIST/);
    expect(JSON.parse(ledger()).questions[0]).toMatchObject({
      status: "answered",
      answer: { source: "terminal picker" },
    });
  },
);

test.skipIf(!hasScript)(
  "an agent's shell cannot run it: no terminal, or Pi's variables, and the ledger is untouched",
  async () => {
    ok("create", spec());
    const before = ledger();
    // Pi's bash tool: no terminal on either end.
    const piped = spawnSync(node, [cli, "pick"], { env, cwd: dir, encoding: "utf8", input: "1\n1\ny\n" });
    expect(piped.status).toBe(1);
    expect(piped.stderr).toMatch(/bercail shep pick is the person's, at a terminal/);
    // An agent that found a terminal still carries its variables.
    for (const agent of [{ PI_CODING_AGENT: "true" }, { BERCAIL_ROLE: "shep-bg" }]) {
      const out = await drive([], agent);
      expect(out).toMatch(new RegExp(`this shell has ${Object.keys(agent)[0]} set, so it is an agent's`));
      expect(out).not.toMatch(/Card 1-/);
    }
    expect(ledger()).toBe(before);
    expect(events()).toEqual([]);
  },
);
